\set ON_ERROR_STOP on

-- Separate bank-only cutover. No TeleBirr, CBE Birr, or shared feature switch changes.
begin;
set local search_path = pg_catalog;
set local statement_timeout = '15s';
set local lock_timeout = '3s';

select current_user = 'postgres' and session_user = 'postgres'
  and :'expected_receiver_mask' ~ '^\*\*\*[0-9]{4}$'
  and :'expected_receiver_holder' = 'Bizuayehu Alemayehu Asefa'
  as exact_target
\gset
\if :exact_target
\else
  \warn 'The production CBE Bank activation target is not exact.'
  select 1 / 0 as rejected;
\endif

select control.enabled, control.cutover_at
from app.cbe_bank_route_control control where control.singleton for update;

select (select count(*) = 1 from app.cbe_bank_route_control
    where singleton and not enabled)
  and (select count(*) = 1 from app.payment_providers provider
    where provider.code = 'cbe_bank' and provider.status = 'active'
      and provider.adapter_key = 'cbe-bank-vat-receipt-v1')
  and (select count(*) = 1 from app.receiver_accounts receiver
    join app.payment_providers provider on provider.id = receiver.provider_id
    where provider.code = 'cbe_bank' and receiver.status = 'active'
      and receiver.retired_at is null
      and receiver.active_from <= pg_catalog.clock_timestamp()
      and receiver.account_reference_masked = :'expected_receiver_mask'
      and receiver.account_holder_name = :'expected_receiver_holder'
      and receiver.account_reference_ciphertext ~
        '^receiver-v1[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{12,32}$')
  and (select count(*) = 1 from app.owner_provider_deposit_controls
    where provider_code = 'cbe_bank')
  and (select count(*) = 2 from app.feature_switches feature
    where feature.feature_key in ('payment_verification','deposit_execution')
      and feature.mode = 'live')
  and (select count(*) = 1 from app.receiver_sms_route_control
    where singleton and enabled)
  and (select count(*) = 2 from pg_catalog.pg_roles role
    where role.rolname in ('fetanagent_cbe_bank_lookup_runtime',
      'fetanagent_cbe_bank_settlement_runtime')
      and role.rolcanlogin and role.rolvaliduntil = 'infinity'::timestamptz)
  and app.routine_telebirr_signed_worker_recent(interval '45 seconds')
  as activation_safe
\gset
\if :activation_safe
\else
  \warn 'CBE Bank receiver, Owner control, workers, or existing payment route is unavailable.'
  select 1 / 0 as rejected;
\endif

select app.require_owner_deposit_availability();

update app.cbe_bank_route_control
  set enabled = true, cutover_at = pg_catalog.clock_timestamp(),
    changed_at = pg_catalog.clock_timestamp()
  where singleton and not enabled;

commit;
