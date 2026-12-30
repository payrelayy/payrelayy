-- REVIEW DRAFT ONLY. Do not run until the Kamatera Companion v2 flag is off
-- and every client has returned to the unchanged v1 Player poll path.
-- This rollback revokes only the optional bridge probe grant. It does not
-- remove the prepared function, v1 namespace guard, replay keys, or claims.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

do $preflight$
declare
  v_probe constant pg_catalog.regprocedure :=
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'::pg_catalog.regprocedure;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or not pg_catalog.has_function_privilege(
      'fetanagent_companion_device_bridge_runtime', v_probe, 'EXECUTE'
    ) or not pg_catalog.has_function_privilege(
      'fetanagent_companion_device_bridge', v_probe, 'EXECUTE'
    ) then
    raise exception 'The reviewed Player idle probe grant is not active.';
  end if;
end;
$preflight$;

revoke execute on function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) from fetanagent_companion_device_bridge;

do $verify$
declare
  v_probe constant pg_catalog.regprocedure :=
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'::pg_catalog.regprocedure;
begin
  if pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge_runtime', v_probe, 'EXECUTE'
  ) or pg_catalog.has_function_privilege('anon', v_probe, 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', v_probe, 'EXECUTE')
    or pg_catalog.has_function_privilege('service_role', v_probe, 'EXECUTE') then
    raise exception 'The Player idle probe bridge grant rollback did not close.';
  end if;
end;
$verify$;
commit;
