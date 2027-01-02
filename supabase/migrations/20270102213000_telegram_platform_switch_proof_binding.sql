-- A Telegram menu choice affects only proof updates submitted after it. Keep
-- an unresolved 1win session and its claim independent of the selected menu.
-- The existing global claim and external final-action fences are unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

-- A queued old KemerBet image predating the only saved menu choice has no
-- provable historical route. Stop the rollout until those jobs finish or are
-- reviewed; do not silently reinterpret their Telegram update at OCR time.
do $$
begin
  if exists (
    select 1 from app.onewin_payment_sessions payment_session
    left join app.telegram_deposit_platform_modes mode
      on mode.customer_identity_id=payment_session.customer_identity_id
    where payment_session.status in
      ('active','proof_pending','expired_review','correction_pending')
      and mode.customer_identity_id is null
  ) then
    raise exception 'A pending 1win session has no recorded platform selection.';
  end if;
  if exists (
    select 1 from app.telegram_deposit_media_jobs job
    join app.telegram_identities telegram_identity
      on telegram_identity.private_chat_id=job.private_chat_id
     and telegram_identity.telegram_user_id=job.private_chat_id
    join app.telegram_deposit_platform_modes mode
      on mode.customer_identity_id=telegram_identity.customer_identity_id
    where job.status in ('pending','leased')
      and job.telegram_update_id<mode.selected_update_id
      and not exists (select 1 from app.onewin_telegram_media_bindings binding
        where binding.telegram_update_id=job.telegram_update_id)
  ) then
    raise exception 'An old queued media proof needs to finish before platform history changes.';
  end if;
end;
$$;

create table app.telegram_deposit_platform_selection_events (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  selected_update_id bigint not null check (selected_update_id >= 0),
  platform_code text not null check (platform_code in ('kemerbet','onewin')),
  selected_at timestamptz not null,
  is_backfilled boolean not null default false,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique(customer_identity_id,selected_update_id)
);
insert into app.telegram_deposit_platform_selection_events(
  origin_inbound_event_id,customer_identity_id,selected_update_id,platform_code,
  selected_at,is_backfilled
)
select selected_from_inbound_event_id,customer_identity_id,selected_update_id,
       platform_code,selected_at,true
  from app.telegram_deposit_platform_modes;
create trigger telegram_deposit_platform_selection_events_immutable
  before update or delete on app.telegram_deposit_platform_selection_events
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.telegram_deposit_platform_selection_events owner to postgres;
alter table app.telegram_deposit_platform_selection_events enable row level security;
alter table app.telegram_deposit_platform_selection_events force row level security;
revoke all on app.telegram_deposit_platform_selection_events
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

-- A pre-migration update older than the first known selection is ambiguous.
-- It must not be assigned the current menu, which may be a later choice.
create function app.telegram_deposit_platform_at_update(
  p_customer_identity_id uuid,p_telegram_update_id bigint
) returns text language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_platform_code text;
  v_first_backfilled boolean;
begin
  if p_customer_identity_id is null or p_telegram_update_id is null
    or p_telegram_update_id < 0 then
    raise exception 'The Telegram proof platform is unavailable.';
  end if;
  select selection.platform_code into v_platform_code
    from app.telegram_deposit_platform_selection_events selection
   where selection.customer_identity_id=p_customer_identity_id
     and selection.selected_update_id<=p_telegram_update_id
   order by selection.selected_update_id desc limit 1;
  -- A first-contact photo can precede Telegram identity creation. Its exact
  -- chat/update was durably bound as KemerBet at queue time; a later menu
  -- choice must never reinterpret that earlier submitted proof. If an older
  -- 1win choice arrived out of order, fail closed rather than credit either.
  if exists (
    select 1 from app.telegram_kemerbet_media_bindings binding
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id=p_customer_identity_id
     where binding.telegram_update_id=p_telegram_update_id
       and binding.private_chat_id=telegram_identity.private_chat_id
       and telegram_identity.telegram_user_id=telegram_identity.private_chat_id
       and binding.customer_identity_id is null
  ) then
    if v_platform_code='onewin' then
      raise exception 'The first-contact Telegram proof platform conflicts with a prior choice.';
    end if;
    return 'kemerbet';
  end if;
  if v_platform_code is not null then return v_platform_code; end if;
  -- Before the first newly recorded post-migration choice, the route was the
  -- KemerBet default. A backfilled choice has unknown prior history, so do
  -- not infer a route for an earlier update.
  select selection.is_backfilled into v_first_backfilled
    from app.telegram_deposit_platform_selection_events selection
   where selection.customer_identity_id=p_customer_identity_id
   order by selection.selected_update_id limit 1;
  if v_first_backfilled is false then return 'kemerbet'; end if;
  if v_first_backfilled is true or exists (
    select 1 from app.telegram_deposit_platform_modes mode
     where mode.customer_identity_id=p_customer_identity_id) then
    raise exception 'The earlier Telegram proof platform cannot be established.';
  end if;
  return 'kemerbet';
