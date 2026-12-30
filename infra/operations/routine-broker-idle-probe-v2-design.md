# Routine broker v2 bounded idle and liveness probe rollout design

The additive preparation SQL is in
`supabase/migrations/20261230141000_prepare_routine_broker_idle_probe_v2.sql`.
It installs no runtime grant. The server route and Companion consumer have
separate default-off `INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED` flags
in their protected environments. A compatible server may be deployed with
the route off before a later explicit grant and server opt-in. The current
signed v1 lease, one-use payment claim, final-action fence, and reconciliation
path remain authoritative. The original grant draft is outside migrations;
the guarded production grant is in `infra/sql` and runs only for an exact
opt-in workflow dispatch.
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
exact v2 request ID and content digest. The signed contract verifies the P-256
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
   granted. Grant only after the compatible server is already live. The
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

## Guarded production server opt-in

The production runtime workflow has a separate `confirm_routine_idle_probe_v2`
choice, default `disabled`. Its ordinary routine overlay contains no v2 flag.
The workflow creates a copy of that overlay for the sealed release and inserts
`INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED: 'true'` only for an exact
`enabled` dispatch. The installed production helper and sudoers digest do not
change. This server choice does not enable the Kamatera Windows Companion flag.

1. First deploy a compatible bridge with `confirm_routine_idle_probe_v2=disabled`
   and the existing signed routine transport enabled. Verify bridge health and
   ordinary v1 leasing. The reviewed predecessor gateway omitted both Player
   and broker idle paths, so its public broker idle request returns HTTP 404
   even though the bridge's dormant handler would return 503. Keep the v2
   database function ungranted. The older live bridge rejects an extra
   executable broker function during startup, so granting before this stage
   risks taking routine deposits offline.
2. On a later reviewed main commit, dispatch `mode=deploy-inert`,
   `confirm_routine_deposit_transport=enabled`,
   `confirm_routine_idle_probe_v2=enabled`,
   `confirm_financial_switch_profile=cbe-live-v1`, and
   `confirm_database_route=pooler`. Use the exact operation phrase
   `DEPLOY CBE BIRR LIVE WITH SIGNED ROUTINE IDLE V2` and the normal exact
   project, droplet, and main SHA bindings. The workflow requires the live
   predecessor to be a healthy main ancestor with the reviewed bridge catalog
   preflight and gateway blobs, plus the exact public 404 route. Only then does it check the exact
   probe source, owner, settings, ACL, and heartbeat table, grant execution if
   previously ungranted, deploy the optional overlay and the new gateway
   allowlist, and require HTTP 400 for an empty v2 request. A disabled server
   on the new gateway returns 503; the signed v1 route must remain HTTP 400. A
   different current release SHA is required; the helper never reactivates
   an already current release with changed inputs.
   A single guarded cutover is possible here because the pre-grant check pins
   both old blobs and the healthy live predecessor, while the normal sealed
   release builds and switches the new gateway with the bridge. No idle probe
   client is enabled at this stage. If the cutover fails, the rollback restores
   the old gateway's HTTP 404 before revoking a newly added grant.
3. Only after the server route and grant pass may an operator install the
   reviewed Companion package on Kamatera and enable
   `-EnableRoutineIdleProbeV2` for one idle-safe canary restart. Record equal
   before/after windows of broker replay inserts, queue-to-lease time,
   `work_possible` and fallback counts, heartbeat freshness, Owner readiness,
   and payment switch fingerprint. The v2 protocol has no payment-count cap;
   continued work and all uncertain cases use the unchanged v1 lease and
   one-use financial fences.
4. For an emergency v1-only return, remove the protected Kamatera launcher
   switch and restart the Companion after checking for an in-flight external
   credit. Confirm new v1 leases and no v2 probe requests. The server can be
   returned to the default-off route by a later reviewed main deployment with
   `confirm_routine_idle_probe_v2=disabled`. The workflow attempts to revoke
   a grant it added only after a failed deployment has restored and verified
   the healthy v1-only predecessor and its public broker idle route returns 404. If host rollback or route state is
   uncertain, it retains the grant for operator investigation rather than
   risking the still-running bridge. Do not change financial switches or
   delete payment claims, final-action fences, or result-bearing v1 replays.
