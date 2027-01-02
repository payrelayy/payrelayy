-- Install exact private 1win capabilities while leaving every financial
-- switch Off. Runtime passwords are provisioned by the protected deployment
-- workflow after this migration; no route is enabled by applying this file.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_route_control
  drop constraint onewin_route_control_preparation_only;
alter table app.onewin_payment_source_controls
  drop constraint onewin_payment_source_controls_ready_check;
alter table app.onewin_credit_transport_control
  drop constraint onewin_credit_transport_preparation_only;

-- Both sides of the global one-use race take the same evidence lock. This is
-- the only new trigger on the existing KemerBet claim hot path; it does no
-- work beyond an indexed reservation lookup when there is no 1win review.
create trigger deposit_payment_claims_block_onewin_paid_review
  before insert on app.deposit_payment_claims
  for each row execute function app.guard_global_claim_against_onewin_paid_review();

-- Version 1 remains the immutable staged record. Version 2 is the first
-- active admission policy; it cannot admit while the route is Off.
create unique index onewin_deposit_amount_policies_one_active_idx
  on app.onewin_deposit_amount_policies(status) where status='active';
insert into app.onewin_deposit_amount_policies(
  version,minimum_amount_minor,maximum_amount_minor,
  freshness_window_seconds,currency_code,status)
values (2,10000,2500000,3600,'ETB','active');

create role fetanagent_onewin_receiver_sms_settlement_runtime
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 1 password null valid until 'infinity';
create role fetanagent_onewin_cbe_bank_lookup_runtime
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 1 password null valid until 'infinity';
create role fetanagent_onewin_cbe_bank_settlement_runtime
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 1 password null valid until 'infinity';
create role fetanagent_onewin_credit_runtime
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 1 password null valid until 'infinity';
grant usage on schema app to
  fetanagent_onewin_receiver_sms_settlement_runtime,
  fetanagent_onewin_cbe_bank_lookup_runtime,
  fetanagent_onewin_cbe_bank_settlement_runtime,
  fetanagent_onewin_credit_runtime;
revoke all on all tables in schema app from
  fetanagent_onewin_receiver_sms_settlement_runtime,
  fetanagent_onewin_cbe_bank_lookup_runtime,
  fetanagent_onewin_cbe_bank_settlement_runtime,
  fetanagent_onewin_credit_runtime;
revoke all on all sequences in schema app from
  fetanagent_onewin_receiver_sms_settlement_runtime,
  fetanagent_onewin_cbe_bank_lookup_runtime,
  fetanagent_onewin_cbe_bank_settlement_runtime,
  fetanagent_onewin_credit_runtime;
grant execute on function app.settle_next_onewin_receiver_sms_match()
  to fetanagent_onewin_receiver_sms_settlement_runtime;
grant execute on function app.claim_onewin_cbe_bank_lookup_job(),
  app.complete_onewin_cbe_bank_lookup_job(
    uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)
  to fetanagent_onewin_cbe_bank_lookup_runtime;
grant execute on function app.settle_next_onewin_cbe_bank_verified()
  to fetanagent_onewin_cbe_bank_settlement_runtime;
grant execute on function app.claim_next_onewin_credit_work(text),
  app.hold_onewin_pre_fence_attempt(uuid,uuid,text),
  app.fence_onewin_credit_attempt(uuid,uuid),
  app.record_onewin_credit_result(
    uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text)
  to fetanagent_onewin_credit_runtime;

