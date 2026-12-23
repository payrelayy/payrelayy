-- The bank method is separately gated and starts off. Existing all-method resume continues
-- to control the two live wallet methods; it cannot accidentally activate CBE Bank.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

do $preserve_wallet_readiness$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.owner_provider_deposit_readiness(text)'::pg_catalog.regprocedure);
  v_clone text;
begin
  v_clone := pg_catalog.regexp_replace(v_definition,
    'app[.]owner_provider_deposit_readiness[(]',
    'app.owner_provider_deposit_readiness_pre_cbe_bank(');
  if v_clone = v_definition then raise exception 'Owner method readiness changed.'; end if;
  execute v_clone;
end;
$preserve_wallet_readiness$;
alter function app.owner_provider_deposit_readiness_pre_cbe_bank(text) owner to postgres;
revoke all on function app.owner_provider_deposit_readiness_pre_cbe_bank(text)
  from public, anon, authenticated, service_role;

create or replace function app.owner_provider_deposit_readiness(p_provider_code text)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare v_receiver app.receiver_accounts%rowtype;
begin
  if p_provider_code <> 'cbe_bank' then
    return app.owner_provider_deposit_readiness_pre_cbe_bank(p_provider_code);
  end if;
  if not exists (select 1 from app.payment_providers provider
    where provider.code = 'cbe_bank' and provider.status = 'active'
      and provider.adapter_key = 'cbe-bank-vat-receipt-v1') then
    return 'provider_unavailable';
  end if;
  select receiver.* into v_receiver from app.receiver_accounts receiver
    join app.payment_providers provider on provider.id = receiver.provider_id
    where provider.code = 'cbe_bank' and receiver.status = 'active'
      and receiver.retired_at is null
      and receiver.active_from <= pg_catalog.clock_timestamp();
  if v_receiver.id is null then return 'receiver_missing'; end if;
  if v_receiver.account_reference_ciphertext !~
      '^receiver-v1[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{12,32}$'
    or v_receiver.account_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or v_receiver.account_reference_masked !~ '^\*{3}[0-9]{4}$'
    or v_receiver.protection_profile_version <> 1
    or v_receiver.encryption_key_version <> 1
    or v_receiver.fingerprint_key_version <> 1 then
    return 'receiver_not_protected';
  end if;
  if (select pg_catalog.count(*) from app.feature_switches feature
    where feature.feature_key in ('payment_verification','deposit_execution')
      and feature.mode = 'live') <> 2 then return 'payments_paused'; end if;
  if not exists (select 1 from app.cbe_bank_route_control control
    where control.singleton and control.enabled
      and control.cutover_at <= pg_catalog.clock_timestamp()) then
    return 'verification_paused';
  end if;
  if not app.routine_telebirr_signed_worker_recent(interval '45 seconds') then
    return 'credit_worker_offline';
  end if;
  return 'ready';
end;
$$;
alter function app.owner_provider_deposit_readiness(text) owner to postgres;
revoke all on function app.owner_provider_deposit_readiness(text)
  from public, anon, authenticated, service_role;

do $extend_owner_method_control$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.set_owner_provider_deposit_control(uuid,uuid,text,boolean)'::pg_catalog.regprocedure);
  v_old text := 'p_provider_code not in (''telebirr'', ''cbe_birr'')';
begin
  if pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')) <> pg_catalog.length(v_old) then
    raise exception 'Owner method control changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,
    'p_provider_code not in (''telebirr'', ''cbe_birr'', ''cbe_bank'')');
end;
$extend_owner_method_control$;

do $preserve_wallet_resume$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.set_owner_deposit_availability(uuid,uuid,boolean)'::pg_catalog.regprocedure);
  v_old_count text := '(select pg_catalog.count(*) from app.owner_provider_deposit_controls) <> 2';
  v_old_update text := 'where not control.enabled;';
begin
  if pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old_count,'')) <> pg_catalog.length(v_old_count)
    or pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old_update,'')) <> pg_catalog.length(v_old_update) then
    raise exception 'Owner wallet resume changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition,v_old_count,
    '(select pg_catalog.count(*) from app.owner_provider_deposit_controls where provider_code in (''telebirr'',''cbe_birr'')) <> 2');
  v_definition := pg_catalog.replace(v_definition,v_old_update,
    'where control.provider_code in (''telebirr'',''cbe_birr'') and not control.enabled;');
  execute v_definition;
end;
$preserve_wallet_resume$;

create function app.prepare_telegram_cbe_bank_destination(
  p_origin_inbound_event_id uuid,p_player_id text)
returns table(provider_code text,receiver_revision_id uuid,
  receiver_account_holder_name text,receiver_account_reference_ciphertext text,
  receiver_account_reference_fingerprint text,receiver_account_masked text,
  payments_enabled boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_selected_player text;
  v_boundary record;
  v_receiver app.receiver_accounts%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_origin_inbound_event_id is null or p_player_id is null
    or p_player_id <> pg_catalog.btrim(p_player_id)
    or pg_catalog.char_length(p_player_id) not between 1 and 64
    or p_player_id ~ '[[:space:][:cntrl:]]' then
    raise exception using errcode = '42501', message = 'CBE Bank destination is unavailable.';
  end if;
  perform app.require_owner_deposit_availability();
  perform 1 from app.cbe_bank_route_control control
    where control.singleton and control.enabled
      and control.cutover_at <= pg_catalog.clock_timestamp() for share;
  if not found then raise exception 'CBE Bank destination is unavailable.'; end if;
  if (select pg_catalog.count(*) from app.feature_switches feature
    where feature.feature_key in ('payment_verification','deposit_execution')
      and feature.mode = 'live') <> 2 then
    raise exception 'CBE Bank destination is unavailable.';
  end if;
  select selection.selected_player_id into v_selected_player
    from app.get_telegram_saved_player_selection(p_origin_inbound_event_id) selection;
  if v_selected_player is distinct from p_player_id then
    raise exception 'CBE Bank destination is unavailable.';
  end if;
  select * into v_boundary from app.resolve_cbe_bank_candidate_player(p_player_id);
  if v_boundary.payment_provider_id is null then
    raise exception 'CBE Bank destination is unavailable.';
  end if;
  perform app.require_owner_provider_deposit_enabled(v_boundary.payment_provider_id);
  select receiver.* into v_receiver from app.receiver_accounts receiver
    where receiver.provider_id = v_boundary.payment_provider_id
      and receiver.status = 'active' and receiver.retired_at is null
      and receiver.active_from <= pg_catalog.clock_timestamp() for share;
  if v_receiver.id is null
    or v_receiver.account_holder_name <> pg_catalog.btrim(v_receiver.account_holder_name)
    or pg_catalog.char_length(v_receiver.account_holder_name) not between 3 and 160
    or v_receiver.account_holder_name ~ '[[:cntrl:]]'
    or v_receiver.account_reference_ciphertext !~
      '^receiver-v1[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{12,32}$'
    or v_receiver.account_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or v_receiver.account_reference_masked !~ '^\*{3}[0-9]{4}$' then
    raise exception 'CBE Bank receiver is unavailable.';
  end if;
  return query select 'cbe_bank'::text,v_receiver.id,v_receiver.account_holder_name,
    v_receiver.account_reference_ciphertext,v_receiver.account_reference_fingerprint,
    v_receiver.account_reference_masked,true;
end;
$$;
alter function app.prepare_telegram_cbe_bank_destination(uuid,text) owner to postgres;
revoke all on function app.prepare_telegram_cbe_bank_destination(uuid,text)
  from public, anon, authenticated, service_role;
-- Customer grants are introduced with the matching API and bot release.
commit;
