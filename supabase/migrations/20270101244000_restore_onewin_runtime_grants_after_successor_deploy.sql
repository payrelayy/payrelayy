-- Apply only after the successor Player-action API and Owner API are deployed
-- inert, healthy, and checked against their expanded exact-function allowlists.
-- The predecessor runtimes reject these grants on startup. This migration
-- deliberately does not enable the 1win route or execute a credit.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';

do $onewin_successor_grant_preflight$
declare
  player_signatures constant text[] := array[
    'app.get_telegram_onewin_menu(uuid)',
    'app.begin_telegram_onewin_user_id_capture(uuid)',
    'app.submit_telegram_onewin_user_id(uuid,text,text)',
    'app.probe_telegram_onewin_capture(bigint,bigint)',
    'app.probe_telegram_onewin_payment_session(bigint,bigint)',
    'app.describe_active_telegram_onewin_payment_session(bigint,bigint)',
    'app.admit_telegram_onewin_payment_method(uuid,text)',
    'app.bind_telegram_onewin_proof_event(uuid,uuid,text,text)',
    'app.capture_telegram_onewin_payment_candidate(uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    'app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text)',
    'app.get_leased_telegram_onewin_media_binding(bigint,uuid)',
    'app.claim_telegram_onewin_deposit_media()',
    'app.capture_leased_telegram_onewin_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    'app.probe_telegram_deposit_platform_mode(bigint,bigint)',
    'app.select_telegram_onewin_platform_mode(uuid)',
    'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)',
    'app.claim_telegram_onewin_outcome()',
    'app.claim_telegram_onewin_sms_source_unavailable()',
    'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)'
  ];
  owner_signatures constant text[] := array[
    'app.get_owner_onewin_route_control(uuid)',
    'app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)',
    'app.list_owner_onewin_review_cases(integer,integer)',
    'app.decide_owner_onewin_review_case(uuid,uuid,text,text)',
    'app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)',
    'app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)'
  ];
  signature text;
  player_grants integer;
  owner_grants integer;
begin
  perform 1 from app.onewin_route_control
   where singleton and not enabled and cutover_at is null
   for update nowait;
  if not found or (select count(*) from app.onewin_route_control)<>1 then
    raise exception 'The 1win route is not exactly Off.';
  end if;
  if exists (select 1 from app.onewin_api_credit_attempts)
    or exists (select 1 from app.onewin_verified_payment_openings)
    or exists (select 1 from app.onewin_user_id_capture_sessions)
    or exists (select 1 from app.onewin_payment_sessions) then
    raise exception 'The 1win route has payment or credit work; stop the grant handoff.';
  end if;
  if cardinality(player_signatures)<>19
    or cardinality(array(select distinct s from unnest(player_signatures) as s))<>19
    or cardinality(owner_signatures)<>6
    or cardinality(array(select distinct s from unnest(owner_signatures) as s))<>6 then
    raise exception 'The reviewed 1win function lists are not exact.';
  end if;
  foreach signature in array player_signatures || owner_signatures ||
    array['app.public_deposit_registry_onewin_v2()'] loop
    if to_regprocedure(signature) is null then
      raise exception 'A reviewed 1win function is absent: %',signature;
    end if;
  end loop;
  if not pg_has_role('fetanagent_owner_control_runtime'::regrole,
    'fetanagent_owner_control'::regrole,'member') then
    raise exception 'The Owner runtime does not inherit its reviewed group.';
  end if;
  select count(*) into player_grants from pg_proc routine
    join pg_namespace namespace on namespace.oid=routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f',routine.proowner))) privilege
   where namespace.nspname='app'
     and (routine.proname like '%onewin%'
       or routine.proname='probe_telegram_deposit_platform_mode')
     and privilege.grantee='fetanagent_player_actions_runtime'::regrole
     and privilege.privilege_type='EXECUTE';
  if player_grants not in (0,19) then
    raise exception 'Unexpected 1win Player-action grant count: %',player_grants;
  end if;
  select count(*) into owner_grants from pg_proc routine
    join pg_namespace namespace on namespace.oid=routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f',routine.proowner))) privilege
   where namespace.nspname='app' and routine.proname like '%owner_onewin%'
     and privilege.grantee='fetanagent_owner_control_runtime'::regrole
     and privilege.privilege_type='EXECUTE';
  if owner_grants not in (0,6) then
    raise exception 'Unexpected 1win Owner grant count: %',owner_grants;
  end if;
  if exists (
    select 1 from pg_proc routine
    join pg_namespace namespace on namespace.oid=routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f',routine.proowner))) privilege
    where namespace.nspname='app'
      and privilege.privilege_type='EXECUTE'
      and ((privilege.grantee='fetanagent_player_actions_runtime'::regrole
          and (routine.proname like '%onewin%'
            or routine.proname='probe_telegram_deposit_platform_mode')
          and not routine.oid::regprocedure::text=any(player_signatures))
        or (privilege.grantee='fetanagent_owner_control_runtime'::regrole
          and routine.proname like '%owner_onewin%'
          and not routine.oid::regprocedure::text=any(owner_signatures)))
  ) then
    raise exception 'An unreviewed 1win runtime grant exists.';
  end if;
  if has_function_privilege('fetanagent_owner_control_runtime',
    'app.public_deposit_registry_onewin_v2()','EXECUTE')
    and not has_function_privilege('fetanagent_owner_control',
      'app.public_deposit_registry_onewin_v2()','EXECUTE') then
    raise exception 'The staged catalog has an unreviewed direct Owner grant.';
  end if;
  if exists (
    select 1 from pg_proc routine
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f',routine.proowner))) privilege
   where routine.oid='app.public_deposit_registry_onewin_v2()'::regprocedure
     and privilege.grantee='fetanagent_owner_control_runtime'::regrole
     and privilege.privilege_type='EXECUTE'
  ) then
    raise exception 'The staged catalog has a direct Owner runtime grant.';
  end if;
  if has_function_privilege('anon',
    'app.public_deposit_registry_onewin_v2()','EXECUTE')
    or has_function_privilege('authenticated',
      'app.public_deposit_registry_onewin_v2()','EXECUTE')
    or has_function_privilege('service_role',
      'app.public_deposit_registry_onewin_v2()','EXECUTE') then
    raise exception 'The staged catalog is publicly executable.';
  end if;
