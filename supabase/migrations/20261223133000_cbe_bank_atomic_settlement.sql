-- The bank receipt observation is the only source for this route. Settlement reuses the
-- global one-use payment claim and the existing one-shot KemerBet execution job.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create role fetanagent_cbe_bank_settlement
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 1;
create role fetanagent_cbe_bank_settlement_runtime
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 1;
grant fetanagent_cbe_bank_settlement to fetanagent_cbe_bank_settlement_runtime
  with inherit true, set false, admin false;
grant usage on schema app to fetanagent_cbe_bank_settlement;

create table app.cbe_bank_intent_openings (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates(id) on delete restrict,
  observation_id uuid not null unique references app.cbe_bank_receipt_observations(id) on delete restrict,
  deposit_intent_id uuid not null unique,
  authorization_id uuid not null
    references app.routine_telebirr_processing_authorizations(id) on delete restrict,
  opened_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_intent_openings_immutable before update or delete
  on app.cbe_bank_intent_openings for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_intent_openings owner to postgres;
alter table app.cbe_bank_intent_openings enable row level security;
alter table app.cbe_bank_intent_openings force row level security;
revoke all on app.cbe_bank_intent_openings from public, anon, authenticated, service_role;

alter table app.deposit_intents add column cbe_bank_opening_id uuid unique
  references app.cbe_bank_intent_openings(id) on delete restrict;
alter table app.deposit_intents drop constraint deposit_intent_single_sms_or_receipt_origin;
alter table app.deposit_intents add constraint deposit_intent_single_payment_origin check (
  pg_catalog.num_nonnulls(cbe_bank_opening_id, receiver_sms_opening_id,
    routine_telebirr_paid_opening_challenge_id, private_live_telebirr_outcome_id) <= 1);
drop trigger deposit_intents_populate_snapshot on app.deposit_intents;
create trigger deposit_intents_populate_snapshot before insert on app.deposit_intents
  for each row when (new.routine_telebirr_paid_opening_challenge_id is null
    and new.receiver_sms_opening_id is null and new.cbe_bank_opening_id is null)
  execute function app.populate_deposit_intent_snapshot();

create function app.populate_cbe_bank_intent_snapshot()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_opening app.cbe_bank_intent_openings%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_observation app.cbe_bank_receipt_observations%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.deposit_policy_versions%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_cbe_bank_settlement_runtime') then
    raise exception using errcode = '42501', message = 'CBE Bank intent opening is unavailable.';
  end if;
  select * into v_opening from app.cbe_bank_intent_openings opening
    where opening.id = new.cbe_bank_opening_id and opening.deposit_intent_id = new.id for share;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = v_opening.candidate_id for share;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.id = v_opening.observation_id
      and observation.candidate_id = v_candidate.id for share;
  select * into v_receiver from app.receiver_accounts receiver
    where receiver.id = v_observation.receiver_account_id
      and receiver.version = v_observation.receiver_account_version for share;
  select * into v_policy from app.deposit_policy_versions policy
    where policy.status = 'active' for share;
  if v_opening.id is null or v_candidate.id is null or v_observation.id is null
    or v_receiver.id is null or v_policy.id is null
    or not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and v_candidate.submitted_at >= control.cutover_at
        and v_observation.occurred_at >= control.cutover_at)
    or not exists (select 1 from app.cbe_bank_lookup_jobs job
      where job.candidate_id = v_candidate.id and job.status = 'verified')
    or exists (select 1 from app.cbe_bank_review_holds held
      where held.candidate_id = v_candidate.id)
    or v_observation.reference_fingerprint <> v_candidate.reference_fingerprint
    or v_receiver.provider_id <> v_candidate.payment_provider_id
    or v_receiver.id <> v_candidate.receiver_account_id
    or v_receiver.version <> v_candidate.receiver_account_version
    or v_receiver.status <> 'active' or v_receiver.retired_at is not null
    or v_receiver.active_from > v_observation.occurred_at
    or v_observation.amount_minor not between 2500 and 2500000
    or v_observation.occurred_at > v_now
    or v_observation.occurred_at < v_candidate.submitted_at - interval '1 hour'
    or v_observation.occurred_at > v_candidate.submitted_at + interval '5 minutes'
    or v_now >= v_observation.occurred_at + interval '1 hour'
    or v_policy.minimum_amount_minor <> 2500
    or v_policy.maximum_amount_minor <> 2500000
    or v_policy.freshness_window_seconds <> 3600
    or new.customer_id is distinct from v_candidate.submitting_customer_id
    or new.platform_id is distinct from v_candidate.platform_id
    or new.player_account_id is distinct from v_candidate.player_account_id
    or new.payment_provider_id is distinct from v_candidate.payment_provider_id
    or new.receiver_account_id is distinct from v_receiver.id
    or new.expected_amount_minor is distinct from v_observation.amount_minor
    or new.origin_inbound_event_id is not null
    or new.receiver_sms_opening_id is not null
    or new.routine_telebirr_paid_opening_challenge_id is not null
    or new.private_live_telebirr_outcome_id is not null then
    raise exception 'The CBE Bank intent snapshot is unavailable.';
  end if;
  new.receiver_account_version := v_receiver.version;
  new.receiver_account_holder_name_snapshot := v_receiver.account_holder_name;
  new.receiver_account_masked_snapshot := v_receiver.account_reference_masked;
  new.receiver_instructions_snapshot := v_receiver.instructions;
  new.deposit_policy_version_id := v_policy.id;
  new.deposit_policy_version := v_policy.version;
  new.minimum_amount_minor := v_policy.minimum_amount_minor;
  new.maximum_amount_minor := v_policy.maximum_amount_minor;
  new.freshness_window_seconds := v_policy.freshness_window_seconds;
  new.currency_code := 'ETB';
  new.opened_at := v_observation.occurred_at;
  new.payment_deadline_at := v_observation.occurred_at + interval '1 hour';
  new.status := 'intake_received';
  new.status_changed_at := v_now;
  new.verified_at := null;
  new.rejection_reason_code := null;
  return new;
