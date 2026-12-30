# Production replay-fingerprint backfill proposal

This proposal adds a **manual, bounded** historical backfill for the compact
fingerprints introduced in migration `20261230020000`. It does not run when
the migration lands. It never deletes source replay rows, phase-1 mirrors,
financial claims, execution evidence, or Player results. No financial switch
changes.

Do not dispatch an advancing production run until the Owner and operator have
reviewed current disk headroom, backup health, deposit latency, and the first
preflight-only result. A successful run advances only one source cursor and
does not authorize seven-day deletion.

## Measured starting point

Read-only production measurements on December 30:

- Database size: 10,492,062,867 bytes (about 9.77 GiB).
- Broker source: 6,443,728,896 bytes; about 5,146,890 estimated rows.
- Player HTTP source: 3,145,179,136 bytes; about 4,952,397 estimated rows.
- No waiting database locks or replication slots at the time of measurement.
- Two independent 1% page samples of the eight complete UTC days December
  22–29 estimated broker growth at 74–77 thousand rows/day and Player HTTP
  growth at about 81 thousand rows/day. These are estimates, not exact counts;
  date clustering on pages can skew the sample. Live mirrors already reserve
  new requests, so historic backfill is a finite backlog.
- The disposable 100,000-row-per-source sample used about 267 and 269 bytes
  per compact broker and Player row including indexes. It generated about
  465 WAL bytes per inserted source row. The present 10.10 million-row history
  projects to about 2.71 GB permanent storage and 4.7 GB cumulative WAL. Live
  production index fill, bloat, and unrelated writes can differ.

At the measured growth rate, any **future** seven-day prune would need to
remove more than roughly 158,000 old rows/day combined, preferably at least
250,000/day, while maintaining deposit latency. That is a separate design and
load test. This backfill does not reclaim physical disk or guarantee a complete
seven-day retention policy.

## Batch invariants and access

The migration creates two `SECURITY INVOKER` functions and a private progress
table. Only the protected production database operator (postgres) may execute
the functions or read/write progress. Runtime roles, `service_role`, `anon`,
and `authenticated` have no grants. Progress rows serialize concurrent
operators with a row lock and a three-second lock timeout.

Each call scans at most 250 source rows ordered by the existing source primary
key. It inserts the exact request ID and every independent 128-bit digest
prefix with `ON CONFLICT DO NOTHING`, then checks **all** keys for those source
rows. A missing key, wrong mapping, or forced prefix collision aborts the
transaction, leaving its cursor unchanged. An enabled live mirror is required
on every call. Source rows remain immutable. Resuming a batch is safe even if
some keys were inserted earlier by a live trigger.

Every function call also stops at 11 GiB of database size. This is a **pilot
checkpoint**, deliberately below the projected ~12.3 GiB database size after
a full backfill. Raising it requires a new reviewed migration and measured
physical/WAL headroom.

## Operator workflow gates

The workflow is `workflow_dispatch` only, defaults to **preflight only**, and
requires the exact production project ref and reviewed current-main SHA. An
advancing run additionally requires an explicit operation phrase, protected
production environment, and passing CI for that exact SHA. Its first release
permits at most 50 calls × 250 rows for one source. The recommended first run
is 10 calls. The workflow is serialized with other production releases.

Before any call, it requires:

- the exact migration and both live fingerprint triggers;
- database size below 11 GiB and zero waiting locks;
- at least 6 GiB available on the **database filesystem**, fetched live from
  [Supabase's Metrics API](https://supabase.com/docs/guides/observability/metrics)
  and compared with the provisioned disk size from the Management API;
- a valid cluster-wide WAL insertion LSN.

During the run it checks database size, waiting locks, and LSN growth before
every batch, and database filesystem availability every ten batches. It stops
at 32 MiB of cluster-wide WAL growth or below 5 GiB available. It checks all
gates again after the last batch. Metrics API failure, ambiguous disk metrics,
missing token scope, stale/missing migration, or malformed results fail closed.
The [published metric sample](https://github.com/supabase/supabase-grafana/blob/main/docs/metrics.md)
contains `node_filesystem_avail_bytes`, `node_filesystem_size_bytes`, and
`node_filesystem_readonly` for the database service. The parser requires the
read-only metric to be present and exactly zero. Supabase says the scrape
refreshes about once per minute,
so the large free-disk buffer and tiny committed batches remain essential.
The Metrics API token needs project Logs read permission; the disk-config API
also needs `infra_disk_config_read`.

The first 12,500-row pilot is expected to add roughly 3.3 MB of compact
storage and produce roughly 5.8 MB of WAL, but the measured cluster-wide WAL
may be higher due to concurrent work. Check deposit latency, lock waits, the
resulting fingerprint row count, and the next live disk sample before another
run. Do not increase the per-run cap merely because the first run passes.

If repeated pilot runs remain healthy, a separately reviewed cap increase to
250 × 240 rows would allow up to 60,000 rows/run, roughly 16 MB of permanent
keys and 28 MB of expected WAL, still below the measured 32 MiB run gate.
The full 10.10 million-row backlog would then require about 169 such runs.
Seven runs/day implies about 24 days, 12/day about 14 days, **only if** disk
headroom and latency allow every run. The fixed 11 GiB pilot checkpoint will stop
well before completion unless separately raised after a capacity review.

## Rollback and physical reclaim

The first historical backfill inserts only compact keys and progress rows.
It cannot reverse existing one-use payment claims or external credits, and
does not need to. Existing source and phase-1 mirror rows remain available for
the prior SQL handlers. Do not remove the compact handler checks after any
future source deletion.

Deleting old source rows later would make table pages reusable but would not
necessarily shrink provisioned disk. `pg_repack` is available in production
but not installed. Its [upstream guidance](https://reorg.github.io/) conservatively
calls for about twice the target table plus indexes as extra free space during
a full-table rebuild. A heavily pruned table would copy retained live rows,
which may use less actual space than its old physical size, but that is not a
safe capacity promise. No prune, repack, or `VACUUM FULL` is included here.
