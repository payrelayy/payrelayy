-- Operator-only pilot. A selected old source row is locked, mirrored into every
-- independent compact replay key, and deleted in one transaction. Applying this
-- migration does not run a sweep or delete a row.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

create table app.replay_payload_retention_progress (
  source_name text primary key check (source_name in ('broker', 'player_validation')),
  sweep_cutoff timestamptz,
  last_broker_certificate_id uuid,
  last_broker_completed_at timestamptz,
  last_broker_request_id uuid,
  last_player_received_at timestamptz,
  last_player_request_id text,
  scanned_rows bigint not null default 0 check (scanned_rows >= 0),
  mirrored_rows bigint not null default 0 check (mirrored_rows >= 0),
  deleted_rows bigint not null default 0 check (deleted_rows >= 0),
  completed_sweeps bigint not null default 0 check (completed_sweeps >= 0),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint replay_payload_retention_cursor_shape check (
    (source_name = 'broker'
      and last_player_received_at is null and last_player_request_id is null
      and (last_broker_certificate_id is null) = (last_broker_completed_at is null)
      and (last_broker_completed_at is null) = (last_broker_request_id is null))
    or (source_name = 'player_validation'
      and last_broker_certificate_id is null and last_broker_completed_at is null
      and last_broker_request_id is null
      and (last_player_received_at is null) = (last_player_request_id is null))
  ),
  constraint replay_payload_retention_cutoff_shape check (
    sweep_cutoff is not null
    or (last_broker_certificate_id is null and last_broker_completed_at is null
      and last_broker_request_id is null
      and last_player_received_at is null and last_player_request_id is null)
  )
);
alter table app.replay_payload_retention_progress owner to postgres;
alter table app.replay_payload_retention_progress enable row level security;
alter table app.replay_payload_retention_progress force row level security;
revoke all on app.replay_payload_retention_progress from public, anon, authenticated,
  service_role, fetanagent_owner_control, fetanagent_owner_control_runtime,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
  fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
  fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
  fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;
insert into app.replay_payload_retention_progress (source_name)
values ('broker'), ('player_validation');

-- A later FK with CASCADE/SET NULL must never silently widen the prune scope.
-- Existing links are immutable financial/audit records, and the delete guard
-- independently checks their three reference tables for each selected row.
create function app.replay_broker_retention_fk_inventory_safe()
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select pg_catalog.count(*) = 3 and coalesce(pg_catalog.bool_and(
    (con.conname = 'routine_telebirr_dispatch_evidence_broker_request_id_fkey'
      and con.conrelid = 'app.routine_telebirr_dispatch_evidence'::pg_catalog.regclass
      and con.confdeltype = 'a')
    or (con.conname = 'routine_telebirr_modal_confirma_dispatch_broker_request_id_fkey'
      and con.conrelid = 'app.routine_telebirr_modal_confirmations'::pg_catalog.regclass
      and con.confdeltype = 'r')
    or (con.conname = 'routine_telebirr_runtime_pauses_broker_request_id_fkey'
      and con.conrelid = 'app.routine_telebirr_runtime_pauses'::pg_catalog.regclass
      and con.confdeltype = 'a')
  ), false)
  from pg_catalog.pg_constraint con
  where con.contype = 'f'
    and con.confrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
$$;
alter function app.replay_broker_retention_fk_inventory_safe() owner to postgres;
revoke all on function app.replay_broker_retention_fk_inventory_safe()
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

