-- Dormant, SQL-owned two-message 1win User ID confirmation. The functions are
-- not granted to a runtime in this release. They do not open a deposit intent,
-- claim a payment, or authorize a credit.

begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

create function app.onewin_private_telegram_event_scope(p_origin_inbound_event_id uuid)
returns table(customer_id uuid, customer_identity_id uuid, processed_at timestamptz)
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501',
      message = '1win User ID capture is unavailable.';
  end if;
  if p_origin_inbound_event_id is null then
    raise exception 'The Telegram inbound event is required.';
  end if;
  perform app.lock_telegram_inbound_event_scope(p_origin_inbound_event_id);
  return query
    select identity.customer_id, identity.id, inbound_event.processed_at
      from app.inbound_events inbound_event
      join app.customer_identities identity
        on identity.id = inbound_event.customer_identity_id
      join app.customers customer on customer.id = identity.customer_id
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id = identity.id
       and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
       and identity.external_subject = telegram_identity.telegram_user_id::text
     where inbound_event.id = p_origin_inbound_event_id
       and inbound_event.channel = 'telegram'
       and identity.identity_kind = 'telegram'
       and identity.status = 'active' and customer.status = 'active'
     for update of inbound_event, identity, customer, telegram_identity;
  if not found then
    raise exception 'The private Telegram identity is unavailable.';
  end if;
end;
$$;

create function app.onewin_correction_intent_eligible(
  p_deposit_intent_id uuid,
  p_customer_id uuid,
  p_customer_identity_id uuid
)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select exists (
    select 1
      from app.deposit_intents intent
      join app.platforms platform on platform.id = intent.platform_id
      join app.deposit_payment_claims payment_claim
        on payment_claim.deposit_intent_id = intent.id
      join app.onewin_credit_targets first_target
        on first_target.payment_claim_id = payment_claim.id
       and first_target.deposit_intent_id = intent.id
       and first_target.target_version = 1
      join app.onewin_confirmed_user_ids original_selection
        on original_selection.id = first_target.selection_id
     where intent.id = p_deposit_intent_id
       and intent.customer_id = p_customer_id
       and original_selection.customer_id = p_customer_id
       and original_selection.customer_identity_id = p_customer_identity_id
       and original_selection.purpose = 'selection'
       and platform.code = 'onewin'
       and exists (
         select 1 from app.onewin_api_credit_attempts attempt
          where attempt.payment_claim_id = payment_claim.id
            and attempt.status = 'invalid_user_id'
       )
       and not exists (
         select 1 from app.onewin_api_credit_attempts attempt
          where attempt.payment_claim_id = payment_claim.id
            and attempt.status <> 'invalid_user_id'
       )
       and not exists (
         select 1 from app.onewin_confirmed_user_ids corrected_selection
          where corrected_selection.correction_deposit_intent_id = intent.id
            and corrected_selection.customer_identity_id = p_customer_identity_id
            and corrected_selection.confirmed_at > (
              select pg_catalog.max(attempt.resolved_at)
                from app.onewin_api_credit_attempts attempt
               where attempt.payment_claim_id = payment_claim.id
                 and attempt.status = 'invalid_user_id'
            )
       )
  );
$$;

create function app.begin_telegram_onewin_user_id_capture(
  p_origin_inbound_event_id uuid
)
returns table(
  capture_id uuid,
  purpose text,
  state text,
  already_processed boolean
)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_scope record;
  v_receipt app.onewin_user_id_action_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_correction_intents uuid[];
  v_correction_intent_id uuid;
  v_now timestamptz;
