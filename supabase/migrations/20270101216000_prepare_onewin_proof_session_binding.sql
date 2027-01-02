-- Bind unthreaded Telegram proof to the exact payment session before OCR or
-- source lookup. This preparation has no runtime grants and cannot create a
-- financial session, claim, job or credit while the route remains CHECK-off.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create function app.block_onewin_id_change_during_payment_session()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if exists (
    select 1 from app.onewin_payment_sessions session
     where session.customer_identity_id = new.customer_identity_id
       and session.status in ('active', 'proof_pending', 'expired_review')
  ) then
    raise exception 'Finish or review the existing 1win payment before changing its User ID.';
  end if;
  if exists (
    select 1 from app.onewin_payment_sessions session
     where session.customer_identity_id = new.customer_identity_id
       and session.status = 'correction_pending'
       and (new.purpose <> 'correction'
         or new.correction_deposit_intent_id is distinct from session.deposit_intent_id)
  ) then
    raise exception 'Only the confirmed invalid-ID payment may be corrected.';
  end if;
  return new;
end;
$$;
create trigger onewin_capture_no_active_payment
  before insert or update on app.onewin_user_id_capture_sessions
  for each row execute function app.block_onewin_id_change_during_payment_session();
create trigger onewin_selection_no_active_payment
  before insert on app.onewin_confirmed_user_ids
  for each row execute function app.block_onewin_id_change_during_payment_session();
alter function app.block_onewin_id_change_during_payment_session() owner to postgres;
revoke all on function app.block_onewin_id_change_during_payment_session()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create table app.onewin_payment_proof_event_bindings (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  payment_session_id uuid not null references app.onewin_payment_sessions(id) on delete restrict,
  provider_code text not null check (provider_code in ('telebirr', 'cbe_birr', 'cbe_bank')),
  proof_kind text not null check (proof_kind in ('text', 'photo', 'document', 'v2_link')),
  late_review_required boolean not null,
  submission_review_required boolean not null,
  bound_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_payment_proof_bindings_event_session_provider_key
    unique(origin_inbound_event_id,payment_session_id,provider_code)
);
create function app.enforce_onewin_payment_proof_binding()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_session app.onewin_payment_sessions%rowtype;
  v_received_at timestamptz;
begin
  perform app.lock_telegram_inbound_event_scope(new.origin_inbound_event_id);
  select session.* into v_session
    from app.onewin_payment_sessions session
    join app.payment_providers provider on provider.id = session.payment_provider_id
    join app.onewin_confirmed_user_ids selection on selection.id = session.selection_id
    join app.inbound_events event on event.id = new.origin_inbound_event_id
    join app.customer_identities identity on identity.id = event.customer_identity_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id = identity.id
    join app.customers customer on customer.id = identity.customer_id
   where session.id = new.payment_session_id
     and session.customer_id = identity.customer_id
     and session.customer_identity_id = identity.id
     and selection.customer_id = identity.customer_id
     and selection.customer_identity_id = identity.id
     and provider.code = new.provider_code
      and session.status in ('active', 'proof_pending', 'expired_review')
     and event.channel = 'telegram' and event.processed_at is null
     and identity.identity_kind = 'telegram' and identity.status = 'active'
     and customer.status = 'active'
     and identity.external_subject = telegram_identity.telegram_user_id::text
     and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
     and not exists (
       select 1 from app.inbound_event_consumptions consumption
        where consumption.origin_inbound_event_id = new.origin_inbound_event_id
     );
  if v_session.id is null then
    raise exception 'The 1win proof binding does not match an unresolved private payment.';
  end if;
  select event.received_at into v_received_at
    from app.inbound_events event
   where event.id = new.origin_inbound_event_id;
  new.late_review_required := v_session.payment_deadline_at <= v_received_at;
  new.submission_review_required := not exists (
    select 1 from app.public_provider_deposit_controls() control
     where control.provider_code = new.provider_code and control.accepting
  );
  new.bound_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
create trigger onewin_payment_proof_bindings_guard
  before insert on app.onewin_payment_proof_event_bindings
  for each row execute function app.enforce_onewin_payment_proof_binding();
create function app.consume_onewin_payment_proof_event()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  update app.inbound_events event
     set processed_at = pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()),
         processing_error_code = null
   where event.id = new.origin_inbound_event_id
     and event.processed_at is null;
  if not found then
    raise exception 'The 1win proof event was already consumed.';
  end if;
  return new;
end;
$$;
create trigger onewin_payment_proof_bindings_consume_event
  after insert on app.onewin_payment_proof_event_bindings
  for each row execute function app.consume_onewin_payment_proof_event();
alter function app.enforce_onewin_payment_proof_binding() owner to postgres;
alter function app.consume_onewin_payment_proof_event() owner to postgres;
revoke all on function app.enforce_onewin_payment_proof_binding(),
  app.consume_onewin_payment_proof_event()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
create index onewin_payment_proof_bindings_session_idx
  on app.onewin_payment_proof_event_bindings(payment_session_id, bound_at);
