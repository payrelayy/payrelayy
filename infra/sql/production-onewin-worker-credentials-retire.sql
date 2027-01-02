\set ON_ERROR_STOP on
-- Called only after the protected helper confirms the 1win profile is
-- inactive. No secret value is supplied, selected, or printed.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='15s';

select current_user='postgres' and session_user='postgres'
  and (select count(*) from pg_catalog.pg_roles role where role.rolname in (
    'fetanagent_onewin_cbe_bank_lookup_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_credit_runtime'))=4
  and (select count(*) from app.onewin_route_control
    where singleton and not enabled)=1
  and (select count(*) from app.onewin_credit_transport_control
    where singleton and not enabled and not profile_ready
      and drain_request_id is null)=1
  and not exists (select 1 from app.onewin_payment_source_controls where ready)
  as retirement_safe
\gset
\if :retirement_safe
\else
  \warn 'The 1win credential retirement boundary is unavailable.'
  select 1 / 0 as rejected;
\endif

alter role fetanagent_onewin_cbe_bank_lookup_runtime
  nologin password null valid until 'epoch';
alter role fetanagent_onewin_cbe_bank_settlement_runtime
  nologin password null valid until 'epoch';
alter role fetanagent_onewin_receiver_sms_settlement_runtime
  nologin password null valid until 'epoch';
alter role fetanagent_onewin_credit_runtime
  nologin password null valid until 'epoch';
commit;

-- NOLOGIN blocks new sessions; terminate any preexisting worker connection.
select coalesce(pg_catalog.bool_and(pg_catalog.pg_terminate_backend(activity.pid,5000)),true)
  as terminated
  from pg_catalog.pg_stat_activity activity
 where activity.usename in (
    'fetanagent_onewin_cbe_bank_lookup_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_credit_runtime')
\gset
\if :terminated
\else
  \warn 'A dedicated 1win database session could not be terminated.'
  select 1 / 0 as rejected;
\endif

select (select count(*)=4 and bool_and(not role.rolcanlogin
    and secret.rolpassword is null)
  from pg_catalog.pg_roles role
  join pg_catalog.pg_authid secret on secret.oid=role.oid
 where role.rolname in (
    'fetanagent_onewin_cbe_bank_lookup_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_credit_runtime'))
  and not exists (select 1 from pg_catalog.pg_stat_activity activity
    where activity.usename in (
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'fetanagent_onewin_credit_runtime'))
  as retired
\gset
\if :retired
\else
  \warn 'The dedicated 1win credentials or sessions remain active.'
  select 1 / 0 as rejected;
\endif
