-- A customer reference is only a candidate. The exact Telegram event was
-- already bound to one 1win session and consumed before any queued OCR work.
-- Authoritative SMS/PDF evidence, a global one-use claim, review, and credit
-- remain separate guarded work. No runtime grant is issued here.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_payment_proof_candidates (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  origin_inbound_event_id uuid not null unique,
  payment_session_id uuid not null references app.onewin_payment_sessions(id) on delete restrict,
  provider_code text not null check (provider_code in ('telebirr', 'cbe_birr', 'cbe_bank')),
  reference_ciphertext text not null,
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  reference_masked text not null check (reference_masked ~ '^\*{3}[A-Z0-9]{4}$'),
  reference_key_version smallint not null check (reference_key_version = 2),
  reference_profile_version smallint not null check (reference_profile_version = 2),
  semantic_input_hmac text not null check (
    semantic_input_hmac ~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'
  ),
  v2_token_ciphertext text,
  v2_token_fingerprint text check (v2_token_fingerprint ~ '^[0-9a-f]{64}$'),
  duplicate_state text not null default 'none'
    check (duplicate_state in ('none', 'already_claimed', 'candidate_conflict')),
  proof_status text not null default 'pending_source'
    check (proof_status in ('pending_source', 'review_pending', 'duplicate_review')),
  submitted_at timestamptz not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_payment_proof_candidates_bound_event_fkey
    foreign key(origin_inbound_event_id,payment_session_id,provider_code)
    references app.onewin_payment_proof_event_bindings(
      origin_inbound_event_id,payment_session_id,provider_code) on delete restrict,
  constraint onewin_payment_proof_candidates_v2_shape check (
    (v2_token_ciphertext is null and v2_token_fingerprint is null)
    or (provider_code = 'cbe_bank' and v2_token_ciphertext is not null
      and v2_token_fingerprint is not null and v2_token_ciphertext ~
        '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$')
  )
);
create index onewin_payment_proof_candidates_reference_idx
  on app.onewin_payment_proof_candidates(provider_code,reference_fingerprint,submitted_at);
alter table app.onewin_payment_proof_candidates
  add constraint onewin_payment_proof_candidates_id_session_provider_key
  unique(id,payment_session_id,provider_code);
