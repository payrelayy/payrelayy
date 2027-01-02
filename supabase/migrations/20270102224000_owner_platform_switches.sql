-- KemerBet gets an independent Owner platform gate. The existing 1win gate,
-- provider switches, global pause, one-use claims, and final-action fences stay
-- independent. This migration does not change either platform's current state.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.kemerbet_route_control (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default true,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  changed_by_admin_id uuid references app.admin_users(id) on delete restrict
);
insert into app.kemerbet_route_control(singleton,enabled) values(true,true);
alter table app.kemerbet_route_control owner to postgres;
alter table app.kemerbet_route_control enable row level security;
alter table app.kemerbet_route_control force row level security;
revoke all on app.kemerbet_route_control from public,anon,authenticated,service_role;

create table app.kemerbet_route_control_history (
  id bigint generated always as identity primary key,
  enabled boolean not null,
  changed_at timestamptz not null
);
insert into app.kemerbet_route_control_history(enabled,changed_at)
values(true,'-infinity'::timestamptz);
create index kemerbet_route_control_history_time_idx
  on app.kemerbet_route_control_history(changed_at desc,id desc);
create trigger kemerbet_route_control_history_immutable
  before update or delete on app.kemerbet_route_control_history
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.kemerbet_route_control_history owner to postgres;
alter table app.kemerbet_route_control_history enable row level security;
alter table app.kemerbet_route_control_history force row level security;
revoke all on app.kemerbet_route_control_history from public,anon,authenticated,service_role;

create function app.advance_kemerbet_route_control_version()
returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
  new.updated_at:=greatest(
    pg_catalog.date_trunc('milliseconds',pg_catalog.clock_timestamp()),
    pg_catalog.date_trunc('milliseconds',old.updated_at)+interval '1 millisecond');
  return new;
end;
$$;
create trigger kemerbet_route_control_advance_version
  before update on app.kemerbet_route_control
  for each row execute function app.advance_kemerbet_route_control_version();
alter function app.advance_kemerbet_route_control_version() owner to postgres;
revoke all on function app.advance_kemerbet_route_control_version()
  from public,anon,authenticated,service_role;

create function app.record_kemerbet_route_control_change()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if new.enabled is distinct from old.enabled then
    insert into app.kemerbet_route_control_history(enabled,changed_at)
    values(new.enabled,pg_catalog.clock_timestamp());
  end if;
  return new;
end;
$$;
create trigger kemerbet_route_control_records_changes
  after update of enabled on app.kemerbet_route_control
  for each row execute function app.record_kemerbet_route_control_change();
alter function app.record_kemerbet_route_control_change() owner to postgres;
revoke all on function app.record_kemerbet_route_control_change()
  from public,anon,authenticated,service_role;

create function app.kemerbet_route_enabled_at(p_at timestamptz)
returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select coalesce((select history.enabled
    from app.kemerbet_route_control_history history
   where p_at is not null and history.changed_at<=p_at
   order by history.changed_at desc,history.id desc limit 1),false)
$$;
alter function app.kemerbet_route_enabled_at(timestamptz) owner to postgres;
revoke all on function app.kemerbet_route_enabled_at(timestamptz)
  from public,anon,authenticated,service_role;

create function app.kemerbet_route_has_pause_history(
  p_submitted_at timestamptz,p_payment_at timestamptz
) returns boolean language plpgsql stable security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if p_submitted_at is null then return true; end if;
  if not exists (select 1 from app.kemerbet_route_control control
      where control.singleton and control.enabled) then return true; end if;
  if not app.kemerbet_route_enabled_at(p_submitted_at) then return true; end if;
  if exists (select 1 from app.kemerbet_route_control_history history
      where not history.enabled
        and history.changed_at>=p_submitted_at-interval '5 seconds')
    then return true; end if;
  if p_payment_at is not null and (
    not app.kemerbet_route_enabled_at(p_payment_at-interval '5 seconds')
    or not app.kemerbet_route_enabled_at(p_payment_at+interval '5 seconds')
  ) then return true; end if;
  return false;
end;
$$;
alter function app.kemerbet_route_has_pause_history(timestamptz,timestamptz)
  owner to postgres;
revoke all on function app.kemerbet_route_has_pause_history(timestamptz,timestamptz)
  from public,anon,authenticated,service_role;

-- Keep the method/global pause helper's previous behavior for 1win. Its
-- existing three callers are rebound to this exact copy before KemerBet's
-- platform history is added to the original helper.
do $copy_onewin_method_pause$
declare v_source text:=pg_catalog.pg_get_functiondef(
  'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)'::pg_catalog.regprocedure);
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(
      v_source,'app.owner_payment_has_pause_history(','')) <>
      pg_catalog.length('app.owner_payment_has_pause_history(') then
    raise exception 'The method pause helper changed before the platform gate.';
  end if;
  execute pg_catalog.replace(v_source,
    'app.owner_payment_has_pause_history(',
    'app.onewin_method_has_pause_history(');
