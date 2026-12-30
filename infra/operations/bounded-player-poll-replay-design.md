# Bounded replay storage for Player validation polls (design only)

This document is a proposed additive protocol. It creates no route, migration,
scheduled deletion, or production switch. The existing v1 route and all of its
source rows and compact fingerprints remain authoritative. It covers only the
Companion's signed Player validation `:poll`; `:submit`, assignments, results,
financial claims, execution attempts, and final-action fences are excluded.

## Why the existing poll keys cannot expire

The Companion signs an HTTP body with a random UUID request ID, a random nonce
digest, `issuedAt`, and `expiresAt`. Its HTTP request lasts at most one minute;
the SQL handler also bounds the signed request to five minutes and its assessed
time to 30 seconds. A device that still has its signing key can create a fresh
signed body with an old request ID and new timestamps. The v1 SQL function
therefore reserves three independent values for life: exact request ID, body
digest, and replay identity. The full source row or its compact fingerprint
must continue to cover each value. HTTP expiry alone cannot replace that
reservation.

Today `app.claim_telegram_player_validation_assignment` writes a permanent
HTTP replay row _before_ it determines whether there is an assignment. Most
polls return `none` and produce no Player result, but they still make a new
permanent key. Deleting their fingerprints without replacing the request
contract would silently weaken the accepted v1 uniqueness guarantee.

## Proposed v2 boundary

1. Add a separately named, signed Player-poll contract. Its canonical path or
   transcript version must distinguish it from v1; the v1 decoder and SQL
   function must continue to reject unknown fields and versions. Only a new
   Companion build may send it. Do not change the result submission contract.
2. Bind a random request ID to its issuance instant _inside the signed body_.
   For example, use a domain-separated ID with canonical UTC milliseconds and
   at least 128 bits of random data. The server and SQL independently require
   that the embedded instant equals the signed `issuedAt`, that the request is
   currently within the existing clock/expiry window, and that the certificate
   is valid. An old ID cannot be re-signed with a fresh timestamp. The signed
   body digest and replay identity include this ID and issuance time, so a
   valid duplicate of any of the three keys belongs to the same bounded
   issuance window. A new ID with a new timestamp is a new poll, not a replay.
3. Keep a separate v2 no-work reservation table with all three unique keys,
   certificate, issuance time, and no receipt or assignment payload. The
   reservation and the `none` decision must commit in one transaction under
   the existing Player lane serialization. A duplicate is rejected before
   querying or claiming new work, including when work appeared after the
   original no-work response. A missing table partition or capacity guard
   fails closed. Keep an exact per-row mapping; do not use a lossy Bloom filter.
4. Retain a **permanent** reservation and audit record for every v2 poll that
   returns or claims an assignment, signs a result, expires or supersedes an
   assignment, or has another durable side effect. The v2 no-work table must
   never acquire a foreign key or be used as the only evidence of such an
   action. The SQL decision about no-work versus durable work must occur under
   the same lock as the reservation and assignment action; an API-only
   prediction is insufficient.
5. Preserve cross-version uniqueness. Every v2 acceptance checks v1 source
   rows and compact fingerprints as well as the v2 reservation, under a lock
   that serializes these admissions. The v1 poll and submit SQL functions must
   reject the reserved v2 ID namespace after the new contract exists. This
   prevents a legacy route from accepting a key whose bounded reservation has
   expired. Historical v1 rows/fingerprints remain permanent. The v2 path
   must also fail closed on a digest collision or mismatched binding.
6. Partition the no-work reservation by _signed issuance time_ and keep enough
   partitions to cover seven complete days plus the maximum signed lifetime,
   clock skew, replication lag, and one partition boundary. Retention must
   verify that no partition contains work or audit references before a
   narrowly authorized drop. A short lock timeout skips a busy drop and
   alerts; it must not block deposit traffic. Provision future partitions
   ahead of time and alert before the last available partition. Partition
   deletion is operationally separate from the source-payload pilot.

Daily partitions would make the normal physical footprint bounded to roughly
eight to nine days of v2 no-work reservations. The exact partition count and
size require measured arrivals and WAL; these are estimates, not a release
authorization. V1 history stays fixed after all old Companions stop sending
v1 polls. Its existing payload sweep can then finish without adding another
permanent v1 key for each new no-work poll.

## Rollout and rollback

1. Keep v1 live. Add v2 parsers, a distinct route, private tables/functions,
   exact grants, and disposable SQL tests with the v2 route disabled. Check
   production migration history before deployment. No v2 contract may bypass
   the current certificate and signature checks.
2. Deploy the server before the Companion. Run a local signed v2 poll through
   a no-work response, a work-bearing response, and a lost-response replay.
   Check that each response has exactly one reservation in the correct class.
3. Opt in one Companion only. Measure poll latency, duplicate rejection,
   assignments, partition growth, WAL, locks, and Player validation results.
   Retain v1 fallback during the compatibility window. Never route a v2 poll
   to the v1 SQL function simply to get a response; that would continue
   permanent no-work key growth.
4. After all Companions use v2 and v1 traffic has ceased for the chosen
   observation window, deny new v1 Player polls. Keep every historical v1 key.
   Activate partition retirement only after expiry and no-work invariants are
   proven. Rollback disables new v2 admission and retirement first, then
   restores the v1 client route while preserving all already committed keys.

The `:submit` path and all money-bearing protocols need their own review.
This design alone cannot make the whole database bounded: routine TeleBirr
broker no-work leases also create permanent fingerprints and require a
separate versioned treatment. Financial one-use claims remain permanent.

## Required negative tests before activation

- Old v2 signed body replayed before expiry after new work appears: reject,
  without an assignment action.
- Old v2 ID with a fresh signed `issuedAt`, expiry, and nonce: reject before
  state change, even after the old no-work partition has been retired.
- Old signed timestamp with a new random v2 ID: reject after expiry.
- V1 poll or submit with a reserved v2 ID: reject; V2 with a historical v1
  request ID, body digest, or replay identity: reject.
- Concurrent same-ID polls and a concurrent new Player request: at most one
  poll admission; no assignment disappears or is claimed twice.
- Work-bearing v2 poll cannot be selected for partition deletion, including
  when its response was lost or the assignment later expired.
- Missing/invalid future partition, mismatch, digest-prefix collision,
  delayed replication, and lock timeout: stop without deleting keys or
  performing a second action.

Only after these tests, live parity, and measured bounded partition turnover
should any new v2 no-work replay key be allowed to expire. The existing seven-
day source-payload sweep and permanent financial ledger remain independent.
