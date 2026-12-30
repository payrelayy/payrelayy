# Stateless Player validation idle probe

PR #1200 added a default-off Companion client path and a separate bridge route.
Migration `20261230131410_prepare_player_idle_probe_v2.sql` installs the probe
function and v1 namespace guard without a bridge grant. The separate
`20261230230000_activate_player_idle_probe_v2_bridge_grant.sql` migration must
be released only after the compatible bridge is deployed, old bridge instances
are drained, and its exact runtime-role catalog preflight is healthy. A grant
alone does not turn on the optional Companion client flag. Existing v1 poll and submit routes, permanent replay
fingerprints, one-use assignments, and financial fences remain authoritative.

## Why this is needed

The v1 Player poll records request ID, body digest, and replay identity before
checking for work. A two-second idle loop can leave 43,200 permanent poll
records per day per Companion. Expiring v1 fingerprints would break its
lifetime uniqueness contract: a paired device can sign a new envelope with an
old request ID. The seven-day source-payload sweep does not remove those
permanent keys.

The routine TeleBirr broker is another rapid source of permanent null-lease
keys. This Player-only change does not bound total database growth until the
broker's separate no-action path is also released and adopted.

## v2 protocol

1. The paired device signs a request for
   `/v2/companion/device/player-validations:idle-probe`. A `pv2_` ID embeds
   canonical issuance milliseconds and 128 random bits. The bridge and SQL
   independently require the signed `issuedAt` to match that ID and enforce
   the short request window, active certificate, signer, and device binding.
2. SQL checks the same actionable states that v1 considers: any `claimed` or
   `signed` assignment or `pending` validation request means `work_possible`.
   This check is deliberately conservative. The probe takes no assignment,
   mutates no Player request, and writes no replay row or idle fingerprint.
   Repeating a valid request re-evaluates work, so work arriving after an idle
   answer is visible on the next probe.
3. The bridge signs a five-second hint bound to the exact request ID, HTTP
   body digest, certificate, device, and signer. It returns `idle` or
   `work_possible` in the same read-only response shape. The Companion polls
   v1 directly on startup and after every assignment. A completed v1 empty
   poll enters the v2 idle path only after ten quiet seconds since the last
   assignment. A stream of assignments, including one with a brief empty
   poll, has no extra probe per assignment. It skips v1 only for a verified, current,
   request-bound `idle` hint. Possible work,
   a malformed or unsigned hint, an expired hint, an HTTP error, or a lost
   response triggers a **fresh v1 poll**. The v1 poll owns the durable claim
   and permanent audit, regardless of whether it ultimately finds work. After
   any v2 fallback, the Companion uses v1 alone for ten seconds so a failing
   probe cannot delay every new assignment.
4. A v1 insert trigger rejects all `pv2_` request IDs before a legacy poll can
   reserve a key. This keeps version namespaces separate. Historical v1
   request IDs and fingerprints remain permanent; v2 has no durable claim to
   collide with or retire.

A work insertion can race immediately after an `idle` snapshot. The signed
hint only skips that single v1 poll; the next two-second probe checks again.
This is a liveness delay, not a lost claim. A lost or forged idle response
cannot suppress work because only the pinned server signature on the exact
request is accepted. The existing v1 204 remains unsigned and unchanged.
The normal extra delay is one two-second poll interval plus network and SQL
time; there is no strict wall-clock bound during host or network stalls.
The optional idle probe has a two-second client timeout before the v1 fallback.
It cannot add a probe round trip to each assignment in a busy stream. A cold
start, a sufficiently long idle-to-work transition, or a failed probe can still
add one bounded probe or v1 poll; measure those transitions during the canary.

A `pending` request that v1 repeatedly finds ineligible still yields
`work_possible`, so v1 can continue making permanent no-work keys. This
conservative false positive is safe for Player actions but limits the storage
benefit until that stuck request is resolved. Monitor fallback rate and
pending request age during the canary.

## Proof

