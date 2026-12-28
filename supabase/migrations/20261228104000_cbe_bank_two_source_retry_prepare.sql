-- Prepare a two-read CBE Bank technical fallback without changing the live route.
-- Activation and runtime grants are separate so older workers can drain first.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_two_source_retry_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  enabled_at timestamptz
);
insert into app.cbe_bank_two_source_retry_control(singleton,enabled)
  values(true,false);
alter table app.cbe_bank_two_source_retry_control owner to postgres;
alter table app.cbe_bank_two_source_retry_control enable row level security;
alter table app.cbe_bank_two_source_retry_control force row level security;
revoke all on app.cbe_bank_two_source_retry_control
  from public,anon,authenticated,service_role;

alter table app.cbe_bank_lookup_jobs
  add column source_kind text not null default 'pdf'
    check (source_kind in ('pdf','v2')),
  add column technical_failures smallint not null default 0
    check (technical_failures between 0 and 2),
  add column pdf_exhausted boolean not null default false,
  add column v2_exhausted boolean not null default false;
update app.cbe_bank_lookup_jobs job set source_kind='v2'
  where exists (select 1 from app.cbe_bank_v2_source_tokens source
    where source.candidate_id=job.candidate_id);
update app.cbe_bank_lookup_jobs job
  set pdf_exhausted=job.source_kind='pdf',
      v2_exhausted=job.source_kind='v2'
  where job.status='held_review' and job.last_reason='source_unavailable'
    and exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=job.candidate_id
        and hold.reason_code='source_unavailable');

-- The token remains immutable. This trigger only selects the active reader.
create function app.select_cbe_bank_v2_lookup_source()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  update app.cbe_bank_lookup_jobs job set source_kind='v2',
    technical_failures=0,v2_exhausted=false
    where job.candidate_id=new.candidate_id;
  return new;
end;
$$;
alter function app.select_cbe_bank_v2_lookup_source() owner to postgres;
revoke all on function app.select_cbe_bank_v2_lookup_source()
  from public,anon,authenticated,service_role;
create trigger cbe_bank_v2_token_select_source
after insert on app.cbe_bank_v2_source_tokens for each row
execute function app.select_cbe_bank_v2_lookup_source();

