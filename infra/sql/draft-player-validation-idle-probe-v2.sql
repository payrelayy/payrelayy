-- REVIEW DRAFT ONLY. Do not apply to production or grant to the bridge runtime.
-- The v1 Player poll and submit functions and their permanent keys stay intact.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

create table app.telegram_player_validation_idle_probe_v2_replays (
  issued_at timestamptz not null,
  replay_identity text not null check (replay_identity ~ '^sha256:[0-9a-f]{64}$'),
  request_body_digest text not null check (request_body_digest ~ '^sha256:[0-9a-f]{64}$'),
  request_id text not null check (
    request_id ~ '^pv2_[0-9]{13}_[A-Za-z0-9_-]{21}[AQgw]$'),
  certificate_id uuid not null references
    app.agent_platform_companion_enrollment_certificates(certificate_id) on delete restrict,
  received_at timestamptz not null,
  probe_state text not null default 'none' check (probe_state = 'none'),
  primary key (issued_at, replay_identity),
  unique (issued_at, request_body_digest),
  unique (issued_at, request_id)
) partition by range (issued_at);
-- These indexes make the cross-partition independent-key checks bounded by
-- the retained partition count rather than a scan of every idle row.
create index telegram_player_validation_idle_probe_v2_request_key_idx
  on app.telegram_player_validation_idle_probe_v2_replays (request_id);
create index telegram_player_validation_idle_probe_v2_identity_key_idx
  on app.telegram_player_validation_idle_probe_v2_replays (replay_identity);
create index telegram_player_validation_idle_probe_v2_body_key_idx
  on app.telegram_player_validation_idle_probe_v2_replays (request_body_digest);
alter table app.telegram_player_validation_idle_probe_v2_replays owner to postgres;
alter table app.telegram_player_validation_idle_probe_v2_replays enable row level security;
alter table app.telegram_player_validation_idle_probe_v2_replays force row level security;
revoke all on app.telegram_player_validation_idle_probe_v2_replays from public, anon,
  authenticated, service_role, fetanagent_companion_device_bridge,
  fetanagent_companion_device_bridge_runtime;
create trigger telegram_player_validation_idle_probe_v2_immutable
  before update or delete on app.telegram_player_validation_idle_probe_v2_replays
  for each row execute function app.reject_telegram_player_validation_evidence_mutation();
create trigger telegram_player_validation_idle_probe_v2_no_truncate
  before truncate on app.telegram_player_validation_idle_probe_v2_replays
  for each statement execute function app.reject_telegram_player_validation_evidence_mutation();

create function app.maintain_telegram_player_validation_idle_probe_v2_partitions()
returns integer language plpgsql security definer
set search_path = pg_catalog set lock_timeout = '1s'
as $$
declare
  v_today date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  v_day date;
  v_name text;
  v_partition record;
  v_created integer := 0;
begin
  -- The partition lifecycle is postgres-only. A missing future partition makes
  -- new probes fail closed; it never silently falls back to permanent v1 keys.
  if session_user <> 'postgres' then
    raise exception 'The Player idle-probe partition lifecycle is operator-only.';
  end if;
  for v_offset in -8..3 loop
    v_day := v_today + v_offset;
    v_name := 'telegram_player_validation_idle_probe_v2_' ||
      pg_catalog.to_char(v_day, 'YYYYMMDD');
    if pg_catalog.to_regclass('app.' || v_name) is null then
      execute pg_catalog.format(
        'create table app.%I partition of app.telegram_player_validation_idle_probe_v2_replays for values from (%L) to (%L)',
        v_name, v_day::timestamp at time zone 'UTC', (v_day + 1)::timestamp at time zone 'UTC');
      v_created := v_created + 1;
    elsif not exists (
      select 1 from pg_catalog.pg_inherits inheritance
       where inheritance.inhparent =
         'app.telegram_player_validation_idle_probe_v2_replays'::pg_catalog.regclass
         and inheritance.inhrelid = pg_catalog.to_regclass('app.' || v_name)
    ) then
      raise exception 'Player idle-probe partition name is occupied: %', v_name;
    end if;
  end loop;
  for v_partition in
    select relation.oid, relation.relname,
      pg_catalog.to_date(pg_catalog.right(relation.relname, 8), 'YYYYMMDD') as partition_day
      from pg_catalog.pg_inherits inheritance
      join pg_catalog.pg_class relation on relation.oid = inheritance.inhrelid
     where inheritance.inhparent =
       'app.telegram_player_validation_idle_probe_v2_replays'::pg_catalog.regclass
       and relation.relname ~ '^telegram_player_validation_idle_probe_v2_[0-9]{8}$'
  loop
    if v_partition.partition_day < v_today - 8 then
      if exists (
        select 1 from pg_catalog.pg_constraint constraint_row
         where constraint_row.confrelid = v_partition.oid
           and constraint_row.contype = 'f'
      ) then
        raise exception 'A Player idle-probe partition has a dependent reference.';
      end if;
      execute pg_catalog.format('drop table app.%I', v_partition.relname);
    end if;
  end loop;
  return v_created;
