# Replay payload retention proof (disabled)

This draft defines the **smallest safe first prune scope** for replay payloads
older than seven days. It adds disposable database tests only. There is no
production delete function, migration, workflow dispatch, schedule, or trigger
bypass in this change. Do not delete production replay rows from this draft.

## Why a simple age delete is unsafe

The routine broker source has four independent unique replay keys: exact
`request_id`, HTTP replay identity, HTTP body digest, and command digest. The
Player HTTP source has three: replay identity, exact `request_id`, and HTTP body
digest. A stale request can be re-signed with fresh timestamps, so signature
expiry alone does not replace a permanent reservation for each key. The
compact fingerprint tables introduced in `20261230020000` preserve these
reservations after a source payload is removed. Their 128-bit digest prefixes
fail closed on a collision, at the cost of an extremely small false-positive
rejection risk. These keys must never be pruned.

The broker source is also referenced by dispatch evidence, modal
confirmations, and runtime pauses. Its `lease` result may contain a bound
financial job even without a foreign key. Deleting those rows would discard
audit evidence. The Player `:submit` HTTP row is part of the signed result
trail and is excluded. Financial claims, execution attempts, result rows,
receiver versions, and phase-1 replay mirrors are outside this first prune
scope.

## First eligible population

| Source         | Old payload eligible only when                                                                                                                                                                    | Always retained                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Routine broker | `completed_at` is older than seven days; operation is `lease`; `result_body` is JSON `null`; no dispatch, modal confirmation, or runtime pause references it; all four compact keys match exactly | Every other broker row, all referenced rows, all keys      |
| Player HTTP    | `received_at` is older than seven days; canonical path is `:poll`; all three compact keys match exactly                                                                                           | Every `:submit` row, all results and assignments, all keys |

Read-only 0.1% page samples on December 30 found 4,613 old broker no-work
leases and 10 old broker leases with non-null results; a separate old Player
HTTP sample contained only `:poll` rows. These are workload hints, not exact
counts or a reason to broaden the predicate. The production broker source has
three foreign keys pointing into it. Broker already has a partial
`(certificate_id, completed_at DESC)` lease index, which can support a bounded
age cursor by walking the three current certificates. Player has no age
index; a partial `(received_at)` B-tree with a request-ID cursor tie-breaker
would require a separate reviewed `CREATE INDEX CONCURRENTLY` with live
disk/WAL and latency gates.
This design does not build that index or authorize a sweep.

Other replay payload tables remain outside this first scope. In particular,
the Companion HTTP poll replay table supplies Owner connection last-seen
status, and the private device command replay table retains responses for
idempotent claims. They need separate summary, one-use, and key-preservation
proofs before any deletion.

For **each** candidate, require an exact compact mapping before deletion,
not just a fingerprint row count or a global backfill-complete flag. A missing
key, mismatched digest prefix, duplicate, or ambiguous mapping must stop the
batch without deleting that candidate. Keep all fingerprints permanently.
The future SQL must also recheck the age, no-work result, and foreign keys
under the same transaction and row locks as the deletion. The current
immutable triggers prohibit deletion, so a later reviewed migration must
create a narrowly authorized retention path; disabling triggers in a live
session is not an operator procedure.

## Atomic mirror plus prune alternative (not approved)

The invariant for every accepted request is **an original source row with all
of its unique indexes, or an exact permanent compact row reserving every
independent identity**. A future bounded transaction could lock an eligible
old source row, insert or verify all of its compact keys, and delete that
source row before committing. A mismatch or 128-bit prefix collision must
roll back the whole batch. Newly accepted requests already insert their
compact row through an `AFTER INSERT` trigger in the same transaction. Thus
an atomic path could prune eligible old rows **without a full-history compact
backfill first**, because every unselected row remains protected by the
original source indexes. It would not permit a free-standing age delete.

The disposable test races a real broker SQL handler, with a new request ID
and reused HTTP replay identity, against this uncommitted mirror and delete.
The handler waits on the old row lock, then rejects after commit; no payment
claim or execution attempt persists. The existing sequential tests also try
all four broker keys and the Player poll replay after deletion. This proves
the narrow simulated transaction, not a production cleanup implementation.
The future function still needs independent review of privileges, lock order,
source-row predicates, and cursor progress. A cursor must not permanently
skip locked rows. No atomic prune routine is included here.