end;
$$;

create or replace function app.set_telegram_deposit_platform_mode_for_event(
  p_origin_inbound_event_id uuid,p_platform_code text
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_existing app.telegram_deposit_platform_modes%rowtype;
  v_selection app.telegram_deposit_platform_selection_events%rowtype;
  v_update_id bigint;
  v_result text;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_platform_code not in ('kemerbet','onewin') then
    raise exception using errcode='42501',message='Deposit platform selection is unavailable.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if v_event.external_event_id !~ '^update:[0-9]{1,16}$' then
    raise exception 'The Telegram update ID is unavailable.';
  end if;
  v_update_id:=pg_catalog.substring(v_event.external_event_id,8)::bigint;
  select mode.* into v_existing from app.telegram_deposit_platform_modes mode
   where mode.customer_identity_id=v_scope.customer_identity_id for update;
  if v_existing.customer_identity_id is not null
    and (v_existing.selected_update_id>v_update_id
      or (v_existing.selected_update_id=v_update_id and
        (v_existing.selected_from_inbound_event_id<>p_origin_inbound_event_id
          or v_existing.platform_code<>p_platform_code))) then
    raise exception 'The Telegram platform choice is stale or conflicting.';
  end if;
  insert into app.telegram_deposit_platform_modes(
    customer_identity_id,platform_code,selected_from_inbound_event_id,
    selected_update_id,selected_at)
  values(v_scope.customer_identity_id,p_platform_code,p_origin_inbound_event_id,
    v_update_id,v_event.received_at)
  on conflict(customer_identity_id) do update set
    platform_code=excluded.platform_code,
    selected_from_inbound_event_id=excluded.selected_from_inbound_event_id,
    selected_update_id=excluded.selected_update_id,
    selected_at=excluded.selected_at,
    updated_at=pg_catalog.clock_timestamp()
  where app.telegram_deposit_platform_modes.selected_update_id<=excluded.selected_update_id
  returning platform_code into v_result;
  if v_result is null then raise exception 'The Telegram platform choice is stale.'; end if;
  insert into app.telegram_deposit_platform_selection_events(
    origin_inbound_event_id,customer_identity_id,selected_update_id,platform_code,selected_at
  ) values(p_origin_inbound_event_id,v_scope.customer_identity_id,v_update_id,
    p_platform_code,v_event.received_at)
  on conflict do nothing;
  select selection.* into v_selection
    from app.telegram_deposit_platform_selection_events selection
   where selection.customer_identity_id=v_scope.customer_identity_id
     and selection.selected_update_id=v_update_id;
  if v_selection.origin_inbound_event_id is distinct from p_origin_inbound_event_id
    or v_selection.platform_code is distinct from p_platform_code then
    raise exception 'The Telegram platform choice conflicts with its history.';
  end if;
  return v_result;
end;
$$;

alter table app.telegram_deposit_platform_mode_receipts
  drop constraint telegram_deposit_platform_mode_receipts_result_state_check;
alter table app.telegram_deposit_platform_mode_receipts
  add constraint telegram_deposit_platform_mode_receipts_result_state_check
  check (result_state in ('selected','none','cancelled','blocked_correction',
    'blocked_payment_session','selected_with_pending_onewin'));

create or replace function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(
  p_origin_inbound_event_id uuid
) returns table(state text,platform_code text,already_processed boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_receipt app.telegram_deposit_platform_mode_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_closed_duplicate_sessions integer := 0;
begin
  select * into v_scope from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select receipt.* into v_receipt from app.telegram_deposit_platform_mode_receipts receipt
   where receipt.origin_inbound_event_id=p_origin_inbound_event_id for update;
  if v_receipt.origin_inbound_event_id is not null then
    if v_receipt.customer_identity_id<>v_scope.customer_identity_id
      or v_receipt.action_kind<>'kemerbet_select' then
      raise exception 'The Telegram platform choice conflicts with its receipt.';
    end if;
    state:=v_receipt.result_state;
    platform_code:=v_receipt.result_platform_code;
    already_processed:=true;
    return next;
    return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id=p_origin_inbound_event_id
  ) then
    raise exception 'The Telegram event already has another action.';
  end if;
  -- Preserve the prior narrow terminal-duplicate release. It is already
  -- globally claimed and its duplicate notice was delivered; no unresolved
  -- payment, claim, or credit changes here.
  update app.onewin_payment_sessions payment_session
     set status='cancelled',status_changed_at=pg_catalog.clock_timestamp(),
         updated_at=pg_catalog.clock_timestamp()
   where payment_session.customer_identity_id=v_scope.customer_identity_id
     and payment_session.status in ('proof_pending','expired_review')
     and app.onewin_duplicate_session_return_eligible(payment_session.id);
  get diagnostics v_closed_duplicate_sessions = row_count;
  -- A correction or paid/uncertain 1win session retains its original route.
  -- A disposable initial User ID capture may be cancelled on this choice.
  select capture.* into v_capture from app.onewin_user_id_capture_sessions capture
   where capture.customer_identity_id=v_scope.customer_identity_id
     and capture.state in ('awaiting_first','awaiting_confirmation') for update;
  if exists (select 1 from app.onewin_payment_sessions payment_session
      where payment_session.customer_identity_id=v_scope.customer_identity_id
        and payment_session.status in
          ('active','proof_pending','expired_review','correction_pending'))
    or (v_capture.id is not null and v_capture.purpose='correction') then
    state:='selected_with_pending_onewin';
  elsif v_capture.id is not null then
    update app.onewin_user_id_capture_sessions capture
       set state='cancelled',staged_user_id=null,staged_inbound_event_id=null
     where capture.id=v_capture.id;
    state:='cancelled';
  else
    state:=case when v_closed_duplicate_sessions>0 then 'cancelled' else 'none' end;
  end if;
  platform_code:=app.set_telegram_deposit_platform_mode_for_event(
    p_origin_inbound_event_id,'kemerbet');
  insert into app.telegram_deposit_platform_mode_receipts(
    origin_inbound_event_id,customer_identity_id,action_kind,result_state,result_platform_code)
  values(p_origin_inbound_event_id,v_scope.customer_identity_id,
    'kemerbet_select',state,platform_code);
  already_processed:=false;
  return next;
end;
$$;

create or replace function app.probe_telegram_deposit_platform_mode(
  p_telegram_user_id bigint,p_private_chat_id bigint
) returns text language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare v_mode text;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Deposit platform probe is unavailable.';
  end if;
  if p_telegram_user_id is null or p_telegram_user_id<=0
    or p_private_chat_id is distinct from p_telegram_user_id then
    return 'kemerbet';
  end if;
  select mode.platform_code into v_mode
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id=telegram_identity.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
    left join app.telegram_deposit_platform_modes mode
      on mode.customer_identity_id=identity.id
   where telegram_identity.telegram_user_id=p_telegram_user_id
     and telegram_identity.private_chat_id=p_private_chat_id
     and identity.external_subject=p_telegram_user_id::text
     and identity.identity_kind='telegram'
     and identity.status='active' and customer.status='active';
  return coalesce(v_mode,'kemerbet');
end;
$$;

-- Existing one-win descriptors already call the probe for platform_code.
-- Their session columns therefore continue to describe the old session while
-- platform_code now describes the menu selected for the next proof.

-- The read-only descriptor is sent before the proof action for the same
-- Telegram update. Resolve that update's route without consuming it; the
-- later signed proof event and candidate trigger remain authoritative.
create function app.probe_telegram_deposit_platform_for_update(
  p_telegram_user_id bigint,p_private_chat_id bigint,p_telegram_update_id bigint
) returns text language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_identity_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Deposit proof route is unavailable.';
  end if;
  if p_telegram_user_id is null or p_telegram_user_id<=0
    or p_private_chat_id is distinct from p_telegram_user_id
    or p_telegram_update_id is null
    or p_telegram_update_id not between 0 and 9007199254740991 then
    raise exception 'The private Telegram proof update is unavailable.';
  end if;
  -- Also serializes first-contact identity creation and mode selection.
  perform app.lock_telegram_private_scope(p_telegram_user_id,p_private_chat_id);
  select identity.id into v_identity_id
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id=telegram_identity.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
   where telegram_identity.telegram_user_id=p_telegram_user_id
     and telegram_identity.private_chat_id=p_private_chat_id
     and identity.identity_kind='telegram' and identity.status='active'
     and customer.status='active'
     and identity.external_subject=p_telegram_user_id::text
   for share of identity;
  if v_identity_id is null then
    -- A customer's very first Telegram message can be a KemerBet proof.
    -- With no saved identity, no prior platform choice or 1win session exists.
    if not exists (select 1 from app.telegram_identities telegram_identity
        where telegram_identity.telegram_user_id=p_telegram_user_id) then
      return 'kemerbet';
    end if;
    raise exception 'The private Telegram proof identity is unavailable.';
  end if;
  return app.telegram_deposit_platform_at_update(v_identity_id,p_telegram_update_id);
end;
$$;

create table app.telegram_kemerbet_media_bindings (
  telegram_update_id bigint primary key check
    (telegram_update_id between 0 and 9007199254740991),
  private_chat_id bigint not null check
    (private_chat_id between 1 and 9007199254740991),
  -- NULL is reserved for a first-contact photo before the Telegram identity
  -- exists. Its private chat and update still establish an exact route.
  customer_identity_id uuid references app.customer_identities(id) on delete restrict,
  bound_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint telegram_kemerbet_media_bindings_job_fkey
    foreign key(telegram_update_id)
    references app.telegram_deposit_media_jobs(telegram_update_id)
    on delete cascade deferrable initially deferred
);
-- Queue retention removes the binding with its completed job after seven
-- days; block mutation while retained, but permit the FK's cleanup cascade.
create trigger telegram_kemerbet_media_bindings_immutable
  before update on app.telegram_kemerbet_media_bindings
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.telegram_kemerbet_media_bindings owner to postgres;
alter table app.telegram_kemerbet_media_bindings enable row level security;
alter table app.telegram_kemerbet_media_bindings force row level security;
revoke all on app.telegram_kemerbet_media_bindings
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

-- The shared queue must see the 1win binding at insert time, before any old
-- KemerBet worker can claim it. The foreign key still requires a real job by
-- transaction commit, so a failed enqueue cannot leave an orphan binding.
alter table app.onewin_telegram_media_bindings
  drop constraint onewin_telegram_media_bindings_telegram_update_id_fkey;
alter table app.onewin_telegram_media_bindings
  add constraint onewin_telegram_media_bindings_telegram_update_id_fkey
  foreign key(telegram_update_id)
  references app.telegram_deposit_media_jobs(telegram_update_id)
  on delete cascade deferrable initially deferred;
create or replace function app.enforce_onewin_telegram_media_binding()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not exists (
    select 1 from app.inbound_events event
      join app.customer_identities identity on identity.id=event.customer_identity_id
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id=identity.id
     where event.id=new.origin_inbound_event_id
       and event.channel='telegram'
       and event.telegram_update_id=new.telegram_update_id
       and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
       and identity.external_subject=telegram_identity.telegram_user_id::text
  ) then
    raise exception 'The 1win media binding does not match the Telegram update.';
  end if;
  return new;
end;
$$;

create or replace function app.enqueue_telegram_onewin_deposit_media(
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
    raise exception using errcode='22023',message='Invalid 1win media intake.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(174001921);
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  select event.telegram_update_id,telegram_identity.private_chat_id
    into v_update_id,v_chat_id
    from app.inbound_events event
    join app.customer_identities identity on identity.id=event.customer_identity_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=identity.id
   where event.id=p_origin_inbound_event_id
     and event.channel='telegram'
     and identity.identity_kind='telegram' and identity.status='active'
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
     and identity.external_subject=telegram_identity.telegram_user_id::text;
  if v_update_id is null or v_chat_id is null then
    raise exception 'The private Telegram media event is unavailable.';
  end if;
  select * into v_proof from app.bind_telegram_onewin_proof_event(
    p_origin_inbound_event_id,p_payment_session_id,p_provider_code,
    case when p_file_kind='pdf' then 'document' else 'photo' end
  );
  if v_proof.payment_session_id is distinct from p_payment_session_id
    or v_proof.provider_code is distinct from p_provider_code then
    raise exception 'The 1win media proof did not bind to its session.';
  end if;
  select binding.* into v_existing from app.onewin_telegram_media_bindings binding
   where binding.telegram_update_id=v_update_id for share;
  if v_existing.telegram_update_id is not null then
    if v_existing.origin_inbound_event_id<>p_origin_inbound_event_id
      or v_existing.payment_session_id<>p_payment_session_id
      or v_existing.provider_code<>p_provider_code then
      raise exception 'The replayed 1win media binding conflicts.';
    end if;
  else
    insert into app.onewin_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id,provider_code
    ) values(v_update_id,p_origin_inbound_event_id,p_payment_session_id,p_provider_code);
  end if;
  -- The exact 1win binding is now visible to the shared queue's BEFORE INSERT
  -- guard. The deferred foreign key requires the job before transaction commit.
  select * into v_enqueued from app.enqueue_telegram_deposit_media(
    v_update_id,v_chat_id,p_file_id,p_file_kind,p_file_size,p_caption,null
  );
  if v_enqueued.accepted is distinct from true then
    raise exception 'The 1win media queue is temporarily unavailable.';
  end if;
  update app.telegram_deposit_media_jobs job set selected_player_id=null
   where job.telegram_update_id=v_update_id;
  accepted:=true;
  newly_enqueued:=v_enqueued.newly_enqueued;
  media_update_id:=v_update_id;
  payment_session_id:=p_payment_session_id;
  return next;
end;
$$;

create function app.enqueue_telegram_kemerbet_deposit_media(
  p_update_id bigint,p_chat_id bigint,p_file_id text,p_file_kind text,
  p_file_size integer,p_caption text,p_prompt_player_id text
) returns table(accepted boolean,newly_enqueued boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_identity_id uuid;
  v_existing app.telegram_kemerbet_media_bindings%rowtype;
  v_enqueued record;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='KemerBet media intake is unavailable.';
  end if;
  accepted:=false; newly_enqueued:=false;
  if p_update_id is null or p_update_id not between 0 and 9007199254740991
    or p_chat_id is null or p_chat_id not between 1 and 9007199254740991 then
    return next; return;
  end if;
  -- The legacy enqueue takes the queue lock before the identity guard.
  perform pg_catalog.pg_advisory_xact_lock(174001921);
  perform app.lock_telegram_private_scope(p_chat_id,p_chat_id);
  select identity.id into v_identity_id
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id=telegram_identity.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
   where telegram_identity.private_chat_id=p_chat_id
     and telegram_identity.telegram_user_id=p_chat_id
     and identity.external_subject=p_chat_id::text
     and identity.identity_kind='telegram' and identity.status='active'
     and customer.status='active'
   for share of identity;
  if v_identity_id is null then
    if exists (select 1 from app.telegram_identities telegram_identity
        where telegram_identity.telegram_user_id=p_chat_id) then
      raise exception 'The private Telegram media identity is unavailable.';
    end if;
  elsif app.telegram_deposit_platform_at_update(v_identity_id,p_update_id)<>'kemerbet' then
    raise exception 'This Telegram media update does not belong to KemerBet.';
  end if;
  if exists (select 1 from app.onewin_telegram_media_bindings binding
      where binding.telegram_update_id=p_update_id)
    or exists (select 1 from app.onewin_payment_proof_event_bindings binding
      join app.inbound_events event on event.id=binding.origin_inbound_event_id
      where event.telegram_update_id=p_update_id) then
    raise exception 'This Telegram media update does not belong to KemerBet.';
  end if;
  select binding.* into v_existing from app.telegram_kemerbet_media_bindings binding
   where binding.telegram_update_id=p_update_id for share;
  if v_existing.telegram_update_id is not null then
    if v_existing.private_chat_id<>p_chat_id
      or (v_existing.customer_identity_id is not null
        and v_existing.customer_identity_id is distinct from v_identity_id) then
      raise exception 'The replayed KemerBet media binding conflicts.';
    end if;
  else
    insert into app.telegram_kemerbet_media_bindings(
      telegram_update_id,private_chat_id,customer_identity_id
    ) values(p_update_id,p_chat_id,v_identity_id);
  end if;
  select * into v_enqueued from app.enqueue_telegram_deposit_media(
    p_update_id,p_chat_id,p_file_id,p_file_kind,p_file_size,p_caption,p_prompt_player_id
  );
  if v_enqueued.accepted is distinct from true then
    raise exception 'The KemerBet media queue is temporarily unavailable.';
  end if;
  accepted:=true;
  newly_enqueued:=v_enqueued.newly_enqueued;
  return next;
end;
$$;

-- This protects old callers too: a direct legacy enqueue cannot bypass a
-- selected 1win route, and an unresolved 1win session requires exact media
-- binding before a KemerBet insert.
create or replace function app.guard_legacy_media_against_onewin_session()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_identity_id uuid;
  v_mode text;
  v_kemerbet_bound boolean;
  v_onewin_bound boolean;
begin
  select identity.id into v_identity_id
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id=telegram_identity.customer_identity_id
   where telegram_identity.private_chat_id=new.private_chat_id
     and telegram_identity.telegram_user_id=new.private_chat_id
     and identity.external_subject=new.private_chat_id::text
     and identity.identity_kind='telegram' and identity.status='active'
   for share of identity;
  if v_identity_id is null then
    -- Preserve legacy intake before a customer has finished onboarding. A
    -- 1win session cannot exist without this private Telegram identity.
    return new;
  end if;
  v_mode:=app.telegram_deposit_platform_at_update(v_identity_id,new.telegram_update_id);
  select exists (select 1 from app.telegram_kemerbet_media_bindings binding
      where binding.telegram_update_id=new.telegram_update_id
        and binding.private_chat_id=new.private_chat_id
        and (binding.customer_identity_id=v_identity_id
          or binding.customer_identity_id is null))
    into v_kemerbet_bound;
  select exists (
    select 1 from app.onewin_payment_proof_event_bindings binding
    join app.inbound_events event on event.id=binding.origin_inbound_event_id
    join app.onewin_payment_sessions payment_session
      on payment_session.id=binding.payment_session_id
   where event.telegram_update_id=new.telegram_update_id
     and payment_session.customer_identity_id=v_identity_id
     and payment_session.status in ('active','proof_pending','expired_review')
  ) into v_onewin_bound;
  if (v_mode='onewin' and (not v_onewin_bound or not exists (
      select 1 from app.onewin_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id)))
    or (v_mode='kemerbet' and (v_onewin_bound or exists (
      select 1 from app.onewin_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id)))
    or (v_mode='kemerbet' and not v_kemerbet_bound and exists (
      select 1 from app.onewin_payment_sessions payment_session
       where payment_session.customer_identity_id=v_identity_id
         and payment_session.status in
           ('active','proof_pending','expired_review','correction_pending')
    )) then
    raise exception 'The Telegram media update does not match its platform.';
  end if;
  return new;
end;
$$;

create function app.guard_telegram_proof_platform_at_submission()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_identity_id uuid;
  v_update_id bigint;
  v_platform text;
  v_provider_code text;
  v_fingerprint text;
begin
  if tg_table_name='onewin_payment_proof_event_bindings' then
    select event.customer_identity_id,event.telegram_update_id
      into v_identity_id,v_update_id from app.inbound_events event
     where event.id=new.origin_inbound_event_id and event.channel='telegram';
    if v_identity_id is null or v_update_id is null
      or app.telegram_deposit_platform_at_update(v_identity_id,v_update_id)<>'onewin'
      or exists (select 1 from app.telegram_kemerbet_media_bindings binding
        where binding.telegram_update_id=v_update_id) then
      raise exception 'This Telegram proof update does not belong to 1win.';
    end if;
    return new;
  end if;
  select event.customer_identity_id,event.telegram_update_id
    into v_identity_id,v_update_id from app.inbound_events event
   where event.id=new.origin_inbound_event_id and event.channel='telegram';
  select platform.code into v_platform from app.platforms platform
   where platform.id=new.platform_id;
  if v_identity_id is null or v_update_id is null
    or v_identity_id is distinct from new.origin_identity_id
    or v_platform is distinct from 'kemerbet'
    or app.telegram_deposit_platform_at_update(v_identity_id,v_update_id)<>'kemerbet'
    or exists (select 1 from app.onewin_payment_proof_event_bindings binding
      where binding.origin_inbound_event_id=new.origin_inbound_event_id)
    or exists (select 1 from app.onewin_telegram_media_bindings binding
      where binding.telegram_update_id=v_update_id) then
    raise exception 'This Telegram proof update does not belong to KemerBet.';
  end if;
  if tg_table_name='cbe_bank_deposit_candidates' then
    v_provider_code:='cbe_bank';
  else
    v_provider_code:=new.provider_code;
  end if;
  v_fingerprint:=new.reference_fingerprint;
  -- Serialize with 1win candidate capture for the same incoming payment.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'onewin:proof:'||v_provider_code||':'||v_fingerprint,20270101));
  if exists (select 1 from app.onewin_payment_proof_candidates candidate
      where candidate.provider_code=v_provider_code
        and candidate.reference_fingerprint=v_fingerprint) then
    raise exception 'This payment reference already has a 1win proof.';
  end if;
  return new;
