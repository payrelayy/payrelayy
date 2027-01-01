# Extending payment methods and credit platforms

FetanAgent separates a customer's proof, authoritative incoming-payment evidence, the one-use payment claim, platform credit, and the customer outcome. Read [the modular deposit map](modular-architecture.md) before changing a financial path.

## Current foundation

- The payment method capability manifest in `packages/config/src/payment-method-capabilities.ts` declares implemented source adapters, receiver reference formats, and supported platform routes. The separate credit-platform capability manifest in `packages/config/src/credit-platform-capabilities.ts` keeps unknown or merely registered platforms out of the public deposit catalog. A database registry row or Owner switch alone cannot activate an undeclared route.
- The bot's standalone account parser accepts an explicit platform policy. Today's Telegram action still selects only KemerBet and keeps its eight-digit Player ID rule. A future platform must establish durable platform context before using another policy.
- The Owner Play setting and bot Play lookup are platform keyed. Play is a website link, not credit authority. The current bot passes KemerBet explicitly; another platform needs an eligible account and its own route before the bot sends its Play button.
- `PlatformCreditAdapter` is a shared interface. The KemerBet Companion is the only live credit implementation. The database one-use claim and final-action fence remain authoritative.

## Adding a credit platform

1. Define account identity, capture, confirmation, and eligibility rules. Bind the selected platform and account durably; never infer the platform from the ID, receipt, or message text. Keep provisional account IDs distinct from validated Player records.
2. Add a platform-specific credit adapter with protected credentials, a durable attempt record, a final-action fence, positive confirmation evidence, and a reconciliation or Owner-review path for uncertain outcomes. An internal order reference is not an external idempotency guarantee.
3. Set its amount policy and optional customer actions separately. Play gets its own Owner-managed HTTPS destination. A manual withdrawal contact may be shared; it does not invoke a withdrawal API.
4. Add an explicit route admission check. A platform registry row or configured Play link does not enable deposits. Test cross-platform duplicate claims, failures before and after the final action, missing responses, and rollback before activating the route.

## Adding a payment method

1. Implement a trusted source adapter that supplies authoritative incoming-payment facts. A screenshot, pasted SMS, reference, link, or PDF from a customer is only a candidate.
2. Define how source evidence identifies the exact receiver account. Keep the one-active-receiver-per-provider rule until the source can prove a different account. The current signed receiver SMS does not contain that account number.
3. Add its capability declaration, receiver validation, Owner control, bot instructions, source readiness, and settlement tests. Keep the method unavailable when any required source, receiver, platform credit route, or Owner gate is not ready.
4. Prove the existing duplicate, freshness, amount, and one-use claim rules before activation. Keep historical receiver and policy snapshots with existing intents.

## Compatibility and rollout

Add new contracts alongside the v1 Telegram and SQL routes. Current signed actions, KemerBet Player validation, TeleBirr, CBE Birr, and CBE Bank paths must keep their behavior until an individually tested route switches over. Deploy additive schema before consumers, verify existing routes, activate one route at a time, and retain rollback compatibility for durable claims and uncertain attempts.

The current production amount policy is global and ETB only. A new platform's distinct minimum or another currency requires an additive policy design and matching database admission before financial activation. The Owner payment-method switch is provider-wide; a future platform must have its own guarded route admission. Use registry codes of at most 48 lowercase letters, digits, or underscores so the current catalog and bot can accept them. These are integration steps, not settings that a new registry row can bypass.
