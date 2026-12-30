# Telegram deposit proof tracking

> **Archived September 2026 simulation release.** This describes the former dry-run proof
> tracking flow, not current customer deposit behavior. The staging API and bot named below have
> been retired. Do not deploy them or use this document for a release; consult the current
> [production runtime workflow](../.github/workflows/production-runtime.yml) and Owner
> controls for live state.

This was the first implemented slice of the
[Telegram-first deposit milestone](real-money-go-live-phases.md#next-delivery-milestone--telegram-deposit-from-submission-to-confirmed-result).
It made the amount-free dry-run proof submission trackable. It did not verify a payment,
create a financial job, or activate the KemerBet companion.

## Customer flow

1. A customer sends `/menu`, taps **💰 Deposit with TeleBirr**, and replies to the bot's prompt
   with the destination KemerBet Player ID on the first line and the TeleBirr transaction number on
   the next line. Sending `/deposit` opens the same prompt. The reply can contain a receipt URL or
   full SMS after the first Player-ID token; the bot extracts only one transaction-ID candidate.
   The legacy `/deposit telebirr PLAYER_ID TRANSACTION_ID` and CBE Birr commands remain accepted for
   compatibility, but are no longer shown as the normal customer path.
2. The acknowledgement displays a `p1.<opaque token>` tracking reference and a **Check status**
   button. No amount, raw payment reference, or Player ID is encoded into that reference.
3. The customer can press the button or send `/deposit_status p1.<opaque token>` in their private
   chat. Repeated checks and a restarted bot use the same persisted proof request.
4. In that simulation release, the response identified the payment provider and said the reference
   was received in staging. It explicitly stated that no payment was verified, credited, or moved.
   `/help` explained the button-first flow and that historical staging boundary.

An unknown request, a request belonging to another customer or Telegram identity, and an
unavailable request receive the same customer-facing status-unavailable response. A copied button
or tracking reference is not authorization to view a proof.

## TeleBirr receipt URL and SMS input

The bot uses the shared, versioned TeleBirr candidate extractor through its candidate-only export.
The guided prompt is a Telegram Force Reply and all required input arrives in one update, so the bot
does not retain a Player ID, reference, or draft in local memory. It accepts either two lines or a
Player-ID token followed by the bounded receipt text.
It scans both receipt paths and supported transaction/invoice labels, even when a pasted message
starts with a URL. Repeated occurrences of the same normalized ID produce one candidate. Distinct
candidates produce a fixed **More than one transaction ID was found. No proof was submitted.**
response; the customer must explicitly choose and resubmit one direct ID. The bot does not display
the candidate list, keep a draft in memory, or guess which payment the customer intended.

The complete command is bounded to 16 KiB of UTF-8 before parsing. Forbidden control characters,
malformed recognized reference contexts, short/overlong IDs, and non-ASCII or connected suffixes
fail closed instead of silently truncating or ignoring a conflicting reference. Ordinary sentence
punctuation and SMS line breaks remain supported. Unlabelled phone numbers, amounts, dates, and
words are not scanned as references. Direct-reference commands preserve their existing envelope
spelling so a repeated update remains byte-for-byte compatible with prior direct submissions.

Only the selected reference enters the existing signed `deposit_proof_command` envelope, where
the API encrypts and fingerprints it before database capture. The original SMS, URL, submitted
host, receiver name, claimed amount, and other receipt facts are not forwarded, echoed, or logged.
No customer URL is fetched. A receipt path on a customer-controlled host is only candidate text;
it is never provider authority. Extraction proves neither payment nor amount and cannot settle or
execute a deposit. CBE Birr remains direct-reference-only; photos, PDFs, OCR, and interactive
candidate-selection storage are not implemented by this slice.

This input extension adds no action kind, private database function, grant, migration, financial
switch, or live verifier connection. Accepted inputs receive the same persisted `p1.` proof and
customer-scoped status lookup as direct references.

## Request and identity boundary

The new `deposit_proof_status_command` carries only a canonical compact proof UUID token in addition
to the existing signed Telegram identity envelope. The API derives the actor from the recorded
private Telegram update; callers cannot supply a customer ID. The new private
`app.get_telegram_customer_deposit_proof(uuid,uuid)` function requires an active exact Telegram
identity, its private chat and conversation, and an original receipt binding that same identity to
the proof. It returns only the proof ID, provider code, fixed proof status, and submission time.

The function is read-only and executable only through the existing Player-actions role. It adds no
table access or financial write permission. The runtime catalog preflight now expects eleven exact
functions, including this getter. Invalid actor rejection and an empty owned-proof result map to
the same customer-facing unavailable outcome; malformed database results and transport errors
remain service failures without exposing database detail.

`p1.` tracking references and `dps1.` button callbacks identify proof requests. The existing
unprefixed `/deposit_status <token>` command continues to identify legacy deposit intents. The API
never retries a failed proof lookup against the deposit-intent getter, or treats the two IDs as
interchangeable. Both command and callback routes use the same authenticated proof lookup.

## Historical rollout and remaining work at that time

Release `8e46eabb770680cd4885a09815df7f8e0aec73e1` was deployed to the former staging API/bot.
The private status migration, exact eleven-function catalog, real bot identity, retained-queue
startup, and public HTTPS checks were verified on 2026-09-03. The supported commands are also
published in Telegram's private-chat command menu. See the
original Git history for exact GitHub runs, Supabase ledger mapping, availability deadline, and
limits of the checks.

At that release, the migration and API had to be deployed together because the exact runtime
function allowlist changed from ten to eleven. An old database failed the new preflight, and an
old API preflight rejected the added function. This compatibility note is historical, not a
deployment instruction for the retired staging API or bot.

Existing `deposit_proof_requests` are immutable simulation records. A later change to a runtime
financial switch does not turn these records into live requests or change their tracking status.
The later live intake must define its own explicit proof-to-verification-to-deposit lineage and
customer projection. It must not promote or backfill historical simulation proofs.

Saved Player-ID buttons, receiver instructions, file and OCR input, live verifier composition,
companion execution integration, and durable completion notifications remain separate
implementation work. Any later multi-step flow must persist its draft and exact-once step receipts
in the backend; it must not reinterpret registration text through a bot-local in-memory wizard. The
current one-reply prompt is only a stateless usability layer over the existing authenticated proof
action and neither claims nor substitutes for those capabilities.
