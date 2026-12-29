-- Bound the expensive cross-method review scan in the Telegram outcome poll.
-- This changes notification scheduling and Owner presentation only. Payment
-- evidence, one-use claims, execution jobs, and financial switches are untouched.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

create table app.telegram_deposit_review_notice_scan_state (
  singleton boolean primary key default true check (singleton),
  next_scan_at timestamptz not null
);
insert into app.telegram_deposit_review_notice_scan_state(singleton,next_scan_at)
values (true,pg_catalog.clock_timestamp());
alter table app.telegram_deposit_review_notice_scan_state owner to postgres;
alter table app.telegram_deposit_review_notice_scan_state enable row level security;
alter table app.telegram_deposit_review_notice_scan_state force row level security;
revoke all on table app.telegram_deposit_review_notice_scan_state
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

-- A conditional SKIP LOCKED claim makes concurrent bot polls nonblocking.
-- Direct materialization stays available to the protected caller and to tests.
create function app.claim_telegram_deposit_review_notice_scan(p_now timestamptz)
returns boolean language plpgsql security definer
set search_path = pg_catalog as $$
declare
  v_next_scan_at timestamptz;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_now is null or not pg_catalog.isfinite(p_now) then
    raise exception using errcode='42501',
      message='Telegram review notice scan is unavailable.';
  end if;
  select state.next_scan_at into v_next_scan_at
    from app.telegram_deposit_review_notice_scan_state state
    where state.singleton for update skip locked;
  if not found or v_next_scan_at>p_now then return false; end if;
  update app.telegram_deposit_review_notice_scan_state state
    set next_scan_at=p_now+interval '10 seconds' where state.singleton;
  return true;
end;
$$;
alter function app.claim_telegram_deposit_review_notice_scan(timestamptz)
  owner to postgres;
revoke all on function app.claim_telegram_deposit_review_notice_scan(timestamptz)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

-- The original all-provider eligibility function is appropriate for a bounded
-- materialization scan. A single Bank candidate needs an indexed predicate.
-- Keep these Bank checks equivalent to its verified held-receipt branch.
create function app.telegram_cbe_bank_verified_hold_notice_eligible(
  p_candidate_id uuid)
returns boolean language plpgsql stable security definer
set search_path = pg_catalog as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime',
    'fetanagent_owner_control_runtime') or p_candidate_id is null then
    raise exception using errcode='42501',
      message='CBE Bank review notice eligibility is unavailable.';
  end if;
  return exists (
    select 1
    from app.cbe_bank_deposit_candidates candidate
    join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id=candidate.id
      and lookup.status='held_review'
      and lookup.last_reason in ('payment_stale','owner_pause',
        'old_receiver','settlement_failed')
    join app.cbe_bank_review_holds hold on hold.candidate_id=candidate.id
      and hold.reason_code=lookup.last_reason
    join app.cbe_bank_receipt_observations observation
      on observation.candidate_id=candidate.id
      and observation.reference_fingerprint=candidate.reference_fingerprint
    join app.receiver_accounts receiver
      on receiver.id=observation.receiver_account_id
      and receiver.provider_id=candidate.payment_provider_id
      and receiver.version=observation.receiver_account_version
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    where candidate.id=p_candidate_id
      and observation.amount_minor between 2500 and 2500000
      and observation.currency_code='ETB'
      and observation.occurred_at<=pg_catalog.statement_timestamp()
      and observation.occurred_at<=candidate.submitted_at+interval '5 minutes'
      and (lookup.last_reason<>'payment_stale'
        or (observation.receiver_account_id=candidate.receiver_account_id
          and observation.receiver_account_version=candidate.receiver_account_version
          and (observation.occurred_at<candidate.submitted_at-interval '1 hour'
            or observation.retrieved_at>=observation.occurred_at+interval '1 hour')))
      and (lookup.last_reason<>'owner_pause'
        or app.owner_payment_has_pause_history('cbe_bank',
          candidate.submitted_at,observation.occurred_at))
      and (lookup.last_reason<>'settlement_failed'
        or (observation.receiver_account_id=candidate.receiver_account_id
          and observation.receiver_account_version=candidate.receiver_account_version))
      and (lookup.last_reason<>'old_receiver'
        or (observation.receiver_account_id<>candidate.receiver_account_id
          or observation.receiver_account_version<>candidate.receiver_account_version
          or receiver.status<>'active' or receiver.retired_at is not null))
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id=candidate.id)
      and not exists (select 1 from app.cbe_bank_deposit_candidates earlier
        where earlier.payment_provider_id=candidate.payment_provider_id
          and earlier.reference_fingerprint=candidate.reference_fingerprint
          and (earlier.recorded_at,earlier.id)<(candidate.recorded_at,candidate.id))
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
        where resolution.payment_provider_id=candidate.payment_provider_id
          and resolution.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id=candidate.payment_provider_id
          and resolution.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=candidate.payment_provider_id
          and credit.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=candidate.payment_provider_id
          and owner_case.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (
        select 1 from app.telegram_deposit_outcome_deliveries terminal
        where terminal.bank_candidate_id=candidate.id
          and terminal.notification_stage in
            ('final','manual_final','manual_correction')
          and terminal.status in ('pending','leased','sent')
          and terminal.outcome_code in
            ('credited','rejected','not_credited','old_rejected',
             'wrong_receiver','invalid_reference','already_used')
      )
  );
end;
$$;
alter function app.telegram_cbe_bank_verified_hold_notice_eligible(uuid)
  owner to postgres;
revoke all on function app.telegram_cbe_bank_verified_hold_notice_eligible(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

do $patch_claim$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_old text;
  v_new text;
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null then
    raise exception 'The reviewed Telegram notification claim is unavailable.';
  end if;
  v_old:=$anchor$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
        where eligible.bank_candidate_id=candidate.id))$anchor$;
  v_new:=$replacement$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and app.telegram_cbe_bank_verified_hold_notice_eligible(candidate.id))$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The CBE Bank final-review guard changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);

  v_old:=$anchor$     and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
       where eligible.bank_candidate_id=delivery.bank_candidate_id);$anchor$;
  v_new:=$replacement$     and app.telegram_cbe_bank_verified_hold_notice_eligible(
       delivery.bank_candidate_id);$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The queued CBE Bank negative-outcome guard changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);

  v_old:='  perform app.materialize_telegram_deposit_review_notices();';
  v_new:=$replacement$  if app.claim_telegram_deposit_review_notice_scan(v_now) then
    perform app.materialize_telegram_deposit_review_notices();
  end if;$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The review notice materialization call changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_claim$;

do $patch_owner_list$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'
      ::pg_catalog.regprocedure);
  v_old text:=$anchor$exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
            where eligible.bank_candidate_id=facts.candidate_id)$anchor$;
  v_new text:='app.telegram_cbe_bank_verified_hold_notice_eligible(facts.candidate_id)';
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>2*pg_catalog.length(v_old) then
    raise exception 'The CBE Bank Owner review presentation changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_owner_list$;

comment on function app.claim_telegram_deposit_review_notice_scan(timestamptz) is
  'Private nonblocking ten-second cadence for the cross-method review-notice scan.';
comment on function app.telegram_cbe_bank_verified_hold_notice_eligible(uuid) is
  'Indexed Bank candidate predicate equivalent to the verified held-receipt review branch.';
commit;
