-- A submitted 1win proof keeps its original request, source and User ID while
-- another payment instruction can open for the same Telegram customer. A
-- queued image freezes the saved ID before OCR; an unsubmitted card may still
-- be refreshed at the next Deposit action. One-use claims and credit fences
-- remain on their original sessions.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

drop index app.onewin_payment_sessions_one_active_identity_idx;
create unique index onewin_payment_sessions_one_active_identity_idx
  on app.onewin_payment_sessions(customer_identity_id) where status='active';

create function app.onewin_saved_selection_at_telegram_update(
  p_customer_identity_id uuid,p_telegram_update_id bigint
) returns uuid language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select selection.id from app.onewin_confirmed_user_ids selection
    join app.inbound_events confirmation
      on confirmation.id=selection.confirmation_inbound_event_id
   where selection.customer_identity_id=p_customer_identity_id
     and selection.purpose='selection'
     and confirmation.channel='telegram'
     and confirmation.telegram_update_id<=p_telegram_update_id
   order by confirmation.telegram_update_id desc,selection.id desc limit 1;
$$;
alter function app.onewin_saved_selection_at_telegram_update(uuid,bigint)
  owner to postgres;
revoke all on function app.onewin_saved_selection_at_telegram_update(uuid,bigint)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

alter table app.onewin_payment_sessions
  add column selection_event_id uuid references app.inbound_events(id) on delete restrict;
alter table app.onewin_payment_sessions
  add column derived_from_request_id uuid
    references app.onewin_combined_requests(payment_session_id) on delete restrict;
alter table app.onewin_combined_telegram_media_bindings
  add column saved_selection_id uuid references app.onewin_confirmed_user_ids(id)
    on delete restrict;

-- A receipt after an ID change needs its own request. Copy only the receiver
-- revisions frozen on the displayed card; a later receiver rotation cannot
-- silently replace them. A stale or Off source remains review-only downstream.
create or replace function app.enforce_onewin_combined_source_snapshot()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_session app.onewin_payment_sessions%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_original app.onewin_combined_request_sources%rowtype;
begin
  select session.* into v_session from app.onewin_payment_sessions session
    join app.onewin_combined_requests request
      on request.payment_session_id=session.id
   where session.id=new.payment_session_id
     and request.customer_identity_id=session.customer_identity_id
     and session.status in ('active','proof_pending') for share of session;
  if v_session.derived_from_request_id is not null then
    select source.* into v_original from app.onewin_combined_request_sources source
     where source.payment_session_id=v_session.derived_from_request_id
       and source.provider_code=new.provider_code;
    if v_session.id is null or v_session.status<>'proof_pending'
      or v_original.payment_session_id is null
      or new.payment_provider_id is distinct from v_original.payment_provider_id
      or new.receiver_account_id is distinct from v_original.receiver_account_id
      or new.receiver_account_version is distinct from v_original.receiver_account_version
      or new.receiver_holder_name is distinct from v_original.receiver_holder_name
      or new.receiver_masked is distinct from v_original.receiver_masked
      or new.receiver_reference_ciphertext is distinct from v_original.receiver_reference_ciphertext
      or new.receiver_reference_fingerprint is distinct from v_original.receiver_reference_fingerprint
      or new.receiver_instructions is distinct from v_original.receiver_instructions then
      raise exception 'The derived 1win receiver snapshot is unavailable.';
    end if;
    return new;
  end if;
  select receiver.* into v_receiver from app.receiver_accounts receiver
   where receiver.id=new.receiver_account_id
     and receiver.provider_id=new.payment_provider_id
     and receiver.version=new.receiver_account_version
     and receiver.status='active' and receiver.retired_at is null
     and receiver.active_from<=pg_catalog.clock_timestamp() for share;
  if v_session.id is null or v_session.status<>'active' or v_receiver.id is null
    or new.receiver_holder_name is distinct from v_receiver.account_holder_name
    or new.receiver_masked is distinct from v_receiver.account_reference_masked
    or new.receiver_reference_ciphertext is distinct from v_receiver.account_reference_ciphertext
    or new.receiver_reference_fingerprint is distinct from v_receiver.account_reference_fingerprint
    or new.receiver_instructions is distinct from v_receiver.instructions
    or v_receiver.protection_profile_version is distinct from 1
    or v_receiver.encryption_key_version is distinct from 1
    or v_receiver.fingerprint_key_version is distinct from 1
    or new.receiver_reference_ciphertext not like 'receiver-v1.' || new.provider_code || '.%'
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or not exists (select 1 from app.onewin_payment_source_controls control
      where control.provider_code=new.provider_code and control.ready)
    or not exists (select 1 from app.public_provider_deposit_controls() control
      where control.provider_code=new.provider_code and control.accepting) then
    raise exception 'The combined 1win receiver snapshot is unavailable.';
  end if;
  return new;
end;
$$;
alter function app.enforce_onewin_combined_source_snapshot() owner to postgres;

-- Ordinary saved-ID changes do not modify an earlier proof or claim. The
-- correction purpose remains restricted to the exact invalid-ID intent.
create or replace function app.block_onewin_id_change_during_payment_session()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if new.purpose='correction' and not exists (
    select 1 from app.onewin_payment_sessions session
     where session.customer_identity_id=new.customer_identity_id
       and session.status='correction_pending'
       and session.deposit_intent_id=new.correction_deposit_intent_id
  ) then
    raise exception 'Only the confirmed invalid-ID payment may be corrected.';
  end if;
  return new;
end;
$$;
alter function app.block_onewin_id_change_during_payment_session() owner to postgres;

-- The original begin action intentionally chooses an invalid-ID correction
-- when one is eligible. This separate action always saves a future selection.
create function app.begin_telegram_onewin_saved_user_id_change(
  p_origin_inbound_event_id uuid
) returns table(capture_id uuid,purpose text,state text,already_processed boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_receipt app.onewin_user_id_action_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_now timestamptz;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Saved 1win User ID change is unavailable.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select receipt.* into v_receipt from app.onewin_user_id_action_receipts receipt
   where receipt.origin_inbound_event_id=p_origin_inbound_event_id for update;
  if v_receipt.origin_inbound_event_id is not null then
    select capture.* into v_capture from app.onewin_user_id_capture_sessions capture
     where capture.id=v_receipt.capture_id;
    if v_receipt.action_kind<>'begin' or v_capture.purpose<>'selection'
      or v_capture.customer_identity_id<>v_scope.customer_identity_id
      or v_scope.processed_at is null then
      raise exception 'The replayed saved User ID change conflicts.';
    end if;
    capture_id:=v_capture.id; purpose:='selection';
    state:=v_receipt.result_state; already_processed:=true;
    return next; return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
    raise exception 'The Telegram event already has another action.';
  end if;
  if exists (
    select 1 from app.onewin_user_id_capture_sessions capture
     where capture.customer_identity_id=v_scope.customer_identity_id
       and capture.purpose='correction'
       and capture.state in ('awaiting_first','awaiting_confirmation')
  ) then
    raise exception using errcode='P0001',
      message='Finish the current 1win User ID correction first.';
  end if;
  update app.onewin_user_id_capture_sessions capture
     set state='cancelled',staged_user_id=null,staged_inbound_event_id=null,
         updated_at=pg_catalog.clock_timestamp()
   where capture.customer_identity_id=v_scope.customer_identity_id
     and capture.state in ('awaiting_first','awaiting_confirmation');
  insert into app.onewin_user_id_capture_sessions(
    customer_id,customer_identity_id,purpose)
  values(v_scope.customer_id,v_scope.customer_identity_id,'selection')
  returning * into v_capture;
  v_now:=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp());
  update app.inbound_events event
     set processed_at=v_now,processing_error_code=null
   where event.id=p_origin_inbound_event_id and event.processed_at is null;
  if not found then raise exception 'The saved User ID change was not recorded.'; end if;
  insert into app.onewin_user_id_action_receipts(
    origin_inbound_event_id,capture_id,action_kind,result_state)
  values(p_origin_inbound_event_id,v_capture.id,'begin',v_capture.state);
  capture_id:=v_capture.id; purpose:='selection';
  state:=v_capture.state; already_processed:=false;
  return next;
end;
$$;
alter function app.begin_telegram_onewin_saved_user_id_change(uuid) owner to postgres;
revoke all on function app.begin_telegram_onewin_saved_user_id_change(uuid)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;
grant execute on function app.begin_telegram_onewin_saved_user_id_change(uuid)
  to fetanagent_player_actions_runtime;

