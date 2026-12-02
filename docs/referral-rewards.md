# Referral rewards

Referral rewards sit after confirmed FetanAgent credits. They do not verify a payment, create a payment claim, enqueue a deposit job, or authorize a KemerBet action. The existing one-use payment claim, execution lease, final-action fence, reconciliation, and notification paths stay authoritative.

- A Telegram user shares a bot deep link. The first accepted code binds an invited customer to one inviter before the invited customer's first confirmed deposit. Self-invites and customers with an earlier confirmed automatic or recorded Owner manual credit are excluded.
- A completed automatic credit needs both an executed deposit intent and a confirmed execution attempt with an exact Player credit match. A recorded Owner manual credit needs a completed manual case linked to the customer. The first such credit uses the invited customer's one-time eligibility slot. It earns the inviter the configured reward only when that first amount is at least 25 ETB. A smaller first credit cannot qualify later.
- The reward amount is copied into the immutable reward row when earned. Owner changes affect later rewards only. Rewards remain available until paid, without an expiry.
- A user with at least 25 ETB available can request the full available balance. The request captures the currently saved, verified KemerBet Player ID. A later selection change does not change or pause the request. One pending request reserves that balance. Owner credits outside FetanAgent and marks it paid, or rejects it to release the balance for a new request.

The private referral tables have row-level security and no direct grants to the bot, browser, or Owner roles. Narrow database functions re-resolve the Telegram identity or active Owner. Owner mutations require the existing authenticated Owner session, Origin and CSRF checks, and a confirmation step in the page.

## Release and rollback

Apply the referral migration before deploying the API, bot, and Owner page. No payment or execution switch changes are needed. The migration adds triggers only to completed-credit records; it does not replay historical deposits or turn on a new credit route. If the new application path must be rolled back, restore the previous API, bot, and Owner builds and leave earned rewards and pending requests intact for reconciliation. Do not delete or repay a pending request solely because a response was uncertain; refresh the Owner queue and check the outside KemerBet credit before deciding again.
