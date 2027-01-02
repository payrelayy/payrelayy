-- Prepare the private 1win one-shot credit worker. Every operation stays
-- ungranted and both route and transport remain CHECK-off until activation.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

-- Replace the last inert financial trigger with a narrow session guard. The
-- payment instructions, selected User ID, receiver and policy never rebind.
drop trigger onewin_payment_session_inert_guard on app.onewin_payment_sessions;
create function app.guard_onewin_payment_session()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime',
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'fetanagent_onewin_credit_runtime') then
    raise exception using errcode='42501',message='The 1win session is unavailable.';
  end if;
  if tg_op='INSERT' then
    select * into v_selection from app.onewin_confirmed_user_ids
      where id=new.selection_id and customer_id=new.customer_id
        and customer_identity_id=new.customer_identity_id and purpose='selection';
    select * into v_receiver from app.receiver_accounts
      where id=new.receiver_account_id and provider_id=new.payment_provider_id
        and version=new.receiver_account_version and status='active'
        and retired_at is null;
    select * into v_policy from app.onewin_deposit_amount_policies
      where id=new.amount_policy_id and version=new.amount_policy_version
        and status='active';
    if new.status<>'active' or new.deposit_intent_id is not null
      or new.authoritative_amount_minor is not null
      or v_selection.id is null or v_receiver.id is null or v_policy.id is null
      or v_receiver.account_reference_ciphertext<>new.receiver_reference_ciphertext
      or v_receiver.account_reference_fingerprint<>new.receiver_reference_fingerprint
      or v_receiver.account_holder_name<>new.receiver_holder_name_snapshot
      or v_receiver.account_reference_masked<>new.receiver_masked_snapshot
      or v_receiver.instructions<>new.receiver_instructions_snapshot
      or v_policy.minimum_amount_minor<>10000
      or v_policy.maximum_amount_minor<>2500000
      or v_policy.freshness_window_seconds<>new.freshness_window_seconds
      or not exists (select 1 from app.onewin_route_control control
          where control.singleton and control.enabled)
      or not exists (select 1 from app.onewin_payment_source_controls source_control
          join app.payment_providers provider
            on provider.code=source_control.provider_code
          where provider.id=new.payment_provider_id and source_control.ready)
    then raise exception 'The 1win payment session cannot be admitted.'; end if;
    return new;
  end if;
  if new.id is distinct from old.id
    or new.customer_id is distinct from old.customer_id
    or new.customer_identity_id is distinct from old.customer_identity_id
    or new.selection_id is distinct from old.selection_id
    or new.payment_provider_id is distinct from old.payment_provider_id
    or new.receiver_account_id is distinct from old.receiver_account_id
    or new.receiver_account_version is distinct from old.receiver_account_version
    or new.receiver_reference_ciphertext is distinct from old.receiver_reference_ciphertext
    or new.receiver_reference_fingerprint is distinct from old.receiver_reference_fingerprint
    or new.receiver_holder_name_snapshot is distinct from old.receiver_holder_name_snapshot
    or new.receiver_masked_snapshot is distinct from old.receiver_masked_snapshot
    or new.receiver_instructions_snapshot is distinct from old.receiver_instructions_snapshot
    or new.amount_policy_id is distinct from old.amount_policy_id
    or new.amount_policy_version is distinct from old.amount_policy_version
    or new.freshness_window_seconds is distinct from old.freshness_window_seconds
    or new.currency_code is distinct from old.currency_code
    or new.opened_at is distinct from old.opened_at
    or new.payment_deadline_at is distinct from old.payment_deadline_at
    or new.created_at is distinct from old.created_at
    or (old.deposit_intent_id is not null
      and new.deposit_intent_id is distinct from old.deposit_intent_id)
    or (old.authoritative_amount_minor is not null
      and new.authoritative_amount_minor is distinct from old.authoritative_amount_minor)
  then raise exception 'The 1win payment session binding is immutable.'; end if;
  if new.status<>old.status and not (
    (old.status='active' and new.status in
      ('proof_pending','expired_review','cancelled'))
    or (old.status='proof_pending' and new.status in
      ('expired_review','verified','review'))
    or (old.status='expired_review' and new.status in ('verified','review'))
    or (old.status='verified' and new.status in
      ('correction_pending','review','completed'))
    or (old.status='correction_pending' and new.status in ('review','completed'))
  ) then raise exception 'The 1win payment session cannot change state.'; end if;
  if new.deposit_intent_id is distinct from old.deposit_intent_id then
    if old.status not in ('proof_pending','expired_review')
      or new.status<>'verified' or new.authoritative_amount_minor is null
      or not exists (select 1 from app.onewin_verified_payment_openings opening
          where opening.deposit_intent_id=new.deposit_intent_id
            and opening.payment_session_id=new.id)
    then raise exception 'The 1win intent cannot rebind its payment session.'; end if;
  elsif new.authoritative_amount_minor is distinct from old.authoritative_amount_minor then
    raise exception 'The 1win payment amount cannot change independently.';
  end if;
  return new;
