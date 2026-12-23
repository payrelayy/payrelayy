-- The poller is the sole settlement entry point. Its SECURITY DEFINER body
-- invokes the finalizer as postgres; the runtime must not call it directly.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $guard$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or (select count(*) <> 1 from app.cbe_bank_route_control where singleton and not enabled)
    or not has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
      'app.finalize_cbe_bank_verified_candidate(uuid)', 'EXECUTE')
    or not has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
      'app.settle_next_cbe_bank_verified()', 'EXECUTE')
    or not (select routine.prosecdef and routine.proowner = 'postgres'::regrole
      and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
      from pg_proc routine
      where routine.oid = 'app.settle_next_cbe_bank_verified()'::regprocedure)
  then
    raise exception 'CBE Bank settlement entry point is unavailable';
  end if;
end;
$guard$;
revoke execute on function app.finalize_cbe_bank_verified_candidate(uuid)
  from fetanagent_cbe_bank_settlement;
do $verify$
begin
  if has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
      'app.finalize_cbe_bank_verified_candidate(uuid)', 'EXECUTE')
    or not has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
      'app.settle_next_cbe_bank_verified()', 'EXECUTE')
    or (select count(*) <> 1 from pg_proc routine
      join pg_namespace namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app'
        and has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
          routine.oid, 'EXECUTE'))
  then
    raise exception 'CBE Bank settlement runtime still has extra authority';
  end if;
end;
$verify$;
commit;
