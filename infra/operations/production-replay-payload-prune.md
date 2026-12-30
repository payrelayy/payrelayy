# Production replay payload prune pilot

This is an operator runbook for a guarded pilot. The
`20261230040000` migration installs two bounded functions and replaces only
the immutability triggers on the two replay source tables. It does not delete
anything on migration apply. The workflow is manual, defaults to read-only
preflight, and has no schedule. Run the capacity preflight, verify current
disk/WAL headroom, deposit latency, and backup/restore readiness before the
first bounded production batch.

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
Player requires a new valid partial `(received_at)` B-tree. The exact cursor
still uses unique `request_id` to break timestamp ties. The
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
throughput is measured above the new-row rate. The Player index build has its
own guarded workflow and must pass its live capacity gate.

## Capacity and run envelope

The production database was about 10.5 GB when compact mirrors were enabled;
the provisioned disk was about 18 GB. The Owner approved a 24 GB gp3 disk on
December 30. When applied through the guarded production release, migration
`20261230112806` raises the two operator prune function checkpoints from
11 GiB to 14 GiB (15,032,385,536 bytes). These observations are not a
current capacity authorization: every run still needs fresh measured free
space and WAL. Full compact history was projected at ~2.71 GB. Migration
`20261230050000` stopped new writes to the phase-1 full SHA mirrors, but new
compact fingerprints still grow at roughly 37–45 MB/day at the sampled
~140,000–158,000 new replay rows/day. Pruning full payloads may free reusable heap
pages, but ordinary `DELETE` and `VACUUM` do not reliably reduce physical or
billed disk. Supabase's `pg_repack` guidance calls for free disk about twice
the target table plus indexes. At today's sizes that is roughly 12.9 GB for
the 6.45 GB broker relation or 6.3 GB for the 3.15 GB Player relation, before
concurrent growth and replay fingerprints. Those are not presently proven to
fit. Repacking must use measured post-prune relation/live-row sizes, peak
space, lock, WAL, replica-lag, and off-peak deposit-latency gates in a separate
maintenance plan. No repack or `VACUUM FULL` is part of this workflow.
The phase-1 full SHA mirror insert triggers were retired by migration
`20261230050000` after proving every old and live independent key remains
protected by a source or compact row. Existing full-key rows remain immutable.

