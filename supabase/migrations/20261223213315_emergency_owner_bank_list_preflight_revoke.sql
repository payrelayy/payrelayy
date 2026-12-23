do $guard$
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or to_regprocedure('app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)') is null
    or not has_function_privilege('fetanagent_owner_control_runtime',
      'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)', 'EXECUTE') then
    raise exception 'Emergency Owner grant state changed';
  end if;
end;
$guard$;
revoke execute on function app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
  from fetanagent_owner_control_runtime;
