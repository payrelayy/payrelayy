\set ON_ERROR_STOP on
-- The guarded idle probe durably converts a stale fenced POST to paid Owner
-- review. It must run in a writable transaction, without reposting the API.
begin;
set local search_path=pg_catalog;
set local lock_timeout='1s';
set local statement_timeout='10s';

select app.onewin_credit_release_idle() as idle
\gset
\if :idle
\else
  \warn 'A prepared or uncertain 1win credit has not drained.'
  select 1 / 0 as rejected;
\endif
commit;
