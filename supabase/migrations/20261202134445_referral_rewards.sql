-- Referral rewards are a separate ETB ledger. They never claim an incoming payment,
-- enqueue a KemerBet credit, or change any financial switch or final-action fence.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.referral_settings (
  key text primary key check (key = 'default'),
  enabled boolean not null default true,
  reward_amount_minor bigint not null check (reward_amount_minor between 100 and 100000),
  minimum_first_deposit_minor bigint not null default 2500 check (minimum_first_deposit_minor = 2500),
  minimum_payout_minor bigint not null default 2500 check (minimum_payout_minor = 2500),
  version bigint not null default 1 check (version > 0),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_by_admin_id uuid references app.admin_users(id) on delete restrict
);
insert into app.referral_settings(key,reward_amount_minor) values ('default',1000);

create table app.referral_codes (
  customer_id uuid primary key references app.customers(id) on delete restrict,
  code text not null unique check (code ~ '^[0-9a-f]{32}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
create table app.referral_attributions (
  invitee_customer_id uuid primary key references app.customers(id) on delete restrict,
  inviter_customer_id uuid not null references app.referral_codes(customer_id) on delete restrict,
  referral_code text not null references app.referral_codes(code) on delete restrict,
  accepted_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (invitee_customer_id,inviter_customer_id),
  check (invitee_customer_id <> inviter_customer_id)
);
create index referral_attributions_inviter_idx on app.referral_attributions(inviter_customer_id);

-- A below-threshold first confirmed deposit permanently uses the first-deposit slot.
create table app.referral_first_deposits (
  invitee_customer_id uuid primary key references app.referral_attributions(invitee_customer_id) on delete restrict,
  source_kind text not null check (source_kind in ('automatic','owner_manual')),
  source_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  completed_at timestamptz not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (source_kind,source_id)
);
create table app.referral_rewards (
  invitee_customer_id uuid primary key references app.referral_first_deposits(invitee_customer_id) on delete restrict,
  inviter_customer_id uuid not null,
  amount_minor bigint not null check (amount_minor between 100 and 100000),
  earned_at timestamptz not null default pg_catalog.clock_timestamp(),
  foreign key (invitee_customer_id,inviter_customer_id)
    references app.referral_attributions(invitee_customer_id,inviter_customer_id) on delete restrict
);
create index referral_rewards_inviter_idx on app.referral_rewards(inviter_customer_id,earned_at desc);

create table app.referral_payout_requests (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  inviter_customer_id uuid not null references app.customers(id) on delete restrict,
  origin_inbound_event_id uuid not null unique references app.inbound_events(id) on delete restrict,
  amount_minor bigint not null check (amount_minor >= 2500),
  player_account_id uuid not null references app.customer_platform_players(id) on delete restrict,
  player_id_snapshot text not null check (player_id_snapshot ~ '^[^[:space:][:cntrl:]]{1,64}$'),
  status text not null default 'pending' check (status in ('pending','paid','rejected')),
  requested_at timestamptz not null default pg_catalog.clock_timestamp(),
  decided_at timestamptz,
  decided_by_admin_id uuid references app.admin_users(id) on delete restrict,
  check ((status = 'pending' and decided_at is null and decided_by_admin_id is null)
    or (status in ('paid','rejected') and decided_at is not null and decided_by_admin_id is not null))
);
create unique index referral_payout_one_pending_idx
  on app.referral_payout_requests(inviter_customer_id) where status = 'pending';
create index referral_payout_owner_queue_idx
  on app.referral_payout_requests(status,requested_at,id);
create index referral_payout_customer_idx
  on app.referral_payout_requests(inviter_customer_id,requested_at desc);

create function app.reject_referral_immutable_mutation()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'Referral evidence is immutable.';
end;
$$;
create trigger referral_codes_immutable before update or delete on app.referral_codes
  for each row execute function app.reject_referral_immutable_mutation();
create trigger referral_attributions_immutable before update or delete on app.referral_attributions
  for each row execute function app.reject_referral_immutable_mutation();
create trigger referral_first_deposits_immutable before update or delete on app.referral_first_deposits
  for each row execute function app.reject_referral_immutable_mutation();
create trigger referral_rewards_immutable before update or delete on app.referral_rewards
  for each row execute function app.reject_referral_immutable_mutation();

do $$
declare v_table text;
begin
  foreach v_table in array array[
    'referral_settings','referral_codes','referral_attributions','referral_first_deposits',
    'referral_rewards','referral_payout_requests'
  ] loop
    execute pg_catalog.format('alter table app.%I owner to postgres',v_table);
    execute pg_catalog.format('alter table app.%I enable row level security',v_table);
    execute pg_catalog.format('alter table app.%I force row level security',v_table);
    execute pg_catalog.format(
      'revoke all on table app.%I from public,anon,authenticated,service_role,fetanagent_player_actions,fetanagent_player_actions_runtime,fetanagent_owner_control,fetanagent_owner_control_runtime',
      v_table);
  end loop;
end;
$$;

create function app.referral_customer_for_inbound(p_inbound_event_id uuid)
returns uuid language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Referral action is unavailable.';
  end if;
  select identity.customer_id into v_customer_id
    from app.inbound_events event
    join app.customer_identities identity on identity.id = event.customer_identity_id
    join app.customers customer on customer.id = identity.customer_id
    join app.telegram_identities telegram on telegram.customer_identity_id = identity.id
   where event.id = p_inbound_event_id and event.channel = 'telegram'
     and identity.identity_kind = 'telegram' and identity.status = 'active'
     and customer.status = 'active'
     and identity.external_subject = telegram.telegram_user_id::text
     and telegram.private_chat_id = telegram.telegram_user_id;
  if v_customer_id is null then raise exception 'Referral action is unavailable.'; end if;
  return v_customer_id;
end;
$$;

create function app.capture_telegram_referral(p_inbound_event_id uuid,p_code text)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_invitee uuid; v_inviter uuid; v_existing uuid; v_enabled boolean;
begin
  v_invitee := app.referral_customer_for_inbound(p_inbound_event_id);
  if p_code is null or p_code !~ '^[0-9a-f]{32}$' then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral:'||v_invitee::text,20261202));
  select enabled into v_enabled from app.referral_settings where key = 'default' for share;
  if v_enabled is distinct from true then return false; end if;
  select attribution.inviter_customer_id into v_existing
    from app.referral_attributions attribution where attribution.invitee_customer_id = v_invitee;
  if v_existing is not null then
    return exists(select 1 from app.referral_codes code
      where code.code = p_code and code.customer_id = v_existing);
  end if;
  select code.customer_id into v_inviter from app.referral_codes code
    join app.customers inviter on inviter.id = code.customer_id and inviter.status = 'active'
    where code.code = p_code;
  if v_inviter is null or v_inviter = v_invitee then return false; end if;
  if exists (
      select 1 from app.deposit_intents intent
       where intent.customer_id = v_invitee and intent.status = 'executed'
         and exists (select 1 from app.deposit_execution_attempts attempt
           where attempt.deposit_intent_id = intent.id
             and attempt.status = 'confirmed_executed'
             and attempt.exact_player_credit_match is true)
    ) or exists (
      select 1 from app.owner_manual_payment_cases manual
      left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
      left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
      where manual.status = 'manually_credited'
        and coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id) = v_invitee
    ) then return false;
  end if;
  insert into app.referral_attributions(invitee_customer_id,inviter_customer_id,referral_code)
    values (v_invitee,v_inviter,p_code) on conflict (invitee_customer_id) do nothing;
  return found;
end;
$$;

create function app.record_referral_first_deposit(
  p_customer_id uuid,p_source_kind text,p_source_id uuid,p_amount_minor bigint,p_completed_at timestamptz
) returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_inviter uuid; v_settings app.referral_settings%rowtype; v_inserted boolean;
begin
  if p_customer_id is null or p_source_id is null or p_amount_minor is null
     or p_completed_at is null or p_source_kind not in ('automatic','owner_manual') then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral:'||p_customer_id::text,20261202));
  select attribution.inviter_customer_id into v_inviter from app.referral_attributions attribution
    where attribution.invitee_customer_id = p_customer_id;
  if v_inviter is null then return; end if;
  insert into app.referral_first_deposits(
    invitee_customer_id,source_kind,source_id,amount_minor,completed_at
  ) values (p_customer_id,p_source_kind,p_source_id,p_amount_minor,p_completed_at)
  on conflict (invitee_customer_id) do nothing;
  v_inserted := found;
  if not v_inserted then return; end if;
  -- Serialize this first reward decision with Owner availability and amount edits.
  select * into v_settings from app.referral_settings where key = 'default' for share;
  if v_settings.key is null then raise exception 'Referral settings are unavailable.'; end if;
  if not v_settings.enabled or p_amount_minor < v_settings.minimum_first_deposit_minor then return; end if;
  insert into app.referral_rewards(invitee_customer_id,inviter_customer_id,amount_minor)
    values (p_customer_id,v_inviter,v_settings.reward_amount_minor);
end;
$$;

create function app.record_automatic_referral_deposit()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_intent app.deposit_intents%rowtype; v_attempt app.deposit_execution_attempts%rowtype;
begin
  if tg_table_name = 'deposit_intents' then
    if new.status <> 'executed' then return new; end if;
    select * into v_intent from app.deposit_intents where id = new.id;
  else
    if new.status <> 'confirmed_executed' or new.exact_player_credit_match is distinct from true then
      return new;
    end if;
    select * into v_intent from app.deposit_intents where id = new.deposit_intent_id;
  end if;
  if v_intent.status <> 'executed' then return new; end if;
  select * into v_attempt from app.deposit_execution_attempts attempt
    where attempt.deposit_intent_id = v_intent.id
      and attempt.status = 'confirmed_executed' and attempt.exact_player_credit_match is true
    order by attempt.resolved_at,attempt.id limit 1;
  if v_attempt.id is not null then
    perform app.record_referral_first_deposit(v_intent.customer_id,'automatic',v_intent.id,
      v_intent.expected_amount_minor,v_attempt.resolved_at);
  end if;
  return new;
end;
$$;
create trigger referral_automatic_intent_confirmed
after update of status on app.deposit_intents
for each row when (new.status = 'executed') execute function app.record_automatic_referral_deposit();
create trigger referral_automatic_attempt_confirmed
after update of status,exact_player_credit_match on app.deposit_execution_attempts
for each row when (new.status = 'confirmed_executed' and new.exact_player_credit_match is true)
execute function app.record_automatic_referral_deposit();

create function app.record_owner_manual_referral_deposit()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid;
begin
  if new.status <> 'manually_credited' then return new; end if;
  select coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id)
    into v_customer_id
    from app.owner_manual_payment_cases manual
    left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
    left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
    where manual.id = new.id;
  if v_customer_id is not null then
    perform app.record_referral_first_deposit(v_customer_id,'owner_manual',new.id,
      new.amount_minor,new.completed_at);
  end if;
  return new;
