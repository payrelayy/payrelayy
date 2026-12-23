-- Bank jobs enter the same fenced Companion lane only through their immutable receipt,
-- submission, global claim and one-shot job lineage. The existing assessor is preserved.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create function app.assess_cbe_bank_execution_job(p_execution_job_id uuid)
returns table (authorization_id uuid, platform_agent_account_id uuid,
  deposit_intent_id uuid, deposit_payment_claim_id uuid, player_id text,
  amount_minor bigint, currency_code text)
language sql stable security definer set search_path = '' set join_collapse_limit = 1 as $$
  select authority.id, authority.platform_agent_account_id, intent.id, claim.id,
    player.player_id, observation.amount_minor, observation.currency_code::text
  from app.cbe_bank_route_control control
  join app.routine_telebirr_processing_events policy_event
    on policy_event.event_sequence = (select pg_catalog.max(latest.event_sequence)
      from app.routine_telebirr_processing_events latest)
    and policy_event.event_kind = 'authorize'
  join app.routine_telebirr_processing_authorizations authority
    on authority.id = policy_event.authorization_id
  join app.admin_users owner_user on owner_user.id = authority.authorized_by_admin_id
    and owner_user.role = 'owner' and owner_user.status = 'active'
  join app.platform_agent_accounts agent on agent.id = authority.platform_agent_account_id
    and agent.status = 'active'
  join app.platforms platform on platform.id = agent.platform_id
    and platform.code = 'kemerbet' and platform.status = 'active'
  join app.deposit_jobs job on job.id = p_execution_job_id
    and job.job_kind = 'execute_deposit' and job.status = 'queued'
    and job.max_attempts = 1 and job.attempt_count = 0
    and job.lease_token is null and job.created_at >= authority.authorized_at
  join app.cbe_bank_settlement_lineages lineage on lineage.execution_job_id = job.id
  join app.cbe_bank_intent_openings opening on opening.id = lineage.opening_id
    and opening.deposit_intent_id = lineage.deposit_intent_id
    and opening.candidate_id = lineage.candidate_id
    and opening.observation_id = lineage.observation_id
    and opening.authorization_id = authority.id
  join app.cbe_bank_deposit_candidates candidate on candidate.id = lineage.candidate_id
  join app.cbe_bank_receipt_observations observation on observation.id = lineage.observation_id
    and observation.candidate_id = candidate.id
    and observation.reference_fingerprint = candidate.reference_fingerprint
    and observation.receiver_account_id = candidate.receiver_account_id
    and observation.receiver_account_version = candidate.receiver_account_version
  join app.cbe_bank_lookup_jobs lookup_job on lookup_job.candidate_id = candidate.id
    and lookup_job.status in ('verified','settled')
  join app.deposit_intents intent on intent.id = job.deposit_intent_id
    and intent.id = lineage.deposit_intent_id
    and intent.cbe_bank_opening_id = opening.id
    and intent.platform_id = platform.id
    and intent.status = 'execution_pending' and intent.verified_at is not null
    and intent.opened_at = observation.occurred_at
    and intent.payment_deadline_at = observation.occurred_at + interval '1 hour'
    and intent.expected_amount_minor = observation.amount_minor
    and intent.payment_provider_id = candidate.payment_provider_id
    and intent.receiver_account_id = observation.receiver_account_id
    and intent.receiver_account_version = observation.receiver_account_version
    and intent.player_account_id = candidate.player_account_id
    and intent.customer_id = candidate.submitting_customer_id
  join app.payment_providers provider on provider.id = intent.payment_provider_id
    and provider.code = 'cbe_bank' and provider.status = 'active'
  join app.deposit_policy_versions policy on policy.id = authority.deposit_policy_version_id
    and policy.id = intent.deposit_policy_version_id
    and policy.version = intent.deposit_policy_version
    and policy.status = 'active'
    and policy.minimum_amount_minor = authority.minimum_amount_minor
    and policy.maximum_amount_minor = authority.maximum_amount_minor
    and policy.freshness_window_seconds = authority.freshness_window_seconds
    and intent.minimum_amount_minor = policy.minimum_amount_minor
    and intent.maximum_amount_minor = policy.maximum_amount_minor
    and intent.freshness_window_seconds = policy.freshness_window_seconds
  join app.customer_platform_players player on player.id = intent.player_account_id
    and player.platform_id = platform.id and player.status = 'active'
    and player.validation_status = 'valid'
  join app.player_deposit_eligibility_decisions eligibility
    on eligibility.id = intent.player_deposit_eligibility_decision_id
    and eligibility.player_account_id = player.id
    and eligibility.decision_version = (select pg_catalog.max(decision.decision_version)
      from app.player_deposit_eligibility_decisions decision
      where decision.player_account_id = player.id)
    and eligibility.decision_version = (select pg_catalog.count(*)
      from app.player_deposit_eligibility_decisions decision
      where decision.player_account_id = player.id)
    and eligibility.decision = 'eligible'
    and eligibility.player_account_updated_at_snapshot is not distinct from player.updated_at
  join app.deposit_payment_claims claim on claim.id = lineage.deposit_payment_claim_id
    and claim.deposit_intent_id = intent.id
    and claim.provider_payment_evidence_id = lineage.provider_payment_evidence_id
  join app.deposit_verification_attempts verification
    on verification.id = claim.verification_attempt_id
    and verification.deposit_intent_id = intent.id
    and verification.outcome = 'verified'
    and verification.provider_payment_evidence_id = claim.provider_payment_evidence_id
  join app.deposit_submissions submission on submission.id = lineage.deposit_submission_id
    and submission.id = verification.deposit_submission_id
    and submission.deposit_intent_id = intent.id
    and submission.status = 'verified'
    and submission.submitted_at = candidate.submitted_at
    and submission.submitted_reference_fingerprint = candidate.reference_fingerprint
  join app.provider_payment_evidence evidence
    on evidence.id = lineage.provider_payment_evidence_id
    and evidence.payment_provider_id = provider.id
    and evidence.evidence_source = 'provider_receipt_lookup'
    and evidence.provider_final_status = 'completed'
    and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint
    and evidence.evidence_digest = observation.pdf_sha256
    and evidence.amount_minor = observation.amount_minor
    and evidence.currency_code = intent.currency_code
    and evidence.occurred_at = observation.occurred_at
    and evidence.matched_receiver_account_id = observation.receiver_account_id
    and evidence.matched_receiver_account_version = observation.receiver_account_version
  join app.receiver_accounts receiver on receiver.id = observation.receiver_account_id
    and receiver.provider_id = provider.id
    and receiver.version = observation.receiver_account_version
    and receiver.status = 'active' and receiver.retired_at is null
    and receiver.account_holder_name = intent.receiver_account_holder_name_snapshot
  where control.singleton and control.enabled
    and candidate.submitted_at >= control.cutover_at
    and observation.occurred_at >= control.cutover_at
    and observation.occurred_at <= candidate.submitted_at + interval '5 minutes'
    and observation.occurred_at >= candidate.submitted_at - interval '1 hour'
    and pg_catalog.statement_timestamp() < observation.occurred_at + interval '1 hour'
    and observation.amount_minor between authority.minimum_amount_minor
      and authority.maximum_amount_minor
    and authority.authorized_at <= observation.occurred_at
    and not exists (select 1 from app.cbe_bank_review_holds held
      where held.candidate_id = candidate.id)
    and not exists (select 1 from app.private_live_deposit_pilot_reservations reservation
      where reservation.deposit_intent_id = intent.id)
    and not exists (select 1 from app.deposit_execution_attempts attempt
      where attempt.deposit_intent_id = intent.id)
    and not exists (select 1 from app.deposit_review_cases review
      where review.deposit_intent_id = intent.id and review.status in ('open','assigned'))
    and not exists (
      select 1 from app.deposit_intents previous_intent
      join app.deposit_execution_attempts previous_attempt
        on previous_attempt.deposit_intent_id = previous_intent.id
        and previous_attempt.platform_agent_account_id = authority.platform_agent_account_id
        and previous_attempt.status = 'review_required'
      where previous_intent.player_account_id = intent.player_account_id
        and (exists (select 1 from app.deposit_review_cases review
            where review.deposit_intent_id = previous_intent.id
              and review.review_kind = 'execution'
              and review.status in ('open','assigned'))
          or not exists (select 1 from app.deposit_review_cases review
            where review.deposit_intent_id = previous_intent.id
              and review.review_kind = 'execution')));
