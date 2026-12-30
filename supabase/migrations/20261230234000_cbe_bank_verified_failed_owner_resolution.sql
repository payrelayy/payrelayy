-- A verified bank receipt whose automatic settlement rolled back has no claim
-- or platform job. Owner may close only this exact, unclaimed FT after an
-- independently checked outside credit, or reject it without moving money.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

-- The existing immutable table already reserves a verified unclaimed FT
-- across duplicate replies and all bank-source retry paths. Keep its name for
-- compatibility and distinguish this narrowly added resolution from old rows.
alter table app.owner_cbe_bank_stale_resolutions
  add column resolution_origin text
    check (resolution_origin is null or resolution_origin = 'settlement_failed');

create function app.owner_can_resolve_cbe_bank_settlement_failed_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  if p_candidate_id is null then return false; end if;
  return exists (
    select 1
    from app.cbe_bank_deposit_candidates candidate
    join app.payment_providers provider on provider.id = candidate.payment_provider_id
      and provider.code = 'cbe_bank'
    join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id = candidate.id
      and lookup.status = 'held_review' and lookup.last_reason = 'settlement_failed'
      and lookup.lease_token is null and lookup.lease_expires_at is null
    join app.cbe_bank_review_holds hold on hold.candidate_id = candidate.id
    join app.cbe_bank_receipt_observations observation
      on observation.candidate_id = candidate.id
      and observation.reference_fingerprint = candidate.reference_fingerprint
      and observation.receiver_account_id = candidate.receiver_account_id
      and observation.receiver_account_version = candidate.receiver_account_version
    join app.receiver_accounts receiver on receiver.id = observation.receiver_account_id
      and receiver.provider_id = candidate.payment_provider_id
      and receiver.version = observation.receiver_account_version
      and receiver.status = 'active' and receiver.retired_at is null
      and receiver.active_from <= observation.occurred_at
    join app.customer_platform_players player on player.id = candidate.player_account_id
      and player.customer_id = candidate.beneficiary_customer_id
      and player.platform_id = candidate.platform_id
      and player.status = 'active' and player.validation_status = 'valid'
    join app.customers beneficiary on beneficiary.id = candidate.beneficiary_customer_id
      and beneficiary.status = 'active'
    join app.player_deposit_eligibility_decisions eligibility
      on eligibility.id = candidate.player_deposit_eligibility_decision_id
      and eligibility.player_account_id = player.id
      and eligibility.decision = 'eligible'
      and eligibility.reason_code = 'financial_eligibility_approved'
    join app.inbound_events inbound on inbound.id = candidate.origin_inbound_event_id
      and inbound.channel = 'telegram'
      and inbound.customer_identity_id = candidate.origin_identity_id
      and inbound.processed_at = candidate.submitted_at
    join app.customer_identities identity on identity.id = candidate.origin_identity_id
      and identity.customer_id = candidate.submitting_customer_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id = identity.id
      and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
    where candidate.id = p_candidate_id
      and (hold.reason_code = 'settlement_failed'
        or (hold.reason_code = 'source_unavailable'
          and observation.adapter_version = 'cbe-bank-v2-json-v1'
          and exists (select 1 from app.cbe_bank_v2_followup_events followup
            join app.cbe_bank_v2_source_tokens source
              on source.candidate_id = followup.candidate_id
              and source.token_fingerprint = followup.token_fingerprint
            where followup.candidate_id = candidate.id
              and followup.recorded_at > hold.recorded_at)))
      and observation.amount_minor between 2500 and 2500000
      and observation.currency_code = 'ETB'
      and observation.retrieved_at >= observation.occurred_at
      and observation.occurred_at between candidate.submitted_at - interval '1 hour'
        and candidate.submitted_at + interval '5 minutes'
      and observation.occurred_at <= pg_catalog.clock_timestamp()
      and not exists (select 1 from app.cbe_bank_deposit_candidates earlier
        where earlier.payment_provider_id = candidate.payment_provider_id
          and earlier.reference_fingerprint = candidate.reference_fingerprint
          and (earlier.recorded_at,earlier.id) < (candidate.recorded_at,candidate.id))
      and not exists (select 1 from app.cbe_bank_intent_openings opening
        join app.cbe_bank_deposit_candidates same_reference
          on same_reference.id = opening.candidate_id
        where same_reference.payment_provider_id = candidate.payment_provider_id
          and same_reference.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        join app.cbe_bank_deposit_candidates same_reference
          on same_reference.id = lineage.candidate_id
        where same_reference.payment_provider_id = candidate.payment_provider_id
          and same_reference.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id = candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.deposit_payment_claims claim
        join app.provider_payment_evidence evidence
          on evidence.id = claim.provider_payment_evidence_id
        where evidence.payment_provider_id = candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.deposit_execution_attempts attempt
        join app.deposit_intents intent on intent.id = attempt.deposit_intent_id
        join app.cbe_bank_intent_openings opening
          on opening.id = intent.cbe_bank_opening_id
        join app.cbe_bank_deposit_candidates same_reference
          on same_reference.id = opening.candidate_id
        where same_reference.payment_provider_id = candidate.payment_provider_id
          and same_reference.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
        where manual_credit.payment_provider_id = candidate.payment_provider_id
          and manual_credit.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id = candidate.id
          and delivery.notification_stage = 'final'
          and delivery.outcome_code = 'credited')
      and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id = candidate.id
          and delivery.notification_stage in ('review_notice','review_correction')
          and delivery.status = 'leased')
  );
