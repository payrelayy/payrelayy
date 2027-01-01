-- A 1win credit may be prepared only from an exact authoritative source match
-- through the shared one-use claim. Paid holds reserve the same evidence
-- globally and never enqueue KemerBet execute_deposit work. No grants here.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_verified_payment_lineages (
  candidate_id uuid primary key references app.onewin_payment_proof_candidates(id)
    on delete restrict,
  payment_session_id uuid not null unique references app.onewin_payment_sessions(id)
    on delete restrict,
  provider_payment_evidence_id uuid not null unique
    references app.provider_payment_evidence(id) on delete restrict,
  opening_id uuid not null unique references app.onewin_verified_payment_openings(id)
    on delete restrict,
  deposit_intent_id uuid not null unique references app.deposit_intents(id)
    on delete restrict,
  deposit_submission_id uuid not null unique references app.deposit_submissions(id)
    on delete restrict,
  verification_attempt_id uuid not null unique
    references app.deposit_verification_attempts(id) on delete restrict,
  payment_claim_id uuid not null unique references app.deposit_payment_claims(id)
    on delete restrict,
  credit_target_id uuid not null unique references app.onewin_credit_targets(id)
    on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger onewin_verified_payment_lineages_immutable
  before update or delete on app.onewin_verified_payment_lineages
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_verified_payment_lineages owner to postgres;
alter table app.onewin_verified_payment_lineages enable row level security;
alter table app.onewin_verified_payment_lineages force row level security;
revoke all on app.onewin_verified_payment_lineages
  from public,anon,authenticated,service_role;

-- The original preparation triggers were a hard deny. Replace them with
-- lineage guards that remain hard-deny while the 1win route CHECK is Off.
drop trigger onewin_target_inert_guard on app.onewin_credit_targets;
create function app.guard_onewin_credit_target()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_claim app.deposit_payment_claims%rowtype;
  v_intent app.deposit_intents%rowtype;
  v_opening app.onewin_verified_payment_openings%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_selection app.onewin_confirmed_user_ids%rowtype;
begin
  select claim.* into v_claim from app.deposit_payment_claims claim
   where claim.id=new.payment_claim_id and claim.deposit_intent_id=new.deposit_intent_id
   for share;
  select intent.* into v_intent from app.deposit_intents intent
   where intent.id=new.deposit_intent_id for share;
  select opening.* into v_opening from app.onewin_verified_payment_openings opening
   where opening.id=v_intent.onewin_verified_payment_opening_id for share;
  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
   where payment_session.id=v_opening.payment_session_id for share;
  select selection.* into v_selection from app.onewin_confirmed_user_ids selection
   where selection.id=new.selection_id for share;
  if session_user not in ('postgres',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime',
    'fetanagent_onewin_credit_runtime')
    or (new.target_version=1 and not exists (
      select 1 from app.onewin_route_control control
       where control.singleton and control.enabled))
    or v_claim.id is null or v_intent.id is null or v_opening.id is null
    or v_session.id is null or v_selection.id is null
    or not ((new.target_version=1 and v_intent.status='verified')
      or (new.target_version>1 and v_intent.status='execution_in_progress'))
    or v_session.deposit_intent_id is distinct from v_intent.id
    or v_claim.provider_payment_evidence_id<>v_opening.provider_payment_evidence_id
    or v_selection.customer_id<>v_session.customer_id
    or v_selection.customer_identity_id<>v_session.customer_identity_id
    or (new.target_version=1 and (new.selection_id<>v_session.selection_id
      or v_selection.purpose<>'selection'))
    or (new.target_version>1 and (v_selection.purpose<>'correction'
      or v_selection.correction_deposit_intent_id<>v_intent.id
      or not exists (select 1 from app.onewin_api_credit_attempts earlier
        join app.onewin_credit_targets target on target.id=earlier.target_id
        where target.payment_claim_id=v_claim.id
          and target.target_version=new.target_version-1
          and earlier.status='invalid_user_id')))
  then
    raise exception 'The 1win credit target lacks a verified one-use payment.';
  end if;
  if exists (select 1 from app.onewin_credit_targets prior
    where prior.payment_claim_id=v_claim.id and prior.selection_id=new.selection_id)
    or exists (select 1 from app.onewin_api_credit_attempts prior
      join app.onewin_credit_targets target on target.id=prior.target_id
      join app.onewin_confirmed_user_ids selected on selected.id=target.selection_id
      where target.payment_claim_id=v_claim.id and selected.user_id=v_selection.user_id
        and prior.status='invalid_user_id')
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_claim_id=v_claim.id) then
    raise exception 'The 1win claim cannot reuse an invalid or reviewed target.';
  end if;
  return new;
