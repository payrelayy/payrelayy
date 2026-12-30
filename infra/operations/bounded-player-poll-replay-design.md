# Bounded replay storage for Player validation idle probes (review draft)

This branch includes a default-off client path, a distinct server route, and
`infra/sql/draft-player-validation-idle-probe-v2.sql` for isolated review.
The SQL file is not a migration and has no bridge grant or retention schedule.
It must not be applied to production as written. The existing v1 route and
all its source rows and compact fingerprints remain authoritative. The scope
is the Companion's signed Player validation idle check; `:submit`, actual
assignment claims, results, financial claims, execution attempts, and final
action fences stay on their existing permanent paths.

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

1. The additive path `/v2/companion/device/player-validations:idle-probe` is
   signed by the paired device with the existing HTTP envelope. It returns
   204 only when no Player work is visible. When work may be present it returns
   a work-available hint and the Companion makes a **fresh v1 poll**. Only a
   new Companion build with an explicit default-off
   `INTERNAL_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_V2_ENABLED=true` option
   may send the probe.
   The v1 result submission contract is unchanged.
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
4. A work-available probe never claims an assignment or changes a Player
   request. The following fresh v1 poll retains its **permanent** reservation
   and audit record whether it claims, signs, expires, or supersedes an
   assignment. The v2 no-work table must never acquire an assignment foreign
   key or be used as the only evidence of a Player action. The SQL idle
   decision occurs under the existing Player advisory lock.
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
nine days of v2 no-work reservations. The draft SQL creates current and future
partitions, but does **not** schedule retirement. Its maintenance function is
postgres-only and must be scheduled and monitored in the activation phase.
The exact partition count and size require measured arrivals and WAL; these
are estimates, not a release authorization. V1 history stays fixed after all
old Companions stop sending v1 idle polls. Its existing payload sweep can then
finish without adding another permanent v1 key for each new no-work poll.

At a two-second idle interval, one Companion could generate up to 43,200
Player probes per day; v1 would make three permanent replay keys per probe.
The separate routine TeleBirr broker also polls rapidly (its empty delay
defaults to 500 ms) and may generate four permanent keys per null lease.
This Player-only change cannot bound total database growth. Broker null
leases may change financial state and require a separate proof and rollout.

## Rollout and rollback

1. Keep v1 live. The server catalog preflight accepts the existing fourteen
   functions and, once installed, the exact fifteenth probe function. It
   still rejects any other grant and checks the pinned function contract.
   Before deployment, move the draft SQL to a reviewed migration, check the
   production migration history, and run disposable SQL and route tests.
   The v2 function may be installed without a bridge grant while old servers
   remain live. No v2 request bypasses certificate or signature checks.
2. Deploy the compatible server before granting the fifteenth function, and
   grant only after old server instances have drained. Run a local signed v2 probe through
   a no-work response, a work-bearing response, and a lost-response replay.
   Check that each response has exactly one reservation in the correct class.
3. Schedule and verify postgres-owned partition maintenance with a short
   lock timeout and an alert when partitions are missing or retirement fails.
   Then opt in one Companion only. Measure poll latency, duplicate rejection,
   assignments, partition growth, WAL, locks, and Player validation results.
   Retain v1 fallback during the compatibility window. Never route a v2 poll
   to the v1 SQL function simply to get a response; that would continue
   permanent no-work key growth.
4. After all Companions use v2 and v1 traffic has ceased for the chosen
   observation window, deny new v1 Player polls. Keep every historical v1 key.
   Activate partition retirement only after expiry and no-work invariants are
   proven. Rollback disables new v2 admission and retirement first, then
   restores the v1 client route while preserving all already committed keys.

## Activation gaps in this draft

- The SQL remains an operator-reviewed draft, not a migration. Production
  migration order, current catalog shape, grants, and on-host preflight must
  be checked before it is released. The bridge has no v2 EXECUTE grant.
- The postgres-only maintenance function is not scheduled. Daily partition
  creation, seven-day retirement, alerting, and a safe missed-run recovery
  procedure need a separately tested release. Without it, the retention goal
  is not achieved.
- Test real partition retirement, request expiry after the oldest partition
  drops, and bridge catalog readiness in every intermediate release state.
  Disposable tests now cover duplicate/no-work admission, issuance mismatch,
  a concurrent duplicate, v1 namespace rejection, and unchanged financial
  claim/attempt counts.
- The broker null-lease protocol needs its own conservative no-action proof.
  Until both Player and broker sources are migrated, total database growth is
  not bounded.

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
- A forged idle 204 over a compromised HTTPS channel could suppress work, as
  with today's v1 unsigned no-work 204. A signed, request-bound idle response
  would strengthen this liveness property and needs separate contract review.

Only after these tests, live parity, and measured bounded partition turnover
should any new v2 no-work replay key be allowed to expire. The existing seven-
day source-payload sweep and permanent financial ledger remain independent.