-- Each explicit retry is an audit fact, not a second payment candidate.
create table app.cbe_bank_explicit_source_retries (
  origin_inbound_event_id uuid primary key references app.inbound_events(id)
    on delete restrict,
  candidate_id uuid not null references app.cbe_bank_deposit_candidates(id)
    on delete restrict,
  source_kind text not null check (source_kind in ('pdf','v2')),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index cbe_bank_explicit_source_retries_candidate_idx
  on app.cbe_bank_explicit_source_retries(candidate_id,recorded_at);
create trigger cbe_bank_explicit_source_retries_immutable
before update or delete on app.cbe_bank_explicit_source_retries for each row
execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_explicit_source_retries owner to postgres;
alter table app.cbe_bank_explicit_source_retries enable row level security;
alter table app.cbe_bank_explicit_source_retries force row level security;
revoke all on app.cbe_bank_explicit_source_retries
  from public,anon,authenticated,service_role;

-- An unavailable opaque v2 URL has no proven FT. Keep only an HMAC digest,
-- identity, and Player for a short support-message correlation window.
create table app.cbe_bank_v2_unavailable_sessions (
  origin_inbound_event_id uuid primary key references app.inbound_events(id)
    on delete restrict,
  origin_identity_id uuid not null references app.customer_identities(id)
    on delete restrict,
  player_account_id uuid not null references app.customer_platform_players(id)
    on delete restrict,
  token_fingerprint text not null check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  claimed_reference_fingerprint text check (claimed_reference_fingerprint is null
    or claimed_reference_fingerprint ~ '^[0-9a-f]{64}$'),
  candidate_id uuid references app.cbe_bank_deposit_candidates(id)
    on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  check (expires_at > recorded_at and expires_at <= recorded_at + interval '10 minutes')
);
create index cbe_bank_v2_unavailable_sessions_match_idx
  on app.cbe_bank_v2_unavailable_sessions(origin_identity_id,player_account_id,expires_at)
  where candidate_id is null;
alter table app.cbe_bank_v2_unavailable_sessions owner to postgres;
alter table app.cbe_bank_v2_unavailable_sessions enable row level security;
alter table app.cbe_bank_v2_unavailable_sessions force row level security;
revoke all on app.cbe_bank_v2_unavailable_sessions
  from public,anon,authenticated,service_role;

create function app.record_telegram_cbe_bank_v2_unavailable_session(
  p_origin_inbound_event_id uuid,p_player_id text,
  p_token_fingerprint text,p_claimed_reference_fingerprint text
)
returns table(recorded boolean,support_required boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_inbound app.inbound_events%rowtype;
  v_identity app.customer_identities%rowtype;
  v_player app.customer_platform_players%rowtype;
  v_prior app.cbe_bank_v2_unavailable_sessions%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_count integer;
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_prompt text;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_origin_inbound_event_id is null or p_player_id is null
    or p_player_id<>pg_catalog.btrim(p_player_id)
    or pg_catalog.char_length(p_player_id) not between 1 and 64
    or p_token_fingerprint is null
    or p_token_fingerprint !~ '^[0-9a-f]{64}$'
    or (p_claimed_reference_fingerprint is not null
      and p_claimed_reference_fingerprint !~ '^[0-9a-f]{64}$')
    or not exists (select 1 from app.cbe_bank_two_source_retry_control control
      where control.singleton and control.enabled) then
    raise exception using errcode='42501',
      message='CBE Bank v2 technical session is unavailable.';
  end if;
  select * into v_inbound from app.inbound_events inbound
    where inbound.id=p_origin_inbound_event_id and inbound.channel='telegram';
  select * into v_identity from app.customer_identities identity
    where identity.id=v_inbound.customer_identity_id
      and identity.identity_kind='telegram' and identity.status='active';
  select * into v_player from app.customer_platform_players player
    where player.customer_id=v_identity.customer_id
      and player.player_id=p_player_id and player.status='active';
  if v_inbound.id is null or v_identity.id is null or v_player.id is null
    or not exists (select 1 from app.telegram_identities telegram_identity
      where telegram_identity.customer_identity_id=v_identity.id
        and telegram_identity.private_chat_id=telegram_identity.telegram_user_id)
    or not exists (select 1 from app.bot_conversations conversation
      where conversation.telegram_identity_id=v_identity.id) then
    raise exception 'The CBE Bank v2 session identity is unavailable.';
  end if;
  select * into v_prior from app.cbe_bank_v2_unavailable_sessions session
    where session.origin_inbound_event_id=p_origin_inbound_event_id for share;
  if v_prior.origin_inbound_event_id is not null then
    if v_prior.origin_identity_id<>v_identity.id
      or v_prior.player_account_id<>v_player.id
      or v_prior.token_fingerprint<>p_token_fingerprint
      or v_prior.claimed_reference_fingerprint is distinct from
        p_claimed_reference_fingerprint then
      raise exception 'CBE Bank v2 session replay conflicts.';
    end if;
    return query select true,
      coalesce(v_prior.candidate_id is not null and exists (
        select 1 from app.cbe_bank_lookup_jobs job
        where job.candidate_id=v_prior.candidate_id
          and job.status='held_review' and job.last_reason='source_unavailable'
          and job.pdf_exhausted and job.v2_exhausted
          and not exists (select 1 from app.owner_cbe_bank_unavailable_resolutions decision
            where decision.candidate_id=job.candidate_id)
          and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
            where delivery.bank_candidate_id=job.candidate_id
              and delivery.notification_stage='final')),false);
    return;
  end if;
  insert into app.cbe_bank_v2_unavailable_sessions(
    origin_inbound_event_id,origin_identity_id,player_account_id,
    token_fingerprint,claimed_reference_fingerprint,recorded_at,expires_at)
    values(p_origin_inbound_event_id,v_identity.id,v_player.id,
      p_token_fingerprint,p_claimed_reference_fingerprint,v_now,
      v_now+interval '10 minutes');
  -- A token cannot prove its FT while CBE is down. Binding below affects only
  -- the customer support prompt. Ambiguous chats wait for an explicit FT.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:routine-telebirr-processing',20261004)) then
    return query select true,false; return;
  end if;
  select pg_catalog.count(*) into v_count
    from app.cbe_bank_deposit_candidates candidate
    join app.cbe_bank_lookup_jobs job on job.candidate_id=candidate.id
    where candidate.origin_identity_id=v_identity.id
      and candidate.player_account_id=v_player.id
      and candidate.submitted_at>=v_now-
        (case when p_claimed_reference_fingerprint is null
          then interval '10 minutes' else interval '1 hour' end)
      and (p_claimed_reference_fingerprint is null
        or candidate.reference_fingerprint=p_claimed_reference_fingerprint)
      and job.status='held_review' and job.last_reason='source_unavailable'
      and job.source_kind='pdf' and job.pdf_exhausted
      and not job.v2_exhausted
      and not exists (select 1 from app.cbe_bank_receipt_observations observation
        where observation.candidate_id=candidate.id)
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id=candidate.id)
      and not exists (select 1 from app.cbe_bank_intent_openings opening
        where opening.candidate_id=candidate.id)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=candidate.payment_provider_id
          and credit.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions decision
        where decision.payment_provider_id=candidate.payment_provider_id
          and decision.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions decision
        where decision.payment_provider_id=candidate.payment_provider_id
          and decision.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_unavailable_resolutions decision
        where decision.candidate_id=candidate.id)
      and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id=candidate.id
          and delivery.notification_stage='final');
  if v_count<>1 then return query select true,false; return; end if;
  select candidate.* into v_candidate from app.cbe_bank_deposit_candidates candidate
    join app.cbe_bank_lookup_jobs job on job.candidate_id=candidate.id
    where candidate.origin_identity_id=v_identity.id
      and candidate.player_account_id=v_player.id
      and candidate.submitted_at>=v_now-
        (case when p_claimed_reference_fingerprint is null
          then interval '10 minutes' else interval '1 hour' end)
      and (p_claimed_reference_fingerprint is null
        or candidate.reference_fingerprint=p_claimed_reference_fingerprint)
      and job.status='held_review' and job.last_reason='source_unavailable'
      and job.source_kind='pdf' and job.pdf_exhausted and not job.v2_exhausted
    for share of candidate;
  if v_candidate.id is null then return query select true,false; return; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:'||v_candidate.reference_fingerprint,20261223))
    or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank_reference:'||v_candidate.reference_fingerprint,0))
    or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:'||v_candidate.reference_fingerprint,20261021)) then
    return query select true,false; return;
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_candidate.id for update skip locked;
  if v_job.candidate_id is null or v_job.status<>'held_review'
    or v_job.last_reason<>'source_unavailable' or not v_job.pdf_exhausted
    or v_job.v2_exhausted
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions decision
      where decision.candidate_id=v_candidate.id)
    or exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_candidate.payment_provider_id
        and credit.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_intent_openings opening
      where opening.candidate_id=v_candidate.id)
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_candidate.payment_provider_id
        and evidence.canonical_reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions decision
      where decision.payment_provider_id=v_candidate.payment_provider_id
        and decision.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions decision
      where decision.payment_provider_id=v_candidate.payment_provider_id
        and decision.reference_fingerprint=v_candidate.reference_fingerprint)
    or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_candidate.id
        and delivery.notification_stage='final') then
    return query select true,false; return;
  end if;
  update app.cbe_bank_v2_unavailable_sessions session
    set candidate_id=v_candidate.id
    where session.origin_inbound_event_id=p_origin_inbound_event_id;
  update app.cbe_bank_lookup_jobs job set v2_exhausted=true,
    updated_at=v_now where job.candidate_id=v_candidate.id;
  v_prompt:=app.enqueue_cbe_bank_technical_prompt(v_candidate.id);
  return query select true,v_prompt='cbe_bank_support_unavailable';