-- Revised function app.admit_telegram_onewin_payment_method for independent submitted requests.
create or replace function app.admit_telegram_onewin_payment_method(
  p_origin_inbound_event_id uuid,
  p_provider_code text
)
returns table (
  admitted boolean,
  reason_code text,
  payment_session_id uuid,
  selection_id uuid,
  user_id text,
  provider_code text,
  receiver_account_id uuid,
  receiver_account_version integer,
  receiver_holder_name text,
  receiver_masked text,
  receiver_reference_ciphertext text,
  receiver_reference_fingerprint text,
  receiver_instructions jsonb,
  minimum_amount_minor bigint,
  maximum_amount_minor bigint,
  payment_deadline_at timestamptz,
  already_processed boolean
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_scope record;
  v_receipt app.onewin_payment_method_action_receipts%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_provider app.payment_providers%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_now timestamptz;
  v_outcome text;
  v_created_session boolean := false;
  v_update_id bigint;
  v_saved_selection_id uuid;
begin
  if p_provider_code not in ('telebirr', 'cbe_birr', 'cbe_bank')
    or p_provider_code is null then
    raise exception using errcode = '22023', message = 'Unknown 1win payment method.';
  end if;
  select * into v_scope
    from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select event.telegram_update_id into v_update_id from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  v_saved_selection_id:=app.onewin_saved_selection_at_telegram_update(
    v_scope.customer_identity_id,v_update_id);
  select receipt.* into v_receipt
    from app.onewin_payment_method_action_receipts receipt
   where receipt.origin_inbound_event_id = p_origin_inbound_event_id
   for update;
  if v_receipt.origin_inbound_event_id is not null then
    if v_receipt.provider_code <> p_provider_code
      or v_scope.processed_at is null then
      raise exception 'The replayed 1win method choice conflicts with its receipt.';
    end if;
    already_processed := true;
    v_outcome := v_receipt.outcome_code;
    if v_receipt.payment_session_id is not null then
      select session.* into v_session
        from app.onewin_payment_sessions session
       where session.id = v_receipt.payment_session_id
         and session.customer_id = v_scope.customer_id
         and session.customer_identity_id = v_scope.customer_identity_id;
      if v_session.id is null then
        raise exception 'The 1win payment session replay is incomplete.';
      end if;
    end if;
  else
    if v_scope.processed_at is not null or exists (
      select 1 from app.inbound_event_consumptions consumption
       where consumption.origin_inbound_event_id = p_origin_inbound_event_id
    ) then
      raise exception 'The Telegram event already has another action.';
    end if;
    already_processed := false;
    if exists (
      select 1 from app.inbound_events inbound_event
       where inbound_event.id = p_origin_inbound_event_id
         and inbound_event.received_at <
           pg_catalog.clock_timestamp() - interval '5 minutes'
    ) then
      v_outcome := 'stale_event';
    elsif not exists (
      select 1 from app.onewin_route_control control
       where control.singleton and control.enabled
    ) then
      v_outcome := 'route_off';
    elsif not exists (
      select 1 from app.onewin_payment_source_controls source_control
       where source_control.provider_code = p_provider_code
         and source_control.ready
    ) then
      v_outcome := 'method_unavailable';
    end if;
    if v_outcome is null then
      select session.* into v_session
        from app.onewin_payment_sessions session
       where session.customer_identity_id = v_scope.customer_identity_id
         and session.status = 'active'
       for update;
      if v_session.id is not null then
        if v_session.selection_id is distinct from v_saved_selection_id
          or exists (select 1 from app.onewin_payment_proof_event_bindings binding
             where binding.payment_session_id=v_session.id)
          or exists (select 1 from app.onewin_telegram_media_bindings binding
             where binding.payment_session_id=v_session.id)
          or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
             where binding.payment_session_id=v_session.id) then
          -- The earlier card remains eligible for its earlier Telegram update.
          -- Proof and queued media retain the old immutable target.
          update app.onewin_payment_sessions session
             set status='proof_pending',status_changed_at=pg_catalog.clock_timestamp(),
                 updated_at=pg_catalog.clock_timestamp()
           where session.id=v_session.id;
          v_session:=null;
        elsif v_session.payment_deadline_at<=pg_catalog.clock_timestamp() then
          update app.onewin_payment_sessions session
             set status='expired_review',status_changed_at=pg_catalog.clock_timestamp(),
                 updated_at=pg_catalog.clock_timestamp()
           where session.id=v_session.id;
          v_session:=null;
        elsif exists (
            select 1 from app.payment_providers provider
             where provider.id = v_session.payment_provider_id
               and provider.code = p_provider_code
          ) then
          v_outcome := 'admitted';
        else
          v_outcome := 'payment_pending';
        end if;
      end if;
    end if;
    if v_outcome is null then
      select selection.* into v_selection
        from app.onewin_confirmed_user_ids selection
       where selection.id=v_saved_selection_id
         and selection.customer_id=v_scope.customer_id
         and selection.customer_identity_id=v_scope.customer_identity_id;
      if v_selection.id is null then
        v_outcome := 'user_id_required';
      end if;
    end if;
    if v_outcome is null then
      select provider.* into v_provider
        from app.payment_providers provider
       where provider.code = p_provider_code and provider.status = 'active'
       for share;
      if v_provider.id is null or not exists (
        select 1 from app.public_provider_deposit_controls() control
         where control.provider_code = p_provider_code and control.accepting
      ) then
        v_outcome := 'method_unavailable';
      end if;
    end if;
    if v_outcome is null then
      select receiver.* into v_receiver
        from app.receiver_accounts receiver
       where receiver.provider_id = v_provider.id
         and receiver.status = 'active' and receiver.retired_at is null
         and receiver.active_from <= pg_catalog.clock_timestamp()
       for share;
      if v_receiver.id is null
        or v_receiver.protection_profile_version is distinct from 1
        or v_receiver.encryption_key_version is distinct from 1
        or v_receiver.fingerprint_key_version is distinct from 1
        or v_receiver.account_reference_fingerprint !~ '^[0-9a-f]{64}$'
        or v_receiver.account_reference_masked !~ '^[*]{3}[0-9]{4}$'
        or v_receiver.account_reference_ciphertext not like
          'receiver-v1.' || p_provider_code || '.%' then
        v_outcome := 'receiver_unavailable';
      end if;
    end if;
    if v_outcome is null then
      select policy.* into v_policy
        from app.onewin_deposit_amount_policies policy
       where policy.status = 'active'
       for share;
      if v_policy.id is null or v_policy.minimum_amount_minor <> 10000
        or v_policy.maximum_amount_minor <> 2500000
        or v_policy.freshness_window_seconds <> 3600
        or v_policy.currency_code <> 'ETB' then
        v_outcome := 'policy_unavailable';
      end if;
    end if;
    if v_outcome is null then
      v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
      insert into app.onewin_payment_sessions(
        customer_id,customer_identity_id,selection_id,payment_provider_id,
        receiver_account_id,receiver_account_version,
        receiver_reference_ciphertext,receiver_reference_fingerprint,
        receiver_holder_name_snapshot,receiver_masked_snapshot,
        receiver_instructions_snapshot,amount_policy_id,amount_policy_version,
        freshness_window_seconds,opened_at,payment_deadline_at,
        status_changed_at,created_at,updated_at
      ) values (
        v_scope.customer_id,v_scope.customer_identity_id,v_selection.id,v_provider.id,
        v_receiver.id,v_receiver.version,
        v_receiver.account_reference_ciphertext,v_receiver.account_reference_fingerprint,
        v_receiver.account_holder_name,v_receiver.account_reference_masked,
        v_receiver.instructions,v_policy.id,v_policy.version,
        v_policy.freshness_window_seconds,v_now,
        v_now + pg_catalog.make_interval(secs => v_policy.freshness_window_seconds),
        v_now,v_now,v_now
      ) returning * into v_session;
      v_created_session := true;
      v_outcome := 'admitted';
    end if;
    -- Persist the effective decision, not an optimistic admission that the
    -- final response later suppresses. Otherwise an Off click could be
    -- replayed after a later On transition to reveal old instructions.
    if v_outcome = 'admitted' then
      if v_session.status is distinct from 'active'
        or v_session.payment_deadline_at <= pg_catalog.clock_timestamp() then
        v_outcome := 'session_expired';
      elsif not exists (
        select 1 from app.onewin_route_control control
         where control.singleton and control.enabled
      ) then
        v_outcome := 'route_off';
      elsif not exists (
        select 1 from app.onewin_payment_source_controls source_control
         where source_control.provider_code = p_provider_code
           and source_control.ready
      ) then
        v_outcome := 'method_unavailable';
      elsif not exists (
        select 1 from app.public_provider_deposit_controls() control
         where control.provider_code = p_provider_code and control.accepting
      ) then
        v_outcome := 'method_unavailable';
      elsif not exists (
        select 1 from app.receiver_accounts receiver
         where receiver.id = v_session.receiver_account_id
           and receiver.provider_id = v_session.payment_provider_id
           and receiver.version = v_session.receiver_account_version
           and receiver.status = 'active' and receiver.retired_at is null
           and receiver.active_from <= pg_catalog.clock_timestamp()
      ) then
        v_outcome := 'receiver_unavailable';
      elsif not exists (
        select 1 from app.onewin_deposit_amount_policies policy
         where policy.id = v_session.amount_policy_id
           and policy.version = v_session.amount_policy_version
           and policy.status = 'active'
      ) then
        v_outcome := 'policy_unavailable';
      end if;
    end if;
    if v_created_session and v_outcome <> 'admitted' then
      -- A later readiness failure must not strand an unseen active session.
      -- No payment instructions have been issued for this new session.
      update app.onewin_payment_sessions session
         set status = 'cancelled',
             status_changed_at = pg_catalog.clock_timestamp(),
             updated_at = pg_catalog.clock_timestamp()
       where session.id = v_session.id and session.status = 'active';
      v_session := null;
    end if;
    v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
    update app.inbound_events inbound_event
       set processed_at = v_now, processing_error_code = null
     where inbound_event.id = p_origin_inbound_event_id
       and inbound_event.processed_at is null;
    if not found then
      raise exception 'The 1win payment method choice was not recorded.';
    end if;
    insert into app.onewin_payment_method_action_receipts(
      origin_inbound_event_id,provider_code,outcome_code,payment_session_id
    ) values (
      p_origin_inbound_event_id,p_provider_code,v_outcome,
      case when v_outcome = 'admitted' then v_session.id else null end
    );
  end if;

  admitted := false;
  reason_code := v_outcome;
  if v_outcome = 'admitted' and exists (
    select 1 from app.onewin_route_control control
     where control.singleton and control.enabled
  ) and v_session.status = 'active'
    and v_session.payment_deadline_at > pg_catalog.clock_timestamp()
    and exists (
    select 1 from app.onewin_payment_source_controls source_control
     where source_control.provider_code = p_provider_code and source_control.ready
  ) and exists (
    select 1 from app.public_provider_deposit_controls() control
     where control.provider_code = p_provider_code and control.accepting
  ) and exists (
    select 1 from app.receiver_accounts receiver
     where receiver.id = v_session.receiver_account_id
       and receiver.provider_id = v_session.payment_provider_id
       and receiver.version = v_session.receiver_account_version
       and receiver.status = 'active' and receiver.retired_at is null
       and receiver.active_from <= pg_catalog.clock_timestamp()
  ) and exists (
    select 1 from app.onewin_deposit_amount_policies policy
     where policy.id = v_session.amount_policy_id
       and policy.version = v_session.amount_policy_version
       and policy.status = 'active'
  ) then
    admitted := true;
    reason_code := null;
    payment_session_id := v_session.id;
    selection_id := v_session.selection_id;
    select selection.user_id into user_id
      from app.onewin_confirmed_user_ids selection
     where selection.id = v_session.selection_id;
    provider_code := p_provider_code;
    receiver_account_id := v_session.receiver_account_id;
    receiver_account_version := v_session.receiver_account_version;
    receiver_holder_name := v_session.receiver_holder_name_snapshot;
    receiver_masked := v_session.receiver_masked_snapshot;
    receiver_reference_ciphertext := v_session.receiver_reference_ciphertext;
    receiver_reference_fingerprint := v_session.receiver_reference_fingerprint;
    receiver_instructions := v_session.receiver_instructions_snapshot;
    select policy.minimum_amount_minor,policy.maximum_amount_minor
      into minimum_amount_minor,maximum_amount_minor
      from app.onewin_deposit_amount_policies policy
     where policy.id = v_session.amount_policy_id
       and policy.version = v_session.amount_policy_version;
    payment_deadline_at := v_session.payment_deadline_at;
  elsif v_outcome = 'admitted' then
    if v_session.payment_deadline_at <= pg_catalog.clock_timestamp()
      or v_session.status = 'expired_review' then
      reason_code := 'session_expired';
    elsif not exists (
      select 1 from app.onewin_route_control control
       where control.singleton and control.enabled
    ) then
      reason_code := 'route_off';
    elsif not exists (
      select 1 from app.onewin_payment_source_controls source_control
       where source_control.provider_code = p_provider_code and source_control.ready
    ) or not exists (
      select 1 from app.public_provider_deposit_controls() control
       where control.provider_code = p_provider_code and control.accepting
    ) then
      reason_code := 'method_unavailable';
    elsif not exists (
      select 1 from app.receiver_accounts receiver
       where receiver.id = v_session.receiver_account_id
         and receiver.provider_id = v_session.payment_provider_id
         and receiver.version = v_session.receiver_account_version
         and receiver.status = 'active' and receiver.retired_at is null
    ) then
      reason_code := 'receiver_unavailable';
    else
      reason_code := 'policy_unavailable';
    end if;
  end if;
  return next;
