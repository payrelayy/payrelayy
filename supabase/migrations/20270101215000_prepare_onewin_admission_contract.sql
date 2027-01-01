-- Protected 1win admission contract. The route and all three source adapters
-- are CHECK-off. No runtime role receives EXECUTE in this preparation release.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_payment_source_controls (
  provider_code text primary key check (provider_code in ('telebirr', 'cbe_birr', 'cbe_bank')),
  ready boolean not null default false check (not ready),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
insert into app.onewin_payment_source_controls(provider_code)
  values ('telebirr'), ('cbe_birr'), ('cbe_bank');
alter table app.onewin_payment_source_controls owner to postgres;
alter table app.onewin_payment_source_controls enable row level security;
alter table app.onewin_payment_source_controls force row level security;
revoke all on app.onewin_payment_source_controls
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create table app.onewin_payment_method_action_receipts (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  provider_code text not null check (provider_code in ('telebirr', 'cbe_birr', 'cbe_bank')),
  outcome_code text not null check (outcome_code in (
    'admitted', 'route_off', 'method_unavailable', 'user_id_required',
    'payment_pending', 'session_expired', 'correction_required', 'stale_event',
    'receiver_unavailable', 'policy_unavailable'
  )),
  payment_session_id uuid references app.onewin_payment_sessions(id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_payment_method_action_receipts_outcome_shape check (
    (outcome_code = 'admitted') = (payment_session_id is not null)
  )
);
create trigger onewin_payment_method_action_receipts_immutable
  before update or delete on app.onewin_payment_method_action_receipts
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_payment_method_action_receipts owner to postgres;
alter table app.onewin_payment_method_action_receipts enable row level security;
alter table app.onewin_payment_method_action_receipts force row level security;
revoke all on app.onewin_payment_method_action_receipts
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.admit_telegram_onewin_payment_method(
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
begin
  if p_provider_code not in ('telebirr', 'cbe_birr', 'cbe_bank')
    or p_provider_code is null then
    raise exception using errcode = '22023', message = 'Unknown 1win payment method.';
  end if;
  select * into v_scope
    from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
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
         and session.status in ('active', 'proof_pending', 'expired_review',
           'correction_pending')
       for update;
      if v_session.id is not null then
        if v_session.status = 'correction_pending' then
          v_outcome := 'correction_required';
        elsif v_session.status = 'expired_review'
          or v_session.payment_deadline_at <= pg_catalog.clock_timestamp() then
          -- Keep this session as the unique proof destination. A late payment
          -- must be reviewed against its frozen target/receiver, never sent to
          -- a newer selection or method from an unthreaded Telegram proof.
          if v_session.status = 'active' then
            update app.onewin_payment_sessions session
               set status = 'expired_review',
                   status_changed_at = pg_catalog.clock_timestamp(),
                   updated_at = pg_catalog.clock_timestamp()
             where session.id = v_session.id
             returning * into v_session;
          end if;
          v_outcome := 'session_expired';
        elsif v_session.status = 'active' and exists (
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
       where selection.customer_id = v_scope.customer_id
         and selection.customer_identity_id = v_scope.customer_identity_id
         and selection.purpose = 'selection'
       order by selection.confirmed_at desc, selection.id desc
       limit 1;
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
alter function app.admit_telegram_onewin_payment_method(uuid,text) owner to postgres;
revoke all on function app.admit_telegram_onewin_payment_method(uuid,text)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