end;
$$;
alter function app.record_telegram_cbe_bank_v2_unavailable_session(
  uuid,text,text,text) owner to postgres;
revoke all on function app.record_telegram_cbe_bank_v2_unavailable_session(
  uuid,text,text,text) from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.bind_cbe_bank_v2_unavailable_session(p_candidate_id uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_session app.cbe_bank_v2_unavailable_sessions%rowtype;
  v_count integer;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',
      message='CBE Bank v2 session binding is unavailable.';
  end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id=p_candidate_id for share;
  if v_candidate.id is null then return false; end if;
  select pg_catalog.count(*) into v_count
    from app.cbe_bank_v2_unavailable_sessions session
    where session.origin_identity_id=v_candidate.origin_identity_id
      and session.player_account_id=v_candidate.player_account_id
      and session.candidate_id is null and session.expires_at>v_now
      and (session.claimed_reference_fingerprint is null
        or session.claimed_reference_fingerprint=v_candidate.reference_fingerprint);
  if v_count<>1 then return false; end if;
  select * into v_session from app.cbe_bank_v2_unavailable_sessions session
    where session.origin_identity_id=v_candidate.origin_identity_id
      and session.player_account_id=v_candidate.player_account_id
      and session.candidate_id is null and session.expires_at>v_now
      and (session.claimed_reference_fingerprint is null
        or session.claimed_reference_fingerprint=v_candidate.reference_fingerprint)
    for update skip locked;
  if v_session.origin_inbound_event_id is null then return false; end if;
  update app.cbe_bank_lookup_jobs job set v2_exhausted=true,
    updated_at=v_now where job.candidate_id=v_candidate.id
      and job.status in ('queued','retry_wait','held_review')
      and not exists (select 1 from app.cbe_bank_receipt_observations observation
        where observation.candidate_id=v_candidate.id)
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id=v_candidate.id);
  if not found then return false; end if;
  update app.cbe_bank_v2_unavailable_sessions session
    set candidate_id=v_candidate.id
    where session.origin_inbound_event_id=v_session.origin_inbound_event_id
      and session.candidate_id is null;
  return found;
