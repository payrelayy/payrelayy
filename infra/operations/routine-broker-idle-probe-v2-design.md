# Routine broker v2 bounded idle and liveness probe review draft

This is an inactive implementation and disposable test fixture. The additive
preparation SQL is in
`supabase/migrations/20261230141000_prepare_routine_broker_idle_probe_v2.sql`.
It installs no runtime grant. The server route and Companion consumer exist behind separate
default-off `INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED` flags in their
respective protected environments; there is no production grant or deployment. The current
signed v1 lease, one-use payment claim, final-action
fence, and reconciliation path remain authoritative.
The separate, review-only grant is
`infra/sql/draft-routine-broker-idle-probe-v2-grant.sql`; it is not a migration.
There is no payment count or admission cap: every possible work case takes the
unchanged v1 lease and one-use financial fences, including at 20,000 or more
executions per day.

## Why a v1 null lease cannot be discarded

The v1 broker writes a permanent request and replay fingerprint for each
accepted lease, including its many empty polls. A null result is not proof of
no effect: an expired `prepared` attempt may be cancelled before the final
action, and an expired `final_action_fenced` attempt may be moved into
reconciliation. Existing active attempts are checked before policy and queue
admission. Deleting those null rows, or treating them as disposable idle
polls, would erase evidence of a financial state transition.

## Separate no-work protocol

The proposed v2 request has its own path, capability, version, and
`bk2_` issuance-bound ID. The signed HTTP envelope binds the path and command
digest. The server must verify the paired certificate and HTTP signature,
then call the separate SQL probe. The SQL checks the active certificate,
current broker activation, exact platform agent account, and a request issued
within ten seconds of the database clock. It never calls a lease, cancellation,
assessment, fence, or reconciliation function and writes no broker replay row.
It maintains one protected heartbeat row for the current activation, updating
it at most once per 15 seconds. The stored last-seen time is the signed
request issuance, not the server arrival time: reusing an old signed request
cannot extend liveness. A failed heartbeat write makes the probe fail; the
Companion then takes the unchanged v1 lease path.

The existing 45-second activation readiness, 90-second independent Cron
observation, and five-minute in-flight recovery checks continue to accept
recent v1 leases. They also accept a heartbeat only when it matches the
current activation and an active paired certificate. Owner Home's inline
last-seen reader includes the same heartbeat and still shows v1 leases.

The Companion starts on the unchanged signed v1 lease. Only an authenticated
empty v1 result arms v2 probing. A real v1 lease keeps subsequent polls on v1,
so a stream of credits never adds a probe request per job. While armed, a
signed v2 `idle` result skips one v1 idle lease; any `work_possible`, invalid
hint, timeout, or probe error immediately takes a fresh v1 lease. An empty
v1 fallback may re-arm probing, while a real lease disarms it. After each real
lease, ten authenticated empty v1 polls remain on the fast path. This covers
brief gaps between frequent payments while bounding idle replay writes after
a burst. A non-idle or failed v2 probe also starts this ten-empty-v1 window,
so a degraded probe cannot add its timeout to each newly arriving payment. A
failed or unverified v1 response never arms probing. Concurrent lease calls cannot let
a delayed idle hint override another call that found work.

Any potentially actionable attempt for the account yields `work_possible`.
An isolated `review_required` attempt does not block the lane, matching the
current v1 selector; an unisolated one does.
With no such attempt, a stopped policy, disabled financial switch, or release
drain yields `idle`. Under live authority, **any queued execute-deposit job**
yields `work_possible`, even if that job might later prove ineligible. The
Companion must then send a fresh v1 lease. Otherwise the probe yields `idle`
and the Companion waits until its next short poll. A job queued just after a
read may wait for that next poll; the v2 result cannot claim or lose it.
The global queued-job check is deliberately conservative. An unrelated stuck
queue entry could cause `work_possible` on every poll and retain v1 idle-write
growth. The Companion emits redacted counts of idle probes, work-possible
results, and fallbacks per 100 probes for the pilot. If work-possible remains
high without claimable jobs, stop the cutover and examine queue eligibility;
refine this check only after proving parity with the v1 selector.

