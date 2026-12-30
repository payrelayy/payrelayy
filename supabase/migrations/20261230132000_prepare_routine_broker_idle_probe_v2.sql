-- Additive, dormant broker v2 preparation. The new function is not granted
-- to the runtime here, and no route, Companion flag, or financial switch moves.
-- A probe never leases, cancels, fences, reconciles, or writes a replay row.
-- Its one-row, throttled heartbeat replaces the liveness signal otherwise
-- supplied by permanent v1 idle lease records.
-- A possible job always uses the existing v1 one-use broker command.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

-- V1's command request ID is UUID at the HTTP decoder, SQL gate, and replay
-- primary key. Pin the SQL/catalog boundary before adding bk2_ beside it.
-- This avoids a new per-insert check or lock on the large financial replay
-- table while making namespace drift fail the migration closed.
do $v1_namespace_guard$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or not exists (
      select 1 from pg_catalog.pg_proc routine
      where routine.oid =
        'app.execute_agent_platform_routine_deposit_command(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)'::pg_catalog.regprocedure
        and routine.proowner = 'postgres'::pg_catalog.regrole
        and routine.prosecdef
        and routine.prorettype = 'pg_catalog.jsonb'::pg_catalog.regtype
        and routine.proconfig = array['search_path=pg_catalog']::text[]
        and pg_catalog.strpos(routine.prosrc,
          'or coalesce(p_command ->> ''requestId'' !~') > 0
        and pg_catalog.strpos(routine.prosrc,
          'command_request_id := (p_command ->> ''requestId'')::uuid;') > 0
    ) or not exists (
      select 1 from pg_catalog.pg_attribute attribute
      where attribute.attrelid =
        'app.routine_telebirr_broker_requests'::pg_catalog.regclass
        and attribute.attname = 'request_id'
        and attribute.atttypid = 'pg_catalog.uuid'::pg_catalog.regtype
        and attribute.attnum > 0 and not attribute.attisdropped
    ) then
    raise exception 'The v1 broker UUID request boundary changed.';
  end if;
end;
$v1_namespace_guard$;

create table app.routine_telebirr_worker_heartbeat_v2 (
  singleton boolean primary key default true check (singleton),
  activation_event_sequence bigint not null
    references app.routine_telebirr_runtime_events (event_sequence) on delete restrict,
  certificate_id uuid not null
    references app.agent_platform_companion_enrollment_certificates (certificate_id)
    on delete restrict,
  signed_request_issued_at timestamptz not null,
  recorded_at timestamptz not null
);
alter table app.routine_telebirr_worker_heartbeat_v2 owner to postgres;
alter table app.routine_telebirr_worker_heartbeat_v2 enable row level security;
alter table app.routine_telebirr_worker_heartbeat_v2 force row level security;
revoke all on table app.routine_telebirr_worker_heartbeat_v2
  from public, anon, authenticated, service_role,
    fetanagent_routine_deposit_broker,
    fetanagent_routine_deposit_broker_runtime;