end;
$$;
alter function app.populate_cbe_bank_intent_snapshot() owner to postgres;
revoke all on function app.populate_cbe_bank_intent_snapshot()
  from public, anon, authenticated, service_role;
create trigger deposit_intents_populate_cbe_bank_snapshot before insert on app.deposit_intents
  for each row when (new.cbe_bank_opening_id is not null)
  execute function app.populate_cbe_bank_intent_snapshot();

create function app.reject_cbe_bank_intent_link_mutation()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if new.cbe_bank_opening_id is distinct from old.cbe_bank_opening_id then
    raise exception 'The CBE Bank intent opening is immutable.';
  end if;
  return new;
end;
$$;
alter function app.reject_cbe_bank_intent_link_mutation() owner to postgres;
revoke all on function app.reject_cbe_bank_intent_link_mutation()
  from public, anon, authenticated, service_role;
create trigger deposit_intents_cbe_bank_opening_immutable before update on app.deposit_intents
  for each row execute function app.reject_cbe_bank_intent_link_mutation();

create table app.cbe_bank_settlement_lineages (
  candidate_id uuid primary key references app.cbe_bank_deposit_candidates(id) on delete restrict,
  observation_id uuid not null unique references app.cbe_bank_receipt_observations(id) on delete restrict,
  opening_id uuid not null unique references app.cbe_bank_intent_openings(id) on delete restrict,
  provider_payment_evidence_id uuid not null unique references app.provider_payment_evidence(id) on delete restrict,
  deposit_intent_id uuid not null unique references app.deposit_intents(id) on delete restrict,
  deposit_submission_id uuid not null unique references app.deposit_submissions(id) on delete restrict,
  deposit_payment_claim_id uuid not null unique references app.deposit_payment_claims(id) on delete restrict,
  execution_job_id uuid not null unique references app.deposit_jobs(id) on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_settlement_lineages_immutable before update or delete
  on app.cbe_bank_settlement_lineages for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_settlement_lineages owner to postgres;
alter table app.cbe_bank_settlement_lineages enable row level security;
alter table app.cbe_bank_settlement_lineages force row level security;
revoke all on app.cbe_bank_settlement_lineages from public, anon, authenticated, service_role;

create function app.finalize_cbe_bank_verified_candidate(p_candidate_id uuid)
returns table (deposit_intent_id uuid, payment_claim_id uuid, execution_job_id uuid,
  already_finalized boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_observation app.cbe_bank_receipt_observations%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_lineage app.cbe_bank_settlement_lineages%rowtype;
  v_authority app.routine_telebirr_processing_authorizations%rowtype;
  v_opening app.cbe_bank_intent_openings%rowtype;
  v_intent_id uuid;
  v_submission_id uuid;
  v_evidence_id uuid;
  v_attempt_id uuid;
  v_settled record;
  v_now timestamptz;
begin
  if session_user not in ('postgres','fetanagent_cbe_bank_settlement_runtime')
    or p_candidate_id is null then
    raise exception using errcode = '42501', message = 'CBE Bank settlement is unavailable.';
  end if;
  perform 1 from app.cbe_bank_route_control control where control.singleton for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing', 20261004));
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id for share;
  if v_candidate.id is null then raise exception 'CBE Bank candidate is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint, 20261223));
  select * into v_lineage from app.cbe_bank_settlement_lineages lineage
    where lineage.candidate_id = p_candidate_id for share;
  if v_lineage.candidate_id is not null then
    if not exists (select 1 from app.deposit_payment_claims claim
      where claim.id = v_lineage.deposit_payment_claim_id
        and claim.deposit_intent_id = v_lineage.deposit_intent_id
        and claim.provider_payment_evidence_id = v_lineage.provider_payment_evidence_id)
      or not exists (select 1 from app.deposit_jobs job
        where job.id = v_lineage.execution_job_id
          and job.deposit_intent_id = v_lineage.deposit_intent_id
          and job.max_attempts = 1) then
      raise exception 'CBE Bank settlement replay is incomplete.';
    end if;
    return query select v_lineage.deposit_intent_id, v_lineage.deposit_payment_claim_id,
      v_lineage.execution_job_id, true;
    return;
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id = p_candidate_id for update;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.candidate_id = p_candidate_id for share;
  select authority.* into v_authority
    from app.routine_telebirr_processing_events policy_event
    join app.routine_telebirr_processing_authorizations authority
      on authority.id = policy_event.authorization_id
    join app.admin_users owner_user on owner_user.id = authority.authorized_by_admin_id
    join app.platform_agent_accounts agent on agent.id = authority.platform_agent_account_id
    join app.platforms platform on platform.id = agent.platform_id
    join app.deposit_policy_versions policy on policy.id = authority.deposit_policy_version_id
    where policy_event.event_sequence = (select pg_catalog.max(latest.event_sequence)
      from app.routine_telebirr_processing_events latest)
      and policy_event.event_kind = 'authorize'
      and owner_user.role = 'owner' and owner_user.status = 'active'
      and agent.status = 'active' and platform.code = 'kemerbet'
      and platform.status = 'active' and agent.platform_id = v_candidate.platform_id
      and policy.status = 'active' and policy.minimum_amount_minor = 2500
      and policy.maximum_amount_minor = 2500000 and policy.freshness_window_seconds = 3600
      and policy.minimum_amount_minor = authority.minimum_amount_minor
      and policy.maximum_amount_minor = authority.maximum_amount_minor
      and policy.freshness_window_seconds = authority.freshness_window_seconds
    for share of authority, owner_user, agent, platform, policy;
  v_now := pg_catalog.clock_timestamp();
  if v_job.status <> 'verified' or v_observation.id is null or v_authority.id is null
    or v_authority.authorized_at > v_observation.occurred_at
    or v_authority.authorized_at > v_candidate.submitted_at
    or v_now >= v_observation.occurred_at + interval '1 hour'
    or v_observation.reference_fingerprint <> v_candidate.reference_fingerprint
    or v_observation.receiver_account_id <> v_candidate.receiver_account_id
    or v_observation.receiver_account_version <> v_candidate.receiver_account_version
    or v_observation.amount_minor not between 2500 and 2500000
    or v_observation.occurred_at > v_now
    or v_observation.occurred_at < v_candidate.submitted_at - interval '1 hour'
    or v_observation.occurred_at > v_candidate.submitted_at + interval '5 minutes'
    or v_observation.retrieved_at < v_observation.occurred_at
    or exists (select 1 from app.cbe_bank_review_holds held
      where held.candidate_id = p_candidate_id)
    or not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and v_candidate.submitted_at >= control.cutover_at
        and v_observation.occurred_at >= control.cutover_at)
    or not exists (select 1 from app.receiver_accounts receiver
      where receiver.id = v_observation.receiver_account_id
        and receiver.provider_id = v_candidate.payment_provider_id
        and receiver.version = v_observation.receiver_account_version
        and receiver.status = 'active' and receiver.retired_at is null
        and receiver.active_from <= v_observation.occurred_at)
    or not exists (select 1 from app.inbound_events inbound
      join app.customer_identities identity on identity.id = inbound.customer_identity_id
      join app.customers customer on customer.id = identity.customer_id
      where inbound.id = v_candidate.origin_inbound_event_id
        and inbound.channel = 'telegram'
        and inbound.customer_identity_id = v_candidate.origin_identity_id
        and inbound.processed_at = v_candidate.submitted_at
        and identity.customer_id = v_candidate.submitting_customer_id
        and identity.status = 'active' and customer.status = 'active') then
    raise exception 'CBE Bank receipt is not eligible for automatic settlement.';
  end if;
  v_intent_id := pg_catalog.gen_random_uuid();
  insert into app.cbe_bank_intent_openings(candidate_id,observation_id,deposit_intent_id,authorization_id)
    values (p_candidate_id,v_observation.id,v_intent_id,v_authority.id)
    returning * into v_opening;
  insert into app.deposit_intents(id,customer_id,platform_id,player_account_id,
    payment_provider_id,receiver_account_id,expected_amount_minor,cbe_bank_opening_id)
    values(v_intent_id,v_candidate.submitting_customer_id,v_candidate.platform_id,
      v_candidate.player_account_id,v_candidate.payment_provider_id,
      v_observation.receiver_account_id,v_observation.amount_minor,v_opening.id);
  update app.deposit_intents set status = 'verification_pending'
    where id = v_intent_id and status = 'intake_received';
  if not found then raise exception 'CBE Bank intent did not enter verification.'; end if;
  insert into app.deposit_submissions(deposit_intent_id,submission_number,
    submitted_reference_ciphertext,submitted_reference_fingerprint,submitted_reference_masked,
    reference_encryption_key_version,submitted_at,created_at)
    values(v_intent_id,1,v_candidate.reference_ciphertext,v_candidate.reference_fingerprint,
      v_candidate.reference_masked,v_candidate.reference_key_version,
      v_candidate.submitted_at,v_candidate.submitted_at)
    returning id into v_submission_id;
  update app.deposit_submissions set status = 'verification_enqueued'
    where id = v_submission_id and status = 'received';
  if not found then raise exception 'CBE Bank submission did not enter verification.'; end if;
  insert into app.provider_payment_evidence(payment_provider_id,canonical_reference_ciphertext,
    canonical_reference_fingerprint,canonical_reference_masked,reference_encryption_key_version,
    evidence_source,provider_final_status,amount_minor,currency_code,occurred_at,
    matched_receiver_account_id,matched_receiver_account_version,evidence_digest,
    adapter_version,normalization_version,retrieved_at)
    values(v_candidate.payment_provider_id,v_candidate.reference_ciphertext,
      v_candidate.reference_fingerprint,v_candidate.reference_masked,
      v_candidate.reference_key_version,'provider_receipt_lookup','completed',
      v_observation.amount_minor,'ETB',v_observation.occurred_at,
      v_observation.receiver_account_id,v_observation.receiver_account_version,
      v_observation.pdf_sha256,'cbe-bank-vat-receipt-v1','cbe-bank-ft-v1',
      v_observation.retrieved_at)
    returning id into v_evidence_id;
  insert into app.deposit_verification_attempts(deposit_intent_id,deposit_submission_id,
    attempt_number,outcome,provider_payment_evidence_id,adapter_version,response_digest,
    started_at,completed_at)
    values(v_intent_id,v_submission_id,1,'verified',v_evidence_id,
      'cbe-bank-vat-receipt-v1',v_observation.pdf_sha256,
      v_candidate.submitted_at,v_now)
    returning id into v_attempt_id;
  select * into v_settled from app.finalize_verified_deposit_and_enqueue_execution(
    v_intent_id,v_attempt_id,v_evidence_id);
  if v_settled.deposit_intent_id is distinct from v_intent_id
    or v_settled.payment_claim_id is null or v_settled.execution_job_id is null
    or v_settled.deposit_status <> 'execution_pending'
    or v_settled.execution_job_status <> 'queued'
    or v_settled.already_finalized is not false then
    raise exception 'CBE Bank claim-to-job transaction is incomplete.';
  end if;
  insert into app.cbe_bank_settlement_lineages(candidate_id,observation_id,opening_id,
    provider_payment_evidence_id,deposit_intent_id,deposit_submission_id,
    deposit_payment_claim_id,execution_job_id)
    values(p_candidate_id,v_observation.id,v_opening.id,v_evidence_id,v_intent_id,
      v_submission_id,v_settled.payment_claim_id,v_settled.execution_job_id);
  if app.admit_routine_telebirr_execution_job(v_settled.execution_job_id)
    is distinct from v_settled.execution_job_id then
    raise exception 'CBE Bank execution admission is incomplete.';
  end if;
  update app.cbe_bank_lookup_jobs job set status = 'settled',updated_at = v_now
    where job.candidate_id = p_candidate_id and job.status = 'verified';
  if not found then raise exception 'CBE Bank verified job was not settled.'; end if;
  return query select v_intent_id,v_settled.payment_claim_id,v_settled.execution_job_id,false;
end;
$$;
alter function app.finalize_cbe_bank_verified_candidate(uuid) owner to postgres;
revoke all on function app.finalize_cbe_bank_verified_candidate(uuid)
  from public, anon, authenticated, service_role;
grant execute on function app.finalize_cbe_bank_verified_candidate(uuid)
  to fetanagent_cbe_bank_settlement;

create function app.settle_next_cbe_bank_verified()
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_candidate_id uuid;
begin
  if session_user not in ('postgres','fetanagent_cbe_bank_settlement_runtime') then
    raise exception using errcode = '42501', message = 'CBE Bank settlement poller is unavailable.';
  end if;
  select job.candidate_id into v_candidate_id from app.cbe_bank_lookup_jobs job
    where job.status = 'verified' order by job.updated_at,job.candidate_id
    for update skip locked limit 1;
  if v_candidate_id is null then return 'idle'; end if;
  begin
    perform * from app.finalize_cbe_bank_verified_candidate(v_candidate_id);
    return 'settled';
  exception when others then
    insert into app.cbe_bank_review_holds(candidate_id,reason_code)
      values(v_candidate_id,'settlement_failed') on conflict(candidate_id) do nothing;
    update app.cbe_bank_lookup_jobs job set status = 'held_review',
      last_reason = 'settlement_failed', updated_at = pg_catalog.clock_timestamp()
      where job.candidate_id = v_candidate_id and job.status = 'verified';
    return 'held_review';
  end;
end;
$$;
alter function app.settle_next_cbe_bank_verified() owner to postgres;
revoke all on function app.settle_next_cbe_bank_verified()
  from public, anon, authenticated, service_role;
grant execute on function app.settle_next_cbe_bank_verified()
  to fetanagent_cbe_bank_settlement;
commit;