create trigger onewin_payment_proof_candidates_immutable
  before update or delete on app.onewin_payment_proof_candidates
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_payment_proof_candidates owner to postgres;
alter table app.onewin_payment_proof_candidates enable row level security;
alter table app.onewin_payment_proof_candidates force row level security;
revoke all on app.onewin_payment_proof_candidates
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- Repeated same-session/same-reference proof is the original payment.
-- Preserve a receipt for every update so a changed retry cannot rebind it.
create table app.onewin_payment_proof_reuses (
  origin_inbound_event_id uuid primary key,
  candidate_id uuid not null,
  payment_session_id uuid not null,
  provider_code text not null check (provider_code in ('telebirr','cbe_birr','cbe_bank')),
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  reference_masked text not null check (reference_masked ~ '^\*{3}[A-Z0-9]{4}$'),
  semantic_input_hmac text not null check (
    semantic_input_hmac ~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'),
  v2_token_fingerprint text check (v2_token_fingerprint ~ '^[0-9a-f]{64}$'),
  submitted_at timestamptz not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_payment_proof_reuses_candidate_fkey
    foreign key(candidate_id,payment_session_id,provider_code)
    references app.onewin_payment_proof_candidates(id,payment_session_id,provider_code)
    on delete restrict,
  constraint onewin_payment_proof_reuses_binding_fkey
    foreign key(origin_inbound_event_id,payment_session_id,provider_code)
    references app.onewin_payment_proof_event_bindings(
      origin_inbound_event_id,payment_session_id,provider_code) on delete restrict
);
create trigger onewin_payment_proof_reuses_immutable
  before update or delete on app.onewin_payment_proof_reuses
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_payment_proof_reuses owner to postgres;
alter table app.onewin_payment_proof_reuses enable row level security;
alter table app.onewin_payment_proof_reuses force row level security;
revoke all on app.onewin_payment_proof_reuses
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- An official CBE Bank v2 link can arrive after a customer first sent only
-- the FT reference. Retain each follow-up as a separate immutable event while
-- preserving the original same-session candidate and its submission time.
create table app.onewin_cbe_bank_v2_followups (
  origin_inbound_event_id uuid primary key,
  candidate_id uuid not null references app.onewin_payment_proof_candidates(id)
    on delete restrict,
  payment_session_id uuid not null,
  provider_code text not null default 'cbe_bank' check (provider_code = 'cbe_bank'),
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  reference_masked text not null check (reference_masked ~ '^\*{3}[A-Z0-9]{4}$'),
  semantic_input_hmac text not null check (
    semantic_input_hmac ~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'),
  v2_token_ciphertext text not null,
  v2_token_fingerprint text not null check (v2_token_fingerprint ~ '^[0-9a-f]{64}$'),
  submitted_at timestamptz not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_cbe_bank_v2_followups_binding_fkey
    foreign key(origin_inbound_event_id,payment_session_id,provider_code)
    references app.onewin_payment_proof_event_bindings(
      origin_inbound_event_id,payment_session_id,provider_code) on delete restrict
);
create index onewin_cbe_bank_v2_followups_candidate_idx
  on app.onewin_cbe_bank_v2_followups(candidate_id,submitted_at);
create unique index onewin_cbe_bank_v2_followups_distinct_token_idx
  on app.onewin_cbe_bank_v2_followups(candidate_id,v2_token_fingerprint);
create trigger onewin_cbe_bank_v2_followups_immutable
  before update or delete on app.onewin_cbe_bank_v2_followups
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_cbe_bank_v2_followups owner to postgres;
alter table app.onewin_cbe_bank_v2_followups enable row level security;
alter table app.onewin_cbe_bank_v2_followups force row level security;
revoke all on app.onewin_cbe_bank_v2_followups
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.capture_telegram_onewin_payment_candidate(
  p_origin_inbound_event_id uuid,
  p_payment_session_id uuid,
  p_provider_code text,
  p_reference_ciphertext text,
  p_reference_fingerprint text,
  p_reference_masked text,
  p_reference_key_version smallint,
  p_reference_profile_version smallint,
  p_semantic_input_hmac text,
  p_v2_token_ciphertext text default null,
  p_v2_token_fingerprint text default null
)
returns table (
  candidate_id uuid,
  proof_status text,
  submitted_at timestamptz,
  request_replayed boolean,
  duplicate_state text
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_binding app.onewin_payment_proof_event_bindings%rowtype;
  v_existing app.onewin_payment_proof_candidates%rowtype;
  v_new app.onewin_payment_proof_candidates%rowtype;
  v_followup app.onewin_cbe_bank_v2_followups%rowtype;
  v_reuse app.onewin_payment_proof_reuses%rowtype;
  v_original app.onewin_payment_proof_candidates%rowtype;
  v_provider_id uuid;
  v_duplicate text := 'none';
  v_received_at timestamptz;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime')
    or p_origin_inbound_event_id is null or p_payment_session_id is null
    or p_provider_code not in ('telebirr', 'cbe_birr', 'cbe_bank')
    or p_provider_code is null or p_reference_key_version is distinct from 2
    or p_reference_profile_version is distinct from 2
    or p_reference_ciphertext is null or p_reference_ciphertext !~
      ('^v2[.]' || p_provider_code || '[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$')
    or p_reference_fingerprint is null or p_reference_fingerprint !~ '^[0-9a-f]{64}$'
    or p_reference_masked is null or p_reference_masked !~ '^\*{3}[A-Z0-9]{4}$'
    or p_semantic_input_hmac is null or p_semantic_input_hmac !~
      '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'
    or ((p_v2_token_ciphertext is null) <> (p_v2_token_fingerprint is null))
    or (p_v2_token_ciphertext is not null and (p_provider_code <> 'cbe_bank'
      or p_v2_token_ciphertext !~
        '^cbe-bank-v2-token-v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{26,90}$'
      or p_v2_token_fingerprint !~ '^[0-9a-f]{64}$')) then
    raise exception using errcode = '22023', message = 'Invalid 1win payment candidate.';
  end if;
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  select binding.* into v_binding
    from app.onewin_payment_proof_event_bindings binding
   where binding.origin_inbound_event_id = p_origin_inbound_event_id
     and binding.payment_session_id = p_payment_session_id
     and binding.provider_code = p_provider_code
   for share;
  if v_binding.origin_inbound_event_id is null then
    raise exception 'A 1win payment proof must be bound to its original session.';
  end if;
  select event.received_at into v_received_at
    from app.inbound_events event
   where event.id = p_origin_inbound_event_id
     and event.processed_at is not null;
  if v_received_at is null then
    raise exception 'The 1win payment proof was not reserved.';
  end if;
  select candidate.* into v_existing
    from app.onewin_payment_proof_candidates candidate
   where candidate.origin_inbound_event_id = p_origin_inbound_event_id
   for share;
  if v_existing.id is not null then
    if v_existing.payment_session_id <> p_payment_session_id
      or v_existing.provider_code <> p_provider_code
      or v_existing.reference_fingerprint <> p_reference_fingerprint
      or v_existing.reference_masked <> p_reference_masked
      or v_existing.reference_key_version <> p_reference_key_version
      or v_existing.reference_profile_version <> p_reference_profile_version
      or v_existing.semantic_input_hmac <> p_semantic_input_hmac
      or (v_existing.v2_token_ciphertext is null)
        is distinct from (p_v2_token_ciphertext is null)
      or v_existing.v2_token_fingerprint is distinct from p_v2_token_fingerprint then
      raise exception 'The replayed 1win payment candidate conflicts with its receipt.';
    end if;
    candidate_id := v_existing.id;
    proof_status := app.onewin_payment_candidate_visible_status(v_existing.id);
    submitted_at := v_existing.submitted_at;
    request_replayed := true;
    duplicate_state := v_existing.duplicate_state;
    return next;
    return;
  end if;
  select reuse.* into v_reuse
    from app.onewin_payment_proof_reuses reuse
   where reuse.origin_inbound_event_id = p_origin_inbound_event_id
   for share;
  if v_reuse.origin_inbound_event_id is not null then
    if v_reuse.payment_session_id <> p_payment_session_id
      or v_reuse.provider_code <> p_provider_code
      or v_reuse.reference_fingerprint <> p_reference_fingerprint
      or v_reuse.reference_masked <> p_reference_masked
      or v_reuse.semantic_input_hmac <> p_semantic_input_hmac
      or v_reuse.v2_token_fingerprint is distinct from p_v2_token_fingerprint
      or (p_v2_token_ciphertext is null) is distinct from
         (v_reuse.v2_token_fingerprint is null) then
      raise exception 'The replayed 1win payment proof conflicts with its receipt.';
    end if;
    select candidate.* into v_original
      from app.onewin_payment_proof_candidates candidate
     where candidate.id = v_reuse.candidate_id;
    candidate_id := v_original.id;
    proof_status := app.onewin_payment_candidate_visible_status(v_original.id);
    submitted_at := v_original.submitted_at;
    request_replayed := true;
    duplicate_state := v_original.duplicate_state;
    return next;
    return;
  end if;
  select followup.* into v_followup
    from app.onewin_cbe_bank_v2_followups followup
   where followup.origin_inbound_event_id = p_origin_inbound_event_id
   for share;
  if v_followup.origin_inbound_event_id is not null then
    if v_followup.payment_session_id <> p_payment_session_id
      or p_provider_code <> 'cbe_bank'
      or v_followup.reference_fingerprint <> p_reference_fingerprint
      or v_followup.reference_masked <> p_reference_masked
      or v_followup.semantic_input_hmac <> p_semantic_input_hmac
      or v_followup.v2_token_fingerprint is distinct from p_v2_token_fingerprint
      or p_v2_token_ciphertext is null then
      raise exception 'The replayed 1win CBE Bank v2 follow-up conflicts with its receipt.';
    end if;
    select candidate.* into v_original
      from app.onewin_payment_proof_candidates candidate
     where candidate.id = v_followup.candidate_id;
    candidate_id := v_original.id;
    proof_status := app.onewin_payment_candidate_visible_status(v_original.id);
    submitted_at := v_original.submitted_at;
    request_replayed := true;
    duplicate_state := v_original.duplicate_state;
    return next;
    return;
  end if;
  -- One payment session owns one immutable payment reference. Serialize
  -- distinct references even when they arrive in separate Telegram updates.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'onewin:payment-session:' || p_payment_session_id::text, 20270101));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'onewin:proof:' || p_provider_code || ':' || p_reference_fingerprint, 20270101));
  select provider.id into v_provider_id from app.payment_providers provider
    where provider.code = p_provider_code and provider.status = 'active';
  if v_provider_id is null then
    raise exception 'The 1win payment provider is unavailable.';
  end if;
  if p_provider_code = 'cbe_bank' and p_v2_token_ciphertext is not null then
    select candidate.* into v_original
      from app.onewin_payment_proof_candidates candidate
     where candidate.payment_session_id = p_payment_session_id
       and candidate.provider_code = 'cbe_bank'
       and candidate.reference_fingerprint = p_reference_fingerprint
       and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
     order by candidate.submitted_at,candidate.id
     limit 1 for share;
    if v_original.id is not null then
      if v_original.reference_masked is distinct from p_reference_masked then
        raise exception 'The CBE Bank follow-up receiver reference changed.';
      end if;
      -- A terminal same-session payment keeps its first immutable candidate.
      -- Do not launch another Bank lookup after a global claim or a paid
      -- review; the original visible outcome is retained.
      if v_original.duplicate_state<>'none'
        or exists (select 1 from app.onewin_owner_review_cases review
          where review.candidate_id=v_original.id)
        or exists (select 1 from app.provider_payment_evidence evidence
          where evidence.payment_provider_id=v_provider_id
            and evidence.canonical_reference_fingerprint=p_reference_fingerprint
            and exists (select 1 from app.deposit_payment_claims claim
              where claim.provider_payment_evidence_id=evidence.id))
        or exists (select 1 from app.onewin_cbe_bank_v2_followups earlier
        where earlier.candidate_id=v_original.id
          and earlier.v2_token_fingerprint=p_v2_token_fingerprint) then
        -- Preserve a compact replay receipt for this Telegram update without
        -- storing another copy of the same encrypted official token.
        insert into app.onewin_payment_proof_reuses(
          origin_inbound_event_id,candidate_id,payment_session_id,provider_code,
          reference_fingerprint,reference_masked,semantic_input_hmac,
          v2_token_fingerprint,submitted_at
        ) values (
          p_origin_inbound_event_id,v_original.id,p_payment_session_id,p_provider_code,
          p_reference_fingerprint,p_reference_masked,p_semantic_input_hmac,
          p_v2_token_fingerprint,v_received_at
        );
        candidate_id:=v_original.id;
        proof_status:=app.onewin_payment_candidate_visible_status(v_original.id);
        submitted_at:=v_original.submitted_at;
        -- A new Telegram update reusing a terminal duplicate should receive
        -- immediate Support guidance; the first duplicate insert is handled
        -- by the durable outbox. A genuine new v2 follow-up stays false.
        request_replayed:=v_original.duplicate_state<>'none'
          or proof_status='duplicate_payment';
        duplicate_state:=v_original.duplicate_state;
        return next;
        return;
      end if;
      insert into app.onewin_cbe_bank_v2_followups(
        origin_inbound_event_id,candidate_id,payment_session_id,
        reference_fingerprint,reference_masked,semantic_input_hmac,
        v2_token_ciphertext,v2_token_fingerprint,submitted_at
      ) values (
        p_origin_inbound_event_id,v_original.id,p_payment_session_id,
        p_reference_fingerprint,p_reference_masked,p_semantic_input_hmac,
        p_v2_token_ciphertext,p_v2_token_fingerprint,v_received_at
      );
      candidate_id := v_original.id;
      proof_status := app.onewin_payment_candidate_visible_status(v_original.id);
      submitted_at := v_original.submitted_at;
      -- This inserted a new source follow-up, not a reused terminal result.
      request_replayed := false;
      duplicate_state := v_original.duplicate_state;
      return next;
      return;
    end if;
  end if;
  if p_v2_token_ciphertext is null then
    select candidate.* into v_original
      from app.onewin_payment_proof_candidates candidate
     where candidate.payment_session_id = p_payment_session_id
       and candidate.provider_code = p_provider_code
       and candidate.reference_fingerprint = p_reference_fingerprint
     order by candidate.submitted_at,candidate.id
     limit 1 for share;
    if v_original.id is not null then
      insert into app.onewin_payment_proof_reuses(
        origin_inbound_event_id,candidate_id,payment_session_id,provider_code,
        reference_fingerprint,reference_masked,semantic_input_hmac,submitted_at
      ) values (
        p_origin_inbound_event_id,v_original.id,p_payment_session_id,p_provider_code,
        p_reference_fingerprint,p_reference_masked,p_semantic_input_hmac,v_received_at
      );
      candidate_id := v_original.id;
      proof_status := app.onewin_payment_candidate_visible_status(v_original.id);
      submitted_at := v_original.submitted_at;
      request_replayed := v_original.duplicate_state<>'none'
        or proof_status='duplicate_payment';
      duplicate_state := v_original.duplicate_state;
      return next;
      return;
    end if;
  end if;
  if exists (
    select 1 from app.onewin_payment_proof_candidates candidate
     where candidate.payment_session_id=p_payment_session_id
       and (candidate.provider_code<>p_provider_code
         or candidate.reference_fingerprint<>p_reference_fingerprint)
  ) then
    v_duplicate := 'candidate_conflict';
  elsif exists (
    select 1 from app.provider_payment_evidence evidence
     where evidence.payment_provider_id = v_provider_id
       and evidence.canonical_reference_fingerprint = p_reference_fingerprint
       and exists (select 1 from app.deposit_payment_claims claim
         where claim.provider_payment_evidence_id = evidence.id)
  ) then
    v_duplicate := 'already_claimed';
  elsif exists (
    select 1 from app.onewin_payment_proof_candidates candidate
     where candidate.provider_code = p_provider_code
       and candidate.reference_fingerprint = p_reference_fingerprint
  ) then
    v_duplicate := 'candidate_conflict';
  elsif p_provider_code in ('telebirr', 'cbe_birr') then
    if exists (
      select 1 from app.receiver_sms_deposit_candidates candidate
       where candidate.provider_code = p_provider_code
         and candidate.reference_fingerprint = p_reference_fingerprint
    ) then
      v_duplicate := 'candidate_conflict';
    end if;
  elsif p_provider_code = 'cbe_bank' then
    if exists (
      select 1 from app.cbe_bank_deposit_candidates candidate
       where candidate.reference_fingerprint = p_reference_fingerprint
    ) then
      v_duplicate := 'candidate_conflict';
    end if;
  end if;
  insert into app.onewin_payment_proof_candidates(
    origin_inbound_event_id,payment_session_id,provider_code,
    reference_ciphertext,reference_fingerprint,reference_masked,
    reference_key_version,reference_profile_version,semantic_input_hmac,
    v2_token_ciphertext,v2_token_fingerprint,duplicate_state,proof_status,
    submitted_at
  ) values (
    p_origin_inbound_event_id,p_payment_session_id,p_provider_code,
    p_reference_ciphertext,p_reference_fingerprint,p_reference_masked,
    p_reference_key_version,p_reference_profile_version,p_semantic_input_hmac,
    p_v2_token_ciphertext,p_v2_token_fingerprint,v_duplicate,
    case when v_duplicate <> 'none' then 'duplicate_review'
      when v_binding.late_review_required or v_binding.submission_review_required
        then 'review_pending' else 'pending_source' end,
    v_received_at
  ) returning * into v_new;
  update app.onewin_payment_sessions payment_session
     set status='proof_pending',
         status_changed_at=pg_catalog.clock_timestamp(),
         updated_at=pg_catalog.clock_timestamp()
   where payment_session.id=v_new.payment_session_id
     and payment_session.status='active';
  candidate_id := v_new.id;
  proof_status := app.onewin_payment_candidate_visible_status(v_new.id);
  submitted_at := v_new.submitted_at;
  request_replayed := false;
  duplicate_state := v_new.duplicate_state;
  return next;
end;
$$;
alter function app.capture_telegram_onewin_payment_candidate(
  uuid,uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_telegram_onewin_payment_candidate(
  uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
