-- 1win wallet proofs use the existing signed paired-phone source, but never
-- enter the KemerBet receiver-SMS settlement or execution-job route. A source
-- hold is not proof of payment. The 1win route and this function stay ungranted
-- until the separately reviewed financial activation.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

-- Polls need the oldest wallet proof across both sources; the older
-- provider/reference index cannot serve that order.
create index onewin_wallet_candidate_settlement_order_idx
  on app.onewin_payment_proof_candidates(submitted_at,id)
  where provider_code in ('telebirr','cbe_birr');

create table app.onewin_receiver_sms_source_holds (
  candidate_id uuid not null references app.onewin_payment_proof_candidates(id) on delete restrict,
  reason_code text not null check (reason_code in (
    'no_receiver_sms_after_5m','signed_source_conflict',
    'evidence_mismatch','duplicate_payment')),
  payment_event_id uuid references app.receiver_sms_payment_events(id) on delete restrict,
  held_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key(candidate_id,reason_code),
  constraint onewin_receiver_sms_source_hold_event_shape check (
    (reason_code='no_receiver_sms_after_5m' and payment_event_id is null)
    or (reason_code<>'no_receiver_sms_after_5m' and payment_event_id is not null)
  )
);
create index onewin_receiver_sms_source_holds_event_idx
  on app.onewin_receiver_sms_source_holds(payment_event_id)
  where payment_event_id is not null;
