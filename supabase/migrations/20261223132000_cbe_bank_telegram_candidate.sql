-- A Telegram FT is only a candidate. The bank source worker supplies payment facts.
-- The function is inaccessible until a separate application release grants its capability.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create function app.resolve_cbe_bank_candidate_player(p_player_id text)
returns table (
  platform_id uuid, player_account_id uuid,
  eligibility_decision_id uuid, payment_provider_id uuid
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_player app.customer_platform_players%rowtype;
  v_platform app.platforms%rowtype;
  v_decision app.player_deposit_eligibility_decisions%rowtype;
  v_provider app.payment_providers%rowtype;
  v_decision_count integer;
  v_max_version integer;
begin
  if p_player_id is null or p_player_id <> pg_catalog.btrim(p_player_id)
    or pg_catalog.char_length(p_player_id) not between 1 and 64
    or p_player_id ~ '[[:space:][:cntrl:]]' then
    raise exception 'The CBE Bank Player ID is invalid.';
  end if;
  select player.* into v_player from app.customer_platform_players player
    join app.platforms platform on platform.id = player.platform_id
    where platform.code = 'kemerbet' and platform.status = 'active'
      and player.player_id = p_player_id
      and player.status = 'active' and player.validation_status = 'valid'
    for update of player;
  if v_player.id is null then
    raise exception 'The CBE Bank Player ID is unavailable.';
  end if;
  select * into v_platform from app.platforms platform
    where platform.id = v_player.platform_id and platform.status = 'active' for share;
  select pg_catalog.count(*)::integer,
      coalesce(pg_catalog.max(decision.decision_version), 0)
    into v_decision_count, v_max_version
    from app.player_deposit_eligibility_decisions decision
    where decision.player_account_id = v_player.id;
  select * into v_decision from app.player_deposit_eligibility_decisions decision
    where decision.player_account_id = v_player.id
    order by decision.decision_version desc limit 1 for key share;
  if v_platform.id is null or v_decision.id is null
    or v_decision_count <> v_max_version
    or v_decision.decision_version <> v_max_version
    or v_decision.decision <> 'eligible'
    or v_decision.reason_code <> 'financial_eligibility_approved'
    or v_decision.player_account_updated_at_snapshot is distinct from v_player.updated_at
    or v_decision.decided_at > pg_catalog.clock_timestamp() then
    raise exception 'The CBE Bank Player ID is not eligible.';
  end if;
  select * into v_provider from app.payment_providers provider
    where provider.code = 'cbe_bank' and provider.status = 'active' for share;
  if v_provider.id is null then raise exception 'CBE Bank is unavailable.'; end if;
  return query select v_platform.id, v_player.id, v_decision.id, v_provider.id;
end;
$$;
alter function app.resolve_cbe_bank_candidate_player(text) owner to postgres;
revoke all on function app.resolve_cbe_bank_candidate_player(text)
  from public, anon, authenticated, service_role;

-- Match the existing receiver-SMS duplicate wording without making a second
-- payment claim. The protected fingerprint is the only comparison key.
create function app.cbe_bank_duplicate_state(p_candidate_id uuid)
returns text language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_first app.cbe_bank_deposit_candidates%rowtype;
  v_case app.owner_manual_payment_cases%rowtype;
begin
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id;
  if v_candidate.id is null then
    raise exception 'The CBE Bank submission is unavailable.';
  end if;
  select * into v_case from app.owner_manual_payment_cases owner_case
    where owner_case.payment_provider_id = v_candidate.payment_provider_id
      and owner_case.reference_fingerprint = v_candidate.reference_fingerprint;
  if v_case.status = 'manually_credited' or exists (
    select 1 from app.provider_payment_evidence evidence
    join app.deposit_payment_claims claim
      on claim.provider_payment_evidence_id = evidence.id
    join app.deposit_intents intent on intent.id = claim.deposit_intent_id
    where evidence.payment_provider_id = v_candidate.payment_provider_id
      and evidence.canonical_reference_fingerprint = v_candidate.reference_fingerprint
      and intent.status = 'executed'
  ) then
    return 'credited';
  end if;
  select * into v_first from app.cbe_bank_deposit_candidates candidate
    where candidate.payment_provider_id = v_candidate.payment_provider_id
      and candidate.reference_fingerprint = v_candidate.reference_fingerprint
    order by candidate.recorded_at, candidate.id limit 1;
  if v_case.status = 'rejected' or exists (
    select 1 from app.cbe_bank_settlement_lineages lineage
    join app.deposit_intents intent on intent.id = lineage.deposit_intent_id
    where lineage.candidate_id = v_first.id
      and intent.status in ('rejected','expired','cancelled')
  ) or exists (
    select 1 from app.cbe_bank_lookup_jobs lookup
    where lookup.candidate_id = v_first.id and lookup.status = 'held_review'
      and v_first.submitted_at <= pg_catalog.clock_timestamp() - interval '70 minutes'
  ) then
    return 'closed';
  end if;
  if v_first.id <> v_candidate.id then
    if v_first.origin_identity_id = v_candidate.origin_identity_id then
      return 'same_account_pending';
    end if;
    return 'other_account_pending';
  end if;
  if v_case.id is not null and v_case.candidate_id is distinct from v_candidate.id then
    return 'recorded_elsewhere';
  end if;
  return 'none';
end;
$$;
alter function app.cbe_bank_duplicate_state(uuid) owner to postgres;
revoke all on function app.cbe_bank_duplicate_state(uuid)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.capture_telegram_cbe_bank_candidate(
  p_origin_inbound_event_id uuid, p_player_id text,
  p_reference_ciphertext text, p_reference_fingerprint text,
  p_reference_masked text, p_reference_key_version smallint,
  p_reference_profile_version smallint, p_semantic_input_hmac text
)
returns table (
  candidate_id uuid, proof_status text, submitted_at timestamptz,
  request_replayed boolean, duplicate_state text
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_control app.cbe_bank_route_control%rowtype;
  v_inbound app.inbound_events%rowtype;
  v_identity app.customer_identities%rowtype;
  v_customer app.customers%rowtype;
  v_existing app.cbe_bank_deposit_candidates%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_boundary record;
  v_player_owner uuid;
  v_player_id text;
  v_now timestamptz;
  v_status text;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_origin_inbound_event_id is null
    or p_player_id is null or p_player_id <> pg_catalog.btrim(p_player_id)
    or pg_catalog.char_length(p_player_id) not between 1 and 64
    or p_player_id ~ '[[:space:][:cntrl:]]'
    or p_reference_ciphertext is null or p_reference_ciphertext !~
      '^v2[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$'
    or p_reference_fingerprint is null or p_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or p_reference_masked is null or p_reference_masked !~ '^\*{3}[A-Z0-9]{4}$'
    or p_reference_key_version is distinct from 2
    or p_reference_profile_version is distinct from 2
    or p_semantic_input_hmac is null or p_semantic_input_hmac !~
      '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$' then
    raise exception using errcode = '42501', message = 'CBE Bank proof intake is unavailable.';
  end if;
  select * into v_control from app.cbe_bank_route_control control
    where control.singleton for share;
  if v_control.enabled is distinct from true then
    raise exception 'CBE Bank proof intake is disabled.';
  end if;
  perform feature.feature_key from app.feature_switches feature
    where feature.feature_key in ('payment_verification','deposit_execution')
    order by feature.feature_key for update;
  if (select pg_catalog.count(*) from app.feature_switches feature
      where feature.feature_key in ('payment_verification','deposit_execution')
        and feature.mode = 'live') <> 2 then
    raise exception 'CBE Bank financial route is stopped.';
  end if;
  perform app.require_owner_deposit_availability();
  perform app.require_owner_provider_deposit_enabled((select provider.id
    from app.payment_providers provider where provider.code = 'cbe_bank'));
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  select * into v_inbound from app.inbound_events inbound
    where inbound.id = p_origin_inbound_event_id and inbound.channel = 'telegram' for update;
  if v_inbound.id is null then raise exception 'The Telegram event is unavailable.'; end if;
  select * into v_identity from app.customer_identities identity
    where identity.id = v_inbound.customer_identity_id
      and identity.identity_kind = 'telegram' and identity.status = 'active' for share;
  select * into v_customer from app.customers customer
    where customer.id = v_identity.customer_id and customer.status = 'active' for share;
  if v_identity.id is null or v_customer.id is null or not exists (
    select 1 from app.telegram_identities telegram_identity
      where telegram_identity.customer_identity_id = v_identity.id
        and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
        and v_identity.external_subject = telegram_identity.telegram_user_id::text
  ) or not exists (select 1 from app.bot_conversations conversation
      where conversation.telegram_identity_id = v_identity.id) then
    raise exception 'The Telegram customer is unavailable.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank_reference:' || p_reference_fingerprint, 0));
  select * into v_existing from app.cbe_bank_deposit_candidates candidate
    where candidate.origin_inbound_event_id = p_origin_inbound_event_id for share;
  if v_existing.id is not null then
    select player.customer_id, player.player_id into v_player_owner, v_player_id
      from app.customer_platform_players player
      where player.id = v_existing.player_account_id;
    if v_existing.origin_identity_id <> v_identity.id
      or v_existing.submitting_customer_id <> v_customer.id
      or v_existing.reference_fingerprint <> p_reference_fingerprint
      or v_existing.reference_masked <> p_reference_masked
      or v_existing.semantic_input_hmac <> p_semantic_input_hmac
      or v_player_owner <> v_customer.id or v_player_id <> p_player_id then
      raise exception 'CBE Bank proof replay conflicts.';
    end if;
    v_status := case when exists (select 1 from app.cbe_bank_review_holds held
      where held.candidate_id = v_existing.id and held.reason_code = 'duplicate_reference')
      then 'already_used' else 'pending_lookup' end;
    return query select v_existing.id, v_status, v_existing.submitted_at, true,
      app.cbe_bank_duplicate_state(v_existing.id);
    return;
  end if;
  if v_inbound.processed_at is not null
    or exists (select 1 from app.inbound_event_consumptions consumption
      where consumption.origin_inbound_event_id = p_origin_inbound_event_id)
    or (select pg_catalog.count(*) from app.cbe_bank_deposit_candidates candidate
      where candidate.origin_identity_id = v_identity.id
        and candidate.submitted_at > pg_catalog.clock_timestamp() - interval '1 minute') >= 5 then
    raise exception 'The Telegram CBE Bank submission is unavailable.';
  end if;
  select * into v_boundary from app.resolve_cbe_bank_candidate_player(p_player_id);
  select player.customer_id into v_player_owner from app.customer_platform_players player
    where player.id = v_boundary.player_account_id for share;
  if v_boundary.platform_id is null or v_boundary.player_account_id is null
    or v_boundary.eligibility_decision_id is null
    or v_boundary.payment_provider_id is null
    or v_player_owner is distinct from v_customer.id then
    raise exception 'The CBE Bank payment destination is unavailable.';
  end if;
  select * into v_receiver from app.receiver_accounts receiver
    where receiver.provider_id = v_boundary.payment_provider_id
      and receiver.status = 'active' and receiver.retired_at is null for share;
  v_now := pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  if v_receiver.id is null or v_receiver.active_from > v_now
    or v_now < v_control.cutover_at then
    raise exception 'The CBE Bank receiver is unavailable.';
  end if;
  insert into app.cbe_bank_deposit_candidates (
    origin_inbound_event_id, origin_identity_id, submitting_customer_id,
    platform_id, player_account_id, player_deposit_eligibility_decision_id,
    payment_provider_id, receiver_account_id, receiver_account_version,
    reference_ciphertext, reference_fingerprint, reference_masked,
    reference_key_version, reference_profile_version, semantic_input_hmac,
    submitted_at
  ) values (
    p_origin_inbound_event_id, v_identity.id, v_customer.id,
    v_boundary.platform_id, v_boundary.player_account_id,
    v_boundary.eligibility_decision_id, v_boundary.payment_provider_id,
    v_receiver.id, v_receiver.version, p_reference_ciphertext,
    p_reference_fingerprint, p_reference_masked, p_reference_key_version,
    p_reference_profile_version, p_semantic_input_hmac, v_now
  ) returning * into v_existing;
  update app.inbound_events inbound set processed_at = v_now,
      processing_error_code = null
    where inbound.id = p_origin_inbound_event_id and inbound.processed_at is null;
  if not found then raise exception 'The CBE Bank event was not consumed.'; end if;
  insert into app.cbe_bank_lookup_jobs (candidate_id) values (v_existing.id);
  v_status := 'pending_lookup';
  if exists (select 1 from app.cbe_bank_deposit_candidates previous
    where previous.reference_fingerprint = v_existing.reference_fingerprint
      and (previous.recorded_at, previous.id) <
        (v_existing.recorded_at, v_existing.id)) then
    insert into app.cbe_bank_review_holds (candidate_id,reason_code)
      values (v_existing.id,'duplicate_reference');
    update app.cbe_bank_lookup_jobs job set status = 'held_review',
        last_reason = 'duplicate_reference', updated_at = v_now
      where job.candidate_id = v_existing.id;
    v_status := 'already_used';
  end if;
  return query select v_existing.id, v_status, v_existing.submitted_at, false,
    app.cbe_bank_duplicate_state(v_existing.id);
end;
$$;
alter function app.capture_telegram_cbe_bank_candidate(
  uuid,text,text,text,text,smallint,smallint,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_candidate(
  uuid,text,text,text,text,smallint,smallint,text)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