end;
$$;
alter function app.bind_cbe_bank_v2_unavailable_session(uuid) owner to postgres;
revoke all on function app.bind_cbe_bank_v2_unavailable_session(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Returns no row when this FT has not been submitted, so the public wrapper
-- delegates new-candidate creation to the unchanged intake. Existing FTs are
-- never inserted a second time merely to request another bank read.
create function app.resume_telegram_cbe_bank_unavailable_candidate(
  p_origin_inbound_event_id uuid,p_player_id text,
  p_reference_fingerprint text,p_reference_masked text,
  p_source_kind text,p_v2_token_fingerprint text
)
returns table(candidate_id uuid,proof_status text,submitted_at timestamptz,
  request_replayed boolean,duplicate_state text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_inbound app.inbound_events%rowtype;
  v_identity app.customer_identities%rowtype;
  v_player app.customer_platform_players%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_source app.cbe_bank_v2_source_tokens%rowtype;
  v_prior app.cbe_bank_explicit_source_retries%rowtype;
  v_disposition text;
  v_now timestamptz;
  v_can_retry boolean;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_origin_inbound_event_id is null or p_player_id is null
    or p_reference_fingerprint is null
    or p_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or p_reference_masked is null
    or p_reference_masked !~ '^\*{3}[A-Z0-9]{4}$'
    or p_source_kind not in ('pdf','v2')
    or (p_source_kind='v2' and (p_v2_token_fingerprint is null
      or p_v2_token_fingerprint !~ '^[0-9a-f]{64}$')) then
    raise exception using errcode='42501',
      message='CBE Bank explicit source retry is unavailable.';
  end if;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.reference_fingerprint=p_reference_fingerprint
      and candidate.payment_provider_id=(select provider.id
        from app.payment_providers provider where provider.code='cbe_bank')
    order by candidate.recorded_at,candidate.id limit 1;
  if v_candidate.id is null then return; end if;
  -- A first v2 link for an FT-only candidate has its own staged-follow-up
  -- protocol, including an active PDF lease. Never bypass that protocol.
  if p_source_kind='v2' and not exists (
    select 1 from app.cbe_bank_v2_source_tokens source
      where source.candidate_id=v_candidate.id) then return; end if;
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:routine-telebirr-processing',20261004))
    or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:'||p_reference_fingerprint,20261223))
    or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank_reference:'||p_reference_fingerprint,0))
    or not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'cbe_bank:'||p_reference_fingerprint,20261021)) then
    raise exception using errcode='55P03',message='CBE Bank retry is busy; retry.';
  end if;
  select * into v_inbound from app.inbound_events inbound
    where inbound.id=p_origin_inbound_event_id and inbound.channel='telegram'
    for update nowait;
  select * into v_identity from app.customer_identities identity
    where identity.id=v_inbound.customer_identity_id
      and identity.identity_kind='telegram' and identity.status='active'
    for share;
  select * into v_player from app.customer_platform_players player
    where player.id=v_candidate.player_account_id
      and player.customer_id=v_identity.customer_id
      and player.player_id=p_player_id and player.status='active' for share;
  if v_inbound.id is null or v_identity.id is null or v_player.id is null
    or v_candidate.origin_identity_id<>v_identity.id
    or v_candidate.submitting_customer_id<>v_identity.customer_id
    or v_candidate.reference_masked<>p_reference_masked
    or not exists (select 1 from app.telegram_identities telegram_identity
      where telegram_identity.customer_identity_id=v_identity.id
        and telegram_identity.private_chat_id=telegram_identity.telegram_user_id)
    or not exists (select 1 from app.bot_conversations conversation
      where conversation.telegram_identity_id=v_identity.id) then
    raise exception 'The CBE Bank retry identity is unavailable.';
  end if;
  select * into v_prior from app.cbe_bank_explicit_source_retries retry
    where retry.origin_inbound_event_id=p_origin_inbound_event_id;
  if v_prior.origin_inbound_event_id is not null then
    if v_prior.candidate_id<>v_candidate.id
      or v_prior.source_kind<>p_source_kind then
      raise exception 'CBE Bank retry replay conflicts.';
    end if;
    return query select v_candidate.id,'pending_lookup'::text,
      v_candidate.submitted_at,true,app.cbe_bank_duplicate_state(v_candidate.id);
    return;
  end if;
  if v_inbound.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
      where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
    raise exception 'The CBE Bank retry event is already consumed.';
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=v_candidate.id for update nowait;
  select * into v_source from app.cbe_bank_v2_source_tokens source
    where source.candidate_id=v_candidate.id for share;
  v_now:=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  v_can_retry:=coalesce(v_job.status='held_review'
    and v_job.last_reason='source_unavailable'
    and (v_job.technical_failures=2 or v_candidate.submitted_at<
      (select control.enabled_at from app.cbe_bank_two_source_retry_control control
        where control.singleton and control.enabled))
    and ((p_source_kind='pdf'
        and (v_job.pdf_exhausted or v_job.v2_exhausted))
      or (p_source_kind='v2' and v_job.v2_exhausted
        and v_source.token_fingerprint=p_v2_token_fingerprint))
    and v_job.lease_token is null and v_job.lease_expires_at is null
    and exists (select 1 from app.cbe_bank_two_source_retry_control control
      where control.singleton and control.enabled)
    and v_now<v_candidate.submitted_at+interval '1 hour'
    and exists (select 1 from app.cbe_bank_review_holds hold
      where hold.candidate_id=v_candidate.id
        and hold.reason_code='source_unavailable')
    and not exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=v_candidate.id)
    and not exists (select 1 from app.cbe_bank_intent_openings opening
      where opening.candidate_id=v_candidate.id)
    and not exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_candidate.payment_provider_id
        and evidence.canonical_reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
      where credit.payment_provider_id=v_candidate.payment_provider_id
        and credit.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions decision
      where decision.payment_provider_id=v_candidate.payment_provider_id
        and decision.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.owner_cbe_bank_stale_resolutions decision
      where decision.payment_provider_id=v_candidate.payment_provider_id
        and decision.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.owner_cbe_bank_unavailable_resolutions decision
      where decision.payment_provider_id=v_candidate.payment_provider_id
        and decision.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id=v_candidate.payment_provider_id
        and owner_case.reference_fingerprint=p_reference_fingerprint)
    and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=v_candidate.id
        and delivery.notification_stage='final')
    and not app.owner_payment_has_pause_history(
      'cbe_bank',v_candidate.submitted_at,null),false);
  if v_can_retry then
    -- Control rows are locked through the queue update. An Off/On pair cannot
    -- make an old customer proof eligible while this transaction is running.
    perform app.require_owner_deposit_availability();
    perform app.require_owner_provider_deposit_enabled(v_candidate.payment_provider_id);
    if not exists (select 1 from app.cbe_bank_route_control control
      where control.singleton and control.enabled
        and control.cutover_at<=v_now)
      or (select pg_catalog.count(*) from app.feature_switches feature
        where feature.feature_key in ('payment_verification','deposit_execution')
          and feature.mode='live')<>2
      or app.owner_payment_has_pause_history(
        'cbe_bank',v_candidate.submitted_at,null) then
      v_can_retry:=false;
    end if;
  end if;
  update app.inbound_events inbound set processed_at=v_now,
    processing_error_code=null
    where inbound.id=p_origin_inbound_event_id and inbound.processed_at is null;
  if not found then raise exception 'The CBE Bank retry event changed.'; end if;
  if not v_can_retry then
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    if v_disposition='none' and v_job.status='held_review'
      and v_job.last_reason='source_unavailable' then
      v_disposition:='owner_review';
    end if;
    return query select v_candidate.id,'pending_lookup'::text,
      v_candidate.submitted_at,false,v_disposition;
    return;
  end if;
  insert into app.cbe_bank_explicit_source_retries(
    origin_inbound_event_id,candidate_id,source_kind)
    values(p_origin_inbound_event_id,v_candidate.id,p_source_kind);
  update app.cbe_bank_lookup_jobs job set status='queued',run_after=v_now,
    lease_token=null,lease_expires_at=null,attempt_count=0,
    technical_failures=0,source_kind=p_source_kind,
    pdf_exhausted=case when p_source_kind='pdf' then false
      else job.pdf_exhausted end,
    v2_exhausted=case when p_source_kind='v2' then false
      else job.v2_exhausted end,
    last_reason=null,updated_at=v_now
    where job.candidate_id=v_candidate.id and job.status='held_review'
      and job.last_reason='source_unavailable';
  if not found then raise exception 'The CBE Bank retry job changed.'; end if;
  if p_source_kind='pdf' then
    perform app.bind_cbe_bank_v2_unavailable_session(v_candidate.id);
  end if;
  return query select v_candidate.id,'pending_lookup'::text,
    v_candidate.submitted_at,false,'none'::text;
