-- Queue a photo/PDF and reserve its 1win payment session in one transaction.
-- The existing media queue remains in use; this route has no runtime grant.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_telegram_media_bindings (
  telegram_update_id bigint primary key
    references app.telegram_deposit_media_jobs(telegram_update_id) on delete cascade,
  origin_inbound_event_id uuid not null unique,
  payment_session_id uuid not null,
  provider_code text not null check (provider_code in ('telebirr','cbe_birr','cbe_bank')),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_telegram_media_bindings_proof_fkey
    foreign key(origin_inbound_event_id,payment_session_id,provider_code)
    references app.onewin_payment_proof_event_bindings(
      origin_inbound_event_id,payment_session_id,provider_code) on delete restrict
);
create function app.enforce_onewin_telegram_media_binding()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not exists (
    select 1 from app.inbound_events event
      join app.customer_identities identity on identity.id = event.customer_identity_id
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id = identity.id
      join app.telegram_deposit_media_jobs job
        on job.telegram_update_id = new.telegram_update_id
     where event.id = new.origin_inbound_event_id
       and event.channel = 'telegram'
       and event.telegram_update_id = new.telegram_update_id
       and job.private_chat_id = telegram_identity.private_chat_id
       and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
       and identity.external_subject = telegram_identity.telegram_user_id::text
  ) then
    raise exception 'The 1win media binding does not match the Telegram update.';
  end if;
  return new;
end;
$$;
create trigger onewin_telegram_media_bindings_guard
  before insert on app.onewin_telegram_media_bindings
  for each row execute function app.enforce_onewin_telegram_media_binding();
