# Telegram bot lifecycle

The bot uses grammY runner for bounded long polling. One process owns the bot token. At most 64
updates run at once; `sequentialize` keeps updates in each chat in order while other customers
progress. The runner fetches at most the available capacity from Telegram. This removes the
single polling lane that previously waited for receipt reading before answering unrelated chats.

[`runTelegramPolling`](../apps/bot/src/telegram-polling-lifecycle.ts) initializes with an abort
signal, invokes the existing startup hook, then starts the runner. The first `SIGINT` or `SIGTERM`
aborts initialization, invalidates readiness, and stops the runner. `runner.stop()` drains in-flight
middleware. The lifecycle waits for both the runner task and stop promise. It does not force exit
after a deadline; the container supervisor can still end a stalled drain at its stop grace period.

Lifecycle errors set `process.exitCode` to `1` and log only the phase and a fixed reason:
`telegram_unauthorized`, `telegram_conflict`, or `unexpected_error`. Raw Telegram errors and update
contents are excluded. The `bot.catch` path still reports update failures separately. Runner
concurrency does not make Telegram sends or API calls exactly once.

The durable screenshot and PDF queue is described in
[`telegram-media-queue.md`](telegram-media-queue.md). It runs two OCR lanes independently of
polling. Customer text, buttons, and replies retain the existing copy.

Focused verification:

```sh
pnpm --filter @fetanagent/bot exec vitest run src/telegram-polling-lifecycle.test.ts src/index.test.ts src/telegram-deposit-media-worker.test.ts
```