create function app.probe_routine_telebirr_broker_idle_v2(
  p_http_replay_identity text,
  p_http_request_body_digest text,
  p_http_request_id text,
  p_certificate_id text,
  p_device_id text,
  p_device_key_id text,
  p_request_issued_at timestamptz,
  p_request_expires_at timestamptz,
  p_assessed_at timestamptz,
  p_no_money_signer_key_id text,
  p_execution_signer_key_id text,
  p_command_digest text,
  p_command jsonb,
  p_canonical_path text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog
set statement_timeout = '2s'
as $$
declare
  v_activation app.routine_telebirr_runtime_events%rowtype;
  v_policy app.routine_telebirr_processing_events%rowtype;
  v_issued_milliseconds bigint;
  v_request_id text;
begin
  if session_user <> 'fetanagent_routine_deposit_broker_runtime'
    or not pg_catalog.pg_has_role(
      session_user, 'fetanagent_routine_deposit_broker', 'member'
    ) then
    raise exception using errcode = '42501',
      message = 'The routine broker session is required.';
  end if;
  if p_canonical_path is distinct from
      '/v3/companion/device/routine-deposits:idle-probe'
    or app.agent_platform_companion_execution_valid_http_request(
      p_http_replay_identity, p_http_request_body_digest, p_http_request_id,
      p_certificate_id, p_device_id, p_device_key_id, p_request_issued_at,
      p_request_expires_at, p_assessed_at
    ) is distinct from true
    or p_request_expires_at > p_request_issued_at + interval '1 minute'
    or p_command_digest is null or p_command_digest !~ '^sha256:[0-9a-f]{64}$'
    or p_command is null or pg_catalog.jsonb_typeof(p_command) is distinct from 'object'
    or pg_catalog.pg_column_size(p_command) > 4096
    or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_command)) <> 6
    or not (p_command ?& array[
      'contractVersion', 'protocolMode', 'capability', 'requestId',
      'workerInstanceId', 'expectedPlatformAgentAccountId'
    ])
    or p_command ->> 'contractVersion' is distinct from '2'
    or p_command ->> 'protocolMode' is distinct from
      'windows_companion_routine_deposit_idle_probe_v2'
    or p_command ->> 'capability' is distinct from
      'kemerbet.deposit.routine.bounded_idle_probe.v2'
    or coalesce(p_command ->> 'workerInstanceId' !~
      '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', true)
    or coalesce(p_command ->> 'expectedPlatformAgentAccountId' !~
      '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', true)
  then
    raise exception 'The routine idle probe is invalid.';
  end if;
  v_request_id := p_command ->> 'requestId';
  if v_request_id is null
    or v_request_id !~ '^bk2_[0-9]{13}_[A-Za-z0-9_-]{21}[AQgw]$'
    or p_request_issued_at <> pg_catalog.date_trunc('milliseconds', p_request_issued_at)
    or p_request_issued_at < '2001-09-09 01:46:40+00'::timestamptz
    or p_request_issued_at >= '2286-11-20 17:46:40+00'::timestamptz
  then
    raise exception 'The routine idle probe request ID is invalid.';
  end if;
  v_issued_milliseconds := (extract(epoch from p_request_issued_at) * 1000)::bigint;
  if pg_catalog.substr(v_request_id, 5, 13) <> v_issued_milliseconds::text then
    raise exception 'The routine idle probe is not bound to issuance.';
  end if;

  -- The HTTP handler first verifies the device signature over the exact v2
  -- path and command digest. The SQL gate independently enforces the current
  -- paired activation and certificate. It never accepts a v1 lease command.
  select event.* into v_activation
    from app.routine_telebirr_runtime_events event
    order by event.event_sequence desc limit 1;
  if v_activation.id is null or v_activation.event_kind <> 'activate'
    or v_activation.valid_until <= p_assessed_at
    or v_activation.certificate_id <> p_certificate_id::uuid
    or v_activation.device_id <> p_device_id
    or v_activation.device_key_id <> p_device_key_id
    or v_activation.no_money_signer_key_id <> p_no_money_signer_key_id
    or v_activation.execution_signer_key_id <> p_execution_signer_key_id
    or v_activation.platform_agent_account_id <>
      (p_command ->> 'expectedPlatformAgentAccountId')::uuid
    or not app.agent_platform_companion_execution_certificate_is_active(
      p_certificate_id::uuid, p_device_id, p_device_key_id,
      p_no_money_signer_key_id, p_assessed_at
    ) then
    raise exception 'The routine idle probe activation is unavailable.';
  end if;

  -- The paired device request is signed by the handler and independently
  -- tied to the current activation above. A replay can never advance this
  -- liveness timestamp past its original signed issuance. The short DB-clock
  -- bound rejects old envelopes even if their HTTP expiry is still valid.
  if p_request_issued_at <= pg_catalog.statement_timestamp() - interval '10 seconds'
    or p_request_issued_at > pg_catalog.statement_timestamp() + interval '2 seconds'
    or p_request_issued_at < v_activation.recorded_at then
    raise exception 'The routine idle probe heartbeat is stale.';
  end if;
  insert into app.routine_telebirr_worker_heartbeat_v2 (
    singleton, activation_event_sequence, certificate_id,
    signed_request_issued_at, recorded_at
  ) values (
    true, v_activation.event_sequence, v_activation.certificate_id,
    p_request_issued_at, pg_catalog.statement_timestamp()
  ) on conflict (singleton) do update
    set activation_event_sequence = excluded.activation_event_sequence,
        certificate_id = excluded.certificate_id,
        signed_request_issued_at = excluded.signed_request_issued_at,
        recorded_at = excluded.recorded_at
    where app.routine_telebirr_worker_heartbeat_v2.activation_event_sequence
      < excluded.activation_event_sequence
      or (
        app.routine_telebirr_worker_heartbeat_v2.activation_event_sequence
          = excluded.activation_event_sequence
        and app.routine_telebirr_worker_heartbeat_v2.signed_request_issued_at
          <= excluded.signed_request_issued_at - interval '15 seconds'
      );

  -- A null v1 lease is NOT an idle proof: it may cancel a prepared attempt or
  -- require reconciliation for an expired final-action fence. Any such lane
  -- forces the client to take the unchanged durable v1 route.
  if exists (
    select 1 from app.deposit_execution_attempts attempt
    where attempt.platform_agent_account_id = v_activation.platform_agent_account_id
      and (attempt.status in (
        'prepared', 'final_action_fenced', 'reconciliation_required'
      ) or (attempt.status = 'review_required'
        and not attempt.routine_review_isolated))
  ) then
    return 'work_possible';
  end if;

  -- With no live processing authority the v1 lease cannot start a job.
  -- Check again at each probe so a resumed lane is detected on the next loop.
  select event.* into v_policy
    from app.routine_telebirr_processing_events event
    order by event.event_sequence desc limit 1;
  if v_policy.id is null or v_policy.event_kind <> 'authorize'
    or v_policy.authorization_id <> v_activation.authorization_id
    or exists (
      select 1 from app.routine_telebirr_runtime_pauses pause
      where pause.authorization_event_sequence = v_policy.event_sequence
    ) or (select pg_catalog.count(*) from app.feature_switches feature
      where feature.feature_key in ('payment_verification', 'deposit_execution')
        and feature.mode = 'live') <> 2
    or exists (
      select 1 from app.routine_deposit_release_drain drain
      where drain.singleton and drain.expires_at > pg_catalog.clock_timestamp()
    ) then
    return 'idle';
  end if;

  -- Conservative global queue check. It may send an ineligible job to v1,
  -- but it cannot hide a claimable job. V1 remains the only source of leases.
  if exists (
    select 1 from app.deposit_jobs job
    where job.job_kind = 'execute_deposit' and job.status = 'queued'
  ) then
    return 'work_possible';
  end if;
  return 'idle';