-- The API's existing private Player-action role receives only versioned 1win
-- functions. It gets no table, sequence, source or credit executor rights.
grant execute on function
  app.get_telegram_onewin_menu(uuid),
  app.begin_telegram_onewin_user_id_capture(uuid),
  app.submit_telegram_onewin_user_id(uuid,text,text),
  app.probe_telegram_onewin_capture(bigint,bigint),
  app.probe_telegram_onewin_payment_session(bigint,bigint),
  app.describe_active_telegram_onewin_payment_session(bigint,bigint),
  app.admit_telegram_onewin_payment_method(uuid,text),
  app.bind_telegram_onewin_proof_event(uuid,uuid,text,text),
  app.capture_telegram_onewin_payment_candidate(
    uuid,uuid,text,text,text,text,smallint,smallint,text,text,text),
  app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text),
  app.get_leased_telegram_onewin_media_binding(bigint,uuid),
  app.claim_telegram_onewin_deposit_media(),
  app.capture_leased_telegram_onewin_media_candidate(
    bigint,uuid,text,text,text,text,smallint,smallint,text,text,text),
  app.probe_telegram_deposit_platform_mode(bigint,bigint),
  app.select_telegram_onewin_platform_mode(uuid),
  app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid),
  app.claim_telegram_onewin_outcome(),
  app.claim_telegram_onewin_sms_source_unavailable(),
  app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)
  to fetanagent_player_actions_runtime;

-- The menu only advertises routes that admission could accept now. Admission
-- repeats these checks under its own locks, so a changed switch or receiver
-- between menu and click still fails closed.
create or replace function app.get_telegram_onewin_menu(
  p_origin_inbound_event_id uuid)
returns table(selection_id uuid,user_id text,available_provider_codes text[])
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_identity_id uuid;
  v_customer_id uuid;
  v_session app.onewin_payment_sessions%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win menu is unavailable.';
  end if;
  select identity.id,identity.customer_id into v_identity_id,v_customer_id
    from app.inbound_events inbound_event
    join app.customer_identities identity
      on identity.id=inbound_event.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=identity.id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
     and identity.external_subject=telegram_identity.telegram_user_id::text
   where inbound_event.id=p_origin_inbound_event_id
     and inbound_event.channel='telegram'
     and identity.identity_kind='telegram'
     and identity.status='active' and customer.status='active';
  if v_identity_id is null then
    raise exception 'The private Telegram identity is unavailable.';
  end if;
  select selection.id,selection.user_id into selection_id,user_id
    from app.onewin_confirmed_user_ids selection
   where selection.customer_identity_id=v_identity_id
     and selection.customer_id=v_customer_id
     and selection.purpose='selection'
   order by selection.confirmed_at desc,selection.id desc limit 1;
  available_provider_codes:=array[]::text[];
  if selection_id is null
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or not exists (select 1 from app.onewin_credit_transport_control control
      where control.singleton and control.enabled and control.profile_ready
        and control.drain_request_id is null)
    or not app.onewin_runtime_credentials_ready()
    or not exists (select 1 from app.onewin_deposit_amount_policies policy
      where policy.status='active' and policy.currency_code='ETB'
        and policy.minimum_amount_minor=10000
        and policy.maximum_amount_minor=2500000
        and policy.freshness_window_seconds=3600) then
    return next;
    return;
  end if;
  select session.* into v_session from app.onewin_payment_sessions session
   where session.customer_identity_id=v_identity_id
     and session.status in ('active','proof_pending','expired_review',
       'correction_pending') limit 1;
  if v_session.id is not null and
    (v_session.status<>'active' or v_session.selection_id<>selection_id
      or v_session.payment_deadline_at<=pg_catalog.clock_timestamp()) then
    return next;
    return;
  end if;
  select coalesce(pg_catalog.array_agg(method.code order by method.ordinal),
      array[]::text[]) into available_provider_codes
    from (values ('telebirr'::text,1),('cbe_birr'::text,2),
      ('cbe_bank'::text,3)) method(code,ordinal)
   where (v_session.id is null or exists (
      select 1 from app.payment_providers bound
       where bound.id=v_session.payment_provider_id and bound.code=method.code))
     and exists (select 1 from app.onewin_payment_source_controls source_control
       where source_control.provider_code=method.code and source_control.ready)
     and exists (
       select 1 from app.public_provider_deposit_controls() controls
       join app.payment_providers provider
         on provider.code=controls.provider_code and provider.status='active'
       join app.receiver_accounts receiver
         on receiver.provider_id=provider.id and receiver.status='active'
        and receiver.retired_at is null
        and receiver.active_from<=pg_catalog.clock_timestamp()
      where controls.provider_code=method.code and controls.accepting
        and receiver.protection_profile_version=1
        and receiver.encryption_key_version=1
        and receiver.fingerprint_key_version=1
        and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
        and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
        and receiver.account_reference_ciphertext like
          'receiver-v1.'||method.code||'.%');
  return next;