An existing 5.2-million-row broker partial `(certificate_id, completed_at)`
index occupies about 379 MB and is reused without another broker index. The
Player `(received_at)` index has no direct equivalent. A PostgreSQL 17
disposable load of one million Player-like rows built the partial timestamp
index at 22,487,040 bytes with 20,338,928 bytes of WAL, versus 67,403,776
and 61,237,136 bytes for `(received_at, request_id)`. The timestamp-only
index served the exact cursor through incremental sort in 0.325 ms for 250
old rows locally, versus 0.238 ms for the composite. Production `pg_stats`
reports near-unique `received_at` values and heap correlation 1.0. Linear
extrapolation to roughly five million rows is about 112 MB of index and
102 MB of build WAL, before production bloat and concurrent writes. A large
equal-timestamp group could make incremental sort slower; the 20-second SQL
batch timeout must fail closed without advancing the cursor.
The live filesystem available bytes are not exposed by the read-only
connector and must be measured by the protected [Supabase disk-utilization API](https://supabase.com/docs/reference/api/v1-get-disk-utilization) preflight. Its `config/disk/util` endpoint needs `Disk config: Read only` permission (`infra_disk_config_read`) and returns the filesystem size, available bytes, and timestamp together. Measurements older than five minutes fail closed. A BRIN
alternative would need its own bounded, tie-safe lookup proof before use.
The two replay retention workflows use a dedicated protected
`SUPABASE_DISK_READ_TOKEN` with that read permission. A missing token or a 403
stops the workflow before any index or pruning operation; the general
`SUPABASE_ACCESS_TOKEN` and database credentials retain their separate uses.
Read-only preflight reports the measured bytes and whether the six GiB reserve
is met even if it is below the reserve; build and prune modes still fail closed
below their required free-space limits.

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
timeout and a 20-second statement timeout, and stop at a 14 GiB
**capacity checkpoint**. The workflow requires the existing broker index or the
new Player age-cursor index for the selected source, and Supabase disk-utilization API
filesystem data, at least 6 GiB free before and 5 GiB throughout, zero
waiting locks, and less than 32 MiB **cluster-wide** WAL growth from its
initial LSN. Missing or changed metrics fail closed. It measures again after
the last batch. Both workflows record the seven financial-switch fingerprint,
zero-waiting-lock check, and the count and p95 elapsed seconds for up to 200
recent completed Telegram media-intake jobs before and after. That media metric
is a narrow latency proxy and does not represent all deposit or external-credit
latency; inspect the live deposit dashboard and logs as well. The prune
workflow also reports its slowest SQL batch. The 14 GiB checkpoint and
filesystem reserves may still stop cleanup before the backlog is cleared.
It is not a steady-state capacity policy.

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
   the protected live available/provisioned filesystem bytes. If the exact
   index is already valid and ready, skip `build_index`. If it is missing,
   use `build_index` only after the disk, WAL, backup, lock, replication, and
   deposit-latency gates pass. It uses one top-level
   `CREATE INDEX CONCURRENTLY`, outside the migration runner, and monitors the 14 GiB database
   checkpoint, 6/5 GiB free-disk reserve, 1 GiB cluster-wide WAL, and
   waiting locks. Verify `pg_index.indisvalid` and `indisready`, index size,
   build WAL, replication lag, and deposit latency. A failed build can leave
   an invalid index and must be repaired under a new review. The Player prune
   function fails closed until the exact index exists. Verify that the
   existing broker index remains valid before its pilot.
3. Inspect a current backup/restore point and live disk-utilization API values.
   Run `production-replay-payload-prune.yml` in `preflight_only` for each
   source. Confirm zero waiting locks and that recent deposit latency and
   replication lag are normal.
4. Run one batch for one source. Compare progress
   counts, exact compact mappings for deleted rows, claim/attempt counts,
   database size, filesystem free space, WAL, dead tuples, deposit latency,
   and replication lag. Stop on any mismatch, collision, stale metric, blocked
   lock, WAL overage, or elevated latency. Recheck before trying the other
   source.
5. Only then consider larger bounded runs. Review each run's disk and WAL
   trend; do not schedule automation or promise seven-day deletion until
   throughput and physical reclaim are proved.

## Prepared dispatch logic (no schedule)

`schedule-replay-payload-prune.mjs` prepares a fail-closed GitHub dispatch
for a future recurring workflow. There is **no scheduled workflow file or cron
trigger in this proposal**; merging this preparation would create zero
scheduled runs and no production prune. Its checked-in policy has
`enabled: false`, and the module additionally requires the exact repository
variable `REPLAY_RETENTION_SCHEDULE_ENABLED=true` before it can plan a
dispatch. Do not turn either on as part of the pilot. The existing manual
workflow and its production environment, exact-main CI gate, one-source limit,
disk/WAL/lock checks, and atomic database functions remain the only execution
path. The module contains the fixed production project/ref, exact main SHA,
and prune confirmation phrase needed to dispatch that workflow. If main
advances before a future dispatched workflow starts, the manual workflow
rejects the mismatched SHA. A denied GitHub API read, a non-204 dispatch, or
an existing queued, running, requested, pending, or approval-waiting prune
fails or skips before creating a new request.

The manual workflow now puts its validated mode, source, and batch limit in
the GitHub run name. The dormant dispatcher refuses to send another run unless
**both** sources have a typed, successful prune run created and completed within
the last two hours on the exact reviewed main commit. A new main commit needs fresh
manual source seeds. An older generic run name, including the pilots before
this change, cannot seed that gate: GitHub's completed-run API does not expose dispatch
inputs, so it cannot distinguish an old prune from a read-only preflight.
Re-running a weeks-old successful workflow cannot make it a fresh source seed.
The latest typed prune for either source must be successful, and any failed,
cancelled, timed-out, or otherwise non-successful workflow completed after
the older of those two successful source runs opens the circuit. A later
successful preflight cannot clear a failed prune. After investigating a
failure, an operator must complete a new guarded manual prune for each source
to re-establish the two-source healthy window. An API error, malformed or
incomplete history, or stale source run also stops dispatch. The dispatcher
searches 68 UTC creation days in 17 disjoint four-day buckets. GitHub permits
[re-runs for 30 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
and caps a workflow run at [35 days including approval time](https://docs.github.com/en/actions/reference/limits).
Its docs do not establish whether re-running resets that 35-day clock, so
the window covers 30 plus 35 days with a calendar-day margin.
A run created weeks before the source seeds but completed later is therefore
included in the failure check. A successful old re-run cannot seed dispatch.
Each bucket search is paginated and checked for complete counts, unique IDs,
matching creation dates, and expected workflow identity. GitHub caps filtered
searches at [1,000 results](https://docs.github.com/en/rest/actions/workflow-runs);
this code stops at 801 runs in one four-day bucket to leave room for its API budget.
The current bucket's first page is read again after the final active-run check
to catch a new run that started and completed during the scan. A scan lasting
over five minutes or crossing UTC midnight stops. A scheduled dispatch carries
`history_gate=serialized`; the protected prune job repeats the entire outcome
scan **after entering** the `supabase-production-release` concurrency group and
immediately before its first database write. It requires its own exact active
run ID, title, SHA, and first attempt, and refuses another active run. Thus a
failed or re-run predecessor completed while this run waited cannot be hidden
by the earlier dispatcher snapshot. A scheduled workflow rerun cannot delete;
an operator must investigate and use a new reviewed run. Manual one-batch seed
runs retain `history_gate=none` so the circuit can be reset after investigation;
their production environment, explicit phrase, capacity guards, and durable
progress checks still apply. The in-run guarantee depends on every version of
this prune workflow retaining its original `supabase-production-release`
concurrency group; remove that group only under a separate safety review.

At two proposed dispatches/hour, the dispatcher and serialized job together
make at most 568 GitHub history/active reads/hour, before other repository
usage, below
the usual [1,000/hour `GITHUB_TOKEN` limit](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
Rate limits and a burst above 200 daily runs still stop or constrain
activation. The manual workflow independently checks
the protected before/after source counters against every confirmed batch and
fails if another operator, stale read, or unreported deletion changes them.
An empty eligible sweep is valid only when its durable sweep count advances.

The module has proposed source routing for minute 7 (broker) and minute 37
(Player) of each hour, but **no workflow invokes it**. The checked-in policy
allows one 250-row batch per proposed dispatch. Even if a future schedule
used both slots, the theoretical maximum would be only 12,000 selected
rows/day combined, far below the earlier ~158,000 new replay rows/day sample
if all new rows become eligible. This is a reviewable starting bound, **not**
a seven-day deletion service. A later activation PR must add a separate
workflow, preserve the manual production-release concurrency group for actual
prunes, and explicitly review the GitHub Actions write permission used for
dispatch. GitHub scheduled runs can be delayed or dropped under load, and
public-repository schedules can disable after 60 days without activity. A
successful wrapper dispatch would mean only that GitHub accepted a request,
not that the prune ran or deleted rows.

## Future one-hour canary and activation gate

Keep the schedule absent, the checked-in policy disabled, and the repository
opt-in variable unset until a separately reviewed activation. The two
successful 10-batch pilots on December 30 each removed 2,500 eligible rows
in about 70 seconds end to end; cluster WAL growth observed around the runs
was about 16–17 MiB each, including unrelated writes. They do not establish
steady-state latency, autovacuum capacity, seven-day retention, or physical
page reuse. A later 50-batch broker pilot stopped at the 32 MiB cluster-wide
WAL limit after durable broker progress advanced by 10,750 rows; do not
schedule 50-batch runs. A separate 25-batch Player pilot completed with
durable progress advancing by 6,250 rows. Neither run proves that 25 batches
per source is sustainable under repeated live load. The failed broker run
must be investigated and followed by fresh successful manual source seeds
before any future schedule can pass its circuit breaker.
At the following read-only check, the broker and Player source
tables still occupied about 6.48 and 3.28 GB. Their estimated dead rows were
about 5,500 and 5,100, and their last autovacuums were on December 29. Review
autovacuum behavior separately before sustained deletion; do not tune it from
these small pilots alone.

For a future supervised first hour, confirm each four-day UTC bucket is below
the 800-run cap and the GitHub API budget is healthy, then recheck backup/restore readiness, exact
filesystem free space, database size, replica lag, WAL, locks, and broader
deposit and credit latency. Seed the circuit breaker with a fresh, guarded
successful one-batch manual prune for **each** source using the typed workflow.
Then use at most one 250-row batch per proposed slot for one hour: one
broker and one Player run, at most 500 selected rows total. Keep the
6 GiB preflight and 5 GiB in-run disk reserves, 14 GiB database checkpoint,
32 MiB WAL per run, and unchanged financial switches. Stop after the first
failed, cancelled, or missing run, no durable progress despite an eligible
backlog, increased lock or replica lag, unexpected autovacuum pressure,
shrinking free space, or degraded deposit or credit latency. Compare the
protected before/after snapshots and inspect every downstream prune outcome;
the dispatch job's success alone proves nothing about deletion.

At the dormant scheduler maximum of 25 batches in both hourly slots, the theoretical
maximum is 300,000 selected rows/day, or 150,000 per source. This is a
**temporary catch-up ceiling**, not a recommended continuous schedule. It
would consume substantial GitHub-hosted runner time and WAL even if the
read-only idle probes reduce new replay writes. Linear extrapolation from the
70-second/10-batch pilots alone suggests about 140 runner minutes/day for
the batch work at 25 batches twice/hour, before setup, both GitHub history
scans, retries, or interruptions; this is a planning estimate, not a measured
production duration or bill. Compare multiple
days of source arrivals and durable deletions, filesystem headroom, dead tuples and vacuum,
replication, customer latency, and runner-minute cost first. After a complete
backlog sweep, propose a separately reviewed lower-frequency steady-state
schedule sized to measured daily source arrivals and seven-day age, such as
one bounded run per source per day only if its observed capacity is sufficient.
The present two-hour freshness gate would need a reviewed change for a daily
schedule, and a missed or failed run must stop deletion until investigated.
Turn on the daily monitor's
`expected_active` no-progress alert only with a separately reviewed rolling
schedule and source-specific durable progress evidence. Ordinary deletes may
reuse pages without reducing the physical or billed disk size.

Before considering an activation change, measure the eligible arrivals and
delete rate separately for broker and Player over multiple representative
days. Record the durable per-source `sweep_cutoff`, cursor, `deleted_rows`,
`completed_sweeps`, and oldest eligible age alongside exact disk free bytes,
`pg_database_size`, source/index size, dead tuples, autovacuum, cluster WAL,
replica lag, waiting locks, and deposit latency. The current 15-minute media
sample is too sparse to establish a latency baseline on its own. Prove a full
first and subsequent sweep for both sources, sustained deletion above arrival,
an acceptable catch-up period, and a physical page-reuse or reclaim plan.
For an initial rate comparison, capture two results from the reviewed
`infra/sql/production-replay-retention-telemetry.sql` after the v0.1.85
idle-probe cutover, preferably at least three representative days apart.
An authorized operator can run that **whole SQL file**, including its
`BEGIN READ ONLY`, through the Supabase `execute_sql` connector for the exact
production project. The connector returns one `json_build_object` value.
Check that the returned `session_user` is `postgres`,
`transaction_read_only` is `on`, and both expected source rows and their
payload, fingerprint, and progress tables are present. Save only these
returned fields in a private user-profile directory **outside this public
repository**: `observed_at`, `session_user`, `transaction_read_only`,
`database_stats_reset`, and, for each source, `source_name`, `payload_exists`,
`fingerprint_exists`, `progress_exists`,
`rows_inserted_since_stats_reset`, `rows_deleted_since_stats_reset`, and
`deleted_rows`. Preserve the returned provenance values exactly; do not
invent a read-only marker or copy customer/payment data. The database
password is not needed for this connector path. Repeat the same capture
later, then run locally:

```text
node infra/operations/estimate-replay-retention-capacity.mjs PRIVATE_DIR/earlier.json PRIVATE_DIR/later.json
```

Keep both snapshots private and do not attach them to a GitHub run, issue, or
commit. The existing daily monitor remains read-only and does not publish a
rate artifact.
The calculator rejects changed database statistics-reset values and backward
counters. It reports sampled all-source insert rates, durable prune progress,
and the hypothetical capacity of the checked-in hourly batch policy. Some
source inserts are never prune-eligible. A single-table statistics reset may
invalidate a rate difference without changing the database reset timestamp,
even when the later counter is higher. Cross-check independent observations;
this comparison alone cannot authorize a schedule. The calculator does not
count the exact eligible backlog, assess disk/WAL/latency, schedule a run, or
authorize deletion. If the database reports no statistics-reset timestamp,
matching null values and monotonic counters are required, but they do not
prove continuity.
This rate estimate does not establish a lower storage bill. As described in
the [capacity envelope](#capacity-and-run-envelope), row deletion and regular
[PostgreSQL vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html)
usually make pages reusable within the table; they do not guarantee a smaller
provisioned disk or an immediate bill reduction. Measure page reuse and plan
any physical rebuild or disk right-sizing under a separate capacity and
live-traffic review. This calculator performs neither operation.
Set a separate failure and no-progress alert before activation; a completed
dispatch job does not monitor the downstream workflow. Keep the 32 MiB
cluster-wide WAL/run and the revised 14 GiB SQL-plus-workflow checkpoint until a
separately reviewed capacity change. Ordinary `DELETE` and `VACUUM` do not
promise to reduce provisioned disk, and current default autovacuum thresholds
can leave substantial dead tuples before cleanup. Any later cap increase
requires measured free space, backup/restore and replica-lag checks, and
database function migration review; changing only the workflow limit cannot
raise the SQL function's 14 GiB stop.

The December 30 database was about 10.70 GB, and the two old source tables
accounted for about 9.76 GB. Mirroring every eligible old row can add up to
roughly 2.71 GB of compact, permanent replay keys. Ordinary `DELETE` may
leave the source tables' physical allocation unchanged until PostgreSQL reuses
those pages; the 14 GiB checkpoint could therefore stop a full backlog sweep
before it finishes. Measure actual table/index reuse and filesystem reserve
during bounded deletion. If it does not reclaim enough room, plan a separately
reviewed physical table/index rebuild or migration with backup, replica,
lock, and temporary-space checks. Do not raise the checkpoint solely from
theoretical deleted-row counts.

Before activation, privately verify current filesystem free bytes, storage
quota, billing and spend-cap eligibility, and projected WAL and table growth.
Treat any unresolved capacity or service-restriction alert as a stop. Do not
activate recurring deletion or raise its caps until a protected read-only
preflight and the Owner's capacity decision establish operating headroom.

The closed full-history fingerprint backfill draft (#1181) was superseded by
this atomic mirror-plus-delete path: a live row retains its immutable source
replay key, and an eligible row is covered by its permanent compact key in the
same transaction before deletion. The live insert mirrors cover new rows. No
production full-history backfill from that draft was run. Do not revive or
merge it into a retention rollout without a new capacity and route review.

## Index-build failure recovery

If `CREATE INDEX CONCURRENTLY` fails, stop. The build can leave an index with
the expected name but `pg_index.indisvalid=false`; both workflows refuse it.
Inspect `pg_index` and `pg_class` to confirm the named index belongs to
`app.telegram_player_validation_http_replays`, that it is invalid, that no
index build remains in `pg_stat_progress_create_index`, and that capacity and
deposit latency have recovered. In a separately logged protected postgres
session, outside any transaction, run exactly:

```sql
DROP INDEX CONCURRENTLY app.telegram_player_validation_poll_retention_age_request_idx;
```

Never drop a valid index through this recovery path. Re-run the read-only
preflight before another build. The workflow never drops an index itself.

Before any prune, rollback can restore the original immutable trigger
functions and remove the unused operator routines. After a prune, the compact
keys must be kept forever; any attempt to restore old payloads requires a
separate audited recovery, never a replay-key deletion.

## Phase-1 full-key mirror retirement

Migration `20261230050000` disables only the two phase-1 full-SHA mirror insert
triggers after checking the fingerprint-aware handlers, enabled fingerprint and
source guards, and exact coverage of every historic full key by its source row
or permanent fingerprint. It retains both full-key tables, their existing
rows, their immutable and no-truncate guards, the fingerprint mirrors, and the
atomic prune procedures. Applying the migration does not prune any payload.
The short lock timeout makes the trigger change fail closed under write
contention. Financial switches and application routes do not change.

If the phase-1 mirrors must resume for future inserts, re-enable those two
triggers in a separately reviewed migration. That cannot create full-key rows
for requests accepted while the triggers were disabled. The fingerprint
tables remain the permanent replay authority for those requests and for
pruned payloads. Never restore a pre-fingerprint SQL handler after a payload
prune; it would lack the permanent-key check. This retirement reduces future
mirror growth, but it does not shrink existing tables or establish a seven-day
rolling deletion schedule.