end;
$$;
alter function app.maintain_telegram_player_validation_idle_probe_v2_partitions()
  owner to postgres;
revoke all on function app.maintain_telegram_player_validation_idle_probe_v2_partitions()
  from public, anon, authenticated, service_role,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime;
select app.maintain_telegram_player_validation_idle_probe_v2_partitions();

create function app.reject_legacy_player_validation_v2_request_id()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if pg_catalog.left(new.request_id, 4) = 'pv2_' then
    -- Existing v1 handlers catch unique_violation and return a rejected request.
    raise exception using errcode = '23505',
      message = 'The v2 Player idle-probe namespace is not valid on the v1 route.';
  end if;
  return new;
end;
$$;
alter function app.reject_legacy_player_validation_v2_request_id() owner to postgres;
revoke all on function app.reject_legacy_player_validation_v2_request_id()
  from public, anon, authenticated, service_role,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime;
create trigger telegram_player_validation_http_replays_reject_v2_id
  before insert on app.telegram_player_validation_http_replays
  for each row execute function app.reject_legacy_player_validation_v2_request_id();

create function app.probe_telegram_player_validation_idle_v2(
  p_http_replay_identity text, p_http_body_digest text, p_http_request_id text,
  p_certificate_id text, p_device_id text, p_device_key_id text,
  p_request_issued_at timestamptz, p_request_expires_at timestamptz,
  p_assessed_at timestamptz, p_server_signer_key_id text
)
returns table (probe_state text)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_now timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  v_certificate_id uuid;
  v_certificate app.agent_platform_companion_enrollment_certificates%rowtype;
  v_issued_milliseconds bigint;
