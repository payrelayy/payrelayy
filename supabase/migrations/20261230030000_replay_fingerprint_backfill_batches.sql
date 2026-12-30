-- Backfill the fail-closed fingerprints introduced in 20261230020000.
-- One operator call scans at most 250 source rows. No full replay row is changed or deleted.
-- The fixed 11 GiB pilot checkpoint is intentionally below projected full
-- backfill size. Raising it requires a separate capacity review and migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table app.replay_fingerprint_backfill_progress (
  source_name text primary key check (source_name in ('broker', 'player_validation')),
  last_broker_request_id uuid,
  last_player_replay_identity text,
  scanned_rows bigint not null default 0 check (scanned_rows >= 0),
  inserted_rows bigint not null default 0 check (inserted_rows >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint replay_fingerprint_backfill_cursor_shape check (
    (source_name = 'broker' and last_player_replay_identity is null)
    or (source_name = 'player_validation' and last_broker_request_id is null)
  )
);

alter table app.replay_fingerprint_backfill_progress owner to postgres;
alter table app.replay_fingerprint_backfill_progress enable row level security;
alter table app.replay_fingerprint_backfill_progress force row level security;
revoke all on app.replay_fingerprint_backfill_progress from public, anon, authenticated,
  service_role, fetanagent_owner_control, fetanagent_owner_control_runtime,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
  fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
  fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
  fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

insert into app.replay_fingerprint_backfill_progress (source_name)
values ('broker'), ('player_validation');

create function app.backfill_routine_telebirr_replay_fingerprints_batch(p_limit integer default 250)
returns table (
  scanned integer, inserted integer, scanned_total bigint,
  last_request_id uuid, complete boolean
)
language plpgsql security invoker
set search_path = pg_catalog
set lock_timeout = '3s'
set statement_timeout = '20s'
as $$
declare
  v_cursor uuid;
  v_completed_at timestamptz;
  v_ids uuid[];
  v_count integer;
  v_inserted integer;
  v_mismatches integer;
  v_total bigint;
  v_last uuid;
begin
  if p_limit is null or p_limit < 1 or p_limit > 250 then
    raise exception 'replay fingerprint backfill batch limit must be between 1 and 250';
  end if;
  if pg_catalog.pg_database_size(pg_catalog.current_database()) >= 11811160064 then
    raise exception 'the replay fingerprint backfill database-size ceiling was reached';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
      and tgname = 'routine_telebirr_broker_requests_mirror_replay_fingerprint'
      and tgenabled in ('O', 'A')
  ) then
    raise exception 'the broker replay mirror trigger must remain enabled';
  end if;

  select progress.last_broker_request_id, progress.scanned_rows, progress.completed_at
    into strict v_cursor, v_total, v_completed_at
  from app.replay_fingerprint_backfill_progress progress
  where progress.source_name = 'broker'
  for update;
  if v_completed_at is not null then
    return query select 0, 0, v_total, v_cursor, true;
    return;
  end if;

  select pg_catalog.array_agg(batch.request_id order by batch.request_id)
    into v_ids
  from (
    select source.request_id
    from app.routine_telebirr_broker_requests source
    where source.request_id > coalesce(
      v_cursor, '00000000-0000-0000-0000-000000000000'::uuid
    )
    order by source.request_id
    limit p_limit
  ) batch;
  v_count := coalesce(pg_catalog.cardinality(v_ids), 0);
  if v_count = 0 then
    update app.replay_fingerprint_backfill_progress progress
    set completed_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
    where progress.source_name = 'broker';
    return query select 0, 0, v_total, v_cursor, true;
    return;
  end if;
  v_last := v_ids[v_count];

  insert into app.routine_telebirr_broker_replay_fingerprints (
    request_id, http_replay_identity, http_request_body_digest, command_digest
  )
  select source.request_id,
    pg_catalog.substr(source.http_replay_identity, 8, 32)::uuid,
    pg_catalog.substr(source.http_request_body_digest, 8, 32)::uuid,
    pg_catalog.substr(source.command_digest, 8, 32)::uuid
  from app.routine_telebirr_broker_requests source
  where source.request_id = any(v_ids)
  on conflict do nothing;
  get diagnostics v_inserted = row_count;

  select pg_catalog.count(*)::integer into v_mismatches
  from app.routine_telebirr_broker_requests source
  left join app.routine_telebirr_broker_replay_fingerprints key
    on key.request_id = source.request_id
  where source.request_id = any(v_ids)
    and (
      key.request_id is null
      or key.http_replay_identity is distinct from
        pg_catalog.substr(source.http_replay_identity, 8, 32)::uuid
      or key.http_request_body_digest is distinct from
        pg_catalog.substr(source.http_request_body_digest, 8, 32)::uuid
      or key.command_digest is distinct from
        pg_catalog.substr(source.command_digest, 8, 32)::uuid
    );
  if v_mismatches <> 0 then
    raise exception 'broker replay fingerprint backfill found % mismatched or missing keys', v_mismatches;
  end if;

  update app.replay_fingerprint_backfill_progress progress
  set last_broker_request_id = v_last,
    scanned_rows = progress.scanned_rows + v_count,
    inserted_rows = progress.inserted_rows + v_inserted,
    updated_at = pg_catalog.clock_timestamp()
  where progress.source_name = 'broker'
  returning progress.scanned_rows into v_total;
  return query select v_count, v_inserted, v_total, v_last, false;
