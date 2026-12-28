-- MANUAL POST-DEPLOY STEP. Never place this grant in automatic migrations.
-- Prerequisites: additive 20261228103000 and 20261228103100 schemas are installed; the replacement
-- API image has deployed, its exact-function-surface preflight explicitly
-- permits this function, and its /readyz has passed with the grant absent.
-- A running old API would fail readiness as soon as this EXECUTE grant appears.
-- This step enables only the customer's proof-capture function. It does not
-- change any Owner method switch, bank route switch, claim, or credit fence.
-- Rollback order: pause CBE Bank; inspect and drain staged follow-ups; REVOKE
-- EXECUTE on app.capture_telegram_cbe_bank_v2_candidate_with_followup(
-- uuid,text,text,text,text,smallint,smallint,text,text,text) FROM
-- fetanagent_player_actions; verify the old API's exact-function preflight;
-- only then restart any old API/Bot image. An image rollback alone does not
-- stop a queued v2 promotion.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '10s';
do $$
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or pg_catalog.to_regprocedure(
      'app.capture_telegram_cbe_bank_v2_candidate_with_followup(uuid,text,text,text,text,smallint,smallint,text,text,text)') is null
    or pg_catalog.to_regclass('app.cbe_bank_v2_followup_events') is null
    or pg_catalog.to_regclass('app.cbe_bank_v2_leased_followups') is null
    or not pg_catalog.has_function_privilege('fetanagent_player_actions_runtime',
      'app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)',
      'EXECUTE') then
    raise exception 'CBE Bank v2 follow-up grant prerequisites are not met.';
  end if;
end;
$$;
grant execute on function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  to fetanagent_player_actions;
commit;
