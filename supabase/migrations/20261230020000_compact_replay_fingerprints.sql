-- Keep one-use replay protection for each independent broker/Player HTTP key.
-- SHA-256 values are represented by their first 128 bits. A prefix collision
-- can only reject an otherwise fresh request; it cannot admit a replay.
-- No historical rows are backfilled or deleted when this migration is applied.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table app.routine_telebirr_broker_replay_fingerprints (
  request_id uuid primary key,
  http_replay_identity uuid not null unique,
  http_request_body_digest uuid not null unique,
  command_digest uuid not null unique
);
create table app.telegram_player_validation_http_replay_fingerprints (
  replay_identity uuid primary key,
  request_id text not null unique
    check (request_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'),
  request_body_digest uuid not null unique
);

alter table app.routine_telebirr_broker_replay_fingerprints owner to postgres;
alter table app.telegram_player_validation_http_replay_fingerprints owner to postgres;
alter table app.routine_telebirr_broker_replay_fingerprints enable row level security;
alter table app.routine_telebirr_broker_replay_fingerprints force row level security;
alter table app.telegram_player_validation_http_replay_fingerprints enable row level security;
alter table app.telegram_player_validation_http_replay_fingerprints force row level security;
revoke all on app.routine_telebirr_broker_replay_fingerprints,
  app.telegram_player_validation_http_replay_fingerprints
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;

create trigger routine_telebirr_broker_replay_fingerprints_immutable
  before update or delete on app.routine_telebirr_broker_replay_fingerprints
  for each row execute function app.reject_deposit_ledger_delete();
create trigger routine_telebirr_broker_replay_fingerprints_no_truncate
  before truncate on app.routine_telebirr_broker_replay_fingerprints
  for each statement execute function app.reject_execution_ledger_truncate();
create trigger telegram_player_validation_http_replay_fingerprints_immutable
  before update or delete on app.telegram_player_validation_http_replay_fingerprints
  for each row execute function app.reject_telegram_player_validation_evidence_mutation();
create trigger telegram_player_validation_http_replay_fingerprints_no_truncate
  before truncate on app.telegram_player_validation_http_replay_fingerprints
  for each statement execute function app.reject_telegram_player_validation_evidence_mutation();

create function app.mirror_routine_telebirr_broker_replay_fingerprint()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into app.routine_telebirr_broker_replay_fingerprints (
    request_id, http_replay_identity, http_request_body_digest, command_digest
  ) values (
    new.request_id,
    pg_catalog.substr(new.http_replay_identity, 8, 32)::uuid,
    pg_catalog.substr(new.http_request_body_digest, 8, 32)::uuid,
    pg_catalog.substr(new.command_digest, 8, 32)::uuid
  );
  return null;
end;
$$;
create function app.mirror_telegram_player_validation_http_replay_fingerprint()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into app.telegram_player_validation_http_replay_fingerprints (
    replay_identity, request_id, request_body_digest
  ) values (
    pg_catalog.substr(new.replay_identity, 8, 32)::uuid,
    new.request_id,
    pg_catalog.substr(new.request_body_digest, 8, 32)::uuid
  );
  return null;
end;
$$;
alter function app.mirror_routine_telebirr_broker_replay_fingerprint() owner to postgres;
alter function app.mirror_telegram_player_validation_http_replay_fingerprint()
  owner to postgres;
revoke all on function app.mirror_routine_telebirr_broker_replay_fingerprint(),
  app.mirror_telegram_player_validation_http_replay_fingerprint()
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime,
    fetanagent_companion_execution_bridge, fetanagent_companion_execution_bridge_runtime,
    fetanagent_deposit_executor, fetanagent_deposit_executor_runtime,
    fetanagent_routine_deposit_broker, fetanagent_routine_deposit_broker_runtime;
create trigger routine_telebirr_broker_requests_mirror_replay_fingerprint
  after insert on app.routine_telebirr_broker_requests
  for each row execute function app.mirror_routine_telebirr_broker_replay_fingerprint();
create trigger telegram_player_validation_http_replays_mirror_fingerprint
  after insert on app.telegram_player_validation_http_replays
  for each row execute function app.mirror_telegram_player_validation_http_replay_fingerprint();

-- Extend the existing SQL handlers in place so their exact OIDs, ACLs, and
-- routes remain stable. Fail the migration if another release changed a body.
do $patch$
declare
  target pg_catalog.regprocedure;
  expected_md5 text;
  old_fragment text;
  new_fragment text;
  old_definition text;
  old_acl pg_catalog.aclitem[];
  old_owner oid;
  item record;
begin
  for item in select * from (values
    (
      'app.execute_agent_platform_routine_deposit_command(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)',
      'e4a791318c7d5bbbd387c841b26e2dcc',
      $old$    return previous.result_body;
  end if;
  select event.* into activation from app.routine_telebirr_runtime_events event$old$,
      $new$    return previous.result_body;
  end if;
  if exists (
    select 1 from app.routine_telebirr_broker_replay_fingerprints key
    where key.request_id = command_request_id
      or key.http_replay_identity =
        pg_catalog.substr(p_http_replay_identity, 8, 32)::uuid
      or key.http_request_body_digest =
        pg_catalog.substr(p_http_request_body_digest, 8, 32)::uuid
      or key.command_digest = pg_catalog.substr(p_command_digest, 8, 32)::uuid
  ) then
    raise exception 'The routine broker replay identity is already bound.';
  end if;
  select event.* into activation from app.routine_telebirr_runtime_events event$new$
    ),
    (
      'app.claim_telegram_player_validation_assignment(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
      '299d0d9650c1ff9b653174acef7a60f7',
      $old$  perform pg_catalog.pg_advisory_xact_lock(193747, 1);
  begin
    insert into app.telegram_player_validation_http_replays ($old$,
      $new$  perform pg_catalog.pg_advisory_xact_lock(193747, 1);
  if exists (
    select 1 from app.telegram_player_validation_http_replay_fingerprints key
    where key.request_id = p_http_request_id
      or key.replay_identity = pg_catalog.substr(p_http_replay_identity, 8, 32)::uuid
      or key.request_body_digest = pg_catalog.substr(p_http_body_digest, 8, 32)::uuid
  ) then
    return;
  end if;
  begin
    insert into app.telegram_player_validation_http_replays ($new$
    ),
    (
      'app.accept_telegram_player_validation_result(text,text,text,text,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,jsonb,jsonb)',
      '82e0fd7eabd22a1ad048b575d03ccbb9',
      $old$  -- A fresh signed HTTP request is required even for an idempotent result retry.
  begin
    insert into app.telegram_player_validation_http_replays ($old$,
      $new$  -- A fresh signed HTTP request is required even for an idempotent result retry.
  if exists (
    select 1 from app.telegram_player_validation_http_replay_fingerprints key
    where key.request_id = p_http_request_id
      or key.replay_identity = pg_catalog.substr(p_http_replay_identity, 8, 32)::uuid
      or key.request_body_digest = pg_catalog.substr(p_http_body_digest, 8, 32)::uuid
  ) then
    return;
  end if;
  begin
    insert into app.telegram_player_validation_http_replays ($new$
    )
  ) as patches(signature, expected_hash, before_text, after_text) loop
    target := item.signature::pg_catalog.regprocedure;
    expected_md5 := item.expected_hash;
    old_fragment := item.before_text;
    new_fragment := item.after_text;
    select pg_catalog.pg_get_functiondef(target), procedure.proacl, procedure.proowner
      into old_definition, old_acl, old_owner
    from pg_catalog.pg_proc procedure where procedure.oid = target;
    if old_definition is null or
      (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc where oid = target)
        <> expected_md5 or old_owner <> 'postgres'::pg_catalog.regrole or
      (select prosecdef and proconfig = array['search_path=pg_catalog']::text[]
        from pg_catalog.pg_proc where oid = target) is not true or
      pg_catalog.length(old_definition) -
        pg_catalog.length(pg_catalog.replace(old_definition, old_fragment, ''))
        <> pg_catalog.length(old_fragment) then
      raise exception 'Replay handler preflight changed for %', item.signature;
    end if;
    execute pg_catalog.replace(old_definition, old_fragment, new_fragment);
    if (select procedure.proacl is not distinct from old_acl and
        procedure.proowner = old_owner and procedure.prosecdef and
        procedure.proconfig = array['search_path=pg_catalog']::text[]
        from pg_catalog.pg_proc procedure where procedure.oid = target) is not true then
      raise exception 'Replay handler privileges changed for %', item.signature;
    end if;
  end loop;
end;
$patch$;

comment on table app.routine_telebirr_broker_replay_fingerprints is
  'Permanent fail-closed 128-bit fingerprints for four independent broker replay keys; no historical backfill yet.';
comment on table app.telegram_player_validation_http_replay_fingerprints is
  'Permanent fail-closed 128-bit fingerprints and exact request IDs for Player HTTP replay keys; no historical backfill yet.';
commit;
