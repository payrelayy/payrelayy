-- Referral messages are derived from committed reward and Owner-decision records.
-- They do not authorize a deposit, claim a payment, or execute a Player credit.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.telegram_referral_notifications (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  source_kind text not null check (source_kind in ('reward','payout')),
  source_id uuid not null,
  inviter_customer_id uuid not null references app.customers(id) on delete restrict,
  private_chat_id bigint not null check (private_chat_id > 0 and private_chat_id <= 9007199254740991),
  outcome_code text not null check (outcome_code in ('earned','credited','declined')),
  amount_minor bigint not null check (amount_minor > 0),
  event_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','leased','sent','unavailable')),
  attempts smallint not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default pg_catalog.clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  telegram_message_id bigint check (telegram_message_id is null or telegram_message_id > 0),
  sent_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (source_kind,source_id),
  check ((source_kind = 'reward' and outcome_code = 'earned') or
         (source_kind = 'payout' and outcome_code in ('credited','declined'))),
  check ((status = 'pending' and lease_expires_at is null and sent_at is null) or
         (status = 'leased' and lease_token is not null and lease_expires_at is not null
           and sent_at is null) or
         (status = 'sent' and lease_token is not null and lease_expires_at is null
           and sent_at is not null and telegram_message_id is not null) or
         (status = 'unavailable' and lease_expires_at is null and sent_at is null))
);
create index telegram_referral_notifications_pending_idx
  on app.telegram_referral_notifications(next_attempt_at,event_at,id)
  where status in ('pending','leased');
create index referral_rewards_notification_scan_idx
  on app.referral_rewards(earned_at,invitee_customer_id);
create index referral_payout_decision_notification_scan_idx
  on app.referral_payout_requests(decided_at,id)
  where status in ('paid','rejected');

-- Only events committed after this migration are eligible for a new message.
create table app.telegram_referral_notification_cutover (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null
);
insert into app.telegram_referral_notification_cutover(singleton,enabled_at)
values (true,pg_catalog.clock_timestamp());

alter table app.telegram_referral_notifications owner to postgres;
alter table app.telegram_referral_notification_cutover owner to postgres;
alter table app.telegram_referral_notifications enable row level security;
alter table app.telegram_referral_notifications force row level security;
alter table app.telegram_referral_notification_cutover enable row level security;
alter table app.telegram_referral_notification_cutover force row level security;
revoke all on table app.telegram_referral_notifications,
  app.telegram_referral_notification_cutover
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