- Disposable PostgreSQL tests cover valid and duplicate idle probes, a new
  pending Player request appearing between repeat probes, simultaneous reads,
  issuance mismatch, no v2 table, no new v1 replay keys, v1 `pv2_` rejection,
  and unchanged financial claim/attempt counts.
- Bridge tests verify a signed idle or work-possible response and absence of
  assignment claims. Contract tests reject tampered body, request binding,
  signature, wrong key, and extended lifetime. Windows tests confirm that
  only verified idle skips v1; a busy stream and a brief gap use v1 directly;
  possible work, unsigned/malformed/forged/stale hints, and response loss all
  use fresh v1 with a bounded retry cooldown.
- Catalog tests execute the bridge's actual preflight SQL against a disposable
  database. They reject a reachable rogue Security Definer while v2 is absent,
  and admit exact v2 catalogs both before and after the narrow bridge grant.
  The optional `to_regprocedure` is compared with a null-safe anti-join.

## Activation and rollback

1. Review the exact production catalog, live migration history, v1 Player
   claim function, and bridge grant boundary. Apply the additive preparation
   migration first, with the v2 function still ungranted. Disposable tests and
   CI must pass. Old bridge instances must remain compatible with that
   intermediate catalog or be drained before applying it.
2. Deploy the compatible bridge with the v2 route unused by clients. Verify the
   fourteen-function preflight, then the ungranted fifteenth-function
   preflight. Drain old bridge instances. Only then merge and apply the
   separate exact-function bridge grant migration through the guarded production
   release. Its preflight pins the prepared SECURITY DEFINER function body to
   the production `pg_get_functiondef` digest; any body change needs separate
   review and a new grant migration. Verify all catalog checks with the actual runtime role and confirm
   `anon`, `authenticated`, and `service_role` cannot execute the probe.
   Check project health, waiting locks, replay arrivals, financial switches,
   claims, and execution attempts before a Companion opt-in.
3. On the Kamatera production Windows host, identify the installed package's
   `RELEASE_SHA`, its protected PowerShell launcher command, and the current
   routine Player Find setting without reading Companion secrets. Confirm the
   live automatic-deposit launcher is running and already uses
   `-EnablePlayerIdFind`; the new `-EnablePlayerIdleProbeV2` switch is
   valid only alongside it and forwards the default-off child flag. Verify
   the installed release has the new switch before considering any restart.
   Read-only Kamatera Task Manager inspection on 2026-12-30 confirmed two
   Companion `node.exe` processes from installed package `0888fd923e08` and
   a PowerShell automatic-deposits launcher with `-EnablePlayerIdFind`.
   That package predates this draft. Installing a reviewed compatible package,
   verifying its release, and planning a safe launcher restart remain gates.
   Do not touch the live routine process or financial switches during this
   review draft. When the release gates pass, enable the flag on one device
   only. Compare idle
   latency, SQL reads, v1 fallback traffic, Player result completion, and
   database key growth. Record `pg_stat` Player replay insert counters before
   and after the canary, alongside broker replay inserts. A 2026-12-30
   production sample over 4m04s saw about 191 Player and 195 broker inserts
   (roughly 67,600 and 69,000 per day at that rate); this is a baseline
   estimate, not a capacity guarantee. Exercise idle, pending work, response loss, and
   service rollback with a real paired device. Keep financial switches
   unchanged. After a stable observation window, opt in other Companions.
4. Roll back by disabling the Companion flag first; all requests return to
   v1. If the bridge must return to an older exact-surface release, revoke only
   the v2 probe EXECUTE grant from `fetanagent_companion_device_bridge` after
   clients are back on v1; verify the runtime preflight and project health
   before restarting that older bridge. The prepared function can stay dormant.
   Never delete existing v1 replay keys or financial records as part of rollback.
   Each Companion still makes a v1 poll on startup and after work, so monitor
   residual idle-key growth rather than assuming it becomes exactly zero.

The preparation migration grants no bridge access and does not enable the
Companion flag. Activation still needs a compatible bridge release, the
separately reviewed grant migration, actual runtime-role catalog preflights,
one-device canary evidence, and rollback rehearsal. No financial switch changes
are part of this preparation.
