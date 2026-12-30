-- Disposable proof only. This file is deliberately outside supabase/migrations.
-- It must not be applied to production from this draft.
create table app.agent_platform_companion_http_replay_fingerprints (
  replay_identity uuid primary key,
  http_request_body_digest uuid not null unique,
  request_id text not null unique
);
alter table app.agent_platform_companion_http_replay_fingerprints owner to postgres;
alter table app.agent_platform_companion_http_replay_fingerprints enable row level security;
alter table app.agent_platform_companion_http_replay_fingerprints force row level security;
revoke all on app.agent_platform_companion_http_replay_fingerprints
  from public, anon, authenticated, service_role,
  fetanagent_owner_control, fetanagent_owner_control_runtime,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
  fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
  fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
  fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

create table app.agent_platform_companion_poll_last_seen (
  certificate_id uuid primary key references
    app.agent_platform_companion_enrollment_certificates(certificate_id) on delete restrict,
  last_seen_at timestamptz not null
);
alter table app.agent_platform_companion_poll_last_seen owner to postgres;
alter table app.agent_platform_companion_poll_last_seen enable row level security;
alter table app.agent_platform_companion_poll_last_seen force row level security;
revoke all on app.agent_platform_companion_poll_last_seen
  from public, anon, authenticated, service_role,
  fetanagent_owner_control, fetanagent_owner_control_runtime,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
  fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
  fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
  fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

create function app.mirror_agent_platform_companion_http_replay()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into app.agent_platform_companion_http_replay_fingerprints
    (replay_identity, http_request_body_digest, request_id)
  values (
    pg_catalog.substr(new.replay_identity, 8, 32)::uuid,
    pg_catalog.substr(new.http_request_body_digest, 8, 32)::uuid,
    new.request_id
  );
  -- The existing Owner query ignores a poll assessed ahead of server time.
  -- Keep that row in the source until it is old enough to prune; it will be
  -- summarized then, after its timestamp is no longer in the future.
  if new.canonical_path = '/v1/companion/device/lookup-assignments:poll'
    and new.received_at <= pg_catalog.clock_timestamp() then
    insert into app.agent_platform_companion_poll_last_seen
      (certificate_id, last_seen_at)
    values (new.certificate_id, new.received_at)
    on conflict (certificate_id) do update
      set last_seen_at = greatest(
        app.agent_platform_companion_poll_last_seen.last_seen_at,
        excluded.last_seen_at
      );
  end if;
  return new;
end;
$$;
alter function app.mirror_agent_platform_companion_http_replay() owner to postgres;
revoke all on function app.mirror_agent_platform_companion_http_replay()
  from public, anon, authenticated, service_role;
create trigger agent_platform_companion_http_replay_mirror
after insert on app.agent_platform_companion_http_request_replays
for each row execute function app.mirror_agent_platform_companion_http_replay();

-- The Owner view uses both locations during the transition. An old poll remains
-- visible until the same transaction records its timestamp before deleting it.
create or replace function app.get_owner_companion_connection_status(p_actor_auth_user_id uuid)
returns table (
  paired_device_count integer,
  valid_device_count integer,
  connected_device_count integer,
  last_seen_at timestamptz,
  checked_at timestamptz
)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor_admin_id uuid;
  now_at timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
begin
  perform app.require_owner_kemerbet_agent_profile_controller();
  select admin_user.id into actor_admin_id
    from app.admin_users admin_user
   where admin_user.auth_user_id = p_actor_auth_user_id
     and admin_user.role = 'owner' and admin_user.status = 'active';
  if actor_admin_id is null then
    raise exception using errcode = '42501', message = 'The active Owner is required.';
  end if;

  return query
  with devices as (
    select certificate.certificate_id,
           certificate.valid_from <= now_at and certificate.valid_until > now_at
             and signer.valid_from <= now_at and signer.valid_until > now_at
             and device_revocation.certificate_id is null
             and signer_revocation.server_signer_id is null as valid,
           greatest(poll.received_at, last_seen.last_seen_at) as received_at
      from app.agent_platform_companion_enrollment_certificates certificate
      join app.agent_platform_companion_pairing_challenges challenge
        on challenge.pairing_id = certificate.pairing_id
      join app.agent_platform_companion_server_signers signer
        on signer.id = certificate.server_signer_id
      left join app.agent_platform_companion_device_revocations device_revocation
        on device_revocation.certificate_id = certificate.certificate_id
      left join app.agent_platform_companion_server_signer_revocations signer_revocation
        on signer_revocation.server_signer_id = signer.id
      left join app.agent_platform_companion_poll_last_seen last_seen
        on last_seen.certificate_id = certificate.certificate_id
       and last_seen.last_seen_at <= now_at
      left join lateral (
        select replay.received_at
          from app.agent_platform_companion_http_request_replays replay
         where replay.certificate_id = certificate.certificate_id
           and replay.canonical_path = '/v1/companion/device/lookup-assignments:poll'
           and replay.received_at <= now_at
         order by replay.received_at desc limit 1
      ) poll on true
     where challenge.created_by_admin_id = actor_admin_id
  )
  select count(*)::integer,
         count(*) filter (where devices.valid)::integer,
         count(*) filter (where devices.valid and devices.received_at > now_at - interval '60 seconds')::integer,
         coalesce(max(devices.received_at) filter (where devices.valid), max(devices.received_at)), now_at
    from devices;
end;
$$;

