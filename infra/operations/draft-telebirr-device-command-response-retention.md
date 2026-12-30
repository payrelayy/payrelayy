# TeleBirr device response retention proof

This draft is intentionally outside `supabase/migrations`. It has no release
workflow, production schedule, or automatic apply path. The disposable SQL
suite installs the SQL inside a transaction and rolls it back. Do not apply it
to production from this draft.

The authenticated Android command replay table has a permanent SHA-256 replay
identity. Its claim function checks that a signed request expires in at most
two minutes and five seconds, then checks the existing identity. Replayed
expired requests fail before the stored response is read. Reusing an old
identity with a fresh expiry conflicts with the retained row. The completed
claim and its primary key therefore remain permanently; this draft does not
delete completed rows or any identity.

The only eligible payload is a completed **assignment poll with no assignment**:
the signed acknowledgement says `no_assignment`, both financial body digests
are null, and the response assignment is JSON null. Its completion must be
more than seven days old and the request expired. Assignment-bearing poll
responses, observation uploads, heartbeats, rejected or retry responses,
incomplete claims, and recent no-work responses stay intact. The database
stores a prune timestamp and constrains the completed row to keep a response
or have a seven-day-old prune marker. A trigger rejects deletion of completed
claims and permits response removal only by a postgres-owned batch with a
matching no-work response. The existing failed-claim release path remains.

One operator call handles at most 250 rows under row locks, with three-second
lock and 20-second statement timeouts. The draft creates a partial age index
inside disposable tests. Production would need a separately reviewed
`CREATE INDEX CONCURRENTLY` and measured free-space, WAL, and latency gates.
The test covers current idempotent replay, old no-work response removal,
retained identity conflict, held assignment response, uncompleted and recent
exclusions, permanent completed-row delete rejection, role isolation, and the
250-row cap. No payment claim, credit execution, or financial switch changes.

One release detail still needs review: a direct call to the existing completion
routine for an already pruned, expired replay returns SQL null from its response
comparison. The runtime rejects a nonboolean result and fails closed. The
normal bridge cannot reach it because claim rejects expired requests first.
The production change should explicitly return false for this case if its
operator interface requires a nonnull boolean for all expired commands.

This small table is not a main storage driver. Clearing JSON creates dead
tuples until vacuum and does not guarantee that Supabase bills or provisioned
disk shrink. Before considering production, measure its live row count,
response-size distribution and no-work share, check FK/privilege inventory,
run a small pilot with Owner and device health checks, and independently
review the SQL. If the savings are immaterial, retain current responses.
