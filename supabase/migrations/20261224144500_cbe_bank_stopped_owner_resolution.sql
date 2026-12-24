-- Resolve a submitted, bank-verified payment only after every KemerBet
-- attempt is durably stopped before its final action. No execution retry.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.owner_cbe_bank_submitted_resolutions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  request_id uuid not null unique,
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates(id) on delete restrict,
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  deposit_intent_id uuid not null unique references app.deposit_intents(id) on delete restrict,
  decision text not null check (decision in ('approve','manually_credited','reject')),
  amount_minor bigint not null check (amount_minor between 2500 and 2500000),
  decided_by_admin_id uuid not null references app.admin_users(id) on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique(payment_provider_id,reference_fingerprint)
);
create trigger owner_cbe_bank_submitted_resolutions_immutable
before update or delete on app.owner_cbe_bank_submitted_resolutions
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.owner_cbe_bank_submitted_resolutions owner to postgres;
alter table app.owner_cbe_bank_submitted_resolutions enable row level security;
alter table app.owner_cbe_bank_submitted_resolutions force row level security;
revoke all on app.owner_cbe_bank_submitted_resolutions
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.owner_can_resolve_cbe_bank_stopped_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  if p_candidate_id is null then return false; end if;

  return exists (
    select 1
    from app.cbe_bank_deposit_candidates candidate
    join app.payment_providers provider on provider.id = candidate.payment_provider_id
      and provider.code = 'cbe_bank'
    join app.cbe_bank_receipt_observations observation
      on observation.candidate_id = candidate.id
        and observation.reference_fingerprint = candidate.reference_fingerprint
    join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id = candidate.id
      and lookup.status = 'settled'
    join app.cbe_bank_settlement_lineages lineage on lineage.candidate_id = candidate.id
      and lineage.observation_id = observation.id
    join app.deposit_intents intent on intent.id = lineage.deposit_intent_id
      and intent.status = 'execution_review'
      and intent.payment_provider_id = candidate.payment_provider_id
      and intent.player_account_id = candidate.player_account_id
      and intent.receiver_account_id = observation.receiver_account_id
      and intent.expected_amount_minor = observation.amount_minor
    join app.deposit_payment_claims claim on claim.id = lineage.deposit_payment_claim_id
      and claim.deposit_intent_id = intent.id
      and claim.provider_payment_evidence_id = lineage.provider_payment_evidence_id
    join app.provider_payment_evidence evidence
      on evidence.id = lineage.provider_payment_evidence_id
      and evidence.evidence_source = 'provider_receipt_lookup'
      and evidence.provider_final_status = 'completed'
      and evidence.payment_provider_id = candidate.payment_provider_id
      and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint
    join app.deposit_jobs execution_job on execution_job.id = lineage.execution_job_id
      and execution_job.deposit_intent_id = intent.id
      and execution_job.job_kind = 'execute_deposit'
      and execution_job.status in ('cancelled','dead')
      and execution_job.attempt_count > 0
    join app.deposit_review_cases review on review.deposit_intent_id = intent.id
      and review.review_kind = 'execution' and review.status in ('open','assigned')
    where candidate.id = p_candidate_id
      and observation.amount_minor between 2500 and 2500000
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
        where manual_credit.payment_provider_id = candidate.payment_provider_id
          and manual_credit.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.cbe_bank_deposit_candidates earlier
        where earlier.payment_provider_id = candidate.payment_provider_id
          and earlier.reference_fingerprint = candidate.reference_fingerprint
          and (earlier.recorded_at, earlier.id) < (candidate.recorded_at, candidate.id))
      and not exists (select 1 from app.deposit_jobs job
        where job.deposit_intent_id = intent.id
          and job.status not in ('cancelled','dead','succeeded'))
      and not exists (select 1 from app.deposit_jobs job
        where job.deposit_intent_id = intent.id
          and job.job_kind = 'execute_deposit' and job.status = 'succeeded')
      and exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and attempt.deposit_job_id = execution_job.id
          and attempt.status = 'cancelled_before_action'
          and attempt.final_action_fenced_at is null
          and attempt.reconciliation_required_at is null)
      and not exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and (attempt.status <> 'cancelled_before_action'
            or attempt.final_action_fenced_at is not null
            or attempt.reconciliation_required_at is not null))
      and not exists (select 1 from app.execution_reconciliations reconciliation
        where reconciliation.deposit_intent_id = intent.id)
      and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id = candidate.id
          and delivery.notification_stage = 'final')
  );