end;
$$;
create trigger onewin_payment_session_guard
  before insert or update on app.onewin_payment_sessions
  for each row execute function app.guard_onewin_payment_session();
alter function app.guard_onewin_payment_session() owner to postgres;
revoke all on function app.guard_onewin_payment_session()
  from public,anon,authenticated,service_role;

-- Exact CASH01 creates a correction capture under the same payment claim.
-- A resolved Owner case or later non-invalid attempt closes this path.
create or replace function app.onewin_correction_intent_eligible(
  p_deposit_intent_id uuid,p_customer_id uuid,p_customer_identity_id uuid
) returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select exists (
    select 1 from app.deposit_intents intent
      join app.platforms platform on platform.id=intent.platform_id
      join app.onewin_payment_sessions payment_session
        on payment_session.deposit_intent_id=intent.id
          and payment_session.customer_id=intent.customer_id
          and payment_session.customer_identity_id=p_customer_identity_id
      join app.deposit_payment_claims claim on claim.deposit_intent_id=intent.id
      join app.onewin_credit_targets original on original.payment_claim_id=claim.id
        and original.deposit_intent_id=intent.id and original.target_version=1
      join app.onewin_confirmed_user_ids selected on selected.id=original.selection_id
    where intent.id=p_deposit_intent_id and intent.customer_id=p_customer_id
      and platform.code='onewin' and payment_session.status='correction_pending'
      and selected.customer_id=p_customer_id
      and selected.customer_identity_id=p_customer_identity_id
      and selected.purpose='selection'
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.payment_session_id=payment_session.id)
      and exists (select 1 from app.onewin_api_credit_attempts attempt
        where attempt.payment_claim_id=claim.id and attempt.status='invalid_user_id')
      and not exists (select 1 from app.onewin_api_credit_attempts attempt
        where attempt.payment_claim_id=claim.id and attempt.status<>'invalid_user_id')
      and not exists (select 1 from app.onewin_confirmed_user_ids correction
        where correction.correction_deposit_intent_id=intent.id
          and correction.customer_identity_id=p_customer_identity_id
          and correction.confirmed_at>(select pg_catalog.max(attempt.resolved_at)
            from app.onewin_api_credit_attempts attempt
            where attempt.payment_claim_id=claim.id
              and attempt.status='invalid_user_id'))
  )
