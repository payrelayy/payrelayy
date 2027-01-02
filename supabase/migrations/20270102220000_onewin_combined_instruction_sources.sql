-- A combined 1win instruction freezes every offered receiver revision before
-- the customer pays. The existing single-method session remains the parent;
-- its one-use claim, verification, and one-shot credit paths are unchanged.
-- No route is enabled and no runtime grant is added by this preparation.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_combined_requests (
  payment_session_id uuid primary key references app.onewin_payment_sessions(id) on delete restrict,
  origin_inbound_event_id uuid not null unique references app.inbound_events(id) on delete restrict,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger onewin_combined_requests_immutable
  before update or delete on app.onewin_combined_requests
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_combined_requests owner to postgres;
alter table app.onewin_combined_requests enable row level security;
alter table app.onewin_combined_requests force row level security;
revoke all on app.onewin_combined_requests from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_combined_request_sources (
  payment_session_id uuid not null references app.onewin_combined_requests(payment_session_id)
    on delete restrict,
  provider_code text not null check (provider_code in ('telebirr','cbe_birr','cbe_bank')),
  payment_provider_id uuid not null,
  receiver_account_id uuid not null,
  receiver_account_version integer not null check (receiver_account_version > 0),
  receiver_holder_name text not null,
  receiver_masked text not null check (receiver_masked ~ '^[*]{3}[0-9]{4}$'),
  receiver_reference_ciphertext text not null,
  receiver_reference_fingerprint text not null check
    (receiver_reference_fingerprint ~ '^[0-9a-f]{64}$'),
  receiver_instructions jsonb not null check
    (pg_catalog.jsonb_typeof(receiver_instructions)='object'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key(payment_session_id,provider_code),
  constraint onewin_combined_source_provider_fkey foreign key(payment_provider_id,provider_code)
    references app.payment_providers(id,code) on delete restrict,
  constraint onewin_combined_source_receiver_fkey foreign key(
    receiver_account_id,payment_provider_id,receiver_account_version)
    references app.receiver_accounts(id,provider_id,version) on delete restrict
);
create trigger onewin_combined_request_sources_immutable
  before update or delete on app.onewin_combined_request_sources
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_combined_request_sources owner to postgres;
alter table app.onewin_combined_request_sources enable row level security;
alter table app.onewin_combined_request_sources force row level security;
revoke all on app.onewin_combined_request_sources from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_combined_request_selections (
  payment_session_id uuid primary key references app.onewin_combined_requests(payment_session_id)
    on delete restrict,
  origin_inbound_event_id uuid not null unique references app.inbound_events(id) on delete restrict,
  provider_code text not null,
  selected_payment_session_id uuid not null unique references app.onewin_payment_sessions(id)
    on delete restrict,
  selected_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_combined_selection_source_fkey foreign key(payment_session_id,provider_code)
    references app.onewin_combined_request_sources(payment_session_id,provider_code)
    on delete restrict
);
create trigger onewin_combined_request_selections_immutable
  before update or delete on app.onewin_combined_request_selections
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_combined_request_selections owner to postgres;
alter table app.onewin_combined_request_selections enable row level security;
alter table app.onewin_combined_request_selections force row level security;
revoke all on app.onewin_combined_request_selections
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_combined_request_action_receipts (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  payment_session_id uuid references app.onewin_combined_requests(payment_session_id)
    on delete restrict,
  outcome_code text not null check (outcome_code in
    ('admitted','payment_pending','route_off','method_unavailable')),
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger onewin_combined_request_action_receipts_immutable
  before update or delete on app.onewin_combined_request_action_receipts
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_combined_request_action_receipts owner to postgres;
alter table app.onewin_combined_request_action_receipts enable row level security;
alter table app.onewin_combined_request_action_receipts force row level security;
revoke all on app.onewin_combined_request_action_receipts
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

alter table app.onewin_payment_sessions
  add column combined_parent_session_id uuid
  references app.onewin_combined_requests(payment_session_id) on delete restrict;
create unique index onewin_payment_sessions_combined_child_idx
  on app.onewin_payment_sessions(combined_parent_session_id)
  where combined_parent_session_id is not null;

create function app.enforce_onewin_combined_source_snapshot()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_session app.onewin_payment_sessions%rowtype;
  v_receiver app.receiver_accounts%rowtype;
begin
  select session.* into v_session from app.onewin_payment_sessions session
    join app.onewin_combined_requests request
      on request.payment_session_id=session.id
   where session.id=new.payment_session_id
     and request.customer_identity_id=session.customer_identity_id
     and session.status='active' for share of session;
  select receiver.* into v_receiver from app.receiver_accounts receiver
   where receiver.id=new.receiver_account_id
     and receiver.provider_id=new.payment_provider_id
     and receiver.version=new.receiver_account_version
     and receiver.status='active' and receiver.retired_at is null
     and receiver.active_from<=pg_catalog.clock_timestamp() for share;
  if v_session.id is null or v_receiver.id is null
    or new.receiver_holder_name is distinct from v_receiver.account_holder_name
    or new.receiver_masked is distinct from v_receiver.account_reference_masked
    or new.receiver_reference_ciphertext is distinct from
      v_receiver.account_reference_ciphertext
    or new.receiver_reference_fingerprint is distinct from
      v_receiver.account_reference_fingerprint
    or new.receiver_instructions is distinct from v_receiver.instructions
    or v_receiver.protection_profile_version is distinct from 1
    or v_receiver.encryption_key_version is distinct from 1
    or v_receiver.fingerprint_key_version is distinct from 1
    or new.receiver_reference_ciphertext not like
      'receiver-v1.' || new.provider_code || '.%'
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or not exists (select 1 from app.onewin_payment_source_controls source_control
      where source_control.provider_code=new.provider_code and source_control.ready)
    or not exists (select 1 from app.public_provider_deposit_controls() control
      where control.provider_code=new.provider_code and control.accepting)
  then raise exception 'The combined 1win receiver snapshot is unavailable.'; end if;
  return new;
end;
$$;
create trigger onewin_combined_source_snapshot_guard
  before insert on app.onewin_combined_request_sources
  for each row execute function app.enforce_onewin_combined_source_snapshot();
alter function app.enforce_onewin_combined_source_snapshot() owner to postgres;
revoke all on function app.enforce_onewin_combined_source_snapshot()
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- The first method is an internal anchor for the existing single-session
-- ledger. The customer sees every currently ready source frozen below, and
-- a later proof chooses its exact source. A source becoming Off cannot be
-- added to this instruction after the fact.
create function app.admit_telegram_onewin_combined_request(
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
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Combined 1win instructions are unavailable.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.telegram_update_id into v_update_id from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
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
  select session.* into v_parent from app.onewin_payment_sessions session
   where session.customer_identity_id=v_scope.customer_identity_id
     and session.status in ('active','proof_pending','expired_review','correction_pending')
   for update;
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
alter function app.admit_telegram_onewin_combined_request(uuid) owner to postgres;
revoke all on function app.admit_telegram_onewin_combined_request(uuid)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- A combined request keeps its public ID when a different offered payment
-- method is later selected. Old one-method requests have no combined row.
create function app.describe_active_telegram_onewin_combined_request(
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
       'correction_pending');
  if not found then
    request_id:=null; payment_deadline_at:=null; status:='none';
  end if;
  return next;
end;
$$;
alter function app.describe_active_telegram_onewin_combined_request(bigint,bigint)
  owner to postgres;
revoke all on function app.describe_active_telegram_onewin_combined_request(bigint,bigint)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- A proof chooses exactly one source offered on the original card. The
-- original Telegram update and immutable choice make worker retries replay
-- the same session. Method changes require another deposit request.
create function app.reserve_telegram_onewin_combined_proof_event(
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
  v_result record;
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
  select request.* into v_request from app.onewin_combined_requests request
   where request.payment_session_id=p_request_id
     and request.customer_identity_id=v_scope.customer_identity_id;
  if v_request.payment_session_id is null then
    raise exception 'The combined 1win instruction is unavailable.';
  end if;
  select event.telegram_update_id into v_request_origin_update_id
    from app.inbound_events event
   where event.id=v_request.origin_inbound_event_id;
  if v_event.telegram_update_id<=v_request_origin_update_id then
    raise exception 'This proof predates the 1win instruction.';
  end if;
  select anchor.* into v_anchor from app.onewin_payment_sessions anchor
   where anchor.id=p_request_id and anchor.customer_id=v_scope.customer_id
     and anchor.customer_identity_id=v_scope.customer_identity_id for update;
  select source.* into v_source from app.onewin_combined_request_sources source
   where source.payment_session_id=p_request_id
     and source.provider_code=p_detected_provider_code;
  if v_anchor.id is null or v_source.payment_session_id is null then
    raise exception 'The payment method was not on the 1win instruction.';
  end if;
  select choice.* into v_choice from app.onewin_combined_request_selections choice
   where choice.payment_session_id=p_request_id for update;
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
    if v_anchor.status not in ('active','expired_review') then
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
        freshness_window_seconds,opened_at,payment_deadline_at,
        status_changed_at,created_at,updated_at,combined_parent_session_id
      ) values (
        v_anchor.customer_id,v_anchor.customer_identity_id,v_anchor.selection_id,
        v_source.payment_provider_id,v_source.receiver_account_id,
        v_source.receiver_account_version,v_source.receiver_reference_ciphertext,
        v_source.receiver_reference_fingerprint,v_source.receiver_holder_name,
        v_source.receiver_masked,v_source.receiver_instructions,
        v_anchor.amount_policy_id,v_anchor.amount_policy_version,
        v_anchor.freshness_window_seconds,v_anchor.opened_at,
        v_anchor.payment_deadline_at,pg_catalog.clock_timestamp(),
        v_anchor.created_at,pg_catalog.clock_timestamp(),v_anchor.id
      ) returning * into v_selected;
    end if;
    insert into app.onewin_combined_request_selections(
      payment_session_id,origin_inbound_event_id,provider_code,
      selected_payment_session_id)
    values(p_request_id,p_origin_inbound_event_id,p_detected_provider_code,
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
  payment_session_id:=v_result.payment_session_id;
  provider_code:=v_result.provider_code;
  late_review_required:=v_result.late_review_required;
  submission_review_required:=v_result.submission_review_required;
  already_bound:=v_result.already_bound;
  return next;
end;
$$;
alter function app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text)
  owner to postgres;
revoke all on function app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Only an alternate source from an already issued immutable card may create
-- a child while a method or route has since turned Off. The old one-method
-- insert path retains every readiness check.
create or replace function app.guard_onewin_payment_session()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_anchor app.onewin_payment_sessions%rowtype;
  v_source app.onewin_combined_request_sources%rowtype;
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
        and (new.combined_parent_session_id is not null or status='active');
    if new.combined_parent_session_id is not null then
      select anchor.* into v_anchor from app.onewin_payment_sessions anchor
        join app.onewin_combined_requests request
          on request.payment_session_id=anchor.id
       where anchor.id=new.combined_parent_session_id
         and request.customer_identity_id=new.customer_identity_id
       for share of anchor;
      select source.* into v_source from app.onewin_combined_request_sources source
       where source.payment_session_id=new.combined_parent_session_id
         and source.payment_provider_id=new.payment_provider_id;
      if v_anchor.id is null or v_anchor.status<>'cancelled'
        or v_source.payment_session_id is null
        or v_anchor.customer_id<>new.customer_id
        or v_anchor.customer_identity_id<>new.customer_identity_id
        or v_anchor.selection_id<>new.selection_id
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
        or exists (select 1 from app.onewin_payment_proof_event_bindings binding
          where binding.payment_session_id=v_anchor.id)
        or exists (select 1 from app.onewin_payment_proof_candidates candidate
          where candidate.payment_session_id=v_anchor.id) then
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
    if new.status<>'active' or new.deposit_intent_id is not null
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
alter function app.guard_onewin_payment_session() owner to postgres;
revoke all on function app.guard_onewin_payment_session()
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Media has a platform and combined-request binding before OCR, but no
-- guessed payment method. The method is reserved only after extraction.
create table app.onewin_combined_telegram_media_bindings (
  telegram_update_id bigint primary key,
  origin_inbound_event_id uuid not null unique
    references app.inbound_events(id) on delete restrict,
  payment_session_id uuid not null
    references app.onewin_combined_requests(payment_session_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_combined_media_job_fkey foreign key(telegram_update_id)
    references app.telegram_deposit_media_jobs(telegram_update_id)
    on delete cascade deferrable initially deferred
);
create trigger onewin_combined_telegram_media_bindings_immutable
  before update on app.onewin_combined_telegram_media_bindings
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_combined_telegram_media_bindings owner to postgres;
alter table app.onewin_combined_telegram_media_bindings enable row level security;
alter table app.onewin_combined_telegram_media_bindings force row level security;
revoke all on app.onewin_combined_telegram_media_bindings
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.guard_onewin_combined_media_binding()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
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
create trigger onewin_combined_media_binding_guard
  before insert on app.onewin_combined_telegram_media_bindings
  for each row execute function app.guard_onewin_combined_media_binding();
alter function app.guard_onewin_combined_media_binding() owner to postgres;
revoke all on function app.guard_onewin_combined_media_binding()
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.enqueue_telegram_onewin_combined_media(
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
  select telegram_identity.private_chat_id into v_chat_id
    from app.telegram_identities telegram_identity
   where telegram_identity.customer_identity_id=v_scope.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id;
  select request.* into v_request from app.onewin_combined_requests request
   where request.payment_session_id=p_request_id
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
       where choice.payment_session_id=p_request_id),p_request_id) for share;
  if v_chat_id is null or v_request.payment_session_id is null
    or v_event.telegram_update_id<=v_request_origin_update_id
    or v_selected.id is null or v_selected.status not in
      ('active','proof_pending','expired_review')
    or app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_event.telegram_update_id)<>'onewin'
    or (v_scope.processed_at is not null and not exists (
      select 1 from app.onewin_combined_telegram_media_bindings binding
       where binding.origin_inbound_event_id=p_origin_inbound_event_id
         and binding.payment_session_id=p_request_id)) then
    raise exception 'The combined 1win media request is unavailable.';
  end if;
  select binding.* into v_existing
    from app.onewin_combined_telegram_media_bindings binding
   where binding.telegram_update_id=v_event.telegram_update_id for share;
  if v_existing.telegram_update_id is not null then
    if v_existing.origin_inbound_event_id<>p_origin_inbound_event_id
      or v_existing.payment_session_id<>p_request_id then
      raise exception 'The replayed 1win media binding conflicts.';
    end if;
  else
    insert into app.onewin_combined_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id)
    values(v_event.telegram_update_id,p_origin_inbound_event_id,p_request_id);
  end if;
  select * into v_enqueued from app.enqueue_telegram_deposit_media(
    v_event.telegram_update_id,v_chat_id,p_file_id,p_file_kind,p_file_size,
    p_caption,null);
  if v_enqueued.accepted is distinct from true then
    raise exception 'The 1win media queue is temporarily unavailable.';
  end if;
  update app.telegram_deposit_media_jobs job set selected_player_id=null
   where job.telegram_update_id=v_event.telegram_update_id;
  accepted:=true; newly_enqueued:=v_enqueued.newly_enqueued;
  media_update_id:=v_event.telegram_update_id; request_id:=p_request_id;
  return next;
end;
$$;
alter function app.enqueue_telegram_onewin_combined_media(uuid,uuid,text,text,integer,text)
  owner to postgres;
revoke all on function app.enqueue_telegram_onewin_combined_media(uuid,uuid,text,text,integer,text)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create or replace function app.guard_legacy_media_against_onewin_session()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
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
  if v_identity_id is null then return new; end if;
  v_mode:=app.telegram_deposit_platform_at_update(
    v_identity_id,new.telegram_update_id);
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
  ) or exists (
    select 1 from app.onewin_combined_telegram_media_bindings binding
      join app.onewin_combined_requests request
        on request.payment_session_id=binding.payment_session_id
     where binding.telegram_update_id=new.telegram_update_id
       and request.customer_identity_id=v_identity_id
  ) into v_onewin_bound;
  if (v_mode='onewin' and (not v_onewin_bound or not (
      exists (select 1 from app.onewin_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id)
      or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id))))
    or (v_mode='kemerbet' and (v_onewin_bound
      or exists (select 1 from app.onewin_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id)
      or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
        where binding.telegram_update_id=new.telegram_update_id)))
    or (v_mode='kemerbet' and not v_kemerbet_bound and exists (
      select 1 from app.onewin_payment_sessions payment_session
       where payment_session.customer_identity_id=v_identity_id
         and payment_session.status in
           ('active','proof_pending','expired_review','correction_pending')))
  then raise exception 'The Telegram media update does not match its platform.'; end if;
  return new;
