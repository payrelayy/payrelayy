-- Read-only Owner projection of submitted Bank receipts. It does not decide,
-- claim, or retry a payment. The FT-only outside-credit form remains limited
-- to references that were never submitted.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create index cbe_bank_candidates_submitted_owner_idx
  on app.cbe_bank_deposit_candidates (submitted_at desc, id desc);

create function app.list_owner_cbe_bank_submitted_payments(
  p_actor_auth_user_id uuid, p_status text, p_limit integer, p_offset integer
) returns table (
  candidate_id uuid, reference_ciphertext text, reference_fingerprint text,
  reference_masked text, submitted_at timestamptz, player_id text,
  payment_at timestamptz, amount_minor bigint, receiver_account_id uuid,
  receiver_account_masked text, receiver_ciphertext text,
  receiver_fingerprint text, payment_status text, status_detail text,
  review_reason text, completed_at timestamptz
) language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null
    or p_status is null or p_status not in ('pending','approved','rejected')
    or p_limit is null or p_limit not between 1 and 50
    or p_offset is null or p_offset not between 0 and 10000
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;

  return query
  with facts as (
    select candidate.id as candidate_id, candidate.reference_ciphertext,
      candidate.reference_fingerprint, candidate.reference_masked,
      candidate.submitted_at, player.player_id,
      observation.occurred_at as payment_at, observation.amount_minor,
      receiver.id as receiver_account_id,
      receiver.account_reference_masked as receiver_account_masked,
      receiver.account_reference_ciphertext as receiver_ciphertext,
      receiver.account_reference_fingerprint as receiver_fingerprint,
      lookup.status as lookup_status, hold.reason_code as hold_reason,
      intent.status as intent_status, intent.status_changed_at,
      notification.status as notification_status,
      notification.outcome_code as notification_outcome,
      notification.sent_at as notification_sent_at,
      manual_credit.recorded_at as manual_credit_at,
      outside_credit.resolved_at as outside_credit_at
    from app.cbe_bank_deposit_candidates candidate
    join app.customer_platform_players player
      on player.id = candidate.player_account_id
    left join app.cbe_bank_lookup_jobs lookup
      on lookup.candidate_id = candidate.id
    left join app.cbe_bank_receipt_observations observation
      on observation.candidate_id = candidate.id
    left join app.receiver_accounts receiver
      on receiver.id = coalesce(observation.receiver_account_id,
        candidate.receiver_account_id)
    left join app.cbe_bank_review_holds hold
      on hold.candidate_id = candidate.id
    left join app.cbe_bank_settlement_lineages lineage
      on lineage.candidate_id = candidate.id
    left join app.deposit_intents intent
      on intent.id = lineage.deposit_intent_id
    left join app.deposit_jobs execution_job
      on execution_job.id = lineage.execution_job_id
      and execution_job.deposit_intent_id = intent.id
    left join app.deposit_payment_claims claim
      on claim.id = lineage.deposit_payment_claim_id
      and claim.deposit_intent_id = intent.id
      and claim.provider_payment_evidence_id =
        lineage.provider_payment_evidence_id
    left join app.provider_payment_evidence evidence
      on evidence.id = lineage.provider_payment_evidence_id
      and evidence.evidence_source = 'provider_receipt_lookup'
      and evidence.provider_final_status = 'completed'
      and evidence.payment_provider_id = candidate.payment_provider_id
      and evidence.canonical_reference_fingerprint =
        candidate.reference_fingerprint
    left join app.telegram_deposit_outcome_deliveries notification
      on notification.bank_candidate_id = candidate.id
      and notification.notification_stage = 'final'
    left join app.owner_cbe_bank_manual_credits manual_credit
      on manual_credit.payment_provider_id = candidate.payment_provider_id
      and manual_credit.reference_fingerprint = candidate.reference_fingerprint
    left join lateral (
      select review.resolved_at from app.deposit_review_cases review
      where review.deposit_intent_id = intent.id
        and review.review_kind = 'execution' and review.status = 'resolved'
        and review.reason_code = 'owner_attested_outside_credit_before_action'
        and review.resolution_code = 'owner_attested_outside_credit_before_action'
        and intent.status = 'execution_review'
        and claim.id is not null and evidence.id is not null
        and execution_job.job_kind = 'execute_deposit'
        and execution_job.status = 'cancelled'
        and execution_job.attempt_count = 0
        and execution_job.last_error_code =
          'owner_attested_outside_credit_before_action'
        and not exists (select 1 from app.deposit_execution_attempts attempt
          where attempt.deposit_intent_id = intent.id)
      order by review.resolved_at desc limit 1
    ) outside_credit on true
  ), classified as (
    select facts.*,
      case
        when facts.intent_status = 'executed' or facts.outside_credit_at is not null
          or (facts.lookup_status = 'manually_credited'
            and facts.manual_credit_at is not null) then 'approved'
        when facts.intent_status in ('rejected','expired','cancelled')
          or (facts.notification_status = 'sent' and
            facts.notification_outcome in ('rejected','not_credited','not_verified'))
          then 'rejected'
        else 'pending'
      end as classified_status,
      case
        when facts.intent_status = 'executed' then 'Automatic credit confirmed'
        when facts.outside_credit_at is not null then 'Credited outside FetanAgent; Owner confirmed'
        when facts.lookup_status = 'manually_credited'
          and facts.manual_credit_at is not null
          then 'Owner recorded outside credit before submission'
        when facts.intent_status = 'rejected' then 'Payment rejected'
        when facts.intent_status in ('expired','cancelled') then 'Payment not credited'
        when facts.notification_status = 'sent'
          and facts.notification_outcome = 'not_verified'
          then 'Receipt not verified; no automatic credit'
        when facts.notification_status = 'sent'
          and facts.notification_outcome in ('rejected','not_credited')
          then 'Payment not credited'
        when facts.lookup_status = 'held_review'
          then 'Owner review: ' || pg_catalog.replace(
            coalesce(facts.hold_reason,'receipt_hold'),'_',' ')
        when facts.lookup_status = 'retry_wait' then 'Receipt lookup retrying'
        when facts.lookup_status = 'queued' then 'Receipt lookup queued'
        when facts.lookup_status = 'leased' then 'Reading bank receipt'
        when facts.lookup_status = 'verified' then 'Receipt verified; settlement pending'
        when facts.lookup_status = 'settled' then 'Automatic credit processing or reconciliation'
        else 'Payment processing'
      end as classified_detail
    from facts
  )
  select classified.candidate_id, classified.reference_ciphertext,
    classified.reference_fingerprint, classified.reference_masked,
    classified.submitted_at, classified.player_id, classified.payment_at,
    classified.amount_minor, classified.receiver_account_id,
    classified.receiver_account_masked, classified.receiver_ciphertext,
    classified.receiver_fingerprint, classified.classified_status,
    classified.classified_detail, classified.hold_reason,
    case when classified.intent_status = 'executed'
      then classified.status_changed_at
      when classified.outside_credit_at is not null
      then classified.outside_credit_at
      when classified.lookup_status = 'manually_credited'
      then classified.manual_credit_at
      when classified.classified_status = 'rejected'
      then coalesce(classified.notification_sent_at,classified.status_changed_at)
      else null end
  from classified
  where classified.classified_status = p_status
  order by classified.submitted_at desc, classified.candidate_id desc
  limit p_limit offset p_offset;
end;
$$;
alter function app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
  owner to postgres;
revoke all on function app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control_runtime;
grant execute on function app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
  to fetanagent_owner_control;
commit;