end;
$$;

alter function app.probe_routine_telebirr_broker_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,
  text,text,text,jsonb,text
) owner to postgres;
revoke all on function app.probe_routine_telebirr_broker_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,
  text,text,text,jsonb,text
) from public, anon, authenticated, service_role,
  fetanagent_routine_deposit_broker,
  fetanagent_routine_deposit_broker_runtime;

-- Preserve every v1 signed lease as a liveness signal. The bounded heartbeat
-- is an additional signal only for the currently active, still-valid paired
-- certificate. The supported age list remains exactly the v1 list.
do $reviewed_v1_liveness$
declare
  v_expected_source constant text := $source$
  select p_max_age in (interval '45 seconds', interval '90 seconds', interval '5 minutes')
    and exists (
      select 1
      from app.routine_telebirr_runtime_events activation
      join app.routine_telebirr_broker_requests request
        on request.certificate_id = activation.certificate_id
       and request.operation = 'lease'
       and request.completed_at >= activation.recorded_at
       and request.completed_at > pg_catalog.statement_timestamp() - p_max_age
      where activation.event_sequence = (
        select pg_catalog.max(latest.event_sequence)
        from app.routine_telebirr_runtime_events latest
      )
        and activation.event_kind = 'activate'
        and activation.valid_until > pg_catalog.statement_timestamp()
    )
$source$;
begin
  if not exists (
    select 1 from pg_catalog.pg_proc routine
    where routine.oid =
      'app.routine_telebirr_signed_worker_recent(interval)'::pg_catalog.regprocedure
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and routine.prorettype = 'pg_catalog.bool'::pg_catalog.regtype
      and routine.prolang = (
        select language.oid from pg_catalog.pg_language language
        where language.lanname = 'sql'
      )
      and routine.provolatile = 'v'
      and not routine.prosecdef
      and routine.proconfig = array['search_path=pg_catalog']::text[]
      and routine.prosrc = v_expected_source
      and routine.proacl = array['postgres=X/postgres'::pg_catalog.aclitem]
  ) then
    raise exception 'The reviewed v1 signed-worker liveness definition or ACL changed.';
  end if;
