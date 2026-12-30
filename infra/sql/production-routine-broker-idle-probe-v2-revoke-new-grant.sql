-- Roll back only a grant that this failed opt-in workflow added. The workflow
-- records the prior ungranted state before running the grant transaction.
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
        and pg_catalog.encode(extensions.digest(routine.prosrc, 'sha256'), 'hex') =
          '086e8bf310cf6272414ba96a64f81de5645ae21882f961f631ed90022ff7399c'
        and (
          select pg_catalog.array_agg(grant_item::text order by grant_item::text)
          from pg_catalog.unnest(routine.proacl) grant_item
        ) = array[
          'fetanagent_routine_deposit_broker=X/postgres',
          'postgres=X/postgres'
        ]::text[]
    ) then
    raise exception 'The broker idle probe ACL changed before rollback.';
  end if;
end;
$preflight$;

revoke execute on function app.probe_routine_telebirr_broker_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,
  text,text,text,jsonb,text
) from fetanagent_routine_deposit_broker;

do $verify$
begin
  if pg_catalog.has_function_privilege(
    'fetanagent_routine_deposit_broker_runtime',
    'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)',
    'execute'
  ) or not exists (
    select 1 from pg_catalog.pg_proc routine
    where routine.oid =
      'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)'::pg_catalog.regprocedure
      and routine.proacl = array['postgres=X/postgres'::pg_catalog.aclitem]
  ) then
    raise exception 'The newly added broker idle probe grant was not revoked.';
  end if;
end;
$verify$;
commit;
