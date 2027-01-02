-- Keep the predecessor Player-action API and Owner API ready while the new
-- 1win functions are staged. Their exact-function allowlists predate 1win and
-- reject these grants on restart or readiness checks.
-- The 1win route is Off and no credit attempt may exist during this handoff.
-- A later, separate migration restores these grants only after the successor
-- API is live. The migration is safe after an identical emergency revocation.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $onewin_player_action_handoff$
declare
  signatures constant text[] := array[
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
  signature text;
  direct_grants integer;
  owner_grants integer;
begin
  perform 1 from app.onewin_route_control
    where singleton and not enabled and cutover_at is null
    for update nowait;
  if not found or (select count(*) from app.onewin_route_control) <> 1 then
    raise exception 'The 1win route is not exactly Off.';
  end if;
  if exists (select 1 from app.onewin_api_credit_attempts)
     or exists (select 1 from app.onewin_verified_payment_openings)
     or exists (select 1 from app.onewin_user_id_capture_sessions)
     or exists (select 1 from app.onewin_payment_sessions) then
    raise exception 'The 1win route has payment or credit work; stop the handoff.';
  end if;
  if cardinality(signatures) <> 19
     or cardinality(array(select distinct s from unnest(signatures) as s)) <> 19 then
    raise exception 'The reviewed 1win function list is not exact.';
  end if;
  foreach signature in array signatures loop
    if to_regprocedure(signature) is null then
      raise exception 'A reviewed 1win function is absent: %', signature;
    end if;
  end loop;
  select count(*) into direct_grants
  from pg_proc routine
  join pg_namespace namespace on namespace.oid = routine.pronamespace
  cross join lateral aclexplode(coalesce(routine.proacl,
    acldefault('f', routine.proowner))) privilege
  where namespace.nspname = 'app'
    and (routine.proname like '%onewin%'
      or routine.proname = 'probe_telegram_deposit_platform_mode')
    and privilege.grantee = 'fetanagent_player_actions_runtime'::regrole
    and privilege.privilege_type = 'EXECUTE';
  if direct_grants not in (0, 19) then
    raise exception 'Unexpected 1win Player-action grants: %', direct_grants;
  end if;
  if direct_grants = 19 and exists (
    select 1 from pg_proc routine
    join pg_namespace namespace on namespace.oid = routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f', routine.proowner))) privilege
    where namespace.nspname = 'app'
      and (routine.proname like '%onewin%'
        or routine.proname = 'probe_telegram_deposit_platform_mode')
      and privilege.grantee = 'fetanagent_player_actions_runtime'::regrole
      and privilege.privilege_type = 'EXECUTE'
      and not (routine.oid::regprocedure::text = any(signatures))
  ) then
    raise exception 'An unreviewed 1win Player-action grant exists.';
  end if;
  foreach signature in array array[
    'app.get_owner_onewin_route_control(uuid)',
    'app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)',
    'app.list_owner_onewin_review_cases(integer,integer)',
    'app.decide_owner_onewin_review_case(uuid,uuid,text,text)',
    'app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)',
    'app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)'
  ] loop
    if to_regprocedure(signature) is null then
      raise exception 'A reviewed 1win Owner function is absent: %', signature;
    end if;
  end loop;
  select count(*) into owner_grants
  from pg_proc routine
  join pg_namespace namespace on namespace.oid = routine.pronamespace
  cross join lateral aclexplode(coalesce(routine.proacl,
    acldefault('f', routine.proowner))) privilege
  where namespace.nspname = 'app'
    and routine.proname like '%owner_onewin%'
    and privilege.grantee = 'fetanagent_owner_control_runtime'::regrole
    and privilege.privilege_type = 'EXECUTE';
  if owner_grants not in (0, 6) then
    raise exception 'Unexpected 1win Owner grants: %', owner_grants;
  end if;
  if owner_grants = 6 and exists (
    select 1 from pg_proc routine
    join pg_namespace namespace on namespace.oid = routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f', routine.proowner))) privilege
    where namespace.nspname = 'app'
      and routine.proname like '%owner_onewin%'
      and privilege.grantee = 'fetanagent_owner_control_runtime'::regrole
      and privilege.privilege_type = 'EXECUTE'
      and routine.oid <> all(array[
        to_regprocedure('app.get_owner_onewin_route_control(uuid)')::oid,
        to_regprocedure('app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)')::oid,
        to_regprocedure('app.list_owner_onewin_review_cases(integer,integer)')::oid,
        to_regprocedure('app.decide_owner_onewin_review_case(uuid,uuid,text,text)')::oid,
        to_regprocedure('app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid,
        to_regprocedure('app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)')::oid
      ])
  ) then
    raise exception 'An unreviewed 1win Owner grant exists.';
  end if;
end;
$onewin_player_action_handoff$;

revoke execute on function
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
  from fetanagent_player_actions_runtime;

revoke execute on function
  app.get_owner_onewin_route_control(uuid),
  app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz),
  app.list_owner_onewin_review_cases(integer,integer),
  app.decide_owner_onewin_review_case(uuid,uuid,text,text),
  app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean),
  app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)
  from fetanagent_owner_control_runtime;

do $onewin_player_action_handoff_postflight$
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
    if has_function_privilege(
      'fetanagent_player_actions_runtime', to_regprocedure(signature), 'EXECUTE') then
      raise exception 'A 1win Player-action function remains executable: %', signature;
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
    if has_function_privilege(
      'fetanagent_owner_control_runtime', to_regprocedure(signature), 'EXECUTE') then
      raise exception 'A 1win Owner function remains executable: %', signature;
    end if;
  end loop;
  if exists (
    select 1 from pg_proc routine
    join pg_namespace namespace on namespace.oid = routine.pronamespace
    cross join lateral aclexplode(coalesce(routine.proacl,
      acldefault('f', routine.proowner))) privilege
    where namespace.nspname = 'app'
      and routine.proname like '%owner_onewin%'
      and privilege.grantee = 'fetanagent_owner_control_runtime'::regrole
      and privilege.privilege_type = 'EXECUTE'
  ) then
    raise exception 'A 1win Owner direct grant remains.';
  end if;
end;
$onewin_player_action_handoff_postflight$;
commit;
