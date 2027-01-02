\set ON_ERROR_STOP on
begin;
set local search_path=pg_catalog;
set local lock_timeout='5s';
set local statement_timeout='15s';

select app.set_onewin_profile_ready(
  pg_catalog.md5('fetanagent:onewin:profile:'||:'release_sha'||':'||
    :'request_purpose'||':'||:'request_scope')::uuid,
  :'ready'::boolean
) is not distinct from :'ready'::boolean as applied
\gset
\if :applied
\else
  \warn 'The exact 1win profile readiness transition was not applied.'
  select 1 / 0 as rejected;
\endif
commit;