$$;
alter function app.assess_cbe_bank_execution_job(uuid) owner to postgres;
revoke all on function app.assess_cbe_bank_execution_job(uuid)
  from public, anon, authenticated, service_role;

do $preserve_current_assessor$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.assess_routine_telebirr_execution_job(uuid)'::pg_catalog.regprocedure);
  v_clone text;
begin
  v_clone := pg_catalog.regexp_replace(v_definition,
    'app[.]assess_routine_telebirr_execution_job[(]',
    'app.assess_routine_execution_job_pre_cbe_bank(');
  if v_clone = v_definition then raise exception 'The current execution assessor changed.'; end if;
  execute v_clone;
end;
$preserve_current_assessor$;
alter function app.assess_routine_execution_job_pre_cbe_bank(uuid) owner to postgres;
revoke all on function app.assess_routine_execution_job_pre_cbe_bank(uuid)
  from public, anon, authenticated, service_role;

create or replace function app.assess_routine_telebirr_execution_job(p_execution_job_id uuid)
returns table (authorization_id uuid, platform_agent_account_id uuid,
  deposit_intent_id uuid, deposit_payment_claim_id uuid, player_id text,
  amount_minor bigint, currency_code text)
language sql stable security definer set search_path = '' as $$
  select * from app.assess_routine_execution_job_pre_cbe_bank(p_execution_job_id)
  union all
  select * from app.assess_cbe_bank_execution_job(p_execution_job_id)
$$;
alter function app.assess_routine_telebirr_execution_job(uuid) owner to postgres;
revoke all on function app.assess_routine_telebirr_execution_job(uuid)
  from public, anon, authenticated, service_role;

create or replace function app.routine_telebirr_runtime_policy_json()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select pg_catalog.jsonb_build_object(
    'mode', 'routine_production', 'status', 'active', 'version', 1,
    'provider', case when bank.enabled then 'verified_ledger'
      when sms.enabled then 'receiver_sms' else 'telebirr' end,
    'platformCode', 'kemerbet', 'currencyCode', 'ETB',
    'minimumAmountMinor', 2500, 'maximumAmountMinor', 2500000,
    'playerScope', 'all_active_deposit_eligible', 'playerOwnershipRequired', false,
    'dailyQuotaMinor', null, 'successfulDepositQuota', null,
    'maxConcurrentDeposits', 1,
    'amountSource', case when bank.enabled then 'authoritative_payment_amount'
      when sms.enabled then 'receiver_sms_amount'
      else 'official_receipt_settled_amount' end)
  from app.receiver_sms_route_control sms cross join app.cbe_bank_route_control bank
  where sms.singleton and bank.singleton
$$;
alter function app.routine_telebirr_runtime_policy_json() owner to postgres;
revoke all on function app.routine_telebirr_runtime_policy_json()
  from public, anon, authenticated, service_role;
commit;