end;
$$;
alter function app.get_telegram_onewin_menu(uuid) owner to postgres;
revoke all on function app.get_telegram_onewin_menu(uuid)
  from public,anon,authenticated,service_role;
grant execute on function app.get_telegram_onewin_menu(uuid)
  to fetanagent_player_actions_runtime;

-- Roles begin with null passwords. The protected deployment must provision
-- all four dedicated credentials before profile readiness or Owner On.
create function app.onewin_runtime_credentials_ready()
returns boolean language sql volatile security definer
set search_path=pg_catalog,pg_temp as $$
  select pg_catalog.count(*)=4 from pg_catalog.pg_authid role
   where role.rolname in (
     'fetanagent_onewin_receiver_sms_settlement_runtime',
     'fetanagent_onewin_cbe_bank_lookup_runtime',
     'fetanagent_onewin_cbe_bank_settlement_runtime',
     'fetanagent_onewin_credit_runtime')
     and role.rolcanlogin and not role.rolinherit
     and not role.rolsuper and not role.rolcreatedb
     and not role.rolcreaterole and not role.rolreplication
     and not role.rolbypassrls and role.rolconnlimit=1
     and role.rolpassword is not null
     and (role.rolvaliduntil is null
       or role.rolvaliduntil>pg_catalog.clock_timestamp());
$$;
alter function app.onewin_runtime_credentials_ready() owner to postgres;
revoke all on function app.onewin_runtime_credentials_ready()
  from public,anon,authenticated,service_role;

-- A capture-time duplicate is terminal for this candidate and needs a
-- durable Support delivery. The existing source-result trigger uses the same
-- unique candidate/code/generation key, so both routes coalesce safely.
create function app.queue_onewin_capture_duplicate_notice()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if new.duplicate_state='none' or new.proof_status<>'duplicate_review' then
    return new;
  end if;
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,candidate_id,source_generation,private_chat_id,
    outcome_code,next_attempt_at)
  select new.payment_session_id,new.id,1,telegram_identity.private_chat_id,
         'duplicate_payment',pg_catalog.clock_timestamp()
    from app.onewin_payment_sessions payment_session
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=payment_session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where payment_session.id=new.payment_session_id
  on conflict do nothing;
  return new;
end;
$$;
create trigger onewin_capture_duplicate_notice
  after insert on app.onewin_payment_proof_candidates
  for each row execute function app.queue_onewin_capture_duplicate_notice();
alter function app.queue_onewin_capture_duplicate_notice() owner to postgres;
revoke all on function app.queue_onewin_capture_duplicate_notice()
  from public,anon,authenticated,service_role;

