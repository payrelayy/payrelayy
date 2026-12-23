-- These two customer functions remain inert until the separate bank route and
-- application flags are enabled. Existing wallet permissions are unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;
revoke all on function app.capture_telegram_cbe_bank_candidate(
  uuid,text,text,text,text,smallint,smallint,text),
  app.prepare_telegram_cbe_bank_destination(uuid,text)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions_runtime;
grant execute on function app.capture_telegram_cbe_bank_candidate(
  uuid,text,text,text,text,smallint,smallint,text),
  app.prepare_telegram_cbe_bank_destination(uuid,text)
  to fetanagent_player_actions;
commit;
