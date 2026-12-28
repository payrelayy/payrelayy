-- Preserve a later official v2 source while an earlier FT-only PDF lookup is
-- leased. The token is staged, never exposed to the in-flight PDF worker, and
-- becomes an active v2 source only after that lease has completed. Customer
-- proof is still only a candidate; the bank lookup, one-use claim and final
-- action fence remain separate.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_v2_leased_followups (
  origin_inbound_event_id uuid primary key
    references app.inbound_events(id) on delete restrict,
  candidate_id uuid not null unique
    references app.cbe_bank_deposit_candidates(id) on delete restrict,
  token_ciphertext text not null check (token_ciphertext ~
    '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$'),
  token_fingerprint text not null unique check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index cbe_bank_v2_leased_followups_order_idx
  on app.cbe_bank_v2_leased_followups(recorded_at,origin_inbound_event_id);
create trigger cbe_bank_v2_leased_followups_immutable before update or delete
  on app.cbe_bank_v2_leased_followups for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_v2_leased_followups owner to postgres;
alter table app.cbe_bank_v2_leased_followups enable row level security;
alter table app.cbe_bank_v2_leased_followups force row level security;
revoke all on app.cbe_bank_v2_leased_followups
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_cbe_bank_lookup,fetanagent_cbe_bank_lookup_runtime;

create table app.cbe_bank_v2_leased_followup_outcomes (
  origin_inbound_event_id uuid primary key
    references app.cbe_bank_v2_leased_followups(origin_inbound_event_id) on delete restrict,
  disposition text not null check (disposition in
    ('promoted','source_already_active','pdf_observed','owner_review')),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_v2_leased_followup_outcomes_immutable before update or delete
  on app.cbe_bank_v2_leased_followup_outcomes for each row
  execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_v2_leased_followup_outcomes owner to postgres;
alter table app.cbe_bank_v2_leased_followup_outcomes enable row level security;
alter table app.cbe_bank_v2_leased_followup_outcomes force row level security;
revoke all on app.cbe_bank_v2_leased_followup_outcomes
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_cbe_bank_lookup,fetanagent_cbe_bank_lookup_runtime;

-- Keep the tested unleased capture unchanged behind an ungranted private
-- name. Its lock-not-available result is the only path into staging.
do $copy_unleased_capture$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.capture_telegram_cbe_bank_v2_candidate_with_followup(uuid,text,text,text,text,smallint,smallint,text,text,text)'::pg_catalog.regprocedure);
  v_old text := 'app.capture_telegram_cbe_bank_v2_candidate_with_followup(';
  v_new text := 'app.capture_telegram_cbe_bank_v2_candidate_pre_leased_stage(';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank follow-up capture changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$copy_unleased_capture$;
alter function app.capture_telegram_cbe_bank_v2_candidate_pre_leased_stage(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_v2_candidate_pre_leased_stage(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.stage_telegram_cbe_bank_v2_leased_followup(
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
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_staged app.cbe_bank_v2_leased_followups%rowtype;
  v_player_id text;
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
    or p_v2_token_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='42501', message='CBE Bank v2 follow-up staging is unavailable.';
  end if;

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

  select * into v_staged from app.cbe_bank_v2_leased_followups staged
    where staged.origin_inbound_event_id=p_origin_inbound_event_id for share;
  if v_staged.origin_inbound_event_id is not null then
    select * into v_candidate from app.cbe_bank_deposit_candidates candidate
      where candidate.id=v_staged.candidate_id for share;
    select player.player_id into v_player_id from app.customer_platform_players player
      where player.id=v_candidate.player_account_id;
    if v_candidate.id is null or v_candidate.origin_identity_id<>v_identity.id
      or v_candidate.submitting_customer_id<>v_customer.id
      or v_candidate.reference_fingerprint<>p_reference_fingerprint
      or v_candidate.reference_masked<>p_reference_masked
      or v_player_id is distinct from p_player_id
      or v_staged.token_fingerprint<>p_v2_token_fingerprint then
      raise exception 'CBE Bank staged follow-up replay conflicts.';
    end if;
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    if v_disposition='none' and exists (select 1
      from app.cbe_bank_v2_leased_followup_outcomes outcome
      where outcome.origin_inbound_event_id=p_origin_inbound_event_id
        and outcome.disposition='owner_review') then
      v_disposition:='owner_review';
    end if;
    return query select v_candidate.id,'pending_lookup'::text,
      v_candidate.submitted_at,true,v_disposition;
    return;
  end if;

  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.reference_fingerprint=p_reference_fingerprint
      and candidate.payment_provider_id=(select provider.id from app.payment_providers provider
        where provider.code='cbe_bank')
    order by candidate.recorded_at,candidate.id limit 1 for share nowait;
  if v_candidate.id is null or v_candidate.origin_inbound_event_id=p_origin_inbound_event_id then
    raise exception using errcode='55P03', message='CBE Bank follow-up changed; retry.';
  end if;
  select player.player_id into v_player_id from app.customer_platform_players player
    join app.customers beneficiary on beneficiary.id=player.customer_id
      and beneficiary.status='active'
    where player.id=v_candidate.player_account_id and player.status='active'
    for share of player,beneficiary;
  if v_candidate.origin_identity_id<>v_identity.id
    or v_candidate.submitting_customer_id<>v_customer.id
    or v_player_id is distinct from p_player_id
    or v_candidate.reference_masked<>p_reference_masked then
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    if v_disposition='none' then
      v_disposition:=case when v_candidate.origin_identity_id=v_identity.id
        then 'same_account_pending' else 'other_account_pending' end;
    end if;
    return query select v_candidate.id,'already_used'::text,
      v_candidate.submitted_at,false,v_disposition;
    return;
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_candidate.id for update nowait;
  if v_job.candidate_id is null or v_job.status<>'leased'
    or v_job.lease_token is null
    or v_inbound.processed_at is not null
    or exists (select 1 from app.inbound_event_consumptions consumption
      where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
    raise exception using errcode='55P03', message='CBE Bank follow-up changed; retry.';
  end if;
  if exists (select 1 from app.cbe_bank_v2_leased_followups staged
      where staged.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_v2_source_tokens source
      where source.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_intent_openings opening
      where opening.candidate_id=v_candidate.id)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_candidate.payment_provider_id
        and evidence.canonical_reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_candidate.payment_provider_id
        and credit.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id=v_candidate.payment_provider_id
        and resolution.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id=v_candidate.payment_provider_id
        and owner_case.reference_fingerprint=p_reference_fingerprint)
    or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_candidate.id and delivery.notification_stage='final') then
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    if v_disposition='none' then
      v_disposition:=case when exists (select 1
        from app.cbe_bank_v2_leased_followups staged
        where staged.candidate_id=v_candidate.id)
        then 'same_account_pending' else 'owner_review' end;
    end if;
    return query select v_candidate.id,'already_used'::text,
      v_candidate.submitted_at,false,v_disposition;
    return;
  end if;

  if not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and control.cutover_at<=pg_catalog.clock_timestamp())
    or (select pg_catalog.count(*) from app.feature_switches feature
      where feature.feature_key in ('payment_verification','deposit_execution')
        and feature.mode='live')<>2 then
    raise exception 'CBE Bank financial route is stopped.';
  end if;
  perform app.require_owner_deposit_availability();
  perform app.require_owner_provider_deposit_enabled(v_candidate.payment_provider_id);
  if app.owner_payment_has_pause_history('cbe_bank',v_candidate.submitted_at,null) then
    return query select v_candidate.id,'already_used'::text,
      v_candidate.submitted_at,false,'owner_review'::text;
    return;
  end if;
  v_now:=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  update app.inbound_events inbound set processed_at=v_now,
    processing_error_code=null
    where inbound.id=p_origin_inbound_event_id and inbound.processed_at is null;
  if not found then raise exception 'The CBE Bank follow-up event was not consumed.'; end if;
  insert into app.cbe_bank_v2_leased_followups(
    origin_inbound_event_id,candidate_id,token_ciphertext,token_fingerprint)
    values(p_origin_inbound_event_id,v_candidate.id,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
  return query select v_candidate.id,'pending_lookup'::text,
    v_candidate.submitted_at,false,'none'::text;
end;
$$;
alter function app.stage_telegram_cbe_bank_v2_leased_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.stage_telegram_cbe_bank_v2_leased_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create or replace function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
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
begin
  if exists (select 1 from app.cbe_bank_v2_leased_followups staged
      where staged.origin_inbound_event_id=p_origin_inbound_event_id) then
    return query select * from app.stage_telegram_cbe_bank_v2_leased_followup(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
    return;
  end if;
  begin
    return query select * from app.capture_telegram_cbe_bank_v2_candidate_pre_leased_stage(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
    return;
  exception when sqlstate '55P03' then
    return query select * from app.stage_telegram_cbe_bank_v2_leased_followup(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint);
    return;
  end;
end;
$$;
alter function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_v2_candidate_with_followup(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Called only by the existing lookup claim function. One staged receipt is
-- promoted per poll after the PDF lease leaves `leased`; the worker then uses
-- the unchanged v2 claim and bank JSON reader. A successful PDF observation
-- wins, so the staged token is retained as audit but never activated.
create function app.promote_cbe_bank_v2_leased_followup()
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_staged app.cbe_bank_v2_leased_followups%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_global_enabled boolean;
  v_method_enabled boolean;
  v_rotation_pending boolean;
  v_feature_count integer;
  v_route_enabled boolean;
  v_resume_hold boolean;
  v_recover_expired_lease boolean;
  v_now timestamptz;
begin
  if session_user not in ('postgres','fetanagent_cbe_bank_lookup_runtime') then
    raise exception using errcode='42501', message='CBE Bank staged promotion is unavailable.';
  end if;
  select staged.* into v_staged from app.cbe_bank_v2_leased_followups staged
    join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id=staged.candidate_id
    where (lookup.status<>'leased'
      or lookup.lease_expires_at<=pg_catalog.clock_timestamp()) and not exists (
      select 1 from app.cbe_bank_v2_leased_followup_outcomes outcome
      where outcome.origin_inbound_event_id=staged.origin_inbound_event_id)
    order by staged.recorded_at,staged.origin_inbound_event_id
    limit 1 for update of staged skip locked;
  if v_staged.origin_inbound_event_id is null then return; end if;
  -- Owner and payment locks are tried in the same order as intake. A busy
  -- Owner decision or completion is left for the next 500-ms worker poll.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:routine-telebirr-processing',20261004)) then return; end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id=v_staged.candidate_id for share skip locked;
  if v_candidate.id is null then return; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:' || v_candidate.reference_fingerprint,20261223)) then return; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank_reference:' || v_candidate.reference_fingerprint,0)) then return; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:' || v_candidate.reference_fingerprint,20261021)) then return; end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_candidate.id for update skip locked;
  if v_job.candidate_id is null then return; end if;
  v_recover_expired_lease:=coalesce(v_job.status='leased'
    and v_job.lease_token is not null
    and v_job.lease_expires_at<=pg_catalog.clock_timestamp(),false);
  if v_job.status='leased' and not v_recover_expired_lease then return; end if;

  -- Once the PDF worker has recorded an observation, it remains the source of
  -- truth. Never insert a token that would relabel that PDF as v2 evidence.
  if v_job.status in ('verified','settled')
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_candidate.id) then
    insert into app.cbe_bank_v2_leased_followup_outcomes(
      origin_inbound_event_id,disposition)
      values(v_staged.origin_inbound_event_id,'pdf_observed');
    return;
  end if;

  -- A second inbound may have activated the same FT after the first PDF lease
  -- completed but before this promotion poll. Let that already-active source
  -- finish; no second token or one-use claim is created for the staged link.
  if exists (select 1 from app.cbe_bank_v2_source_tokens source
      where source.candidate_id=v_candidate.id) then
    insert into app.cbe_bank_v2_leased_followup_outcomes(
      origin_inbound_event_id,disposition)
      values(v_staged.origin_inbound_event_id,'source_already_active');
    return;
  end if;

  v_resume_hold:=v_job.status='held_review'
    and v_job.last_reason='source_unavailable'
    and exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_candidate.id and hold.reason_code='source_unavailable');
  if (v_job.status not in ('queued','retry_wait')
      and not v_resume_hold and not v_recover_expired_lease)
    or (not v_recover_expired_lease and
      (v_job.lease_token is not null or v_job.lease_expires_at is not null))
    or exists (select 1 from app.cbe_bank_v2_followup_events followup
      where followup.candidate_id=v_candidate.id)
    or (not v_resume_hold and exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_candidate.id))
    or exists (select 1 from app.cbe_bank_intent_openings opening
      where opening.candidate_id=v_candidate.id)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_candidate.payment_provider_id
        and evidence.canonical_reference_fingerprint=v_candidate.reference_fingerprint)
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
      where delivery.bank_candidate_id=v_candidate.id and delivery.notification_stage='final') then
    if v_job.status in ('queued','retry_wait') or v_recover_expired_lease then
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(v_candidate.id,'policy_unavailable')
        on conflict (candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status='held_review',
        lease_token=null,lease_expires_at=null,
        last_reason='policy_unavailable',updated_at=pg_catalog.clock_timestamp()
        where job.candidate_id=v_candidate.id;
    end if;
    insert into app.cbe_bank_v2_leased_followup_outcomes(
      origin_inbound_event_id,disposition)
      values(v_staged.origin_inbound_event_id,'owner_review');
    return;
  end if;

  -- Hold Owner control rows through the final pause-history check and queue
  -- update. Off/On cannot race through this transaction and free an old job.
  select control.enabled into v_global_enabled
    from app.owner_deposit_availability control
    where control.singleton for share skip locked;
  if not found then return; end if;
  select control.enabled,control.receiver_rotation_pending
    into v_method_enabled,v_rotation_pending
    from app.owner_provider_deposit_controls control
    where control.provider_code='cbe_bank' for share skip locked;
  if not found then return; end if;
  select control.enabled and control.cutover_at<=pg_catalog.clock_timestamp()
    into v_route_enabled from app.cbe_bank_route_control control
    where control.singleton for share skip locked;
  if not found then return; end if;
  select pg_catalog.count(*) into v_feature_count from app.feature_switches feature
    where feature.feature_key in ('payment_verification','deposit_execution')
      and feature.mode='live';
  v_now:=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  if v_global_enabled is distinct from true
    or v_method_enabled is distinct from true
    or (v_rotation_pending and
      app.owner_provider_deposit_readiness('cbe_bank')<>'ready')
    or v_route_enabled is distinct from true
    or v_feature_count<>2 then
    -- A transient switch is not a terminal Owner decision. Keep this staged
    -- source pending; both claim procedures exclude the old PDF job meanwhile.
    return;
  end if;
  if v_now>=v_candidate.submitted_at+interval '1 hour'
    or app.owner_payment_has_pause_history('cbe_bank',v_candidate.submitted_at,null) then
    if v_job.status in ('queued','retry_wait') or v_recover_expired_lease then
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(v_candidate.id,case when
          app.owner_payment_has_pause_history('cbe_bank',v_candidate.submitted_at,null)
          then 'owner_pause' else 'policy_unavailable' end)
        on conflict (candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status='held_review',
        lease_token=null,lease_expires_at=null,
        last_reason=case when
          app.owner_payment_has_pause_history('cbe_bank',v_candidate.submitted_at,null)
          then 'owner_pause' else 'policy_unavailable' end,
        updated_at=v_now where job.candidate_id=v_candidate.id;
    end if;
    insert into app.cbe_bank_v2_leased_followup_outcomes(
      origin_inbound_event_id,disposition)
      values(v_staged.origin_inbound_event_id,'owner_review');
    return;
  end if;
  insert into app.cbe_bank_v2_source_tokens(
    candidate_id,token_ciphertext,token_fingerprint)
    values(v_candidate.id,v_staged.token_ciphertext,v_staged.token_fingerprint);
  insert into app.cbe_bank_v2_followup_events(
    origin_inbound_event_id,candidate_id,token_fingerprint)
    values(v_staged.origin_inbound_event_id,v_candidate.id,v_staged.token_fingerprint);
  update app.cbe_bank_lookup_jobs job set status='queued',run_after=v_now,
    lease_token=null,lease_expires_at=null,attempt_count=0,
    last_reason=null,updated_at=v_now
    where job.candidate_id=v_candidate.id
      and (job.status in ('queued','retry_wait')
        or (v_recover_expired_lease and job.status='leased'
          and job.lease_expires_at<=v_now)
        or (v_resume_hold and job.status='held_review'
          and job.last_reason='source_unavailable'));
  if not found then raise exception 'The CBE Bank staged lookup changed.'; end if;
  insert into app.cbe_bank_v2_leased_followup_outcomes(
    origin_inbound_event_id,disposition)
    values(v_staged.origin_inbound_event_id,'promoted');
end;
$$;
alter function app.promote_cbe_bank_v2_leased_followup() owner to postgres;
revoke all on function app.promote_cbe_bank_v2_leased_followup()
  from public,anon,authenticated,service_role,
    fetanagent_cbe_bank_lookup,fetanagent_cbe_bank_lookup_runtime;

do $v2_claim_stage_promotion$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job_v2()'::pg_catalog.regprocedure);
  v_old text:='  select job.* into v_job from app.cbe_bank_lookup_jobs job';
  v_new text:=$replacement$  perform app.promote_cbe_bank_v2_leased_followup();
  v_now := pg_catalog.clock_timestamp();
  select job.* into v_job from app.cbe_bank_lookup_jobs job$replacement$;
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank v2 lookup claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$v2_claim_stage_promotion$;

-- The old PDF worker must finish its existing lease, but it must not re-lease
-- the job while a staged v2 source waits for promotion. The new worker also
-- skips unresolved staging if promotion yielded to an Owner or job lock.
do $legacy_claim_stage_exclusion$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job()'::pg_catalog.regprocedure);
  v_old text:='      and job.attempt_count < 20';
  v_new text:=$replacement$      and job.attempt_count < 20
      and not exists (select 1 from app.cbe_bank_v2_leased_followups staged
        where staged.candidate_id=job.candidate_id)$replacement$;
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank PDF lookup claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$legacy_claim_stage_exclusion$;

do $v2_claim_stage_exclusion$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job_v2()'::pg_catalog.regprocedure);
  v_old text:='      and job.attempt_count < 20';
  v_new text:=$replacement$      and job.attempt_count < 20
      and not exists (select 1 from app.cbe_bank_v2_leased_followups staged
        where staged.candidate_id=job.candidate_id
          and not exists (select 1 from app.cbe_bank_v2_leased_followup_outcomes outcome
            where outcome.origin_inbound_event_id=staged.origin_inbound_event_id
              and outcome.disposition in ('promoted','source_already_active')))$replacement$;
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank v2 lookup claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$v2_claim_stage_exclusion$;

commit;
