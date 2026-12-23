-- Bank execution must pass the same receiver and route checks as Bank
-- customer readiness, without using a worker heartbeat to authorize the
-- worker's own next lease. The earlier transition helper knew only wallets.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

do $extend_bank_transition$
declare
  v_source text;
  v_anchor constant text :=
    '  if p_provider_code not in (''telebirr'', ''cbe_birr'') then return ''unsupported''; end if;';
  v_bank constant text := $bank$
  if p_provider_code = 'cbe_bank' then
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
    return 'ready';
  end if;
$bank$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or not exists (select 1 from pg_catalog.pg_proc routine
      where routine.oid =
        'app.owner_provider_deposit_transition_readiness(text)'::pg_catalog.regprocedure
        and routine.proowner = 'postgres'::pg_catalog.regrole
        and routine.prosecdef
        and routine.proconfig = array['search_path=pg_catalog']::text[]
        and pg_catalog.md5(routine.prosrc) =
          'fd37bed90572df28202e8b3d74f8714c') then
    raise exception 'The reviewed receiver transition helper changed.';
  end if;
  select pg_catalog.pg_get_functiondef(
    'app.owner_provider_deposit_transition_readiness(text)'::pg_catalog.regprocedure)
    into v_source;
  if (pg_catalog.length(v_source) -
      pg_catalog.length(pg_catalog.replace(v_source,v_anchor,'')))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The wallet-only transition anchor changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,v_bank || v_anchor);
  if not exists (select 1 from pg_catalog.pg_proc routine
    where routine.oid =
      'app.owner_provider_deposit_transition_readiness(text)'::pg_catalog.regprocedure
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and routine.prosecdef
      and routine.proconfig = array['search_path=pg_catalog']::text[]
      and pg_catalog.strpos(routine.prosrc,
        'if p_provider_code = ''cbe_bank'' then') > 0
      and pg_catalog.strpos(routine.prosrc,
        'routine_telebirr_signed_worker_recent') = 0) then
    raise exception 'The Bank transition helper was not installed.';
  end if;
end;
$extend_bank_transition$;
commit;