end;
$onewin_successor_grant_preflight$;

grant execute on function
  app.get_telegram_onewin_menu(uuid),
  app.begin_telegram_onewin_user_id_capture(uuid),
  app.submit_telegram_onewin_user_id(uuid,text,text),
  app.probe_telegram_onewin_capture(bigint,bigint),
  app.probe_telegram_onewin_payment_session(bigint,bigint),
  app.describe_active_telegram_onewin_payment_session(bigint,bigint),
  app.admit_telegram_onewin_payment_method(uuid,text),
  app.bind_telegram_onewin_proof_event(uuid,uuid,text,text),
  app.capture_telegram_onewin_payment_candidate(
    uuid,uuid,text,text,text,text,smallint,smallint,text,text,text),
  app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text),
  app.get_leased_telegram_onewin_media_binding(bigint,uuid),
  app.claim_telegram_onewin_deposit_media(),
  app.capture_leased_telegram_onewin_media_candidate(
    bigint,uuid,text,text,text,text,smallint,smallint,text,text,text),
  app.probe_telegram_deposit_platform_mode(bigint,bigint),
  app.select_telegram_onewin_platform_mode(uuid),
  app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid),
  app.claim_telegram_onewin_outcome(),
  app.claim_telegram_onewin_sms_source_unavailable(),
  app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)
  to fetanagent_player_actions_runtime;

grant execute on function
  app.get_owner_onewin_route_control(uuid),
  app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz),
  app.list_owner_onewin_review_cases(integer,integer),
  app.decide_owner_onewin_review_case(uuid,uuid,text,text),
  app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean),
  app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)
  to fetanagent_owner_control_runtime;

grant execute on function app.public_deposit_registry_onewin_v2()
  to fetanagent_owner_control;

