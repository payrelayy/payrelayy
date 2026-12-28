-- A later official v2 receipt can provide a new bank source for the original
-- FT-only submission while that submission is still only awaiting lookup.
-- Owner decisions, non-source holds, immutable evidence, payment claims and
-- the one-shot execution fence are never reopened. Install this schema before the
-- API release without a runtime grant; grant only after the new API is ready.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_v2_followup_events (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates(id) on delete restrict,
  token_fingerprint text not null unique check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_v2_followup_events_immutable before update or delete
  on app.cbe_bank_v2_followup_events for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_v2_followup_events owner to postgres;
alter table app.cbe_bank_v2_followup_events enable row level security;
alter table app.cbe_bank_v2_followup_events force row level security;
revoke all on app.cbe_bank_v2_followup_events
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;

-- The historical source-unavailable hold is immutable. It stops automatic
-- credit unless a later, independently fetched v2 bank observation has safely
-- superseded that specific source failure. All other holds remain vetoes.
create function app.cbe_bank_review_hold_blocks_auto(p_candidate_id uuid)
returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_hold app.cbe_bank_review_holds%rowtype;
  v_observation app.cbe_bank_receipt_observations%rowtype;
begin
  select * into v_hold from app.cbe_bank_review_holds hold
    where hold.candidate_id=p_candidate_id;
  if v_hold.candidate_id is null then return false; end if;
  if v_hold.reason_code<>'source_unavailable' then
    return true;
  end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id=p_candidate_id;
  select * into v_observation from app.cbe_bank_receipt_observations observation
    where observation.candidate_id=p_candidate_id;
  if v_candidate.id is null or v_observation.id is null
    or v_observation.adapter_version<>'cbe-bank-v2-json-v1'
    or not exists (select 1 from app.cbe_bank_v2_followup_events followup
      join app.cbe_bank_v2_source_tokens source
        on source.candidate_id=followup.candidate_id
        and source.token_fingerprint=followup.token_fingerprint
      where followup.candidate_id=p_candidate_id
        and followup.recorded_at>v_hold.recorded_at)
    or not exists (select 1 from app.cbe_bank_lookup_jobs job
      where job.candidate_id=p_candidate_id and job.status in ('verified','settled'))
    or exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_candidate.payment_provider_id
        and credit.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id=v_candidate.payment_provider_id
        and owner_case.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=p_candidate_id
        and delivery.notification_stage='final')
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      join app.deposit_execution_attempts attempt
        on attempt.deposit_intent_id=lineage.deposit_intent_id
      where lineage.candidate_id=p_candidate_id)
    or app.owner_payment_has_pause_history(
      'cbe_bank',v_candidate.submitted_at,v_observation.occurred_at) then
    return true;
  end if;
  return false;
end;
$$;
alter function app.cbe_bank_review_hold_blocks_auto(uuid) owner to postgres;
revoke all on function app.cbe_bank_review_hold_blocks_auto(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Apply the same immutable-hold interpretation at all three gates. The helper
-- permits only a verified v2 observation tied to the later Telegram event;
-- it never removes the historical hold or bypasses the payment claim/fence.
do $supplemented_hold_gates$
declare
  v_source text;
  v_old text;
  v_new text;
begin
  v_source:=pg_catalog.pg_get_functiondef(
    'app.populate_cbe_bank_intent_snapshot()'::pg_catalog.regprocedure);
  v_old:='or exists (select 1 from app.cbe_bank_review_holds held'
    || E'\n' || '      where held.candidate_id = v_candidate.id)';
  v_new:='or app.cbe_bank_review_hold_blocks_auto(v_candidate.id)';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank intent hold gate changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);

  v_source:=pg_catalog.pg_get_functiondef(
    'app.finalize_cbe_bank_verified_candidate(uuid)'::pg_catalog.regprocedure);
  v_old:='or exists (select 1 from app.cbe_bank_review_holds held'
    || E'\n' || '      where held.candidate_id = p_candidate_id)';
  v_new:='or app.cbe_bank_review_hold_blocks_auto(p_candidate_id)';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank settlement hold gate changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);

  v_source:=pg_catalog.pg_get_functiondef(
    'app.assess_cbe_bank_execution_job(uuid)'::pg_catalog.regprocedure);
  v_old:='and not exists (select 1 from app.cbe_bank_review_holds held'
    || E'\n' || '      where held.candidate_id = candidate.id)';
  v_new:='and not app.cbe_bank_review_hold_blocks_auto(candidate.id)';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank execution hold gate changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$supplemented_hold_gates$;

