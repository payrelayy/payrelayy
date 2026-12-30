# Replay retention capacity monitor

The `production-replay-retention-monitor.yml` workflow is a **manual, read-only**
operator snapshot. It does not run the prune functions, change financial
switches, install a schedule, vacuum, or delete anything. It uses the protected
production environment and the same exact-main CI and target checks as the
manual prune pilot. A PostgreSQL read-only transaction and a session default
of read-only protect the database reads. The Supabase token needs only Disk
config: Read access. The GitHub token needs Actions: Read for recent prune-run
outcomes. Keep the summary visible only to authorized repository operators.

The checked-in policy keeps `expected_active` false until an independently
reviewed rolling schedule is live. It alerts if the live filesystem reserve is
below 6 GiB, if the database reaches the revised 14 GiB **manual capacity**
checkpoint, if any session is waiting on a lock, or if the latest completed
prune run failed. If a later reviewed change sets `expected_active` true, it
also alerts when either source's durable progress is more than two hours old.
The 14 GiB checkpoint is a stop condition on the manual prune. It matches
migration `20261230112806` and the prune workflow only after that migration
is applied through the guarded production release. Do not run this monitor
against a different live SQL checkpoint. A later increase requires a fresh
capacity, WAL, lock, latency, backup, and rollback review.

The snapshot reports, separately for broker and Player validation:

- Durable scanned, mirrored, deleted, and completed-sweep counters and the
  progress timestamp and cutoff.
- PostgreSQL **estimated** live and dead rows, cumulative insert/delete
  counters since statistics reset, last autovacuum, autovacuum count, and
  active vacuum count.
- Payload total and heap bytes and permanent fingerprint total bytes.

It also reports database bytes, filesystem free and total bytes, waiting lock
count, cumulative cluster WAL bytes and reset time, and recent manual prune
workflow outcomes. These are aggregate operational counters; the report never
queries or emits payment, account, proof, request, or player identifiers.

The live-row estimate is only an **upper bound** on seven-day eligible backlog.
It includes rows that must never be pruned and can be stale until statistics
refresh. A single snapshot cannot establish a growth rate or deletion rate;
compare two trusted observations with their timestamps and WAL reset times.
If a precise eligible backlog or sustainable throughput is needed, design a
separately bounded, indexed count or sample after checking its query plan.
No automatic schedule should be enabled from this report alone. In particular,
ordinary `DELETE` and `VACUUM` may make pages reusable without reducing the
physical relation size. Any physical rewrite needs its own measured free-space
and live-traffic maintenance plan.

Run the manual monitor from a reviewed main SHA with the exact production
project ref. A failed run is an alert or missing trusted evidence, never
permission to prune more aggressively. Before any rolling deletion, verify
sustained per-source progress faster than arrivals, WAL and disk slopes,
autovacuum's ability to reclaim dead tuples, and no deposit or credit
regression. The existing pilot runbook details the row boundary and one-use
claim protections.