begin
  select * into v_scope
    from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select receipt.* into v_receipt
    from app.onewin_user_id_action_receipts receipt
   where receipt.origin_inbound_event_id = p_origin_inbound_event_id
   for update;
  if found then
    select capture.* into v_capture
      from app.onewin_user_id_capture_sessions capture
     where capture.id = v_receipt.capture_id;
    if v_receipt.action_kind <> 'begin'
      or v_capture.customer_identity_id <> v_scope.customer_identity_id
      or v_capture.customer_id <> v_scope.customer_id
      or v_scope.processed_at is null then
      raise exception 'The replayed 1win capture request conflicts with its receipt.';
    end if;
    capture_id := v_capture.id;
    purpose := v_capture.purpose;
    state := v_receipt.result_state;
    already_processed := true;
    return next;
    return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id = p_origin_inbound_event_id
  ) then
    raise exception 'The Telegram event already has another action.';
  end if;

  select array(
    select intent.id
      from app.deposit_intents intent
     where intent.customer_id = v_scope.customer_id
       and app.onewin_correction_intent_eligible(
         intent.id, v_scope.customer_id, v_scope.customer_identity_id)
     order by intent.created_at, intent.id
     limit 2
  ) into v_correction_intents;
  if pg_catalog.cardinality(v_correction_intents) > 1 then
    raise exception 'More than one 1win correction needs Owner review.';
  end if;
  v_correction_intent_id := v_correction_intents[1];

  select capture.* into v_capture
    from app.onewin_user_id_capture_sessions capture
   where capture.customer_identity_id = v_scope.customer_identity_id
     and capture.state in ('awaiting_first', 'awaiting_confirmation')
   for update;
  if v_correction_intent_id is null then
    if v_capture.id is not null and v_capture.purpose = 'correction' then
      raise exception 'A 1win credited-payment ID correction is still pending.';
    end if;
    if v_capture.id is not null then
      update app.onewin_user_id_capture_sessions capture
         set state = 'cancelled', staged_user_id = null,
             staged_inbound_event_id = null
       where capture.id = v_capture.id;
    end if;
    insert into app.onewin_user_id_capture_sessions(
      customer_id, customer_identity_id, purpose
    ) values (v_scope.customer_id, v_scope.customer_identity_id, 'selection')
    returning * into v_capture;
  else
    if v_capture.id is not null
      and v_capture.purpose = 'correction'
      and v_capture.correction_deposit_intent_id <> v_correction_intent_id then
      raise exception 'A different 1win ID correction is still pending.';
    end if;
    if v_capture.id is not null and v_capture.purpose = 'selection' then
      update app.onewin_user_id_capture_sessions capture
         set state = 'cancelled', staged_user_id = null,
             staged_inbound_event_id = null
       where capture.id = v_capture.id;
      v_capture.id := null;
    end if;
    if v_capture.id is null then
      insert into app.onewin_user_id_capture_sessions(
        customer_id, customer_identity_id, purpose,
        correction_deposit_intent_id
      ) values (
        v_scope.customer_id, v_scope.customer_identity_id, 'correction',
        v_correction_intent_id
      ) returning * into v_capture;
    end if;
  end if;

  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  update app.inbound_events inbound_event
     set processed_at = v_now, processing_error_code = null
   where inbound_event.id = p_origin_inbound_event_id
     and inbound_event.processed_at is null;
  if not found then
    raise exception 'The 1win capture request was not recorded.';
  end if;
  insert into app.onewin_user_id_action_receipts(
    origin_inbound_event_id, capture_id, action_kind, result_state
  ) values (
    p_origin_inbound_event_id, v_capture.id, 'begin', v_capture.state
  );
  capture_id := v_capture.id;
  purpose := v_capture.purpose;
  state := v_capture.state;
  already_processed := false;
  return next;
end;
$$;

create function app.submit_telegram_onewin_user_id(
  p_origin_inbound_event_id uuid,
  p_user_id text,
  p_semantic_input_hmac text
)
returns table(
  capture_id uuid,
  purpose text,
  state text,
  selection_id uuid,
  user_id text,
  correction_intent_id uuid,
  already_processed boolean
)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_scope record;
  v_receipt app.onewin_user_id_action_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_selection_id uuid;
  v_now timestamptz;
