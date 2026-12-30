-- Keep the Owner runtime's exact EXECUTE allowlist compatible with the
-- previous release. The existing five-argument route delegates only this
-- verified, unclaimed hold to the private settlement-failed resolver.
-- Like the existing payment-review Approve action, Owner must credit the
-- displayed Player in KemerBet immediately after recording approval.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

revoke execute on function
  app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)
  from fetanagent_owner_control;
revoke execute on function
  app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)
  from fetanagent_owner_control;

-- A payment affected by a deposit pause requires proof of an earlier manual
-- Player credit before approval. This five-argument compatibility route has
-- no such assertion, so keep paused cases in Owner investigation instead.
do $exclude_pause_from_new_approval$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)'::pg_catalog.regprocedure);
  v_old text := '      and observation.occurred_at <= pg_catalog.clock_timestamp()';
  v_new text := v_old || E'\n' ||
    '      and not app.owner_payment_has_pause_history(' || E'\n' ||
    '        ''cbe_bank'',candidate.submitted_at,observation.occurred_at)';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank failed-settlement eligibility changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$exclude_pause_from_new_approval$;

do $make_failed_settlement_approval_manual$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.resolve_owner_cbe_bank_settlement_failed_payment(uuid,uuid,uuid,text,boolean,boolean)'::pg_catalog.regprocedure);
  v_old text :=
    '    or p_decision is null or p_decision not in (''manually_credited'',''reject'')' || E'\n' ||
    '    or p_confirmed is distinct from true' || E'\n' ||
    '    or (p_decision = ''manually_credited'' and p_player_credited_confirmed is distinct from true)' || E'\n' ||
    '    or (p_decision = ''reject'' and p_player_credited_confirmed is distinct from false) then';
  v_new text :=
    '    or p_decision is null or p_decision not in (''approve'',''reject'')' || E'\n' ||
    '    or p_confirmed is distinct from true' || E'\n' ||
    '    or p_player_credited_confirmed is distinct from false then';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank failed-settlement Owner resolver changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$make_failed_settlement_approval_manual$;

do $route_failed_settlement_through_compatible_grant$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)'::pg_catalog.regprocedure);
  v_old text :=
    '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution' || E'\n' ||
    '      where resolution.request_id = p_request_id' || E'\n' ||
    '        and resolution.resolution_origin = ''settlement_failed'')' || E'\n' ||
    '    or exists (select 1 from app.cbe_bank_lookup_jobs lookup' || E'\n' ||
    '      where lookup.candidate_id = p_candidate_id' || E'\n' ||
    '        and lookup.status = ''held_review''' || E'\n' ||
    '        and lookup.last_reason = ''settlement_failed'') then' || E'\n' ||
    '    raise exception ''A prior-credit confirmation is required for this Owner decision.'';' || E'\n' ||
    '  end if;';
  v_new text :=
    '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution' || E'\n' ||
    '      where resolution.request_id = p_request_id' || E'\n' ||
    '        and resolution.resolution_origin = ''settlement_failed'')' || E'\n' ||
    '    or exists (select 1 from app.cbe_bank_lookup_jobs lookup' || E'\n' ||
    '      where lookup.candidate_id = p_candidate_id' || E'\n' ||
    '        and lookup.status = ''held_review''' || E'\n' ||
    '        and lookup.last_reason = ''settlement_failed'') then' || E'\n' ||
    '    if p_decision not in (''approve'',''reject'') or p_confirmed is distinct from true then' || E'\n' ||
    '      raise exception ''The Owner decision is unavailable.'';' || E'\n' ||
    '    end if;' || E'\n' ||
    '    return app.resolve_owner_cbe_bank_settlement_failed_payment(' || E'\n' ||
    '      p_actor_auth_user_id,p_candidate_id,p_request_id,p_decision,p_confirmed,false);' || E'\n' ||
    '  end if;';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank Owner dispatcher changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$route_failed_settlement_through_compatible_grant$;

-- The Owner list is already SECURITY DEFINER and granted to the runtime.
-- Project the exact private eligibility in its existing review-reason field,
-- so the application does not need a direct grant on the private helper.
-- This also distinguishes a verified v2 failure whose earlier immutable hold
-- still says source_unavailable from a genuinely unavailable receipt.
do $project_failed_settlement_eligibility$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text := '      when classified.stale_owner_decision is not null then null';
  v_new text := v_old || E'\n' ||
    '      when classified.lookup_status = ''held_review''' || E'\n' ||
    '        and classified.lookup_reason = ''settlement_failed''' || E'\n' ||
    '        and app.owner_can_resolve_cbe_bank_settlement_failed_payment(' || E'\n' ||
    '          p_actor_auth_user_id,classified.candidate_id)' || E'\n' ||
    '        then ''settlement_failed_resolvable''' || E'\n' ||
    '      when classified.lookup_status = ''held_review''' || E'\n' ||
    '        and classified.lookup_reason = ''settlement_failed''' || E'\n' ||
    '        then ''settlement_failed_blocked''';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank Owner eligibility projection changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$project_failed_settlement_eligibility$;

do $assert_old_owner_allowlist$
begin
  if pg_catalog.has_function_privilege('fetanagent_owner_control',
      'app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)',
      'execute')
    or pg_catalog.has_function_privilege('fetanagent_owner_control',
      'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)',
      'execute')
    or not pg_catalog.has_function_privilege('fetanagent_owner_control',
      'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)',
      'execute') then
    raise exception 'The previous Owner runtime function allowlist changed.';
  end if;
end;
$assert_old_owner_allowlist$;
commit;