-- The source, credit and notifier roles above are inert until the protected
-- profile is proved healthy. This receipt is an audit of that transition,
-- never an authorization supplied by a customer or an Owner page.
create table app.onewin_profile_ready_receipts(
  request_id uuid primary key,
  ready boolean not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger onewin_profile_ready_receipts_immutable
  before update or delete on app.onewin_profile_ready_receipts
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_profile_ready_receipts owner to postgres;
alter table app.onewin_profile_ready_receipts enable row level security;
alter table app.onewin_profile_ready_receipts force row level security;
revoke all on app.onewin_profile_ready_receipts
  from public,anon,authenticated,service_role;

-- A technical source hold can leave an unverified session open for later
-- evidence. Full profile removal is permitted only after its exact Support
-- outcome was delivered, with no authoritative source facts or paid case.
-- A duplicate source result is terminal only when the exact evidence is
-- already consumed elsewhere and its separate Support outcome was delivered.
create function app.onewin_unverified_session_terminal_for_stop(p_session_id uuid)
returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select exists (
    select 1 from app.onewin_payment_sessions payment_session
    join app.onewin_payment_proof_candidates candidate
      on candidate.payment_session_id=payment_session.id
    where payment_session.id=p_session_id
      and payment_session.status in ('proof_pending','expired_review')
      and payment_session.deposit_intent_id is null
      and not exists (select 1 from app.onewin_payment_proof_candidates other
        where other.payment_session_id=payment_session.id
          and other.id<>candidate.id)
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.payment_session_id=payment_session.id)
      and not exists (select 1 from app.onewin_verified_payment_lineages lineage
        where lineage.payment_session_id=payment_session.id)
      and not exists (select 1 from app.onewin_verified_payment_openings opening
        where opening.payment_session_id=payment_session.id)
      and (
        (
          candidate.duplicate_state='none'
          and not exists (select 1 from app.provider_payment_evidence evidence
            where evidence.payment_provider_id=payment_session.payment_provider_id
              and evidence.canonical_reference_fingerprint=
                candidate.reference_fingerprint
              and evidence.provider_final_status='completed')
          and not exists (select 1 from app.receiver_sms_payment_events event
            where event.provider_code=candidate.provider_code
              and event.reference_fingerprint=candidate.reference_fingerprint)
          and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observed
            where observed.candidate_id=candidate.id)
          and (
            (candidate.provider_code='cbe_bank' and exists (
              select 1 from app.onewin_cbe_bank_lookup_jobs job
              join app.onewin_telegram_outcome_deliveries delivery
                on delivery.candidate_id=candidate.id
               and delivery.payment_session_id=payment_session.id
               and delivery.outcome_code='source_unavailable'
               and delivery.source_generation=job.failure_generation
               and delivery.status in ('sent','unavailable')
              where job.candidate_id=candidate.id and job.status='held_review'
                and job.failure_generation>0))
            or (candidate.provider_code in ('telebirr','cbe_birr')
              and exists (select 1 from app.onewin_receiver_sms_source_holds hold
                where hold.candidate_id=candidate.id
                  and hold.reason_code<>'duplicate_payment')
              and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
                where result.candidate_id=candidate.id)
              and exists (select 1 from app.onewin_telegram_outcome_deliveries delivery
                where delivery.candidate_id=candidate.id
                  and delivery.payment_session_id=payment_session.id
                  and delivery.outcome_code='sms_source_unavailable'
                  and delivery.source_generation=1
                  and delivery.status in ('sent','unavailable')))
          )
        )
        or (
          exists (select 1 from app.onewin_telegram_outcome_deliveries delivery
            where delivery.candidate_id=candidate.id
              and delivery.payment_session_id=payment_session.id
              and delivery.outcome_code='duplicate_payment'
              and delivery.source_generation=1
              and delivery.status in ('sent','unavailable'))
          and (
            exists (select 1 from app.onewin_receiver_sms_settlement_results result
              join app.provider_payment_evidence evidence
                on evidence.id=result.provider_payment_evidence_id
              where result.candidate_id=candidate.id and result.outcome='duplicate'
                and evidence.payment_provider_id=payment_session.payment_provider_id
                and evidence.canonical_reference_fingerprint=
                  candidate.reference_fingerprint
                and evidence.provider_final_status='completed'
                and (exists (select 1 from app.deposit_payment_claims claim
                       where claim.provider_payment_evidence_id=evidence.id)
                  or exists (select 1 from app.onewin_paid_review_evidence_reservations reserved
                       where reserved.provider_payment_evidence_id=evidence.id)))
            or exists (select 1 from app.onewin_cbe_bank_settlement_results result
              join app.provider_payment_evidence evidence
                on evidence.id=result.provider_payment_evidence_id
              where result.candidate_id=candidate.id and result.outcome='duplicate'
                and evidence.payment_provider_id=payment_session.payment_provider_id
                and evidence.canonical_reference_fingerprint=
                  candidate.reference_fingerprint
                and evidence.provider_final_status='completed'
                and (exists (select 1 from app.deposit_payment_claims claim
                       where claim.provider_payment_evidence_id=evidence.id)
                  or exists (select 1 from app.onewin_paid_review_evidence_reservations reserved
                       where reserved.provider_payment_evidence_id=evidence.id)))
          )
        )
        or (
          candidate.duplicate_state in ('already_claimed','candidate_conflict')
          and candidate.proof_status='duplicate_review'
          and exists (select 1 from app.onewin_telegram_outcome_deliveries delivery
            where delivery.candidate_id=candidate.id
              and delivery.payment_session_id=payment_session.id
              and delivery.outcome_code='duplicate_payment'
              and delivery.source_generation=1
              and delivery.status in ('sent','unavailable'))
          and (
            (candidate.duplicate_state='already_claimed'
              and exists (select 1 from app.provider_payment_evidence evidence
                join app.deposit_payment_claims claim
                  on claim.provider_payment_evidence_id=evidence.id
                where evidence.payment_provider_id=payment_session.payment_provider_id
                  and evidence.canonical_reference_fingerprint=
                    candidate.reference_fingerprint
                  and evidence.provider_final_status='completed'))
            or (candidate.duplicate_state='candidate_conflict'
              and (
                (not exists (select 1 from app.provider_payment_evidence evidence
                  where evidence.payment_provider_id=payment_session.payment_provider_id
                    and evidence.canonical_reference_fingerprint=
                      candidate.reference_fingerprint
                    and evidence.provider_final_status='completed')
                  and not exists (select 1 from app.receiver_sms_payment_events event
                    where event.provider_code=candidate.provider_code
                      and event.reference_fingerprint=candidate.reference_fingerprint)
                  and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observed
                    where observed.candidate_id=candidate.id))
                or exists (select 1 from app.provider_payment_evidence evidence
                  where evidence.payment_provider_id=payment_session.payment_provider_id
                    and evidence.canonical_reference_fingerprint=
                      candidate.reference_fingerprint
                    and evidence.provider_final_status='completed'
                    and (exists (select 1 from app.deposit_payment_claims claim
                      where claim.provider_payment_evidence_id=evidence.id)
                      or exists (select 1 from app.onewin_paid_review_evidence_reservations reserved
                        where reserved.provider_payment_evidence_id=evidence.id)))
              ))
          )
        )
      )
  );