create trigger onewin_payment_proof_bindings_immutable
  before update or delete on app.onewin_payment_proof_event_bindings
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_payment_proof_event_bindings owner to postgres;
alter table app.onewin_payment_proof_event_bindings enable row level security;
alter table app.onewin_payment_proof_event_bindings force row level security;
revoke all on app.onewin_payment_proof_event_bindings
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.describe_active_telegram_onewin_payment_session(
  p_telegram_user_id bigint,
  p_private_chat_id bigint
)
returns table (
  payment_session_id uuid,
  provider_code text,
  payment_deadline_at timestamptz,
  status text,
  platform_code text
)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501',
      message = '1win payment session description is unavailable.';
  end if;
  payment_session_id := null;
  provider_code := null;
  payment_deadline_at := null;
  status := 'none';
  platform_code := app.probe_telegram_deposit_platform_mode(
    p_telegram_user_id, p_private_chat_id);
  if p_telegram_user_id is null or p_telegram_user_id <= 0
    or p_private_chat_id is distinct from p_telegram_user_id then
    return next;
    return;
  end if;
  select session.id, provider.code, session.payment_deadline_at, session.status
    into payment_session_id, provider_code, payment_deadline_at, status
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id = telegram_identity.customer_identity_id
    join app.customers customer on customer.id = identity.customer_id
    join app.onewin_payment_sessions session
      on session.customer_identity_id = identity.id
     and session.customer_id = identity.customer_id
      and session.status in ('active', 'proof_pending', 'expired_review',
        'correction_pending')
    join app.payment_providers provider on provider.id = session.payment_provider_id
   where telegram_identity.telegram_user_id = p_telegram_user_id
     and telegram_identity.private_chat_id = p_private_chat_id
     and identity.external_subject = p_telegram_user_id::text
     and identity.identity_kind = 'telegram'
     and identity.status = 'active' and customer.status = 'active';
  if not found then
    payment_session_id := null;
    provider_code := null;
    payment_deadline_at := null;
    status := 'none';
  end if;
  return next;
end;
$$;
alter function app.describe_active_telegram_onewin_payment_session(bigint,bigint) owner to postgres;
revoke all on function app.describe_active_telegram_onewin_payment_session(bigint,bigint)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.bind_telegram_onewin_proof_event(
  p_origin_inbound_event_id uuid,
  p_payment_session_id uuid,
  p_provider_code text,
  p_proof_kind text
)
returns table (
  payment_session_id uuid,
  provider_code text,
  late_review_required boolean,
  submission_review_required boolean,
  already_bound boolean
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_scope record;
  v_binding app.onewin_payment_proof_event_bindings%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
begin
  if p_payment_session_id is null or p_provider_code not in
       ('telebirr', 'cbe_birr', 'cbe_bank')
    or p_provider_code is null or p_proof_kind not in
       ('text', 'photo', 'document', 'v2_link')
    or p_proof_kind is null then
    raise exception using errcode = '22023', message = 'Invalid 1win proof binding.';
  end if;
  select * into v_scope
    from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select binding.* into v_binding
    from app.onewin_payment_proof_event_bindings binding
   where binding.origin_inbound_event_id = p_origin_inbound_event_id
   for update;
  if v_binding.origin_inbound_event_id is not null then
    if v_binding.payment_session_id <> p_payment_session_id
      or v_binding.provider_code <> p_provider_code
      or v_binding.proof_kind <> p_proof_kind
      or v_scope.processed_at is null then
      raise exception 'The replayed 1win proof binding conflicts with its receipt.';
    end if;
    payment_session_id := v_binding.payment_session_id;
    provider_code := v_binding.provider_code;
    late_review_required := v_binding.late_review_required;
    submission_review_required := v_binding.submission_review_required;
    already_bound := true;
    return next;
    return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id = p_origin_inbound_event_id
  ) then
    raise exception 'The Telegram event already has another action.';
  end if;
  select session.* into v_session
    from app.onewin_payment_sessions session
    join app.payment_providers provider on provider.id = session.payment_provider_id
    join app.onewin_confirmed_user_ids selection on selection.id = session.selection_id
   where session.id = p_payment_session_id
     and session.customer_id = v_scope.customer_id
     and session.customer_identity_id = v_scope.customer_identity_id
     and selection.customer_id = v_scope.customer_id
     and selection.customer_identity_id = v_scope.customer_identity_id
     and provider.code = p_provider_code
     and session.status in ('active', 'proof_pending', 'expired_review')
   for update of session;
  if not found then
    raise exception 'The 1win proof does not match an unresolved payment session.';
  end if;
  insert into app.onewin_payment_proof_event_bindings(
    origin_inbound_event_id,payment_session_id,provider_code,proof_kind,
    late_review_required,submission_review_required
  ) values (
    p_origin_inbound_event_id,p_payment_session_id,p_provider_code,p_proof_kind,
    false,false -- BEFORE INSERT guard derives both from trusted event and controls.
  ) returning * into v_binding;
  payment_session_id := v_binding.payment_session_id;
  provider_code := v_binding.provider_code;
  late_review_required := v_binding.late_review_required;
  submission_review_required := v_binding.submission_review_required;
  already_bound := false;
  return next;
end;
$$;
alter function app.bind_telegram_onewin_proof_event(uuid,uuid,text,text) owner to postgres;
revoke all on function app.bind_telegram_onewin_proof_event(uuid,uuid,text,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