end;
$$;

-- Revised function app.describe_active_telegram_onewin_payment_session for independent submitted requests.
create or replace function app.describe_active_telegram_onewin_payment_session(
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
     and identity.status = 'active' and customer.status = 'active'
   order by case when session.status='active' then 0 else 1 end,
     session.created_at desc,session.id desc limit 1;
  if not found then
    payment_session_id := null;
    provider_code := null;
    payment_deadline_at := null;
    status := 'none';
  end if;
  return next;
end;
$$;

-- Revised or replace function app.get_telegram_onewin_menu for independent submitted requests.
create or replace function app.get_telegram_onewin_menu(
  p_origin_inbound_event_id uuid)
returns table(selection_id uuid,user_id text,available_provider_codes text[])
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_identity_id uuid;
  v_customer_id uuid;
  v_session app.onewin_payment_sessions%rowtype;
  v_update_id bigint;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win menu is unavailable.';
  end if;
  select identity.id,identity.customer_id,inbound_event.telegram_update_id
    into v_identity_id,v_customer_id,v_update_id
    from app.inbound_events inbound_event
    join app.customer_identities identity
      on identity.id=inbound_event.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=identity.id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
     and identity.external_subject=telegram_identity.telegram_user_id::text
   where inbound_event.id=p_origin_inbound_event_id
     and inbound_event.channel='telegram'
     and identity.identity_kind='telegram'
     and identity.status='active' and customer.status='active';
  if v_identity_id is null then
    raise exception 'The private Telegram identity is unavailable.';
  end if;
  select selection.id,selection.user_id into selection_id,user_id
    from app.onewin_confirmed_user_ids selection
   where selection.id=app.onewin_saved_selection_at_telegram_update(
       v_identity_id,v_update_id)
     and selection.customer_id=v_customer_id;
  available_provider_codes:=array[]::text[];
  if selection_id is null
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or not exists (select 1 from app.onewin_credit_transport_control control
      where control.singleton and control.enabled and control.profile_ready
        and control.drain_request_id is null)
    or not app.onewin_runtime_credentials_ready()
    or not exists (select 1 from app.onewin_deposit_amount_policies policy
      where policy.status='active' and policy.currency_code='ETB'
        and policy.minimum_amount_minor=10000
        and policy.maximum_amount_minor=2500000
        and policy.freshness_window_seconds=3600) then
    return next;
    return;
  end if;
  select session.* into v_session from app.onewin_payment_sessions session
   where session.customer_identity_id=v_identity_id
     and session.status='active';
  if v_session.id is not null and
    (v_session.selection_id<>selection_id
      or v_session.payment_deadline_at<=pg_catalog.clock_timestamp()
      or exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_session.id)
      or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
          where binding.payment_session_id=v_session.id)) then
    v_session:=null;
  end if;
  select coalesce(pg_catalog.array_agg(method.code order by method.ordinal),
      array[]::text[]) into available_provider_codes
    from (values ('telebirr'::text,1),('cbe_birr'::text,2),
      ('cbe_bank'::text,3)) method(code,ordinal)
   where (v_session.id is null or exists (
      select 1 from app.onewin_combined_requests request
       where request.payment_session_id=v_session.id) or exists (
      select 1 from app.payment_providers bound
       where bound.id=v_session.payment_provider_id and bound.code=method.code))
     and exists (select 1 from app.onewin_payment_source_controls source_control
       where source_control.provider_code=method.code and source_control.ready)
     and exists (
       select 1 from app.public_provider_deposit_controls() controls
       join app.payment_providers provider
         on provider.code=controls.provider_code and provider.status='active'
       join app.receiver_accounts receiver
         on receiver.provider_id=provider.id and receiver.status='active'
        and receiver.retired_at is null
        and receiver.active_from<=pg_catalog.clock_timestamp()
      where controls.provider_code=method.code and controls.accepting
        and receiver.protection_profile_version=1
        and receiver.encryption_key_version=1
        and receiver.fingerprint_key_version=1
        and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
        and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
        and receiver.account_reference_ciphertext like
          'receiver-v1.'||method.code||'.%');
  return next;
end;
$$;