begin
  perform app.require_agent_platform_companion_bridge_session();
  if p_http_replay_identity is null or p_http_replay_identity !~ '^sha256:[0-9a-f]{64}$'
    or p_http_body_digest is null or p_http_body_digest !~ '^sha256:[0-9a-f]{64}$'
    or p_http_request_id is null
    or p_http_request_id !~ '^pv2_[0-9]{13}_[A-Za-z0-9_-]{21}[AQgw]$'
    or p_certificate_id is null or p_certificate_id
       !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or p_device_id is null or p_device_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_device_key_id is null or p_device_key_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_server_signer_key_id is null
    or p_server_signer_key_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_request_issued_at is null or p_request_expires_at is null or p_assessed_at is null
    or p_request_issued_at <> pg_catalog.date_trunc('milliseconds', p_request_issued_at)
    or p_request_expires_at <= p_request_issued_at
    or p_request_expires_at > p_request_issued_at + interval '1 minute'
    or p_assessed_at < p_request_issued_at or p_assessed_at >= p_request_expires_at
    or p_assessed_at <> pg_catalog.date_trunc('milliseconds', p_assessed_at)
    or p_assessed_at < v_now - interval '30 seconds'
    or p_assessed_at > v_now + interval '30 seconds'
    or p_request_issued_at < '2001-09-09 01:46:40+00'::timestamptz
    or p_request_issued_at >= '2286-11-20 17:46:40+00'::timestamptz
  then
    return;
  end if;
  v_issued_milliseconds := (
    extract(epoch from p_request_issued_at) * 1000)::bigint;
  if pg_catalog.substr(p_http_request_id, 5, 13)
      <> pg_catalog.lpad(v_issued_milliseconds::text, 13, '0') then
    return;
  end if;
  v_certificate_id := p_certificate_id::uuid;
  select certificate.* into v_certificate
    from app.agent_platform_companion_enrollment_certificates certificate
    join app.agent_platform_companion_server_signers signer
      on signer.id = certificate.server_signer_id
    left join app.agent_platform_companion_device_revocations device_revocation
      on device_revocation.certificate_id = certificate.certificate_id
    left join app.agent_platform_companion_server_signer_revocations signer_revocation
      on signer_revocation.server_signer_id = signer.id
   where certificate.certificate_id = v_certificate_id
     and certificate.device_id = p_device_id
     and certificate.device_key_id = p_device_key_id
     and certificate.certificate_signer_key_id = p_server_signer_key_id
     and certificate.valid_from <= p_assessed_at
     and certificate.valid_until > p_assessed_at + interval '30 seconds'
     and signer.signer_key_id = p_server_signer_key_id
     and signer.valid_from <= p_assessed_at
     and signer.valid_until > p_assessed_at
     and device_revocation.certificate_id is null
     and signer_revocation.server_signer_id is null;
  if v_certificate.certificate_id is null then return; end if;

  -- Same advisory lane as the v1 assignment claim. No assignment is changed here.
  perform pg_catalog.pg_advisory_xact_lock(193747, 1);
  if exists (
    select 1 from app.telegram_player_validation_http_replays source
    where source.request_id = p_http_request_id
      or source.replay_identity = p_http_replay_identity
      or source.request_body_digest = p_http_body_digest
  ) or exists (
    select 1 from app.telegram_player_validation_http_replay_keys key
    where key.request_id = p_http_request_id
      or key.replay_identity = pg_catalog.decode(pg_catalog.substr(p_http_replay_identity, 8), 'hex')
      or key.request_body_digest = pg_catalog.decode(pg_catalog.substr(p_http_body_digest, 8), 'hex')
  ) or exists (
    select 1 from app.telegram_player_validation_http_replay_fingerprints key
    where key.request_id = p_http_request_id
      or key.replay_identity = pg_catalog.substr(p_http_replay_identity, 8, 32)::uuid
      or key.request_body_digest = pg_catalog.substr(p_http_body_digest, 8, 32)::uuid
  ) or exists (
    select 1 from app.telegram_player_validation_idle_probe_v2_replays probe
    where probe.request_id = p_http_request_id
      or probe.replay_identity = p_http_replay_identity
      or probe.request_body_digest = p_http_body_digest
  ) then
    return;
  end if;

  -- A work-bearing probe remains unreserved. The client must send a fresh v1
  -- poll, whose permanent audit and one-use assignment path are unchanged.
  if exists (
    select 1 from app.telegram_player_validation_assignments assignment
    where assignment.state in ('claimed', 'signed')
  ) or exists (
    select 1 from app.telegram_player_validation_requests request
    where request.status = 'pending'
  ) then
    return query select 'work_available'::text;
    return;
  end if;
  insert into app.telegram_player_validation_idle_probe_v2_replays (
    issued_at, replay_identity, request_body_digest, request_id,
    certificate_id, received_at
  ) values (
    p_request_issued_at, p_http_replay_identity, p_http_body_digest,
    p_http_request_id, v_certificate_id, p_assessed_at
  );
  return query select 'none'::text;
end;
$$;
alter function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) owner to postgres;
revoke all on function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) from public, anon, authenticated, service_role,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime;

-- No bridge grant or pg_cron schedule is included in this draft. Add them only
-- with a catalog-preflight-compatible rollout and validated seven-day cycle.
commit;