$$;
alter function app.onewin_correction_intent_eligible(uuid,uuid,uuid) owner to postgres;
revoke all on function app.onewin_correction_intent_eligible(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

-- Legacy KemerBet execution correspondence remains intact. 1win has its own
-- fence/result guard and never creates an execute_deposit job.
drop trigger deposit_intents_require_execution_correspondence_ordinary
  on app.deposit_intents;
create trigger deposit_intents_require_execution_correspondence_ordinary
before update of status on app.deposit_intents
for each row when (
  old.onewin_verified_payment_opening_id is null and
  (old.status <> 'execution_review'
    or new.status <> 'rejected'
    or new.rejection_reason_code is distinct from
      'owner_test_closed_no_credit_no_refund_provider_unconfirmed')
)
execute function app.require_deposit_execution_correspondence();
drop trigger deposit_intents_require_owner_fenced_test_close on app.deposit_intents;
create trigger deposit_intents_require_owner_fenced_test_close
before update of status on app.deposit_intents
for each row when (
  old.onewin_verified_payment_opening_id is null
  and old.status='execution_review' and new.status='rejected'
  and new.rejection_reason_code=
    'owner_test_closed_no_credit_no_refund_provider_unconfirmed'
)
execute function app.guard_owner_fenced_test_intent_close();

create function app.require_onewin_execution_correspondence()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_attempt app.onewin_api_credit_attempts%rowtype;
begin
  if new.status=old.status then return new; end if;
  -- The shared verifier performs these two pre-credit transitions before
  -- inserting the one-use claim. They are still checked by the ordinary
  -- deposit-intent transition trigger.
  if (old.status='intake_received' and new.status='verification_pending')
    or (old.status='verification_pending' and new.status='verified') then
    return new;
  end if;
  select attempt.* into v_attempt from app.onewin_api_credit_attempts attempt
    join app.onewin_credit_targets target on target.id=attempt.target_id
   where target.deposit_intent_id=old.id
   order by attempt.attempt_number desc limit 1;
  if old.status='verified' and new.status='execution_pending' then
    if not exists (select 1 from app.onewin_credit_targets target
      join app.deposit_payment_claims claim on claim.id=target.payment_claim_id
      where target.deposit_intent_id=old.id and claim.deposit_intent_id=old.id)
    then raise exception '1win execution needs one claimed target.'; end if;
  elsif old.status='execution_pending' and new.status='execution_in_progress' then
    if v_attempt.status is distinct from 'final_action_fenced'
      then raise exception '1win execution needs its one-shot fence.'; end if;
  elsif old.status='execution_in_progress' and new.status='executed' then
    if v_attempt.status is distinct from 'confirmed'
      then raise exception '1win execution needs exact positive API evidence.'; end if;
  elsif old.status in ('verified','execution_pending','execution_in_progress')
      and new.status='execution_review' then
    if not exists (select 1 from app.onewin_owner_review_cases review
      where review.deposit_intent_id=old.id and review.status='open')
    then raise exception '1win execution review needs a durable paid case.'; end if;
  else
    raise exception 'The 1win execution transition is unavailable.';
  end if;
  return new;
end;
$$;
create trigger deposit_intents_require_onewin_execution_correspondence
  before update of status on app.deposit_intents
  for each row when (old.onewin_verified_payment_opening_id is not null)
  execute function app.require_onewin_execution_correspondence();
alter function app.require_onewin_execution_correspondence() owner to postgres;
revoke all on function app.require_onewin_execution_correspondence()
  from public,anon,authenticated,service_role;

-- Materialize a paid Owner case only from the immutable authoritative lineage.
-- The shared claim remains owned by this session even when auto credit stops.
create function app.hold_onewin_claim_for_review(
  p_payment_claim_id uuid,p_reason_code text,p_attempt_id uuid default null
) returns void language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_lineage app.onewin_verified_payment_lineages%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_existing app.onewin_owner_review_cases%rowtype;
begin
  select * into v_lineage from app.onewin_verified_payment_lineages
   where payment_claim_id=p_payment_claim_id for share;
  select * into v_evidence from app.provider_payment_evidence
   where id=v_lineage.provider_payment_evidence_id for key share;
  select * into v_session from app.onewin_payment_sessions
   where id=v_lineage.payment_session_id for update;
  if v_lineage.payment_claim_id is null or v_evidence.id is null
    or v_session.id is null or v_evidence.provider_final_status<>'completed'
    or p_reason_code not in ('platform_paused_before_credit',
      'method_paused_before_credit','global_paused_before_credit',
      'credit_preflight_failed','credit_uncertain')
    or (p_reason_code in ('credit_preflight_failed','credit_uncertain')
      and p_attempt_id is null)
  then raise exception 'The 1win paid review cannot be materialized.'; end if;
  select * into v_existing from app.onewin_owner_review_cases
   where payment_session_id=v_session.id for update;
  if v_existing.id is not null then
    if v_existing.payment_claim_id is distinct from p_payment_claim_id
      or v_existing.credit_attempt_id is distinct from p_attempt_id
      or v_existing.reason_code<>p_reason_code
    then raise exception 'The 1win paid review already has another outcome.'; end if;
    return;
  end if;
  insert into app.onewin_owner_review_cases(
    payment_session_id,candidate_id,provider_payment_evidence_id,
    deposit_intent_id,payment_claim_id,credit_attempt_id,reason_code,
    payment_amount_minor,payment_occurred_at,
    receiver_account_id,receiver_account_version
  ) values (
    v_lineage.payment_session_id,v_lineage.candidate_id,
    v_lineage.provider_payment_evidence_id,v_lineage.deposit_intent_id,
    p_payment_claim_id,p_attempt_id,p_reason_code,
    v_evidence.amount_minor,v_evidence.occurred_at,
    v_evidence.matched_receiver_account_id,
    v_evidence.matched_receiver_account_version
  );
  update app.onewin_payment_sessions
     set status='review',status_changed_at=pg_catalog.clock_timestamp(),
       updated_at=pg_catalog.clock_timestamp()
   where id=v_session.id and status in ('verified','correction_pending');
  update app.deposit_intents set status='execution_review'
   where id=v_lineage.deposit_intent_id
     and status in ('verified','execution_pending','execution_in_progress');
end;
$$;
alter function app.hold_onewin_claim_for_review(uuid,text,uuid) owner to postgres;
revoke all on function app.hold_onewin_claim_for_review(uuid,text,uuid)
  from public,anon,authenticated,service_role;

-- A dead worker cannot leave a fenced POST in limbo. No retry is possible;
-- after a generous timeout the same claimed payment enters paid Owner review.
create function app.sweep_stale_onewin_credit_fence()
returns integer language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_attempt app.onewin_api_credit_attempts%rowtype;
  v_count integer:=0;
begin
  if session_user not in ('postgres','fetanagent_onewin_credit_runtime') then
    raise exception using errcode='42501',
      message='The 1win fence recovery is unavailable.';
  end if;
  for v_attempt in
    select * from app.onewin_api_credit_attempts
     where status='final_action_fenced'
       and final_action_fenced_at<=pg_catalog.clock_timestamp()-interval '2 minutes'
     order by final_action_fenced_at,id limit 10 for update skip locked
  loop
    update app.onewin_api_credit_attempts
      set status='review_required',uncertain_reason='fenced_timeout',
        resolved_at=pg_catalog.clock_timestamp()
      where id=v_attempt.id and status='final_action_fenced';
    perform app.hold_onewin_claim_for_review(
      v_attempt.payment_claim_id,'credit_uncertain',v_attempt.id);
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;
alter function app.sweep_stale_onewin_credit_fence() owner to postgres;
revoke all on function app.sweep_stale_onewin_credit_fence()
  from public,anon,authenticated,service_role;

-- Release-drain remains false until every live fence is either recorded or
-- durably converted into review. The probe is deliberately a recovery point.
create or replace function app.onewin_credit_release_idle()
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if session_user<>'postgres' then
    raise exception using errcode='42501',
      message='The 1win release idle probe is unavailable.';
  end if;
  perform app.sweep_stale_onewin_credit_fence();
  return exists (select 1 from app.onewin_credit_transport_control
      where singleton and drain_request_id is not null)
    and not exists (select 1 from app.onewin_api_credit_attempts attempt
      where (attempt.status='prepared'
        and attempt.lease_expires_at>pg_catalog.clock_timestamp())
        or attempt.status in ('final_action_fenced','uncertain'));
end;
$$;
alter function app.onewin_credit_release_idle() owner to postgres;
revoke all on function app.onewin_credit_release_idle()
  from public,anon,authenticated,service_role;

-- One worker lease per claimed target. Expired PRE-fence work may be leased
-- again with the SAME idempotency key; fenced work is never selected.
create function app.claim_next_onewin_credit_work(p_worker_id text)
returns table(deposit_intent_id uuid,payment_claim_id uuid,target_id uuid,
  attempt_id uuid,lease_token uuid,final_action_fenced boolean,
  user_id text,amount_minor bigint,idempotency_key uuid)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_worker uuid;
  v_control app.onewin_credit_transport_control%rowtype;
  v_attempt app.onewin_api_credit_attempts%rowtype;
  v_target app.onewin_credit_targets%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_claim app.deposit_payment_claims%rowtype;
  v_selected app.onewin_confirmed_user_ids%rowtype;
  v_lineage app.onewin_verified_payment_lineages%rowtype;
  v_provider_code text;
  v_reason text;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user<>'fetanagent_onewin_credit_runtime'
    and session_user<>'postgres' then
    raise exception using errcode='42501',
      message='The 1win credit lease is unavailable.';
  end if;
  v_worker:=p_worker_id::uuid;
  if v_worker is null then return; end if;
  perform app.sweep_stale_onewin_credit_fence();
  select * into v_control from app.onewin_credit_transport_control
   where singleton for share;
  if v_control.singleton is null or not v_control.enabled or not v_control.profile_ready
    or v_control.drain_request_id is not null then return; end if;

  -- A confirmed correction becomes a new target only under the original
  -- one-use claim. The original invalid target remains immutable evidence.
  select session.* into v_session from app.onewin_payment_sessions session
    join app.deposit_intents intent on intent.id=session.deposit_intent_id
   where session.status='correction_pending'
     and intent.status='execution_in_progress'
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.payment_session_id=session.id)
     and exists (select 1 from app.onewin_confirmed_user_ids correction
       where correction.correction_deposit_intent_id=intent.id
         and correction.customer_identity_id=session.customer_identity_id
         and correction.purpose='correction'
         and correction.confirmed_at>(select pg_catalog.max(attempt.resolved_at)
           from app.onewin_api_credit_attempts attempt
             join app.onewin_credit_targets target
               on target.id=attempt.target_id
           where target.deposit_intent_id=intent.id
             and attempt.status='invalid_user_id'))
   order by session.status_changed_at,session.id limit 1
   for update of session skip locked;
  if v_session.id is not null then
    select claim.* into v_claim from app.deposit_payment_claims claim
      where claim.deposit_intent_id=v_session.deposit_intent_id for update;
    select correction.* into v_selected from app.onewin_confirmed_user_ids correction
      where correction.correction_deposit_intent_id=v_session.deposit_intent_id
        and correction.customer_identity_id=v_session.customer_identity_id
        and correction.purpose='correction'
        and correction.confirmed_at>(select pg_catalog.max(attempt.resolved_at)
          from app.onewin_api_credit_attempts attempt
          where attempt.payment_claim_id=v_claim.id
            and attempt.status='invalid_user_id')
      order by correction.confirmed_at desc,correction.id desc limit 1;
    if v_selected.id is not null and not exists (
      select 1 from app.onewin_credit_targets target
       where target.payment_claim_id=v_claim.id and target.selection_id=v_selected.id)
    then
      insert into app.onewin_credit_targets(
        deposit_intent_id,payment_claim_id,selection_id,target_version)
      select v_session.deposit_intent_id,v_claim.id,v_selected.id,
        pg_catalog.max(target.target_version)+1
        from app.onewin_credit_targets target
       where target.payment_claim_id=v_claim.id;
    end if;
  end if;

  select attempt.* into v_attempt from app.onewin_api_credit_attempts attempt
    join app.onewin_credit_targets target on target.id=attempt.target_id
    join app.onewin_payment_sessions session
      on session.deposit_intent_id=target.deposit_intent_id
   where attempt.status='prepared' and attempt.lease_expires_at<=v_now
     and session.status in ('verified','correction_pending')
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.payment_claim_id=attempt.payment_claim_id)
   order by attempt.created_at,attempt.id limit 1
   for update of attempt skip locked;
  if v_attempt.id is not null then
    select * into v_target from app.onewin_credit_targets
      where id=v_attempt.target_id;
  else
    select target.* into v_target from app.onewin_credit_targets target
      join app.onewin_payment_sessions session
        on session.deposit_intent_id=target.deposit_intent_id
      join app.deposit_intents intent on intent.id=target.deposit_intent_id
     where session.status in ('verified','correction_pending')
       and intent.status in ('verified','execution_in_progress')
       and not exists (select 1 from app.onewin_api_credit_attempts attempt
         where attempt.target_id=target.id)
       and not exists (select 1 from app.onewin_owner_review_cases review
         where review.payment_claim_id=target.payment_claim_id)
     order by target.created_at,target.id limit 1
     for update of target skip locked;
  end if;
  if v_target.id is null then return; end if;
  select session.* into v_session from app.onewin_payment_sessions session
    where session.deposit_intent_id=v_target.deposit_intent_id for update;
  select lineage.* into v_lineage from app.onewin_verified_payment_lineages lineage
    where lineage.payment_claim_id=v_target.payment_claim_id;
  select provider.code into v_provider_code from app.payment_providers provider
    where provider.id=v_session.payment_provider_id;
  select * into v_selected from app.onewin_confirmed_user_ids
    where id=v_target.selection_id;
  if v_session.id is null or v_lineage.payment_claim_id is null
    or v_selected.id is null or v_selected.user_id !~ '^[1-9][0-9]{0,14}$'
  then raise exception 'The 1win worker target is unavailable.'; end if;
  v_reason:=null;
  if not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or exists (select 1 from app.onewin_route_control_history history
      where not history.enabled and history.changed_at>v_lineage.recorded_at)
  then v_reason:='platform_paused_before_credit';
  elsif not exists (select 1 from app.owner_deposit_availability control
      where control.singleton and control.enabled)
    or exists (select 1 from app.owner_deposit_availability_requests request
      where not request.requested_enabled
        and request.recorded_at>v_lineage.recorded_at)
  then v_reason:='global_paused_before_credit';
  elsif not exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code=v_provider_code and control.enabled)
    or app.owner_payment_has_pause_history(
      v_provider_code,v_lineage.recorded_at,null)
  then v_reason:='method_paused_before_credit';
  end if;
  if v_reason is not null then
    if v_attempt.id is null then
      update app.deposit_intents set status='execution_pending'
        where id=v_target.deposit_intent_id and status='verified';
      insert into app.onewin_api_credit_attempts(
        payment_claim_id,target_id,attempt_number,idempotency_key,status,
        lease_owner,lease_token,lease_expires_at)
      values (v_target.payment_claim_id,v_target.id,v_target.target_version,
        pg_catalog.gen_random_uuid(),'prepared',v_worker,
        pg_catalog.gen_random_uuid(),v_now+interval '90 seconds')
      returning * into v_attempt;
    end if;
    update app.onewin_api_credit_attempts
       set status='review_required',
           uncertain_reason=case when v_reason='platform_paused_before_credit'
             then 'platform_paused' else 'method_paused' end,
           resolved_at=pg_catalog.clock_timestamp()
     where id=v_attempt.id;
    perform app.hold_onewin_claim_for_review(
      v_target.payment_claim_id,v_reason,v_attempt.id);
    return;
  end if;
  if v_attempt.id is null then
    update app.deposit_intents set status='execution_pending'
      where id=v_target.deposit_intent_id and status='verified';
    insert into app.onewin_api_credit_attempts(
      payment_claim_id,target_id,attempt_number,idempotency_key,status,
      lease_owner,lease_token,lease_expires_at)
    values (v_target.payment_claim_id,v_target.id,v_target.target_version,
      pg_catalog.gen_random_uuid(),'prepared',v_worker,
      pg_catalog.gen_random_uuid(),v_now+interval '90 seconds')
    returning * into v_attempt;
  else
    update app.onewin_api_credit_attempts
       set lease_owner=v_worker,lease_token=pg_catalog.gen_random_uuid(),
         lease_expires_at=v_now+interval '90 seconds'
     where id=v_attempt.id and status='prepared'
     returning * into v_attempt;
  end if;
  deposit_intent_id:=v_target.deposit_intent_id;
  payment_claim_id:=v_target.payment_claim_id;
  target_id:=v_target.id;
  attempt_id:=v_attempt.id;
  lease_token:=v_attempt.lease_token;
  final_action_fenced:=false;
  user_id:=v_selected.user_id;
  select intent.expected_amount_minor into amount_minor
    from app.deposit_intents intent where intent.id=v_target.deposit_intent_id;
  idempotency_key:=v_attempt.idempotency_key;
  return next;