Both `idle` and `work_possible` need an execution-signed response bound to the
exact v2 request ID and content digest. The draft contract verifies the P-256
signature and a server timestamp within ten seconds of the Companion clock.
Clock skew or a delayed reply falls back to v1. A bare 204 is insufficient for this
broker because the current v1 responses are signed. A replay of a v2 request
within the ten-second heartbeat window re-evaluates current state and still
cannot move money or advance the stored issuance time. An older request falls
back to v1 even if its HTTP envelope has not expired. The v2 ID cannot be used as a v1 command request ID because v1 accepts
only UUIDs; the signed HTTP path and digest also differ. Expired v2 envelopes
are rejected independently of any retained key.

## Production baseline and activation proof still needed

At the read-only 2026-12-30 sample, the broker replay table held about 5.23
million rows and occupied about 6.48 GB. Across 4m04s the broker replay insert
counter rose by 195 (about 69,000/day), while Player replay rose by 191 (about
67,600/day). No queued execute-deposit job existed at that instant. These are
observations, not an idle-rate guarantee. A stuck unrelated queued job may
force broker `work_possible` on every poll. Before a pilot, record the same
replay insert counters, relation sizes, and queue state. Compare equal-duration
windows after the pilot and check the redacted per-100 probe diagnostic. If
the broker growth remains near baseline with no claimable jobs, turn off the
Companion flag and investigate queue eligibility.
Also sample the probe query plan, heartbeat row size and update count, and
database load: a 500 ms poll trades permanent replay writes for repeated
reads and a bounded, throttled heartbeat update.

1. Review the default-off signed handler and Companion consumer. The latter
   starts with v1 and enters idle probing only after a verified empty v1 lease.
   They accept `idle` only after signature, request binding, and timestamp
   checks; on `work_possible`, timeout, invalid response, verification error,
   or v2 server failure, they use a fresh unchanged v1 command.
2. Apply the guarded preparation migration, which adds the heartbeat table,
   probe function, v1-compatible liveness function, and Owner overview reader
   without a runtime grant.
   The old server must
   continue starting with the new function installed but ungranted. The broker's exact
   catalog preflight tolerates an absent or ungranted fifth function and pins
   its owner, SECURITY DEFINER status, return type `text`, and settings when
   granted. Grant only in the compatible server release. The
   migration must not silently alter a live financial switch. Deploy the
   compatible server with its route flag still off before granting the broker
   runtime execution on the new function.
3. Inspect the protected launcher on the Kamatera Windows host. A read-only
   Task Manager check found two Node processes from package `0888fd923e08`
   and a PowerShell launch with `-EnablePlayerIdFind`; no v2 flag was present.
   The reviewed source launcher now exposes `-EnableRoutineIdleProbeV2`,
   validates the protected marker in its Node launcher, and forwards the
   internal flag only for that explicit switch. Its ordinary command keeps
   the broker probe off. Install the new Companion release, then enable a
   single canary only after the server and
   grant are ready. The routine poll interval defaults to 500 ms. A job
   arriving just after an idle read waits for the next poll; a v2 timeout can
   add up to three seconds before fresh v1 fallback. Other network and browser
   work has no fixed end-to-end bound.
4. Prove races with new jobs, prepared and fenced expired attempts,
   reconciliation, policy pause/resume, receiver rotation, certificate
   revocation, forged responses, and response loss in disposable tests.
5. Measure v1 broker request and fingerprint arrivals before and after a
   small cutover. Preserve the old v1 replay keys. A separate v2 Player idle
   probe is also required; changing only this broker leaves the Player poll
   growth unbounded. Measure queue-to-lease latency as well; work arriving
   during the idle-probe phase takes a probe plus fresh v1 lease once, then
   continued work uses v1 directly. This transition must not materially delay
   credit, even at high payment volume.
6. Roll back the Companion flag first. The unchanged v1 lease remains safe,
   though its permanent replay-key growth resumes. Never delete financial
   claims, final-action fences, or v1 result-bearing requests as rollback.

The seven-day source-payload prune and this idle probe solve different parts
of capacity growth. Even with both idle loops removed, permanent real-payment
records continue to grow and need a measured long-term capacity forecast.