end;
$$;
create trigger onewin_credit_target_guard before insert on app.onewin_credit_targets
  for each row execute function app.guard_onewin_credit_target();
alter function app.guard_onewin_credit_target() owner to postgres;
revoke all on function app.guard_onewin_credit_target()
  from public,anon,authenticated,service_role;

create function app.route_verified_onewin_payment(
  p_candidate_id uuid,p_provider_payment_evidence_id uuid
) returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_binding app.onewin_payment_proof_event_bindings%rowtype;
  v_provider_code text;
  v_reason text;
  v_verification_mode app.feature_mode;
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_intent_id uuid:=pg_catalog.gen_random_uuid();
  v_opening_id uuid;
  v_submission_id uuid;
  v_verification_id uuid;
  v_claim_id uuid;
  v_target_id uuid;
begin
  if session_user not in ('postgres',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime')
    or p_candidate_id is null or p_provider_payment_evidence_id is null then
    raise exception using errcode='42501',
      message='The 1win verified payment route is unavailable.';
  end if;
  -- Reject obviously unrelated source tuples before taking the shared
  -- financial switch lock. The same facts are checked again under the
  -- evidence/candidate locks below, so this is only a fast preflight.
  if not exists (
    select 1 from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.provider_payment_evidence evidence
      on evidence.id=p_provider_payment_evidence_id
   where candidate.id=p_candidate_id
     and candidate.provider_code in ('telebirr','cbe_birr','cbe_bank')
     and payment_session.payment_provider_id=evidence.payment_provider_id
     and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
     and evidence.provider_final_status='completed') then
    return 'unavailable';
  end if;
  -- Legacy KemerBet claim acquisition takes payment_verification first and
  -- our shared INSERT guard then takes the evidence lock. Use that same order
  -- to avoid a cross-platform deadlock. No external call occurs here.
  select feature_switch.mode into v_verification_mode
    from app.feature_switches feature_switch
   where feature_switch.feature_key='payment_verification' for update;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:one-use-payment-evidence:'
      ||p_provider_payment_evidence_id::text,2027010122));
  select candidate.* into v_candidate from app.onewin_payment_proof_candidates candidate
   where candidate.id=p_candidate_id for update;
  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
   where payment_session.id=v_candidate.payment_session_id for update;
  select evidence.* into v_evidence from app.provider_payment_evidence evidence
   where evidence.id=p_provider_payment_evidence_id for key share;
  select policy.* into v_policy from app.onewin_deposit_amount_policies policy
   where policy.id=v_session.amount_policy_id
     and policy.version=v_session.amount_policy_version for share;
  select binding.* into v_binding from app.onewin_payment_proof_event_bindings binding
   where binding.origin_inbound_event_id=v_candidate.origin_inbound_event_id
     and binding.payment_session_id=v_session.id for share;
  select provider.code into v_provider_code from app.payment_providers provider
   where provider.id=v_session.payment_provider_id for share;
  if v_candidate.id is null or v_session.id is null or v_evidence.id is null
    or v_binding.origin_inbound_event_id is null or v_policy.id is null
    or v_provider_code is distinct from v_candidate.provider_code
    or v_evidence.payment_provider_id<>v_session.payment_provider_id
    or v_evidence.canonical_reference_fingerprint<>v_candidate.reference_fingerprint
    or v_evidence.provider_final_status<>'completed'
    or v_evidence.currency_code<>'ETB'
    or v_policy.minimum_amount_minor<>10000
    or v_policy.maximum_amount_minor<>2500000
    or v_policy.freshness_window_seconds<>3600
  then return 'unavailable'; end if;
  if v_candidate.duplicate_state<>'none'
    or v_candidate.proof_status='duplicate_review'
    or exists (select 1 from app.onewin_payment_proof_candidates earlier
      where earlier.payment_session_id=v_session.id
        and (earlier.submitted_at,earlier.id)<(v_candidate.submitted_at,v_candidate.id))
  then return 'duplicate'; end if;
  if v_candidate.provider_code='cbe_bank' then
    if not exists (select 1 from app.onewin_cbe_bank_receipt_observations observed
      join app.onewin_cbe_bank_lookup_jobs job on job.candidate_id=observed.candidate_id
      where observed.candidate_id=v_candidate.id and job.status='verified'
        and observed.reference_fingerprint=v_candidate.reference_fingerprint
        and observed.payment_provider_id=v_evidence.payment_provider_id
        and observed.receiver_account_id is not distinct from
          v_evidence.matched_receiver_account_id
        and observed.receiver_account_version is not distinct from
          v_evidence.matched_receiver_account_version
        and observed.amount_minor=v_evidence.amount_minor
        and observed.occurred_at=v_evidence.occurred_at)
    then return 'unavailable'; end if;
  elsif v_candidate.provider_code in ('telebirr','cbe_birr') then
    if not exists (select 1 from app.receiver_sms_payment_events sms
      where sms.provider_code=v_candidate.provider_code
        and sms.payment_provider_id=v_evidence.payment_provider_id
        and sms.reference_fingerprint=v_evidence.canonical_reference_fingerprint
        and sms.amount_minor=v_evidence.amount_minor
        and sms.occurred_at=v_evidence.occurred_at
        and sms.receiver_account_id is not distinct from
          v_evidence.matched_receiver_account_id
        and sms.receiver_account_version is not distinct from
          v_evidence.matched_receiver_account_version
        and not exists (select 1 from app.receiver_sms_payment_conflicts conflict
          where conflict.existing_event_id=sms.id))
    then return 'unavailable'; end if;
  else return 'unavailable'; end if;
  if exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_session_id=v_session.id
        and review.candidate_id=v_candidate.id
        and review.provider_payment_evidence_id=v_evidence.id)
  then return 'held_review'; end if;
  if exists (select 1 from app.onewin_verified_payment_lineages lineage
      where lineage.payment_session_id=v_session.id) then
    if exists (select 1 from app.onewin_verified_payment_lineages lineage
      where lineage.payment_session_id=v_session.id
        and lineage.candidate_id=v_candidate.id
        and lineage.provider_payment_evidence_id=v_evidence.id)
    then return 'settled'; end if;
    return 'duplicate';
  end if;
  if exists (select 1 from app.deposit_payment_claims claim
      where claim.provider_payment_evidence_id=v_evidence.id)
    or exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
      where reservation.provider_payment_evidence_id=v_evidence.id)
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_session_id=v_session.id)
  then return 'duplicate'; end if;
  if v_session.status not in ('proof_pending','expired_review') then
    return 'unavailable';
  end if;
  if v_evidence.matched_receiver_account_id is distinct from v_session.receiver_account_id
    or v_evidence.matched_receiver_account_version
      is distinct from v_session.receiver_account_version then
    v_reason:='receiver_mismatch';
  elsif v_evidence.amount_minor not between v_policy.minimum_amount_minor
      and v_policy.maximum_amount_minor then
    v_reason:='amount_out_of_range';
  elsif v_evidence.occurred_at<v_session.opened_at
    or v_evidence.occurred_at>v_candidate.submitted_at+interval '5 minutes'
    or v_evidence.occurred_at>v_now+interval '5 minutes' then
    v_reason:='source_ambiguity';
  elsif v_evidence.occurred_at+interval '1 hour'<=v_now
    or v_binding.late_review_required then
    v_reason:='payment_too_old';
  elsif not app.onewin_route_enabled_at(v_evidence.occurred_at)
    or exists (select 1 from app.onewin_route_control_history history
      where not history.enabled and history.changed_at>v_session.opened_at
        and history.changed_at<=v_now) then
    v_reason:='platform_off_at_payment';
  elsif v_binding.submission_review_required
    or not app.onewin_route_enabled_at(v_candidate.submitted_at)
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled) then
    v_reason:='platform_off_at_submission';
  elsif app.owner_payment_has_pause_history(v_provider_code,
      v_candidate.submitted_at,v_evidence.occurred_at) then
    v_reason:='method_off_at_payment';
  elsif v_candidate.provider_code in ('telebirr','cbe_birr') and exists (
    select 1 from app.onewin_receiver_sms_source_holds held
      where held.candidate_id=v_candidate.id
        and held.reason_code='no_receiver_sms_after_5m') then
    v_reason:='source_late_after_hold';
  elsif not exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code=v_provider_code and control.enabled)
    or not exists (select 1 from app.owner_deposit_availability control
      where control.singleton and control.enabled) then
    v_reason:='method_off_at_submission';
  elsif v_verification_mode is distinct from 'live' then
    v_reason:='global_pause_at_submission';
  end if;
  if v_reason is not null then
    insert into app.onewin_owner_review_cases(
      payment_session_id,candidate_id,provider_payment_evidence_id,
      reason_code,payment_amount_minor,payment_occurred_at,
      receiver_account_id,receiver_account_version
    ) values (
      v_session.id,v_candidate.id,v_evidence.id,v_reason,v_evidence.amount_minor,
      v_evidence.occurred_at,v_evidence.matched_receiver_account_id,
      v_evidence.matched_receiver_account_version
    );
    update app.onewin_payment_sessions
      set status='review',status_changed_at=v_now,updated_at=v_now
      where id=v_session.id;
    return 'held_review';
  end if;
  if v_policy.status<>'active'
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or v_now>=v_evidence.occurred_at+interval '1 hour' then
    return 'unavailable';
  end if;
  insert into app.onewin_verified_payment_openings(
    payment_session_id,candidate_id,provider_payment_evidence_id,
    deposit_intent_id
  ) values (v_session.id,v_candidate.id,v_evidence.id,v_intent_id)
  returning id into v_opening_id;
  insert into app.deposit_intents(
    id,customer_id,platform_id,player_account_id,payment_provider_id,
    receiver_account_id,deposit_policy_version_id,deposit_policy_version,
    expected_amount_minor,onewin_verified_payment_opening_id
  ) select v_intent_id,v_session.customer_id,platform.id,null,
      v_session.payment_provider_id,v_session.receiver_account_id,null,null,
      v_evidence.amount_minor,v_opening_id
      from app.platforms platform where platform.code='onewin';
  if not found then raise exception 'The 1win platform is unavailable.'; end if;
  update app.onewin_payment_sessions
    set deposit_intent_id=v_intent_id,authoritative_amount_minor=v_evidence.amount_minor,
        status='verified',status_changed_at=v_now,updated_at=v_now
    where id=v_session.id and deposit_intent_id is null;
  if not found then raise exception 'The 1win session was already linked.'; end if;
  update app.deposit_intents set status='verification_pending' where id=v_intent_id;
  insert into app.deposit_submissions(
    deposit_intent_id,submission_number,submitted_reference_ciphertext,
    submitted_reference_fingerprint,submitted_reference_masked,
    reference_encryption_key_version,status,origin_inbound_event_id,submitted_at
  ) values (v_intent_id,1,v_candidate.reference_ciphertext,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.reference_key_version,'received',
    v_candidate.origin_inbound_event_id,v_candidate.submitted_at)
  returning id into v_submission_id;
  update app.deposit_submissions set status='verification_enqueued'
    where id=v_submission_id;
  insert into app.deposit_verification_attempts(
    deposit_intent_id,deposit_submission_id,attempt_number,outcome,
    provider_payment_evidence_id,adapter_version,response_digest,
    started_at,completed_at
  ) values (v_intent_id,v_submission_id,1,'verified',v_evidence.id,
    'onewin-authoritative-source-v1',v_evidence.evidence_digest,
    v_candidate.submitted_at,v_now)
  returning id into v_verification_id;
  v_claim_id:=app.claim_verified_deposit_payment(
    v_intent_id,v_verification_id,v_evidence.id);
  insert into app.onewin_credit_targets(
    deposit_intent_id,payment_claim_id,selection_id,target_version
  ) values (v_intent_id,v_claim_id,v_session.selection_id,1)
  returning id into v_target_id;
  insert into app.onewin_verified_payment_lineages(
    candidate_id,payment_session_id,provider_payment_evidence_id,
    opening_id,deposit_intent_id,deposit_submission_id,
    verification_attempt_id,payment_claim_id,credit_target_id
  ) values (v_candidate.id,v_session.id,v_evidence.id,v_opening_id,
    v_intent_id,v_submission_id,v_verification_id,v_claim_id,v_target_id);
  return 'settled';
end;
$$;
alter function app.route_verified_onewin_payment(uuid,uuid) owner to postgres;
revoke all on function app.route_verified_onewin_payment(uuid,uuid)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;
commit;
