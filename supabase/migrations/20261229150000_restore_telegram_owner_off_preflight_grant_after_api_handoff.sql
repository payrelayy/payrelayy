-- Restore the private Owner Off preflight only after the replacement API is
-- deployed and healthy with the staged, ungranted function. The production
-- release operator checks that deployment before applying this migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $owner_off_preflight_regrant$
declare
  v_function oid := pg_catalog.to_regprocedure(
    'app.telegram_payment_method_owner_enabled(text)');
begin
  if v_function is null or not exists (
    select 1 from pg_catalog.pg_proc routine
    join pg_catalog.pg_roles owner on owner.oid = routine.proowner
    where routine.oid = v_function
      and owner.rolname = 'postgres'
      and routine.prokind = 'f'
      and routine.prosecdef
      and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
  ) then
    raise exception 'The Owner Off preflight function is absent or unsafe.';
  end if;

  if pg_catalog.has_function_privilege(
      'fetanagent_player_actions', v_function, 'EXECUTE')
    or pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime', v_function, 'EXECUTE')
    or exists (
      select 1 from pg_catalog.pg_proc routine
      cross join lateral pg_catalog.aclexplode(
        coalesce(routine.proacl,
          pg_catalog.acldefault('f', routine.proowner))) privilege
      where routine.oid = v_function
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantee <> routine.proowner
    ) then
    raise exception 'The Owner Off preflight grant handoff is incomplete.';
  end if;
end;
$owner_off_preflight_regrant$;

grant execute on function app.telegram_payment_method_owner_enabled(text)
  to fetanagent_player_actions;

do $owner_off_preflight_regrant_check$
declare
  v_function oid := pg_catalog.to_regprocedure(
    'app.telegram_payment_method_owner_enabled(text)');
begin
  if not pg_catalog.has_function_privilege(
      'fetanagent_player_actions', v_function, 'EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime', v_function, 'EXECUTE')
    or pg_catalog.has_function_privilege('public', v_function, 'EXECUTE')
    or pg_catalog.has_function_privilege('anon', v_function, 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', v_function, 'EXECUTE')
    or pg_catalog.has_function_privilege('service_role', v_function, 'EXECUTE')
    or exists (
      select 1 from pg_catalog.pg_proc routine
      cross join lateral pg_catalog.aclexplode(
        coalesce(routine.proacl,
          pg_catalog.acldefault('f', routine.proowner))) privilege
      where routine.oid = v_function
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantee not in (
          routine.proowner,
          (select oid from pg_catalog.pg_roles
            where rolname = 'fetanagent_player_actions')
        )
    ) then
    raise exception 'The Owner Off preflight grant is not private.';
  end if;
end;
$owner_off_preflight_regrant_check$;
commit;
