begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $guard$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or (select count(*) <> 1 from app.cbe_bank_route_control where singleton and not enabled)
    or exists (select 1 from app.owner_provider_deposit_controls where provider_code = 'cbe_bank' and enabled)
    or not has_function_privilege('fetanagent_player_actions',
      'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)', 'EXECUTE')
    or not has_function_privilege('fetanagent_player_actions',
      'app.prepare_telegram_cbe_bank_destination(uuid,text)', 'EXECUTE')
  then
    raise exception 'CBE Bank grant handoff preconditions failed';
  end if;
end;
$guard$;
revoke execute on function
  app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text),
  app.prepare_telegram_cbe_bank_destination(uuid,text)
  from fetanagent_player_actions;
do $verify$
begin
  if has_function_privilege('fetanagent_player_actions_runtime',
      'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)', 'EXECUTE')
    or has_function_privilege('fetanagent_player_actions_runtime',
      'app.prepare_telegram_cbe_bank_destination(uuid,text)', 'EXECUTE')
  then
    raise exception 'CBE Bank customer grants remained active';
  end if;
end;
$verify$;
commit;
