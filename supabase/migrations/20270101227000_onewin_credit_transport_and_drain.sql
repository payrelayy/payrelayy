-- Separate platform-credit transport from customer payment admission. It is
-- CHECK-off until the guarded activation; no runtime receives a grant here.
-- A release drain blocks new leases under the same row lock as claim/fence.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_credit_transport_control (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  profile_ready boolean not null default false,
  drain_request_id uuid,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_credit_transport_preparation_only check(not enabled),
  constraint onewin_credit_transport_ready_shape check(enabled is false or profile_ready)
);
insert into app.onewin_credit_transport_control(singleton) values(true);
alter table app.onewin_credit_transport_control owner to postgres;
alter table app.onewin_credit_transport_control enable row level security;
alter table app.onewin_credit_transport_control force row level security;
revoke all on app.onewin_credit_transport_control
  from public,anon,authenticated,service_role;

alter table app.onewin_api_credit_attempts
  add column lease_owner uuid,
  add column lease_token uuid,
  add column lease_expires_at timestamptz,
  add column http_status integer check (http_status between 100 and 599),
  add column uncertain_reason text check (
    uncertain_reason is null or uncertain_reason in (
      'transport_failure','timeout','unexpected_status','invalid_response',
      'unmatched_success_response','unrecognized_rejection',
      'invalid_binding','invalid_request','fenced_timeout',
      'platform_paused','method_paused','release_drain'
    )
  ),
  add constraint onewin_api_credit_attempts_lease_shape check (
    (lease_owner is null and lease_token is null and lease_expires_at is null)
    or (lease_owner is not null and lease_token is not null
      and lease_expires_at is not null)
  );
create index onewin_api_credit_attempts_prepared_lease_idx
  on app.onewin_api_credit_attempts(lease_expires_at,created_at,id)
  where status='prepared';
create index onewin_api_credit_attempts_fenced_age_idx
  on app.onewin_api_credit_attempts(final_action_fenced_at,id)
  where status='final_action_fenced';

drop trigger onewin_attempt_inert_guard on app.onewin_api_credit_attempts;
create function app.guard_onewin_api_credit_attempt()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_target app.onewin_credit_targets%rowtype;
  v_claim app.deposit_payment_claims%rowtype;
  v_intent app.deposit_intents%rowtype;
  v_selection app.onewin_confirmed_user_ids%rowtype;
begin
  select target.* into v_target from app.onewin_credit_targets target
   where target.id=new.target_id and target.payment_claim_id=new.payment_claim_id;
  select claim.* into v_claim from app.deposit_payment_claims claim
   where claim.id=new.payment_claim_id;
  select intent.* into v_intent from app.deposit_intents intent
   where intent.id=v_claim.deposit_intent_id;
  select selection.* into v_selection from app.onewin_confirmed_user_ids selection
   where selection.id=v_target.selection_id;
  if v_target.id is null or v_claim.id is null or v_intent.id is null
    or v_selection.id is null or v_target.deposit_intent_id<>v_intent.id
    or v_intent.onewin_verified_payment_opening_id is null
    or new.attempt_number<>v_target.target_version
    or not exists (select 1 from app.onewin_payment_sessions session
      where session.deposit_intent_id=v_intent.id
        and session.customer_id=v_intent.customer_id
        and session.customer_identity_id=v_selection.customer_identity_id)
  then raise exception 'The 1win API attempt lacks one claimed target.'; end if;
  if tg_op='INSERT' then
    if session_user<>'postgres'
      and session_user<>'fetanagent_onewin_credit_runtime' then
      raise exception using errcode='42501',
        message='The 1win API attempt is unavailable.';
    end if;
    if new.status<>'prepared' or new.final_action_fenced_at is not null
      or new.lease_token is null or new.lease_owner is null
      or new.lease_expires_at<=pg_catalog.clock_timestamp()
      or not exists (select 1 from app.onewin_credit_transport_control control
        where control.singleton and control.enabled and control.profile_ready
          and control.drain_request_id is null)
      or exists (select 1 from app.onewin_owner_review_cases review
        where review.payment_claim_id=v_claim.id)
    then raise exception 'The 1win credit attempt is not prepared for live execution.'; end if;
    return new;
  end if;
  if new.id is distinct from old.id
    or new.payment_claim_id is distinct from old.payment_claim_id
    or new.target_id is distinct from old.target_id
    or new.attempt_number is distinct from old.attempt_number
    or new.idempotency_key is distinct from old.idempotency_key
    or new.created_at is distinct from old.created_at
    or new.final_action_fenced_at is distinct from old.final_action_fenced_at
      and old.final_action_fenced_at is not null
    or new.lease_owner is distinct from old.lease_owner
      and old.status<>'prepared'
    or new.lease_token is distinct from old.lease_token
      and old.status<>'prepared'
  then raise exception 'The 1win API attempt origin is immutable.'; end if;
  if old.status='prepared' and new.status='prepared' then
    if old.final_action_fenced_at is not null
      or old.lease_expires_at>pg_catalog.clock_timestamp()
        and new.lease_token is distinct from old.lease_token then
      raise exception 'A live prepared lease cannot be reassigned.';
    end if;
  elsif old.status='prepared' and new.status='final_action_fenced' then
    if new.final_action_fenced_at is null
      or old.lease_expires_at<=pg_catalog.clock_timestamp()
      or new.lease_token is distinct from old.lease_token then
      raise exception 'The one-shot 1win final action fence is unavailable.';
    end if;
  elsif old.status='prepared' and new.status='review_required' then
    if new.final_action_fenced_at is not null or new.resolved_at is null
      or new.uncertain_reason not in
        ('invalid_binding','invalid_request','platform_paused',
         'method_paused','release_drain') then
      raise exception 'The pre-fence 1win review hold is invalid.';
    end if;
  elsif old.status='final_action_fenced'
    and new.status in ('confirmed','invalid_user_id','review_required') then
    if new.final_action_fenced_at is null
      or new.lease_token is distinct from old.lease_token
      or new.resolved_at is null then
      raise exception 'A fenced 1win attempt requires a durable result.';
    end if;
    if new.status='confirmed' and (new.http_status is distinct from 201
      or new.provider_user_id is distinct from v_selection.user_id
      or new.provider_amount_minor is distinct from v_intent.expected_amount_minor
      or new.provider_deposit_id is null or new.provider_cash_id is null
      or new.response_digest is null) then
      raise exception 'The 1win success did not match its fenced request.';
    end if;
    if new.status='invalid_user_id' and (new.http_status is distinct from 400
      or new.provider_error_code is distinct from 'CASH01'
      or new.provider_error_message is distinct from 'Wrong user id, user not found'
      or new.response_digest is null) then
      raise exception 'Only exact CASH01 proves no 1win credit.';
    end if;
    if new.status='review_required' and new.uncertain_reason is null then
      raise exception 'An unresolved fenced 1win attempt needs a reason.';
    end if;
  else
    raise exception 'The 1win API attempt cannot transition or retry.';
  end if;
  return new;