end;
$$;
alter function app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)
  owner to postgres;
revoke all on function app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;
grant execute on function app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)
  to fetanagent_owner_control;

create function app.resolve_owner_cbe_bank_settlement_failed_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_confirmed boolean, p_player_credited_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_observation app.cbe_bank_receipt_observations%rowtype;
  v_existing app.owner_cbe_bank_stale_resolutions%rowtype;
  v_record app.owner_cbe_bank_stale_resolutions%rowtype;
  v_delivery app.telegram_deposit_outcome_deliveries%rowtype;
  v_outcome text;
  v_amount bigint;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_candidate_id is null or p_request_id is null
    or p_decision is null or p_decision not in ('manually_credited','reject')
    or p_confirmed is distinct from true
    or (p_decision = 'manually_credited' and p_player_credited_confirmed is distinct from true)
    or (p_decision = 'reject' and p_player_credited_confirmed is distinct from false) then
    raise exception using errcode = '42501', message = 'The Owner decision is unavailable.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active' for share;
  if v_actor_id is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing',20261004));
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id for update;
  if v_candidate.id is null then raise exception 'The submitted payment is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint,20261223));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank_reference:' || v_candidate.reference_fingerprint,0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint,20261021));
  select * into v_existing from app.owner_cbe_bank_stale_resolutions resolution
    where resolution.request_id = p_request_id for share;
  if v_existing.id is not null then
    if v_existing.resolution_origin is distinct from 'settlement_failed'
      or v_existing.candidate_id <> p_candidate_id
      or v_existing.decision <> p_decision
      or v_existing.decided_by_admin_id <> v_actor_id then
      raise exception 'The Owner decision request replay conflicts.';
    end if;
    return pg_catalog.jsonb_build_object('resolutionId',v_existing.id,
      'status',v_existing.decision,'alreadyRecorded',true);
  end if;
  perform 1 from app.cbe_bank_lookup_jobs lookup
    where lookup.candidate_id = p_candidate_id for update;
  perform 1 from app.cbe_bank_review_holds hold
    where hold.candidate_id = p_candidate_id for share;
  -- The candidate update lock prevents a new review-delivery FK insert until
  -- this decision commits. Lock any existing notice before checking its lease;
  -- if Telegram already owns one, let it finish before Owner closes the case.
  perform 1 from app.telegram_deposit_outcome_deliveries delivery
    where delivery.bank_candidate_id = p_candidate_id
      and delivery.notification_stage in ('review_notice','review_correction')
    for update;
  if not app.owner_can_resolve_cbe_bank_settlement_failed_payment(
      p_actor_auth_user_id,p_candidate_id) then
    raise exception 'The verified payment is not ready for Owner resolution.';
  end if;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.candidate_id = p_candidate_id for share;
  v_outcome := case when p_decision = 'reject' then 'rejected' else 'credited' end;
  v_amount := case when p_decision = 'reject' then null else v_observation.amount_minor end;

  insert into app.telegram_deposit_outcome_deliveries (
    bank_candidate_id,notification_stage,private_chat_id,reference_masked,
    outcome_code,amount_minor,next_attempt_at,created_at,updated_at
  ) select v_candidate.id,'final',telegram_identity.private_chat_id,
      v_candidate.reference_masked,v_outcome,v_amount,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp()
    from app.telegram_identities telegram_identity
    join app.inbound_events inbound_event
      on inbound_event.id = v_candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id = telegram_identity.customer_identity_id
      and inbound_event.channel = 'telegram'
    where telegram_identity.customer_identity_id = v_candidate.origin_identity_id
      and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
    on conflict (bank_candidate_id,notification_stage) do nothing;
  select * into v_delivery from app.telegram_deposit_outcome_deliveries delivery
    where delivery.bank_candidate_id = p_candidate_id
      and delivery.notification_stage = 'final' for update;
  if v_delivery.id is null then raise exception 'The Telegram outcome is unavailable.'; end if;
  if v_delivery.outcome_code = 'credited' and p_decision = 'reject' then
    raise exception 'A credited outcome cannot be rejected.';
  end if;
  if v_delivery.status = 'leased' then
    raise exception 'The Telegram outcome is being delivered; retry after refresh.';
  elsif v_delivery.status = 'pending' then
    update app.telegram_deposit_outcome_deliveries delivery
      set outcome_code = v_outcome, amount_minor = v_amount,
        next_attempt_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
      where delivery.id = v_delivery.id and delivery.status = 'pending';
  elsif v_delivery.status = 'sent' then
    if v_delivery.outcome_code = 'credited' then
      raise exception 'The credited outcome needs Owner reconciliation.';
    elsif v_outcome = 'credited' then
      insert into app.telegram_deposit_outcome_deliveries (
        bank_candidate_id,notification_stage,private_chat_id,reference_masked,
        outcome_code,amount_minor,next_attempt_at,created_at,updated_at
      ) values (v_candidate.id,'manual_correction',v_delivery.private_chat_id,
        v_candidate.reference_masked,'credited',v_observation.amount_minor,
        pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp())
      on conflict (bank_candidate_id,notification_stage) do nothing;
    end if;
  elsif v_delivery.status = 'unavailable' then
    insert into app.telegram_deposit_outcome_deliveries (
      bank_candidate_id,notification_stage,private_chat_id,reference_masked,
      outcome_code,amount_minor,next_attempt_at,created_at,updated_at
    ) values (v_candidate.id,'manual_final',v_delivery.private_chat_id,
      v_candidate.reference_masked,v_outcome,v_amount,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp())
    on conflict (bank_candidate_id,notification_stage) do nothing;
  end if;

  insert into app.owner_cbe_bank_stale_resolutions (
    request_id,candidate_id,payment_provider_id,reference_fingerprint,
    decision,amount_minor,decided_by_admin_id,resolution_origin
  ) values (p_request_id,p_candidate_id,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,p_decision,v_observation.amount_minor,
    v_actor_id,'settlement_failed') returning * into v_record;
  return pg_catalog.jsonb_build_object('resolutionId',v_record.id,
    'status',v_record.decision,'alreadyRecorded',false);