end;
$$;
alter function app.claim_next_onewin_credit_work(text) owner to postgres;
revoke all on function app.claim_next_onewin_credit_work(text)
  from public,anon,authenticated,service_role;

create function app.hold_onewin_pre_fence_attempt(
  p_attempt_id uuid,p_lease_token uuid,p_reason text
) returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_attempt app.onewin_api_credit_attempts%rowtype;
begin
  if session_user not in ('postgres','fetanagent_onewin_credit_runtime')
    or p_reason not in ('invalid_binding','invalid_request') then
    raise exception using errcode='42501',
      message='The 1win pre-fence hold is unavailable.';
  end if;
  select * into v_attempt from app.onewin_api_credit_attempts
   where id=p_attempt_id for update;
  if v_attempt.id is null or v_attempt.status<>'prepared'
    or v_attempt.lease_token is distinct from p_lease_token
    or v_attempt.lease_expires_at<=pg_catalog.clock_timestamp() then
    raise exception 'The 1win pre-fence lease is unavailable.';
  end if;
  update app.onewin_api_credit_attempts
     set status='review_required',uncertain_reason=p_reason,
       resolved_at=pg_catalog.clock_timestamp()
   where id=p_attempt_id;
  perform app.hold_onewin_claim_for_review(
    v_attempt.payment_claim_id,'credit_preflight_failed',v_attempt.id);
  return 'review_required';
