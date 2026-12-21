-- A routine credit with an uncertain post-fence outcome remains one-use. When
-- the Owner has checked KemerBet history and already credited the exact Player
-- outside FetanAgent, record that fact without asserting automatic success.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

create function app.owner_can_record_fenced_outside_credit(
  p_actor_auth_user_id uuid, p_candidate_id uuid
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if session_user <> 'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  if p_candidate_id is null then return false; end if;

  return exists (
    select 1
    from app.receiver_sms_deposit_candidates candidate
    join app.receiver_sms_settlement_lineages lineage
      on lineage.candidate_id = candidate.id
    join app.receiver_sms_payment_events sms
      on sms.id = lineage.payment_event_id
        and sms.provider_code = candidate.provider_code
        and sms.payment_provider_id = candidate.payment_provider_id
        and sms.reference_fingerprint = candidate.reference_fingerprint
    join app.deposit_intents intent
      on intent.id = lineage.deposit_intent_id
        and intent.payment_provider_id = sms.payment_provider_id
        and intent.player_account_id = candidate.player_account_id
        and intent.receiver_account_id = sms.receiver_account_id
        and intent.expected_amount_minor = sms.amount_minor
    join app.deposit_submissions submission
      on submission.id = lineage.deposit_submission_id
        and submission.deposit_intent_id = intent.id
        and submission.status = 'verified'
        and submission.submitted_reference_fingerprint = candidate.reference_fingerprint
    join app.provider_payment_evidence evidence
      on evidence.id = lineage.provider_payment_evidence_id
        and evidence.payment_provider_id = sms.payment_provider_id
        and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint
        and evidence.amount_minor = sms.amount_minor
        and evidence.matched_receiver_account_id = sms.receiver_account_id
    join app.deposit_payment_claims payment_claim
      on payment_claim.id = lineage.deposit_payment_claim_id
        and payment_claim.deposit_intent_id = intent.id
        and payment_claim.provider_payment_evidence_id = evidence.id
    join app.deposit_jobs execution_job
      on execution_job.id = lineage.execution_job_id
        and execution_job.deposit_intent_id = intent.id
        and execution_job.job_kind = 'execute_deposit'
        and execution_job.status = 'succeeded'
        and execution_job.attempt_count = 1
    join app.deposit_execution_attempts attempt
      on attempt.deposit_job_id = execution_job.id
        and attempt.deposit_intent_id = intent.id
        and attempt.status = 'review_required'
        and attempt.routine_review_isolated
        and attempt.final_action_fenced_at is not null
        and attempt.reconciliation_required_at is not null
        and attempt.resolved_at is not null
    join app.routine_telebirr_execution_bindings binding
      on binding.execution_job_id = execution_job.id
        and binding.deposit_intent_id = intent.id
        and binding.deposit_payment_claim_id = payment_claim.id
    join app.deposit_review_cases review
      on review.deposit_intent_id = intent.id
        and review.review_kind = 'execution'
        and review.status in ('open','assigned')
        and review.reason_code in ('execution_uncertain','reconciliation_uncertain')
    where candidate.id = p_candidate_id
      and intent.status = 'execution_review'
      and exists (select 1 from app.deposit_jobs reconciliation_job
        where reconciliation_job.deposit_intent_id = intent.id
          and reconciliation_job.job_kind = 'reconcile_execution'
          and reconciliation_job.status = 'succeeded')
      and exists (select 1 from app.execution_reconciliations reconciliation
        where reconciliation.deposit_execution_attempt_id = attempt.id
          and reconciliation.outcome = 'ambiguous'
          and reconciliation.reason_code = 'agent_history_ambiguous')
      and not exists (select 1 from app.execution_reconciliations reconciliation
        where reconciliation.deposit_execution_attempt_id = attempt.id
          and reconciliation.outcome = 'confirmed_executed')
      and not exists (select 1 from app.deposit_execution_attempts other_attempt
        where other_attempt.deposit_intent_id = intent.id
          and other_attempt.id <> attempt.id)
      and not exists (select 1 from app.routine_telebirr_dispatch_evidence dispatch
        where dispatch.execution_attempt_id = attempt.id)
      and not exists (select 1 from app.routine_telebirr_modal_confirmations modal
        where modal.execution_attempt_id = attempt.id)
      and not exists (select 1 from app.routine_telebirr_history_confirmations history
        where history.execution_attempt_id = attempt.id)
      and not exists (select 1 from app.deposit_jobs active_job
        where active_job.deposit_intent_id = intent.id
          and active_job.status in ('queued','retry_wait','leased'))
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.receiver_sms_deposit_candidates earlier
        where earlier.provider_code = candidate.provider_code
          and earlier.reference_fingerprint = candidate.reference_fingerprint
          and (earlier.submitted_at,earlier.id) < (candidate.submitted_at,candidate.id))
      and not exists (select 1
        from app.receiver_sms_settlement_lineages other_lineage
        join app.receiver_sms_deposit_candidates other_candidate
          on other_candidate.id = other_lineage.candidate_id
        join app.deposit_intents other_intent
          on other_intent.id = other_lineage.deposit_intent_id
        where other_candidate.payment_provider_id = candidate.payment_provider_id
          and other_candidate.reference_fingerprint = candidate.reference_fingerprint
          and other_intent.status = 'executed')
  );