begin
  if p_user_id is null or p_user_id !~ '^[1-9][0-9]{0,14}$'
    or p_semantic_input_hmac is null
    or p_semantic_input_hmac !~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$' then
    raise exception 'The 1win User ID input is invalid.';
  end if;
  select * into v_scope
    from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select receipt.* into v_receipt
    from app.onewin_user_id_action_receipts receipt
   where receipt.origin_inbound_event_id = p_origin_inbound_event_id
   for update;
  if found then
    select capture.* into v_capture
      from app.onewin_user_id_capture_sessions capture
     where capture.id = v_receipt.capture_id;
    if v_receipt.action_kind <> 'submit'
      or v_receipt.semantic_input_hmac <> p_semantic_input_hmac
      or v_receipt.submitted_user_id <> p_user_id
      or v_capture.customer_identity_id <> v_scope.customer_identity_id
      or v_capture.customer_id <> v_scope.customer_id
      or v_scope.processed_at is null then
      raise exception 'The replayed 1win User ID input conflicts with its receipt.';
    end if;
    capture_id := v_capture.id;
    purpose := v_capture.purpose;
    state := v_receipt.result_state;
    selection_id := v_receipt.selection_id;
    user_id := case when state = 'mismatch' then null else v_receipt.submitted_user_id end;
    correction_intent_id := v_capture.correction_deposit_intent_id;
    already_processed := true;
    return next;
    return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id = p_origin_inbound_event_id
  ) then
    raise exception 'The Telegram event already has another action.';
  end if;
  select capture.* into v_capture
    from app.onewin_user_id_capture_sessions capture
   where capture.customer_identity_id = v_scope.customer_identity_id
     and capture.state in ('awaiting_first', 'awaiting_confirmation')
   for update;
  if v_capture.id is null or v_capture.customer_id <> v_scope.customer_id then
    raise exception 'Start the 1win User ID prompt before entering an ID.';
  end if;
  if v_capture.purpose = 'correction' and not app.onewin_correction_intent_eligible(
    v_capture.correction_deposit_intent_id,
    v_scope.customer_id,
    v_scope.customer_identity_id
  ) then
    raise exception 'The original 1win payment is no longer eligible for ID correction.';
  end if;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  if v_capture.state = 'awaiting_first' then
    update app.onewin_user_id_capture_sessions capture
       set state = 'awaiting_confirmation', staged_user_id = p_user_id,
           staged_inbound_event_id = p_origin_inbound_event_id
     where capture.id = v_capture.id;
    state := 'awaiting_confirmation';
  elsif v_capture.staged_user_id <> p_user_id then
    update app.onewin_user_id_capture_sessions capture
       set state = 'awaiting_first', staged_user_id = null,
           staged_inbound_event_id = null
     where capture.id = v_capture.id;
    state := 'mismatch';
  else
    insert into app.onewin_confirmed_user_ids(
      capture_id, customer_id, customer_identity_id, purpose,
      correction_deposit_intent_id, user_id, first_inbound_event_id,
      confirmation_inbound_event_id, confirmed_at
    ) values (
      v_capture.id, v_scope.customer_id, v_scope.customer_identity_id,
      v_capture.purpose, v_capture.correction_deposit_intent_id,
      p_user_id, v_capture.staged_inbound_event_id,
      p_origin_inbound_event_id, v_now
    ) returning id into v_selection_id;
    update app.onewin_user_id_capture_sessions capture
       set state = 'confirmed', staged_user_id = null,
           staged_inbound_event_id = null,
           confirmed_selection_id = v_selection_id
     where capture.id = v_capture.id;
    state := 'confirmed';
  end if;
  update app.inbound_events inbound_event
     set processed_at = v_now, processing_error_code = null
   where inbound_event.id = p_origin_inbound_event_id
     and inbound_event.processed_at is null;
  if not found then
    raise exception 'The 1win User ID input was not recorded.';
  end if;
  insert into app.onewin_user_id_action_receipts(
    origin_inbound_event_id, capture_id, action_kind,
    semantic_input_hmac, submitted_user_id, result_state, selection_id
  ) values (
    p_origin_inbound_event_id, v_capture.id, 'submit',
    p_semantic_input_hmac, p_user_id, state, v_selection_id
  );
  capture_id := v_capture.id;
  purpose := v_capture.purpose;
  selection_id := v_selection_id;
  user_id := case when state = 'mismatch' then null else p_user_id end;
  correction_intent_id := v_capture.correction_deposit_intent_id;
  already_processed := false;
  return next;
