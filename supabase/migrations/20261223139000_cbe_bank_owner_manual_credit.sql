-- Owner records a completed outside CBE Bank credit by FT only when that FT
-- has never been submitted. This is an Owner assertion, not bank evidence. It
-- reserves the reference without a claim or KemerBet execution job.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.owner_cbe_bank_manual_credits (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  request_id uuid not null unique,
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  reference_ciphertext text not null check (reference_ciphertext ~
    '^v2[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$'),
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  reference_masked text not null check (reference_masked ~ '^\*{3}[A-Z0-9]{4}$'),
  recorded_by_admin_id uuid not null references app.admin_users(id) on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (payment_provider_id, reference_fingerprint)
);
create index owner_cbe_bank_manual_credits_recent_idx
  on app.owner_cbe_bank_manual_credits(recorded_at desc, id desc);
alter table app.owner_cbe_bank_manual_credits owner to postgres;
alter table app.owner_cbe_bank_manual_credits enable row level security;
alter table app.owner_cbe_bank_manual_credits force row level security;
revoke all on app.owner_cbe_bank_manual_credits
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

-- The existing evidence trigger is the cross-route one-use reservation.
create or replace function app.block_automatic_evidence_for_owner_case()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    (select provider.code from app.payment_providers provider
      where provider.id = new.payment_provider_id) || ':' ||
    new.canonical_reference_fingerprint, 20261021));
  if exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id = new.payment_provider_id
        and owner_case.reference_fingerprint = new.canonical_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
      where manual_credit.payment_provider_id = new.payment_provider_id
        and manual_credit.reference_fingerprint = new.canonical_reference_fingerprint) then
    raise exception 'The payment reference is reserved for Owner resolution.';
  end if;
  return new;
end;
$$;
alter function app.block_automatic_evidence_for_owner_case() owner to postgres;
revoke all on function app.block_automatic_evidence_for_owner_case()
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.record_owner_cbe_bank_manual_credit(
  p_actor_auth_user_id uuid, p_request_id uuid,
  p_reference_ciphertext text, p_reference_fingerprint text,
  p_reference_masked text, p_outside_credit_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_provider_id uuid;
  v_existing app.owner_cbe_bank_manual_credits%rowtype;
  v_record app.owner_cbe_bank_manual_credits%rowtype;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_request_id is null
    or p_reference_ciphertext is null or p_reference_ciphertext !~
      '^v2[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$'
    or p_reference_fingerprint is null or p_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or p_reference_masked is null or p_reference_masked !~ '^\*{3}[A-Z0-9]{4}$'
    or p_outside_credit_confirmed is distinct from true then
    raise exception using errcode = '42501', message = 'The Owner manual credit is unavailable.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active' for share;
  if v_actor_id is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select provider.id into v_provider_id from app.payment_providers provider
    where provider.code = 'cbe_bank' and provider.status = 'active' for share;
  if v_provider_id is null then raise exception 'CBE Bank is not configured.'; end if;

  -- Match the global credit, bank settlement, intake, and evidence lock order.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing', 20261004));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || p_reference_fingerprint, 20261223));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank_reference:' || p_reference_fingerprint, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || p_reference_fingerprint, 20261021));

  select * into v_existing from app.owner_cbe_bank_manual_credits manual_credit
    where manual_credit.request_id = p_request_id for share;
  if v_existing.id is not null then
    if v_existing.payment_provider_id <> v_provider_id
      or v_existing.reference_fingerprint <> p_reference_fingerprint
      or v_existing.reference_masked <> p_reference_masked then
      raise exception 'The Owner manual-credit request replay conflicts.';
    end if;
    return pg_catalog.jsonb_build_object('creditId',v_existing.id,
      'status','manually_credited','alreadyRecorded',true);
  end if;
  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
      where manual_credit.payment_provider_id = v_provider_id
        and manual_credit.reference_fingerprint = p_reference_fingerprint)
    or exists (select 1 from app.cbe_bank_deposit_candidates candidate
      where candidate.payment_provider_id = v_provider_id
        and candidate.reference_fingerprint = p_reference_fingerprint)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id = v_provider_id
        and evidence.canonical_reference_fingerprint = p_reference_fingerprint) then
    raise exception 'The CBE Bank reference was already submitted or used.';
  end if;
  insert into app.owner_cbe_bank_manual_credits (
    request_id,payment_provider_id,reference_ciphertext,reference_fingerprint,
    reference_masked,recorded_by_admin_id
  ) values (
    p_request_id,v_provider_id,p_reference_ciphertext,p_reference_fingerprint,
    p_reference_masked,v_actor_id
  ) returning * into v_record;
  return pg_catalog.jsonb_build_object('creditId',v_record.id,
    'status','manually_credited','alreadyRecorded',false);
