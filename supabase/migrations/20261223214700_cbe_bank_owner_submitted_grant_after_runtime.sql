-- Apply only after the Owner runtime includes the Bank list in its strict
-- startup catalog. The two preceding emergency migrations are already in
-- the production migration ledger and are checked in here for parity.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $grant_bank_submitted$
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or not exists (select 1 from pg_catalog.pg_proc routine
      where routine.oid =
        'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::regprocedure
        and routine.proowner = 'postgres'::regrole
        and routine.prosecdef
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and routine.proacl::text = '{postgres=X/postgres}') then
    raise exception 'The reviewed Owner Bank list grant boundary changed.';
  end if;
end;
$grant_bank_submitted$;
grant execute on function app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
  to fetanagent_owner_control;
do $check_bank_submitted$
begin
  if not has_function_privilege('fetanagent_owner_control_runtime',
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)', 'EXECUTE')
    or has_function_privilege('anon',
      'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)', 'EXECUTE')
    or has_function_privilege('authenticated',
      'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)', 'EXECUTE') then
    raise exception 'The Owner Bank list grant was not isolated.';
  end if;
end;
$check_bank_submitted$;
commit;
