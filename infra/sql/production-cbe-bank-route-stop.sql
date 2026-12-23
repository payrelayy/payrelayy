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

commit;
