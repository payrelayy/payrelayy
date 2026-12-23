\set ON_ERROR_STOP on

-- Stop new CBE Bank intake and bank-source claims. Fenced platform actions retain
-- their one-shot state and must be reconciled through the existing Owner path.
begin;
set local search_path = pg_catalog;
set local statement_timeout = '15s';
set local lock_timeout = '3s';

select current_user = 'postgres' and session_user = 'postgres'
  as exact_target
\gset
\if :exact_target
\else
  \warn 'The production CBE Bank stop target is not exact.'
  select 1 / 0 as rejected;
\endif

update app.cbe_bank_route_control
  set enabled = false, changed_at = pg_catalog.clock_timestamp()
  where singleton and enabled;

-- A stopped bank route has no customer entry-point grants. This also keeps
-- the reviewed predecessor API ready if a later rollback needs it.
revoke execute on function
  app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text),
  app.prepare_telegram_cbe_bank_destination(uuid,text)
  from fetanagent_player_actions;

commit;
