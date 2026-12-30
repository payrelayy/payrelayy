-- Activate bounded cleanup only after a monitored live canary of the dormant function.
-- This job affects pg_cron operational logs, not customer payment evidence.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

do $schedule$
declare
  v_function pg_catalog.pg_proc%rowtype;
  v_jobid bigint;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Cron history scheduling requires the postgres operator.';
  end if;
  if pg_catalog.to_regclass('cron.job') is null
     or pg_catalog.to_regclass('cron.job_run_details') is null
     or pg_catalog.to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'The production pg_cron scheduler is unavailable.';
  end if;

  select * into v_function
  from pg_catalog.pg_proc
  where oid = pg_catalog.to_regprocedure('app.purge_expired_cron_run_history(integer)');
  if not found
     or v_function.proowner <> 'postgres'::pg_catalog.regrole
     or v_function.prosecdef
     or pg_catalog.md5(pg_catalog.replace(v_function.prosrc, E'\r\n', E'\n'))
        <> 'c4aea45e7af10e79f6010c561302e412'
     or v_function.proconfig is distinct from array[
       'search_path=pg_catalog', 'lock_timeout=1s', 'statement_timeout=90s'
     ]::text[] then
    raise exception 'The reviewed cron history cleanup function has drifted.';
  end if;
  if pg_catalog.has_function_privilege('anon', v_function.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', v_function.oid, 'EXECUTE')
     or pg_catalog.has_function_privilege('service_role', v_function.oid, 'EXECUTE') then
    raise exception 'The cron history cleanup function has an unexpected runtime grant.';
  end if;
  if exists (
    select 1 from cron.job
    where jobname = 'fetanagent-cron-run-history-retention-v1'
  ) then
    raise exception 'The cron history retention job name is already present.';
  end if;

  v_jobid := cron.schedule(
    'fetanagent-cron-run-history-retention-v1',
    '43 * * * *',
    'select app.purge_expired_cron_run_history(5000)'
  );
  if not exists (
    select 1 from cron.job
    where jobid = v_jobid
      and jobname = 'fetanagent-cron-run-history-retention-v1'
      and schedule = '43 * * * *'
      and command = 'select app.purge_expired_cron_run_history(5000)'
      and username = 'postgres'
      and active
  ) then
    raise exception 'The cron history retention schedule is incomplete.';
  end if;
end;
$schedule$;
commit;
