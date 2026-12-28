\set ON_ERROR_STOP on

-- Provision only the two dedicated worker logins. The bank route stays off.
begin;
set local search_path = pg_catalog;
set local statement_timeout = '15s';
set local lock_timeout = '3s';

select current_user = 'postgres' and session_user = 'postgres'
  and (select count(*) = 1 from app.cbe_bank_route_control where singleton)
  as exact_target
\gset
\if :exact_target
\else
  \warn 'The CBE Bank production target is unavailable.'
  select 1 / 0 as rejected;
\endif

select count(*) = 2 and pg_catalog.bool_and(
    not role.rolinherit and not role.rolsuper and not role.rolcreatedb
    and not role.rolcreaterole and not role.rolreplication
    and not role.rolbypassrls
    and role.rolconnlimit = case role.rolname
      when 'fetanagent_cbe_bank_lookup_runtime' then 4
      when 'fetanagent_cbe_bank_settlement_runtime' then 1
      else -1 end
  ) as dedicated_roles_safe
from pg_catalog.pg_roles role
where role.rolname in (
  'fetanagent_cbe_bank_lookup_runtime',
  'fetanagent_cbe_bank_settlement_runtime'
)
\gset
\if :dedicated_roles_safe
\else
  \warn 'The dedicated CBE Bank runtime roles are not exact.'
  select 1 / 0 as rejected;
\endif

with lookup_claims as (
  select
    pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
      'app.claim_cbe_bank_lookup_job()', 'EXECUTE') as legacy_claim,
    coalesce(pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
      pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v2()'),
      'EXECUTE'), false) as v2_claim,
    coalesce(pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
      pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v3()'),
      'EXECUTE'), false) as v3_claim
)
select pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)', 'EXECUTE')
  and (claims.legacy_claim or claims.v2_claim or claims.v3_claim)
  and not pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
    'app.settle_next_cbe_bank_verified()', 'EXECUTE')
  and pg_catalog.has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
    'app.settle_next_cbe_bank_verified()', 'EXECUTE')
  and not pg_catalog.has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
    'app.finalize_cbe_bank_verified_candidate(uuid)', 'EXECUTE')
  and not pg_catalog.has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
    'app.claim_cbe_bank_lookup_job()', 'EXECUTE')
  and not coalesce(pg_catalog.has_function_privilege(
      'fetanagent_cbe_bank_settlement_runtime',
      pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v2()'),
      'EXECUTE'), false)
  and not coalesce(pg_catalog.has_function_privilege(
      'fetanagent_cbe_bank_settlement_runtime',
      pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v3()'),
      'EXECUTE'), false)
  and (select count(*) = 1 + claims.legacy_claim::integer
      + claims.v2_claim::integer + claims.v3_claim::integer
    from pg_catalog.pg_proc routine
    join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
    where namespace.nspname = 'app'
      and pg_catalog.has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
        routine.oid, 'EXECUTE'))
  and (select count(*) = 1 from pg_catalog.pg_proc routine
    join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
    where namespace.nspname = 'app'
      and pg_catalog.has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
        routine.oid, 'EXECUTE'))
  as separate_capabilities
from lookup_claims claims
\gset
\if :separate_capabilities
\else
  \warn 'The CBE Bank source and settlement privileges are not separate.'
  select 1 / 0 as rejected;
\endif

select :'lookup_password' ~ '^[0-9a-f]{64}$'
  and :'settlement_password' ~ '^[0-9a-f]{64}$'
  and :'lookup_password' <> :'settlement_password'
  as distinct_credentials
\gset
\if :distinct_credentials
\else
  \warn 'The CBE Bank worker credentials are unavailable.'
  select 1 / 0 as rejected;
\endif

alter role fetanagent_cbe_bank_lookup_runtime
  login password :'lookup_password' valid until 'infinity';
alter role fetanagent_cbe_bank_settlement_runtime
  login password :'settlement_password' valid until 'infinity';

commit;
