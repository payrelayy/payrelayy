# Production replay payload prune pilot (disabled until approval)

This is a **proposal and operator runbook**, not permission to run it. The
`20261230040000` migration installs two bounded functions and replaces only
the immutability triggers on the two replay source tables. It does not delete
anything on migration apply. The workflow is manual, defaults to read-only
preflight, and has no schedule. Do not invoke its `prune` mode before the
Owner's retention release review, current disk/WAL measurements, and a backup
and restore plan.

## Exact row boundary

- Broker: older than seven days at the fixed sweep cutoff, `operation='lease'`,
  JSON `result_body=null`, and no dispatch evidence, modal confirmation, or
  runtime pause reference. No `fence`, `record_dispatch`, `reconcile`,
  `complete`, `pause`, or result-bearing lease can be deleted.
- Player validation HTTP: older than seven days at the fixed sweep cutoff and
  canonical path `:poll`. Every `:submit` request and all assignment/result
  rows remain.
- No deposit proof, incoming-payment evidence, payment claim, credit attempt,
  final-action fence, notification, receiver version, or permanent replay key
  is in scope.

Each batch takes at most 250 aged, eligible source rows in timestamp and
unique-ID order without `SKIP LOCKED`. Broker walks each certificate through
its existing valid partial `(certificate_id, completed_at DESC)` B-tree;
Player requires a new valid partial `(received_at, request_id)` B-tree. The
queries filter out fresh rows before taking row locks, and exclude broker
rows with financial/audit references. They lock each selected row, insert or
verify **all** independent
128-bit compact replay keys, and deletes only an eligible row in the **same
database transaction**. The delete trigger independently rechecks the age,
result type, references, and exact compact mapping. A digest-prefix collision
or mismatch rolls back the batch, leaving the source row intact. A blocked row
times out and leaves the cursor unchanged. New source inserts keep their
compact mirror in the insert transaction. The invariant is: every accepted
request has either its immutable source row with unique indexes, or an exact
permanent compact row reserving all its replay identities. Source and compact
rows may coexist. The tiny 128-bit prefix collision risk can only reject a
fresh request; it cannot permit a second credit.

The batch functions are `SECURITY DEFINER` but closed to the `postgres`
session identity and revoked from every runtime, API, Owner, and public role.
Their `search_path` is `pg_catalog`; table references are schema-qualified.
The transaction-local retention marker alone grants nothing. Source DELETE
privileges remain revoked from runtime roles, and the two replacement source
triggers also require the postgres session, the marker, exact key coverage,
and the full row eligibility predicate. The disposable tests spoof the marker
from the broker runtime role, try direct deletes, race a real handler with an
uncommitted operator batch, and roll a batch back before commit.

The sweep fixes its cutoff when it begins. When the age-and-ID cursor reaches
the end, the next operator batch starts a new sweep with a fresh cutoff. Rows
that age after the cursor passes are revisited in that next sweep. The new
Player index definition is in
`infra/operations/replay-payload-age-cursor-indexes.sql`. It must be built
**concurrently outside the migration** after separate capacity and latency
review. A failed build may leave an invalid index; the functions and workflow
reject that state. The existing broker index orders old leases within each
certificate; a read-only production `EXPLAIN` showed a backward index scan
and incremental sort for the exact timestamp-plus-ID cursor. There are
currently three certificate rows, but certificate growth must be checked
before scaling. Timestamp/heap correlation is 1.0 on both live tables, so
BRIN could be compact, but BRIN does not provide the ordered
timestamp-plus-ID cursor and would repeatedly sort a large old-row set. A
rolling seven-day deletion SLA remains unproven until indexed production
throughput is measured above the new-row rate. No index build is authorized
by this proposal.

## Capacity and run envelope

The production database was about 10.5 GB when compact mirrors were enabled;
the provisioned disk was about 18 GB. These observations are not a current
capacity authorization. Full compact history was projected at ~2.71 GB, and
the phase-1 SHA mirrors continue to grow at roughly 100 MB/day at the sampled
~158,000 new replay rows/day. Pruning full payloads may free reusable heap
pages, but ordinary `DELETE` and `VACUUM` do not reliably reduce physical or
billed disk. `pg_repack` is available but not installed, and has a separate
peak-space, lock, WAL, and replica-lag review. No repack or `VACUUM FULL` is
part of this workflow.

