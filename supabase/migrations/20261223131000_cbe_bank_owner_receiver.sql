-- Owner controls one active bank destination. Rotating it does not rewrite old
-- candidates or source observations; those remain held for explicit review.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;
alter table app.owner_provider_deposit_controls
  drop constraint owner_provider_deposit_controls_supported_check;
alter table app.owner_provider_deposit_controls
  add constraint owner_provider_deposit_controls_supported_check
  check (provider_code in ('telebirr','cbe_birr','cbe_bank'));

create function app.rotate_owner_cbe_bank_receiver(
  p_actor_auth_user_id uuid, p_request_id uuid, p_holder_name text,
  p_account_ciphertext text, p_account_fingerprint text,
  p_account_masked text, p_reason text
)
returns table (
  receiver_revision_id uuid, revision integer, account_holder_name text,
  account_reference_masked text, receiver_status text,
  active_from timestamptz, retired_at timestamptz
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_admin_id uuid;
  v_provider app.payment_providers%rowtype;
  v_existing app.receiver_accounts%rowtype;
  v_current app.receiver_accounts%rowtype;
  v_new app.receiver_accounts%rowtype;
  v_version integer;
  v_changed_at timestamptz;
begin
  if session_user not in ('postgres', 'fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_request_id is null
    or p_holder_name is null or p_holder_name <> pg_catalog.btrim(p_holder_name)
    or pg_catalog.char_length(p_holder_name) not between 3 and 160
    or p_holder_name ~ '[[:cntrl:]]'
    or p_account_ciphertext is null or p_account_ciphertext !~
      '^receiver-v1[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{12,32}$'
    or p_account_fingerprint is null or p_account_fingerprint !~ '^[0-9a-f]{64}$'
    or p_account_masked is null or p_account_masked !~ '^\*{3}[0-9]{4}$'
    or p_reason is null or p_reason not in
      ('initial_configuration','account_rotation','provider_incident_recovery','owner_correction') then
    raise exception using errcode = '42501', message = 'CBE Bank receiver change is unavailable.';
  end if;
  select admin.id into v_admin_id from app.admin_users admin
    where admin.auth_user_id = p_actor_auth_user_id
      and admin.role = 'owner' and admin.status = 'active' for share;
  if v_admin_id is null then
    raise exception using errcode = '42501', message = 'Only the active Owner can change CBE Bank.';
  end if;
  -- Intake and settlement take the same row lock before selecting a receiver.
  perform 1 from app.cbe_bank_route_control control where control.singleton for update;
  insert into app.payment_providers (code, display_name, adapter_key, status)
    values ('cbe_bank', 'CBE Bank', 'cbe-bank-vat-receipt-v1', 'active')
    on conflict (code) do nothing;
  select * into v_provider from app.payment_providers provider
    where provider.code = 'cbe_bank' and provider.status = 'active' for update;
  if v_provider.id is null or v_provider.display_name <> 'CBE Bank'
    or v_provider.adapter_key <> 'cbe-bank-vat-receipt-v1' then
    raise exception 'CBE Bank provider configuration is inconsistent.';
  end if;
  insert into app.owner_provider_deposit_controls(provider_code,enabled)
    values('cbe_bank',false) on conflict(provider_code) do nothing;
  select * into v_existing from app.receiver_accounts receiver
    where receiver.rotation_request_id = p_request_id for share;
  if v_existing.id is not null then
    if v_existing.provider_id <> v_provider.id
      or v_existing.account_holder_name <> p_holder_name
      or v_existing.account_reference_fingerprint <> p_account_fingerprint
      or v_existing.account_reference_masked <> p_account_masked
      or v_existing.rotation_reason <> p_reason then
      raise exception 'CBE Bank receiver request replay conflicts.';
    end if;
    return query select v_existing.id, v_existing.version,
      v_existing.account_holder_name, v_existing.account_reference_masked,
      v_existing.status::text, v_existing.active_from, v_existing.retired_at;
    return;
  end if;
  if exists (select 1 from app.deposit_jobs job
      join app.deposit_intents intent on intent.id = job.deposit_intent_id
      where intent.payment_provider_id = v_provider.id
        and job.job_kind = 'execute_deposit'
        and job.status in ('queued','leased','retry_wait'))
    or exists (select 1 from app.deposit_execution_attempts attempt
      join app.deposit_intents intent on intent.id = attempt.deposit_intent_id
      where intent.payment_provider_id = v_provider.id
        and attempt.status in ('prepared','final_action_fenced',
          'reconciliation_required','review_required')) then
    raise exception 'Resolve the in-flight CBE Bank credit before changing its receiver.';
  end if;
  select * into v_current from app.receiver_accounts receiver
    where receiver.provider_id = v_provider.id and receiver.status = 'active' for update;
  if v_current.id is not null
    and v_current.account_reference_fingerprint = p_account_fingerprint then
    raise exception 'The CBE Bank receiver is already active.';
  end if;
  select coalesce(pg_catalog.max(receiver.version), 0) + 1 into v_version
    from app.receiver_accounts receiver where receiver.provider_id = v_provider.id;
  v_changed_at := pg_catalog.clock_timestamp();
  update app.receiver_accounts receiver set status = 'inactive', retired_at = v_changed_at
    where receiver.provider_id = v_provider.id and receiver.status = 'active';
  insert into app.receiver_accounts (
    provider_id, version, account_holder_name, account_reference_ciphertext,
    verification_reference_ciphertext, account_reference_masked,
    account_reference_fingerprint, protection_profile_version,
    encryption_key_version, fingerprint_key_version,
    instructions, status, active_from, created_by_admin_id,
    rotation_request_id, rotation_reason
  ) values (
    v_provider.id, v_version, p_holder_name, p_account_ciphertext,
    p_account_ciphertext, p_account_masked,
    p_account_fingerprint, 1, 1, 1,
    pg_catalog.jsonb_build_object('method', 'bank_transfer'),
    'active', v_changed_at, v_admin_id, p_request_id, p_reason
  ) returning * into v_new;
  update app.owner_provider_deposit_controls control
    set enabled = false, receiver_rotation_pending = true,
      changed_at = v_changed_at, changed_by_admin_id = v_admin_id
    where control.provider_code = 'cbe_bank';
  insert into app.audit_events (
    actor_kind, actor_admin_id, action, resource_type, resource_id, metadata
  ) values (
    'admin', v_admin_id, 'configuration.cbe_bank_receiver_rotated',
    'receiver_account', v_new.id,
    pg_catalog.jsonb_build_object('provider_code','cbe_bank',
      'version',v_new.version,'reason',p_reason,
      'replaced_revision_id',v_current.id)
  );
  return query select v_new.id, v_new.version, v_new.account_holder_name,
    v_new.account_reference_masked, v_new.status::text,
    v_new.active_from, v_new.retired_at;
end;
$$;
alter function app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  owner to postgres;
revoke all on function app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  to fetanagent_owner_control;

-- The existing Owner history and sensitive-read functions already enforce Owner identity.
-- Extend only their underlying provider projection; keep their signatures and grants.
do $bank_owner_history$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.list_owner_receiver_accounts(uuid)'::pg_catalog.regprocedure);
  v_old text := 'where provider.code in (''cbe_birr'', ''telebirr'')';
begin
  if pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')) <> pg_catalog.length(v_old) then
    raise exception 'The Owner receiver history changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,
    'where provider.code in (''cbe_birr'', ''telebirr'', ''cbe_bank'')');
end;
$bank_owner_history$;
commit;