end;
$$;
alter function app.owner_can_resolve_cbe_bank_stopped_payment(uuid,uuid) owner to postgres;
revoke all on function app.owner_can_resolve_cbe_bank_stopped_payment(uuid,uuid)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.resolve_owner_cbe_bank_stopped_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_lineage app.cbe_bank_settlement_lineages%rowtype;
  v_observation app.cbe_bank_receipt_observations%rowtype;
  v_existing app.owner_cbe_bank_submitted_resolutions%rowtype;
  v_record app.owner_cbe_bank_submitted_resolutions%rowtype;
  v_delivery_id uuid;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_candidate_id is null or p_request_id is null
    or p_decision is null or p_decision not in ('approve','manually_credited','reject')
    or p_confirmed is distinct from true then
    raise exception using errcode = '42501', message = 'The Owner decision is unavailable.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active' for share;
  if v_actor_id is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing', 20261004));
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id for share;
  if v_candidate.id is null then raise exception 'The submitted payment is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint, 20261223));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank_reference:' || v_candidate.reference_fingerprint, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint, 20261021));

  select * into v_existing from app.owner_cbe_bank_submitted_resolutions resolution
    where resolution.request_id = p_request_id for share;
  if v_existing.id is not null then
    if v_existing.candidate_id <> p_candidate_id or v_existing.decision <> p_decision
      or v_existing.decided_by_admin_id <> v_actor_id then
      raise exception 'The Owner decision request replay conflicts.';
    end if;
    return pg_catalog.jsonb_build_object('resolutionId',v_existing.id,
      'status',v_existing.decision,'alreadyRecorded',true);
  end if;
  select * into v_lineage from app.cbe_bank_settlement_lineages lineage
    where lineage.candidate_id = p_candidate_id for share;
  if v_lineage.candidate_id is null then
    raise exception 'The verified payment is not ready for Owner resolution.';
  end if;
  perform 1 from app.deposit_intents intent
    where intent.id = v_lineage.deposit_intent_id for update;
  perform 1 from app.deposit_jobs job
    where job.deposit_intent_id = v_lineage.deposit_intent_id for update;
  perform 1 from app.deposit_execution_attempts attempt
    where attempt.deposit_intent_id = v_lineage.deposit_intent_id for update;
  perform 1 from app.deposit_review_cases review
    where review.deposit_intent_id = v_lineage.deposit_intent_id
      and review.review_kind = 'execution' for update;
  if not app.owner_can_resolve_cbe_bank_stopped_payment(
      p_actor_auth_user_id,p_candidate_id) then
    raise exception 'Automatic credit is not proven stopped before the final action.';
  end if;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.id = v_lineage.observation_id for share;

  insert into app.owner_cbe_bank_submitted_resolutions (
    request_id,candidate_id,payment_provider_id,reference_fingerprint,
    deposit_intent_id,decision,amount_minor,decided_by_admin_id
  ) values (p_request_id,p_candidate_id,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,v_lineage.deposit_intent_id,
    p_decision,v_observation.amount_minor,v_actor_id) returning * into v_record;

  update app.deposit_review_cases review
    set status = 'resolved',
      resolution_code = 'owner_cbe_bank_' || p_decision,
      assigned_admin_id = v_actor_id
    where review.deposit_intent_id = v_lineage.deposit_intent_id
      and review.review_kind = 'execution' and review.status in ('open','assigned');
  if not found then raise exception 'The automatic credit review changed.'; end if;
  if p_decision = 'reject' then
    update app.deposit_intents intent
      set status = 'rejected',
        rejection_reason_code = 'owner_rejected_after_execution_review'
      where intent.id = v_lineage.deposit_intent_id
        and intent.status = 'execution_review';
    if not found then raise exception 'The deposit intent changed.'; end if;
  end if;

  insert into app.telegram_deposit_outcome_deliveries (
    bank_candidate_id,notification_stage,private_chat_id,reference_masked,
    outcome_code,amount_minor,next_attempt_at,created_at,updated_at
  ) select v_candidate.id,'final',telegram_identity.private_chat_id,
      v_candidate.reference_masked,
      case when p_decision = 'reject' then 'rejected' else 'credited' end,
      case when p_decision = 'reject' then null else v_observation.amount_minor end,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp()
    from app.telegram_identities telegram_identity
    join app.inbound_events inbound_event
      on inbound_event.id = v_candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id = telegram_identity.customer_identity_id
      and inbound_event.channel = 'telegram'
    where telegram_identity.customer_identity_id = v_candidate.origin_identity_id
      and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
    returning id into v_delivery_id;
  if v_delivery_id is null then
    raise exception 'The submitting Telegram identity is unavailable.';
  end if;
  return pg_catalog.jsonb_build_object('resolutionId',v_record.id,
    'status',v_record.decision,'alreadyRecorded',false);
