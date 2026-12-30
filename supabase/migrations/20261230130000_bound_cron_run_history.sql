-- Bound pg_cron operational run history without altering payment evidence or claims.
-- The watchdog and activation checks only require the most recent successful run.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

create function app.purge_expired_cron_run_history(p_limit integer default 1000)
returns integer
language plpgsql
security invoker
set search_path = pg_catalog
set lock_timeout = '1s'
set statement_timeout = '90s'
as $function$
declare
  v_deleted integer;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Cron history retention requires the postgres operator.';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception 'Cron history retention limit must be between 1 and 5000.';
  end if;

  -- A bounded batch avoids an unbounded initial delete. Keep unfinished runs and
  -- thirty days of operational evidence for watchdog and incident inspection.
  with due as (
    select history.runid
    from cron.job_run_details history
    where history.end_time < pg_catalog.statement_timestamp() - interval '30 days'
    order by history.runid
    limit p_limit
    for update of history skip locked
  )
  delete from cron.job_run_details history
  using due
  where history.runid = due.runid;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$function$;

alter function app.purge_expired_cron_run_history(integer) owner to postgres;
revoke all on function app.purge_expired_cron_run_history(integer)
  from public, anon, authenticated, service_role;
comment on function app.purge_expired_cron_run_history(integer) is
  'Postgres-only bounded cleanup of completed pg_cron runs older than 30 days; at most 5000 rows per call. No schedule is installed by this migration.';

do $preflight$
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Cron history retention installation requires postgres.';
  end if;

  if pg_catalog.to_regclass('cron.job_run_details') is null
     and pg_catalog.to_regclass('sql_integration.applied_migrations') is null then
    raise exception 'Production cron history retention requires pg_cron.';
  end if;
  if pg_catalog.to_regclass('cron.job_run_details') is not null
     and not (
       pg_catalog.has_table_privilege('cron.job_run_details', 'SELECT')
       and pg_catalog.has_table_privilege('cron.job_run_details', 'UPDATE')
       and pg_catalog.has_table_privilege('cron.job_run_details', 'DELETE')
     ) then
    raise exception 'The postgres operator lacks cron history cleanup privileges.';
  end if;
end;
$preflight$;
commit;
