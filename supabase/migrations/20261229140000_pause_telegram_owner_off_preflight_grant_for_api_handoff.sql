-- The Owner Off preflight grant landed before its API catalog allowlist. The
-- running API rejects that extra EXECUTE privilege and fails readiness. Keep
-- the function defined and private, but remove only its runtime grant until
-- the replacement API accepts both the absent and present grant states.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

revoke execute on function app.telegram_payment_method_owner_enabled(text)
  from fetanagent_player_actions, fetanagent_player_actions_runtime;

commit;