end;
$$;
alter function app.resume_telegram_cbe_bank_unavailable_candidate(
  uuid,text,text,text,text,text) owner to postgres;
revoke all on function app.resume_telegram_cbe_bank_unavailable_candidate(
  uuid,text,text,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
  p_origin_inbound_event_id uuid,p_player_id text,
  p_reference_ciphertext text,p_reference_fingerprint text,
  p_reference_masked text,p_reference_key_version smallint,
  p_reference_profile_version smallint,p_semantic_input_hmac text
)
returns table(candidate_id uuid,proof_status text,submitted_at timestamptz,
  request_replayed boolean,duplicate_state text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_result record;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or not exists (select 1 from app.cbe_bank_two_source_retry_control control
      where control.singleton and control.enabled) then
    raise exception using errcode='42501',
      message='CBE Bank explicit retry capture is unavailable.';
  end if;
  select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(
    p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,
    p_reference_masked,'pdf',null);
  if found then
    return query select v_result.candidate_id,v_result.proof_status,
      v_result.submitted_at,v_result.request_replayed,v_result.duplicate_state;
    return;
  end if;
  select * into v_result from app.capture_telegram_cbe_bank_candidate(
    p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
    p_reference_fingerprint,p_reference_masked,p_reference_key_version,
    p_reference_profile_version,p_semantic_input_hmac);
  if v_result.candidate_id is not null and not v_result.request_replayed
    and v_result.proof_status='pending_lookup'
    and v_result.duplicate_state='none' then
    perform app.bind_cbe_bank_v2_unavailable_session(v_result.candidate_id);
  end if;
  return query select v_result.candidate_id,v_result.proof_status,
    v_result.submitted_at,v_result.request_replayed,v_result.duplicate_state;
end;
$$;
alter function app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
  uuid,text,text,text,text,smallint,smallint,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
  uuid,text,text,text,text,smallint,smallint,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
  p_origin_inbound_event_id uuid,p_player_id text,
  p_reference_ciphertext text,p_reference_fingerprint text,
  p_reference_masked text,p_reference_key_version smallint,
  p_reference_profile_version smallint,p_semantic_input_hmac text,
  p_v2_token_ciphertext text,p_v2_token_fingerprint text
)
returns table(candidate_id uuid,proof_status text,submitted_at timestamptz,
  request_replayed boolean,duplicate_state text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_result record;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or not exists (select 1 from app.cbe_bank_two_source_retry_control control
      where control.singleton and control.enabled) then
    raise exception using errcode='42501',
      message='CBE Bank v2 explicit retry capture is unavailable.';
  end if;
  select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(
    p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,
    p_reference_masked,'v2',p_v2_token_fingerprint);
  if found then
    return query select v_result.candidate_id,v_result.proof_status,
      v_result.submitted_at,v_result.request_replayed,v_result.duplicate_state;
    return;
  end if;
  return query select captured.candidate_id,captured.proof_status,
    captured.submitted_at,captured.request_replayed,captured.duplicate_state
    from app.capture_telegram_cbe_bank_v2_candidate_with_followup(
      p_origin_inbound_event_id,p_player_id,p_reference_ciphertext,
      p_reference_fingerprint,p_reference_masked,p_reference_key_version,
      p_reference_profile_version,p_semantic_input_hmac,
      p_v2_token_ciphertext,p_v2_token_fingerprint) captured;
end;
$$;
alter function app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
  uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
  uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

-- A v3 claim leaves the old signature intact while carrying the source selector.
-- The PDF path masks a historical v2 token so a later FT retry cannot be read
-- as the wrong bank source. The old worker must drain before granting this route.
create function app.claim_cbe_bank_lookup_job_v3()
returns table (
  candidate_id uuid, lease_token uuid, reference_ciphertext text,
  reference_fingerprint text, reference_masked text, receiver_revisions jsonb,
  v2_token_ciphertext text, v2_token_fingerprint text, source_kind text
)
language sql security definer set search_path=pg_catalog,pg_temp as $$
  select claimed.candidate_id,claimed.lease_token,claimed.reference_ciphertext,
    claimed.reference_fingerprint,claimed.reference_masked,
    claimed.receiver_revisions,
    case when job.source_kind='v2' then claimed.v2_token_ciphertext
      else null end,
    case when job.source_kind='v2' then claimed.v2_token_fingerprint
      else null end,
    job.source_kind
  from app.claim_cbe_bank_lookup_job_v2() claimed
  join app.cbe_bank_lookup_jobs job on job.candidate_id=claimed.candidate_id;
$$;
alter function app.claim_cbe_bank_lookup_job_v3() owner to postgres;
revoke all on function app.claim_cbe_bank_lookup_job_v3()
  from public,anon,authenticated,service_role,
    fetanagent_cbe_bank_lookup,fetanagent_cbe_bank_lookup_runtime;

-- Customer prompts use their own stages. A source outage is not a final
-- rejection, so an Owner decision or a later valid source can still finish.
alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_stage_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_stage_check check (notification_stage in (
    'checking','waiting','old_pending','final','manual_final',
    'manual_correction','cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
    'cbe_bank_support_unavailable'));
alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_code_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_code_check check (outcome_code in (
    'checking','verified_waiting','credited','rejected','not_credited',
    'not_verified','already_used','wrong_receiver','invalid_reference',
    'manual_review','unrelated_receipt','held_review','older_pending',
    'old_rejected','cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
    'cbe_bank_support_unavailable'));
alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_stage_code_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_stage_code_check check (
    (notification_stage='checking' and outcome_code='checking')
    or (notification_stage='waiting' and outcome_code='verified_waiting')
    or (notification_stage='old_pending' and outcome_code='older_pending')
    or (notification_stage='manual_final' and outcome_code in ('credited','rejected'))
    or (notification_stage='manual_correction' and outcome_code='credited')
    or (notification_stage in ('cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable') and outcome_code=notification_stage)
    or (notification_stage='final' and outcome_code not in (
      'checking','verified_waiting','older_pending',
      'cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable'))
  );

create function app.enqueue_cbe_bank_technical_prompt(p_candidate_id uuid)
returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_stage text;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_cbe_bank_lookup_runtime',
      'fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',
      message='CBE Bank technical notification is unavailable.';
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id=p_candidate_id for share;
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id=p_candidate_id for share;
  if v_candidate.id is null or v_job.status<>'held_review'
    or v_job.last_reason<>'source_unavailable'
    or not (v_job.pdf_exhausted or v_job.v2_exhausted)
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      where observation.candidate_id=p_candidate_id)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id=p_candidate_id)
    or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
      where delivery.bank_candidate_id=p_candidate_id
        and delivery.notification_stage='final')
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.candidate_id=p_candidate_id) then
    return null;
  end if;
  v_stage:=case when v_job.pdf_exhausted and v_job.v2_exhausted
    then 'cbe_bank_support_unavailable'
    when v_job.source_kind='pdf' then 'cbe_bank_pdf_alternate'
    else 'cbe_bank_v2_alternate' end;
  insert into app.telegram_deposit_outcome_deliveries(
    bank_candidate_id,notification_stage,private_chat_id,reference_masked,
    outcome_code,amount_minor,next_attempt_at,created_at,updated_at)
  select v_candidate.id,v_stage,telegram_identity.private_chat_id,
    v_candidate.reference_masked,v_stage,null,v_now,v_now,v_now
  from app.telegram_identities telegram_identity
  join app.inbound_events inbound_event
    on inbound_event.id=v_candidate.origin_inbound_event_id
    and inbound_event.customer_identity_id=telegram_identity.customer_identity_id
    and inbound_event.channel='telegram'
  where telegram_identity.customer_identity_id=v_candidate.origin_identity_id
    and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
  on conflict (bank_candidate_id,notification_stage) do nothing;
  return v_stage;
