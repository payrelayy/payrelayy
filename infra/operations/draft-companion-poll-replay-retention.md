# Companion poll replay retention proof

This draft is intentionally outside `supabase/migrations`. It has no production
workflow, schedule, or automatic apply path. The disposable SQL suite installs
`draft-companion-poll-replay-retention.sql` in a transaction and rolls it back.
Do not run that SQL against production from this draft.

The Companion HTTP replay ledger has three globally unique inputs: replay
identity, body digest, and request ID. A signature's five-minute expiry is not
a substitute for retaining those keys after source-row deletion. The proof
adds a permanent 128-bit fingerprint for the two digests and an exact request
ID. A prefix collision rejects a new request; it cannot authorize a repeat.
New poll and result-submit inserts mirror all three keys in the same
transaction. The old source row or its fingerprint always reserves the keys.

Only poll rows older than seven days can be pruned. Result-submit rows and
the signed lookup results and assignments remain. The Owner connection view
currently gets its last-seen timestamp from the latest poll row. The proof
adds a per-certificate maximum timestamp. A new nonfuture poll updates it in
the same transaction as its replay insert. During transition the Owner view
reads the maximum from both the summary and surviving source rows. An old
poll is summarized in the same locked transaction before deletion, so last
seen does not disappear. A briefly future-dated poll stays in the source
until its timestamp becomes eligible; it does not make the Owner appear
connected early.

The operator function selects at most 250 old poll rows, locks them, mirrors
or verifies all keys, advances the summary, and deletes in one transaction.
The replacement immutable trigger rechecks age, path, all keys, summary, and
the absence of incoming foreign keys. A result submit, missing or conflicting
key, unexpected foreign key, or non-operator caller fails closed. The source
table retains its immutable update and truncate protection. The disposable
proof exercises last-seen continuity, future-dated poll timing, fresh and
result-submit exclusions, all three duplicate keys through both direct
inserts and the real signed-poll SQL intake, a concurrent uncommitted prune
race, direct-delete rejection, key conflict rollback, and batch limits.

Before any release, independently review the SQL privileges and live foreign
key inventory; measure the Companion table and index sizes, insert latency,
WAL, and filesystem reserve; build its age cursor index concurrently under a
separate guarded operation; and run a small production pilot with rollback
and Owner status checks. A recurring seven-day sweep requires a measured
rate and a separate approval. This small table is not the primary database
space driver, and ordinary deletion does not guarantee a reduction in
provisioned or billed disk. TeleBirr device command replay and all financial
evidence, claims, executions, and notifications remain outside this proof.