end;
$copy_onewin_method_pause$;
alter function app.onewin_method_has_pause_history(text,timestamptz,timestamptz)
  owner to postgres;
revoke all on function app.onewin_method_has_pause_history(text,timestamptz,timestamptz)
  from public,anon,authenticated,service_role;

do $rebind_onewin_method_pause$
declare v_signature text;
  v_source text;
  v_old text:='app.owner_payment_has_pause_history(';
  v_new text:='app.onewin_method_has_pause_history(';
begin
  if session_user<>'postgres' or current_user<>'postgres' then
    raise exception 'The platform helper handoff requires postgres.';
  end if;
  foreach v_signature in array array[
    'app.route_verified_onewin_payment(uuid,uuid)',
    'app.claim_next_onewin_credit_work(text)',
    'app.fence_onewin_credit_attempt(uuid,uuid)'
  ] loop
    v_source:=pg_catalog.pg_get_functiondef(v_signature::pg_catalog.regprocedure);
    if v_source is null or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,'')) <>
      pg_catalog.length(v_old) then
      raise exception 'A 1win method pause caller changed: %.',v_signature;
    end if;
    execute pg_catalog.replace(v_source,v_old,v_new);
  end loop;
end;
$rebind_onewin_method_pause$;

do $extend_kemerbet_pause_history$
declare v_source text:=pg_catalog.pg_get_functiondef(
  'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)'::pg_catalog.regprocedure);
  v_old text:='  if p_provider_code is null';
  v_new text:='  if app.kemerbet_route_has_pause_history(p_submitted_at,p_payment_at) then return true; end if;'||E'\n'||
    '  if p_provider_code is null';
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(
      v_source,v_old,'')) <> pg_catalog.length(v_old) then
    raise exception 'The KemerBet pause helper changed before the platform gate.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$extend_kemerbet_pause_history$;

-- The existing Owner pause quarantine is reused for the independent KemerBet
-- Off action. It only handles zero-attempt jobs; fenced actions retain their
-- reconciliation route. The exact source guard avoids silently patching a
-- changed live function.
do $extend_kemerbet_quarantine$
declare v_source text:=pg_catalog.pg_get_functiondef(
  'app.quarantine_owner_paused_unstarted_jobs()'::pg_catalog.regprocedure);
  v_old text:='tg_table_name=''owner_deposit_availability''';
  v_new text:='tg_table_name in (''owner_deposit_availability'',''kemerbet_route_control'')';
  v_loop_old text:='    if exists (select 1 from app.deposit_execution_attempts attempt';
  v_loop_new text:='    if tg_table_name=''kemerbet_route_control'' and not exists ('||E'\n'||
    '      select 1 from app.deposit_intents intent'||E'\n'||
    '      join app.platforms platform on platform.id=intent.platform_id'||E'\n'||
    '      where intent.id=v_job.deposit_intent_id and platform.code=''kemerbet'''||E'\n'||
    '    ) then continue; end if;'||E'\n'||
    '    if exists (select 1 from app.deposit_execution_attempts attempt';
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(
      v_source,v_old,'')) <> 2*pg_catalog.length(v_old)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(
      v_source,v_loop_old,'')) <> pg_catalog.length(v_loop_old) then
    raise exception 'The KemerBet pause quarantine changed before the platform gate.';
  end if;
  execute pg_catalog.replace(pg_catalog.replace(v_source,v_old,v_new),
    v_loop_old,v_loop_new);
end;
$extend_kemerbet_quarantine$;
create trigger kemerbet_route_pause_quarantine_unstarted_jobs
  after update of enabled on app.kemerbet_route_control for each row
  execute function app.quarantine_owner_paused_unstarted_jobs();

create function app.require_kemerbet_route_enabled()
returns void language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  perform 1 from app.kemerbet_route_control control
    where control.singleton and control.enabled for share;
  if not found then raise exception 'KemerBet is paused by the Owner.'; end if;
end;
$$;
alter function app.require_kemerbet_route_enabled() owner to postgres;
revoke all on function app.require_kemerbet_route_enabled()
  from public,anon,authenticated,service_role;

-- Block old Telegram buttons and direct signed requests at the database edge.
-- Evidence ingestion and customer/Owner outcome processing remain available.
create function app.enforce_kemerbet_route_admission()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_platform_code text;
  v_paused_after_submission boolean;
