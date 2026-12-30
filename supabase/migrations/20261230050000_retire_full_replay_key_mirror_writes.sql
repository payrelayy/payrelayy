-- Retire redundant phase-1 full-SHA insert mirrors. Keep their historic rows,
-- immutable guards, and the phase-2 fingerprint mirrors and handler checks.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

do $preflight$
begin
  if (select pg_catalog.count(*) from pg_catalog.pg_trigger
      where (tgrelid, tgname, tgfoid, tgenabled) in (
        ('app.routine_telebirr_broker_requests'::pg_catalog.regclass,
          'routine_telebirr_broker_requests_mirror_replay_key',
          'app.mirror_routine_telebirr_broker_replay_key()'::pg_catalog.regprocedure,
          'O'),
        ('app.telegram_player_validation_http_replays'::pg_catalog.regclass,
          'telegram_player_validation_http_replays_mirror_key',
          'app.mirror_telegram_player_validation_http_replay_key()'::pg_catalog.regprocedure,
          'O'))) <> 2
    or (select pg_catalog.count(*) from pg_catalog.pg_trigger
      where (tgrelid, tgname, tgfoid, tgenabled) in (
        ('app.routine_telebirr_broker_requests'::pg_catalog.regclass,
          'routine_telebirr_broker_requests_mirror_replay_fingerprint',
          'app.mirror_routine_telebirr_broker_replay_fingerprint()'::pg_catalog.regprocedure,
          'O'),
        ('app.telegram_player_validation_http_replays'::pg_catalog.regclass,
          'telegram_player_validation_http_replays_mirror_fingerprint',
          'app.mirror_telegram_player_validation_http_replay_fingerprint()'::pg_catalog.regprocedure,
          'O'))) <> 2
    or (select pg_catalog.count(*) from pg_catalog.pg_trigger
      where (tgrelid, tgname, tgenabled) in (
        ('app.routine_telebirr_broker_requests'::pg_catalog.regclass,
          'routine_telebirr_broker_requests_immutable', 'O'),
        ('app.telegram_player_validation_http_replays'::pg_catalog.regclass,
          'telegram_player_validation_http_replays_immutable', 'O'))) <> 2
  then
    raise exception 'Replay source, fingerprint, or full-key guards changed';
  end if;

  if (select pg_catalog.count(*) from pg_catalog.pg_proc routine
      where (routine.oid, pg_catalog.md5(routine.prosrc)) in (
        ('app.execute_agent_platform_routine_deposit_command(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)'::pg_catalog.regprocedure,
          'dc364e311381813bc2b2fa6627846181'),
        ('app.claim_telegram_player_validation_assignment(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'::pg_catalog.regprocedure,
          '54f8fc46807fe67dd5f3ad97bfdd5d84'),
        ('app.accept_telegram_player_validation_result(text,text,text,text,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,jsonb,jsonb)'::pg_catalog.regprocedure,
          'e58822bc9c76db9f4c3e4e0e913ce558'))
        and routine.proowner = 'postgres'::pg_catalog.regrole
        and routine.prosecdef
        and routine.proconfig = array['search_path=pg_catalog']::text[]) <> 3
  then
    raise exception 'Fingerprint-aware replay handlers changed';
  end if;

  -- Phase-1-only keys must still have their source row. A previously pruned
  -- source must instead have an exact permanent fingerprint for every key.
  if exists (
    select 1 from app.routine_telebirr_broker_replay_keys key
    where not exists (
      select 1 from app.routine_telebirr_broker_requests source
      where source.request_id = key.request_id
        and source.http_replay_identity = 'sha256:' || pg_catalog.encode(key.http_replay_identity, 'hex')
        and source.http_request_body_digest = 'sha256:' || pg_catalog.encode(key.http_request_body_digest, 'hex')
        and source.command_digest = 'sha256:' || pg_catalog.encode(key.command_digest, 'hex')
    ) and not exists (
      select 1 from app.routine_telebirr_broker_replay_fingerprints fingerprint
      where fingerprint.request_id = key.request_id
        and fingerprint.http_replay_identity = pg_catalog.substr(pg_catalog.encode(key.http_replay_identity, 'hex'), 1, 32)::uuid
        and fingerprint.http_request_body_digest = pg_catalog.substr(pg_catalog.encode(key.http_request_body_digest, 'hex'), 1, 32)::uuid
        and fingerprint.command_digest = pg_catalog.substr(pg_catalog.encode(key.command_digest, 'hex'), 1, 32)::uuid
    )
  ) or exists (
    select 1 from app.telegram_player_validation_http_replay_keys key
    where not exists (
      select 1 from app.telegram_player_validation_http_replays source
      where source.replay_identity = 'sha256:' || pg_catalog.encode(key.replay_identity, 'hex')
        and source.request_id = key.request_id
        and source.request_body_digest = 'sha256:' || pg_catalog.encode(key.request_body_digest, 'hex')
    ) and not exists (
      select 1 from app.telegram_player_validation_http_replay_fingerprints fingerprint
      where fingerprint.replay_identity = pg_catalog.substr(pg_catalog.encode(key.replay_identity, 'hex'), 1, 32)::uuid
        and fingerprint.request_id = key.request_id
        and fingerprint.request_body_digest = pg_catalog.substr(pg_catalog.encode(key.request_body_digest, 'hex'), 1, 32)::uuid
    )
  ) then
    raise exception 'A historic full replay key has no exact source or fingerprint coverage';
  end if;
end;
$preflight$;

-- Keep both source-table write locks as the last work in this transaction.
-- Re-enable these triggers to resume future full-key mirroring, but doing so
-- cannot fill the interval while they were disabled. Never roll SQL handlers
-- back before the fingerprint-aware version after any payload prune.
alter table app.routine_telebirr_broker_requests
  disable trigger routine_telebirr_broker_requests_mirror_replay_key;
alter table app.telegram_player_validation_http_replays
  disable trigger telegram_player_validation_http_replays_mirror_key;
commit;