Use fixed 250-row maximum batches, an operator-only invocation, 3-second lock
and 20-second statement timeouts, and at most 50 batches per manual run. The
first run should be a **preflight-only** check followed by a small measured
pilot, with no schedule. Before every batch, require fresh writable-filesystem
metrics, at least 6 GiB free before the run and 5 GiB during it, no waiting
locks, and a 32 MiB cluster-wide WAL budget for the whole run. Stop at the
current 11 GiB **pilot** database-size checkpoint; it is not a completion
target. Measure per-batch WAL, latency, dead tuples, relation and index size,
then decide whether a larger cap is safe. These are proposed gates, not an
implemented workflow or authorization to run one.

A bounded age cursor should use the broker's existing per-certificate lease
index and a separately reviewed Player partial age index. The sweep must fix
an age cutoff and restart from the beginning after reaching the end: rows
that age or are inserted behind the cursor can be seen in the next sweep. A
lock conflict must stop before advancing the cursor. The 11 GiB database-size
limit is a first pilot checkpoint, not a permanent retention capacity cap.
Throughput eventually needs to exceed the measured ~158,000 new rows/day
across both tables; a 250-row batch requires more than 632 combined batches
per day merely to keep pace. The pilot run of at most 12,500 scanned rows is
for measurement, not a steady-state retention schedule. The eligible fraction
and exact daily volume must be measured before setting a production cadence.

It also does not eliminate the permanent compact-key cost: the measured
history projects to about 2.71 GB of compact tables and indexes. PostgreSQL
can reuse deleted heap pages, but physical database files and provisioned
storage will not necessarily shrink. The current 11 GiB pilot checkpoint and
filesystem reserve may still stop the sweep before completion.

Phase-1 full SHA-256 mirrors also grow with every new request. The small live
tables measured about 0.65–0.72 KB per row including indexes; at roughly
158,000 combined new rows/day, keeping them forever would add on the order of
100 MB/day before index growth or bloat. A separate reviewed migration should
retire those live triggers and full-key mirrors only after every phase-1 row
is accounted for in the original source or the compact table, and the real
handlers are proved to rely on the compact keys. The current SQL handlers do
not read the phase-1 mirrors; they read original source rows and the phase-2
compact tables. Phase-1-only rows still have their immutable source row. An
atomic prune would insert their compact row before deleting that source. This
draft neither drops nor deletes a phase-1 mirror.

## Proof and release gates

The disposable SQL tests simulate deletion only after a fully covered,
no-work row has been selected. They then send the old broker identifiers
through the real broker SQL handler. All four independent replay keys reject
before another execution attempt or payment claim can be created. A Player
`:poll` replay is likewise refused after its source row is removed. The test
also checks that non-null broker results, non-lease commands, FK-linked rows,
Player `:submit`, and missing-key rows are excluded from eligibility.

This is a design proof, not authorization to prune. A production release
needs all of the following in a separate review:

The production Supabase GitHub Integration's **Deploy to production** setting
was found On during the compact migration release and has since been turned
Off. Merging a migration PR must not be treated as deployment. Future schema
changes use the exact-main, guarded
`.github/workflows/supabase-production-release.yml`, followed by a read-only
live schema and trigger check before any operator batch.

1. The compact live mirrors are deployed; **either** both historical backfill
   cursors reached completion with exact-key checks,
   **or** a separately reviewed atomic mirror-plus-prune function proves the
   source-or-compact invariant for every selected row in the same transaction.
   Both compact live triggers must still be enabled. No independent bulk
   deletion may run against incompletely covered history.
2. An independently reviewed, narrow SQL delete path with 250-row maximum,
   operator-only access, row-lock serialization without permanently skipping
   locked cursor rows, and post-delete key and claim invariants. It must never
   touch a non-null broker lease, a financial/audit row, or a permanent key.
3. A fresh production capacity and WAL preflight, backup/restore readiness,
   a small pilot, measured deposit latency, and a rate plan exceeding ongoing
   growth without adding lock waits. The current 11 GiB backfill ceiling is
   only a pilot checkpoint; it prevents the projected full 2.71 GB compact
   history from completing on the measured 10.49 GB database. Do not raise it
   or start deletion without a separate disk review.
4. A physical reclaim plan. Ordinary `DELETE`/`VACUUM` makes pages reusable
   but does not reliably reduce provisioned disk. `pg_repack` is available
   but not installed; its temporary copy, indexes, lock window, and WAL need
   measured headroom. No live repack or `VACUUM FULL` is part of this draft.

If any gate is missing, retain the full source rows and continue accepting
replays through the current fail-closed handlers.
