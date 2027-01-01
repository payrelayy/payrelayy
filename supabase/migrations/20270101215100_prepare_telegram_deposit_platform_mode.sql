-- Private conversation scope for overlapping numeric KemerBet and 1win IDs.
-- Absent row means the legacy KemerBet flow. No runtime grant in this migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.telegram_deposit_platform_modes (
  customer_identity_id uuid primary key references app.customer_identities(id) on delete restrict,
  platform_code text not null check (platform_code in ('kemerbet','onewin')),
  selected_from_inbound_event_id uuid not null references app.inbound_events(id) on delete restrict,
  selected_update_id bigint not null check (selected_update_id >= 0),
  selected_at timestamptz not null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table app.telegram_deposit_platform_modes owner to postgres;
alter table app.telegram_deposit_platform_modes enable row level security;
alter table app.telegram_deposit_platform_modes force row level security;
revoke all on app.telegram_deposit_platform_modes from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.telegram_deposit_platform_mode_receipts (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  action_kind text not null check (action_kind in ('onewin_select','kemerbet_select')),
  result_state text not null check (result_state in
    ('selected','none','cancelled','blocked_correction','blocked_payment_session')),
  result_platform_code text not null check (result_platform_code in ('kemerbet','onewin')),
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table app.telegram_deposit_platform_mode_receipts owner to postgres;
alter table app.telegram_deposit_platform_mode_receipts enable row level security;
alter table app.telegram_deposit_platform_mode_receipts force row level security;
revoke all on app.telegram_deposit_platform_mode_receipts from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.set_telegram_deposit_platform_mode_for_event(
  p_origin_inbound_event_id uuid,p_platform_code text
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_existing app.telegram_deposit_platform_modes%rowtype;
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
    and v_existing.selected_update_id > v_update_id then
    raise exception 'The Telegram platform choice is stale.';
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
  where app.telegram_deposit_platform_modes.selected_update_id <= excluded.selected_update_id;
  select mode.platform_code into v_result from app.telegram_deposit_platform_modes mode
   where mode.customer_identity_id=v_scope.customer_identity_id;
  return v_result;
end;
$$;

create function app.select_telegram_onewin_platform_mode(p_origin_inbound_event_id uuid)
returns table(platform_code text,already_processed boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_receipt app.telegram_deposit_platform_mode_receipts%rowtype;
begin
  select * into v_scope from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select receipt.* into v_receipt from app.telegram_deposit_platform_mode_receipts receipt
   where receipt.origin_inbound_event_id=p_origin_inbound_event_id for update;
  if v_receipt.origin_inbound_event_id is not null then
    if v_receipt.customer_identity_id<>v_scope.customer_identity_id
      or v_receipt.action_kind<>'onewin_select' then
      raise exception 'The Telegram platform choice conflicts with its receipt.';
    end if;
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
  platform_code:=app.set_telegram_deposit_platform_mode_for_event(
    p_origin_inbound_event_id,'onewin');
  insert into app.telegram_deposit_platform_mode_receipts(
    origin_inbound_event_id,customer_identity_id,action_kind,result_state,result_platform_code)
  values(p_origin_inbound_event_id,v_scope.customer_identity_id,'onewin_select','selected',platform_code);
  already_processed:=false;
  return next;
end;
$$;

create function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(
  p_origin_inbound_event_id uuid
) returns table(state text,platform_code text,already_processed boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_receipt app.telegram_deposit_platform_mode_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_event app.inbound_events%rowtype;
  v_mode app.telegram_deposit_platform_modes%rowtype;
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
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if v_event.external_event_id !~ '^update:[0-9]{1,16}$' then
    raise exception 'The Telegram update ID is unavailable.';
  end if;
  select mode.* into v_mode from app.telegram_deposit_platform_modes mode
   where mode.customer_identity_id=v_scope.customer_identity_id for update;
  if v_mode.customer_identity_id is not null
    and v_mode.selected_update_id > pg_catalog.substring(v_event.external_event_id,8)::bigint then
    raise exception 'The Telegram platform choice is stale.';
  end if;
  if exists (select 1 from app.onewin_payment_sessions payment_session
    where payment_session.customer_identity_id=v_scope.customer_identity_id
      and payment_session.status in ('active','proof_pending','expired_review','correction_pending')) then
    state:='blocked_payment_session';
    platform_code:='onewin';
  else
    select capture.* into v_capture from app.onewin_user_id_capture_sessions capture
     where capture.customer_identity_id=v_scope.customer_identity_id
       and capture.state in ('awaiting_first','awaiting_confirmation') for update;
    if v_capture.id is not null and v_capture.purpose='correction' then
      state:='blocked_correction';
      platform_code:='onewin';
    else
      if v_capture.id is not null then
        update app.onewin_user_id_capture_sessions capture
           set state='cancelled',staged_user_id=null,staged_inbound_event_id=null
         where capture.id=v_capture.id;
        state:='cancelled';
      else
        state:='none';
      end if;
      platform_code:=app.set_telegram_deposit_platform_mode_for_event(
        p_origin_inbound_event_id,'kemerbet');
    end if;
  end if;
  insert into app.telegram_deposit_platform_mode_receipts(
    origin_inbound_event_id,customer_identity_id,action_kind,result_state,result_platform_code)
  values(p_origin_inbound_event_id,v_scope.customer_identity_id,
    'kemerbet_select',state,platform_code);
  already_processed:=false;
  return next;
end;
$$;

create function app.probe_telegram_deposit_platform_mode(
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
  select case
      when exists (select 1 from app.onewin_payment_sessions payment_session
        where payment_session.customer_identity_id=identity.id
          and payment_session.status in
            ('active','proof_pending','expired_review','correction_pending')) then 'onewin'
      when exists (select 1 from app.onewin_user_id_capture_sessions capture
        where capture.customer_identity_id=identity.id
          and capture.state in ('awaiting_first','awaiting_confirmation')) then 'onewin'
      else coalesce(mode.platform_code,'kemerbet') end
    into v_mode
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

create function app.set_onewin_mode_after_explicit_receipt()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform app.set_telegram_deposit_platform_mode_for_event(
    new.origin_inbound_event_id,'onewin');
  return new;
end;
$$;
create trigger onewin_begin_selects_platform
  after insert on app.onewin_user_id_action_receipts
  for each row when (new.action_kind='begin')
  execute function app.set_onewin_mode_after_explicit_receipt();
create trigger onewin_method_selects_platform
  after insert on app.onewin_payment_method_action_receipts
  for each row execute function app.set_onewin_mode_after_explicit_receipt();

alter function app.set_telegram_deposit_platform_mode_for_event(uuid,text) owner to postgres;
alter function app.select_telegram_onewin_platform_mode(uuid) owner to postgres;
alter function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid) owner to postgres;
alter function app.probe_telegram_deposit_platform_mode(bigint,bigint) owner to postgres;
alter function app.set_onewin_mode_after_explicit_receipt() owner to postgres;
revoke all on function app.set_telegram_deposit_platform_mode_for_event(uuid,text)
  from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.select_telegram_onewin_platform_mode(uuid)
  from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)
  from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.probe_telegram_deposit_platform_mode(bigint,bigint)
  from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.set_onewin_mode_after_explicit_receipt()
  from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime;
commit;
