\set ON_ERROR_STOP on
-- Only the protected profile workflow supplies these four distinct secrets.
-- Passwords are passed as psql variables; this script never prints them.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='15s';

select current_user='postgres' and session_user='postgres'
  and (select pg_catalog.count(*)=4 and pg_catalog.bool_and(
      not role.rolinherit and not role.rolsuper
      and not role.rolcreatedb and not role.rolcreaterole
      and not role.rolreplication and not role.rolbypassrls
      and role.rolconnlimit=1)
    from pg_catalog.pg_roles role where role.rolname in (
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'fetanagent_onewin_credit_runtime'))
  and :'lookup_password' ~ '^[0-9a-f]{64}$'
  and :'bank_settlement_password' ~ '^[0-9a-f]{64}$'
  and :'sms_settlement_password' ~ '^[0-9a-f]{64}$'
  and :'credit_password' ~ '^[0-9a-f]{64}$'
  and pg_catalog.cardinality(array(
    select distinct secret from pg_catalog.unnest(array[
      :'lookup_password', :'bank_settlement_password',
      :'sms_settlement_password', :'credit_password']) secret))=4
  and (select not enabled from app.onewin_route_control where singleton)
  as credentials_safe
\gset
\if :credentials_safe
\else
  \warn 'The dedicated 1win credential boundary is unavailable.'
  select 1 / 0 as rejected;
\endif

alter role fetanagent_onewin_cbe_bank_lookup_runtime
  login password :'lookup_password' valid until 'infinity';
alter role fetanagent_onewin_cbe_bank_settlement_runtime
  login password :'bank_settlement_password' valid until 'infinity';
alter role fetanagent_onewin_receiver_sms_settlement_runtime
  login password :'sms_settlement_password' valid until 'infinity';
alter role fetanagent_onewin_credit_runtime
  login password :'credit_password' valid until 'infinity';
commit;