-- Revised or replace function app.guard_onewin_payment_session for independent submitted requests.
create or replace function app.guard_onewin_payment_session()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_anchor app.onewin_payment_sessions%rowtype;
  v_source app.onewin_combined_request_sources%rowtype;
  v_selection_update_id bigint;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime',
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'fetanagent_onewin_credit_runtime') then
    raise exception using errcode='42501',message='The 1win session is unavailable.';
  end if;
  if tg_op='INSERT' then
    select * into v_selection from app.onewin_confirmed_user_ids
      where id=new.selection_id and customer_id=new.customer_id
        and customer_identity_id=new.customer_identity_id and purpose='selection';
    select * into v_policy from app.onewin_deposit_amount_policies
      where id=new.amount_policy_id and version=new.amount_policy_version
        and (new.combined_parent_session_id is not null
          or new.derived_from_request_id is not null or status='active');
    if new.combined_parent_session_id is not null
      or new.derived_from_request_id is not null then
      select anchor.* into v_anchor from app.onewin_payment_sessions anchor
        join app.onewin_combined_requests request
          on request.payment_session_id=anchor.id
       where anchor.id=coalesce(new.combined_parent_session_id,
           new.derived_from_request_id)
         and request.customer_identity_id=new.customer_identity_id
       for share of anchor;
      select source.* into v_source from app.onewin_combined_request_sources source
       where source.payment_session_id=coalesce(new.combined_parent_session_id,
           new.derived_from_request_id)
         and source.payment_provider_id=new.payment_provider_id;
      select event.telegram_update_id into v_selection_update_id
        from app.inbound_events event
       where event.id=new.selection_event_id
         and event.customer_identity_id=new.customer_identity_id
         and event.channel='telegram';
      if v_anchor.id is null
        or (new.combined_parent_session_id is not null
          and v_anchor.status<>'cancelled')
        or (new.derived_from_request_id is not null
          and v_anchor.status not in
            ('active','proof_pending','expired_review','cancelled'))
        or v_source.payment_session_id is null
        or v_anchor.customer_id<>new.customer_id
        or v_anchor.customer_identity_id<>new.customer_identity_id
        or (new.selection_event_id is null
          and v_anchor.selection_id<>new.selection_id)
        or (new.selection_event_id is not null
          and (v_selection_update_id is null
            or app.onewin_saved_selection_at_telegram_update(
              new.customer_identity_id,v_selection_update_id)
                is distinct from new.selection_id))
        or v_anchor.amount_policy_id<>new.amount_policy_id
        or v_anchor.amount_policy_version<>new.amount_policy_version
        or v_anchor.freshness_window_seconds<>new.freshness_window_seconds
        or v_anchor.opened_at<>new.opened_at
        or v_anchor.payment_deadline_at<>new.payment_deadline_at
        or v_anchor.currency_code<>new.currency_code
        or v_source.receiver_account_id<>new.receiver_account_id
        or v_source.receiver_account_version<>new.receiver_account_version
        or v_source.receiver_reference_ciphertext<>new.receiver_reference_ciphertext
        or v_source.receiver_reference_fingerprint<>new.receiver_reference_fingerprint
        or v_source.receiver_holder_name<>new.receiver_holder_name_snapshot
        or v_source.receiver_masked<>new.receiver_masked_snapshot
        or v_source.receiver_instructions<>new.receiver_instructions_snapshot
        or (new.combined_parent_session_id is not null
          and exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_anchor.id)
        ) or (new.combined_parent_session_id is not null
          and exists (select 1 from app.onewin_payment_proof_candidates candidate
          where candidate.payment_session_id=v_anchor.id)) then
        raise exception 'The combined 1win payment source is unavailable.';
      end if;
    else
      select * into v_receiver from app.receiver_accounts
        where id=new.receiver_account_id and provider_id=new.payment_provider_id
          and version=new.receiver_account_version and status='active'
          and retired_at is null;
      if v_receiver.id is null
        or v_receiver.account_reference_ciphertext<>new.receiver_reference_ciphertext
        or v_receiver.account_reference_fingerprint<>new.receiver_reference_fingerprint
        or v_receiver.account_holder_name<>new.receiver_holder_name_snapshot
        or v_receiver.account_reference_masked<>new.receiver_masked_snapshot
        or v_receiver.instructions<>new.receiver_instructions_snapshot
        or not exists (select 1 from app.onewin_route_control control
          where control.singleton and control.enabled)
        or not exists (select 1 from app.onewin_payment_source_controls source_control
          join app.payment_providers provider
            on provider.code=source_control.provider_code
          where provider.id=new.payment_provider_id and source_control.ready)
      then raise exception 'The 1win payment session cannot be admitted.'; end if;
    end if;
    if new.status not in ('active','proof_pending')
      or (new.status='proof_pending'
        and new.combined_parent_session_id is null
        and new.derived_from_request_id is null)
      or (new.status='active'
        and (new.derived_from_request_id is not null
          or new.combined_parent_session_id is not null))
      or new.deposit_intent_id is not null
      or new.authoritative_amount_minor is not null
      or v_selection.id is null or v_policy.id is null
      or v_policy.minimum_amount_minor<>10000
      or v_policy.maximum_amount_minor<>2500000
      or v_policy.freshness_window_seconds<>new.freshness_window_seconds
    then raise exception 'The 1win payment session cannot be admitted.'; end if;
    return new;
  end if;
  if new.id is distinct from old.id
    or new.customer_id is distinct from old.customer_id
    or new.customer_identity_id is distinct from old.customer_identity_id
    or new.selection_id is distinct from old.selection_id
    or new.payment_provider_id is distinct from old.payment_provider_id
    or new.receiver_account_id is distinct from old.receiver_account_id
    or new.receiver_account_version is distinct from old.receiver_account_version
    or new.receiver_reference_ciphertext is distinct from old.receiver_reference_ciphertext
    or new.receiver_reference_fingerprint is distinct from old.receiver_reference_fingerprint
    or new.receiver_holder_name_snapshot is distinct from old.receiver_holder_name_snapshot
    or new.receiver_masked_snapshot is distinct from old.receiver_masked_snapshot
    or new.receiver_instructions_snapshot is distinct from old.receiver_instructions_snapshot
    or new.amount_policy_id is distinct from old.amount_policy_id
    or new.amount_policy_version is distinct from old.amount_policy_version
    or new.freshness_window_seconds is distinct from old.freshness_window_seconds
    or new.currency_code is distinct from old.currency_code
    or new.opened_at is distinct from old.opened_at
    or new.payment_deadline_at is distinct from old.payment_deadline_at
    or new.created_at is distinct from old.created_at
    or new.combined_parent_session_id is distinct from old.combined_parent_session_id
    or new.derived_from_request_id is distinct from old.derived_from_request_id
    or new.selection_event_id is distinct from old.selection_event_id
    or (old.deposit_intent_id is not null
      and new.deposit_intent_id is distinct from old.deposit_intent_id)
    or (old.authoritative_amount_minor is not null
      and new.authoritative_amount_minor is distinct from old.authoritative_amount_minor)
  then raise exception 'The 1win payment session binding is immutable.'; end if;
  if new.status<>old.status and not (
    (old.status='active' and new.status in
      ('proof_pending','expired_review','cancelled'))
    or (old.status='proof_pending' and new.status in
      ('expired_review','verified','review'))
    or (old.status in ('proof_pending','expired_review')
      and new.status='cancelled'
      and app.onewin_duplicate_session_return_eligible(old.id))
    or (old.status='expired_review' and new.status='cancelled'
      and exists (select 1 from app.onewin_combined_requests request
        where request.payment_session_id=old.id)
      and not exists (select 1 from app.onewin_payment_proof_event_bindings binding
        where binding.payment_session_id=old.id)
      and not exists (select 1 from app.onewin_payment_proof_candidates candidate
        where candidate.payment_session_id=old.id))
    or (old.status='proof_pending' and new.status='cancelled'
      and exists (select 1 from app.onewin_combined_requests request
        where request.payment_session_id=old.id)
      and not exists (select 1 from app.onewin_payment_proof_event_bindings binding
        where binding.payment_session_id=old.id)
      and not exists (select 1 from app.onewin_payment_proof_candidates candidate
        where candidate.payment_session_id=old.id))
    or (old.status='expired_review' and new.status in ('verified','review'))
    or (old.status='verified' and new.status in
      ('correction_pending','review','completed'))
    or (old.status='correction_pending' and new.status in ('review','completed'))
  ) then raise exception 'The 1win payment session cannot change state.'; end if;
  if new.deposit_intent_id is distinct from old.deposit_intent_id then
    if old.status not in ('proof_pending','expired_review')
      or new.status<>'verified' or new.authoritative_amount_minor is null
      or not exists (select 1 from app.onewin_verified_payment_openings opening
          where opening.deposit_intent_id=new.deposit_intent_id
            and opening.payment_session_id=new.id)
    then raise exception 'The 1win intent cannot rebind its payment session.'; end if;
  elsif new.authoritative_amount_minor is distinct from old.authoritative_amount_minor then
    raise exception 'The 1win payment amount cannot change independently.';
  end if;
  return new;
end;
$$;

-- Derive a proof-only request when the saved ID changed after the displayed
-- card. The old card remains available for an earlier delayed Telegram update.
-- The new request inherits the exact card opening and receiver revisions.
create function app.onewin_derive_combined_request_for_event(
  p_source_request_id uuid,p_origin_inbound_event_id uuid,p_selection_id uuid
) returns uuid language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_source app.onewin_payment_sessions%rowtype;
  v_derived app.onewin_payment_sessions%rowtype;
  v_event app.inbound_events%rowtype;
  v_source_origin_update bigint;
  v_primary app.onewin_combined_request_sources%rowtype;
begin
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id and event.channel='telegram';
  select session.* into v_source from app.onewin_payment_sessions session
    join app.onewin_combined_requests request
      on request.payment_session_id=session.id
   where session.id=p_source_request_id
     and request.customer_identity_id=v_event.customer_identity_id
     and session.derived_from_request_id is null for update of session;
  select event.telegram_update_id into v_source_origin_update
    from app.onewin_combined_requests request
    join app.inbound_events event on event.id=request.origin_inbound_event_id
   where request.payment_session_id=p_source_request_id;
  if v_event.id is null or v_source.id is null
    or v_event.telegram_update_id<=v_source_origin_update
    or p_selection_id is distinct from app.onewin_saved_selection_at_telegram_update(
        v_source.customer_identity_id,v_event.telegram_update_id)
    or v_source.selection_id=p_selection_id
    or v_source.status not in
      ('active','proof_pending','expired_review','cancelled') then
    raise exception 'The 1win receipt cannot change its original User ID.';
  end if;
  select derived.* into v_derived
    from app.onewin_payment_sessions derived
    join app.onewin_combined_requests request
      on request.payment_session_id=derived.id
   where request.origin_inbound_event_id=p_origin_inbound_event_id
     and derived.derived_from_request_id=p_source_request_id
     and derived.selection_id=p_selection_id;
  if v_derived.id is not null then return v_derived.id; end if;
  select source.* into v_primary from app.onewin_combined_request_sources source
   where source.payment_session_id=v_source.id
     and source.payment_provider_id=v_source.payment_provider_id;
  if v_primary.payment_session_id is null then
    raise exception 'The original 1win receiver is unavailable.';
  end if;
  if v_source.status='active' then
    update app.onewin_payment_sessions session
       set status='proof_pending',status_changed_at=pg_catalog.clock_timestamp(),
           updated_at=pg_catalog.clock_timestamp()
     where session.id=v_source.id;
  end if;
  insert into app.onewin_payment_sessions(
    customer_id,customer_identity_id,selection_id,payment_provider_id,
    receiver_account_id,receiver_account_version,
    receiver_reference_ciphertext,receiver_reference_fingerprint,
    receiver_holder_name_snapshot,receiver_masked_snapshot,
    receiver_instructions_snapshot,amount_policy_id,amount_policy_version,
    freshness_window_seconds,opened_at,payment_deadline_at,status,
    status_changed_at,created_at,updated_at,selection_event_id,
    derived_from_request_id
  ) values (
    v_source.customer_id,v_source.customer_identity_id,p_selection_id,
    v_primary.payment_provider_id,v_primary.receiver_account_id,
    v_primary.receiver_account_version,v_primary.receiver_reference_ciphertext,
    v_primary.receiver_reference_fingerprint,v_primary.receiver_holder_name,
    v_primary.receiver_masked,v_primary.receiver_instructions,
    v_source.amount_policy_id,v_source.amount_policy_version,
    v_source.freshness_window_seconds,v_source.opened_at,
    v_source.payment_deadline_at,'proof_pending',pg_catalog.clock_timestamp(),
    v_source.created_at,pg_catalog.clock_timestamp(),p_origin_inbound_event_id,
    v_source.id
  ) returning * into v_derived;
  insert into app.onewin_combined_requests(
    payment_session_id,origin_inbound_event_id,customer_identity_id)
  values(v_derived.id,p_origin_inbound_event_id,v_source.customer_identity_id);
  insert into app.onewin_combined_request_sources(
    payment_session_id,provider_code,payment_provider_id,receiver_account_id,
    receiver_account_version,receiver_holder_name,receiver_masked,
    receiver_reference_ciphertext,receiver_reference_fingerprint,
    receiver_instructions
  ) select v_derived.id,source.provider_code,source.payment_provider_id,
      source.receiver_account_id,source.receiver_account_version,
      source.receiver_holder_name,source.receiver_masked,
      source.receiver_reference_ciphertext,source.receiver_reference_fingerprint,
      source.receiver_instructions
    from app.onewin_combined_request_sources source
   where source.payment_session_id=v_source.id;
  return v_derived.id;