end;
$$;
create trigger referral_owner_manual_completed
after insert or update of status on app.owner_manual_payment_cases
for each row when (new.status = 'manually_credited')
execute function app.record_owner_manual_referral_deposit();

-- Earned rewards minus paid and pending reservations. Rejection releases the balance.
create function app.referral_balance(p_inviter_customer_id uuid)
returns table(earned_minor bigint,paid_minor bigint,pending_minor bigint,available_minor bigint)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select rewards.earned, payouts.paid, payouts.pending,
    rewards.earned - payouts.paid - payouts.pending
  from (select coalesce(sum(amount_minor),0)::bigint as earned
        from app.referral_rewards where inviter_customer_id = p_inviter_customer_id) rewards
  cross join (select coalesce(sum(amount_minor) filter (where status = 'paid'),0)::bigint as paid,
                     coalesce(sum(amount_minor) filter (where status = 'pending'),0)::bigint as pending
                from app.referral_payout_requests where inviter_customer_id = p_inviter_customer_id) payouts;
$$;

create function app.get_telegram_referral_snapshot(p_inbound_event_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid; v_code text; v_balance record; v_settings app.referral_settings%rowtype;
  v_pending app.referral_payout_requests%rowtype;
begin
  v_customer_id := app.referral_customer_for_inbound(p_inbound_event_id);
  select code into v_code from app.referral_codes where customer_id = v_customer_id;
  if v_code is null then
    for i in 1..3 loop
      insert into app.referral_codes(customer_id,code)
      values (v_customer_id,pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-',''))
      on conflict do nothing;
      select code into v_code from app.referral_codes where customer_id = v_customer_id;
      exit when v_code is not null;
    end loop;
  end if;
  if v_code is null then raise exception 'Referral link is unavailable.'; end if;
  select * into v_balance from app.referral_balance(v_customer_id);
  select * into v_settings from app.referral_settings where key = 'default';
  select * into v_pending from app.referral_payout_requests
    where inviter_customer_id = v_customer_id and status = 'pending';
  return pg_catalog.jsonb_build_object(
    'code',v_code,'enabled',v_settings.enabled,'rewardMinor',v_settings.reward_amount_minor::text,
    'minimumFirstDepositMinor',v_settings.minimum_first_deposit_minor::text,
    'minimumPayoutMinor',v_settings.minimum_payout_minor::text,
    'invitedCount',(select count(*) from app.referral_attributions where inviter_customer_id = v_customer_id),
    'qualifiedCount',(select count(*) from app.referral_rewards where inviter_customer_id = v_customer_id),
    'earnedMinor',v_balance.earned_minor::text,'availableMinor',v_balance.available_minor::text,
    'pendingMinor',v_balance.pending_minor::text,'pendingPlayerId',v_pending.player_id_snapshot,
    'latestPayoutStatus',(select status from app.referral_payout_requests
      where inviter_customer_id = v_customer_id order by requested_at desc,id desc limit 1)
  );
end;
$$;

create function app.referral_selected_player(p_inbound_event_id uuid)
returns table(player_account_id uuid,player_id text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select player.id,player.player_id from app.inbound_events event
  join app.telegram_player_selections selection on selection.telegram_identity_id = event.customer_identity_id
  join app.customer_platform_players player on player.id = selection.player_account_id
  join app.platforms platform on platform.id = player.platform_id
  where event.id = p_inbound_event_id and event.channel = 'telegram'
    and player.status = 'active' and player.validation_status = 'valid'
    and platform.code = 'kemerbet' and platform.status = 'active';
$$;

create function app.preview_telegram_referral_payout(p_inbound_event_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid; v_balance record; v_settings app.referral_settings%rowtype;
  v_player record;
begin
  v_customer_id := app.referral_customer_for_inbound(p_inbound_event_id);
  select * into v_balance from app.referral_balance(v_customer_id);
  select * into v_settings from app.referral_settings where key = 'default';
  if v_balance.pending_minor > 0 then return '{"status":"pending"}'::jsonb; end if;
  if not v_settings.enabled then return '{"status":"paused"}'::jsonb; end if;
  if v_balance.available_minor < v_settings.minimum_payout_minor then
    return '{"status":"below_minimum"}'::jsonb;
  end if;
  select * into v_player from app.referral_selected_player(p_inbound_event_id);
  if v_player.player_account_id is null then return '{"status":"player_missing"}'::jsonb; end if;
  return pg_catalog.jsonb_build_object('status','ready',
    'amountMinor',v_balance.available_minor::text,'playerId',v_player.player_id,
    'confirmationToken',pg_catalog.md5('referral-payout-v1:'||v_customer_id::text||':'||
      v_balance.available_minor::text||':'||v_player.player_account_id::text||':'||
      coalesce((select latest.id::text from app.referral_payout_requests latest
        where latest.inviter_customer_id = v_customer_id
        order by latest.requested_at desc,latest.id desc limit 1),'none')));
end;
$$;

create function app.request_telegram_referral_payout(p_inbound_event_id uuid,p_confirmation_token text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid; v_balance record; v_settings app.referral_settings%rowtype;
  v_player record; v_existing app.referral_payout_requests%rowtype; v_request_id uuid;
begin
  v_customer_id := app.referral_customer_for_inbound(p_inbound_event_id);
  if p_confirmation_token is null or p_confirmation_token !~ '^[0-9a-f]{32}$' then
    raise exception using errcode = '22023', message = 'Invalid referral confirmation.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral-payout:'||v_customer_id::text,20261202));
  select * into v_existing from app.referral_payout_requests
    where origin_inbound_event_id = p_inbound_event_id;
  if v_existing.id is not null then
    return pg_catalog.jsonb_build_object('status',v_existing.status,
      'amountMinor',v_existing.amount_minor::text,'playerId',v_existing.player_id_snapshot);
  end if;
  select * into v_balance from app.referral_balance(v_customer_id);
  select * into v_settings from app.referral_settings where key = 'default' for share;
  if v_balance.pending_minor > 0 then
    select * into v_existing from app.referral_payout_requests
      where inviter_customer_id = v_customer_id and status = 'pending';
    return pg_catalog.jsonb_build_object('status','pending',
      'amountMinor',v_existing.amount_minor::text,'playerId',v_existing.player_id_snapshot);
  end if;
  if not v_settings.enabled then return '{"status":"paused"}'::jsonb; end if;
  if v_balance.available_minor < v_settings.minimum_payout_minor then
    return '{"status":"below_minimum"}'::jsonb;
  end if;
  select * into v_player from app.referral_selected_player(p_inbound_event_id);
  if v_player.player_account_id is null then return '{"status":"player_missing"}'::jsonb; end if;
  if p_confirmation_token <> pg_catalog.md5('referral-payout-v1:'||v_customer_id::text||':'||
       v_balance.available_minor::text||':'||v_player.player_account_id::text||':'||
       coalesce((select latest.id::text from app.referral_payout_requests latest
         where latest.inviter_customer_id = v_customer_id
         order by latest.requested_at desc,latest.id desc limit 1),'none')) then
    return '{"status":"changed"}'::jsonb;
  end if;
  insert into app.referral_payout_requests(
    inviter_customer_id,origin_inbound_event_id,amount_minor,player_account_id,player_id_snapshot
  ) values (v_customer_id,p_inbound_event_id,v_balance.available_minor,
    v_player.player_account_id,v_player.player_id) returning id into v_request_id;
  insert into app.audit_events(actor_kind,actor_customer_id,action,resource_type,resource_id,metadata)
    values ('customer',v_customer_id,'referral.payout_requested','referral_payout_request',v_request_id,
      pg_catalog.jsonb_build_object('amount_minor',v_balance.available_minor));
  return pg_catalog.jsonb_build_object('status','pending',
    'amountMinor',v_balance.available_minor::text,'playerId',v_player.player_id);
end;
$$;

create function app.get_owner_referral_dashboard(p_actor_auth_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare v_result jsonb;
begin
  if session_user <> 'fetanagent_owner_control_runtime' or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users owner_user where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select pg_catalog.jsonb_build_object(
    'enabled',settings.enabled,'rewardMinor',settings.reward_amount_minor::text,
    'minimumFirstDepositMinor',settings.minimum_first_deposit_minor::text,
    'minimumPayoutMinor',settings.minimum_payout_minor::text,
    'version',settings.version::text,
    'invitedCount',(select count(*) from app.referral_attributions),
    'qualifiedCount',(select count(*) from app.referral_rewards),
    'pendingCount',(select count(*) from app.referral_payout_requests where status = 'pending'),
    'pendingMinor',(select coalesce(sum(amount_minor),0)::text from app.referral_payout_requests where status = 'pending'),
    'requests',coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id',pending.id,'telegramId',telegram.telegram_user_id::text,
      'amountMinor',pending.amount_minor::text,'playerId',pending.player_id_snapshot,
      'requestedAt',pending.requested_at) order by pending.requested_at,pending.id)
      from (select * from app.referral_payout_requests where status = 'pending'
        order by requested_at,id limit 50) pending
      join app.inbound_events request_event on request_event.id = pending.origin_inbound_event_id
      join app.telegram_identities telegram
        on telegram.customer_identity_id = request_event.customer_identity_id),'[]'::jsonb)
  ) into v_result from app.referral_settings settings where settings.key = 'default';
  return v_result;
