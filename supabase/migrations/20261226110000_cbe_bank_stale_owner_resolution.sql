-- A bank-verified receipt outside the one-hour window has no payment claim or
-- execution job. Let Owner close only that exact held receipt after reviewing it.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.owner_cbe_bank_stale_resolutions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  request_id uuid not null unique,
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates(id) on delete restrict,
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  decision text not null check (decision in ('approve','manually_credited','reject')),
  amount_minor bigint not null check (amount_minor between 2500 and 2500000),
  decided_by_admin_id uuid not null references app.admin_users(id) on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique(payment_provider_id,reference_fingerprint)
);
create trigger owner_cbe_bank_stale_resolutions_immutable
before update or delete on app.owner_cbe_bank_stale_resolutions
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.owner_cbe_bank_stale_resolutions owner to postgres;
alter table app.owner_cbe_bank_stale_resolutions enable row level security;
alter table app.owner_cbe_bank_stale_resolutions force row level security;
revoke all on app.owner_cbe_bank_stale_resolutions
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.owner_can_resolve_cbe_bank_stale_payment(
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
      and lookup.status = 'held_review' and lookup.last_reason = 'payment_stale'
    join app.cbe_bank_review_holds hold on hold.candidate_id = candidate.id
      and hold.reason_code = 'payment_stale'
    join app.cbe_bank_receipt_observations observation
      on observation.candidate_id = candidate.id
      and observation.reference_fingerprint = candidate.reference_fingerprint
      and observation.receiver_account_id = candidate.receiver_account_id
      and observation.receiver_account_version = candidate.receiver_account_version
    join app.receiver_accounts receiver on receiver.id = observation.receiver_account_id
      and receiver.provider_id = candidate.payment_provider_id
      and receiver.version = observation.receiver_account_version
      and receiver.status = 'active' and receiver.retired_at is null
    where candidate.id = p_candidate_id
      and observation.amount_minor between 2500 and 2500000
      and observation.currency_code = 'ETB'
      and observation.occurred_at <= candidate.submitted_at
      and (observation.occurred_at < candidate.submitted_at - interval '1 hour'
        or observation.retrieved_at >= observation.occurred_at + interval '1 hour')
      and not exists (select 1 from app.cbe_bank_deposit_candidates earlier
        where earlier.payment_provider_id = candidate.payment_provider_id
          and earlier.reference_fingerprint = candidate.reference_fingerprint
          and (earlier.recorded_at,earlier.id) < (candidate.recorded_at,candidate.id))
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id = candidate.id)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id = candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id = candidate.payment_provider_id
          and resolution.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
        where manual_credit.payment_provider_id = candidate.payment_provider_id
          and manual_credit.reference_fingerprint = candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint)
  );
end;
$$;
alter function app.owner_can_resolve_cbe_bank_stale_payment(uuid,uuid) owner to postgres;
revoke all on function app.owner_can_resolve_cbe_bank_stale_payment(uuid,uuid)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.resolve_owner_cbe_bank_stale_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_confirmed boolean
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
    or p_decision is null or p_decision not in ('approve','manually_credited','reject')
    or p_confirmed is distinct from true then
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
    where candidate.id = p_candidate_id for share;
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
    if v_existing.candidate_id <> p_candidate_id or v_existing.decision <> p_decision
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
  if not app.owner_can_resolve_cbe_bank_stale_payment(
      p_actor_auth_user_id,p_candidate_id) then
    raise exception 'The verified stale payment is not ready for Owner resolution.';
  end if;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.candidate_id = p_candidate_id for share;
  v_outcome := case when p_decision = 'reject' then 'rejected' else 'credited' end;
  v_amount := case when p_decision = 'reject' then null else v_observation.amount_minor end;

  -- The final-delivery key serializes a decision with the background held
  -- outcome. A previously sent negative may receive one credited correction.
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
      if p_decision <> 'manually_credited'
        or v_delivery.amount_minor <> v_observation.amount_minor then
        raise exception 'The credited outcome needs Owner reconciliation.';
      end if;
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
    decision,amount_minor,decided_by_admin_id
  ) values (p_request_id,p_candidate_id,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,p_decision,v_observation.amount_minor,v_actor_id)
    returning * into v_record;
  return pg_catalog.jsonb_build_object('resolutionId',v_record.id,
    'status',v_record.decision,'alreadyRecorded',false);
