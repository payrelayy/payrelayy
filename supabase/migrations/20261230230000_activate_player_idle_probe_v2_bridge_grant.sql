-- Activate only the prepared Player idle-probe function for the existing
-- private Companion bridge role. Apply after the compatible bridge has been
-- deployed and its catalog preflight passes with this function ungranted.
-- Do not enable the Kamatera Companion's optional client flag in this release.
-- The v1 assignment, financial claim, and one-shot credit fence are unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

do $preflight$
declare
  v_probe constant pg_catalog.regprocedure :=
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'::pg_catalog.regprocedure;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Only the postgres operator may activate the Player idle probe grant.';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_proc routine
    where routine.oid = v_probe
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and routine.prosecdef and routine.prokind = 'f'
      and routine.provolatile = 'v'
      and routine.proconfig = array['search_path=pg_catalog']::text[]
      and routine.pronargs = 10 and routine.pronargdefaults = 0
      and routine.proretset
      and routine.prorettype = 'pg_catalog.text'::pg_catalog.regtype
      and pg_catalog.lower(pg_catalog.pg_get_function_result(routine.oid)) =
        'table(probe_state text)'
      -- Pin the deployed SECURITY DEFINER body before exposing this function.
      and pg_catalog.md5(pg_catalog.pg_get_functiondef(routine.oid)) =
        'ecbcc473081c470565a4216de896e771'
      and routine.proacl = array['postgres=X/postgres'::pg_catalog.aclitem]
  ) then
    raise exception 'The prepared Player idle probe contract or private ACL changed.';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_roles role
    where role.rolname = 'fetanagent_companion_device_bridge'
      and not role.rolcanlogin and not role.rolinherit
      and not role.rolsuper and not role.rolbypassrls
      and role.rolconnlimit = 2
  ) or not exists (
    select 1 from pg_catalog.pg_auth_members membership
    where membership.roleid = 'fetanagent_companion_device_bridge'::pg_catalog.regrole
      and membership.member =
        'fetanagent_companion_device_bridge_runtime'::pg_catalog.regrole
      and membership.inherit_option
      and not membership.set_option and not membership.admin_option
  ) or exists (
    select 1 from pg_catalog.pg_auth_members membership
    where membership.roleid = 'fetanagent_companion_device_bridge'::pg_catalog.regrole
      and membership.member not in (
        'postgres'::pg_catalog.regrole,
        'fetanagent_companion_device_bridge_runtime'::pg_catalog.regrole
      )
  ) then
    raise exception 'The private Companion bridge role boundary changed.';
  end if;
end;
$preflight$;

grant execute on function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) to fetanagent_companion_device_bridge;

do $verify$
declare
  v_probe constant pg_catalog.regprocedure :=
    'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'::pg_catalog.regprocedure;
begin
  if not pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge_runtime', v_probe, 'EXECUTE'
  ) or not pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge', v_probe, 'EXECUTE'
  ) or pg_catalog.has_function_privilege('anon', v_probe, 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', v_probe, 'EXECUTE')
    or pg_catalog.has_function_privilege('service_role', v_probe, 'EXECUTE')
    or exists (
      select 1
      from pg_catalog.pg_proc routine
      cross join lateral pg_catalog.aclexplode(routine.proacl) privilege
      where routine.oid = v_probe
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantee <> routine.proowner
        and privilege.grantee <>
          'fetanagent_companion_device_bridge'::pg_catalog.regrole
    ) then
    raise exception 'The Player idle probe grant escaped the private bridge boundary.';
  end if;
end;
$verify$;
commit;