end;
$$;
alter function app.enqueue_cbe_bank_technical_prompt(uuid) owner to postgres;
revoke all on function app.enqueue_cbe_bank_technical_prompt(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_cbe_bank_lookup,fetanagent_cbe_bank_lookup_runtime,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

-- The existing lease/fence and 404 path remain unchanged. Only completed
-- transient bank failures consume this budget; claiming or losing a lease does
-- not. Five seconds separates the two reads, then the source stops.
do $two_completed_unavailable_reads$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old text:='    if v_job.attempt_count < 20';
  v_new text:=$replacement$    if p_result_kind='unavailable'
      and exists (select 1 from app.cbe_bank_two_source_retry_control control
        where control.singleton and control.enabled
          and (v_candidate.submitted_at>=control.enabled_at
            or exists (select 1 from app.cbe_bank_explicit_source_retries retry
              where retry.candidate_id=p_candidate_id
                and retry.recorded_at>=control.enabled_at))) then
      update app.cbe_bank_lookup_jobs job
        set technical_failures=least(2,job.technical_failures+1),
          updated_at=v_now
        where job.candidate_id=p_candidate_id
        returning * into v_job;
      if v_job.technical_failures<2 then
        update app.cbe_bank_lookup_jobs job set status='retry_wait',
          lease_token=null,lease_expires_at=null,
          run_after=v_now+interval '5 seconds',updated_at=v_now,
          last_reason='unavailable'
          where job.candidate_id=p_candidate_id;
        return 'retry_wait';
      end if;
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(p_candidate_id,'source_unavailable')
        on conflict (candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status='held_review',
        lease_token=null,lease_expires_at=null,updated_at=v_now,
        last_reason='source_unavailable',
        pdf_exhausted=job.pdf_exhausted or job.source_kind='pdf',
        v2_exhausted=job.v2_exhausted or job.source_kind='v2'
        where job.candidate_id=p_candidate_id;
      perform app.enqueue_cbe_bank_technical_prompt(p_candidate_id);
      return 'held_review';
    end if;
    -- A v2 token's 404 cannot prove the canonical FT invalid. The permanent
    -- two-404 rule below applies only to the FT PDF endpoint.
    if p_result_kind='not_found_yet' and v_job.source_kind='v2'
      and exists (select 1 from app.cbe_bank_two_source_retry_control control
        where control.singleton and control.enabled
          and (v_candidate.submitted_at>=control.enabled_at
            or exists (select 1 from app.cbe_bank_explicit_source_retries retry
              where retry.candidate_id=p_candidate_id
                and retry.recorded_at>=control.enabled_at))) then
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(p_candidate_id,'receipt_unreadable')
        on conflict (candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status='held_review',
        lease_token=null,lease_expires_at=null,updated_at=v_now,
        last_reason='receipt_unreadable'
        where job.candidate_id=p_candidate_id;
      return 'held_review';
    end if;
    -- A late explicit retry still needs two real negative PDF responses.
    -- Its original submission age must not turn the first 404 into a verdict.
    if p_result_kind='not_found_yet' and v_job.source_kind='pdf'
      and exists (select 1 from app.cbe_bank_two_source_retry_control control
        where control.singleton and control.enabled
          and (v_candidate.submitted_at>=control.enabled_at
            or exists (select 1 from app.cbe_bank_explicit_source_retries retry
              where retry.candidate_id=p_candidate_id
                and retry.source_kind='pdf'
                and retry.recorded_at>=control.enabled_at))) then
      if v_job.last_reason is distinct from 'not_found_yet' then
        update app.cbe_bank_lookup_jobs job set status='retry_wait',
          lease_token=null,lease_expires_at=null,
          run_after=v_now+interval '5 seconds',updated_at=v_now,
          last_reason='not_found_yet'
          where job.candidate_id=p_candidate_id;
        return 'retry_wait';
      end if;
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(p_candidate_id,'payment_not_found')
        on conflict (candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status='held_review',
        lease_token=null,lease_expires_at=null,updated_at=v_now,
        last_reason='payment_not_found_twice'
        where job.candidate_id=p_candidate_id;
      return 'held_review';
    end if;
    if v_job.attempt_count < 20$replacement$;
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
        <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank lookup retry changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$two_completed_unavailable_reads$;

-- A historical v2 token does not turn a later explicit PDF retry into JSON
-- evidence. The active leased source, stored on that job, controls provenance.
do $active_bank_source_adapter$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old text:='case when exists (select 1 from app.cbe_bank_v2_source_tokens v2'
    || E'\n' || '          where v2.candidate_id = p_candidate_id)'
    || E'\n' || '          then ''cbe-bank-v2-json-v1'' else ''cbe-bank-vat-receipt-v1'' end';
  v_new text:='case when v_job.source_kind=''v2'''
    || E'\n' || '          then ''cbe-bank-v2-json-v1'' else ''cbe-bank-vat-receipt-v1'' end';
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
        <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank source adapter changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$active_bank_source_adapter$;

-- The immutable first outage hold remains an audit record. A later explicit
-- same-FT retry may supersede it only after a fresh official observation from
-- the selected source, with the existing Owner, pause, claim and fence vetoes.
do $explicit_retry_source_hold$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.cbe_bank_review_hold_blocks_auto(uuid)'::pg_catalog.regprocedure);
  v_old text:=$old$  if v_candidate.id is null or v_observation.id is null
    or v_observation.adapter_version<>'cbe-bank-v2-json-v1'
    or not exists (select 1 from app.cbe_bank_v2_followup_events followup
      join app.cbe_bank_v2_source_tokens source
        on source.candidate_id=followup.candidate_id
        and source.token_fingerprint=followup.token_fingerprint
      where followup.candidate_id=p_candidate_id
        and followup.recorded_at>v_hold.recorded_at)$old$;
  v_new text:=$replacement$  if v_candidate.id is null or v_observation.id is null
    or not (
      (v_observation.adapter_version='cbe-bank-v2-json-v1'
        and exists (select 1 from app.cbe_bank_v2_followup_events followup
          join app.cbe_bank_v2_source_tokens source
            on source.candidate_id=followup.candidate_id
            and source.token_fingerprint=followup.token_fingerprint
          where followup.candidate_id=p_candidate_id
            and followup.recorded_at>v_hold.recorded_at))
      or exists (select 1 from app.cbe_bank_explicit_source_retries retry
        where retry.candidate_id=p_candidate_id
          and retry.recorded_at>v_hold.recorded_at
          and v_observation.retrieved_at>=retry.recorded_at
          and retry.source_kind=case v_observation.adapter_version
            when 'cbe-bank-v2-json-v1' then 'v2' else 'pdf' end))$replacement$;
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or v_source is null
    or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
        <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank source hold changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$explicit_retry_source_hold$;

-- Old bank holds still receive their established final message. New technical
-- holds wait for a real source result or Owner decision instead of a misleading
-- 70-minute rejection that would also block a later explicit resubmission.
do $technical_delivery_claim$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_old text;
  v_new text;
begin
  v_old:='    and not exists (select 1 from app.telegram_deposit_outcome_deliveries existing'
    || E'\n' || '      where existing.bank_candidate_id = candidate.id';
  v_new:='    and not (lineage.candidate_id is null and lookup.status = ''held_review'''
    || E'\n' || '      and lookup.last_reason = ''source_unavailable'''
    || E'\n' || '      and exists (select 1 from app.cbe_bank_two_source_retry_control control'
    || E'\n' || '        where control.singleton and control.enabled'
    || E'\n' || '          and (candidate.submitted_at >= control.enabled_at'
    || E'\n' || '            or exists (select 1 from app.cbe_bank_explicit_source_retries retry'
    || E'\n' || '              where retry.candidate_id=candidate.id'
    || E'\n' || '                and retry.recorded_at>=control.enabled_at))))'
    || E'\n' || v_old;
  if v_source is null or pg_catalog.length(v_source)-
    pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank final notification changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);
  v_old:='  update app.telegram_deposit_outcome_deliveries delivery'
    || E'\n' || '     set status = ''unavailable'', lease_token = null,'
    || E'\n' || '         lease_expires_at = null, updated_at = v_now'
    || E'\n' || '   where delivery.status = ''leased'' and delivery.attempts >= 10';
  v_new:=$replacement$  -- A queued bank fallback may be superseded by another source or Owner.
  update app.telegram_deposit_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.bank_candidate_id is not null
     and delivery.notification_stage in ('cbe_bank_pdf_alternate',
       'cbe_bank_v2_alternate','cbe_bank_support_unavailable')
     and (delivery.status='pending'
       or (delivery.status='leased' and delivery.lease_expires_at<=v_now))
     and (exists (select 1 from app.telegram_deposit_outcome_deliveries final
       where final.bank_candidate_id=delivery.bank_candidate_id
         and final.notification_stage='final')
       or not exists (select 1 from app.cbe_bank_lookup_jobs bank_job
         where bank_job.candidate_id=delivery.bank_candidate_id
           and bank_job.status='held_review'
           and bank_job.last_reason='source_unavailable'
           and ((delivery.notification_stage='cbe_bank_pdf_alternate'
             and bank_job.source_kind='pdf' and bank_job.pdf_exhausted
             and not bank_job.v2_exhausted)
             or (delivery.notification_stage='cbe_bank_v2_alternate'
             and bank_job.source_kind='v2' and bank_job.v2_exhausted
             and not bank_job.pdf_exhausted)
             or (delivery.notification_stage='cbe_bank_support_unavailable'
             and bank_job.pdf_exhausted and bank_job.v2_exhausted))));

$replacement$ || v_old;
  if pg_catalog.length(v_source)-
    pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed Telegram notification lease changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);
  execute v_source;
end;
$technical_delivery_claim$;

commit;