end;
$$;
alter function app.onewin_derive_combined_request_for_event(uuid,uuid,uuid)
  owner to postgres;
revoke all on function app.onewin_derive_combined_request_for_event(uuid,uuid,uuid)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Revised function app.admit_telegram_onewin_combined_request for independent submitted requests.
create or replace function app.admit_telegram_onewin_combined_request(
  p_origin_inbound_event_id uuid
) returns table (
  admitted boolean, reason_code text, request_id uuid, selection_id uuid,
  user_id text, provider_code text, receiver_holder_name text,
  receiver_masked text, receiver_reference_ciphertext text,
  receiver_reference_fingerprint text, minimum_amount_minor bigint,
  maximum_amount_minor bigint, payment_deadline_at timestamptz,
  already_processed boolean
) language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_parent app.onewin_payment_sessions%rowtype;
  v_request app.onewin_combined_requests%rowtype;
  v_admitted record;
  v_primary text;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_user_id text;
  v_row record;
  v_returned integer := 0;
  v_update_id bigint;
  v_action app.onewin_combined_request_action_receipts%rowtype;
  v_unavailable_reason text;
  v_saved_selection_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Combined 1win instructions are unavailable.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.telegram_update_id into v_update_id from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  v_saved_selection_id:=app.onewin_saved_selection_at_telegram_update(
    v_scope.customer_identity_id,v_update_id);
  if app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_update_id)<>'onewin' then
    raise exception 'The Telegram update is not on the 1win path.';
  end if;
  select action.* into v_action from app.onewin_combined_request_action_receipts action
   where action.origin_inbound_event_id=p_origin_inbound_event_id for update;
  if v_action.origin_inbound_event_id is not null
    and v_action.outcome_code<>'admitted' then
    admitted:=false; reason_code:=v_action.outcome_code;
    already_processed:=true; return next; return;
  end if;
  select receipt.provider_code into v_primary
    from app.onewin_payment_method_action_receipts receipt
   where receipt.origin_inbound_event_id=p_origin_inbound_event_id;
  if v_action.origin_inbound_event_id is not null then
    select session.* into v_parent from app.onewin_payment_sessions session
     where session.id=v_action.payment_session_id
       and session.customer_identity_id=v_scope.customer_identity_id for update;
  else
    select session.* into v_parent from app.onewin_payment_sessions session
     where session.customer_identity_id=v_scope.customer_identity_id
       and session.status='active' for update;
    if v_parent.id is not null and (
      v_parent.selection_id is distinct from v_saved_selection_id
      or v_parent.payment_deadline_at<=pg_catalog.clock_timestamp()
      or exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_parent.id)
      or exists (select 1 from app.onewin_telegram_media_bindings binding
          where binding.payment_session_id=v_parent.id)
      or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
          where binding.payment_session_id=v_parent.id)
    ) then
      update app.onewin_payment_sessions session
         set status=case when v_parent.payment_deadline_at<=pg_catalog.clock_timestamp()
             then 'expired_review' else 'proof_pending' end,
             status_changed_at=pg_catalog.clock_timestamp(),
             updated_at=pg_catalog.clock_timestamp()
       where session.id=v_parent.id;
      v_parent:=null;
    end if;
  end if;
  if v_parent.id is not null then
    select request.* into v_request from app.onewin_combined_requests request
     where request.payment_session_id=v_parent.id;
    if v_request.payment_session_id is null
      or v_parent.status<>'active'
      or v_parent.payment_deadline_at<=pg_catalog.clock_timestamp()
      or exists (select 1 from app.onewin_combined_request_selections selection
          where selection.payment_session_id=v_parent.id) then
      if v_action.origin_inbound_event_id is null then
        if v_scope.processed_at is not null or exists (
          select 1 from app.inbound_event_consumptions consumption
           where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
          raise exception 'The Telegram event already has another action.';
        end if;
        update app.inbound_events event
           set processed_at=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
               processing_error_code=null
         where event.id=p_origin_inbound_event_id and event.processed_at is null;
        insert into app.onewin_combined_request_action_receipts(
          origin_inbound_event_id,payment_session_id,outcome_code)
        values(p_origin_inbound_event_id,null,'payment_pending');
      end if;
      admitted:=false; reason_code:='payment_pending';
      already_processed:=v_action.origin_inbound_event_id is not null;
      return next; return;
    end if;
    if not exists (select 1 from app.onewin_route_control control
        where control.singleton and control.enabled) then
      v_unavailable_reason:='route_off';
    elsif not exists (
      select 1 from app.onewin_combined_request_sources source
        join app.onewin_payment_source_controls source_control
          on source_control.provider_code=source.provider_code and source_control.ready
        join app.public_provider_deposit_controls() public_control
          on public_control.provider_code=source.provider_code and public_control.accepting
        join app.receiver_accounts receiver
          on receiver.id=source.receiver_account_id
         and receiver.provider_id=source.payment_provider_id
         and receiver.version=source.receiver_account_version
         and receiver.status='active' and receiver.retired_at is null
       where source.payment_session_id=v_parent.id
    ) then
      v_unavailable_reason:='method_unavailable';
    end if;
    if v_unavailable_reason is not null then
      if v_action.origin_inbound_event_id is null then
        if v_scope.processed_at is not null or exists (
          select 1 from app.inbound_event_consumptions consumption
           where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
          raise exception 'The Telegram event already has another action.';
        end if;
        update app.inbound_events event
           set processed_at=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
               processing_error_code=null
         where event.id=p_origin_inbound_event_id and event.processed_at is null;
        insert into app.onewin_combined_request_action_receipts(
          origin_inbound_event_id,payment_session_id,outcome_code)
        values(p_origin_inbound_event_id,null,v_unavailable_reason);
      end if;
      admitted:=false; reason_code:=v_unavailable_reason;
      already_processed:=v_action.origin_inbound_event_id is not null;
      return next; return;
    end if;
    if v_action.origin_inbound_event_id is null then
      if v_scope.processed_at is not null or exists (
        select 1 from app.inbound_event_consumptions consumption
         where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
        raise exception 'The Telegram event already has another action.';
      end if;
      update app.inbound_events event
         set processed_at=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
             processing_error_code=null
       where event.id=p_origin_inbound_event_id and event.processed_at is null;
      insert into app.onewin_combined_request_action_receipts(
        origin_inbound_event_id,payment_session_id,outcome_code)
      values(p_origin_inbound_event_id,v_parent.id,'admitted');
    elsif v_action.payment_session_id is distinct from v_parent.id
      or v_action.outcome_code<>'admitted' then
      raise exception 'The combined 1win instruction replay conflicts.';
    end if;
    already_processed:=v_action.origin_inbound_event_id is not null;
  else
    if v_scope.processed_at is not null then
      admitted:=false; reason_code:='stale_event'; already_processed:=true;
      return next; return;
    end if;
    if v_primary is null then
      select provider.code into v_primary
        from app.onewin_payment_source_controls source_control
        join app.payment_providers provider
          on provider.code=source_control.provider_code
        join app.receiver_accounts receiver on receiver.provider_id=provider.id
        join app.public_provider_deposit_controls() public_control
          on public_control.provider_code=provider.code
       where source_control.ready and provider.status='active'
         and public_control.accepting and receiver.status='active'
         and receiver.retired_at is null
         and receiver.active_from<=pg_catalog.clock_timestamp()
         and receiver.protection_profile_version=1
         and receiver.encryption_key_version=1
         and receiver.fingerprint_key_version=1
         and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
         and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
         and receiver.account_reference_ciphertext like
           'receiver-v1.'||provider.code||'.%'
       order by case provider.code when 'telebirr' then 1
         when 'cbe_birr' then 2 else 3 end limit 1;
    end if;
    if v_primary is null then
      v_unavailable_reason:=case when exists (
        select 1 from app.onewin_route_control control
         where control.singleton and control.enabled)
        then 'method_unavailable' else 'route_off' end;
      update app.inbound_events event
         set processed_at=pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
             processing_error_code=null
       where event.id=p_origin_inbound_event_id and event.processed_at is null;
      insert into app.onewin_combined_request_action_receipts(
        origin_inbound_event_id,payment_session_id,outcome_code)
      values(p_origin_inbound_event_id,null,v_unavailable_reason);
      admitted:=false; reason_code:=v_unavailable_reason; already_processed:=false;
      return next; return;
    end if;
    select * into v_admitted from app.admit_telegram_onewin_payment_method(
      p_origin_inbound_event_id,v_primary);
    if v_admitted.admitted is distinct from true then
      admitted:=false; reason_code:=v_admitted.reason_code;
      already_processed:=v_admitted.already_processed;
      return next; return;
    end if;
    select session.* into v_parent from app.onewin_payment_sessions session
     where session.id=v_admitted.payment_session_id for update;
    if v_parent.id is null or v_parent.status<>'active'
      or v_parent.customer_identity_id<>v_scope.customer_identity_id then
      raise exception 'The combined 1win instruction anchor is unavailable.';
    end if;
    insert into app.onewin_combined_requests(
      payment_session_id,origin_inbound_event_id,customer_identity_id)
    values(v_parent.id,p_origin_inbound_event_id,v_scope.customer_identity_id)
    returning * into v_request;
    insert into app.onewin_combined_request_action_receipts(
      origin_inbound_event_id,payment_session_id,outcome_code)
    values(p_origin_inbound_event_id,v_parent.id,'admitted');
    -- Include exactly the primary receiver that the old admission froze.
    insert into app.onewin_combined_request_sources(
      payment_session_id,provider_code,payment_provider_id,receiver_account_id,
      receiver_account_version,receiver_holder_name,receiver_masked,
      receiver_reference_ciphertext,receiver_reference_fingerprint,
      receiver_instructions)
    values(v_parent.id,v_primary,v_parent.payment_provider_id,
      v_parent.receiver_account_id,v_parent.receiver_account_version,
      v_parent.receiver_holder_name_snapshot,v_parent.receiver_masked_snapshot,
      v_parent.receiver_reference_ciphertext,v_parent.receiver_reference_fingerprint,
      v_parent.receiver_instructions_snapshot);
    -- Each other displayed method needs its own receiver revision snapshot.
    for v_row in
      select provider.code,provider.id as provider_id,receiver.*
        from app.onewin_payment_source_controls source_control
        join app.payment_providers provider
          on provider.code=source_control.provider_code
        join app.receiver_accounts receiver on receiver.provider_id=provider.id
        join app.public_provider_deposit_controls() public_control
          on public_control.provider_code=provider.code
       where provider.code<>v_primary and source_control.ready
         and provider.status='active' and public_control.accepting
         and receiver.status='active' and receiver.retired_at is null
         and receiver.active_from<=pg_catalog.clock_timestamp()
         and receiver.protection_profile_version=1
         and receiver.encryption_key_version=1
         and receiver.fingerprint_key_version=1
         and receiver.account_reference_fingerprint ~ '^[0-9a-f]{64}$'
         and receiver.account_reference_masked ~ '^[*]{3}[0-9]{4}$'
         and receiver.account_reference_ciphertext like
           'receiver-v1.'||provider.code||'.%'
       order by case provider.code when 'telebirr' then 1
         when 'cbe_birr' then 2 else 3 end
    loop
      insert into app.onewin_combined_request_sources(
        payment_session_id,provider_code,payment_provider_id,receiver_account_id,
        receiver_account_version,receiver_holder_name,receiver_masked,
        receiver_reference_ciphertext,receiver_reference_fingerprint,
        receiver_instructions)
      values(v_parent.id,v_row.code,v_row.provider_id,v_row.id,v_row.version,
        v_row.account_holder_name,v_row.account_reference_masked,
        v_row.account_reference_ciphertext,v_row.account_reference_fingerprint,
        v_row.instructions);
    end loop;
    already_processed:=false;
  end if;
  if not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled) then
    raise exception 'The combined 1win instruction route changed during admission.';
  end if;
  select selection.user_id into v_user_id from app.onewin_confirmed_user_ids selection
   where selection.id=v_parent.selection_id;
  select policy.* into v_policy from app.onewin_deposit_amount_policies policy
   where policy.id=v_parent.amount_policy_id
     and policy.version=v_parent.amount_policy_version and policy.status='active';
  if v_user_id is null or v_policy.id is null
    or v_policy.minimum_amount_minor<>10000
    or v_policy.maximum_amount_minor<>2500000 then
    raise exception 'The combined 1win instruction policy changed during admission.';
  end if;
  for v_row in
    select source.* from app.onewin_combined_request_sources source
      join app.onewin_payment_source_controls source_control
        on source_control.provider_code=source.provider_code and source_control.ready
      join app.public_provider_deposit_controls() public_control
        on public_control.provider_code=source.provider_code and public_control.accepting
      join app.receiver_accounts receiver
        on receiver.id=source.receiver_account_id
       and receiver.provider_id=source.payment_provider_id
       and receiver.version=source.receiver_account_version
       and receiver.status='active' and receiver.retired_at is null
     where source.payment_session_id=v_parent.id
     order by case source.provider_code when 'telebirr' then 1
       when 'cbe_birr' then 2 else 3 end
  loop
    admitted:=true; reason_code:=null; request_id:=v_parent.id;
    selection_id:=v_parent.selection_id; user_id:=v_user_id;
    provider_code:=v_row.provider_code;
    receiver_holder_name:=v_row.receiver_holder_name;
    receiver_masked:=v_row.receiver_masked;
    receiver_reference_ciphertext:=v_row.receiver_reference_ciphertext;
    receiver_reference_fingerprint:=v_row.receiver_reference_fingerprint;
    minimum_amount_minor:=v_policy.minimum_amount_minor;
    maximum_amount_minor:=v_policy.maximum_amount_minor;
    payment_deadline_at:=v_parent.payment_deadline_at;
    return next;
    v_returned:=v_returned+1;
  end loop;
  if v_returned=0 then
    raise exception 'The combined 1win instruction sources changed during admission.';
  end if;
end;
$$;

-- Revised function app.describe_active_telegram_onewin_combined_request for independent submitted requests.
create or replace function app.describe_active_telegram_onewin_combined_request(
  p_telegram_user_id bigint,p_private_chat_id bigint
) returns table(request_id uuid,payment_deadline_at timestamptz,
  status text,platform_code text)
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win instruction is unavailable.';
  end if;
  request_id:=null; payment_deadline_at:=null; status:='none';
  platform_code:=app.probe_telegram_deposit_platform_mode(
    p_telegram_user_id,p_private_chat_id);
  if p_telegram_user_id is null or p_telegram_user_id<=0
    or p_private_chat_id is distinct from p_telegram_user_id then
    return next; return;
  end if;
  select request.payment_session_id,selected.payment_deadline_at,selected.status
    into request_id,payment_deadline_at,status
    from app.telegram_identities telegram_identity
    join app.customer_identities identity
      on identity.id=telegram_identity.customer_identity_id
    join app.customers customer on customer.id=identity.customer_id
    join app.onewin_combined_requests request
      on request.customer_identity_id=identity.id
    join app.inbound_events origin
      on origin.id=request.origin_inbound_event_id
    join app.onewin_payment_sessions anchor
      on anchor.id=request.payment_session_id
    left join app.onewin_combined_request_selections choice
      on choice.payment_session_id=request.payment_session_id
    join app.onewin_payment_sessions selected
      on selected.id=coalesce(choice.selected_payment_session_id,anchor.id)
   where telegram_identity.telegram_user_id=p_telegram_user_id
     and telegram_identity.private_chat_id=p_private_chat_id
     and identity.external_subject=p_telegram_user_id::text
     and identity.identity_kind='telegram' and identity.status='active'
     and customer.status='active'
     and selected.status in ('active','proof_pending','expired_review',
       'correction_pending')
   order by case when selected.status='active' then 0 else 1 end,
     origin.telegram_update_id desc,request.payment_session_id desc
   limit 1;
  if not found then
    request_id:=null; payment_deadline_at:=null; status:='none';
  end if;
  return next;
end;
$$;

-- The bot's descriptor can be newer than a delayed Telegram update. Resolve
-- the actual displayed card by update order, or by the immutable media/proof
-- binding on a replay. Never infer the payment target from the current menu.
create function app.onewin_combined_request_at_proof_event(
  p_origin_inbound_event_id uuid,p_supplied_request_id uuid
) returns uuid language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_event app.inbound_events%rowtype;
  v_request_id uuid;
begin
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id and event.channel='telegram';
  if v_event.id is null or not exists (
    select 1 from app.onewin_combined_requests request
     where request.payment_session_id=p_supplied_request_id
       and request.customer_identity_id=v_event.customer_identity_id
  ) then
    raise exception 'The combined 1win instruction is unavailable.';
  end if;
  select binding.payment_session_id into v_request_id
    from app.onewin_combined_telegram_media_bindings binding
   where binding.origin_inbound_event_id=p_origin_inbound_event_id;
  if v_request_id is null then
    select coalesce(session.combined_parent_session_id,session.id)
      into v_request_id
      from app.onewin_payment_proof_event_bindings binding
      join app.onewin_payment_sessions session
        on session.id=binding.payment_session_id
     where binding.origin_inbound_event_id=p_origin_inbound_event_id;
  end if;
  if v_request_id is not null then return v_request_id; end if;
  select request.payment_session_id into v_request_id
    from app.onewin_combined_requests request
    join app.onewin_payment_sessions session
      on session.id=request.payment_session_id
    join app.inbound_events origin
      on origin.id=request.origin_inbound_event_id
   where request.customer_identity_id=v_event.customer_identity_id
     and session.derived_from_request_id is null
     and session.status in ('active','proof_pending','expired_review','cancelled')
     and origin.telegram_update_id<v_event.telegram_update_id
   order by origin.telegram_update_id desc,request.payment_session_id desc
   limit 1;
  if v_request_id is null then
    raise exception 'Open a new 1win Deposit before sending this payment.';
  end if;
  return v_request_id;
end;
$$;
alter function app.onewin_combined_request_at_proof_event(uuid,uuid)
  owner to postgres;
revoke all on function app.onewin_combined_request_at_proof_event(uuid,uuid)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Revised function app.reserve_telegram_onewin_combined_proof_event for independent submitted requests.
create or replace function app.reserve_telegram_onewin_combined_proof_event(
  p_origin_inbound_event_id uuid,p_request_id uuid,p_detected_provider_code text,
  p_proof_kind text
) returns table(payment_session_id uuid,provider_code text,
  late_review_required boolean,submission_review_required boolean,
  already_bound boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_request app.onewin_combined_requests%rowtype;
  v_request_origin_update_id bigint;
  v_anchor app.onewin_payment_sessions%rowtype;
  v_selected app.onewin_payment_sessions%rowtype;
  v_source app.onewin_combined_request_sources%rowtype;
  v_choice app.onewin_combined_request_selections%rowtype;
  v_proof app.onewin_payment_proof_event_bindings%rowtype;
  v_media app.onewin_combined_telegram_media_bindings%rowtype;
  v_result record;
  v_effective_request_id uuid;
  v_event_selection_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_request_id is null
    or p_detected_provider_code not in ('telebirr','cbe_birr','cbe_bank')
    or p_detected_provider_code is null
    or p_proof_kind not in ('text','photo','document','v2_link')
    or p_proof_kind is null then
    raise exception using errcode='22023',message='Invalid 1win proof reservation.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_event.telegram_update_id)<>'onewin' then
    raise exception 'This payment proof does not belong to 1win.';
  end if;
  v_effective_request_id:=app.onewin_combined_request_at_proof_event(
    p_origin_inbound_event_id,p_request_id);
  select media.* into v_media from app.onewin_combined_telegram_media_bindings media
   where media.origin_inbound_event_id=p_origin_inbound_event_id;
  v_event_selection_id:=coalesce(v_media.saved_selection_id,
    app.onewin_saved_selection_at_telegram_update(
      v_scope.customer_identity_id,v_event.telegram_update_id));
  select request.* into v_request from app.onewin_combined_requests request
   where request.payment_session_id=v_effective_request_id
     and request.customer_identity_id=v_scope.customer_identity_id;
  if v_request.payment_session_id is null then
    raise exception 'The combined 1win instruction is unavailable.';
  end if;
  select event.telegram_update_id into v_request_origin_update_id
    from app.inbound_events event
   where event.id=v_request.origin_inbound_event_id;
  if v_event.telegram_update_id<v_request_origin_update_id
    or (v_event.telegram_update_id=v_request_origin_update_id
      and v_media.origin_inbound_event_id is null
      and not exists (
        select 1 from app.onewin_payment_proof_event_bindings binding
         where binding.origin_inbound_event_id=p_origin_inbound_event_id
      )) then
    raise exception 'This proof predates the 1win instruction.';
  end if;
  select anchor.* into v_anchor from app.onewin_payment_sessions anchor
   where anchor.id=v_effective_request_id and anchor.customer_id=v_scope.customer_id
     and anchor.customer_identity_id=v_scope.customer_identity_id for update;
  if v_media.origin_inbound_event_id is null
    and v_event_selection_id is not null
    and v_anchor.selection_id is distinct from v_event_selection_id then
    v_effective_request_id:=app.onewin_derive_combined_request_for_event(
      v_effective_request_id,p_origin_inbound_event_id,v_event_selection_id);
    select anchor.* into v_anchor from app.onewin_payment_sessions anchor
     where anchor.id=v_effective_request_id for update;
  end if;
  if v_event_selection_id is null
    or v_anchor.selection_id is distinct from v_event_selection_id then
    raise exception 'The 1win receipt does not match its saved User ID.';
  end if;
  select source.* into v_source from app.onewin_combined_request_sources source
   where source.payment_session_id=v_effective_request_id
     and source.provider_code=p_detected_provider_code;
  if v_anchor.id is null or v_source.payment_session_id is null then
    raise exception 'The payment method was not on the 1win instruction.';
  end if;
  select choice.* into v_choice from app.onewin_combined_request_selections choice
   where choice.payment_session_id=v_effective_request_id for update;
  if v_choice.payment_session_id is not null then
    if v_choice.provider_code<>p_detected_provider_code then
      raise exception 'This 1win request is already bound to another payment method.';
    end if;
    select session.* into v_selected from app.onewin_payment_sessions session
     where session.id=v_choice.selected_payment_session_id for update;
  else
    if v_scope.processed_at is not null or exists (
      select 1 from app.inbound_event_consumptions consumption
       where consumption.origin_inbound_event_id=p_origin_inbound_event_id) then
      raise exception 'The Telegram event already has another action.';
    end if;
    if v_anchor.status not in ('active','proof_pending','expired_review')
      or (v_anchor.status='proof_pending'
        and exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_anchor.id))
      or (v_anchor.status='proof_pending'
        and exists (select 1 from app.onewin_payment_proof_candidates candidate
          where candidate.payment_session_id=v_anchor.id))
      or exists (select 1 from app.onewin_combined_telegram_media_bindings media
          where media.payment_session_id=v_anchor.id
            and media.origin_inbound_event_id<>p_origin_inbound_event_id) then
      raise exception 'The 1win instruction already has a payment proof.';
    end if;
    if v_anchor.payment_provider_id=v_source.payment_provider_id then
      v_selected:=v_anchor;
    else
      -- A different frozen method needs a conventional one-method session so
      -- all downstream receiver matching, claims and one-shot fences remain
      -- unchanged. No proof is allowed on the unused anchor.
      if exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_anchor.id)
        or exists (select 1 from app.onewin_payment_proof_candidates candidate
          where candidate.payment_session_id=v_anchor.id) then
        raise exception 'The 1win instruction already has a payment proof.';
      end if;
      update app.onewin_payment_sessions session
         set status='cancelled',status_changed_at=pg_catalog.clock_timestamp(),
             updated_at=pg_catalog.clock_timestamp()
       where session.id=v_anchor.id;
      insert into app.onewin_payment_sessions(
        customer_id,customer_identity_id,selection_id,payment_provider_id,
        receiver_account_id,receiver_account_version,
        receiver_reference_ciphertext,receiver_reference_fingerprint,
        receiver_holder_name_snapshot,receiver_masked_snapshot,
        receiver_instructions_snapshot,amount_policy_id,amount_policy_version,
        freshness_window_seconds,opened_at,payment_deadline_at,status,
        status_changed_at,created_at,updated_at,combined_parent_session_id,
        selection_event_id
      ) values (
        v_anchor.customer_id,v_anchor.customer_identity_id,v_anchor.selection_id,
        v_source.payment_provider_id,v_source.receiver_account_id,
        v_source.receiver_account_version,v_source.receiver_reference_ciphertext,
        v_source.receiver_reference_fingerprint,v_source.receiver_holder_name,
        v_source.receiver_masked,v_source.receiver_instructions,
        v_anchor.amount_policy_id,v_anchor.amount_policy_version,
        v_anchor.freshness_window_seconds,v_anchor.opened_at,
        v_anchor.payment_deadline_at,'proof_pending',pg_catalog.clock_timestamp(),
        v_anchor.created_at,pg_catalog.clock_timestamp(),v_anchor.id,
        v_anchor.selection_event_id
      ) returning * into v_selected;
    end if;
    insert into app.onewin_combined_request_selections(
      payment_session_id,origin_inbound_event_id,provider_code,
      selected_payment_session_id)
    values(v_effective_request_id,p_origin_inbound_event_id,p_detected_provider_code,
      v_selected.id);
  end if;
  if v_selected.id is null or v_selected.status not in
      ('active','proof_pending','expired_review') then
    raise exception 'The selected 1win payment session is unavailable.';
  end if;
  select binding.* into v_proof from app.onewin_payment_proof_event_bindings binding
   where binding.origin_inbound_event_id=p_origin_inbound_event_id;
  if v_proof.origin_inbound_event_id is not null then
    if v_proof.payment_session_id<>v_selected.id
      or v_proof.provider_code<>p_detected_provider_code
      or v_proof.proof_kind<>p_proof_kind then
      raise exception 'The replayed 1win proof conflicts with its binding.';
    end if;
  end if;
  select * into v_result from app.bind_telegram_onewin_proof_event(
    p_origin_inbound_event_id,v_selected.id,p_detected_provider_code,p_proof_kind);
  if v_selected.status='active' then
    update app.onewin_payment_sessions session
       set status='proof_pending',status_changed_at=pg_catalog.clock_timestamp(),
           updated_at=pg_catalog.clock_timestamp()
     where session.id=v_selected.id and session.status='active';
  end if;
  payment_session_id:=v_result.payment_session_id;
  provider_code:=v_result.provider_code;
  late_review_required:=v_result.late_review_required;
  submission_review_required:=v_result.submission_review_required;
  already_bound:=v_result.already_bound;
  return next;
end;
$$;

-- A verified official CBE Bank receipt for an earlier FT remains on that
-- exact first 1win payment, even after a newer card or saved ID. No match
-- means a fresh official receipt and the caller uses normal event-time reserve.
create function app.reserve_telegram_onewin_combined_v2_followup(
  p_origin_inbound_event_id uuid,p_reference_fingerprint text
) returns table(payment_session_id uuid,provider_code text,
  late_review_required boolean,submission_review_required boolean,
  already_bound boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_candidate_update bigint;
  v_matches integer;
  v_result record;
  v_provider_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_reference_fingerprint is null
    or p_reference_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023',message='Invalid CBE Bank follow-up.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_event.telegram_update_id)<>'onewin' then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select pg_catalog.count(*) into v_matches
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions session
      on session.id=candidate.payment_session_id
   where session.customer_identity_id=v_scope.customer_identity_id
     and candidate.provider_code='cbe_bank'
     and candidate.reference_fingerprint=p_reference_fingerprint;
  if v_matches=0 then return; end if;
  if v_matches<>1 then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions session
      on session.id=candidate.payment_session_id
   where session.customer_identity_id=v_scope.customer_identity_id
     and candidate.provider_code='cbe_bank'
     and candidate.reference_fingerprint=p_reference_fingerprint
   for share of candidate;
  select session.* into v_session from app.onewin_payment_sessions session
   where session.id=v_candidate.payment_session_id for update;
  select event.telegram_update_id into v_candidate_update
    from app.inbound_events event
   where event.id=v_candidate.origin_inbound_event_id;
  select provider.id into v_provider_id from app.payment_providers provider
   where provider.code='cbe_bank';
  if v_candidate_update>=v_event.telegram_update_id
    or v_session.status not in ('proof_pending','expired_review')
    or v_session.deposit_intent_id is not null
    or v_candidate.duplicate_state<>'none'
    or v_candidate.proof_status not in ('pending_source','review_pending')
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.candidate_id=v_candidate.id)
    or exists (select 1 from app.provider_payment_evidence evidence
      join app.deposit_payment_claims claim
        on claim.provider_payment_evidence_id=evidence.id
      where evidence.payment_provider_id=v_provider_id
        and evidence.canonical_reference_fingerprint=p_reference_fingerprint) then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select * into v_result from app.bind_telegram_onewin_proof_event(
    p_origin_inbound_event_id,v_session.id,'cbe_bank','v2_link');
  payment_session_id:=v_result.payment_session_id;
  provider_code:=v_result.provider_code;
  late_review_required:=v_result.late_review_required;
  submission_review_required:=v_result.submission_review_required;
  already_bound:=v_result.already_bound;
  return next;