end;
$$;
alter function app.owner_can_record_fenced_outside_credit(uuid,uuid) owner to postgres;
revoke all on function app.owner_can_record_fenced_outside_credit(uuid,uuid)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.owner_can_record_fenced_outside_credit(uuid,uuid)
  to fetanagent_owner_control;

create function app.record_owner_fenced_outside_credit(
  p_actor_auth_user_id uuid, p_candidate_id uuid,
  p_player_credited_confirmed boolean, p_original_attempt_reviewed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_candidate app.receiver_sms_deposit_candidates%rowtype;
  v_sms app.receiver_sms_payment_events%rowtype;
  v_case app.owner_manual_payment_cases%rowtype;
  v_intent_id uuid;
begin
  if session_user <> 'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_candidate_id is null
    or p_player_credited_confirmed is distinct from true
    or p_original_attempt_reviewed is distinct from true then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active'
    for share;
  if v_actor_id is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing', 20261004));
  select * into v_candidate from app.receiver_sms_deposit_candidates candidate
    where candidate.id = p_candidate_id for share;
  if v_candidate.id is null then
    raise exception 'The submitted payment is unavailable.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    v_candidate.provider_code || ':' || v_candidate.reference_fingerprint, 20261021));
  select * into v_case from app.owner_manual_payment_cases owner_case
    where owner_case.payment_provider_id = v_candidate.payment_provider_id
      and owner_case.reference_fingerprint = v_candidate.reference_fingerprint for share;
  if v_case.id is not null then
    if v_case.candidate_id = v_candidate.id and v_case.status = 'manually_credited'
      and exists (select 1 from app.deposit_review_cases review
        join app.receiver_sms_settlement_lineages lineage
          on lineage.deposit_intent_id = review.deposit_intent_id
        where lineage.candidate_id = v_candidate.id
          and review.review_kind = 'execution'
          and review.status = 'resolved'
          and review.resolution_code = 'owner_outside_credit_auto_uncertain') then
      return pg_catalog.jsonb_build_object('caseId',v_case.id,'status',v_case.status);
    end if;
    raise exception 'The payment reference already has an Owner decision.';
  end if;

  select lineage.deposit_intent_id into v_intent_id
    from app.receiver_sms_settlement_lineages lineage
    where lineage.candidate_id = v_candidate.id;
  if v_intent_id is null then
    raise exception 'The automatic credit review is unavailable.';
  end if;
  perform 1 from app.deposit_intents intent where intent.id = v_intent_id for update;
  perform 1 from app.deposit_jobs job where job.deposit_intent_id = v_intent_id for update;
  perform 1 from app.deposit_execution_attempts attempt
    where attempt.deposit_intent_id = v_intent_id for update;
  perform 1 from app.deposit_review_cases review
    where review.deposit_intent_id = v_intent_id and review.review_kind = 'execution'
    for update;
  if not app.owner_can_record_fenced_outside_credit(p_actor_auth_user_id,v_candidate.id) then
    raise exception 'The fenced automatic credit is not ready for reviewed outside credit.';
  end if;
  select sms.* into v_sms from app.receiver_sms_payment_events sms
    join app.receiver_sms_settlement_lineages lineage
      on lineage.payment_event_id = sms.id
    where lineage.candidate_id = v_candidate.id
      and sms.provider_code = v_candidate.provider_code
      and sms.reference_fingerprint = v_candidate.reference_fingerprint
      and sms.payment_provider_id = v_candidate.payment_provider_id for share of sms;
  if v_sms.id is null then
    raise exception 'The signed receiving-phone payment is unavailable.';
  end if;

  insert into app.owner_manual_payment_cases
    (provider_code,payment_provider_id,reference_fingerprint,reference_masked,
      candidate_id,payment_event_id,status,amount_minor,receiver_account_id,
      receiver_account_version,decided_by_admin_id,completed_by_admin_id,
      completed_at,bank_payment_confirmed)
  values (v_candidate.provider_code,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.id,v_sms.id,'manually_credited',v_sms.amount_minor,
    v_sms.receiver_account_id,v_sms.receiver_account_version,
    v_actor_id,v_actor_id,pg_catalog.clock_timestamp(),false)
  returning * into v_case;

  update app.deposit_review_cases review
    set status = 'resolved', resolution_code = 'owner_outside_credit_auto_uncertain',
      assigned_admin_id = v_actor_id
    where review.deposit_intent_id = v_intent_id
      and review.review_kind = 'execution'
      and review.status in ('open','assigned');
  if not found then raise exception 'The automatic credit review changed.'; end if;
  perform app.queue_owner_manual_payment_outcome(v_candidate.id,'credited',v_sms.amount_minor);
  return pg_catalog.jsonb_build_object('caseId',v_case.id,'status',v_case.status);
end;
$$;
alter function app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)
  owner to postgres;
revoke all on function app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)
  to fetanagent_owner_control;

commit;