end;
$reviewed_v1_liveness$;

create or replace function app.routine_telebirr_signed_worker_recent(p_max_age interval)
returns boolean
language sql
volatile
security invoker
set search_path = pg_catalog
as $$
  select p_max_age in (interval '45 seconds', interval '90 seconds', interval '5 minutes')
    and exists (
      select 1
      from app.routine_telebirr_runtime_events activation
      where activation.event_sequence = (
        select pg_catalog.max(latest.event_sequence)
        from app.routine_telebirr_runtime_events latest
      )
        and activation.event_kind = 'activate'
        and activation.valid_until > pg_catalog.statement_timestamp()
        and (
          exists (
            select 1 from app.routine_telebirr_broker_requests request
            where request.certificate_id = activation.certificate_id
              and request.operation = 'lease'
              and request.completed_at >= activation.recorded_at
              and request.completed_at > pg_catalog.statement_timestamp() - p_max_age
          ) or exists (
            select 1 from app.routine_telebirr_worker_heartbeat_v2 heartbeat
            where heartbeat.singleton
              and heartbeat.activation_event_sequence = activation.event_sequence
              and heartbeat.certificate_id = activation.certificate_id
              and heartbeat.signed_request_issued_at >= activation.recorded_at
              and heartbeat.signed_request_issued_at <=
                pg_catalog.statement_timestamp() + interval '2 seconds'
              and heartbeat.signed_request_issued_at >
                pg_catalog.statement_timestamp() - p_max_age
              and app.agent_platform_companion_execution_certificate_is_active(
                activation.certificate_id, activation.device_id,
                activation.device_key_id, activation.no_money_signer_key_id,
                pg_catalog.statement_timestamp()
              )
          )
        )
    )
$$;
alter function app.routine_telebirr_signed_worker_recent(interval) owner to postgres;
revoke all on function app.routine_telebirr_signed_worker_recent(interval)
  from public, anon, authenticated, service_role,
    fetanagent_routine_deposit_broker,
    fetanagent_routine_deposit_broker_runtime;

-- Owner Home has an inline last-seen reader rather than the shared boolean
-- function. Extend that exact reader without changing its Owner authorization
-- or the existing v1 lease path.
do $owner_overview$
declare
  v_definition text;
  v_old_time constant text := 'pg_catalog.max(recent_lease.completed_at)';
  v_new_time constant text :=
    'pg_catalog.max(greatest(recent_lease.completed_at, recent_heartbeat.signed_request_issued_at))';
  v_old_join constant text := ') recent_lease on true';
  v_new_join constant text := $join$) recent_lease on true
      left join lateral (
        select heartbeat.signed_request_issued_at
        from app.routine_telebirr_worker_heartbeat_v2 heartbeat
        join app.routine_telebirr_runtime_events activation
          on activation.event_sequence = heartbeat.activation_event_sequence
        where heartbeat.singleton
          and heartbeat.certificate_id = certificate.certificate_id
          and activation.certificate_id = certificate.certificate_id
          and activation.event_sequence = (
            select pg_catalog.max(latest.event_sequence)
            from app.routine_telebirr_runtime_events latest
          )
          and activation.event_kind = 'activate'
          and activation.valid_until > v_checked_at
          and heartbeat.signed_request_issued_at >= activation.recorded_at
          and heartbeat.signed_request_issued_at <= v_checked_at + interval '2 seconds'
        limit 1
      ) recent_heartbeat on true$join$;
begin
  select pg_catalog.pg_get_functiondef(routine.oid) into v_definition
  from pg_catalog.pg_proc routine
  where routine.oid = 'app.get_owner_system_overview(uuid)'::pg_catalog.regprocedure
    and routine.proowner = 'postgres'::pg_catalog.regrole
    and routine.prosecdef
    and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
    and pg_catalog.strpos(routine.prosrc, v_old_time) > 0
    and pg_catalog.strpos(routine.prosrc, v_old_join) > 0;
  if v_definition is null then
    raise exception 'The reviewed Owner Companion last-seen reader changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition, v_old_time, v_new_time);
  v_definition := pg_catalog.replace(v_definition, v_old_join, v_new_join);
  execute v_definition;
end;
$owner_overview$;

-- No grant or automated release. A separate activation must update exact
-- bridge catalog preflight, route, client, and rollback before using this.
commit;
