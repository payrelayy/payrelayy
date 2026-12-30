-- Preserve compact, permanent replay identities alongside the existing full records.
-- This migration does not backfill, delete, or change either live request handler.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table app.routine_telebirr_broker_replay_keys (
  request_id uuid primary key,
  http_replay_identity bytea not null
    constraint broker_replay_http_identity_length check (pg_catalog.octet_length(http_replay_identity) = 32),
  http_request_body_digest bytea not null
    constraint broker_replay_http_body_length check (pg_catalog.octet_length(http_request_body_digest) = 32),
  command_digest bytea not null
    constraint broker_replay_command_length check (pg_catalog.octet_length(command_digest) = 32),
  certificate_id uuid not null
    references app.agent_platform_companion_enrollment_certificates (certificate_id) on delete restrict,
  operation text not null
    check (operation in ('lease', 'fence', 'record_dispatch', 'reconcile', 'complete', 'pause')),
  completed_at timestamptz not null,
  constraint broker_replay_http_identity_key unique (http_replay_identity),
  constraint broker_replay_http_body_key unique (http_request_body_digest),
  constraint broker_replay_command_key unique (command_digest)
);

create table app.telegram_player_validation_http_replay_keys (
  replay_identity bytea primary key
    constraint player_validation_replay_identity_length check (pg_catalog.octet_length(replay_identity) = 32),
  request_id text not null
    constraint player_validation_replay_request_id_shape check (request_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'),
  request_body_digest bytea not null
    constraint player_validation_replay_body_length check (pg_catalog.octet_length(request_body_digest) = 32),
  certificate_id uuid not null
    references app.agent_platform_companion_enrollment_certificates (certificate_id) on delete restrict,
  canonical_path text not null check (canonical_path in (
    '/v1/companion/device/player-validations:poll',
    '/v1/companion/device/player-validations:submit'
  )),
  received_at timestamptz not null,
  constraint player_validation_replay_request_key unique (request_id),
  constraint player_validation_replay_body_key unique (request_body_digest)
);

alter table app.routine_telebirr_broker_replay_keys owner to postgres;
alter table app.telegram_player_validation_http_replay_keys owner to postgres;
alter table app.routine_telebirr_broker_replay_keys enable row level security;
alter table app.routine_telebirr_broker_replay_keys force row level security;
alter table app.telegram_player_validation_http_replay_keys enable row level security;
alter table app.telegram_player_validation_http_replay_keys force row level security;

revoke all on app.routine_telebirr_broker_replay_keys,
  app.telegram_player_validation_http_replay_keys
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

create trigger routine_telebirr_broker_replay_keys_immutable
  before update or delete on app.routine_telebirr_broker_replay_keys
  for each row execute function app.reject_deposit_ledger_delete();
create trigger routine_telebirr_broker_replay_keys_no_truncate
  before truncate on app.routine_telebirr_broker_replay_keys
  for each statement execute function app.reject_execution_ledger_truncate();
create trigger telegram_player_validation_http_replay_keys_immutable
  before update or delete on app.telegram_player_validation_http_replay_keys
  for each row execute function app.reject_telegram_player_validation_evidence_mutation();
create trigger telegram_player_validation_http_replay_keys_no_truncate
  before truncate on app.telegram_player_validation_http_replay_keys
  for each statement execute function app.reject_telegram_player_validation_evidence_mutation();

create function app.mirror_routine_telebirr_broker_replay_key()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into app.routine_telebirr_broker_replay_keys (
    request_id, http_replay_identity, http_request_body_digest, command_digest,
    certificate_id, operation, completed_at
  ) values (
    new.request_id,
    pg_catalog.decode(pg_catalog.substr(new.http_replay_identity, 8), 'hex'),
    pg_catalog.decode(pg_catalog.substr(new.http_request_body_digest, 8), 'hex'),
    pg_catalog.decode(pg_catalog.substr(new.command_digest, 8), 'hex'),
    new.certificate_id, new.operation, new.completed_at
  );
  return null;
end;
$$;

create function app.mirror_telegram_player_validation_http_replay_key()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into app.telegram_player_validation_http_replay_keys (
    replay_identity, request_id, request_body_digest, certificate_id,
    canonical_path, received_at
  ) values (
    pg_catalog.decode(pg_catalog.substr(new.replay_identity, 8), 'hex'),
    new.request_id,
    pg_catalog.decode(pg_catalog.substr(new.request_body_digest, 8), 'hex'),
    new.certificate_id, new.canonical_path, new.received_at
  );
  return null;
end;
$$;

alter function app.mirror_routine_telebirr_broker_replay_key() owner to postgres;
alter function app.mirror_telegram_player_validation_http_replay_key() owner to postgres;
revoke all on function app.mirror_routine_telebirr_broker_replay_key(),
  app.mirror_telegram_player_validation_http_replay_key()
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

create trigger routine_telebirr_broker_requests_mirror_replay_key
  after insert on app.routine_telebirr_broker_requests
  for each row execute function app.mirror_routine_telebirr_broker_replay_key();
create trigger telegram_player_validation_http_replays_mirror_key
  after insert on app.telegram_player_validation_http_replays
  for each row execute function app.mirror_telegram_player_validation_http_replay_key();

comment on table app.routine_telebirr_broker_replay_keys is
  'Append-only SHA-256 replay keys for new routine broker requests. Historical backfill and payload retention are separate operations.';
comment on table app.telegram_player_validation_http_replay_keys is
  'Append-only SHA-256 replay keys for new Player validation HTTP requests. Historical backfill and payload retention are separate operations.';
commit;
