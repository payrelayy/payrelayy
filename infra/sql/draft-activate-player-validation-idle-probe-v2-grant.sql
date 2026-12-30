-- REVIEW DRAFT ONLY. Keep outside supabase/migrations until the compatible
-- bridge is deployed and its exact runtime-role catalog preflight is healthy.
-- Applying this grant can make an older exact-surface bridge fail readiness.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

do $preflight$
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Only the postgres operator may activate the Player idle probe grant.';
  end if;
  if pg_catalog.to_regprocedure(
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'
  ) is null then
    raise exception 'The prepared Player idle probe function is unavailable.';
  end if;
  if pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge_runtime',
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) then
    raise exception 'The Player idle probe bridge grant is already active.';
  end if;
end;
$preflight$;

grant execute on function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) to fetanagent_companion_device_bridge;

do $verify$
begin
  if not pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge_runtime',
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'anon',
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'authenticated',
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'service_role',
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) then
    raise exception 'The Player idle probe grant did not match the private bridge boundary.';
  end if;
end;
$verify$;
commit;