end;
$$;

create function app.set_owner_referral_reward(p_actor_auth_user_id uuid,p_reward_amount_minor bigint)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_admin_id uuid; v_settings app.referral_settings%rowtype;
begin
  if session_user <> 'fetanagent_owner_control_runtime' or p_actor_auth_user_id is null
    or p_reward_amount_minor is null or p_reward_amount_minor not between 100 and 100000 then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select id into v_admin_id from app.admin_users where auth_user_id = p_actor_auth_user_id
    and role = 'owner' and status = 'active';
  if v_admin_id is null then raise exception using errcode = '42501', message = 'An active Owner is required.'; end if;
  select * into v_settings from app.referral_settings where key = 'default' for update;
  if v_settings.reward_amount_minor <> p_reward_amount_minor then
    update app.referral_settings set reward_amount_minor = p_reward_amount_minor,
      version = version + 1,updated_at = pg_catalog.clock_timestamp(),updated_by_admin_id = v_admin_id
      where key = 'default' returning * into v_settings;
    insert into app.audit_events(actor_kind,actor_admin_id,action,resource_type,metadata)
      values ('admin',v_admin_id,'referral.reward_amount_changed','referral_settings',
        pg_catalog.jsonb_build_object('new_amount_minor',p_reward_amount_minor));
  end if;
  return pg_catalog.jsonb_build_object('rewardMinor',v_settings.reward_amount_minor::text,
    'version',v_settings.version::text);