-- The source tables remain immutable for every ordinary caller. Even a
-- postgres session with the transaction-local marker cannot delete an aged
-- row unless its entire compact mapping exists and no financial/audit link
-- or result-bearing broker payload would be lost.
create function app.guard_routine_telebirr_broker_retention_delete()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if tg_op <> 'DELETE'
    or session_user <> 'postgres' or current_user <> 'postgres'
    or coalesce(pg_catalog.current_setting('app.replay_payload_retention_batch', true), '') <> 'on'
    or not app.replay_broker_retention_fk_inventory_safe()
    or old.completed_at >= pg_catalog.clock_timestamp() - interval '7 days'
    or old.operation <> 'lease' or old.result_body <> 'null'::jsonb
    or not exists (
      select 1 from app.routine_telebirr_broker_replay_fingerprints key
      where key.request_id = old.request_id
        and key.http_replay_identity = pg_catalog.substr(old.http_replay_identity,8,32)::uuid
        and key.http_request_body_digest = pg_catalog.substr(old.http_request_body_digest,8,32)::uuid
        and key.command_digest = pg_catalog.substr(old.command_digest,8,32)::uuid
    )
    or exists (select 1 from app.routine_telebirr_dispatch_evidence evidence
      where evidence.broker_request_id = old.request_id)
    or exists (select 1 from app.routine_telebirr_modal_confirmations modal
      where modal.dispatch_broker_request_id = old.request_id)
    or exists (select 1 from app.routine_telebirr_runtime_pauses pause
      where pause.broker_request_id = old.request_id)
  then
    raise exception 'Deposit-ledger records must be retained; use an explicit lifecycle status instead.';
  end if;
  return old;
end;
$$;

create function app.guard_telegram_player_validation_poll_retention_delete()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if tg_op <> 'DELETE'
    or session_user <> 'postgres' or current_user <> 'postgres'
    or coalesce(pg_catalog.current_setting('app.replay_payload_retention_batch', true), '') <> 'on'
    or old.received_at >= pg_catalog.clock_timestamp() - interval '7 days'
    or old.canonical_path <> '/v1/companion/device/player-validations:poll'
    or not exists (
      select 1 from app.telegram_player_validation_http_replay_fingerprints key
      where key.replay_identity = pg_catalog.substr(old.replay_identity,8,32)::uuid
        and key.request_id = old.request_id
        and key.request_body_digest = pg_catalog.substr(old.request_body_digest,8,32)::uuid
    )
  then
    raise exception 'Telegram Player validation evidence is append-only.';
  end if;
  return old;
end;
$$;

alter function app.guard_routine_telebirr_broker_retention_delete() owner to postgres;
alter function app.guard_telegram_player_validation_poll_retention_delete() owner to postgres;
revoke all on function app.guard_routine_telebirr_broker_retention_delete(),
  app.guard_telegram_player_validation_poll_retention_delete()
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

do $assert_original_triggers$
begin
  if (select pg_catalog.count(*) from pg_catalog.pg_trigger
      where tgrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
        and tgname = 'routine_telebirr_broker_requests_immutable'
        and tgenabled in ('O','A')) <> 1
    or (select pg_catalog.count(*) from pg_catalog.pg_trigger
      where tgrelid = 'app.telegram_player_validation_http_replays'::pg_catalog.regclass
        and tgname = 'telegram_player_validation_http_replays_immutable'
        and tgenabled in ('O','A')) <> 1
  then
    raise exception 'the source immutability triggers must be enabled before retention installation';
  end if;
end;
$assert_original_triggers$;

