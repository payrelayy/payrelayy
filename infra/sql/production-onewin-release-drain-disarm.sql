\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog;
set local lock_timeout='5s';
set local statement_timeout='10s';

select app.disarm_onewin_credit_release_drain(
  pg_catalog.md5('fetanagent:onewin:release:'||:'release_sha')::uuid
) or exists (
  select 1 from app.onewin_credit_transport_control
  where singleton and drain_request_id is null
) as disarmed
\gset
\if :disarmed
\else
  \warn 'Another request owns the 1win release drain; it was not cleared.'
  select 1 / 0 as rejected;
\endif
commit;