end;
$$;
alter function app.hold_onewin_pre_fence_attempt(uuid,uuid,text) owner to postgres;
revoke all on function app.hold_onewin_pre_fence_attempt(uuid,uuid,text)
  from public,anon,authenticated,service_role;

create function app.fence_onewin_credit_attempt(
  p_attempt_id uuid,p_lease_token uuid
) returns table(deposit_intent_id uuid,payment_claim_id uuid,target_id uuid,
  attempt_id uuid,lease_token uuid,final_action_fenced boolean,
  user_id text,amount_minor bigint,idempotency_key uuid)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_attempt app.onewin_api_credit_attempts%rowtype;
  v_target app.onewin_credit_targets%rowtype;
  v_intent app.deposit_intents%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_selected app.onewin_confirmed_user_ids%rowtype;
  v_provider_code text;
  v_reason text;
  v_lineage app.onewin_verified_payment_lineages%rowtype;
begin
  if session_user not in ('postgres','fetanagent_onewin_credit_runtime') then
    raise exception using errcode='42501',
      message='The 1win final-action fence is unavailable.';
  end if;
  -- Arm obtains FOR UPDATE on this same singleton; no new POST can pass it.
  perform 1 from app.onewin_credit_transport_control control
    where control.singleton and control.enabled and control.profile_ready
      and control.drain_request_id is null for share;
  if not found then return; end if;
  select * into v_attempt from app.onewin_api_credit_attempts
    where id=p_attempt_id for update;
  if v_attempt.id is null or v_attempt.status<>'prepared'
    or v_attempt.lease_token is distinct from p_lease_token
    or v_attempt.lease_expires_at<=pg_catalog.clock_timestamp() then return; end if;
  select target.* into v_target from app.onewin_credit_targets target
    where target.id=v_attempt.target_id
      and target.payment_claim_id=v_attempt.payment_claim_id;
  select * into v_intent from app.deposit_intents
    where id=v_target.deposit_intent_id for update;
  select session.* into v_session from app.onewin_payment_sessions session
    where session.deposit_intent_id=v_intent.id for update;
  select * into v_selected from app.onewin_confirmed_user_ids
    where id=v_target.selection_id;
  select lineage.* into v_lineage from app.onewin_verified_payment_lineages lineage
    where lineage.payment_claim_id=v_attempt.payment_claim_id;
  select provider.code into v_provider_code from app.payment_providers provider
    where provider.id=v_session.payment_provider_id;
  if v_target.id is null or v_intent.id is null or v_session.id is null
    or v_selected.id is null or v_lineage.payment_claim_id is null
    or not exists (select 1 from app.deposit_payment_claims claim
      where claim.id=v_attempt.payment_claim_id
        and claim.deposit_intent_id=v_intent.id
        and claim.provider_payment_evidence_id=v_lineage.provider_payment_evidence_id)
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_claim_id=v_attempt.payment_claim_id)
  then
    perform app.hold_onewin_pre_fence_attempt(
      p_attempt_id,p_lease_token,'invalid_binding');
    return;
  end if;
  v_reason:=null;
  if not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or exists (select 1 from app.onewin_route_control_history history
      where not history.enabled and history.changed_at>v_lineage.recorded_at)
  then v_reason:='platform_paused_before_credit';
  elsif not exists (select 1 from app.owner_deposit_availability control
      where control.singleton and control.enabled)
    or exists (select 1 from app.owner_deposit_availability_requests request
      where not request.requested_enabled
        and request.recorded_at>v_lineage.recorded_at)
  then v_reason:='global_paused_before_credit';
  elsif not exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code=v_provider_code and control.enabled)
    or app.owner_payment_has_pause_history(
      v_provider_code,v_lineage.recorded_at,null)
  then v_reason:='method_paused_before_credit'; end if;
  if v_reason is not null then
    update app.onewin_api_credit_attempts
      set status='review_required',
        uncertain_reason=case when v_reason='platform_paused_before_credit'
          then 'platform_paused' else 'method_paused' end,
        resolved_at=pg_catalog.clock_timestamp()
      where id=v_attempt.id;
    perform app.hold_onewin_claim_for_review(
      v_attempt.payment_claim_id,v_reason,v_attempt.id);
    return;
  end if;
  if v_intent.status not in ('execution_pending','execution_in_progress')
    or v_session.status not in ('verified','correction_pending') then
    perform app.hold_onewin_pre_fence_attempt(
      p_attempt_id,p_lease_token,'invalid_binding');
    return;
  end if;
  update app.onewin_api_credit_attempts
     set status='final_action_fenced',
       final_action_fenced_at=pg_catalog.clock_timestamp()
   where id=v_attempt.id and status='prepared';
  if v_intent.status='execution_pending' then
    update app.deposit_intents set status='execution_in_progress'
      where id=v_intent.id and status='execution_pending';
  end if;
  deposit_intent_id:=v_intent.id;
  payment_claim_id:=v_attempt.payment_claim_id;
  target_id:=v_target.id;
  attempt_id:=v_attempt.id;
  lease_token:=p_lease_token;
  final_action_fenced:=true;
  user_id:=v_selected.user_id;
  amount_minor:=v_intent.expected_amount_minor;
  idempotency_key:=v_attempt.idempotency_key;
  return next;
