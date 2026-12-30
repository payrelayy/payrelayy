-- Operator-only DDL. Do not run from a migration transaction or on production
-- before a separately reviewed disk, WAL, lock, replication, and latency gate.
-- The broker already has routine_telebirr_broker_recent_lease on
-- (certificate_id, completed_at DESC). Its operator batch walks certificates
-- through that index. Only Player needs a new age index. A failed concurrent
-- build can leave an invalid index; the prune function rejects it.

create index concurrently if not exists telegram_player_validation_poll_retention_age_request_idx
  on app.telegram_player_validation_http_replays (received_at, request_id)
  where canonical_path = '/v1/companion/device/player-validations:poll';
