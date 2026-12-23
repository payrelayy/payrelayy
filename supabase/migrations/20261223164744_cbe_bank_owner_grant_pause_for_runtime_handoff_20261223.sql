begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $guard$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or (select count(*) <> 1 from app.cbe_bank_route_control where singleton and not enabled)
    or exists (select 1 from app.owner_provider_deposit_controls where provider_code = 'cbe_bank' and enabled)
    or (select count(*) <> 0 from app.receiver_accounts receiver
        join app.payment_providers provider on provider.id = receiver.provider_id
        where provider.code = 'cbe_bank' and receiver.status = 'active')
    or not has_function_privilege('fetanagent_owner_control',
      'app.list_owner_cbe_bank_review_cases(uuid,integer)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control',
      'app.list_owner_cbe_bank_manual_credits(uuid,integer)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control',
      'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)', 'EXECUTE')
    or not has_function_privilege('fetanagent_owner_control',
      'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)', 'EXECUTE')
  then
    raise exception 'CBE Bank Owner grant handoff preconditions failed';
  end if;
end;
$guard$;
revoke execute on function
  app.list_owner_cbe_bank_review_cases(uuid,integer),
  app.list_owner_cbe_bank_manual_credits(uuid,integer),
  app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean),
  app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  from fetanagent_owner_control;
do $verify$
begin
  if has_function_privilege('fetanagent_owner_control_runtime',
      'app.list_owner_cbe_bank_review_cases(uuid,integer)', 'EXECUTE')
    or has_function_privilege('fetanagent_owner_control_runtime',
      'app.list_owner_cbe_bank_manual_credits(uuid,integer)', 'EXECUTE')
    or has_function_privilege('fetanagent_owner_control_runtime',
      'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)', 'EXECUTE')
    or has_function_privilege('fetanagent_owner_control_runtime',
      'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)', 'EXECUTE')
  then
    raise exception 'CBE Bank Owner grants remained active';
  end if;
end;
$verify$;
commit;