end;
$$;

create function app.set_owner_referral_enabled(p_actor_auth_user_id uuid,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_admin_id uuid; v_settings app.referral_settings%rowtype;
begin
  if session_user <> 'fetanagent_owner_control_runtime' or p_actor_auth_user_id is null
    or p_enabled is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select id into v_admin_id from app.admin_users where auth_user_id = p_actor_auth_user_id
    and role = 'owner' and status = 'active';
  if v_admin_id is null then raise exception using errcode = '42501', message = 'An active Owner is required.'; end if;
  select * into v_settings from app.referral_settings where key = 'default' for update;
  if v_settings.enabled is distinct from p_enabled then
    update app.referral_settings set enabled = p_enabled,
      version = version + 1,updated_at = pg_catalog.clock_timestamp(),updated_by_admin_id = v_admin_id
      where key = 'default' returning * into v_settings;
    insert into app.audit_events(actor_kind,actor_admin_id,action,resource_type,metadata)
      values ('admin',v_admin_id,'referral.availability_changed','referral_settings',
        pg_catalog.jsonb_build_object('enabled',p_enabled));
  end if;
  return pg_catalog.jsonb_build_object('enabled',v_settings.enabled,'version',v_settings.version::text);
end;
$$;

create function app.decide_owner_referral_payout(
  p_actor_auth_user_id uuid,p_request_id uuid,p_decision text,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_admin_id uuid; v_request app.referral_payout_requests%rowtype;
begin
  if session_user <> 'fetanagent_owner_control_runtime' or p_actor_auth_user_id is null
    or p_request_id is null or p_decision not in ('paid','rejected')
    or p_confirmed is distinct from true then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  select id into v_admin_id from app.admin_users where auth_user_id = p_actor_auth_user_id
    and role = 'owner' and status = 'active';
  if v_admin_id is null then raise exception using errcode = '42501', message = 'An active Owner is required.'; end if;
  select * into v_request from app.referral_payout_requests where id = p_request_id;
  if v_request.id is null then raise exception 'Referral request is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'referral-payout:'||v_request.inviter_customer_id::text,20261202));
  select * into v_request from app.referral_payout_requests where id = p_request_id for update;
  if v_request.status = p_decision then
    return pg_catalog.jsonb_build_object('status',v_request.status,'id',v_request.id);
  end if;
  if v_request.status <> 'pending' then raise exception 'Referral request was already decided.'; end if;
  update app.referral_payout_requests set status = p_decision,
    decided_at = pg_catalog.clock_timestamp(),decided_by_admin_id = v_admin_id
    where id = p_request_id and status = 'pending' returning * into v_request;
  insert into app.audit_events(actor_kind,actor_admin_id,action,resource_type,resource_id,metadata)
    values ('admin',v_admin_id,'referral.payout_'||p_decision,'referral_payout_request',p_request_id,
      pg_catalog.jsonb_build_object('amount_minor',v_request.amount_minor));
  return pg_catalog.jsonb_build_object('status',v_request.status,'id',v_request.id);
end;
$$;

-- Private grants only. The browser and public Supabase API never see these tables.
revoke all on function app.reject_referral_immutable_mutation(),
  app.referral_customer_for_inbound(uuid),app.capture_telegram_referral(uuid,text),
  app.record_referral_first_deposit(uuid,text,uuid,bigint,timestamptz),
  app.record_automatic_referral_deposit(),app.record_owner_manual_referral_deposit(),
  app.referral_balance(uuid),app.get_telegram_referral_snapshot(uuid),
  app.referral_selected_player(uuid),app.preview_telegram_referral_payout(uuid),
  app.request_telegram_referral_payout(uuid,text),app.get_owner_referral_dashboard(uuid),
  app.set_owner_referral_reward(uuid,bigint),app.set_owner_referral_enabled(uuid,boolean),
  app.decide_owner_referral_payout(uuid,uuid,text,boolean)
  from public,anon,authenticated,service_role,fetanagent_player_actions,
    fetanagent_player_actions_runtime,fetanagent_owner_control,fetanagent_owner_control_runtime;
grant execute on function app.capture_telegram_referral(uuid,text),
  app.get_telegram_referral_snapshot(uuid),app.preview_telegram_referral_payout(uuid),
  app.request_telegram_referral_payout(uuid,text) to fetanagent_player_actions;
grant execute on function app.get_owner_referral_dashboard(uuid),
  app.set_owner_referral_reward(uuid,bigint),app.set_owner_referral_enabled(uuid,boolean),
  app.decide_owner_referral_payout(uuid,uuid,text,boolean)
  to fetanagent_owner_control;

commit;