An existing 5.2-million-row broker partial `(certificate_id, completed_at)`
index occupies about 379 MB and is reused without another broker index. The
Player `(received_at, request_id)` index has no direct equivalent. A
PostgreSQL 17 disposable load of one million Player-like rows built this
partial index at 67,403,776 bytes and generated 61,237,136 bytes of WAL.
Linear extrapolation to roughly five million live rows is about 337 MB of
index and 306 MB of build WAL, before production bloat and concurrent writes.
The live filesystem available bytes are not exposed by the read-only
connector and must be measured by the protected Metrics API preflight. A BRIN or
single-timestamp index may be revisited only with a proved bounded lookup and
tie-safe cursor; neither is assumed safe here.

The separate `#1181` full-history compact backfill remains draft and
unmerged. The same-transaction mirror-plus-prune path does **not** require
that full backfill and avoids paying the full ~2.71 GB mirror cost before the
first eligible deletion. Do not merge both paths together as an assumption;
decide whether to close `#1181` after the atomic path and its capacity plan
are independently proved.

The manual prune workflow requires exact main commit, production project ref,
passing exact-main CI, protected `production` environment, and an explicit
prune phrase. One run chooses one source. Its first prune run for that source
is exactly one 250-row batch; the hard maximum is 50 batches. The SQL
functions themselves also reject a limit above 250, set a three-second lock
timeout and a 20-second statement timeout, and stop at an 11 GiB **pilot**
database-size ceiling. The workflow requires the existing broker index or the
new Player age-cursor index for the selected source, and Supabase Metrics API
filesystem data, at least 6 GiB free before and 5 GiB throughout, zero
waiting locks, and less than 32 MiB **cluster-wide** WAL growth from its
initial LSN. Missing or changed metrics fail closed. It measures again after
the last batch. This 11 GiB cap cannot complete projected full mirror work and
must not be raised without fresh capacity review.

At 250 selected rows per batch, merely keeping pace with ~158,000 new rows/day
needs **more than 632 batches/day** if all new rows eventually become eligible.
Fifty-batch runs would require at least 13 runs/day. A one-batch pilot only
validates safety and measures latency; it is not a retention schedule. The
index removes fresh rows from the candidate scan, but no production batch rate
or disk/WAL cost has been measured yet. We must measure a sustained eligible
row deletion rate above arrivals before enabling a rolling retention schedule.

## Controlled rollout and stop conditions

1. Keep Supabase GitHub Integration **Deploy to production** Off. Merge alone
   does not apply this migration. Apply only exact reviewed main through
   `.github/workflows/supabase-production-release.yml`. Verify migration
   history `20261230040000`, both compact mirror triggers, both retention
   guard triggers, function ACLs, and unchanged financial switches before any
   prune invocation. Do not bundle an unreviewed migration in the same apply.
2. Run `production-replay-player-age-index.yml` in `preflight_only` and record
   the protected live available/provisioned filesystem bytes. If the reviewed
   disk, WAL, backup, lock, replication, and deposit-latency gates pass,
   separately authorize `build_index`. It uses one top-level `CREATE INDEX
CONCURRENTLY`, outside the migration runner, and monitors the 11 GiB pilot
   database ceiling, 6/5 GiB free-disk reserve, 1 GiB cluster-wide WAL, and
   waiting locks. Verify `pg_index.indisvalid` and `indisready`, index size,
   build WAL, replication lag, and deposit latency. A failed build can leave
   an invalid index and must be repaired under a new review. The Player prune
   function fails closed until the exact index exists. Verify that the
   existing broker index remains valid before its pilot.
3. Inspect a current backup/restore point and live Metrics API disk values.
   Run `production-replay-payload-prune.yml` in `preflight_only` for each
   source. Confirm zero waiting locks and that recent deposit latency and
   replication lag are normal.
4. After separate approval, run one batch for one source. Compare progress
   counts, exact compact mappings for deleted rows, claim/attempt counts,
   database size, filesystem free space, WAL, dead tuples, deposit latency,
   and replication lag. Stop on any mismatch, collision, stale metric, blocked
   lock, WAL overage, or elevated latency. Recheck before trying the other
   source.
5. Only then consider larger bounded runs. Review each run's disk and WAL
   trend; do not schedule automation or promise seven-day deletion until
   throughput and physical reclaim are proved.

Before any prune, rollback can restore the original immutable trigger
functions and remove the unused operator routines. After a prune, the compact
keys must be kept forever; any attempt to restore old payloads requires a
separate audited recovery, never a replay-key deletion.