create trigger onewin_telegram_media_bindings_no_update
  before update on app.onewin_telegram_media_bindings
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter function app.enforce_onewin_telegram_media_binding() owner to postgres;
revoke all on function app.enforce_onewin_telegram_media_binding()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- Preserve the old eight-column claim contract, but make an old bot binary
-- unable to lease a 1win-bound job after a rollback. Each platform now has
-- its own per-chat ordering within the shared durable queue.
create or replace function app.claim_telegram_deposit_media()
returns table (
  media_update_id bigint, media_lease_token uuid, media_private_chat_id bigint,
  media_file_id text, media_file_kind text, media_file_size integer,
  media_caption text, media_selected_player_id text
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Telegram media claim is unavailable.';
  end if;
  delete from app.telegram_deposit_media_jobs job where job.telegram_update_id in (
    select old.telegram_update_id from app.telegram_deposit_media_jobs old
     where old.status = 'completed' and old.completed_at < v_now - interval '7 days'
     order by old.completed_at, old.telegram_update_id limit 100
  );
  select job.telegram_update_id into v_update_id
    from app.telegram_deposit_media_jobs job
   where job.status in ('pending', 'leased')
     and job.next_attempt_at <= v_now
     and (job.status <> 'leased' or job.lease_expires_at <= v_now)
     and not exists (
       select 1 from app.onewin_telegram_media_bindings onewin
        where onewin.telegram_update_id = job.telegram_update_id
     )
     and not exists (
       select 1 from app.telegram_deposit_media_jobs earlier
        where earlier.private_chat_id = job.private_chat_id
          and earlier.telegram_update_id < job.telegram_update_id
          and earlier.status in ('pending', 'leased')
          and not exists (
            select 1 from app.onewin_telegram_media_bindings onewin
             where onewin.telegram_update_id = earlier.telegram_update_id
          )
     )
   order by job.created_at, job.telegram_update_id
   limit 1 for update skip locked;
  if v_update_id is null then return; end if;
  return query update app.telegram_deposit_media_jobs job
     set status = 'leased', attempts = job.attempts + 1,
         lease_token = pg_catalog.gen_random_uuid(),
         lease_expires_at = v_now + interval '3 minutes',
         next_attempt_at = v_now + interval '3 minutes'
   where job.telegram_update_id = v_update_id
   returning job.telegram_update_id, job.lease_token, job.private_chat_id,
             job.file_id, job.file_kind, job.file_size, job.caption,
             job.selected_player_id;
end;
$$;
alter function app.claim_telegram_deposit_media() owner to postgres;

create function app.claim_telegram_onewin_deposit_media()
returns table (
  media_update_id bigint, media_lease_token uuid, media_private_chat_id bigint,
  media_file_id text, media_file_kind text, media_file_size integer,
  media_caption text, media_selected_player_id text
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = '1win media claim is unavailable.';
  end if;
  select job.telegram_update_id into v_update_id
    from app.telegram_deposit_media_jobs job
    join app.onewin_telegram_media_bindings onewin
      on onewin.telegram_update_id = job.telegram_update_id
   where job.status in ('pending', 'leased')
     and job.next_attempt_at <= v_now
     and (job.status <> 'leased' or job.lease_expires_at <= v_now)
     and not exists (
       select 1 from app.telegram_deposit_media_jobs earlier
         join app.onewin_telegram_media_bindings earlier_onewin
           on earlier_onewin.telegram_update_id = earlier.telegram_update_id
        where earlier.private_chat_id = job.private_chat_id
          and earlier.telegram_update_id < job.telegram_update_id
          and earlier.status in ('pending', 'leased')
     )
   order by job.created_at, job.telegram_update_id
   limit 1 for update of job skip locked;
  if v_update_id is null then return; end if;
  return query update app.telegram_deposit_media_jobs job
     set status = 'leased', attempts = job.attempts + 1,
         lease_token = pg_catalog.gen_random_uuid(),
         lease_expires_at = v_now + interval '3 minutes',
         next_attempt_at = v_now + interval '3 minutes'
   where job.telegram_update_id = v_update_id
   returning job.telegram_update_id, job.lease_token, job.private_chat_id,
             job.file_id, job.file_kind, job.file_size, job.caption,
             null::text;
end;
$$;
alter function app.claim_telegram_onewin_deposit_media() owner to postgres;
revoke all on function app.claim_telegram_onewin_deposit_media()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
alter table app.onewin_telegram_media_bindings owner to postgres;
alter table app.onewin_telegram_media_bindings enable row level security;
alter table app.onewin_telegram_media_bindings force row level security;
revoke all on app.onewin_telegram_media_bindings
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- The bot may observe no 1win session and enqueue legacy media just as a
-- method-click transaction opens one. Lock the same private identity used by
-- 1win admission, then reject an unbound legacy insert if 1win won the race.
create function app.guard_legacy_media_against_onewin_session()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_identity_id uuid;
begin
  select identity.id into v_identity_id
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id = telegram_identity.customer_identity_id
   where telegram_identity.private_chat_id = new.private_chat_id
     and telegram_identity.telegram_user_id = new.private_chat_id
     and identity.external_subject = new.private_chat_id::text
     and identity.identity_kind = 'telegram' and identity.status = 'active'
   for share of identity;
  if v_identity_id is not null and exists (
    select 1 from app.onewin_payment_sessions session
     where session.customer_identity_id = v_identity_id
       and session.status in ('active','proof_pending','expired_review',
         'correction_pending')
  ) and not exists (
    select 1 from app.onewin_payment_proof_event_bindings binding
    join app.inbound_events event
      on event.id = binding.origin_inbound_event_id
    join app.onewin_payment_sessions session
      on session.id = binding.payment_session_id
     where event.telegram_update_id = new.telegram_update_id
       and session.customer_identity_id = v_identity_id
       and session.status in ('active','proof_pending','expired_review')
  ) then
    raise exception 'A 1win session owns this Telegram media update.';
  end if;
  return new;
end;
$$;
create trigger telegram_deposit_media_onewin_session_guard
  before insert on app.telegram_deposit_media_jobs
  for each row execute function app.guard_legacy_media_against_onewin_session();
alter function app.guard_legacy_media_against_onewin_session() owner to postgres;
revoke all on function app.guard_legacy_media_against_onewin_session()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.enqueue_telegram_onewin_deposit_media(
  p_origin_inbound_event_id uuid,
  p_payment_session_id uuid,
  p_provider_code text,
  p_file_id text,
  p_file_kind text,
  p_file_size integer,
  p_caption text
)
returns table (
  accepted boolean,
  newly_enqueued boolean,
  media_update_id bigint,
  payment_session_id uuid
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_update_id bigint;
  v_chat_id bigint;
  v_proof record;
  v_enqueued record;
  v_existing app.onewin_telegram_media_bindings%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_file_kind not in ('photo','image','pdf') or p_file_kind is null then
    raise exception using errcode = '22023', message = 'Invalid 1win media intake.';
  end if;
  -- Legacy enqueue takes this queue lock before the new identity guard. Keep
  -- the same lock order to prevent a legacy/1win enqueue deadlock.
  perform pg_catalog.pg_advisory_xact_lock(174001921);
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  select event.telegram_update_id, telegram_identity.private_chat_id
    into v_update_id,v_chat_id
    from app.inbound_events event
    join app.customer_identities identity on identity.id = event.customer_identity_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id = identity.id
   where event.id = p_origin_inbound_event_id
     and event.channel = 'telegram'
     and identity.identity_kind = 'telegram' and identity.status = 'active'
     and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
     and identity.external_subject = telegram_identity.telegram_user_id::text;
  if v_update_id is null or v_chat_id is null then
    raise exception 'The private Telegram media event is unavailable.';
  end if;
  select * into v_proof from app.bind_telegram_onewin_proof_event(
    p_origin_inbound_event_id,p_payment_session_id,p_provider_code,
    case when p_file_kind = 'pdf' then 'document' else 'photo' end
  );
  if v_proof.payment_session_id is distinct from p_payment_session_id
    or v_proof.provider_code is distinct from p_provider_code then
    raise exception 'The 1win media proof did not bind to its session.';
  end if;
  select * into v_enqueued from app.enqueue_telegram_deposit_media(
    v_update_id,v_chat_id,p_file_id,p_file_kind,p_file_size,p_caption,null
  );
  if v_enqueued.accepted is distinct from true then
    -- Roll back the proof event reservation as well if the queue rejects it.
    raise exception 'The 1win media queue is temporarily unavailable.';
  end if;
  select binding.* into v_existing from app.onewin_telegram_media_bindings binding
    where binding.telegram_update_id = v_update_id for share;
  if v_existing.telegram_update_id is not null then
    if v_existing.origin_inbound_event_id <> p_origin_inbound_event_id
      or v_existing.payment_session_id <> p_payment_session_id
      or v_existing.provider_code <> p_provider_code then
      raise exception 'The replayed 1win media binding conflicts.';
    end if;
  else
    insert into app.onewin_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id,provider_code
    ) values (v_update_id,p_origin_inbound_event_id,p_payment_session_id,p_provider_code);
  end if;
  -- The old queue's saved KemerBet selection must not be used by OCR routing.
  update app.telegram_deposit_media_jobs job set selected_player_id = null
    where job.telegram_update_id = v_update_id;
  accepted := true;
  newly_enqueued := v_enqueued.newly_enqueued;
  media_update_id := v_update_id;
  payment_session_id := p_payment_session_id;
  return next;
end;
$$;
alter function app.enqueue_telegram_onewin_deposit_media(
  uuid,uuid,text,text,text,integer,text) owner to postgres;
revoke all on function app.enqueue_telegram_onewin_deposit_media(
  uuid,uuid,text,text,text,integer,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.get_leased_telegram_onewin_media_binding(
  p_telegram_update_id bigint,
  p_media_lease_token uuid
)
returns table (
  origin_inbound_event_id uuid,
  payment_session_id uuid,
  provider_code text
)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = '1win media binding is unavailable.';
  end if;
  return query
    select binding.origin_inbound_event_id,binding.payment_session_id,
           binding.provider_code
      from app.telegram_deposit_media_jobs job
      join app.onewin_telegram_media_bindings binding
        on binding.telegram_update_id = job.telegram_update_id
     where job.telegram_update_id = p_telegram_update_id
       and job.status = 'leased' and job.lease_token = p_media_lease_token;
end;
$$;
alter function app.get_leased_telegram_onewin_media_binding(bigint,uuid) owner to postgres;
revoke all on function app.get_leased_telegram_onewin_media_binding(bigint,uuid)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.capture_leased_telegram_onewin_media_candidate(
  p_telegram_update_id bigint,
  p_media_lease_token uuid,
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
  v_binding record;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = '1win media candidate is unavailable.';
  end if;
  select * into v_binding from app.get_leased_telegram_onewin_media_binding(
    p_telegram_update_id,p_media_lease_token
  );
  if v_binding.origin_inbound_event_id is null
    or v_binding.provider_code is distinct from p_provider_code then
    raise exception 'The leased media does not match a 1win payment session.';
  end if;
  return query select * from app.capture_telegram_onewin_payment_candidate(
    v_binding.origin_inbound_event_id,v_binding.payment_session_id,
    p_provider_code,p_reference_ciphertext,p_reference_fingerprint,
    p_reference_masked,p_reference_key_version,p_reference_profile_version,
    p_semantic_input_hmac,p_v2_token_ciphertext,p_v2_token_fingerprint
  );
end;
$$;
alter function app.capture_leased_telegram_onewin_media_candidate(
  bigint,uuid,text,text,text,text,smallint,smallint,text,text,text) owner to postgres;
revoke all on function app.capture_leased_telegram_onewin_media_candidate(
  bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- Platform-select callbacks do not consume a Telegram update because the
-- legacy KemerBet flow may issue its destination on that same update. Reserve
-- the mode receipt itself: 1win selection cannot be followed by any legacy
-- mutation, and KemerBet selection cannot be followed by a 1win mutation.
create function app.guard_telegram_platform_mode_receipt_reuse()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_table_name = 'inbound_events' then
    if old.processed_at is null and new.processed_at is not null
      and exists (select 1 from app.telegram_deposit_platform_mode_receipts receipt
        where receipt.origin_inbound_event_id = new.id
          and receipt.action_kind = 'onewin_select') then
      raise exception 'The Telegram event is reserved for 1win platform selection.';
    end if;
    return new;
  end if;
  if exists (select 1 from app.telegram_deposit_platform_mode_receipts receipt
    where receipt.origin_inbound_event_id = new.origin_inbound_event_id
      and receipt.action_kind = 'kemerbet_select') then
    raise exception 'The Telegram event is reserved for KemerBet platform selection.';
  end if;
  return new;
end;
$$;
create trigger onewin_select_blocks_legacy_inbound_consumption
  before update of processed_at on app.inbound_events
  for each row execute function app.guard_telegram_platform_mode_receipt_reuse();
create trigger kemerbet_select_blocks_onewin_id_action
  before insert on app.onewin_user_id_action_receipts
  for each row execute function app.guard_telegram_platform_mode_receipt_reuse();
create trigger kemerbet_select_blocks_onewin_method_action
  before insert on app.onewin_payment_method_action_receipts
  for each row execute function app.guard_telegram_platform_mode_receipt_reuse();
create trigger kemerbet_select_blocks_onewin_proof_action
  before insert on app.onewin_payment_proof_event_bindings
  for each row execute function app.guard_telegram_platform_mode_receipt_reuse();
create trigger kemerbet_select_blocks_onewin_media_action
  before insert on app.onewin_telegram_media_bindings
  for each row execute function app.guard_telegram_platform_mode_receipt_reuse();
alter function app.guard_telegram_platform_mode_receipt_reuse() owner to postgres;
revoke all on function app.guard_telegram_platform_mode_receipt_reuse()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
