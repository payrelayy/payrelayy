-- Protect the dormant 1win account workflow at the table boundary. Financial
-- target and attempt rows remain impossible until a separately reviewed route.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create function app.guard_onewin_user_id_capture_session()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_confirmed app.onewin_confirmed_user_ids%rowtype;
begin
  if not exists (
    select 1 from app.customer_identities identity
      join app.customers customer on customer.id = identity.customer_id
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id = identity.id
     where identity.id = new.customer_identity_id
       and identity.customer_id = new.customer_id
       and identity.identity_kind = 'telegram'
       and identity.status = 'active' and customer.status = 'active'
       and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
       and identity.external_subject = telegram_identity.telegram_user_id::text
  ) then
    raise exception 'The 1win capture must belong to an active private Telegram customer.';
  end if;
  if tg_op = 'INSERT' then
    if new.state <> 'awaiting_first' or new.staged_user_id is not null
      or new.staged_inbound_event_id is not null
      or new.confirmed_selection_id is not null then
      raise exception 'The 1win capture must begin before the first ID entry.';
    end if;
    if new.purpose = 'correction' and not app.onewin_correction_intent_eligible(
      new.correction_deposit_intent_id, new.customer_id, new.customer_identity_id
    ) then
      raise exception 'The 1win correction is not bound to a proven invalid-ID payment.';
    end if;
  else
    if new.id is distinct from old.id
      or new.customer_id is distinct from old.customer_id
      or new.customer_identity_id is distinct from old.customer_identity_id
      or new.purpose is distinct from old.purpose
      or new.correction_deposit_intent_id is distinct from old.correction_deposit_intent_id
      or new.created_at is distinct from old.created_at
      or old.state in ('confirmed', 'cancelled')
      or not (
        (old.state = 'awaiting_first' and new.state in ('awaiting_confirmation', 'cancelled'))
        or (old.state = 'awaiting_confirmation'
          and new.state in ('awaiting_first', 'confirmed', 'cancelled'))
      ) then
      raise exception 'The 1win capture binding or phase cannot change.';
    end if;
    if new.state = 'awaiting_confirmation' then
      if not exists (
        select 1 from app.inbound_events event
         where event.id = new.staged_inbound_event_id
           and event.channel = 'telegram'
           and event.customer_identity_id = new.customer_identity_id
           and event.processed_at is null
      ) then
        raise exception 'The first 1win ID event does not belong to this customer.';
      end if;
    elsif new.state = 'confirmed' then
      select selection.* into v_confirmed
        from app.onewin_confirmed_user_ids selection
       where selection.id = new.confirmed_selection_id;
      if v_confirmed.id is null
        or v_confirmed.capture_id <> new.id
        or v_confirmed.customer_id <> new.customer_id
        or v_confirmed.customer_identity_id <> new.customer_identity_id
        or v_confirmed.purpose <> new.purpose
        or v_confirmed.correction_deposit_intent_id
          is distinct from new.correction_deposit_intent_id then
        raise exception 'The 1win confirmation does not match its capture.';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create function app.guard_onewin_confirmed_user_id()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_capture app.onewin_user_id_capture_sessions%rowtype;
begin
  select capture.* into v_capture
    from app.onewin_user_id_capture_sessions capture
   where capture.id = new.capture_id
   for update;
  if v_capture.id is null
    or v_capture.state <> 'awaiting_confirmation'
    or v_capture.customer_id <> new.customer_id
    or v_capture.customer_identity_id <> new.customer_identity_id
    or v_capture.purpose <> new.purpose
    or v_capture.correction_deposit_intent_id
      is distinct from new.correction_deposit_intent_id
    or v_capture.staged_user_id <> new.user_id
    or v_capture.staged_inbound_event_id <> new.first_inbound_event_id
    or not exists (
      select 1 from app.inbound_events first_event
       where first_event.id = new.first_inbound_event_id
         and first_event.channel = 'telegram'
         and first_event.customer_identity_id = new.customer_identity_id
         and first_event.processed_at is not null
    )
    or not exists (
      select 1 from app.inbound_events confirm_event
       where confirm_event.id = new.confirmation_inbound_event_id
         and confirm_event.channel = 'telegram'
         and confirm_event.customer_identity_id = new.customer_identity_id
         and confirm_event.processed_at is null
    ) then
    raise exception 'The 1win User ID confirmation does not match two private events.';
  end if;
  if new.purpose = 'correction' and not app.onewin_correction_intent_eligible(
    new.correction_deposit_intent_id, new.customer_id, new.customer_identity_id
  ) then
    raise exception 'The original 1win payment cannot be retargeted.';
  end if;
  if new.purpose = 'correction' and exists (
    select 1 from app.onewin_api_credit_attempts rejected
      join app.onewin_credit_targets target on target.id=rejected.target_id
      join app.onewin_confirmed_user_ids previous on previous.id=target.selection_id
     where target.deposit_intent_id=new.correction_deposit_intent_id
       and rejected.status='invalid_user_id'
       and previous.user_id=new.user_id
  ) then
    raise exception 'Enter a different 1win User ID; this ID was rejected.';
  end if;
  return new;
end;
$$;

create function app.reject_inert_onewin_financial_row()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  raise exception using errcode = '42501',
    message = 'The 1win financial route is not activated.';
end;
$$;

create trigger onewin_capture_binding_guard
  before insert or update on app.onewin_user_id_capture_sessions
  for each row execute function app.guard_onewin_user_id_capture_session();
create trigger onewin_selection_binding_guard
  before insert on app.onewin_confirmed_user_ids
  for each row execute function app.guard_onewin_confirmed_user_id();
create trigger onewin_target_inert_guard
  before insert on app.onewin_credit_targets
  for each row execute function app.reject_inert_onewin_financial_row();
create trigger onewin_attempt_inert_guard
  before insert or update on app.onewin_api_credit_attempts
  for each row execute function app.reject_inert_onewin_financial_row();

alter function app.guard_onewin_user_id_capture_session() owner to postgres;
alter function app.guard_onewin_confirmed_user_id() owner to postgres;
alter function app.reject_inert_onewin_financial_row() owner to postgres;
revoke all on function app.guard_onewin_user_id_capture_session(),
  app.guard_onewin_confirmed_user_id(), app.reject_inert_onewin_financial_row()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