end;
$$;
alter function app.resolve_owner_cbe_bank_settlement_failed_payment(uuid,uuid,uuid,text,boolean,boolean)
  owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_settlement_failed_payment(uuid,uuid,uuid,text,boolean,boolean)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

-- Versioned Owner dispatcher: older callers keep their existing route, while
-- the new route must carry the prior-credit assertion into the database.
create function app.resolve_owner_cbe_bank_submitted_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_confirmed boolean, p_player_credited_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime') then
    raise exception using errcode = '42501', message = 'The Owner decision is unavailable.';
  end if;
  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.request_id = p_request_id
        and resolution.resolution_origin = 'settlement_failed')
    or exists (select 1 from app.cbe_bank_lookup_jobs lookup
      where lookup.candidate_id = p_candidate_id
        and lookup.status = 'held_review'
        and lookup.last_reason = 'settlement_failed') then
    return app.resolve_owner_cbe_bank_settlement_failed_payment(
      p_actor_auth_user_id,p_candidate_id,p_request_id,p_decision,p_confirmed,
      p_player_credited_confirmed);
  end if;
  return app.resolve_owner_cbe_bank_submitted_payment(
    p_actor_auth_user_id,p_candidate_id,p_request_id,p_decision,p_confirmed);
end;
$$;
alter function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)
  owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;
grant execute on function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)
  to fetanagent_owner_control;

-- The legacy five-argument dispatcher cannot assert a prior outside credit.
-- Reject its use for this new hold, including old-interface replay attempts.
do $guard_legacy_dispatch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)'::pg_catalog.regprocedure);
  v_anchor text := 'begin' || E'\n' || '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_anchor,''))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The existing CBE Bank Owner dispatcher changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,
    'begin' || E'\n' ||
    '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution' || E'\n' ||
    '      where resolution.request_id = p_request_id' || E'\n' ||
    '        and resolution.resolution_origin = ''settlement_failed'')' || E'\n' ||
    '    or exists (select 1 from app.cbe_bank_lookup_jobs lookup' || E'\n' ||
    '      where lookup.candidate_id = p_candidate_id' || E'\n' ||
    '        and lookup.status = ''held_review''' || E'\n' ||
    '        and lookup.last_reason = ''settlement_failed'') then' || E'\n' ||
    '    raise exception ''A prior-credit confirmation is required for this Owner decision.'';' || E'\n' ||
    '  end if;' || E'\n' ||
    '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution');
