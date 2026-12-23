-- The signed worker probe must use the recent-lease index even when the
-- Companion is absent. A volatile cutoff made Postgres scan old lease entries
-- for every readiness check once this table grew large.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

do $guard$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or not exists (
      select 1 from pg_catalog.pg_proc routine
      where routine.oid =
        'app.routine_telebirr_signed_worker_recent(interval)'::pg_catalog.regprocedure
        and routine.proowner = 'postgres'::pg_catalog.regrole
        and not routine.prosecdef
        and routine.provolatile = 'v'
        and routine.prokind = 'f'
        and routine.proconfig = array['search_path=pg_catalog']::text[]
        and pg_catalog.encode(extensions.digest(routine.prosrc, 'sha256'), 'hex') =
          'd38910bd26d6bdf09cd9172fc58ace892b53385121ac5154aa935be47efd65ab'
    ) then
    raise exception 'The reviewed signed-worker liveness function changed.';
  end if;
end;
$guard$;

create or replace function app.routine_telebirr_signed_worker_recent(p_max_age interval)
returns boolean
language sql
volatile
security invoker
set search_path = pg_catalog
as $$
  select p_max_age in (interval '45 seconds', interval '90 seconds', interval '5 minutes')
    and exists (
      select 1
      from app.routine_telebirr_runtime_events activation
      join app.routine_telebirr_broker_requests request
        on request.certificate_id = activation.certificate_id
       and request.operation = 'lease'
       and request.completed_at >= activation.recorded_at
       and request.completed_at > pg_catalog.statement_timestamp() - p_max_age
      where activation.event_sequence = (
        select pg_catalog.max(latest.event_sequence)
        from app.routine_telebirr_runtime_events latest
      )
        and activation.event_kind = 'activate'
        and activation.valid_until > pg_catalog.statement_timestamp()
    )
$$;

do $verify$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc routine
    where routine.oid =
      'app.routine_telebirr_signed_worker_recent(interval)'::pg_catalog.regprocedure
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and not routine.prosecdef
      and routine.provolatile = 'v'
      and routine.proconfig = array['search_path=pg_catalog']::text[]
      and pg_catalog.strpos(routine.prosrc,
        'request.completed_at > pg_catalog.statement_timestamp() - p_max_age') > 0
      and pg_catalog.strpos(routine.prosrc, 'clock_timestamp()') = 0
  ) then
    raise exception 'The indexed signed-worker liveness probe was not installed.';
  end if;
end;
$verify$;
commit;