-- Replacing this read-only readiness function is additive: the route remains
-- Off, and Owner On now also requires the successor catalog projection.
create or replace function app.onewin_route_readiness_code()
returns text language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.public_deposit_registry_onewin_v2()','EXECUTE')
  then return 'catalog_unavailable'; end if;
  if not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.get_owner_onewin_route_control(uuid)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.list_owner_onewin_review_cases(integer,integer)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.decide_owner_onewin_review_case(uuid,uuid,text,text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_owner_control_runtime',
      'app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)','EXECUTE')
  then return 'owner_unavailable'; end if;
  if not exists (select 1 from app.onewin_deposit_amount_policies policy
      where policy.status='active' and policy.currency_code='ETB'
        and policy.minimum_amount_minor=10000
        and policy.maximum_amount_minor=2500000
        and policy.freshness_window_seconds=3600)
  then return 'policy_unavailable'; end if;
  if not app.onewin_runtime_credentials_ready()
    or not exists (select 1 from app.onewin_credit_transport_control control
      where control.singleton and control.enabled and control.profile_ready
        and control.drain_request_id is null)
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.claim_next_onewin_credit_work(text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.hold_onewin_pre_fence_attempt(uuid,uuid,text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.fence_onewin_credit_attempt(uuid,uuid)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_credit_runtime',
      'app.record_onewin_credit_result(uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text)','EXECUTE')
  then return 'credit_unavailable'; end if;
  if (select pg_catalog.count(*) from app.onewin_payment_source_controls
       where ready)<>3
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'app.settle_next_onewin_receiver_sms_match()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'app.claim_onewin_cbe_bank_lookup_job()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      'app.complete_onewin_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'app.settle_next_onewin_cbe_bank_verified()','EXECUTE')
  then return 'source_unavailable'; end if;
  if not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.claim_telegram_onewin_outcome()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.claim_telegram_onewin_sms_source_unavailable()','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)','EXECUTE')
    or not pg_catalog.has_function_privilege(
      'fetanagent_player_actions_runtime',
      'app.admit_telegram_onewin_payment_method(uuid,text)','EXECUTE')
  then return 'outcome_unavailable'; end if;
  if not exists (
    select 1 from app.public_provider_deposit_controls() control
      join app.payment_providers provider
        on provider.code=control.provider_code and provider.status='active'
      join app.receiver_accounts receiver
        on receiver.provider_id=provider.id and receiver.status='active'
        and receiver.retired_at is null
        and receiver.active_from<=pg_catalog.clock_timestamp()
     where control.provider_code in ('telebirr','cbe_birr','cbe_bank')
       and control.accepting
       and receiver.protection_profile_version=1
       and receiver.encryption_key_version=1
       and receiver.fingerprint_key_version=1
       and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
       and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
       and receiver.account_reference_ciphertext like
         'receiver-v1.'||control.provider_code||'.%'
  ) then return 'receiver_unavailable'; end if;
  return 'ready';
end;
$$;
alter function app.onewin_route_readiness_code() owner to postgres;
revoke all on function app.onewin_route_readiness_code()
  from public,anon,authenticated,service_role;

do $onewin_successor_grant_postflight$
declare signature text;
begin
  foreach signature in array array[
    'app.get_telegram_onewin_menu(uuid)',
    'app.begin_telegram_onewin_user_id_capture(uuid)',
    'app.submit_telegram_onewin_user_id(uuid,text,text)',
    'app.probe_telegram_onewin_capture(bigint,bigint)',
    'app.probe_telegram_onewin_payment_session(bigint,bigint)',
    'app.describe_active_telegram_onewin_payment_session(bigint,bigint)',
    'app.admit_telegram_onewin_payment_method(uuid,text)',
    'app.bind_telegram_onewin_proof_event(uuid,uuid,text,text)',
    'app.capture_telegram_onewin_payment_candidate(uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    'app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text)',
    'app.get_leased_telegram_onewin_media_binding(bigint,uuid)',
    'app.claim_telegram_onewin_deposit_media()',
    'app.capture_leased_telegram_onewin_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    'app.probe_telegram_deposit_platform_mode(bigint,bigint)',
    'app.select_telegram_onewin_platform_mode(uuid)',
    'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)',
    'app.claim_telegram_onewin_outcome()',
    'app.claim_telegram_onewin_sms_source_unavailable()',
    'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)'
  ] loop
    if not has_function_privilege('fetanagent_player_actions_runtime',
      to_regprocedure(signature),'EXECUTE') then
      raise exception 'A 1win Player-action function is not executable: %',signature;
    end if;
  end loop;
  foreach signature in array array[
    'app.get_owner_onewin_route_control(uuid)',
    'app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)',
    'app.list_owner_onewin_review_cases(integer,integer)',
    'app.decide_owner_onewin_review_case(uuid,uuid,text,text)',
    'app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)',
    'app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)'
  ] loop
    if not has_function_privilege('fetanagent_owner_control_runtime',
      to_regprocedure(signature),'EXECUTE') then
      raise exception 'A 1win Owner function is not executable: %',signature;
    end if;
  end loop;
  if not has_function_privilege('fetanagent_owner_control_runtime',
    'app.public_deposit_registry_onewin_v2()','EXECUTE')
    or has_function_privilege('anon',
      'app.public_deposit_registry_onewin_v2()','EXECUTE') then
    raise exception 'The successor catalog has incorrect privileges.';
  end if;
  if (select enabled or cutover_at is not null from app.onewin_route_control
      where singleton) then
    raise exception 'The 1win route changed during the grant handoff.';
  end if;
end;
$onewin_successor_grant_postflight$;
commit;