create function app.prune_routine_telebirr_replay_payload_batch(p_limit integer default 250)
returns table (scanned integer, mirrored integer, deleted integer, sweep_complete boolean)
language plpgsql security definer
set search_path = pg_catalog
set lock_timeout = '3s'
set statement_timeout = '20s'
as $$
declare
  v_cursor_certificate_id uuid;
  v_cursor_at timestamptz;
  v_cursor uuid;
  v_cutoff timestamptz;
  v_row record;
  v_scanned integer := 0;
  v_mirrored integer := 0;
  v_deleted integer := 0;
  v_changed integer;
  v_certificate_id uuid;
  v_last_certificate_id uuid;
  v_last_at timestamptz;
  v_last uuid;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'the postgres replay retention operator is required';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 250 then
    raise exception 'replay retention batch limit must be between 1 and 250';
  end if;
  if pg_catalog.pg_database_size(pg_catalog.current_database()) >= 11811160064 then
    raise exception 'the replay retention database-size pilot ceiling was reached';
  end if;
  if not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
        and tgname = 'routine_telebirr_broker_requests_mirror_replay_fingerprint'
        and tgenabled in ('O','A'))
    or not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
        and tgname = 'routine_telebirr_broker_requests_immutable'
        and tgenabled in ('O','A'))
  then
    raise exception 'the broker compact mirror and retention guard must remain enabled';
  end if;
  if not app.replay_broker_retention_fk_inventory_safe() then
    raise exception 'the broker reference inventory changed; retention is stopped';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_index i
    where i.indexrelid = pg_catalog.to_regclass(
      'app.routine_telebirr_broker_recent_lease')
      and i.indrelid = 'app.routine_telebirr_broker_requests'::pg_catalog.regclass
      and i.indisvalid and i.indisready
      and pg_catalog.pg_get_indexdef(i.indexrelid) =
        'CREATE INDEX routine_telebirr_broker_recent_lease ON app.routine_telebirr_broker_requests USING btree (certificate_id, completed_at DESC) WHERE (operation = ''lease''::text)'
  ) then
    raise exception 'the valid broker age-cursor index is required';
  end if;

  select progress.last_broker_certificate_id, progress.last_broker_completed_at,
      progress.last_broker_request_id, progress.sweep_cutoff
    into strict v_cursor_certificate_id, v_cursor_at, v_cursor, v_cutoff
  from app.replay_payload_retention_progress progress
  where progress.source_name = 'broker' for update;
  if v_cutoff is null then
    v_cutoff := pg_catalog.clock_timestamp() - interval '7 days';
    update app.replay_payload_retention_progress
      set sweep_cutoff = v_cutoff, updated_at = pg_catalog.clock_timestamp()
      where source_name = 'broker';
  end if;
  perform pg_catalog.set_config('app.replay_payload_retention_batch', 'on', true);
  for v_certificate_id in
    select certificate.certificate_id
    from app.agent_platform_companion_enrollment_certificates certificate
    where v_cursor_certificate_id is null
      or certificate.certificate_id >= v_cursor_certificate_id
    order by certificate.certificate_id
  loop
    for v_row in
      select source.* from app.routine_telebirr_broker_requests source
      where source.certificate_id = v_certificate_id
        and source.operation = 'lease' and source.result_body = 'null'::jsonb
        and source.completed_at < v_cutoff
        and (v_cursor_certificate_id is distinct from v_certificate_id
          or (source.completed_at, source.request_id) > (v_cursor_at, v_cursor))
        and not exists (select 1 from app.routine_telebirr_dispatch_evidence evidence
          where evidence.broker_request_id = source.request_id)
        and not exists (select 1 from app.routine_telebirr_modal_confirmations modal
          where modal.dispatch_broker_request_id = source.request_id)
        and not exists (select 1 from app.routine_telebirr_runtime_pauses pause
          where pause.broker_request_id = source.request_id)
      order by source.completed_at, source.request_id
      limit (p_limit - v_scanned) for update
    loop
      v_scanned := v_scanned + 1;
      v_last_certificate_id := v_certificate_id;
      v_last_at := v_row.completed_at;
      v_last := v_row.request_id;
      insert into app.routine_telebirr_broker_replay_fingerprints (
        request_id, http_replay_identity, http_request_body_digest, command_digest
      ) values (
        v_row.request_id,
        pg_catalog.substr(v_row.http_replay_identity,8,32)::uuid,
        pg_catalog.substr(v_row.http_request_body_digest,8,32)::uuid,
        pg_catalog.substr(v_row.command_digest,8,32)::uuid
      ) on conflict do nothing;
      get diagnostics v_changed = row_count;
      v_mirrored := v_mirrored + v_changed;
      if not exists (
        select 1 from app.routine_telebirr_broker_replay_fingerprints key
        where key.request_id = v_row.request_id
          and key.http_replay_identity = pg_catalog.substr(v_row.http_replay_identity,8,32)::uuid
          and key.http_request_body_digest = pg_catalog.substr(v_row.http_request_body_digest,8,32)::uuid
          and key.command_digest = pg_catalog.substr(v_row.command_digest,8,32)::uuid
      ) then
        raise exception 'broker retention found a compact-key mismatch or collision';
      end if;
      delete from app.routine_telebirr_broker_requests source
        where source.request_id = v_row.request_id;
      get diagnostics v_changed = row_count;
      if v_changed <> 1 then
        raise exception 'broker retention could not delete its locked, covered row';
      end if;
      v_deleted := v_deleted + 1;
    end loop;
    exit when v_scanned >= p_limit;
  end loop;
  perform pg_catalog.set_config('app.replay_payload_retention_batch', 'off', true);
  if v_scanned = 0 then
    update app.replay_payload_retention_progress progress
      set sweep_cutoff = null, last_broker_certificate_id = null,
        last_broker_completed_at = null,
        last_broker_request_id = null,
        completed_sweeps = progress.completed_sweeps + 1,
        updated_at = pg_catalog.clock_timestamp()
      where progress.source_name = 'broker';
    return query select 0, 0, 0, true;
    return;
  end if;
  update app.replay_payload_retention_progress progress
    set last_broker_certificate_id = v_last_certificate_id,
      last_broker_completed_at = v_last_at, last_broker_request_id = v_last,
      scanned_rows = progress.scanned_rows + v_scanned,
      mirrored_rows = progress.mirrored_rows + v_mirrored,
      deleted_rows = progress.deleted_rows + v_deleted,
      updated_at = pg_catalog.clock_timestamp()
    where progress.source_name = 'broker';
  return query select v_scanned, v_mirrored, v_deleted, false;