end;
$$;
alter function app.guard_legacy_media_against_onewin_session() owner to postgres;

create or replace function app.claim_telegram_deposit_media()
returns table(media_update_id bigint,media_lease_token uuid,
  media_private_chat_id bigint,media_file_id text,media_file_kind text,
  media_file_size integer,media_caption text,media_selected_player_id text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='Telegram media claim is unavailable.';
  end if;
  delete from app.telegram_deposit_media_jobs job where job.telegram_update_id in (
    select old.telegram_update_id from app.telegram_deposit_media_jobs old
     where old.status='completed' and old.completed_at<v_now-interval '7 days'
     order by old.completed_at,old.telegram_update_id limit 100
  );
  select job.telegram_update_id into v_update_id
    from app.telegram_deposit_media_jobs job
   where job.status in ('pending','leased')
     and job.next_attempt_at<=v_now
     and (job.status<>'leased' or job.lease_expires_at<=v_now)
     and not exists (select 1 from app.onewin_telegram_media_bindings binding
       where binding.telegram_update_id=job.telegram_update_id)
     and not exists (select 1 from app.onewin_combined_telegram_media_bindings binding
       where binding.telegram_update_id=job.telegram_update_id)
     and not exists (
       select 1 from app.telegram_deposit_media_jobs earlier
        where earlier.private_chat_id=job.private_chat_id
          and earlier.telegram_update_id<job.telegram_update_id
          and earlier.status in ('pending','leased')
          and not exists (select 1 from app.onewin_telegram_media_bindings binding
            where binding.telegram_update_id=earlier.telegram_update_id)
          and not exists (select 1 from app.onewin_combined_telegram_media_bindings binding
            where binding.telegram_update_id=earlier.telegram_update_id)
     )
   order by job.created_at,job.telegram_update_id
   limit 1 for update skip locked;
  if v_update_id is null then return; end if;
  return query update app.telegram_deposit_media_jobs job
     set status='leased',attempts=job.attempts+1,
         lease_token=pg_catalog.gen_random_uuid(),
         lease_expires_at=v_now+interval '3 minutes',
         next_attempt_at=v_now+interval '3 minutes'
   where job.telegram_update_id=v_update_id
   returning job.telegram_update_id,job.lease_token,job.private_chat_id,
     job.file_id,job.file_kind,job.file_size,job.caption,job.selected_player_id;
end;
$$;
alter function app.claim_telegram_deposit_media() owner to postgres;

create or replace function app.claim_telegram_onewin_deposit_media()
returns table(media_update_id bigint,media_lease_token uuid,
  media_private_chat_id bigint,media_file_id text,media_file_kind text,
  media_file_size integer,media_caption text,media_selected_player_id text)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win media claim is unavailable.';
  end if;
  select job.telegram_update_id into v_update_id
    from app.telegram_deposit_media_jobs job
   where job.status in ('pending','leased')
     and job.next_attempt_at<=v_now
     and (job.status<>'leased' or job.lease_expires_at<=v_now)
     and (exists (select 1 from app.onewin_telegram_media_bindings binding
       where binding.telegram_update_id=job.telegram_update_id)
       or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
       where binding.telegram_update_id=job.telegram_update_id))
     and not exists (
       select 1 from app.telegram_deposit_media_jobs earlier
        where earlier.private_chat_id=job.private_chat_id
          and earlier.telegram_update_id<job.telegram_update_id
          and earlier.status in ('pending','leased')
          and (exists (select 1 from app.onewin_telegram_media_bindings binding
            where binding.telegram_update_id=earlier.telegram_update_id)
            or exists (select 1 from app.onewin_combined_telegram_media_bindings binding
            where binding.telegram_update_id=earlier.telegram_update_id))
     )
   order by job.created_at,job.telegram_update_id
   limit 1 for update of job skip locked;
  if v_update_id is null then return; end if;
  return query update app.telegram_deposit_media_jobs job
     set status='leased',attempts=job.attempts+1,
         lease_token=pg_catalog.gen_random_uuid(),
         lease_expires_at=v_now+interval '3 minutes',
         next_attempt_at=v_now+interval '3 minutes'
   where job.telegram_update_id=v_update_id
   returning job.telegram_update_id,job.lease_token,job.private_chat_id,
     job.file_id,job.file_kind,job.file_size,job.caption,null::text;