end;
$$;
create trigger receiver_sms_candidate_platform_at_submission
  before insert on app.receiver_sms_deposit_candidates
  for each row execute function app.guard_telegram_proof_platform_at_submission();
-- The post-cutover disposable SQL catalog omits the older CBE Bank schema;
-- production and the full baseline have it. Add the guard where it exists.
do $$
begin
  if pg_catalog.to_regclass('app.cbe_bank_deposit_candidates') is not null then
    execute 'create trigger cbe_bank_candidate_platform_at_submission '
      || 'before insert on app.cbe_bank_deposit_candidates '
      || 'for each row execute function app.guard_telegram_proof_platform_at_submission()';
  end if;
end;
$$;
create trigger onewin_proof_platform_at_submission
  before insert on app.onewin_payment_proof_event_bindings
  for each row execute function app.guard_telegram_proof_platform_at_submission();

alter function app.telegram_deposit_platform_at_update(uuid,bigint) owner to postgres;
alter function app.set_telegram_deposit_platform_mode_for_event(uuid,text) owner to postgres;
alter function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid) owner to postgres;
alter function app.probe_telegram_deposit_platform_mode(bigint,bigint) owner to postgres;
alter function app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint) owner to postgres;
alter function app.enqueue_telegram_kemerbet_deposit_media(
  bigint,bigint,text,text,integer,text,text) owner to postgres;
alter function app.enforce_onewin_telegram_media_binding() owner to postgres;
alter function app.enqueue_telegram_onewin_deposit_media(
  uuid,uuid,text,text,text,integer,text) owner to postgres;
alter function app.guard_legacy_media_against_onewin_session() owner to postgres;
alter function app.guard_telegram_proof_platform_at_submission() owner to postgres;
revoke all on function app.telegram_deposit_platform_at_update(uuid,bigint),
  app.set_telegram_deposit_platform_mode_for_event(uuid,text),
  app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid),
  app.probe_telegram_deposit_platform_mode(bigint,bigint),
  app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint),
  app.enqueue_telegram_kemerbet_deposit_media(bigint,bigint,text,text,integer,text,text),
  app.enforce_onewin_telegram_media_binding(),
  app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text),
  app.guard_legacy_media_against_onewin_session(),
  app.guard_telegram_proof_platform_at_submission()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
grant execute on function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid),
  app.probe_telegram_deposit_platform_mode(bigint,bigint),
  app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint),
  app.enqueue_telegram_kemerbet_deposit_media(bigint,bigint,text,text,integer,text,text),
  app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text)
  to fetanagent_player_actions_runtime;
commit;