end;
$$;
alter function app.reserve_telegram_onewin_combined_v2_followup(uuid,text)
  owner to postgres;
revoke all on function app.reserve_telegram_onewin_combined_v2_followup(uuid,text)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;
grant execute on function app.reserve_telegram_onewin_combined_v2_followup(uuid,text)
  to fetanagent_player_actions_runtime;

-- Revised function app.guard_onewin_combined_media_binding for independent submitted requests.
create or replace function app.guard_onewin_combined_media_binding()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if new.saved_selection_id is null
    or new.saved_selection_id is distinct from
      app.onewin_saved_selection_at_telegram_update(
        (select event.customer_identity_id from app.inbound_events event
          where event.id=new.origin_inbound_event_id),
        new.telegram_update_id) then
    raise exception 'The 1win image does not match its saved User ID.';
  end if;
  if not exists (
    select 1 from app.inbound_events event
      join app.customer_identities identity on identity.id=event.customer_identity_id
      join app.telegram_identities telegram_identity
        on telegram_identity.customer_identity_id=identity.id
      join app.onewin_combined_requests request
        on request.payment_session_id=new.payment_session_id
       and request.customer_identity_id=identity.id
     where event.id=new.origin_inbound_event_id and event.channel='telegram'
       and event.telegram_update_id=new.telegram_update_id
       and identity.identity_kind='telegram' and identity.status='active'
       and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
       and identity.external_subject=telegram_identity.telegram_user_id::text
       and app.telegram_deposit_platform_at_update(identity.id,event.telegram_update_id)
         ='onewin'
  ) or exists (select 1 from app.telegram_kemerbet_media_bindings binding
      where binding.telegram_update_id=new.telegram_update_id)
    or exists (select 1 from app.onewin_telegram_media_bindings binding
      where binding.telegram_update_id=new.telegram_update_id) then
    raise exception 'The combined 1win media update has another route.';
  end if;
  return new;