end;
$$;
alter function app.fence_onewin_credit_attempt(uuid,uuid) owner to postgres;
revoke all on function app.fence_onewin_credit_attempt(uuid,uuid)
  from public,anon,authenticated,service_role;

create function app.record_onewin_credit_result(
  p_attempt_id uuid,p_lease_token uuid,p_kind text,p_http_status integer,
  p_provider_deposit_id bigint,p_cash_id bigint,p_user_id text,
  p_amount_minor bigint,p_error_code text,p_error_message text,
  p_evidence_digest text,p_uncertain_reason text
) returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_attempt app.onewin_api_credit_attempts%rowtype;
  v_target app.onewin_credit_targets%rowtype;
  v_intent app.deposit_intents%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_effective_kind text;
  v_reason text;
begin
  if session_user not in ('postgres','fetanagent_onewin_credit_runtime')
    or p_kind is null
    or p_kind not in ('confirmed','invalid_user_id','uncertain') then
    raise exception using errcode='42501',
      message='The 1win credit result is unavailable.';
  end if;
  select * into v_attempt from app.onewin_api_credit_attempts
    where id=p_attempt_id for update;
  if v_attempt.id is null or v_attempt.lease_token is distinct from p_lease_token
    or v_attempt.final_action_fenced_at is null then
    raise exception 'The 1win result lacks its durable one-shot fence.';
  end if;
  if v_attempt.status in ('confirmed','invalid_user_id','review_required') then
    if (v_attempt.status=p_kind
        and v_attempt.http_status is not distinct from p_http_status
        and v_attempt.response_digest is not distinct from p_evidence_digest)
      or (v_attempt.status='review_required' and p_kind='uncertain'
        and v_attempt.uncertain_reason=p_uncertain_reason)
    then return p_kind; end if;
    raise exception 'The 1win final action already has another durable outcome.';
  end if;
  if v_attempt.status<>'final_action_fenced' then
    raise exception 'The 1win final action is no longer recordable.';
  end if;
  select * into v_target from app.onewin_credit_targets
    where id=v_attempt.target_id and payment_claim_id=v_attempt.payment_claim_id;
  select * into v_intent from app.deposit_intents
    where id=v_target.deposit_intent_id for update;
  select * into v_session from app.onewin_payment_sessions
    where deposit_intent_id=v_intent.id for update;
  select * into v_selection from app.onewin_confirmed_user_ids
    where id=v_target.selection_id;
  if v_target.id is null or v_intent.id is null or v_session.id is null
    or v_selection.id is null
    or v_intent.onewin_verified_payment_opening_id is null
    or not exists (select 1 from app.deposit_payment_claims claim
      where claim.id=v_attempt.payment_claim_id
        and claim.deposit_intent_id=v_intent.id
        and claim.provider_payment_evidence_id in (
          select lineage.provider_payment_evidence_id
            from app.onewin_verified_payment_lineages lineage
           where lineage.payment_claim_id=claim.id
             and lineage.deposit_intent_id=v_intent.id
             and lineage.payment_session_id=v_session.id))
  then raise exception 'The fenced 1win result lacks its claimed payment.'; end if;
  v_effective_kind:=p_kind;
  if p_kind='confirmed' then
    if p_http_status is distinct from 201 or p_provider_deposit_id is null
      or p_provider_deposit_id<=0 or p_cash_id is null or p_cash_id<=0
      or p_user_id is distinct from v_selection.user_id
      or p_amount_minor is distinct from v_intent.expected_amount_minor
      or p_evidence_digest is null
      or p_evidence_digest !~ '^[0-9a-f]{64}$'
      or p_error_code is not null or p_error_message is not null
      or p_uncertain_reason is not null
    then
      v_effective_kind:='uncertain';
      v_reason:='unmatched_success_response';
    end if;
  elsif p_kind='invalid_user_id' then
    if p_http_status is distinct from 400
      or p_error_code is distinct from 'CASH01'
      or p_error_message is distinct from 'Wrong user id, user not found'
      or p_evidence_digest is null
      or p_evidence_digest !~ '^[0-9a-f]{64}$'
      or p_provider_deposit_id is not null or p_cash_id is not null
      or p_user_id is not null or p_amount_minor is not null
      or p_uncertain_reason is not null
    then
      v_effective_kind:='uncertain';
      v_reason:='unrecognized_rejection';
    end if;
  else
    v_reason:=case when p_uncertain_reason in (
      'transport_failure','timeout','unexpected_status','invalid_response',
      'unmatched_success_response','unrecognized_rejection')
      then p_uncertain_reason else 'invalid_response' end;
  end if;
  if v_effective_kind='confirmed' then
    update app.onewin_api_credit_attempts
       set status='confirmed',http_status=p_http_status,
         provider_deposit_id=p_provider_deposit_id,provider_cash_id=p_cash_id,
         provider_user_id=p_user_id,provider_amount_minor=p_amount_minor,
         response_digest=p_evidence_digest,resolved_at=pg_catalog.clock_timestamp()
     where id=v_attempt.id;
    update app.deposit_intents set status='executed'
      where id=v_intent.id and status='execution_in_progress';
    if not found then raise exception 'The 1win credited intent is not fenced.'; end if;
    update app.onewin_payment_sessions
       set status='completed',status_changed_at=pg_catalog.clock_timestamp(),
         updated_at=pg_catalog.clock_timestamp()
     where id=v_session.id and status in ('verified','correction_pending');
    return 'confirmed';
  elsif v_effective_kind='invalid_user_id' then
    update app.onewin_api_credit_attempts
       set status='invalid_user_id',http_status=400,
         provider_error_code='CASH01',
         provider_error_message='Wrong user id, user not found',
         response_digest=p_evidence_digest,resolved_at=pg_catalog.clock_timestamp()
     where id=v_attempt.id;
    update app.onewin_payment_sessions
       set status='correction_pending',
         status_changed_at=pg_catalog.clock_timestamp(),
         updated_at=pg_catalog.clock_timestamp()
     where id=v_session.id and status in ('verified','correction_pending');
    if not found then raise exception 'The 1win correction session is unavailable.'; end if;
    insert into app.onewin_user_id_capture_sessions(
      customer_id,customer_identity_id,purpose,correction_deposit_intent_id,
      state)
    values (v_session.customer_id,v_session.customer_identity_id,'correction',
      v_intent.id,'awaiting_first');
    return 'invalid_user_id';
  end if;
  update app.onewin_api_credit_attempts
     set status='review_required',http_status=p_http_status,
       uncertain_reason=v_reason,resolved_at=pg_catalog.clock_timestamp()
   where id=v_attempt.id;
  perform app.hold_onewin_claim_for_review(
    v_attempt.payment_claim_id,'credit_uncertain',v_attempt.id);
  return 'uncertain';
end;
$$;
alter function app.record_onewin_credit_result(
  uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text
) owner to postgres;
revoke all on function app.record_onewin_credit_result(
  uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text
) from public,anon,authenticated,service_role;

commit;