end;
$$;

create function app.backfill_telegram_player_validation_replay_fingerprints_batch(p_limit integer default 250)
returns table (
  scanned integer, inserted integer, scanned_total bigint,
  last_replay_identity text, complete boolean
)
language plpgsql security invoker
set search_path = pg_catalog
set lock_timeout = '3s'
set statement_timeout = '20s'
as $$
declare
  v_cursor text;
  v_completed_at timestamptz;
  v_ids text[];
  v_count integer;
  v_inserted integer;
  v_mismatches integer;
  v_total bigint;
  v_last text;
begin
  if p_limit is null or p_limit < 1 or p_limit > 250 then
    raise exception 'replay fingerprint backfill batch limit must be between 1 and 250';
  end if;
  if pg_catalog.pg_database_size(pg_catalog.current_database()) >= 11811160064 then
    raise exception 'the replay fingerprint backfill database-size ceiling was reached';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'app.telegram_player_validation_http_replays'::pg_catalog.regclass
      and tgname = 'telegram_player_validation_http_replays_mirror_fingerprint'
      and tgenabled in ('O', 'A')
  ) then
    raise exception 'the Player validation replay mirror trigger must remain enabled';
  end if;

  select progress.last_player_replay_identity, progress.scanned_rows, progress.completed_at
    into strict v_cursor, v_total, v_completed_at
  from app.replay_fingerprint_backfill_progress progress
  where progress.source_name = 'player_validation'
  for update;
  if v_completed_at is not null then
    return query select 0, 0, v_total, v_cursor, true;
    return;
  end if;

  select pg_catalog.array_agg(batch.replay_identity order by batch.replay_identity)
    into v_ids
  from (
    select source.replay_identity
    from app.telegram_player_validation_http_replays source
    where source.replay_identity > coalesce(v_cursor, 'sha256:')
    order by source.replay_identity
    limit p_limit
  ) batch;
  v_count := coalesce(pg_catalog.cardinality(v_ids), 0);
  if v_count = 0 then
    update app.replay_fingerprint_backfill_progress progress
    set completed_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
    where progress.source_name = 'player_validation';
    return query select 0, 0, v_total, v_cursor, true;
    return;
  end if;
  v_last := v_ids[v_count];

  insert into app.telegram_player_validation_http_replay_fingerprints (
    replay_identity, request_id, request_body_digest
  )
  select pg_catalog.substr(source.replay_identity, 8, 32)::uuid,
    source.request_id,
    pg_catalog.substr(source.request_body_digest, 8, 32)::uuid
  from app.telegram_player_validation_http_replays source
  where source.replay_identity = any(v_ids)
  on conflict do nothing;
  get diagnostics v_inserted = row_count;

  select pg_catalog.count(*)::integer into v_mismatches
  from app.telegram_player_validation_http_replays source
  left join app.telegram_player_validation_http_replay_fingerprints key
    on key.replay_identity =
      pg_catalog.substr(source.replay_identity, 8, 32)::uuid
  where source.replay_identity = any(v_ids)
    and (
      key.replay_identity is null
      or key.request_id is distinct from source.request_id
      or key.request_body_digest is distinct from
        pg_catalog.substr(source.request_body_digest, 8, 32)::uuid
    );
  if v_mismatches <> 0 then
    raise exception 'Player validation replay fingerprint backfill found % mismatched or missing keys',
      v_mismatches;
  end if;

  update app.replay_fingerprint_backfill_progress progress
  set last_player_replay_identity = v_last,
    scanned_rows = progress.scanned_rows + v_count,
    inserted_rows = progress.inserted_rows + v_inserted,
    updated_at = pg_catalog.clock_timestamp()
  where progress.source_name = 'player_validation'
  returning progress.scanned_rows into v_total;
  return query select v_count, v_inserted, v_total, v_last, false;
end;
$$;

alter function app.backfill_routine_telebirr_replay_fingerprints_batch(integer) owner to postgres;
alter function app.backfill_telegram_player_validation_replay_fingerprints_batch(integer)
  owner to postgres;
revoke all on function app.backfill_routine_telebirr_replay_fingerprints_batch(integer),
  app.backfill_telegram_player_validation_replay_fingerprints_batch(integer)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

comment on table app.replay_fingerprint_backfill_progress is
  'Private, serialized cursors for bounded historical replay-fingerprint backfill; no replay deletion.';
commit;