end;
$$;
create trigger onewin_api_credit_attempt_guard
  before insert or update on app.onewin_api_credit_attempts
  for each row execute function app.guard_onewin_api_credit_attempt();
alter function app.guard_onewin_api_credit_attempt() owner to postgres;
revoke all on function app.guard_onewin_api_credit_attempt()
  from public,anon,authenticated,service_role;

create function app.arm_onewin_credit_release_drain(p_request_id uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_control app.onewin_credit_transport_control%rowtype;
begin
  if session_user<>'postgres' or p_request_id is null then
    raise exception using errcode='42501',
      message='The 1win release drain is unavailable.';
  end if;
  select * into v_control from app.onewin_credit_transport_control
   where singleton for update;
  if v_control.drain_request_id is not null
    and v_control.drain_request_id<>p_request_id then
    raise exception 'Another 1win release drain is active.';
  end if;
  update app.onewin_credit_transport_control
    set drain_request_id=p_request_id,updated_at=pg_catalog.clock_timestamp()
    where singleton and drain_request_id is distinct from p_request_id;
  return true;
end;
$$;
create function app.onewin_credit_release_idle()
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if session_user<>'postgres' then
    raise exception using errcode='42501',
      message='The 1win release idle probe is unavailable.';
  end if;
  return exists (select 1 from app.onewin_credit_transport_control
      where singleton and drain_request_id is not null)
    and not exists (select 1 from app.onewin_api_credit_attempts attempt
      where (attempt.status='prepared'
          and attempt.lease_expires_at>pg_catalog.clock_timestamp())
        or attempt.status in ('final_action_fenced','uncertain'));
end;
$$;
create function app.disarm_onewin_credit_release_drain(p_request_id uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_control app.onewin_credit_transport_control%rowtype;
begin
  if session_user<>'postgres' or p_request_id is null then
    raise exception using errcode='42501',
      message='The 1win release drain is unavailable.';
  end if;
  select * into v_control from app.onewin_credit_transport_control
   where singleton for update;
  if v_control.drain_request_id is distinct from p_request_id then
    return false;
  end if;
  update app.onewin_credit_transport_control
    set drain_request_id=null,updated_at=pg_catalog.clock_timestamp()
    where singleton;
  return true;
end;
$$;
alter function app.arm_onewin_credit_release_drain(uuid) owner to postgres;
alter function app.onewin_credit_release_idle() owner to postgres;
alter function app.disarm_onewin_credit_release_drain(uuid) owner to postgres;
revoke all on function app.arm_onewin_credit_release_drain(uuid),
  app.onewin_credit_release_idle(),
  app.disarm_onewin_credit_release_drain(uuid)
  from public,anon,authenticated,service_role;
commit;