end;
$$;
-- Revised function app.enqueue_telegram_onewin_combined_media for independent submitted requests.
create or replace function app.enqueue_telegram_onewin_combined_media(
  p_origin_inbound_event_id uuid,p_request_id uuid,p_file_id text,
  p_file_kind text,p_file_size integer,p_caption text
) returns table(accepted boolean,newly_enqueued boolean,
  media_update_id bigint,request_id uuid)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_chat_id bigint;
  v_request app.onewin_combined_requests%rowtype;
  v_request_origin_update_id bigint;
  v_selected app.onewin_payment_sessions%rowtype;
  v_existing app.onewin_combined_telegram_media_bindings%rowtype;
  v_enqueued record;
  v_effective_request_id uuid;
  v_saved_selection_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_request_id is null or p_file_kind not in ('photo','image','pdf')
    or p_file_kind is null then
    raise exception using errcode='22023',message='Invalid 1win media intake.';
  end if;
  -- Match the shared queue's lock order before locking the private event.
  perform pg_catalog.pg_advisory_xact_lock(174001921);
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  v_effective_request_id:=app.onewin_combined_request_at_proof_event(
    p_origin_inbound_event_id,p_request_id);
  v_saved_selection_id:=app.onewin_saved_selection_at_telegram_update(
    v_scope.customer_identity_id,v_event.telegram_update_id);
  select binding.* into v_existing
    from app.onewin_combined_telegram_media_bindings binding
   where binding.telegram_update_id=v_event.telegram_update_id for share;
  if v_existing.telegram_update_id is not null then
    v_effective_request_id:=v_existing.payment_session_id;
    v_saved_selection_id:=v_existing.saved_selection_id;
  end if;
  select telegram_identity.private_chat_id into v_chat_id
    from app.telegram_identities telegram_identity
   where telegram_identity.customer_identity_id=v_scope.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id;
  select request.* into v_request from app.onewin_combined_requests request
   where request.payment_session_id=v_effective_request_id
     and request.customer_identity_id=v_scope.customer_identity_id;
  if v_request.payment_session_id is not null then
    select event.telegram_update_id into v_request_origin_update_id
      from app.inbound_events event
     where event.id=v_request.origin_inbound_event_id;
  end if;
  select session.* into v_selected from app.onewin_payment_sessions session
   where session.id=coalesce(
     (select choice.selected_payment_session_id
       from app.onewin_combined_request_selections choice
       where choice.payment_session_id=v_effective_request_id),
       v_effective_request_id) for update;
  if v_existing.telegram_update_id is null
    and v_saved_selection_id is not null
    and v_selected.selection_id is distinct from v_saved_selection_id then
    v_effective_request_id:=app.onewin_derive_combined_request_for_event(
      v_effective_request_id,p_origin_inbound_event_id,v_saved_selection_id);
    select request.* into v_request from app.onewin_combined_requests request
     where request.payment_session_id=v_effective_request_id;
    select session.* into v_selected from app.onewin_payment_sessions session
     where session.id=v_effective_request_id for update;
    select event.telegram_update_id into v_request_origin_update_id
      from app.inbound_events event
     where event.id=v_request.origin_inbound_event_id;
  end if;
  if v_chat_id is null or v_request.payment_session_id is null
    or v_event.telegram_update_id<v_request_origin_update_id
    or (v_event.telegram_update_id=v_request_origin_update_id
      and v_selected.derived_from_request_id is null)
    or v_selected.id is null or v_selected.status not in
      ('active','proof_pending','expired_review')
    or v_selected.selection_id is distinct from v_saved_selection_id
    or app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_event.telegram_update_id)<>'onewin'
    or (v_scope.processed_at is not null and not exists (
      select 1 from app.onewin_combined_telegram_media_bindings binding
       where binding.origin_inbound_event_id=p_origin_inbound_event_id
         and binding.payment_session_id=v_effective_request_id)) then
    raise exception 'The combined 1win media request is unavailable.';
  end if;
  if v_existing.telegram_update_id is not null then
    if v_existing.origin_inbound_event_id<>p_origin_inbound_event_id
      or v_existing.payment_session_id<>v_effective_request_id
      or v_existing.saved_selection_id<>v_saved_selection_id then
      raise exception 'The replayed 1win media binding conflicts.';
    end if;
  else
    insert into app.onewin_combined_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id,
      saved_selection_id)
    values(v_event.telegram_update_id,p_origin_inbound_event_id,
      v_effective_request_id,v_saved_selection_id);
  end if;
  select * into v_enqueued from app.enqueue_telegram_deposit_media(
    v_event.telegram_update_id,v_chat_id,p_file_id,p_file_kind,p_file_size,
    p_caption,null);
  if v_enqueued.accepted is distinct from true then
    raise exception 'The 1win media queue is temporarily unavailable.';
  end if;
  update app.telegram_deposit_media_jobs job set selected_player_id=null
   where job.telegram_update_id=v_event.telegram_update_id;
  if v_selected.status='active' then
    update app.onewin_payment_sessions session
       set status='proof_pending',status_changed_at=pg_catalog.clock_timestamp(),
           updated_at=pg_catalog.clock_timestamp()
     where session.id=v_selected.id and session.status='active';
  end if;
  accepted:=true; newly_enqueued:=v_enqueued.newly_enqueued;
  media_update_id:=v_event.telegram_update_id;
  request_id:=v_effective_request_id;
  return next;