end;
$$;
alter function app.claim_telegram_onewin_deposit_media() owner to postgres;
-- CREATE OR REPLACE retains each existing claim function's exact ACL.
-- In particular, legacy KemerBet media keeps its predecessor grant while
-- the dedicated 1win claimant keeps its successor-runtime grant.

create function app.get_leased_telegram_onewin_combined_media_binding(
  p_telegram_update_id bigint,p_media_lease_token uuid
) returns table(origin_inbound_event_id uuid,request_id uuid)
language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win media binding is unavailable.';
  end if;
  return query select binding.origin_inbound_event_id,binding.payment_session_id
    from app.telegram_deposit_media_jobs job
    join app.onewin_combined_telegram_media_bindings binding
      on binding.telegram_update_id=job.telegram_update_id
   where job.telegram_update_id=p_telegram_update_id
     and job.status='leased' and job.lease_token=p_media_lease_token
     and job.lease_expires_at>pg_catalog.clock_timestamp();
end;
$$;
alter function app.get_leased_telegram_onewin_combined_media_binding(bigint,uuid)
  owner to postgres;
revoke all on function app.get_leased_telegram_onewin_combined_media_binding(bigint,uuid)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.capture_leased_telegram_onewin_combined_media_candidate(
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
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win media candidate is unavailable.';
  end if;
  select * into v_binding from app.get_leased_telegram_onewin_combined_media_binding(
    p_telegram_update_id,p_media_lease_token);
  if v_binding.origin_inbound_event_id is null then
    raise exception 'The 1win media lease is unavailable.';
  end if;
  select job.file_kind into v_file_kind from app.telegram_deposit_media_jobs job
   where job.telegram_update_id=p_telegram_update_id
     and job.status='leased' and job.lease_token=p_media_lease_token
     and job.lease_expires_at>pg_catalog.clock_timestamp();
  if v_file_kind is null then
    raise exception 'The 1win media lease is unavailable.';
  end if;
  -- Reserve the proof first: this locks the private Telegram scope and the
  -- selected payment session in the same order as duplicate media enqueue.
  -- A later lease check rolls back the reservation if the lease has changed.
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
revoke all on function app.capture_leased_telegram_onewin_combined_media_candidate(
  bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

-- Direct runtime calls are limited to the signed combined intake and OCR
-- adapters. Internal guards, source snapshots and child session tables remain
-- inaccessible to the application role.
grant execute on function app.admit_telegram_onewin_combined_request(uuid),
  app.describe_active_telegram_onewin_combined_request(bigint,bigint),
  app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text),
  app.enqueue_telegram_onewin_combined_media(uuid,uuid,text,text,integer,text),
  app.get_leased_telegram_onewin_combined_media_binding(bigint,uuid),
  app.capture_leased_telegram_onewin_combined_media_candidate(
    bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)
  to fetanagent_player_actions_runtime;

commit;