create function app.claim_telegram_referral_notification()
returns table(notification_id uuid,notification_lease_token uuid,
  notification_private_chat_id bigint,notification_outcome_code text,
  notification_amount_minor text,notification_available_minor text,
  notification_can_request_credit boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutover timestamptz; v_delivery_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Referral notification is unavailable.';
  end if;
  select enabled_at into v_cutover from app.telegram_referral_notification_cutover
    where singleton = true;
  if v_cutover is null then return; end if;

  insert into app.telegram_referral_notifications(
    source_kind,source_id,inviter_customer_id,private_chat_id,
    outcome_code,amount_minor,event_at,next_attempt_at)
  select 'reward',reward.invitee_customer_id,reward.inviter_customer_id,
    recipient.private_chat_id,'earned',reward.amount_minor,reward.earned_at,v_now
    from app.referral_rewards reward
    join lateral (
      select telegram.private_chat_id from app.customer_identities identity
      join app.telegram_identities telegram on telegram.customer_identity_id = identity.id
      where identity.customer_id = reward.inviter_customer_id
        and identity.identity_kind = 'telegram' and identity.status = 'active'
        and identity.external_subject = telegram.telegram_user_id::text
        and telegram.private_chat_id = telegram.telegram_user_id
        and telegram.private_chat_id <= 9007199254740991
      order by identity.created_at,identity.id limit 1
    ) recipient on true
    where reward.earned_at >= v_cutover and reward.earned_at <= v_now
      and not exists (select 1 from app.telegram_referral_notifications existing
        where existing.source_kind = 'reward' and existing.source_id = reward.invitee_customer_id)
    order by reward.earned_at,reward.invitee_customer_id limit 100
  on conflict (source_kind,source_id) do nothing;

  insert into app.telegram_referral_notifications(
    source_kind,source_id,inviter_customer_id,private_chat_id,
    outcome_code,amount_minor,event_at,next_attempt_at)
  select 'payout',request.id,request.inviter_customer_id,recipient.private_chat_id,
    case when request.status = 'paid' then 'credited' else 'declined' end,
    request.amount_minor,request.decided_at,v_now
    from app.referral_payout_requests request
    join lateral (
      select telegram.private_chat_id from app.customer_identities identity
      join app.telegram_identities telegram on telegram.customer_identity_id = identity.id
      where identity.customer_id = request.inviter_customer_id
        and identity.identity_kind = 'telegram' and identity.status = 'active'
        and identity.external_subject = telegram.telegram_user_id::text
        and telegram.private_chat_id = telegram.telegram_user_id
        and telegram.private_chat_id <= 9007199254740991
      order by identity.created_at,identity.id limit 1
    ) recipient on true
    where request.status in ('paid','rejected') and request.decided_at >= v_cutover
      and request.decided_at <= v_now
      and not exists (select 1 from app.telegram_referral_notifications existing
        where existing.source_kind = 'payout' and existing.source_id = request.id)
    order by request.decided_at,request.id limit 100
  on conflict (source_kind,source_id) do nothing;

  update app.telegram_referral_notifications delivery
    set status = 'unavailable',lease_token = null,lease_expires_at = null,updated_at = v_now
    where delivery.status = 'leased' and delivery.attempts >= 10
      and delivery.lease_expires_at <= v_now;

  select delivery.id into v_delivery_id from app.telegram_referral_notifications delivery
    where delivery.status in ('pending','leased') and delivery.attempts < 10
      and delivery.next_attempt_at <= v_now
      and (delivery.status = 'pending' or delivery.lease_expires_at <= v_now)
    order by delivery.next_attempt_at,delivery.event_at,delivery.id
    limit 1 for update skip locked;
  if v_delivery_id is null then return; end if;

  update app.telegram_referral_notifications delivery
    set status = 'leased',attempts = delivery.attempts + 1,
      lease_token = pg_catalog.gen_random_uuid(),
      lease_expires_at = v_now + interval '90 seconds',
      next_attempt_at = v_now + interval '90 seconds',updated_at = v_now
    where delivery.id = v_delivery_id;

  return query
    select delivery.id,delivery.lease_token,delivery.private_chat_id,
      delivery.outcome_code,delivery.amount_minor::text,balance.available_minor::text,
      (settings.enabled and balance.available_minor >= settings.minimum_payout_minor
        and balance.pending_minor = 0)
    from app.telegram_referral_notifications delivery
    cross join lateral app.referral_balance(delivery.inviter_customer_id) balance
    cross join app.referral_settings settings
    where delivery.id = v_delivery_id and settings.key = 'default';
end;
$$;

create function app.complete_telegram_referral_notification(
  p_notification_id uuid,p_lease_token uuid,p_result text,
  p_telegram_message_id bigint default null)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_delivery app.telegram_referral_notifications%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Referral notification is unavailable.';
  end if;
  if p_notification_id is null or p_lease_token is null or
     p_result is null or p_result not in ('sent','retry','unavailable') or
     (p_result = 'sent' and (p_telegram_message_id is null or p_telegram_message_id <= 0)) or
     (p_result <> 'sent' and p_telegram_message_id is not null) then return false; end if;
  select * into v_delivery from app.telegram_referral_notifications
    where id = p_notification_id for update;
  if v_delivery.id is null or v_delivery.lease_token is distinct from p_lease_token then
    return false;
  end if;
  if v_delivery.status = 'sent' and p_result = 'sent'
     and v_delivery.telegram_message_id = p_telegram_message_id then return true; end if;
  if v_delivery.status <> 'leased' or v_delivery.lease_expires_at <= v_now then return false; end if;
  if p_result = 'sent' then
    update app.telegram_referral_notifications
      set status = 'sent',lease_expires_at = null,telegram_message_id = p_telegram_message_id,
        sent_at = v_now,updated_at = v_now where id = p_notification_id;
  elsif p_result = 'unavailable' or v_delivery.attempts >= 10 then
    update app.telegram_referral_notifications
      set status = 'unavailable',lease_token = null,lease_expires_at = null,
        updated_at = v_now where id = p_notification_id;
  else
    update app.telegram_referral_notifications
      set status = 'pending',lease_token = null,lease_expires_at = null,
        next_attempt_at = v_now + pg_catalog.make_interval(
          secs => pg_catalog.least(300,5 * (1 << v_delivery.attempts))),
        updated_at = v_now where id = p_notification_id;
  end if;
  return true;
end;
$$;

create function app.get_owner_referral_history(
  p_actor_auth_user_id uuid,p_status text,p_before_at timestamptz,
  p_before_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare v_items jsonb := '[]'::jsonb; v_count integer := 0;
  v_more boolean := false; v_last_at timestamptz; v_last_id uuid; v_request record;
begin
  if session_user <> 'fetanagent_owner_control_runtime' or p_actor_auth_user_id is null
    or p_status is null or p_status not in ('pending','paid','rejected')
    or p_limit is null or p_limit not between 1 and 50
    or (p_before_at is null) <> (p_before_id is null)
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501',message = 'An active Owner is required.';
  end if;
  for v_request in
    select request.id,request.amount_minor,request.player_id_snapshot,
      request.status,request.requested_at,request.decided_at,
      telegram.telegram_user_id
      from app.referral_payout_requests request
      join app.inbound_events inbound on inbound.id = request.origin_inbound_event_id
      join app.telegram_identities telegram
        on telegram.customer_identity_id = inbound.customer_identity_id
      where request.status = p_status and
        (p_before_at is null or
          (request.requested_at,request.id) < (p_before_at,p_before_id))
      order by request.requested_at desc,request.id desc limit p_limit + 1
  loop
    if v_count = p_limit then v_more := true; exit; end if;
    v_items := v_items || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'id',v_request.id,'telegramId',v_request.telegram_user_id::text,
      'amountMinor',v_request.amount_minor::text,'playerId',v_request.player_id_snapshot,
      'status',v_request.status,'requestedAt',v_request.requested_at,
      'decidedAt',v_request.decided_at));
    v_last_at := v_request.requested_at;
    v_last_id := v_request.id;
    v_count := v_count + 1;
  end loop;
  return pg_catalog.jsonb_build_object(
    'status',p_status,
    'totalCount',(select count(*) from app.referral_payout_requests where status = p_status),
    'totalMinor',(select coalesce(sum(amount_minor),0)::text
      from app.referral_payout_requests where status = p_status),
    'requests',v_items,'hasMore',v_more,
    'nextBeforeAt',case when v_more then v_last_at else null end,
    'nextBeforeId',case when v_more then v_last_id else null end);
end;
$$;

alter function app.claim_telegram_referral_notification() owner to postgres;
alter function app.complete_telegram_referral_notification(uuid,uuid,text,bigint) owner to postgres;
alter function app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer) owner to postgres;
revoke all on function app.claim_telegram_referral_notification(),
  app.complete_telegram_referral_notification(uuid,uuid,text,bigint),
  app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer)
  from public,anon,authenticated,service_role,fetanagent_player_actions,
    fetanagent_player_actions_runtime,fetanagent_owner_control,
    fetanagent_owner_control_runtime;
grant execute on function app.claim_telegram_referral_notification(),
  app.complete_telegram_referral_notification(uuid,uuid,text,bigint)
  to fetanagent_player_actions;
grant execute on function app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer)
  to fetanagent_owner_control;
commit;
