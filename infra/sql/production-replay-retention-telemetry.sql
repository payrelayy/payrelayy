-- Read-only, bounded catalog/statistics snapshot. It never scans replay payloads.
-- n_live_tup/n_dead_tup are planner estimates, not exact eligible-row counts.
begin read only;
set local search_path = pg_catalog;
set local statement_timeout = '20s';
set local lock_timeout = '1s';

with sources(source_name, payload_table, fingerprint_table) as (
  values
    ('broker', 'app.routine_telebirr_broker_requests',
      'app.routine_telebirr_broker_replay_fingerprints'),
    ('player_validation', 'app.telegram_player_validation_http_replays',
      'app.telegram_player_validation_http_replay_fingerprints')
), tables as (
  select source_name, to_regclass(payload_table) as payload_oid,
    to_regclass(fingerprint_table) as fingerprint_oid
  from sources
), source_metrics as (
  select t.source_name,
    t.payload_oid is not null as payload_exists,
    t.fingerprint_oid is not null as fingerprint_exists,
    coalesce(s.n_live_tup, 0) as live_rows_estimate,
    coalesce(s.n_dead_tup, 0) as dead_rows_estimate,
    coalesce(s.n_tup_ins, 0) as rows_inserted_since_stats_reset,
    coalesce(s.n_tup_del, 0) as rows_deleted_since_stats_reset,
    s.last_autovacuum,
    coalesce(s.autovacuum_count, 0) as autovacuum_count,
    coalesce(pg_total_relation_size(t.payload_oid), 0) as payload_total_bytes,
    coalesce(pg_relation_size(t.payload_oid), 0) as payload_heap_bytes,
    coalesce(pg_total_relation_size(t.fingerprint_oid), 0) as fingerprint_total_bytes,
    (select count(*) from pg_stat_progress_vacuum v where v.relid = t.payload_oid) as active_vacuums,
    p.source_name is not null as progress_exists,
    p.sweep_cutoff, p.updated_at as progress_updated_at,
    p.scanned_rows, p.mirrored_rows, p.deleted_rows, p.completed_sweeps
  from tables t
  left join pg_stat_all_tables s on s.relid = t.payload_oid
  left join app.replay_payload_retention_progress p on p.source_name = t.source_name
)
select json_build_object(
  'observed_at', clock_timestamp(),
  'session_user', session_user,
  'transaction_read_only', current_setting('transaction_read_only'),
  'database_bytes', pg_database_size(current_database()),
  'database_stats_reset', (select stats_reset from pg_stat_database
    where datname = current_database()),
  'wal_bytes_since_reset', (select wal_bytes::text from pg_stat_wal),
  'wal_stats_reset', (select stats_reset from pg_stat_wal),
  'waiting_locks', (select count(*) from pg_stat_activity
    where wait_event_type = 'Lock' and pid <> pg_backend_pid()),
  'sources', (select json_agg(row_to_json(source_metrics) order by source_name)
    from source_metrics)
)::text;
commit;
