-- A bank-hosted v2 receipt is a second source for the existing FT candidate.
-- The v2 token is protected and attached atomically to the Telegram candidate.
-- The existing one-use claim, settlement policy, and final-action fence remain unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_v2_source_tokens (
  candidate_id uuid primary key references app.cbe_bank_deposit_candidates(id) on delete restrict,
  token_ciphertext text not null check (token_ciphertext ~
    '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$'),
  token_fingerprint text not null unique check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_v2_source_tokens_immutable before update or delete
  on app.cbe_bank_v2_source_tokens for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_v2_source_tokens owner to postgres;
alter table app.cbe_bank_v2_source_tokens enable row level security;
alter table app.cbe_bank_v2_source_tokens force row level security;
revoke all on app.cbe_bank_v2_source_tokens from public, anon, authenticated, service_role;

-- The same SQL statement consumes the Telegram event, inserts the FT candidate,
-- and attaches the protected source token. A lookup worker cannot see a half-state.
create function app.capture_telegram_cbe_bank_v2_candidate(
  p_origin_inbound_event_id uuid, p_player_id text,
  p_reference_ciphertext text, p_reference_fingerprint text,
  p_reference_masked text, p_reference_key_version smallint,
  p_reference_profile_version smallint, p_semantic_input_hmac text,
  p_v2_token_ciphertext text, p_v2_token_fingerprint text
)
returns table (
  candidate_id uuid, proof_status text, submitted_at timestamptz,
  request_replayed boolean, duplicate_state text
)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_capture record;
declare v_existing app.cbe_bank_v2_source_tokens%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or not pg_catalog.has_function_privilege('fetanagent_player_actions_runtime',
      'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)',
      'EXECUTE')
    or p_v2_token_ciphertext is null or p_v2_token_ciphertext !~
      '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$'
    or p_v2_token_fingerprint is null
    or p_v2_token_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '42501', message = 'CBE Bank v2 proof intake is unavailable.';
  end if;
  select * into v_capture from app.capture_telegram_cbe_bank_candidate(
    p_origin_inbound_event_id, p_player_id, p_reference_ciphertext,
    p_reference_fingerprint, p_reference_masked, p_reference_key_version,
    p_reference_profile_version, p_semantic_input_hmac);
  if v_capture.candidate_id is null then
    raise exception 'CBE Bank v2 candidate is unavailable.';
  end if;
  select * into v_existing from app.cbe_bank_v2_source_tokens source
    where source.candidate_id = v_capture.candidate_id for share;
  if v_capture.request_replayed then
    -- Never relabel a candidate that was first captured as FT-only. Its PDF
    -- lookup might already be leased, observed, or settled.
    if v_capture.proof_status = 'pending_lookup'
      and v_existing.candidate_id is null then
      raise exception 'CBE Bank v2 proof replay lacks source provenance.';
    end if;
    if v_existing.candidate_id is not null
      and v_existing.token_fingerprint <> p_v2_token_fingerprint then
      raise exception 'CBE Bank v2 proof replay conflicts.';
    end if;
  elsif v_capture.proof_status = 'pending_lookup'
    and v_capture.duplicate_state = 'none' then
    if v_existing.candidate_id is not null then
      raise exception 'CBE Bank v2 source provenance conflicts.';
    end if;
    insert into app.cbe_bank_v2_source_tokens (
      candidate_id, token_ciphertext, token_fingerprint)
      values (v_capture.candidate_id, p_v2_token_ciphertext, p_v2_token_fingerprint);
  end if;
  return query select v_capture.candidate_id, v_capture.proof_status,
    v_capture.submitted_at, v_capture.request_replayed, v_capture.duplicate_state;
end;
$$;
alter function app.capture_telegram_cbe_bank_v2_candidate(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_v2_candidate(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions_runtime;
grant execute on function app.capture_telegram_cbe_bank_v2_candidate(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  to fetanagent_player_actions;

-- The earlier worker continues to serve FT-only jobs during a rolling release.
-- It cannot claim a v2 job and accidentally send it through the PDF source.
do $legacy_claim_guard$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job()'::pg_catalog.regprocedure);
  v_old text := '      and job.attempt_count < 20';
  v_new text := $replacement$      and job.attempt_count < 20
      and not exists (select 1 from app.cbe_bank_v2_source_tokens v2
        where v2.candidate_id = job.candidate_id)$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank lookup claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$legacy_claim_guard$;

-- More historical receiver revisions than the bounded lookup can compare must
-- become a durable review case, never a repeatedly unparseable lease.
do $legacy_receiver_bound$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job()'::pg_catalog.regprocedure);
  v_old text := '  if v_revisions is null then';
  v_new text := $replacement$  if pg_catalog.jsonb_array_length(v_revisions) > 8 then
    insert into app.cbe_bank_review_holds(candidate_id, reason_code)
      values(v_candidate.id, 'receiver_mismatch')
      on conflict on constraint cbe_bank_review_holds_pkey do nothing;
    update app.cbe_bank_lookup_jobs job set status = 'held_review',
      last_reason = 'receiver_mismatch', updated_at = v_now
      where job.candidate_id = v_candidate.id;
    return;
  end if;
  if v_revisions is null then$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank receiver claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$legacy_receiver_bound$;

-- The new worker claims either source through the same lease queue. Only it may
-- read protected v2 tokens. Receiver revisions include every configured history.
create function app.claim_cbe_bank_lookup_job_v2()
returns table (
  candidate_id uuid, lease_token uuid, reference_ciphertext text,
  reference_fingerprint text, reference_masked text, receiver_revisions jsonb,
  v2_token_ciphertext text, v2_token_fingerprint text
)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_source app.cbe_bank_v2_source_tokens%rowtype;
  v_revisions jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres', 'fetanagent_cbe_bank_lookup_runtime') then
    raise exception using errcode = '42501', message = 'CBE Bank lookup is unavailable.';
  end if;
  if not exists (select 1 from app.cbe_bank_route_control control
    where control.singleton and control.enabled and control.cutover_at <= v_now) then
    return;
  end if;
  select job.* into v_job from app.cbe_bank_lookup_jobs job
    join app.cbe_bank_deposit_candidates candidate on candidate.id = job.candidate_id
    where candidate.submitted_at >= (select cutover_at from app.cbe_bank_route_control
      where singleton)
      and job.attempt_count < 20
      and job.run_after <= v_now
      and (job.status in ('queued', 'retry_wait')
        or (job.status = 'leased' and job.lease_expires_at < v_now))
    order by job.run_after, candidate.submitted_at, job.candidate_id
    for update of job skip locked limit 1;
  if v_job.candidate_id is null then return; end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = v_job.candidate_id for share;
  select * into v_source from app.cbe_bank_v2_source_tokens source
    where source.candidate_id = v_candidate.id for share;
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', receiver.id, 'version', receiver.version,
      'ciphertext', receiver.account_reference_ciphertext,
      'fingerprint', receiver.account_reference_fingerprint,
      'masked', receiver.account_reference_masked,
      'holderName', receiver.account_holder_name,
      'active', receiver.status = 'active' and receiver.retired_at is null
    ) order by receiver.version desc)
    into v_revisions
    from app.receiver_accounts receiver
    where receiver.provider_id = v_candidate.payment_provider_id;
  if pg_catalog.jsonb_array_length(v_revisions) > 8 then
    insert into app.cbe_bank_review_holds(candidate_id, reason_code)
      values(v_candidate.id, 'receiver_mismatch')
      on conflict on constraint cbe_bank_review_holds_pkey do nothing;
    update app.cbe_bank_lookup_jobs job set status = 'held_review',
      last_reason = 'receiver_mismatch', updated_at = v_now
      where job.candidate_id = v_candidate.id;
    return;
  end if;
  if v_revisions is null then
    raise exception 'CBE Bank receiver revisions are unavailable.';
  end if;
  update app.cbe_bank_lookup_jobs job set
      status = 'leased', lease_token = pg_catalog.gen_random_uuid(),
      lease_expires_at = v_now + interval '2 minutes',
      attempt_count = job.attempt_count + 1, updated_at = v_now
    where job.candidate_id = v_job.candidate_id
    returning * into v_job;
  return query select v_candidate.id, v_job.lease_token,
    v_candidate.reference_ciphertext, v_candidate.reference_fingerprint,
    v_candidate.reference_masked, v_revisions,
    v_source.token_ciphertext, v_source.token_fingerprint;
end;
$$;
alter function app.claim_cbe_bank_lookup_job_v2() owner to postgres;
revoke all on function app.claim_cbe_bank_lookup_job_v2()
  from public, anon, authenticated, service_role;
grant execute on function app.claim_cbe_bank_lookup_job_v2()
  to fetanagent_cbe_bank_lookup;

-- The existing digest column remains named pdf_sha256 for compatibility with
-- the live Owner and execution projections. For v2 it holds the JSON digest.
alter table app.cbe_bank_receipt_observations
  drop constraint cbe_bank_receipt_observations_adapter_version_check;
alter table app.cbe_bank_receipt_observations
  add constraint cbe_bank_receipt_observations_adapter_version_check
  check (adapter_version in ('cbe-bank-vat-receipt-v1','cbe-bank-v2-json-v1'));

do $v2_completion_adapter$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old text := 'p_pdf_sha256, ''cbe-bank-vat-receipt-v1''';
  v_new text := $replacement$p_pdf_sha256,
        case when exists (select 1 from app.cbe_bank_v2_source_tokens v2
          where v2.candidate_id = p_candidate_id)
          then 'cbe-bank-v2-json-v1' else 'cbe-bank-vat-receipt-v1' end$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank lookup completion changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$v2_completion_adapter$;

-- Carry the actual bank source version into the immutable evidence and
-- verification attempt; the existing claim and one-shot job are unchanged.
do $v2_settlement_adapter$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.finalize_cbe_bank_verified_candidate(uuid)'::pg_catalog.regprocedure);
  v_old text := '''cbe-bank-vat-receipt-v1''';
  v_new text := 'v_observation.adapter_version';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or (pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,'')))
      <> 2 * pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank settlement changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$v2_settlement_adapter$;

do $v2_execution_adapter$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.assess_cbe_bank_execution_job(uuid)'::pg_catalog.regprocedure);
  v_old text := 'and evidence.evidence_digest = observation.pdf_sha256';
  v_new text := $replacement$and evidence.evidence_digest = observation.pdf_sha256
    and evidence.adapter_version = observation.adapter_version$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank execution assessment changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$v2_execution_adapter$;

commit;