-- Show the current lookup state to Owner. The first source-unavailable hold is
-- retained as audit history; it is no longer an actionable review reason while
-- its later v2 source is processing. A subsequent terminal reason comes from
-- the job, while a still-unavailable retry remains reviewable.
do $supplemented_hold_owner_projection$
declare
  v_source text;
  v_old text;
  v_new text;
begin
  v_source:=pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old:='hold.reason_code as hold_reason,';
  v_new:=$replacement$case when lookup.status='held_review'
          and exists (select 1 from app.cbe_bank_v2_followup_events followup
            where followup.candidate_id=candidate.id)
        then coalesce(lookup.last_reason,hold.reason_code)
        when lookup.status='held_review' then hold.reason_code
        when lookup.status='retry_wait' and lookup.last_reason='unavailable'
          and exists (select 1 from app.cbe_bank_v2_followup_events followup
            where followup.candidate_id=candidate.id)
          then 'source_unavailable'
        else null end as hold_reason,$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank Owner submitted projection changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);

  v_source:=pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_review_cases(uuid,integer)'::pg_catalog.regprocedure);
  v_old:='candidate.submitted_at,player.player_id,hold.reason_code,';
  v_new:='candidate.submitted_at,player.player_id,'
    || 'case when exists (select 1 from app.cbe_bank_v2_followup_events followup'
    || ' where followup.candidate_id=candidate.id) then'
    || ' coalesce(job.last_reason,hold.reason_code)'
    || ' else hold.reason_code end,';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank Owner review projection changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$supplemented_hold_owner_projection$;

-- A later v2 lookup can discover that the payment itself is stale. Its first
-- immutable source-unavailable hold remains in history, while this projection
-- lets the existing Owner stale route use the latest verified bank finding.
create function app.cbe_bank_owner_effective_hold_reason(p_candidate_id uuid)
returns text language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select case when hold.reason_code='source_unavailable'
      and job.status='held_review' and job.last_reason='payment_stale'
      and exists (select 1 from app.cbe_bank_v2_followup_events followup
        join app.cbe_bank_v2_source_tokens source
          on source.candidate_id=followup.candidate_id
          and source.token_fingerprint=followup.token_fingerprint
        join app.cbe_bank_receipt_observations observation
          on observation.candidate_id=followup.candidate_id
          and observation.adapter_version='cbe-bank-v2-json-v1'
        where followup.candidate_id=p_candidate_id
          and followup.recorded_at>hold.recorded_at)
      then 'payment_stale' else hold.reason_code end
  from app.cbe_bank_review_holds hold
  join app.cbe_bank_lookup_jobs job on job.candidate_id=hold.candidate_id
  where hold.candidate_id=p_candidate_id;
$$;
alter function app.cbe_bank_owner_effective_hold_reason(uuid) owner to postgres;
revoke all on function app.cbe_bank_owner_effective_hold_reason(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

do $supplemented_stale_owner_resolution$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.owner_can_resolve_cbe_bank_stale_payment(uuid,uuid)'::pg_catalog.regprocedure);
  v_old text:='hold.reason_code';
  v_occurrences integer;
begin
  v_occurrences:=(pg_catalog.length(v_source)-
    pg_catalog.length(pg_catalog.replace(v_source,v_old,''))) / pg_catalog.length(v_old);
  if v_source not like '%hold.reason_code in (''payment_stale'',''owner_pause'')%'
    or v_occurrences<5 then
    raise exception 'CBE Bank Owner stale decision gate changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,
    'app.cbe_bank_owner_effective_hold_reason(candidate.id)');
end;
$supplemented_stale_owner_resolution$;

