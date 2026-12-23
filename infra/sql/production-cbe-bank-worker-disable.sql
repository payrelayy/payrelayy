\set ON_ERROR_STOP on

-- Undo only a failed first worker deployment. Never disable a live bank route.
begin;
set local search_path = pg_catalog;
set local statement_timeout = '15s';
set local lock_timeout = '3s';

select current_user = 'postgres' and session_user = 'postgres'
  and (select count(*) = 1 from app.cbe_bank_route_control
    where singleton and not enabled) as rollback_safe
\gset
\if :rollback_safe
\else
  \warn 'The CBE Bank route is not off for credential rollback.'
  select 1 / 0 as rejected;
\endif

alter role fetanagent_cbe_bank_lookup_runtime nologin;
alter role fetanagent_cbe_bank_settlement_runtime nologin;

commit;