end;
$guard_legacy_dispatch$;

-- The old immutable resolution table is shared by stale and newly failed
-- verified holds. Use neutral wording for its recorded rejection status.
do $neutral_owner_copy$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text := 'Owner rejected stale receipt after review';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank Owner list wording changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,'Owner rejected verified receipt after review');
end;
$neutral_owner_copy$;

-- A failed automatic settlement can follow an earlier immutable
-- source-unavailable hold once a later official v2 source was fetched. Extend
-- both the bounded Bank check and the materializer's Bank branch so the
-- previous not-verified fallback is cancelled and the open case gets review
-- guidance. No source-unavailable hold qualifies on its own.
do $failed_hold_review_notice$
declare
  v_function text;
  v_source text;
  v_old text := 'hold.reason_code=lookup.last_reason';
  v_new text := $replacement$(hold.reason_code=lookup.last_reason
      or (lookup.last_reason='settlement_failed'
        and hold.reason_code='source_unavailable'
        and exists (select 1 from app.cbe_bank_receipt_observations v2_observation
          join app.cbe_bank_v2_followup_events followup
            on followup.candidate_id=v2_observation.candidate_id
          join app.cbe_bank_v2_source_tokens source
            on source.candidate_id=followup.candidate_id
            and source.token_fingerprint=followup.token_fingerprint
          where v2_observation.candidate_id=candidate.id
            and v2_observation.adapter_version='cbe-bank-v2-json-v1'
            and v2_observation.reference_fingerprint=candidate.reference_fingerprint
            and v2_observation.receiver_account_id=candidate.receiver_account_id
            and v2_observation.receiver_account_version=candidate.receiver_account_version
            and followup.recorded_at>hold.recorded_at)))$replacement$;
begin
  foreach v_function in array array[
    'app.telegram_deposit_review_notice_eligible()',
    'app.telegram_cbe_bank_verified_hold_notice_eligible(uuid)'
  ] loop
    v_source := pg_catalog.pg_get_functiondef(v_function::pg_catalog.regprocedure);
    if v_source is null or pg_catalog.length(v_source)
        - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
        <> pg_catalog.length(v_old) then
      raise exception 'The CBE Bank review notice eligibility changed.';
    end if;
    execute pg_catalog.replace(v_source,v_old,v_new);
  end loop;
end;
$failed_hold_review_notice$;

-- An initial source-unavailable hold remains immutable after a later official
-- v2 receipt. Show the verified failure as pending even if an earlier negative
-- reply was sent, including a future notice-policy mismatch.
do $failed_hold_owner_visibility$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text := 'app.telegram_cbe_bank_verified_hold_notice_eligible(facts.candidate_id)';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> 2*pg_catalog.length(v_old) then
    raise exception 'The CBE Bank Owner pending presentation changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,
    '(' || v_old || ' or (facts.lookup_reason = ''settlement_failed''' || E'\n' ||
    '            and app.owner_can_resolve_cbe_bank_settlement_failed_payment(' || E'\n' ||
    '              p_actor_auth_user_id,facts.candidate_id)))');
end;
$failed_hold_owner_visibility$;

-- The existing generic catch intentionally preserves the held-review outcome,
-- but erased the reason a verified receipt could not enter the claim path.
-- Log only the SQLSTATE; never the exception text or payment identifiers.
do $settlement_sqlstate_diagnostic$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.settle_next_cbe_bank_verified()'::pg_catalog.regprocedure);
  v_anchor text := '  exception when others then' || E'\n' ||
    '    insert into app.cbe_bank_review_holds(candidate_id,reason_code)';
begin
  if v_source is null or pg_catalog.length(v_source)
      - pg_catalog.length(pg_catalog.replace(v_source,v_anchor,''))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The CBE Bank settlement catch changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,
    '  exception when others then' || E'\n' ||
    '    raise log ''FetanAgent CBE Bank settlement SQLSTATE: %'', SQLSTATE;' || E'\n' ||
    '    insert into app.cbe_bank_review_holds(candidate_id,reason_code)');
end;
$settlement_sqlstate_diagnostic$;
commit;