-- While the supplemented v2 source is retrying an unavailable bank endpoint,
-- Owner may still stop it through the existing unavailable-payment decision.
-- The original immutable source hold otherwise made the retry branch reject.
do $supplemented_unavailable_owner_resolution$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.resolve_owner_cbe_bank_unavailable_payment(uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)'::pg_catalog.regprocedure);
  v_old text:='and not exists (select 1 from app.cbe_bank_review_holds hold'
    || E'\n' || '          where hold.candidate_id = p_candidate_id)';
  v_new text:=$replacement$and (not exists (select 1 from app.cbe_bank_review_holds hold
          where hold.candidate_id = p_candidate_id)
        or exists (select 1 from app.cbe_bank_review_holds hold
          join app.cbe_bank_v2_followup_events followup
            on followup.candidate_id=hold.candidate_id
            and followup.recorded_at>hold.recorded_at
          join app.cbe_bank_v2_source_tokens source
            on source.candidate_id=followup.candidate_id
            and source.token_fingerprint=followup.token_fingerprint
          where hold.candidate_id=p_candidate_id
            and hold.reason_code='source_unavailable'
            and not exists (select 1 from app.cbe_bank_receipt_observations observation
              where observation.candidate_id=p_candidate_id)))$replacement$;
begin
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank Owner unavailable decision gate changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);
  v_old:='insert into app.cbe_bank_review_holds(candidate_id,reason_code)'
    || E'\n' || '      values(p_candidate_id,''source_unavailable'');';
  v_new:='insert into app.cbe_bank_review_holds(candidate_id,reason_code)'
    || E'\n' || '      values(p_candidate_id,''source_unavailable'')'
    || E'\n' || '      on conflict (candidate_id) do nothing;';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'CBE Bank Owner unavailable hold insertion changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$supplemented_unavailable_owner_resolution$;

