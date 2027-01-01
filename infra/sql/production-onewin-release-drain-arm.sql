\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog;
set local lock_timeout='10s';
set local statement_timeout='15s';

select app.arm_onewin_credit_release_drain(
  pg_catalog.md5('fetanagent:onewin:release:'||:'release_sha')::uuid
) as armed
\gset
\if :armed
\else
  \warn 'The exact 1win release drain could not be armed.'
  select 1 / 0 as rejected;
\endif
commit;