end;
$$;

-- OCR may discover an earlier FT only after a newer card was opened. In that
-- case stop at Support rather than putting the same transfer on a new User ID.
create or replace function app.capture_leased_telegram_onewin_combined_media_candidate(
  p_telegram_update_id bigint,p_media_lease_token uuid,
  p_detected_provider_code text,p_reference_ciphertext text,
  p_reference_fingerprint text,p_reference_masked text,
  p_reference_key_version smallint,p_reference_profile_version smallint,
  p_semantic_input_hmac text,p_v2_token_ciphertext text default null,
  p_v2_token_fingerprint text default null
) returns table(candidate_id uuid,proof_status text,submitted_at timestamptz,
  request_replayed boolean,duplicate_state text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_binding record;
  v_proof record;
  v_job app.telegram_deposit_media_jobs%rowtype;
  v_file_kind text;
  v_identity_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win media candidate is unavailable.';
  end if;
  select * into v_binding from app.get_leased_telegram_onewin_combined_media_binding(
    p_telegram_update_id,p_media_lease_token);
  if v_binding.origin_inbound_event_id is null then
    raise exception 'The 1win media lease is unavailable.';
  end if;
  select event.customer_identity_id into v_identity_id from app.inbound_events event
   where event.id=v_binding.origin_inbound_event_id;
  if p_detected_provider_code='cbe_bank'
    and p_reference_fingerprint ~ '^[0-9a-f]{64}$'
    and exists (
      select 1 from app.onewin_payment_proof_candidates candidate
      join app.onewin_payment_sessions session
        on session.id=candidate.payment_session_id
       where session.customer_identity_id=v_identity_id
         and candidate.provider_code='cbe_bank'
         and candidate.reference_fingerprint=p_reference_fingerprint
         and candidate.origin_inbound_event_id<>v_binding.origin_inbound_event_id
    ) then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select job.file_kind into v_file_kind from app.telegram_deposit_media_jobs job
   where job.telegram_update_id=p_telegram_update_id
     and job.status='leased' and job.lease_token=p_media_lease_token
     and job.lease_expires_at>pg_catalog.clock_timestamp();
  if v_file_kind is null then
    raise exception 'The 1win media lease is unavailable.';
  end if;
  select * into v_proof from app.reserve_telegram_onewin_combined_proof_event(
    v_binding.origin_inbound_event_id,v_binding.request_id,
    p_detected_provider_code,
    case when v_file_kind='pdf' then 'document' else 'photo' end);
  select job.* into v_job from app.telegram_deposit_media_jobs job
   where job.telegram_update_id=p_telegram_update_id
     and job.status='leased' and job.lease_token=p_media_lease_token
     and job.lease_expires_at>pg_catalog.clock_timestamp()
     and job.file_kind=v_file_kind for update;
  if v_job.telegram_update_id is null then
    raise exception 'The 1win media lease is unavailable.';
  end if;
  return query select * from app.capture_telegram_onewin_payment_candidate(
    v_binding.origin_inbound_event_id,v_proof.payment_session_id,
    p_detected_provider_code,p_reference_ciphertext,p_reference_fingerprint,
    p_reference_masked,p_reference_key_version,p_reference_profile_version,
    p_semantic_input_hmac,p_v2_token_ciphertext,p_v2_token_fingerprint);
end;
$$;
alter function app.capture_leased_telegram_onewin_combined_media_candidate(
  bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)
  owner to postgres;
commit;
