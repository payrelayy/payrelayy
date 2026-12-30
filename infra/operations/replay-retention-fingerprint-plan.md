# Replay retention fingerprint plan

This release prepares permanent, fail-closed replay fingerprints. It does
**not** remove full replay rows or change financial switches. A separate,
reviewed retention release is required before any source or mirror row can be
deleted.

## Safety invariant

Every accepted routine TeleBirr broker request reserves four independent
values: its exact command UUID, HTTP replay identity, HTTP body digest, and
command digest. Every accepted Player validation HTTP request reserves three:
its exact text request ID, HTTP replay identity, and HTTP body digest. A
duplicate of **any one** value must fail before the broker changes a lease,
fence, dispatch record, or other state, and before Player validation changes
an assignment or result. Current full replay rows still return the same
idempotent result where the protocol permits it.

The three broker and two Player SHA-256 values are represented by their first
128 bits as PostgreSQL UUIDs in new private tables. A repeated full digest
always has the same prefix and is rejected. A distinct digest with the same
128-bit prefix is also rejected, so collisions cause an availability failure,
never replay acceptance. For five separate digest indexes with about five
million independently distributed values each, the birthday-bound chance of
at least one accidental prefix collision is on the order of 10^-25. The
probability is tiny but not zero. A deliberate forced-prefix collision must
also fail closed in tests. The exact request IDs remain untruncated.

The existing phase-1 full SHA-256 mirrors remain enabled. New compact
fingerprint mirrors run alongside them. This preserves old behavior while the
historical backfill is prepared and tested. The new SQL handler checks the
compact fingerprints only after the existing full-row replay check; old full
records therefore retain their idempotent response behavior.

## Capacity evidence and limits

On December 30, production estimated 5.15 million broker and 4.95 million
Player HTTP replay rows, with database usage near 10.5 GB on about 18 GB of
provisioned disk. The small live phase-1 full mirrors measured 0.65–0.72 KB
per row including index page overhead. A disposable PostgreSQL 17 sample with
100,000 rows per source gave these larger-scale measurements:

| Representation                           | Broker bytes/row | Player bytes/row | Projected total |
| ---------------------------------------- | ---------------: | ---------------: | --------------: |
| Full 256-bit keys and metadata           |              465 |              440 |         4.57 GB |
| Full 256-bit keys, no metadata           |              432 |              369 |         4.05 GB |
| 128-bit UUID prefixes, exact request IDs |              267 |              269 |         2.71 GB |

The 128-bit sample generated about 93 MB of WAL for 200,000 inserts, roughly
465 bytes per source row. Full historical backfill could generate about 4.7
GB of WAL cumulatively. WAL recycling, replica lag, bloat, and production
index fill can change the actual peak. A migration alone starts no sweep.
Any later operator-driven backfill must use small committed batches, a hard
database-size ceiling, a per-run WAL-growth budget, lock checks, and a human
dashboard disk/replication preflight. Stop at capacity pressure even if the
cursor has not reached the end.

## Release sequence

1. Install the private fingerprint tables, live insert mirrors, and in-place
   SQL handler checks. Verify exact function ownership, grants, and source
   hashes. Observe routine broker and Player validation health. Existing full
   rows and phase-1 mirrors stay in place.
2. Backfill old fingerprints through a separate, explicitly dispatched,
   serialized batch operation. On every batch, compare all seven values with
   their source rows and leave the cursor unchanged on a conflict. Monitor
   actual table/index growth, WAL, free disk, replication, lock waits, and
   deposit latency between runs. Do not presume a full sweep fits.
3. Only when every historic source row has an exact compact reservation, all
   duplicate/failure tests pass, and disk reclaim has its own maintenance
   plan, consider a new seven-day retention release. The source tables and
   phase-1 mirrors currently prohibit UPDATE/DELETE; those guards may only be
   narrowed for an operator-only, aged, tombstone-verified batch. Keep
   foreign-key-bound broker rows and all payment claims, execution attempts,
   fences, reconciliation, and Player results permanently.

The first source deletion is a rollback boundary. After it, reverting to an
older handler that lacks the fingerprint check would be unsafe. Retain the
fingerprint-aware handler until an independently reviewed rollback is proven.

## Physical storage after deletion

Deleting old tuples makes pages reusable but does not promise an immediate
drop in provisioned disk. Production reports `pg_repack` 1.5.2 available but
not installed. [Supabase's pg_repack guide](https://supabase.com/docs/guides/database/extensions/pg_repack)
and [pg_repack's details](https://www.pgxn.org/dist/pg_repack/doc/pg_repack.html)
describe an online rebuild with brief exclusive locks at setup and swap, and
a conservative free-space requirement of about twice the table and indexes.
Its copy contains rows still present after pruning, so actual copy size may be
smaller than the old physical relation, but that is not a capacity guarantee.
The present broker relation is about 6.1 GB; planning from its current size
would call for about 12.2 GB extra, above nominal free disk. No production
repack is authorized by this plan. A future maintenance proposal must measure
retained live rows, index sizes, actual dashboard free disk, WAL/replication
headroom, and lock impact after any prune. It must use `--no-kill-backend` to
avoid terminating financial sessions on lock contention.
