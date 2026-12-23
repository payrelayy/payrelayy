-- A rare, reviewed outside credit may close a submitted Bank payment before
-- FetanAgent performs any platform action. The Owner FT-only form remains
-- limited to previously unsubmitted references. Only the exact resolved,
-- unattempted ledger case changes the customer's duplicate reply.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

do $patch_bank_outside_credit_reply$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_anchor text := '  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit';
  v_insert text := $replacement$
  if exists (
    select 1
    from app.cbe_bank_deposit_candidates credited_candidate
    join app.cbe_bank_settlement_lineages lineage
      on lineage.candidate_id = credited_candidate.id
    join app.deposit_intents intent on intent.id = lineage.deposit_intent_id
      and intent.status = 'execution_review'
    join app.deposit_jobs execution_job on execution_job.id = lineage.execution_job_id
      and execution_job.deposit_intent_id = intent.id
      and execution_job.job_kind = 'execute_deposit'
      and execution_job.status = 'cancelled'
      and execution_job.attempt_count = 0
      and execution_job.last_error_code = 'owner_attested_outside_credit_before_action'
    join app.deposit_payment_claims claim on claim.id = lineage.deposit_payment_claim_id
      and claim.deposit_intent_id = intent.id
      and claim.provider_payment_evidence_id = lineage.provider_payment_evidence_id
    join app.provider_payment_evidence evidence
      on evidence.id = lineage.provider_payment_evidence_id
      and evidence.evidence_source = 'provider_receipt_lookup'
      and evidence.provider_final_status = 'completed'
      and evidence.payment_provider_id = credited_candidate.payment_provider_id
      and evidence.canonical_reference_fingerprint = credited_candidate.reference_fingerprint
    join app.deposit_review_cases review on review.deposit_intent_id = intent.id
      and review.review_kind = 'execution' and review.status = 'resolved'
      and review.reason_code = 'owner_attested_outside_credit_before_action'
      and review.resolution_code = 'owner_attested_outside_credit_before_action'
    where credited_candidate.payment_provider_id = v_candidate.payment_provider_id
      and credited_candidate.reference_fingerprint = v_candidate.reference_fingerprint
      and not exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id)
  ) then
    return 'credited';
  end if;
  $replacement$;
begin
  if v_source is null or
    (pg_catalog.length(v_source) -
      pg_catalog.length(pg_catalog.replace(v_source, v_anchor, ''))) <>
      pg_catalog.length(v_anchor) then
    raise exception 'The CBE Bank duplicate-state function changed.';
  end if;
  execute pg_catalog.replace(v_source, v_anchor, v_insert || v_anchor);
end;
$patch_bank_outside_credit_reply$;
commit;