end;
$$;
alter function app.resolve_owner_cbe_bank_stopped_payment(uuid,uuid,uuid,text,boolean)
  owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_stopped_payment(uuid,uuid,uuid,text,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.resolve_owner_cbe_bank_stopped_payment(uuid,uuid,uuid,text,boolean)
  to fetanagent_owner_control;

-- Preserve the existing Owner list contract while identifying safe stopped jobs.
do $patch_bank_owner_list$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,
      '      manual_credit.recorded_at as manual_credit_at,','')) <>
      pg_catalog.length('      manual_credit.recorded_at as manual_credit_at,') then
    raise exception 'The CBE Bank Owner list changed.';
  end if;
  v_source := pg_catalog.replace(v_source,
    '      manual_credit.recorded_at as manual_credit_at,',
    '      manual_credit.recorded_at as manual_credit_at,' || E'\n' ||
    '      resolution.decision as owner_decision,' || E'\n' ||
    '      resolution.recorded_at as owner_decided_at,' || E'\n' ||
    '      case when intent.status = ''execution_review''' || E'\n' ||
    '        and execution_job.status in (''cancelled'',''dead'')' || E'\n' ||
    '        then app.owner_can_resolve_cbe_bank_stopped_payment(' ||
    'p_actor_auth_user_id,candidate.id)' || E'\n' ||
    '        else false end as can_resolve_stopped,');
  v_source := pg_catalog.replace(v_source,
    '    left join lateral (',
    '    left join app.owner_cbe_bank_submitted_resolutions resolution' || E'\n' ||
    '      on resolution.candidate_id = candidate.id' || E'\n' ||
    '    left join lateral (');
  v_source := pg_catalog.replace(v_source,
    '      case' || E'\n' ||
    '        when facts.intent_status = ''executed'' or facts.outside_credit_at is not null',
    '      case' || E'\n' ||
    '        when facts.owner_decision in (''approve'',''manually_credited'') then ''approved''' || E'\n' ||
    '        when facts.owner_decision = ''reject'' then ''rejected''' || E'\n' ||
    '        when facts.intent_status = ''executed'' or facts.outside_credit_at is not null');
  v_source := pg_catalog.replace(v_source,
    '        when facts.intent_status = ''executed'' then ''Automatic credit confirmed''',
    '        when facts.owner_decision = ''approve'' then ''Owner approved; credit Player in KemerBet immediately''' || E'\n' ||
    '        when facts.owner_decision = ''manually_credited'' then ''Owner confirmed outside KemerBet credit''' || E'\n' ||
    '        when facts.owner_decision = ''reject'' then ''Owner rejected after review''' || E'\n' ||
    '        when facts.can_resolve_stopped then ''Automatic credit stopped before action; Owner review needed''' || E'\n' ||
    '        when facts.intent_status = ''executed'' then ''Automatic credit confirmed''');
  v_source := pg_catalog.replace(v_source,
    '    classified.classified_detail, classified.hold_reason,',
    '    classified.classified_detail,' || E'\n' ||
    '    case when classified.can_resolve_stopped then ''credit_stopped_before_action''' || E'\n' ||
    '      else classified.hold_reason end,');
  v_source := pg_catalog.replace(v_source,
    '    case when classified.intent_status = ''executed''',
    '    case when classified.owner_decided_at is not null' || E'\n' ||
    '      then classified.owner_decided_at' || E'\n' ||
    '      when classified.intent_status = ''executed''');
  execute v_source;
end;
$patch_bank_owner_list$;

do $patch_bank_duplicate_reply$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_anchor text := '  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit';
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_anchor,''))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The CBE Bank duplicate reply changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,
    '  if exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution' || E'\n' ||
    '    where resolution.payment_provider_id = v_candidate.payment_provider_id' || E'\n' ||
    '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint' || E'\n' ||
    '      and resolution.decision in (''approve'',''manually_credited'')) then' || E'\n' ||
    '    return ''credited'';' || E'\n' ||
    '  end if;' || E'\n' ||
    '  if exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution' || E'\n' ||
    '    where resolution.payment_provider_id = v_candidate.payment_provider_id' || E'\n' ||
    '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint' || E'\n' ||
    '      and resolution.decision = ''reject'') then' || E'\n' ||
    '    return ''closed'';' || E'\n' ||
    '  end if;' || E'\n' || v_anchor);
end;
$patch_bank_duplicate_reply$;
commit;