begin
  if tg_table_name in ('receiver_sms_deposit_candidates','cbe_bank_deposit_candidates') then
    perform app.require_kemerbet_route_enabled();
    return new;
  end if;
  if tg_table_name='deposit_intents' and tg_op='INSERT' then
    select platform.code into v_platform_code from app.platforms platform
      where platform.id=new.platform_id;
    if v_platform_code='kemerbet' then perform app.require_kemerbet_route_enabled(); end if;
  elsif tg_table_name='deposit_jobs' and tg_op='UPDATE' then
    if new.job_kind='execute_deposit' and new.status='leased'
      and old.status is distinct from new.status then
      perform app.require_kemerbet_route_enabled();
    end if;
  elsif tg_table_name='deposit_execution_attempts' and tg_op='UPDATE' then
    if new.status='final_action_fenced' and old.status is distinct from new.status then
      perform app.require_kemerbet_route_enabled();
      select app.kemerbet_route_has_pause_history(
          submission.submitted_at,evidence.occurred_at)
        into v_paused_after_submission
        from app.deposit_payment_claims claim
        join app.deposit_verification_attempts verification
          on verification.id=claim.verification_attempt_id
        join app.deposit_submissions submission
          on submission.id=verification.deposit_submission_id
        join app.provider_payment_evidence evidence
          on evidence.id=claim.provider_payment_evidence_id
       where claim.deposit_intent_id=new.deposit_intent_id;
      if coalesce(v_paused_after_submission,true) then
        raise exception 'KemerBet was paused after this payment was submitted.';
      end if;
    end if;
  end if;
  return new;
end;
$$;
alter function app.enforce_kemerbet_route_admission() owner to postgres;
revoke all on function app.enforce_kemerbet_route_admission()
  from public,anon,authenticated,service_role;
create trigger receiver_sms_candidates_kemerbet_platform_gate
  before insert on app.receiver_sms_deposit_candidates for each row
  execute function app.enforce_kemerbet_route_admission();
create trigger cbe_bank_candidates_kemerbet_platform_gate
  before insert on app.cbe_bank_deposit_candidates for each row
  execute function app.enforce_kemerbet_route_admission();
create trigger deposit_intents_kemerbet_platform_gate
  before insert on app.deposit_intents for each row
  execute function app.enforce_kemerbet_route_admission();
create trigger deposit_jobs_kemerbet_platform_gate
  before update on app.deposit_jobs for each row
  execute function app.enforce_kemerbet_route_admission();
create trigger deposit_attempts_kemerbet_platform_gate
  before update on app.deposit_execution_attempts for each row
  execute function app.enforce_kemerbet_route_admission();

-- The three exposed receiving-detail functions must check the new gate too;
-- otherwise an old Telegram button could reveal a receiver after Off.
do $gate_kemerbet_destinations$
declare v_signature text;
  v_source text;
  v_old text:='  perform app.require_owner_deposit_availability();';
  v_new text:='  perform app.require_owner_deposit_availability();'||E'\n'||
    '  perform app.require_kemerbet_route_enabled();';
begin
  if session_user<>'postgres' or current_user<>'postgres' then
    raise exception 'KemerBet destination patch requires postgres.';
  end if;
  foreach v_signature in array array[
    'app.prepare_telegram_live_telebirr_destination(uuid,text,text)',
    'app.prepare_telegram_live_cbe_sms_destination(uuid,text)',
    'app.prepare_telegram_cbe_bank_destination(uuid,text)'
  ] loop
    v_source:=pg_catalog.pg_get_functiondef(v_signature::pg_catalog.regprocedure);
    if v_source is null or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,'')) <>
      pg_catalog.length(v_old) then
      raise exception 'A KemerBet destination changed: %.',v_signature;
    end if;
    execute pg_catalog.replace(v_source,v_old,v_new);
  end loop;
end;
$gate_kemerbet_destinations$;

