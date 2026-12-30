# Replay retention capacity monitor

The `production-replay-retention-monitor.yml` workflow runs a **daily,
read-only** snapshot at 06:17 UTC and can also be started manually. It does
not run the prune functions, change financial switches, vacuum, or delete
anything. Both paths run only on `main`, require passing exact-main CI, and
use the protected production environment. Manual runs additionally require
the exact project ref and commit SHA; scheduled runs use GitHub's `main` SHA
and the workflow's fixed project ref. A PostgreSQL read-only transaction and
a session default of read-only protect the database reads. The Supabase token
needs only Disk config: Read access. The GitHub token needs Actions: Read for
recent prune-run outcomes. Keep the summary visible only to authorized
repository operators. GitHub can delay scheduled runs, so check run history
if a daily snapshot is missing.

The checked-in policy keeps `expected_active` false until an independently
reviewed rolling **prune** schedule is live. It fails the monitor at an early
warning of less than 8 GiB filesystem free or at least 12 GiB database size.
The hard prune gates remain 6 GiB free before a run and the revised 14 GiB
**manual capacity** checkpoint. The monitor also alerts if any session is
waiting on a lock or if the latest completed prune run failed. If a later
reviewed change sets `expected_active` true, it also alerts when either
source's durable progress is more than two hours old. A single daily snapshot
cannot establish exact seven-day eligible backlog or growth; the report gives
aggregate row and size counters for comparison between days. The known large
backlog is reported without a daily failure until a measured rolling prune
schedule is activated.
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

The live-row count is a **planner estimate**, not an upper bound on seven-day
eligible backlog. It includes rows that must never be pruned and can be stale
or imprecise until statistics refresh. A single snapshot cannot establish a
growth rate or deletion rate; compare two trusted observations with their
timestamps and WAL reset times.
If a precise eligible backlog or sustainable throughput is needed, design a
separately bounded, indexed count or sample after checking its query plan.
No automatic **prune** schedule should be enabled from this report alone. In particular,
ordinary `DELETE` and `VACUUM` may make pages reusable without reducing the
physical relation size. Any physical rewrite needs its own measured free-space
and live-traffic maintenance plan.

## If a daily monitor fails

1. Open its protected job summary and identify whether the failure is an early
   capacity threshold, a hard gate, a lock, a failed prune, or missing trusted
   evidence. Check the production project health, latest backup, filesystem
   free space, and current database size. A missing or failed snapshot is not
   evidence that capacity is healthy.
2. At the 8 GiB free or 12 GiB database early warning, inspect both source
   table and permanent-fingerprint growth over successive daily snapshots.
   Plan a measured, guarded cleanup or additional disk before the 6 GiB/14 GiB
   stops. Do not raise a threshold or speed up pruning solely to clear an alert.
3. At a hard gate, lock alert, or failed prune run, leave automatic deletion
   off. Investigate WAL, locks, autovacuum, backup/restore readiness, and
   deposit latency before another bounded operator run. If the trusted
   snapshot itself failed, restore monitoring access or CI first.
4. Use the separate prune runbook for one-source batches and its one-use claim
   checks. Keep payment claims, fences, execution attempts, evidence, and
   other financial records out of retention scope. Compare subsequent daily
   snapshots for sustained deletion rate above arrivals and reusable free
   pages; a successful 250-row pilot is insufficient.

The 24 GB disk gives headroom, not an unlimited retention guarantee. Routine
v1 idle probes still create permanent replay fingerprints; a separate signed,
reviewed idle-probe cutover is required to stop that source of growth. Even
after that cutover, financial ledger rows continue to accumulate. Forecast
their slower growth and plan capacity or audited archival without deleting
one-use claims or fences.

Run the manual monitor from a reviewed main SHA with the exact production
project ref. A failed scheduled or manual run is an alert or missing trusted evidence, never
permission to prune more aggressively. Before any rolling deletion, verify
sustained per-source progress faster than arrivals, WAL and disk slopes,
autovacuum's ability to reclaim dead tuples, and no deposit or credit
regression. The existing pilot runbook details the row boundary and one-use
claim protections.
