-- Pull-only bank source. The lookup worker can read protected candidates and record
-- bank-hosted receipt facts. It cannot create a payment claim or a credit job.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create role fetanagent_cbe_bank_lookup
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 4;
create role fetanagent_cbe_bank_lookup_runtime
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 4;
grant fetanagent_cbe_bank_lookup to fetanagent_cbe_bank_lookup_runtime
  with inherit true, set false, admin false;
grant usage on schema app to fetanagent_cbe_bank_lookup;

create function app.claim_cbe_bank_lookup_job()
returns table (
  candidate_id uuid, lease_token uuid, reference_ciphertext text,
  reference_fingerprint text, reference_masked text, receiver_revisions jsonb
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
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
      and job.attempt_count < 12
      and job.run_after <= v_now
      and (job.status in ('queued', 'retry_wait')
        or (job.status = 'leased' and job.lease_expires_at < v_now))
    order by job.run_after, candidate.submitted_at, job.candidate_id
    for update of job skip locked limit 1;
  if v_job.candidate_id is null then return; end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = v_job.candidate_id for share;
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
    where receiver.provider_id = v_candidate.payment_provider_id
      and (receiver.status = 'active'
        or receiver.retired_at >= v_candidate.submitted_at - interval '1 hour');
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
    v_candidate.reference_masked, v_revisions;
end;
$$;
alter function app.claim_cbe_bank_lookup_job() owner to postgres;
revoke all on function app.claim_cbe_bank_lookup_job()
  from public, anon, authenticated, service_role;
grant execute on function app.claim_cbe_bank_lookup_job()
  to fetanagent_cbe_bank_lookup;

create function app.complete_cbe_bank_lookup_job(
  p_candidate_id uuid, p_lease_token uuid, p_result_kind text,
  p_receiver_account_id uuid, p_receiver_account_version integer,
  p_amount_minor bigint, p_occurred_at timestamptz, p_pdf_sha256 text,
  p_review_reason text
)
returns text language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_hold_reason text;
  v_delay_seconds integer;
begin
  if session_user not in ('postgres', 'fetanagent_cbe_bank_lookup_runtime')
    or p_candidate_id is null or p_lease_token is null
    or p_result_kind is null
    or p_result_kind not in ('found', 'old_receiver', 'not_found_yet', 'unavailable', 'review') then
    raise exception using errcode = '42501', message = 'CBE Bank lookup completion is unavailable.';
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id = p_candidate_id for update;
  if v_job.status is distinct from 'leased'
    or v_job.lease_token is distinct from p_lease_token
    or v_job.lease_expires_at <= v_now then
    raise exception 'CBE Bank lookup lease is unavailable.';
  end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id for share;
  if v_candidate.id is null then raise exception 'CBE Bank candidate is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint, 20261223));
  if not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and v_candidate.submitted_at >= control.cutover_at) then
    v_hold_reason := 'policy_unavailable';
  end if;

  if v_hold_reason is not null then
    null;
  elsif p_result_kind in ('found', 'old_receiver') then
    if p_receiver_account_id is null or p_receiver_account_version is null
      or p_amount_minor is null or p_amount_minor not between 1 and 1000000000000
      or p_occurred_at is null or p_pdf_sha256 is null
      or p_pdf_sha256 !~ '^[0-9a-f]{64}$'
      or p_review_reason is not null then
      raise exception 'CBE Bank receipt facts are invalid.';
    end if;
    select * into v_receiver from app.receiver_accounts receiver
      where receiver.id = p_receiver_account_id
        and receiver.provider_id = v_candidate.payment_provider_id
        and receiver.version = p_receiver_account_version for share;
    if v_receiver.id is null then
      raise exception 'CBE Bank receipt receiver is unavailable.';
    end if;
    if exists (select 1 from app.cbe_bank_deposit_candidates previous
      where previous.reference_fingerprint = v_candidate.reference_fingerprint
        and (previous.submitted_at, previous.id) <
          (v_candidate.submitted_at, v_candidate.id)) then
      v_hold_reason := 'duplicate_reference';
    elsif exists (select 1 from app.cbe_bank_receipt_observations prior
      where prior.reference_fingerprint = v_candidate.reference_fingerprint
        and prior.candidate_id <> v_candidate.id) then
      v_hold_reason := 'reference_reused';
    else
      insert into app.cbe_bank_receipt_observations (
        candidate_id, reference_fingerprint, receiver_account_id,
        receiver_account_version, amount_minor, occurred_at, retrieved_at,
        pdf_sha256, adapter_version
      ) values (
        v_candidate.id, v_candidate.reference_fingerprint, v_receiver.id,
        v_receiver.version, p_amount_minor, p_occurred_at, v_now,
        p_pdf_sha256, 'cbe-bank-vat-receipt-v1'
      );
    end if;
    if v_hold_reason is null then
      if p_result_kind = 'old_receiver'
        or v_receiver.status <> 'active' or v_receiver.retired_at is not null
        or v_receiver.id <> v_candidate.receiver_account_id
        or v_receiver.version <> v_candidate.receiver_account_version then
        v_hold_reason := 'old_receiver';
      elsif p_amount_minor not between 2500 and 2500000 then
        v_hold_reason := 'amount_out_of_range';
      elsif p_occurred_at > v_now
        or p_occurred_at > v_candidate.submitted_at + interval '5 minutes' then
        v_hold_reason := 'payment_future';
      elsif p_occurred_at < v_candidate.submitted_at - interval '1 hour'
        or v_now >= p_occurred_at + interval '1 hour' then
        v_hold_reason := 'payment_stale';
      end if;
    end if;
    if v_hold_reason is null then
      update app.cbe_bank_lookup_jobs job set status = 'verified',
        lease_token = null, lease_expires_at = null, updated_at = v_now,
        last_reason = null
        where job.candidate_id = p_candidate_id;
      return 'verified';
    end if;
  elsif p_result_kind in ('not_found_yet', 'unavailable') then
    if p_receiver_account_id is not null or p_receiver_account_version is not null
      or p_amount_minor is not null or p_occurred_at is not null
      or p_pdf_sha256 is not null or p_review_reason is not null then
      raise exception 'CBE Bank lookup result shape is invalid.';
    end if;
    if v_job.attempt_count < 12
      and v_now < v_candidate.submitted_at + interval '5 minutes' then
      v_delay_seconds := least(60, 5 * v_job.attempt_count);
      update app.cbe_bank_lookup_jobs job set status = 'retry_wait',
        lease_token = null, lease_expires_at = null,
        run_after = v_now + pg_catalog.make_interval(secs => v_delay_seconds),
        updated_at = v_now, last_reason = p_result_kind
        where job.candidate_id = p_candidate_id;
      return 'retry_wait';
    end if;
    v_hold_reason := case p_result_kind when 'unavailable' then 'source_unavailable'
      else 'payment_not_found' end;
  else
    if p_receiver_account_id is not null or p_receiver_account_version is not null
      or p_amount_minor is not null or p_occurred_at is not null
      or p_pdf_sha256 is not null
      or p_review_reason is null
      or p_review_reason not in ('ambiguous', 'conflicting_facts',
        'receiver_mismatch', 'parse') then
      raise exception 'CBE Bank lookup review shape is invalid.';
    end if;
    v_hold_reason := case p_review_reason
      when 'parse' then 'receipt_unreadable'
      when 'receiver_mismatch' then 'receiver_mismatch'
      else 'receipt_conflict' end;
  end if;
  insert into app.cbe_bank_review_holds (candidate_id, reason_code)
    values (p_candidate_id, v_hold_reason)
    on conflict (candidate_id) do nothing;
  update app.cbe_bank_lookup_jobs job set status = 'held_review',
    lease_token = null, lease_expires_at = null, updated_at = v_now,
    last_reason = v_hold_reason
    where job.candidate_id = p_candidate_id;
  return 'held_review';
end;
$$;
alter function app.complete_cbe_bank_lookup_job(
  uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text) owner to postgres;
revoke all on function app.complete_cbe_bank_lookup_job(
  uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)
  from public, anon, authenticated, service_role;
grant execute on function app.complete_cbe_bank_lookup_job(
  uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)
  to fetanagent_cbe_bank_lookup;
commit;