end;
$$;
alter function app.record_owner_cbe_bank_manual_credit(
  uuid,uuid,text,text,text,boolean) owner to postgres;
revoke all on function app.record_owner_cbe_bank_manual_credit(
  uuid,uuid,text,text,text,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.record_owner_cbe_bank_manual_credit(
  uuid,uuid,text,text,text,boolean)
  to fetanagent_owner_control;

create function app.list_owner_cbe_bank_manual_credits(
  p_actor_auth_user_id uuid, p_limit integer
) returns table (
  credit_id uuid,reference_ciphertext text,reference_fingerprint text,
  reference_masked text,recorded_at timestamptz
) language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_limit is null or p_limit not between 1 and 50
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  return query select manual_credit.id,manual_credit.reference_ciphertext,
    manual_credit.reference_fingerprint,manual_credit.reference_masked,
    manual_credit.recorded_at
  from app.owner_cbe_bank_manual_credits manual_credit
  order by manual_credit.recorded_at desc,manual_credit.id desc limit p_limit;
end;
$$;
alter function app.list_owner_cbe_bank_manual_credits(uuid,integer) owner to postgres;
revoke all on function app.list_owner_cbe_bank_manual_credits(uuid,integer)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.list_owner_cbe_bank_manual_credits(uuid,integer)
  to fetanagent_owner_control;

-- This terminal job state cannot be claimed by the receipt worker and never
-- satisfies the bank final-outcome poller's held-review condition.
alter table app.cbe_bank_lookup_jobs drop constraint cbe_bank_lookup_jobs_status_check;
alter table app.cbe_bank_lookup_jobs add constraint cbe_bank_lookup_jobs_status_check
  check (status in ('queued','leased','retry_wait','verified','held_review',
    'settled','manually_credited'));

-- Add the manual reservation to the existing protected duplicate projection.
do $patch_bank_duplicate$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_old text := '  if v_case.status = ''manually_credited'' or exists (';
  v_new text := '  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit'
    || E'\n' || '    where manual_credit.payment_provider_id = v_candidate.payment_provider_id'
    || E'\n' || '      and manual_credit.reference_fingerprint = v_candidate.reference_fingerprint)'
    || E'\n' || '    or v_case.status = ''manually_credited'' or exists (';
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank duplicate-state function changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_bank_duplicate$;

-- Preserve the candidate replay contract, but never enqueue a source lookup
-- for a reference the Owner already recorded as credited outside FetanAgent.
do $patch_bank_capture$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)'::pg_catalog.regprocedure);
  v_old text := '  insert into app.cbe_bank_lookup_jobs (candidate_id) values (v_existing.id);';
  v_new text := $replacement$
  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
    where manual_credit.payment_provider_id = v_existing.payment_provider_id
      and manual_credit.reference_fingerprint = v_existing.reference_fingerprint) then
    insert into app.cbe_bank_lookup_jobs (candidate_id,status,last_reason)
      values (v_existing.id,'manually_credited','owner_manual_credit');
    return query select v_existing.id,'already_used'::text,
      v_existing.submitted_at,false,'credited'::text;
    return;
  end if;
  insert into app.cbe_bank_lookup_jobs (candidate_id) values (v_existing.id);$replacement$;
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank candidate intake changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_bank_capture$;
commit;