create function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  p_origin_inbound_event_id uuid, p_player_id text,
  p_reference_ciphertext text, p_reference_fingerprint text,
  p_reference_masked text, p_reference_key_version smallint,
  p_reference_profile_version smallint, p_semantic_input_hmac text,
  p_v2_token_ciphertext text, p_v2_token_fingerprint text
)
returns table (
  candidate_id uuid, proof_status text, submitted_at timestamptz,
  request_replayed boolean, duplicate_state text
)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_inbound app.inbound_events%rowtype;
  v_identity app.customer_identities%rowtype;
  v_customer app.customers%rowtype;
  v_first app.cbe_bank_deposit_candidates%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_followup app.cbe_bank_v2_followup_events%rowtype;
  v_player_id text;
  v_owner_recorded boolean;
  v_resume_hold boolean;
  v_disposition text;
  v_now timestamptz;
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
      '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'
    or p_v2_token_ciphertext is null or p_v2_token_ciphertext !~
      '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$'
    or p_v2_token_fingerprint is null
    or p_v2_token_fingerprint !~ '^[0-9a-f]{64}$'
    or not pg_catalog.has_function_privilege('fetanagent_player_actions_runtime',
      'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)',
      'EXECUTE') then
    raise exception using errcode='42501', message='CBE Bank v2 proof intake is unavailable.';
  end if;

  -- Preserve the established v2 intake latency and replay behavior for a new
  -- FT. If another submission wins the race, its existing reference lock and
  -- duplicate disposition remain authoritative. Re-read under locks below
  -- before any source upgrade.
  select * into v_first from app.cbe_bank_deposit_candidates candidate
    where candidate.reference_fingerprint=p_reference_fingerprint
      and candidate.payment_provider_id=(select provider.id from app.payment_providers provider
        where provider.code='cbe_bank')
    order by candidate.recorded_at,candidate.id limit 1;
  if v_first.id is null or v_first.origin_inbound_event_id=p_origin_inbound_event_id then
    return query select * from app.capture_telegram_cbe_bank_v2_candidate(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
    return;
  end if;

  -- A different Telegram sender, Player, or FT rendering follows the existing
  -- duplicate intake before any new locks are held. That route consumes and
  -- records the duplicate attempt under its established lock order.
  select * into v_inbound from app.inbound_events inbound
    where inbound.id=p_origin_inbound_event_id and inbound.channel='telegram';
  select * into v_identity from app.customer_identities identity
    where identity.id=v_inbound.customer_identity_id;
  select player.player_id into v_player_id from app.customer_platform_players player
    where player.id=v_first.player_account_id;
  if v_inbound.id is null or v_identity.id is null
    or v_first.origin_identity_id is distinct from v_identity.id
    or v_first.submitting_customer_id is distinct from v_identity.customer_id
    or v_player_id is distinct from p_player_id
    or v_first.reference_masked is distinct from p_reference_masked then
    return query select * from app.capture_telegram_cbe_bank_v2_candidate(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
    return;
  end if;

  -- Preserve the established consumed duplicate record when this FT already
  -- has a bank source or a final decision. Delegate before taking any new
  -- Telegram/Owner locks so the legacy feature-row lock order stays intact.
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_first.id;
  if not exists (select 1 from app.cbe_bank_v2_followup_events followup
      where followup.origin_inbound_event_id=p_origin_inbound_event_id)
    and (exists (select 1 from app.cbe_bank_v2_source_tokens source
      where source.candidate_id=v_first.id)
    or exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_first.id
        and hold.reason_code<>'source_unavailable')
    or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_first.id
        and delivery.notification_stage='final')
    or v_job.status in ('verified','settled')
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_first.id)
    or exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_first.payment_provider_id
        and credit.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)) then
    return query select captured.candidate_id,captured.proof_status,
      captured.submitted_at,captured.request_replayed,
      case when exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id=v_first.id
          and delivery.notification_stage='final'
          and delivery.status='sent'
          and delivery.outcome_code in ('not_verified','rejected'))
        and captured.duplicate_state not in ('credited','recorded_elsewhere')
        and app.cbe_bank_duplicate_state(v_first.id) not in ('credited','recorded_elsewhere')
        and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
          where credit.payment_provider_id=v_first.payment_provider_id
            and credit.reference_fingerprint=p_reference_fingerprint)
        then 'closed'::text else captured.duplicate_state end
      from app.capture_telegram_cbe_bank_v2_candidate(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint) captured;
    return;
  end if;

  -- Take the Telegram conversation scope before reference locks, as the
  -- existing intake does. Try the Owner/payment locks in Owner's order. A
  -- concurrent action fails closed instead of waiting in a deadlock cycle.
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:routine-telebirr-processing',20261004)) then
    raise exception using errcode='55P03', message='CBE Bank follow-up is busy; retry.';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:' || p_reference_fingerprint,20261223)) then
    raise exception using errcode='55P03', message='CBE Bank follow-up is busy; retry.';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank_reference:' || p_reference_fingerprint,0)) then
    raise exception using errcode='55P03', message='CBE Bank follow-up is busy; retry.';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:' || p_reference_fingerprint,20261021)) then
    raise exception using errcode='55P03', message='CBE Bank follow-up is busy; retry.';
  end if;

  select * into v_inbound from app.inbound_events inbound
    where inbound.id=p_origin_inbound_event_id and inbound.channel='telegram'
    for update nowait;
  if v_inbound.id is null then raise exception 'The Telegram event is unavailable.'; end if;
  select * into v_identity from app.customer_identities identity
    where identity.id=v_inbound.customer_identity_id
      and identity.identity_kind='telegram' and identity.status='active' for share;
  select * into v_customer from app.customers customer
    where customer.id=v_identity.customer_id and customer.status='active' for share;
  if v_identity.id is null or v_customer.id is null or not exists (
    select 1 from app.telegram_identities telegram_identity
      where telegram_identity.customer_identity_id=v_identity.id
        and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
        and v_identity.external_subject=telegram_identity.telegram_user_id::text
  ) or not exists (select 1 from app.bot_conversations conversation
      where conversation.telegram_identity_id=v_identity.id) then
    raise exception 'The Telegram customer is unavailable.';
  end if;

  select * into v_followup from app.cbe_bank_v2_followup_events followup
    where followup.origin_inbound_event_id=p_origin_inbound_event_id for share;
  if v_followup.origin_inbound_event_id is not null then
    select * into v_first from app.cbe_bank_deposit_candidates candidate
      where candidate.id=v_followup.candidate_id for share;
    select player.player_id into v_player_id from app.customer_platform_players player
      where player.id=v_first.player_account_id;
    if v_first.id is null or v_first.origin_identity_id <> v_identity.id
      or v_first.submitting_customer_id <> v_customer.id
      or v_first.reference_fingerprint <> p_reference_fingerprint
      or v_first.reference_masked <> p_reference_masked
      or v_player_id <> p_player_id
      or v_followup.token_fingerprint <> p_v2_token_fingerprint then
      raise exception 'CBE Bank v2 follow-up replay conflicts.';
    end if;
    select job.* into v_job from app.cbe_bank_lookup_jobs job
      where job.candidate_id=v_first.id;
    v_owner_recorded := exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=v_first.payment_provider_id
          and credit.reference_fingerprint=p_reference_fingerprint)
      or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id=v_first.payment_provider_id
          and resolution.reference_fingerprint=p_reference_fingerprint)
      or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
        where resolution.payment_provider_id=v_first.payment_provider_id
          and resolution.reference_fingerprint=p_reference_fingerprint)
      or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
        where resolution.payment_provider_id=v_first.payment_provider_id
          and resolution.reference_fingerprint=p_reference_fingerprint)
      or exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=v_first.payment_provider_id
          and owner_case.reference_fingerprint=p_reference_fingerprint
          and owner_case.status in ('manually_credited','rejected'));
    v_disposition:=app.cbe_bank_duplicate_state(v_first.id);
    if v_owner_recorded and v_disposition not in ('credited','closed') then
      raise exception 'The CBE Bank Owner resolution is unavailable.';
    end if;
    if v_disposition='none' and v_job.status='held_review' and exists (select 1
      from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_first.id
        and delivery.notification_stage='final' and delivery.status='sent') then
      v_disposition:='closed';
    end if;
    if v_job.status='held_review' and not v_owner_recorded
      and v_disposition='none' then
      v_disposition:='owner_review';
    end if;
    return query select v_first.id,'pending_lookup'::text,v_first.submitted_at,true,
      v_disposition;
    return;
  end if;

  select * into v_first from app.cbe_bank_deposit_candidates candidate
    where candidate.reference_fingerprint=p_reference_fingerprint
      and candidate.payment_provider_id=(select provider.id from app.payment_providers provider
        where provider.code='cbe_bank')
    order by candidate.recorded_at,candidate.id limit 1 for share;
  if v_first.id is null or v_first.origin_inbound_event_id=p_origin_inbound_event_id then
    -- The immutable first candidate cannot disappear under normal operation.
    -- A concurrent same-inbound capture can be retried through the fast path
    -- without calling the older function after Telegram/Owner locks.
    raise exception using errcode='55P03', message='CBE Bank follow-up changed; retry.';
  end if;

  select player.player_id into v_player_id from app.customer_platform_players player
    join app.customers beneficiary on beneficiary.id=player.customer_id
      and beneficiary.status='active'
    where player.id=v_first.player_account_id and player.status='active' for share of player,beneficiary;
  if v_first.origin_identity_id <> v_identity.id
    or v_first.submitting_customer_id <> v_customer.id
    or v_player_id is distinct from p_player_id
    or v_first.reference_masked <> p_reference_masked then
    raise exception using errcode='55P03', message='CBE Bank follow-up changed; retry.';
  end if;
  -- Lock the original lookup row without waiting behind its PDF worker. Never
  -- preempt an active lease: its failed completion would stop the old worker.
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_first.id for update nowait;
  v_owner_recorded := exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_first.payment_provider_id
        and credit.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id=v_first.payment_provider_id
        and owner_case.reference_fingerprint=p_reference_fingerprint
        and owner_case.status in ('manually_credited','rejected'));
  v_resume_hold := v_job.status='held_review'
    and v_job.last_reason='source_unavailable'
    and exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_first.id and hold.reason_code='source_unavailable');
  if v_job.status='leased' then
    raise exception using errcode='55P03', message='CBE Bank PDF lookup is busy; retry.';
  end if;
  if v_job.candidate_id is null
    or v_first.origin_identity_id <> v_identity.id
    or v_first.submitting_customer_id <> v_customer.id
    or v_player_id is distinct from p_player_id
    or v_first.reference_masked <> p_reference_masked
    or (v_job.status not in ('queued','retry_wait') and not v_resume_hold)
    or v_job.lease_token is not null or v_job.lease_expires_at is not null
    or v_inbound.processed_at is not null
    or exists (select 1 from app.inbound_event_consumptions consumption
      where consumption.origin_inbound_event_id=p_origin_inbound_event_id)
    or exists (select 1 from app.cbe_bank_v2_source_tokens source
      where source.candidate_id=v_first.id)
    or (not v_resume_hold and exists
      (select 1 from app.cbe_bank_review_holds hold
        where hold.candidate_id=v_first.id))
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_first.id)
    or exists (select 1 from app.cbe_bank_intent_openings opening
      where opening.candidate_id=v_first.id)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_first.payment_provider_id
        and evidence.canonical_reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_first.payment_provider_id
        and credit.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id=v_first.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id=v_first.payment_provider_id
        and owner_case.reference_fingerprint=p_reference_fingerprint)
    or exists
      (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id=v_first.id
          and delivery.notification_stage='final')
    or app.owner_payment_has_pause_history('cbe_bank',v_first.submitted_at,null) then
    v_disposition:=app.cbe_bank_duplicate_state(v_first.id);
    if v_owner_recorded and v_disposition not in ('credited','closed') then
      raise exception 'The CBE Bank Owner resolution is unavailable.';
    end if;
    if v_resume_hold and exists (select 1
      from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_first.id
        and delivery.notification_stage='final' and delivery.status='sent') then
      v_disposition:='closed';
    elsif v_resume_hold and not v_owner_recorded then
      v_disposition:='owner_review';
    elsif v_disposition='none' then
      v_disposition:='same_account_pending';
    end if;
    return query select v_first.id,'already_used'::text,v_first.submitted_at,
      false,v_disposition;
    return;
  end if;

  -- Preserve the same currently-live intake gates as the FT route. A follow-up
  -- is not a back door through an Owner pause or receiver rotation.
  if not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and control.cutover_at<=pg_catalog.clock_timestamp())
    or (select pg_catalog.count(*) from app.feature_switches feature
      where feature.feature_key in ('payment_verification','deposit_execution')
        and feature.mode='live')<>2 then
    raise exception 'CBE Bank financial route is stopped.';
  end if;
  perform app.require_owner_deposit_availability();
  perform app.require_owner_provider_deposit_enabled(v_first.payment_provider_id);
  -- Recheck after acquiring the Owner control rows. An Off/On pair could
  -- otherwise commit between the earlier test and these SHARE locks.
  if app.owner_payment_has_pause_history('cbe_bank',v_first.submitted_at,null) then
    return query select v_first.id,'already_used'::text,v_first.submitted_at,
      false,'owner_review'::text;
    return;
  end if;

  v_now:=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  update app.inbound_events inbound set processed_at=v_now,
    processing_error_code=null
    where inbound.id=p_origin_inbound_event_id and inbound.processed_at is null;
  if not found then raise exception 'The CBE Bank follow-up event was not consumed.'; end if;
  insert into app.cbe_bank_v2_source_tokens(
    candidate_id,token_ciphertext,token_fingerprint)
    values(v_first.id,p_v2_token_ciphertext,p_v2_token_fingerprint);
  insert into app.cbe_bank_v2_followup_events(
    origin_inbound_event_id,candidate_id,token_fingerprint)
    values(p_origin_inbound_event_id,v_first.id,p_v2_token_fingerprint);
  update app.cbe_bank_lookup_jobs job set status='queued',
    run_after=v_now,lease_token=null,lease_expires_at=null,
    attempt_count=0,last_reason=null,updated_at=v_now
    where job.candidate_id=v_first.id
      and (job.status in ('queued','retry_wait')
        or (v_resume_hold and job.status='held_review'
          and job.last_reason='source_unavailable'));
  if not found then raise exception 'The CBE Bank lookup changed.'; end if;
  return query select v_first.id,'pending_lookup'::text,v_first.submitted_at,
    false,'none'::text;
end;
$$;
alter function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;
commit;
