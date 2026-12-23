-- Grant the four CBE Bank Owner operations only after the new Owner runtime
-- has passed its guarded deployment. The predecessor rejects these grants.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $guard$
declare
  functions regprocedure[] := array[
    'app.list_owner_cbe_bank_review_cases(uuid,integer)'::regprocedure,
    'app.list_owner_cbe_bank_manual_credits(uuid,integer)'::regprocedure,
    'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)'::regprocedure,
    'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)'::regprocedure
  ];
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or (select count(*) <> 1 from app.cbe_bank_route_control where singleton and not enabled)
    or exists (select 1 from app.owner_provider_deposit_controls
      where provider_code = 'cbe_bank' and enabled)
    or exists (select 1 from app.receiver_accounts receiver
      join app.payment_providers provider on provider.id = receiver.provider_id
      where provider.code = 'cbe_bank' and receiver.status = 'active')
    or not pg_has_role('fetanagent_owner_control_runtime',
      'fetanagent_owner_control', 'member')
    or (select count(*) <> 4 or not bool_and(
        routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not has_function_privilege('fetanagent_owner_control_runtime',
          routine.oid, 'EXECUTE')
        and not exists (select 1
          from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole,
              'fetanagent_owner_control'::regrole)))
      from pg_proc routine where routine.oid = any(functions))
  then
    raise exception 'CBE Bank Owner runtime handoff preconditions failed';
  end if;
end;
$guard$;
grant execute on function
  app.list_owner_cbe_bank_review_cases(uuid,integer),
  app.list_owner_cbe_bank_manual_credits(uuid,integer),
  app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean),
  app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  to fetanagent_owner_control;
do $verify$
begin
  if not has_function_privilege('fetanagent_owner_control_runtime',
      'app.list_owner_cbe_bank_review_cases(uuid,integer)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control_runtime',
      'app.list_owner_cbe_bank_manual_credits(uuid,integer)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control_runtime',
      'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control_runtime',
      'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)', 'EXECUTE')
    or has_function_privilege('fetanagent_player_actions_runtime',
      'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)', 'EXECUTE')
    or (select count(*) <> 4 from pg_proc routine
      join pg_namespace namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app'
        and routine.oid in (
          'app.list_owner_cbe_bank_review_cases(uuid,integer)'::regprocedure,
          'app.list_owner_cbe_bank_manual_credits(uuid,integer)'::regprocedure,
          'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)'::regprocedure,
          'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)'::regprocedure)
        and has_function_privilege('fetanagent_owner_control_runtime',
          routine.oid, 'EXECUTE'))
  then
    raise exception 'CBE Bank Owner runtime grants did not match the reviewed set';
  end if;
end;
$verify$;
commit;