end;
$$;

create function app.prune_telegram_player_validation_poll_payload_batch(p_limit integer default 250)
returns table (scanned integer, mirrored integer, deleted integer, sweep_complete boolean)
language plpgsql security definer
set search_path = pg_catalog
set lock_timeout = '3s'
set statement_timeout = '20s'
as $$
declare
  v_cursor_at timestamptz;
  v_cursor text;
  v_cutoff timestamptz;
  v_row record;
  v_scanned integer := 0;
  v_mirrored integer := 0;
  v_deleted integer := 0;
  v_changed integer;
  v_last_at timestamptz;
  v_last text;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'the postgres replay retention operator is required';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 250 then
    raise exception 'replay retention batch limit must be between 1 and 250';
  end if;
  if pg_catalog.pg_database_size(pg_catalog.current_database()) >= 11811160064 then
    raise exception 'the replay retention database-size pilot ceiling was reached';
  end if;
  if not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid = 'app.telegram_player_validation_http_replays'::pg_catalog.regclass
        and tgname = 'telegram_player_validation_http_replays_mirror_fingerprint'
        and tgenabled in ('O','A'))
    or not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid = 'app.telegram_player_validation_http_replays'::pg_catalog.regclass
        and tgname = 'telegram_player_validation_http_replays_immutable'
        and tgenabled in ('O','A'))
  then
    raise exception 'the Player compact mirror and retention guard must remain enabled';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_index i
    where i.indexrelid = pg_catalog.to_regclass(
      'app.telegram_player_validation_poll_retention_age_request_idx')
      and i.indrelid = 'app.telegram_player_validation_http_replays'::pg_catalog.regclass
      and i.indisvalid and i.indisready
      and pg_catalog.pg_get_indexdef(i.indexrelid) =
        'CREATE INDEX telegram_player_validation_poll_retention_age_request_idx ON app.telegram_player_validation_http_replays USING btree (received_at) WHERE (canonical_path = ''/v1/companion/device/player-validations:poll''::text)'
  ) then
    raise exception 'the valid Player poll age-cursor index is required';
  end if;

  select progress.last_player_received_at, progress.last_player_request_id,
      progress.sweep_cutoff
    into strict v_cursor_at, v_cursor, v_cutoff
  from app.replay_payload_retention_progress progress
  where progress.source_name = 'player_validation' for update;
  if v_cutoff is null then
    v_cutoff := pg_catalog.clock_timestamp() - interval '7 days';
    update app.replay_payload_retention_progress
      set sweep_cutoff = v_cutoff, updated_at = pg_catalog.clock_timestamp()
      where source_name = 'player_validation';
  end if;
  perform pg_catalog.set_config('app.replay_payload_retention_batch', 'on', true);
  for v_row in
    select source.* from app.telegram_player_validation_http_replays source
    where source.canonical_path = '/v1/companion/device/player-validations:poll'
      and source.received_at < v_cutoff
      and (v_cursor_at is null
        or (source.received_at, source.request_id) > (v_cursor_at, v_cursor))
    order by source.received_at, source.request_id limit p_limit for update
  loop
    v_scanned := v_scanned + 1;
    v_last_at := v_row.received_at;
    v_last := v_row.request_id;
    if v_row.received_at < v_cutoff
      and v_row.canonical_path = '/v1/companion/device/player-validations:poll'
    then
      insert into app.telegram_player_validation_http_replay_fingerprints (
        replay_identity, request_id, request_body_digest
      ) values (
        pg_catalog.substr(v_row.replay_identity,8,32)::uuid,
        v_row.request_id,
        pg_catalog.substr(v_row.request_body_digest,8,32)::uuid
      ) on conflict do nothing;
      get diagnostics v_changed = row_count;
      v_mirrored := v_mirrored + v_changed;
      if not exists (
        select 1 from app.telegram_player_validation_http_replay_fingerprints key
        where key.replay_identity = pg_catalog.substr(v_row.replay_identity,8,32)::uuid
          and key.request_id = v_row.request_id
          and key.request_body_digest = pg_catalog.substr(v_row.request_body_digest,8,32)::uuid
      ) then
        raise exception 'Player poll retention found a compact-key mismatch or collision';
      end if;
      delete from app.telegram_player_validation_http_replays source
        where source.replay_identity = v_row.replay_identity;
      get diagnostics v_changed = row_count;
      if v_changed <> 1 then
        raise exception 'Player poll retention could not delete its locked, covered row';
      end if;
      v_deleted := v_deleted + 1;
    end if;
  end loop;
  perform pg_catalog.set_config('app.replay_payload_retention_batch', 'off', true);
  if v_scanned = 0 then
    update app.replay_payload_retention_progress progress
      set sweep_cutoff = null, last_player_received_at = null,
        last_player_request_id = null,
        completed_sweeps = progress.completed_sweeps + 1,
        updated_at = pg_catalog.clock_timestamp()
      where progress.source_name = 'player_validation';
    return query select 0, 0, 0, true;
    return;
  end if;
  update app.replay_payload_retention_progress progress
    set last_player_received_at = v_last_at, last_player_request_id = v_last,
      scanned_rows = progress.scanned_rows + v_scanned,
      mirrored_rows = progress.mirrored_rows + v_mirrored,
      deleted_rows = progress.deleted_rows + v_deleted,
      updated_at = pg_catalog.clock_timestamp()
    where progress.source_name = 'player_validation';
  return query select v_scanned, v_mirrored, v_deleted, false;
end;
$$;

alter function app.prune_routine_telebirr_replay_payload_batch(integer) owner to postgres;
alter function app.prune_telegram_player_validation_poll_payload_batch(integer) owner to postgres;
revoke all on function app.prune_routine_telebirr_replay_payload_batch(integer),
  app.prune_telegram_player_validation_poll_payload_batch(integer)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

comment on table app.replay_payload_retention_progress is
  'Private pilot cursors. No sweep starts on migration apply; only the guarded postgres operator can invoke a bounded batch.';

-- Acquire write-blocking source-table locks only after all routines and grants
-- are installed, so the trigger handoff is the last work before commit.
drop trigger routine_telebirr_broker_requests_immutable on app.routine_telebirr_broker_requests;
create trigger routine_telebirr_broker_requests_immutable
  before update or delete on app.routine_telebirr_broker_requests
  for each row execute function app.guard_routine_telebirr_broker_retention_delete();
drop trigger telegram_player_validation_http_replays_immutable
  on app.telegram_player_validation_http_replays;
create trigger telegram_player_validation_http_replays_immutable
  before update or delete on app.telegram_player_validation_http_replays
  for each row execute function app.guard_telegram_player_validation_poll_retention_delete();
commit;
