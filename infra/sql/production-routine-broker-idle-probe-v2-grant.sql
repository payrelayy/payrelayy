-- Run only from the exact-main, explicitly opted-in production runtime workflow.
-- This grants the broker's bounded idle probe without changing money controls.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '15s';

do $preflight$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or not exists (
      select 1 from pg_catalog.pg_proc routine
      where routine.oid =
        'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)'::pg_catalog.regprocedure
        and routine.proowner = 'postgres'::pg_catalog.regrole
        and routine.prorettype = 'pg_catalog.text'::pg_catalog.regtype
        and routine.prosecdef and routine.provolatile = 'v'
        and routine.proconfig = array[
          'search_path=pg_catalog', 'statement_timeout=2s'
        ]::text[]
        and routine.proacl = array['postgres=X/postgres'::pg_catalog.aclitem]
        and pg_catalog.encode(extensions.digest(routine.prosrc, 'sha256'), 'hex') =
          '086e8bf310cf6272414ba96a64f81de5645ae21882f961f631ed90022ff7399c'
    ) or not exists (
      select 1 from pg_catalog.pg_class relation
      where relation.oid =
        'app.routine_telebirr_worker_heartbeat_v2'::pg_catalog.regclass
        and relation.relkind = 'r'
        and relation.relowner = 'postgres'::pg_catalog.regrole
        and relation.relrowsecurity and relation.relforcerowsecurity
        and not pg_catalog.has_table_privilege(
          'fetanagent_routine_deposit_broker_runtime', relation.oid,
          'select,insert,update,delete'
        )
    ) or not pg_catalog.pg_has_role(
      'fetanagent_routine_deposit_broker_runtime',
      'fetanagent_routine_deposit_broker', 'member'
    ) then
    raise exception 'The reviewed bounded broker probe grant is unavailable.';
  end if;
end;
$preflight$;

grant execute on function app.probe_routine_telebirr_broker_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,
  text,text,text,jsonb,text
) to fetanagent_routine_deposit_broker;

do $verify$
begin
  if not pg_catalog.has_function_privilege(
    'fetanagent_routine_deposit_broker_runtime',
    'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)',
    'execute'
  ) or not exists (
    select 1 from pg_catalog.pg_proc routine
    where routine.oid =
      'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)'::pg_catalog.regprocedure
      and (
        select pg_catalog.array_agg(grant_item::text order by grant_item::text)
        from pg_catalog.unnest(routine.proacl) grant_item
      ) = array[
        'fetanagent_routine_deposit_broker=X/postgres',
        'postgres=X/postgres'
      ]::text[]
  ) then
    raise exception 'The bounded broker probe grant did not match the reviewed ACL.';
  end if;
end;
$verify$;
commit;