$$;
alter function app.onewin_unverified_session_terminal_for_stop(uuid) owner to postgres;
revoke all on function app.onewin_unverified_session_terminal_for_stop(uuid)
  from public,anon,authenticated,service_role;

create function app.set_onewin_profile_ready(p_request_id uuid,p_ready boolean)
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_receipt app.onewin_profile_ready_receipts%rowtype;
  v_route app.onewin_route_control%rowtype;
  v_transport app.onewin_credit_transport_control%rowtype;
begin
  if session_user<>'postgres' or p_request_id is null or p_ready is null then
    raise exception using errcode='42501',
      message='The 1win protected profile control is unavailable.';
  end if;
  select * into v_route from app.onewin_route_control where singleton for share;
  select * into v_transport from app.onewin_credit_transport_control
    where singleton for update;
  select * into v_receipt from app.onewin_profile_ready_receipts
    where request_id=p_request_id;
  if v_receipt.request_id is not null then
    if v_receipt.ready is distinct from p_ready
      or v_transport.profile_ready is distinct from p_ready then
      raise exception 'The 1win profile request conflicts with its receipt.';
    end if;
    return p_ready;
  end if;
  if v_route.singleton is null or v_route.enabled
    or v_transport.singleton is null then
    raise exception 'Turn the 1win route Off before changing its profile.';
  end if;
  if p_ready then
    if not app.onewin_runtime_credentials_ready() or not (
      pg_catalog.has_function_privilege(
        'fetanagent_onewin_receiver_sms_settlement_runtime',
        'app.settle_next_onewin_receiver_sms_match()','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_cbe_bank_lookup_runtime',
        'app.claim_onewin_cbe_bank_lookup_job()','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_cbe_bank_lookup_runtime',
        'app.complete_onewin_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_cbe_bank_settlement_runtime',
        'app.settle_next_onewin_cbe_bank_verified()','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_credit_runtime',
        'app.claim_next_onewin_credit_work(text)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_credit_runtime',
        'app.hold_onewin_pre_fence_attempt(uuid,uuid,text)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_credit_runtime',
        'app.fence_onewin_credit_attempt(uuid,uuid)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_onewin_credit_runtime',
        'app.record_onewin_credit_result(uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_player_actions_runtime',
        'app.claim_telegram_onewin_outcome()','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_player_actions_runtime',
        'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)','EXECUTE')
      and pg_catalog.has_function_privilege(
        'fetanagent_player_actions_runtime',
        'app.claim_telegram_onewin_sms_source_unavailable()','EXECUTE')
    ) then raise exception 'The 1win protected profile is not granted.'; end if;
    update app.onewin_payment_source_controls
       set ready=true,updated_at=pg_catalog.clock_timestamp()
     where provider_code in ('telebirr','cbe_birr','cbe_bank');
    if not found or (select pg_catalog.count(*) from app.onewin_payment_source_controls
       where ready)<>3 then
      raise exception 'The three 1win source controls are unavailable.';
    end if;
    update app.onewin_credit_transport_control
       set enabled=true,profile_ready=true,
         updated_at=pg_catalog.clock_timestamp() where singleton;
  else
    if not app.onewin_credit_release_idle()
      or exists (select 1 from app.onewin_payment_sessions payment_session
          where payment_session.status in
            ('active','correction_pending','verified')
            or (payment_session.status in ('proof_pending','expired_review')
              and not app.onewin_unverified_session_terminal_for_stop(
                payment_session.id)))
      or exists (select 1 from app.onewin_cbe_bank_lookup_jobs job
          where job.status in ('queued','retry_wait','leased','verified'))
      or exists (select 1 from app.onewin_telegram_outcome_deliveries delivery
          where delivery.status in ('pending','leased'))
      or exists (select 1 from app.onewin_owner_review_cases review
          where review.status in ('open','awaiting_manual_credit'))
      or exists (select 1 from app.onewin_payment_sessions payment_session
          where payment_session.status='review' and not exists (
            select 1 from app.onewin_owner_review_cases review
            join app.onewin_telegram_outcome_deliveries delivery
              on delivery.review_case_id=review.id
             and delivery.outcome_code=case
               when review.resolution_code in
                 ('manually_credited','reconciled_credited') then 'credited'
               when review.resolution_code='rejected' then 'rejected'
               else null end
             and delivery.status in ('sent','unavailable')
            where review.payment_session_id=payment_session.id
              and review.status='resolved'))
      or exists (select 1 from app.onewin_payment_sessions payment_session
          where payment_session.status='completed' and not exists (
            select 1 from app.onewin_api_credit_attempts attempt
            join app.onewin_credit_targets target on target.id=attempt.target_id
            join app.onewin_telegram_outcome_deliveries delivery
              on delivery.credit_attempt_id=attempt.id
             and delivery.payment_session_id=payment_session.id
             and delivery.outcome_code='credited'
             and delivery.status in ('sent','unavailable')
            where target.deposit_intent_id=payment_session.deposit_intent_id
              and attempt.status='confirmed'))
      or exists (select 1 from app.onewin_api_credit_attempts attempt
          where attempt.status='confirmed' and not exists (
            select 1 from app.onewin_telegram_outcome_deliveries delivery
            where delivery.credit_attempt_id=attempt.id
              and delivery.outcome_code='credited'
              and delivery.status in ('sent','unavailable')))
    then raise exception 'The 1win protected profile still has work to drain.'; end if;
    update app.onewin_payment_source_controls
       set ready=false,updated_at=pg_catalog.clock_timestamp();
    update app.onewin_credit_transport_control
       set enabled=false,profile_ready=false,
         updated_at=pg_catalog.clock_timestamp() where singleton;
  end if;
  insert into app.onewin_profile_ready_receipts(request_id,ready)
    values(p_request_id,p_ready);
  return p_ready;
