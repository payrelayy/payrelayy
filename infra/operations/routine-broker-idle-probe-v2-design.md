# Routine broker v2 idle probe review draft

This is an inactive design and disposable test fixture. The SQL is in
`infra/sql/draft-routine-broker-idle-probe-v2.sql`, outside the migration
directory. It has no production grant, server route, Companion flag, or
deployment. The current signed v1 lease, one-use payment claim, final-action
fence, and reconciliation path remain authoritative.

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
current broker activation, exact platform agent account, and one-minute request
window. It never calls a lease, cancellation, assessment, fence, or
reconciliation function and writes no row.

Any potentially actionable attempt for the account yields `work_possible`.
An isolated `review_required` attempt does not block the lane, matching the
current v1 selector; an unisolated one does.
With no such attempt, a stopped policy, disabled financial switch, or release
drain yields `idle`. Under live authority, **any queued execute-deposit job**
yields `work_possible`, even if that job might later prove ineligible. The
Companion must then send a fresh v1 lease. Otherwise the probe yields `idle`
and the Companion waits until its next short poll. A job queued just after a
read may wait for that next poll; the v2 result cannot claim or lose it.

Both `idle` and `work_possible` need an execution-signed response bound to the
exact v2 request ID and content digest. The draft contract verifies the P-256
signature and a fresh server timestamp. A bare 204 is insufficient for this
broker because the current v1 responses are signed. A replay of a v2 request
within its one-minute validity re-evaluates current state and still cannot
move money. No bounded replay table or partition is needed for a read-only
hint. The v2 ID cannot be used as a v1 command request ID because v1 accepts
only UUIDs; the signed HTTP path and digest also differ. Expired v2 envelopes
are rejected independently of any retained key.

## Activation proof still needed

1. Add the signed handler and Companion consumer behind a default-off flag.
   Accept `idle` only after signature, request binding, timestamp, account,
   and certificate checks; on `work_possible`, timeout, invalid response,
   verification error, or v2 server failure, use a fresh unchanged v1 command.
2. Add SQL as a guarded migration without a runtime grant. Update the
   broker's exact catalog preflight to recognize a fifth, tightly scoped
   function, then grant it only in the compatible server release. The
   migration must not silently alter a live financial switch.
3. Prove races with new jobs, prepared and fenced expired attempts,
   reconciliation, policy pause/resume, receiver rotation, certificate
   revocation, forged responses, and response loss in disposable tests.
4. Measure v1 broker request and fingerprint arrivals before and after a
   small cutover. Preserve the old v1 replay keys. A separate v2 Player idle
   probe is also required; changing only this broker leaves the Player poll
   growth unbounded.
5. Roll back the Companion flag first. The unchanged v1 lease remains safe,
   though its permanent replay-key growth resumes. Never delete financial
   claims, final-action fences, or v1 result-bearing requests as rollback.

The seven-day source-payload prune and this idle probe solve different parts
of capacity growth. Even with both idle loops removed, permanent real-payment
records continue to grow and need a measured long-term capacity forecast.