-- An unexpected new FK must never turn a poll-only prune into an audit cascade.
create function app.agent_platform_companion_poll_replay_fk_inventory_safe()
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select not exists (
    select 1 from pg_catalog.pg_constraint constraint_row
     where constraint_row.contype = 'f'
       and constraint_row.confrelid =
         'app.agent_platform_companion_http_request_replays'::pg_catalog.regclass
  )
$$;
alter function app.agent_platform_companion_poll_replay_fk_inventory_safe() owner to postgres;
revoke all on function app.agent_platform_companion_poll_replay_fk_inventory_safe()
  from public, anon, authenticated, service_role;

create function app.guard_agent_platform_companion_http_replay_retention()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op <> 'DELETE'
    or session_user <> 'postgres' or current_user <> 'postgres'
    or coalesce(pg_catalog.current_setting('app.companion_poll_retention_batch', true), '') <> 'on'
    or not app.agent_platform_companion_poll_replay_fk_inventory_safe()
    or old.received_at >= pg_catalog.clock_timestamp() - interval '7 days'
    or old.canonical_path <> '/v1/companion/device/lookup-assignments:poll'
    or not exists (
      select 1 from app.agent_platform_companion_http_replay_fingerprints fingerprint
       where fingerprint.replay_identity = pg_catalog.substr(old.replay_identity, 8, 32)::uuid
         and fingerprint.http_request_body_digest =
           pg_catalog.substr(old.http_request_body_digest, 8, 32)::uuid
         and fingerprint.request_id = old.request_id
    )
    or not exists (
      select 1 from app.agent_platform_companion_poll_last_seen seen
       where seen.certificate_id = old.certificate_id
         and seen.last_seen_at >= old.received_at
    )
  then
    raise exception 'Companion HTTP replay history is immutable outside a guarded old-poll batch.';
  end if;
  return old;
end;
$$;
alter function app.guard_agent_platform_companion_http_replay_retention() owner to postgres;
revoke all on function app.guard_agent_platform_companion_http_replay_retention()
  from public, anon, authenticated, service_role;
drop trigger agent_platform_companion_http_replays_immutable
  on app.agent_platform_companion_http_request_replays;
create trigger agent_platform_companion_http_replays_retention_guard
before update or delete on app.agent_platform_companion_http_request_replays
for each row execute function app.guard_agent_platform_companion_http_replay_retention();

-- This index is created inside disposable SQL tests only. Production would need
-- a separately reviewed concurrent build, with disk and latency gates.
create index companion_http_old_poll_retention_idx
  on app.agent_platform_companion_http_request_replays (received_at, replay_identity)
  where canonical_path = '/v1/companion/device/lookup-assignments:poll';

create function app.prune_agent_platform_companion_poll_replay_batch(p_limit integer default 250)
returns integer language plpgsql security definer set search_path = pg_catalog
set lock_timeout = '3s' set statement_timeout = '20s' as $$
declare
  replay app.agent_platform_companion_http_request_replays%rowtype;
  deleted_count integer := 0;
  cutoff_at timestamptz := pg_catalog.clock_timestamp() - interval '7 days';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or p_limit is null or p_limit < 1 or p_limit > 250
    or not app.agent_platform_companion_poll_replay_fk_inventory_safe() then
    raise exception 'The Companion poll retention batch is unavailable.';
  end if;
  perform pg_catalog.set_config('app.companion_poll_retention_batch', 'on', true);
  for replay in
    select source.* from app.agent_platform_companion_http_request_replays source
     where source.canonical_path = '/v1/companion/device/lookup-assignments:poll'
       and source.received_at < cutoff_at
     order by source.received_at, source.replay_identity
     limit p_limit for update
  loop
    insert into app.agent_platform_companion_http_replay_fingerprints
      (replay_identity, http_request_body_digest, request_id)
    values (
      pg_catalog.substr(replay.replay_identity, 8, 32)::uuid,
      pg_catalog.substr(replay.http_request_body_digest, 8, 32)::uuid,
      replay.request_id
    ) on conflict (replay_identity) do nothing;
    if not exists (
      select 1 from app.agent_platform_companion_http_replay_fingerprints fingerprint
       where fingerprint.replay_identity = pg_catalog.substr(replay.replay_identity, 8, 32)::uuid
         and fingerprint.http_request_body_digest =
           pg_catalog.substr(replay.http_request_body_digest, 8, 32)::uuid
         and fingerprint.request_id = replay.request_id
    ) then
      raise exception 'The Companion replay key mapping does not match.';
    end if;
    insert into app.agent_platform_companion_poll_last_seen (certificate_id, last_seen_at)
      values (replay.certificate_id, replay.received_at)
      on conflict (certificate_id) do update
        set last_seen_at = greatest(
          app.agent_platform_companion_poll_last_seen.last_seen_at,
          excluded.last_seen_at
        );
    delete from app.agent_platform_companion_http_request_replays source
     where source.replay_identity = replay.replay_identity;
    if not found then raise exception 'The selected Companion poll disappeared.'; end if;
    deleted_count := deleted_count + 1;
  end loop;
  perform pg_catalog.set_config('app.companion_poll_retention_batch', 'off', true);
  return deleted_count;
end;
$$;
alter function app.prune_agent_platform_companion_poll_replay_batch(integer) owner to postgres;
revoke all on function app.prune_agent_platform_companion_poll_replay_batch(integer)
  from public, anon, authenticated, service_role,
  fetanagent_owner_control, fetanagent_owner_control_runtime,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
  fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
  fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
  fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;