create table app.kemerbet_owner_route_requests (
  request_id uuid primary key,
  actor_admin_id uuid not null references app.admin_users(id) on delete restrict,
  requested_enabled boolean not null,
  expected_changed_at timestamptz not null,
  result_enabled boolean not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger kemerbet_owner_route_requests_immutable
  before update or delete on app.kemerbet_owner_route_requests
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.kemerbet_owner_route_requests owner to postgres;
alter table app.kemerbet_owner_route_requests enable row level security;
alter table app.kemerbet_owner_route_requests force row level security;
revoke all on app.kemerbet_owner_route_requests
  from public,anon,authenticated,service_role;

create function app.get_owner_kemerbet_route_control(p_actor_auth_user_id uuid)
returns table(enabled boolean,changed_at timestamptz,readiness_code text)
language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null
    or not exists (select 1 from app.admin_users actor
      where actor.auth_user_id=p_actor_auth_user_id
        and actor.role='owner' and actor.status='active') then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  return query select control.enabled,
    pg_catalog.date_trunc('milliseconds',control.updated_at),
    case when exists (select 1 from app.platforms platform
        where platform.code='kemerbet' and platform.status='active')
      then 'ready'::text else 'catalog_unavailable'::text end
    from app.kemerbet_route_control control where control.singleton;
end;
$$;
alter function app.get_owner_kemerbet_route_control(uuid) owner to postgres;
revoke all on function app.get_owner_kemerbet_route_control(uuid)
  from public,anon,authenticated,service_role,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

create function app.set_owner_kemerbet_route_control(
  p_actor_auth_user_id uuid,p_request_id uuid,p_enabled boolean,
  p_expected_changed_at timestamptz
) returns boolean language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare v_actor_id uuid;
  v_control app.kemerbet_route_control%rowtype;
  v_receipt app.kemerbet_owner_route_requests%rowtype;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  if p_request_id is null or p_enabled is null
    or p_expected_changed_at is null then
    raise exception using errcode='22023',message='Invalid KemerBet route request.';
  end if;
  select actor.id into v_actor_id from app.admin_users actor
    where actor.auth_user_id=p_actor_auth_user_id
      and actor.role='owner' and actor.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  select * into v_control from app.kemerbet_route_control
    where singleton for update;
  if v_control.singleton is null then
    raise exception 'The KemerBet route control is unavailable.';
  end if;
  select * into v_receipt from app.kemerbet_owner_route_requests
    where request_id=p_request_id;
  if v_receipt.request_id is not null then
    if v_receipt.actor_admin_id is distinct from v_actor_id
      or v_receipt.requested_enabled is distinct from p_enabled
      or v_receipt.expected_changed_at is distinct from p_expected_changed_at
      or v_control.enabled is distinct from v_receipt.result_enabled then
      raise exception using errcode='40001',
        message='The KemerBet route request conflicts with its receipt.';
    end if;
    return v_receipt.result_enabled;
  end if;
  if pg_catalog.date_trunc('milliseconds',v_control.updated_at)
      is distinct from p_expected_changed_at then
    raise exception using errcode='40001',
      message='The KemerBet route changed; refresh before saving.';
  end if;
  if p_enabled and not v_control.enabled and not exists (
    select 1 from app.platforms platform
      where platform.code='kemerbet' and platform.status='active') then
    raise exception using errcode='P0001',message='KemerBet is not ready.';
  end if;
  if v_control.enabled is distinct from p_enabled then
    update app.kemerbet_route_control control
      set enabled=p_enabled,changed_by_admin_id=v_actor_id where singleton;
  end if;
  insert into app.kemerbet_owner_route_requests(
    request_id,actor_admin_id,requested_enabled,expected_changed_at,result_enabled)
  values(p_request_id,v_actor_id,p_enabled,p_expected_changed_at,p_enabled);
  insert into app.audit_events(actor_kind,actor_admin_id,action,resource_type,metadata)
  values('admin',v_actor_id,'configuration.kemerbet_route_changed',
    'platform',pg_catalog.jsonb_build_object('enabled',p_enabled,
      'previousEnabled',v_control.enabled,'requestId',p_request_id));
  return p_enabled;
end;
$$;
alter function app.set_owner_kemerbet_route_control(
  uuid,uuid,boolean,timestamptz) owner to postgres;
revoke all on function app.set_owner_kemerbet_route_control(
  uuid,uuid,boolean,timestamptz)
  from public,anon,authenticated,service_role,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

create function app.public_deposit_registry_platform_v3()
returns table(entry_kind text,code text,display_name text,
  adapter_key text,record_status text,accepting boolean)
language sql security definer set search_path=pg_catalog,pg_temp as $$
  select 'platform'::text,platform.code,platform.display_name,
    null::text,platform.status::text,
    case when platform.code='kemerbet' then
      exists (select 1 from app.kemerbet_route_control control
        where control.singleton and control.enabled)
    when platform.code='onewin' then
      case when exists (select 1 from app.onewin_route_control control
        where control.singleton and control.enabled)
        then app.onewin_route_readiness_code()='ready' else false end
    else null::boolean end
  from app.platforms platform
  union all
  select 'method'::text,provider.code,provider.display_name,
    provider.adapter_key,provider.status::text,coalesce(control.accepting,false)
  from app.payment_providers provider
  left join app.public_provider_deposit_controls() control
    on control.provider_code=provider.code
  order by entry_kind,code
$$;
alter function app.public_deposit_registry_platform_v3() owner to postgres;
revoke all on function app.public_deposit_registry_platform_v3()
  from public,anon,authenticated,service_role,
    fetanagent_owner_control,fetanagent_owner_control_runtime;

commit;