end;
$$;
alter function app.set_onewin_profile_ready(uuid,boolean) owner to postgres;
revoke all on function app.set_onewin_profile_ready(uuid,boolean)
  from public,anon,authenticated,service_role;

-- The Owner's version is a millisecond timestamp because the admin API
-- round-trips it through ISO-8601. Advance by at least one millisecond even
-- when two valid toggles happen during the same wall-clock millisecond.
drop trigger onewin_route_control_set_updated_at on app.onewin_route_control;
create function app.advance_onewin_route_control_version()
returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
  new.updated_at:=greatest(
    pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
    pg_catalog.date_trunc('milliseconds',old.updated_at)+interval '1 millisecond');
  return new;
end;
$$;
create trigger onewin_route_control_advance_version
  before update on app.onewin_route_control
  for each row execute function app.advance_onewin_route_control_version();
alter function app.advance_onewin_route_control_version() owner to postgres;
revoke all on function app.advance_onewin_route_control_version()
  from public,anon,authenticated,service_role;

create function app.onewin_route_readiness_code()
returns text language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if not exists (select 1 from app.onewin_deposit_amount_policies policy
      where policy.status='active' and policy.currency_code='ETB'
        and policy.minimum_amount_minor=10000
        and policy.maximum_amount_minor=2500000
        and policy.freshness_window_seconds=3600)
  then return 'policy_unavailable'; end if;
  if not app.onewin_runtime_credentials_ready()
    or not exists (select 1 from app.onewin_credit_transport_control control
      where control.singleton and control.enabled and control.profile_ready
        and control.drain_request_id is null)
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.claim_next_onewin_credit_work(text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.hold_onewin_pre_fence_attempt(uuid,uuid,text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.fence_onewin_credit_attempt(uuid,uuid)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.record_onewin_credit_result(uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text)','EXECUTE')
  then return 'credit_unavailable'; end if;
  if (select pg_catalog.count(*) from app.onewin_payment_source_controls
       where ready)<>3
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'app.settle_next_onewin_receiver_sms_match()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'app.claim_onewin_cbe_bank_lookup_job()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'app.complete_onewin_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'app.settle_next_onewin_cbe_bank_verified()','EXECUTE')
  then return 'source_unavailable'; end if;
  if not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.claim_telegram_onewin_outcome()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.claim_telegram_onewin_sms_source_unavailable()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.admit_telegram_onewin_payment_method(uuid,text)','EXECUTE')
  then return 'outcome_unavailable'; end if;
  -- Individually Off methods do not block platform On. At least one currently
  -- accepting method must have a protected receiver destination.
  if not exists (
    select 1 from app.public_provider_deposit_controls() control
      join app.payment_providers provider
        on provider.code=control.provider_code and provider.status='active'
      join app.receiver_accounts receiver
        on receiver.provider_id=provider.id and receiver.status='active'
        and receiver.retired_at is null
        and receiver.active_from<=pg_catalog.clock_timestamp()
     where control.provider_code in ('telebirr','cbe_birr','cbe_bank')
       and control.accepting
       and receiver.protection_profile_version=1
       and receiver.encryption_key_version=1
       and receiver.fingerprint_key_version=1
       and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
       and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
       and receiver.account_reference_ciphertext like
         'receiver-v1.'||control.provider_code||'.%'
  ) then return 'receiver_unavailable'; end if;
  return 'ready';
end;
$$;
alter function app.onewin_route_readiness_code() owner to postgres;
revoke all on function app.onewin_route_readiness_code()
  from public,anon,authenticated,service_role;

create table app.onewin_owner_route_requests(
  request_id uuid primary key,
  actor_admin_id uuid not null references app.admin_users(id) on delete restrict,
  requested_enabled boolean not null,
  expected_changed_at timestamptz not null,
  result_enabled boolean not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger onewin_owner_route_requests_immutable
  before update or delete on app.onewin_owner_route_requests
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_owner_route_requests owner to postgres;
alter table app.onewin_owner_route_requests enable row level security;
alter table app.onewin_owner_route_requests force row level security;
revoke all on app.onewin_owner_route_requests
  from public,anon,authenticated,service_role;

create function app.get_owner_onewin_route_control(p_actor_auth_user_id uuid)
returns table(enabled boolean,changed_at timestamptz,readiness_code text)
language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users actor
      where actor.auth_user_id=p_actor_auth_user_id
        and actor.role='owner' and actor.status='active') then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  return query select control.enabled,
    pg_catalog.date_trunc('milliseconds',control.updated_at),
    app.onewin_route_readiness_code()
    from app.onewin_route_control control where control.singleton;
end;
$$;
alter function app.get_owner_onewin_route_control(uuid) owner to postgres;
revoke all on function app.get_owner_onewin_route_control(uuid)
  from public,anon,authenticated,service_role;
grant execute on function app.get_owner_onewin_route_control(uuid)
  to fetanagent_owner_control_runtime;

create function app.set_owner_onewin_route_control(
  p_actor_auth_user_id uuid,p_request_id uuid,p_enabled boolean,
  p_expected_changed_at timestamptz
) returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_actor_id uuid;
  v_control app.onewin_route_control%rowtype;
  v_receipt app.onewin_owner_route_requests%rowtype;
  v_readiness text;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  if p_request_id is null or p_enabled is null
    or p_expected_changed_at is null then
    raise exception using errcode='22023',message='Invalid 1win route request.';
  end if;
  select actor.id into v_actor_id from app.admin_users actor
   where actor.auth_user_id=p_actor_auth_user_id
     and actor.role='owner' and actor.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  select * into v_control from app.onewin_route_control
   where singleton for update;
  if v_control.singleton is null then
    raise exception 'The 1win route control is unavailable.';
  end if;
  select * into v_receipt from app.onewin_owner_route_requests
   where request_id=p_request_id;
  if v_receipt.request_id is not null then
    if v_receipt.actor_admin_id is distinct from v_actor_id
      or v_receipt.requested_enabled is distinct from p_enabled
      or v_receipt.expected_changed_at is distinct from p_expected_changed_at
    then raise exception using errcode='40001',
      message='The 1win route request conflicts with its receipt.';
    end if;
    if v_control.enabled is distinct from v_receipt.result_enabled then
      raise exception using errcode='40001',
        message='The 1win route changed after this request.';
    end if;
    return v_receipt.result_enabled;
  end if;
  if pg_catalog.date_trunc('milliseconds',v_control.updated_at)
      is distinct from p_expected_changed_at then
    raise exception using errcode='40001',
      message='The 1win route changed; refresh before saving.';
  end if;
  if p_enabled and not v_control.enabled then
    v_readiness:=app.onewin_route_readiness_code();
    if v_readiness<>'ready' then
      raise exception 'The 1win route is unavailable: %.',v_readiness;
    end if;
  end if;
  if v_control.enabled is distinct from p_enabled then
    update app.onewin_route_control
       set enabled=p_enabled,
         cutover_at=case when p_enabled then pg_catalog.clock_timestamp()
           else null end
     where singleton;
  end if;
  insert into app.onewin_owner_route_requests(
    request_id,actor_admin_id,requested_enabled,
    expected_changed_at,result_enabled)
  values(p_request_id,v_actor_id,p_enabled,p_expected_changed_at,p_enabled);
  return p_enabled;
end;
$$;
alter function app.set_owner_onewin_route_control(
  uuid,uuid,boolean,timestamptz) owner to postgres;
revoke all on function app.set_owner_onewin_route_control(
  uuid,uuid,boolean,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function app.set_owner_onewin_route_control(
  uuid,uuid,boolean,timestamptz) to fetanagent_owner_control_runtime;

-- Owner review actions become available only after the paid-case projection
-- and the separate 1win outcome notifier are installed.
grant execute on function app.list_owner_onewin_review_cases(integer,integer),
  app.decide_owner_onewin_review_case(uuid,uuid,text,text),
  app.complete_owner_onewin_manual_credit(uuid,uuid,boolean),
  app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)
  to fetanagent_owner_control_runtime;

commit;