end;
$$;
alter function app.resolve_owner_cbe_bank_stale_payment(uuid,uuid,uuid,text,boolean)
  owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_stale_payment(uuid,uuid,uuid,text,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.resolve_owner_cbe_bank_stale_payment(uuid,uuid,uuid,text,boolean)
  to fetanagent_owner_control;

-- Keep the existing Owner route and idempotency key while choosing the
-- strictly guarded resolution appropriate to this candidate's state.
create function app.resolve_owner_cbe_bank_submitted_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.request_id = p_request_id) or
    app.owner_can_resolve_cbe_bank_stale_payment(
      p_actor_auth_user_id,p_candidate_id) then
    return app.resolve_owner_cbe_bank_stale_payment(
      p_actor_auth_user_id,p_candidate_id,p_request_id,p_decision,p_confirmed);
  end if;
  return app.resolve_owner_cbe_bank_stopped_payment(
    p_actor_auth_user_id,p_candidate_id,p_request_id,p_decision,p_confirmed);
end;
$$;
alter function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)
  owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)
  to fetanagent_owner_control;

do $patch_bank_owner_list$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_anchor text := '      resolution.recorded_at as owner_decided_at,';
  v_join text := '    left join app.owner_cbe_bank_submitted_resolutions resolution';
  v_status text := '        when facts.owner_decision in (''approve'',''manually_credited'') then ''approved''';
  v_detail text := '        when facts.owner_decision = ''approve'' then ''Owner approved; credit Player in KemerBet immediately''';
  v_complete text := '    case when classified.owner_decided_at is not null';
  v_review text := '    case when classified.can_resolve_stopped then ''credit_stopped_before_action''';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_anchor,'')) <> pg_catalog.length(v_anchor)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_join,'')) <> pg_catalog.length(v_join)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_status,'')) <> pg_catalog.length(v_status)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_detail,'')) <> pg_catalog.length(v_detail)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_complete,'')) <> pg_catalog.length(v_complete)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_review,'')) <> pg_catalog.length(v_review) then
    raise exception 'The reviewed CBE Bank Owner list changed.';
  end if;
  v_source := pg_catalog.replace(v_source,v_anchor,v_anchor || E'\n' ||
    '      stale_resolution.decision as stale_owner_decision,' || E'\n' ||
    '      stale_resolution.recorded_at as stale_owner_decided_at,');
  v_source := pg_catalog.replace(v_source,v_join,
    '    left join app.owner_cbe_bank_stale_resolutions stale_resolution' || E'\n' ||
    '      on stale_resolution.candidate_id = candidate.id' || E'\n' || v_join);
  v_source := pg_catalog.replace(v_source,v_status,
    '        when facts.stale_owner_decision in (''approve'',''manually_credited'') then ''approved''' || E'\n' ||
    '        when facts.stale_owner_decision = ''reject'' then ''rejected''' || E'\n' || v_status);
  v_source := pg_catalog.replace(v_source,v_detail,
    '        when facts.stale_owner_decision = ''approve'' then ''Owner approved; credit Player in KemerBet immediately''' || E'\n' ||
    '        when facts.stale_owner_decision = ''manually_credited'' then ''Owner confirmed outside KemerBet credit''' || E'\n' ||
    '        when facts.stale_owner_decision = ''reject'' then ''Owner rejected stale receipt after review''' || E'\n' || v_detail);
  v_source := pg_catalog.replace(v_source,v_complete,
    '    case when classified.stale_owner_decided_at is not null' || E'\n' ||
    '      then classified.stale_owner_decided_at' || E'\n' ||
    '      when classified.owner_decided_at is not null');
  v_source := pg_catalog.replace(v_source,v_review,
    '    case when classified.stale_owner_decision is not null then null' || E'\n' ||
    '      when classified.can_resolve_stopped then ''credit_stopped_before_action''');
  execute v_source;
end;
$patch_bank_owner_list$;

do $patch_bank_duplicate_reply$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_anchor text := 'if exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution' || E'\n' ||
    '    where resolution.payment_provider_id = v_candidate.payment_provider_id' || E'\n' ||
    '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint' || E'\n' ||
    '      and resolution.decision in (''approve'',''manually_credited'')) then';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_anchor,'')) <> pg_catalog.length(v_anchor) then
    raise exception 'The reviewed CBE Bank duplicate reply changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,
    'if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution' || E'\n' ||
    '    where resolution.payment_provider_id = v_candidate.payment_provider_id' || E'\n' ||
    '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint' || E'\n' ||
    '      and resolution.decision in (''approve'',''manually_credited'')) then' || E'\n' ||
    '    return ''credited'';' || E'\n' ||
    '  end if;' || E'\n' ||
    '  if exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution' || E'\n' ||
    '    where resolution.payment_provider_id = v_candidate.payment_provider_id' || E'\n' ||
    '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint' || E'\n' ||
    '      and resolution.decision = ''reject'') then' || E'\n' ||
    '    return ''closed'';' || E'\n' ||
    '  end if;' || E'\n' || v_anchor);
end;
$patch_bank_duplicate_reply$;
commit;