end;
$$;

create function app.get_telegram_onewin_menu(p_origin_inbound_event_id uuid)
returns table(
  selection_id uuid,
  user_id text,
  available_provider_codes text[]
)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_identity_id uuid;
  v_customer_id uuid;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = '1win menu is unavailable.';
  end if;
  select identity.id, identity.customer_id
    into v_identity_id, v_customer_id
    from app.inbound_events inbound_event
    join app.customer_identities identity
      on identity.id = inbound_event.customer_identity_id
    join app.customers customer on customer.id = identity.customer_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id = identity.id
     and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
     and identity.external_subject = telegram_identity.telegram_user_id::text
   where inbound_event.id = p_origin_inbound_event_id
     and inbound_event.channel = 'telegram'
     and identity.identity_kind = 'telegram'
     and identity.status = 'active' and customer.status = 'active';
  if v_identity_id is null then
    raise exception 'The private Telegram identity is unavailable.';
  end if;
  select selection.id, selection.user_id
    into selection_id, user_id
    from app.onewin_confirmed_user_ids selection
   where selection.customer_identity_id = v_identity_id
     and selection.customer_id = v_customer_id
     and selection.purpose = 'selection'
   order by selection.confirmed_at desc, selection.id desc
   limit 1;
  -- The preparation route has a database CHECK preventing activation. A later
  -- guarded migration must replace this function with exact per-method gates.
  available_provider_codes := array[]::text[];
  return next;
end;
$$;

create function app.probe_telegram_onewin_capture(
  p_telegram_user_id bigint,
  p_private_chat_id bigint
)
returns boolean language plpgsql stable security definer set search_path = pg_catalog
as $$
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = '1win capture probe is unavailable.';
  end if;
  if p_telegram_user_id is null or p_telegram_user_id <= 0
    or p_private_chat_id is distinct from p_telegram_user_id then
    return false;
  end if;
  return exists (
    select 1 from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id = telegram_identity.customer_identity_id
    join app.customers customer on customer.id = identity.customer_id
    join app.onewin_user_id_capture_sessions capture
      on capture.customer_identity_id = identity.id
     and capture.customer_id = identity.customer_id
     and capture.state in ('awaiting_first', 'awaiting_confirmation')
    where telegram_identity.telegram_user_id = p_telegram_user_id
      and telegram_identity.private_chat_id = p_private_chat_id
      and identity.external_subject = p_telegram_user_id::text
      and identity.identity_kind = 'telegram'
      and identity.status = 'active' and customer.status = 'active'
  );
end;
$$;

alter function app.onewin_private_telegram_event_scope(uuid) owner to postgres;
alter function app.onewin_correction_intent_eligible(uuid,uuid,uuid) owner to postgres;
alter function app.begin_telegram_onewin_user_id_capture(uuid) owner to postgres;
alter function app.submit_telegram_onewin_user_id(uuid,text,text) owner to postgres;
alter function app.get_telegram_onewin_menu(uuid) owner to postgres;
alter function app.probe_telegram_onewin_capture(bigint,bigint) owner to postgres;
revoke all on function app.onewin_private_telegram_event_scope(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
revoke all on function app.onewin_correction_intent_eligible(uuid,uuid,uuid)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
revoke all on function app.begin_telegram_onewin_user_id_capture(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
revoke all on function app.submit_telegram_onewin_user_id(uuid,text,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
revoke all on function app.get_telegram_onewin_menu(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
revoke all on function app.probe_telegram_onewin_capture(bigint,bigint)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

comment on function app.submit_telegram_onewin_user_id(uuid,text,text) is
  'Dormant private 1win provisional User ID staging and two-message confirmation. No payment or platform credit authority.';
commit;
