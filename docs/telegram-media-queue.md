# Telegram receipt queue

The bot keeps its current customer messages and buttons. A selected JPG, PNG, or PDF is recorded as
a bounded file pointer through the private bot-to-API action channel, then the existing
`⏳ Reading your receipt.` notice is sent. Two background lanes download and read the file. They
submit the resulting candidate through the current deposit proof action and use the current reply
copy. The database queue stores no image or PDF bytes. The saved Player ID is frozen at enqueue
time, so a later Player ID change cannot redirect an earlier receipt.

The queue lives in `app.telegram_deposit_media_jobs`. Enqueue is idempotent on update ID and rejects
a different payload for that ID. Claims use `FOR UPDATE SKIP LOCKED`, a three-minute lease, and
per-chat ordering. A failed worker attempt returns to the queue with bounded backoff. An expired
lease is reclaimed after a bot restart. The same original Telegram update ID reaches the existing
proof action on retry, preserving inbound deduplication. A message send whose result is uncertain
can still be repeated after a crash; the financial proof and one-use credit path remain guarded.

The new bot flag `BOT_DEPOSIT_MEDIA_QUEUE_ENABLED` defaults to `false` and requires the live
receiver SMS candidate route. `BOT_DEPOSIT_MEDIA_WORKER_ENABLED` defaults to the queue flag's value
and can remain on while new queued intake is off. These flags change scheduling only. The payment verification, claim, credit
execution, and uncertainty switches are unchanged. Roll out in this order:

1. Deploy the compatible API and bot image with the flag off. Confirm readiness and ordinary text
   deposits. The API catalog preflight accepts the queue functions both absent and granted.
2. Apply `20261217201500_telegram_media_jobs.sql`. Confirm API readiness. The migration atomically
   creates and grants only the three bot queue functions and protects the private table with RLS.
3. Start the media worker with `BOT_DEPOSIT_MEDIA_WORKER_ENABLED=true` while queued intake remains
   off. Confirm API and bot readiness and that the queue is empty. The guarded CBE Birr release
   checks all three private queue grants before starting this worker.
4. Enable `BOT_DEPOSIT_MEDIA_QUEUE_ENABLED` on the bot only. Confirm a test media submission keeps
   the same reading notice and later result, then inspect pending job age and retries.

The guarded production CBE Birr release makes step 4 in its sealed Compose copy. Its predecessor
is the worker-only release, so a failed activation restores inline intake while the worker can
finish accepted jobs. Other production profiles retain the off defaults.

The 2026-12-17 production migration was recorded before the compatible API deployed. Its three
runtime grants were temporarily revoked so the previous API could remain healthy. After the
compatible API is healthy, restore all three grants together, confirm readiness, and continue
with the worker-only release. Do not grant them to the previous API release.

Rollback: turn the queue flag off and keep the worker flag on, which restores inline media reading
for new updates while already accepted jobs finish. Do not remove the migration or revoke
its functions while jobs remain. If the bot is restarted while the flag remains on, expired leases
are reclaimed. The current one-hour payment freshness rule still applies, so monitor oldest queued
age during a burst. Queue acceptance does not promise instant OCR completion or a fixed 1,000-job
throughput rate on the current small bot container.