create trigger onewin_receiver_sms_source_holds_immutable
  before update or delete on app.onewin_receiver_sms_source_holds
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_receiver_sms_source_holds owner to postgres;
alter table app.onewin_receiver_sms_source_holds enable row level security;
alter table app.onewin_receiver_sms_source_holds force row level security;
revoke all on app.onewin_receiver_sms_source_holds
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_receiver_sms_settlement_results (
  candidate_id uuid primary key references app.onewin_payment_proof_candidates(id) on delete restrict,
  payment_event_id uuid not null references app.receiver_sms_payment_events(id) on delete restrict,
  provider_payment_evidence_id uuid not null
    references app.provider_payment_evidence(id) on delete restrict,
  outcome text not null check (outcome in ('settled','held_review','duplicate')),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create unique index onewin_receiver_sms_one_settled_event_idx
  on app.onewin_receiver_sms_settlement_results(payment_event_id)
  where outcome='settled';
create trigger onewin_receiver_sms_settlement_results_immutable
  before update or delete on app.onewin_receiver_sms_settlement_results
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_receiver_sms_settlement_results owner to postgres;
alter table app.onewin_receiver_sms_settlement_results enable row level security;
alter table app.onewin_receiver_sms_settlement_results force row level security;
revoke all on app.onewin_receiver_sms_settlement_results
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

-- An unavailable shared route should not pin the oldest source indefinitely.
-- This table delays only a subsequent read; it does not claim or consume money.
create table app.onewin_receiver_sms_settlement_retries (
  candidate_id uuid primary key references app.onewin_payment_proof_candidates(id) on delete restrict,
  retry_after timestamptz not null,
  unavailable_count integer not null check (unavailable_count > 0),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table app.onewin_receiver_sms_settlement_retries owner to postgres;
alter table app.onewin_receiver_sms_settlement_retries enable row level security;
alter table app.onewin_receiver_sms_settlement_retries force row level security;
revoke all on app.onewin_receiver_sms_settlement_retries
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.settle_next_onewin_receiver_sms_match()
returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_event app.receiver_sms_payment_events%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_result text;
begin
  if session_user not in ('postgres','fetanagent_onewin_receiver_sms_settlement_runtime') then
    raise exception using errcode='42501',message='1win receiver SMS settlement is unavailable.';
  end if;
  -- Route Off stops new admissions, not settlement of an already-bound paid
  -- proof. The shared policy records any intervening Off interval for Owner
  -- review instead of silently reviving auto credit after resume.
  if not exists (select 1 from app.onewin_payment_source_controls source_control
      where source_control.provider_code='telebirr' and source_control.ready)
    and not exists (select 1 from app.onewin_payment_source_controls source_control
      where source_control.provider_code='cbe_birr' and source_control.ready) then
    return 'disabled';
  end if;

  -- Source facts take priority over the five-minute missing-source timer.
  -- A prior missing-source hold remains visible to the shared policy so a
  -- delayed signed event can only enter paid Owner review, not auto-credit.
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.onewin_payment_source_controls source_control
      on source_control.provider_code=candidate.provider_code and source_control.ready
    join app.receiver_sms_payment_events event
      on event.provider_code=candidate.provider_code
     and event.reference_fingerprint=candidate.reference_fingerprint
    left join app.onewin_receiver_sms_settlement_retries retry
      on retry.candidate_id=candidate.id
   where candidate.provider_code in ('telebirr','cbe_birr')
     and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
     and payment_session.status in ('proof_pending','expired_review')
     and event.occurred_at<=v_now
     and (retry.retry_after is null or retry.retry_after<=v_now)
     and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
       where result.candidate_id=candidate.id)
     and not exists (select 1 from app.onewin_receiver_sms_source_holds hold
       where hold.candidate_id=candidate.id
         and hold.reason_code<>'no_receiver_sms_after_5m')
   order by candidate.submitted_at,candidate.id
   limit 1 for update of candidate skip locked;

  if v_candidate.id is null then
    -- This timer reports missing authority, not a rejected or paid transfer.
    -- The immutable hold also prevents a delayed source from auto-crediting.
    select candidate.* into v_candidate
      from app.onewin_payment_proof_candidates candidate
      join app.onewin_payment_sessions payment_session
        on payment_session.id=candidate.payment_session_id
      join app.onewin_payment_source_controls source_control
        on source_control.provider_code=candidate.provider_code and source_control.ready
     where candidate.provider_code in ('telebirr','cbe_birr')
       and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
       and payment_session.status in ('proof_pending','expired_review')
       and candidate.submitted_at<=v_now-interval '5 minutes'
       and not exists (select 1 from app.receiver_sms_payment_events event
         where event.provider_code=candidate.provider_code
           and event.reference_fingerprint=candidate.reference_fingerprint)
       and not exists (select 1 from app.onewin_receiver_sms_source_holds hold
         where hold.candidate_id=candidate.id)
       and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
         where result.candidate_id=candidate.id)
     order by candidate.submitted_at,candidate.id
     limit 1 for update of candidate skip locked;
    if v_candidate.id is null then return 'empty'; end if;
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code)
      values(v_candidate.id,'no_receiver_sms_after_5m');
    return 'held_review';
  end if;

  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
    where payment_session.id=v_candidate.payment_session_id for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    v_candidate.provider_code || ':' || v_candidate.reference_fingerprint,20261021));
  select event.* into v_event from app.receiver_sms_payment_events event
    where event.provider_code=v_candidate.provider_code
      and event.reference_fingerprint=v_candidate.reference_fingerprint for share;
  if v_event.id is null then return 'empty'; end if;
  if exists (select 1 from app.receiver_sms_payment_conflicts conflict
       where conflict.existing_event_id=v_event.id)
    or not exists (select 1 from app.routine_telebirr_device_enrollments enrollment
       where enrollment.id=v_event.device_enrollment_id
         and enrollment.device_id=v_event.device_id
         and enrollment.device_key_id=v_event.device_key_id
         and enrollment.device_public_key_spki_sha256=v_event.device_public_key_spki_sha256
         and enrollment.valid_from<=v_event.observed_at
         and enrollment.valid_until>v_now
         and not exists (select 1 from app.routine_telebirr_device_enrollment_revocations revocation
           where revocation.enrollment_id=enrollment.id)) then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'signed_source_conflict',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;

  -- The source event has already passed the paired-phone signature and exact
  -- enrolled receiver binding at ingestion. Reuse the globally unique provider
  -- fingerprint when an older platform route materialized the same payment.
  insert into app.provider_payment_evidence(
    payment_provider_id,canonical_reference_ciphertext,
    canonical_reference_fingerprint,canonical_reference_masked,
    reference_encryption_key_version,evidence_source,provider_final_status,
    amount_minor,currency_code,occurred_at,matched_receiver_account_id,
    matched_receiver_account_version,evidence_digest,adapter_version,
    normalization_version,retrieved_at
  ) values (
    v_event.payment_provider_id,v_candidate.reference_ciphertext,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.reference_key_version,'receiver_sms','completed',
    v_event.amount_minor,'ETB',v_event.occurred_at,v_event.receiver_account_id,
    v_event.receiver_account_version,v_event.event_body_digest,
    'receiver-sms-paired-phone-v1','receiver-sms-v1',v_now
  ) on conflict (payment_provider_id,canonical_reference_fingerprint) do nothing;
  select evidence.* into v_evidence from app.provider_payment_evidence evidence
    where evidence.payment_provider_id=v_event.payment_provider_id
      and evidence.canonical_reference_fingerprint=v_candidate.reference_fingerprint
    for share;
  if v_evidence.id is null
    or v_evidence.provider_final_status<>'completed'
    or v_evidence.amount_minor<>v_event.amount_minor
    or v_evidence.currency_code<>'ETB'
    or v_evidence.occurred_at<>v_event.occurred_at
    or v_evidence.matched_receiver_account_id is distinct from v_event.receiver_account_id
    or v_evidence.matched_receiver_account_version is distinct from v_event.receiver_account_version then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'evidence_mismatch',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;

  v_result:=app.route_verified_onewin_payment(v_candidate.id,v_evidence.id);
  if v_result='unavailable' then
    insert into app.onewin_receiver_sms_settlement_retries(
      candidate_id,retry_after,unavailable_count,updated_at)
    values(v_candidate.id,v_now+interval '15 seconds',1,v_now)
    on conflict (candidate_id) do update
      set unavailable_count=least(1000000,
            app.onewin_receiver_sms_settlement_retries.unavailable_count+1),
          retry_after=v_now+interval '15 seconds',updated_at=v_now;
    return 'empty';
  end if;
  if v_result not in ('settled','held_review','duplicate') or v_result is null then
    raise exception 'The shared 1win payment router returned an unknown outcome.';
  end if;
  insert into app.onewin_receiver_sms_settlement_results(
    candidate_id,payment_event_id,provider_payment_evidence_id,outcome)
  values(v_candidate.id,v_event.id,v_evidence.id,v_result);
  if v_result='duplicate' then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'duplicate_payment',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;
  return v_result;
end;
$$;
alter function app.settle_next_onewin_receiver_sms_match() owner to postgres;
revoke all on function app.settle_next_onewin_receiver_sms_match()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
comment on function app.settle_next_onewin_receiver_sms_match() is
  'Dormant one-at-a-time 1win wallet source matcher. Signed SMS materializes one shared evidence, then the common claim policy decides credit or paid review. No legacy execution job.';

commit;
