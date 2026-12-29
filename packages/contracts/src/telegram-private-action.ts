import type { CustomerDepositStatusProjection } from './customer-deposit-status.js';

/**
 * Versioned, private bot-to-API action envelope. It is intentionally separate from the metadata
 * inbox transport: it has a different URL, MIME type, authentication headers, HMAC domain, and
 * nonce-digest domain. This contract does not enable a route or a customer-facing action.
 */
export const TELEGRAM_PRIVATE_ACTION_PATH = '/internal/v1/telegram/private-action';
export const TELEGRAM_PRIVATE_ACTION_CONTENT_TYPE =
  'application/vnd.fetanagent.telegram-private-action+json';
export const TELEGRAM_PRIVATE_ACTION_KEY_ID = 'v1';
export const TELEGRAM_PRIVATE_ACTION_MAX_BODY_BYTES = 16 * 1024;
export const TELEGRAM_PRIVATE_ACTION_MAX_TIMESTAMP_SKEW_SECONDS = 60;
export const TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS = 64;
export const TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH = 22;
export const TELEGRAM_PRIVATE_ACTION_REFERENCE_MIN_CODE_POINTS = 5;
export const TELEGRAM_PRIVATE_ACTION_REFERENCE_MAX_CODE_POINTS = 128;
export const TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MIN_CODE_POINTS = 8;
export const TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MAX_CODE_POINTS = 32;

export const DEPOSIT_PROOF_PROVIDER_CODES = ['cbe_birr', 'telebirr', 'cbe_bank'] as const;
export type DepositProofProviderCode = (typeof DEPOSIT_PROOF_PROVIDER_CODES)[number];
export type ReceiverSmsProofProviderCode = Exclude<DepositProofProviderCode, 'cbe_bank'>;

export const TELEGRAM_PRIVATE_ACTION_HEADERS = {
  keyId: 'x-fetanagent-action-key-id',
  nonce: 'x-fetanagent-action-nonce',
  signature: 'x-fetanagent-action-signature',
  timestamp: 'x-fetanagent-action-timestamp',
} as const;

/**
 * A future durable nonce implementation must hash this exact domain-separated input, never store
 * the raw nonce, and never share the private-inbox nonce namespace.
 */
export const TELEGRAM_PRIVATE_ACTION_NONCE_DIGEST_DOMAIN =
  'fetanagent:telegram:private-action:nonce:v1';

export interface TelegramPrivateActionIdentity {
  readonly version: 1;
  readonly updateId: string;
  readonly telegramUserId: string;
  readonly privateChatId: string;
  readonly preferredLocale: 'en';
}

/**
 * These are the only customer action presentations this private contract understands. Raw
 * references are allowed only in the bounded deposit-reference command and must never be logged or
 * persisted without API-side protection. The envelope contains no attachment, raw database UUID,
 * or full Telegram Update.
 */
export type TelegramPrivateActionEnvelope =
  | {
      readonly version: 1;
      readonly kind: 'payment_instruction_record';
      readonly updateId: string;
      readonly privateChatId: string;
      readonly telegramMessageId: number;
    }
  | {
      readonly version: 1;
      readonly kind: 'payment_instruction_expiry_claim';
    }
  | {
      readonly version: 1;
      readonly kind: 'payment_instruction_expiry_complete';
      readonly instructionEventId: string;
      readonly leaseToken: string;
      readonly expiryResult: 'complete' | 'retry' | 'unavailable';
    }
  | {
      readonly version: 1;
      /** Bot process only; records the ID of its own temporary private-chat message. */
      readonly kind: 'deposit_temporary_record';
      readonly updateId: string;
      readonly privateChatId: string;
      readonly telegramMessageId: number;
    }
  | {
      readonly version: 1;
      readonly kind: 'deposit_temporary_cancel';
      readonly updateId: string;
      readonly privateChatId: string;
      readonly telegramMessageId: number;
    }
  | {
      readonly version: 1;
      readonly kind: 'deposit_temporary_cleanup_claim';
    }
  | {
      readonly version: 1;
      readonly kind: 'deposit_temporary_cleanup_complete';
      readonly updateId: string;
      readonly leaseToken: string;
      readonly deletionResult: 'deleted' | 'retry' | 'unavailable';
    }
  | {
      readonly version: 1;
      /** Bot-only durable intake. This is customer evidence, never payment authority. */
      readonly kind: 'deposit_media_enqueue';
      readonly updateId: string;
      readonly privateChatId: string;
      readonly fileId: string;
      readonly fileKind: 'photo' | 'image' | 'pdf';
      readonly fileSize: number | null;
      readonly caption: string | null;
      readonly promptPlayerId: string | null;
    }
  | { readonly version: 1; readonly kind: 'deposit_media_claim' }
  | {
      readonly version: 1;
      readonly kind: 'deposit_media_complete';
      readonly updateId: string;
      readonly leaseToken: string;
      readonly processingResult: 'complete' | 'retry';
    }
  | {
      readonly version: 1;
      /** Bot process only; no customer or Telegram Update is fabricated for this poll. */
      readonly kind: 'deposit_outcome_claim';
    }
  | {
      readonly version: 1;
      /** Read-only, bot-only check before an image reference becomes an immutable submission. */
      readonly kind: 'receiver_sms_screenshot_reference_probe';
      readonly providerCode: DepositProofProviderCode;
      readonly transactionReference: string;
    }
  | {
      readonly version: 1;
      readonly kind: 'deposit_outcome_complete';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly deliveryResult: 'sent' | 'retry' | 'unavailable';
      readonly telegramMessageId: number | null;
    }
  | {
      readonly version: 1;
      /** Bot process only; the database cutover is independently default-off. */
      readonly kind: 'player_validation_outcome_claim';
    }
  | {
      readonly version: 1;
      readonly kind: 'player_validation_outcome_complete';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly deliveryResult: 'sent' | 'retry' | 'unavailable';
      readonly telegramMessageId: number | null;
    }
  | { readonly version: 1; readonly kind: 'referral_notification_claim' }
  | {
      readonly version: 1;
      readonly kind: 'referral_notification_complete';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly deliveryResult: 'sent' | 'retry' | 'unavailable';
      readonly telegramMessageId: number | null;
    }
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'root_menu';
      /** Opaque referral code from a Telegram /start deep link. */
      readonly referralCode?: string;
    })
  | (TelegramPrivateActionIdentity & { readonly kind: 'referral_overview_command' })
  | (TelegramPrivateActionIdentity & { readonly kind: 'referral_payout_preview_command' })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'referral_payout_confirm_command';
      readonly confirmationToken: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'save_player_selection_command';
      readonly playerId: string;
    })
  | (TelegramPrivateActionIdentity & {
      /** Dormant intake only: a signed read-only Companion Find must decide this request later. */
      readonly kind: 'player_validation_request_command';
      readonly playerId: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'saved_telebirr_destination_command';
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'saved_cbe_sms_destination_command';
    })
  | (TelegramPrivateActionIdentity & {
      /** Fresh public availability is advisory; each requested receiver is rechecked by SQL. */
      readonly kind: 'saved_combined_destination_command';
      readonly providerCodes: readonly DepositProofProviderCode[];
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'saved_telebirr_proof_command';
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      /** A saved Player ID with an explicit SMS payment provider. */
      readonly kind: 'saved_receiver_sms_proof_command';
      readonly providerCode: ReceiverSmsProofProviderCode;
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'saved_cbe_bank_proof_command';
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      /** A bank-hosted v2 URL is a lookup candidate; only protected bank facts can authorize credit. */
      readonly kind: 'cbe_bank_v2_proof_command';
      readonly receiptUrl: string;
      /** Explicit Player selection, or omitted to use the existing saved-Player flow. */
      readonly playerId?: string;
      /** If the same message names an FT, the bank lookup must agree before intake. */
      readonly claimedReference?: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'player_registration_callback';
      /** Opaque, compact capability presentation; never log this raw value. */
      readonly callbackData: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'player_id_text';
      /** Customer input for a later reviewed database boundary; never log this raw value. */
      readonly playerId: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'telebirr_deposit_destination_command';
      /** Destination selection only; the database independently re-checks current eligibility. */
      readonly playerId: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'deposit_intent_command';
      /** Explicit account selection prevents ambiguity when one customer owns several Player IDs. */
      readonly playerId: string;
      /** Canonical customer-entered ETB decimal, converted to minor units only by the API. */
      readonly amountEtb: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'deposit_reference_command';
      /** Compact opaque UUID presentation. It is not authority and is never logged. */
      readonly depositToken: string;
      /** Raw trusted-memory reference. It is encrypted and blinded before persistence. */
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'deposit_proof_command';
      /** Exact allowlisted payment-provider identity; never inferred from customer material. */
      readonly providerCode: DepositProofProviderCode;
      /** Destination selection only. The submitting customer need not own this Player ID. */
      readonly playerId: string;
      /** Raw trusted-memory candidate; the API protects it before any database call. */
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      /** Explicit staging simulation; it never returns payable receiver details. */
      readonly kind: 'cbe_birr_dry_run_instruction_command';
      readonly playerId: string;
    })
  | (TelegramPrivateActionIdentity & {
      /** Synthetic staging proof bound to one earlier instruction token. */
      readonly kind: 'cbe_birr_bound_dry_run_proof_command';
      readonly instructionToken: string;
      readonly playerId: string;
      readonly transactionReference: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'deposit_proof_status_command';
      /** Compact proof UUID presentation; the API separately authorizes the submitting customer. */
      readonly proofToken: string;
    })
  | (TelegramPrivateActionIdentity & {
      readonly kind: 'deposit_status_command';
      /** Compact opaque UUID presentation. It is not authority and is never logged. */
      readonly depositToken: string;
    });

/**
 * Safe bot-visible result. It never contains a raw database UUID, raw callback token, or state.
 * The selected Player ID may be returned only for the authenticated private Telegram chat and is
 * rechecked before payment intake. A complete receiver reference is present only when the database
 * and API independently confirm that customer payments are currently accepted.
 */
export type TelegramPrivateActionResult =
  | {
      readonly version: 1;
      readonly outcome: 'payment_instruction_recorded';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'payment_instruction_expiry_none';
    }
  | {
      readonly version: 1;
      readonly outcome: 'payment_instruction_expiry_delivery';
      readonly instructionEventId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly telegramMessageId: number;
      readonly suppressMenu: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'payment_instruction_expiry_completed';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_temporary_recorded' | 'deposit_temporary_cancelled';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_temporary_cleanup_none';
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_temporary_cleanup_delivery';
      readonly updateId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly telegramMessageId: number;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_temporary_cleanup_completed';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_media_enqueued';
      readonly accepted: boolean;
      readonly newlyEnqueued: boolean;
    }
  | { readonly version: 1; readonly outcome: 'deposit_media_none' }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_media_delivery';
      readonly updateId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly fileId: string;
      readonly fileKind: 'photo' | 'image' | 'pdf';
      readonly fileSize: number | null;
      readonly caption: string | null;
      readonly selectedPlayerId: string | null;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_media_completed';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_outcome_none';
    }
  | {
      readonly version: 1;
      readonly outcome: 'receiver_sms_screenshot_reference_probe';
      /** Zero-based index in screenshotReferenceVariants; null means keep the OCR reading. */
      readonly correctionIndex: number | null;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_outcome_delivery';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly outcomeCode:
        | 'checking'
        | 'verified_waiting'
        | 'credited'
        | 'rejected'
        | 'wrong_receiver'
        | 'invalid_reference'
        | 'unrelated_receipt'
        | 'held_review'
        | 'older_pending'
        | 'old_rejected'
        | 'manual_review'
        | 'not_credited'
        | 'not_verified'
        | 'already_used'
        | 'cbe_bank_pdf_alternate'
        | 'cbe_bank_v2_alternate'
        | 'cbe_bank_support_unavailable'
        | 'review_needed'
        | 'review_correction';
      readonly amountMinor: string | null;
      readonly referenceMasked: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_outcome_completed';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_validation_outcome_none';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_validation_outcome_delivery';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly outcomeCode: 'selected' | 'review_required';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_validation_outcome_completed';
      readonly accepted: boolean;
    }
  | { readonly version: 1; readonly outcome: 'referral_notification_none' }
  | {
      readonly version: 1;
      readonly outcome: 'referral_notification_delivery';
      readonly notificationId: string;
      readonly leaseToken: string;
      readonly privateChatId: string;
      readonly outcomeCode: 'earned' | 'credited' | 'declined';
      readonly amountMinor: string;
      readonly availableMinor: string;
      readonly canRequestCredit: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_notification_completed';
      readonly accepted: boolean;
    }
  | {
      readonly version: 1;
      readonly outcome: 'menu';
      readonly callbackData: string;
      readonly selectedPlayerId: string | null;
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_overview';
      readonly enabled: boolean;
      readonly code: string;
      readonly rewardMinor: string;
      readonly minimumFirstDepositMinor: string;
      readonly minimumPayoutMinor: string;
      readonly invitedCount: number;
      readonly qualifiedCount: number;
      readonly earnedMinor: string;
      readonly availableMinor: string;
      readonly pendingMinor: string;
      readonly pendingPlayerId: string | null;
      readonly latestPayoutStatus: 'pending' | 'paid' | 'rejected' | null;
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_payout_preview';
      readonly status: 'pending' | 'paused' | 'below_minimum' | 'player_missing';
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_payout_preview';
      readonly status: 'ready';
      readonly amountMinor: string;
      readonly playerId: string;
      readonly confirmationToken: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_payout_request';
      readonly status: 'pending' | 'paid' | 'rejected';
      readonly amountMinor: string;
      readonly playerId: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'referral_payout_request';
      readonly status: 'paused' | 'below_minimum' | 'player_missing' | 'changed';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_selection_saved';
      readonly playerId: string;
    }
  | {
      readonly version: 1;
      /** The existing selected Player is unchanged. This is not KemerBet approval. */
      readonly outcome: 'player_validation_queued';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_selection_missing';
    }
  | {
      readonly version: 1;
      readonly outcome: 'awaiting_player_id';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_id_pending';
    }
  | {
      readonly version: 1;
      readonly outcome: 'player_id_exists';
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_deposit_preview';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly receiverAccountHolderName: string;
      readonly receiverAccountMasked: string;
      readonly acceptsPayments: false;
      readonly selectedPlayerId?: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_deposit_destination';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly receiverAccountHolderName: string;
      /** Complete digits for the authenticated customer's immediate payment instruction. */
      readonly receiverAccountReference: string;
      readonly receiverAccountMasked: string;
      readonly acceptsPayments: true;
      readonly selectedPlayerId?: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'cbe_sms_deposit_destination';
      readonly providerCode: 'cbe_birr';
      readonly providerName: 'CBE Birr';
      readonly receiverAccountHolderName: string;
      readonly receiverAccountReference: string;
      readonly receiverAccountMasked: string;
      readonly acceptsPayments: true;
      readonly selectedPlayerId: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'cbe_bank_deposit_destination';
      readonly providerCode: 'cbe_bank';
      readonly providerName: 'CBE Bank';
      readonly receiverAccountHolderName: string;
      readonly receiverAccountReference: string;
      readonly receiverAccountMasked: string;
      readonly acceptsPayments: true;
      readonly selectedPlayerId: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'combined_deposit_destination';
      readonly selectedPlayerId: string;
      readonly acceptsPayments: true;
      readonly receivers: readonly {
        readonly providerCode: DepositProofProviderCode;
        readonly providerName: 'TeleBirr' | 'CBE Birr' | 'CBE Bank';
        readonly receiverAccountHolderName: string;
        readonly receiverAccountReference: string;
        readonly receiverAccountMasked: string;
      }[];
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_deposit_destination_review';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly receiverAccountHolderName: string;
      /** Complete digits for an authenticated, activation-bound 25 ETB review. */
      readonly receiverAccountReference: string;
      readonly receiverAccountMasked: string;
      readonly amountMinor: '2500';
      readonly currencyCode: 'ETB';
      /** Review messages are deliberately not recognized as payment-proof reply prompts. */
      readonly acceptsPayments: false;
      readonly selectedPlayerId?: string;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_instructions';
      readonly depositToken: string;
      readonly amountMinor: string;
      readonly currencyCode: 'ETB';
      readonly providerName: 'CBE Birr';
      readonly receiverAccountHolderName: string;
      readonly receiverAccountMasked: string;
      readonly customerInstruction: string;
      readonly paymentDeadline: string;
      readonly depositStatus: CustomerDepositStatusProjection;
      readonly financialMode: 'dry_run' | 'live';
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_reference_received';
      readonly depositStatus: CustomerDepositStatusProjection;
      readonly financialMode: 'dry_run' | 'live';
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_proof_received';
      /** Compact opaque UUID presentation. It carries no reference, amount, or Player ID. */
      readonly proofToken: string;
      readonly providerCode: DepositProofProviderCode;
      readonly providerName: 'CBE Birr' | 'TeleBirr';
      readonly proofStatus: 'proof_received';
      readonly financialMode: 'dry_run';
    }
  | {
      readonly version: 1;
      readonly outcome: 'cbe_birr_dry_run_instruction_preview';
      readonly instructionToken: string;
      readonly expiresAt: string;
      readonly acceptsPayments: false;
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_proof_status';
      /** Compact opaque UUID presentation. It carries no reference, amount, or Player ID. */
      readonly proofToken: string;
      readonly providerCode: DepositProofProviderCode;
      readonly providerName: 'CBE Birr' | 'TeleBirr';
      readonly proofStatus: 'proof_received';
      readonly financialMode: 'dry_run';
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_shadow_verification_queued';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly proofStatus: 'verification_queued';
      readonly verificationMode: 'shadow_no_money';
    }
  | {
      readonly version: 1;
      /** A synthetic candidate was stored; no payment lookup or credit was attempted. */
      readonly outcome: 'telebirr_routine_candidate_recorded_no_money';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly proofStatus: 'untrusted_received';
      readonly verificationMode: 'not_started_no_money';
    }
  | {
      readonly version: 1;
      /** A real reference is untrusted until the paired phone verifies its official receipt. */
      readonly outcome: 'telebirr_routine_candidate_recorded_paid_pending';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly proofStatus: 'pending_verification';
      readonly verificationMode: 'phone_receipt_pending';
    }
  | {
      readonly version: 1;
      readonly outcome: 'receiver_sms_candidate_received';
      readonly providerCode: ReceiverSmsProofProviderCode;
      readonly providerName: 'CBE Birr' | 'TeleBirr';
      readonly matchStatus:
        'pending_sms' | 'ready' | 'older_review' | 'held_review' | 'already_used';
      /** Present on the current API; absent during a rolling server upgrade. */
      readonly duplicateState?:
        | 'none'
        | 'credited'
        | 'same_account_pending'
        | 'other_account_pending'
        | 'closed'
        | 'recorded_elsewhere';
    }
  | {
      readonly version: 1;
      readonly outcome: 'cbe_bank_candidate_received';
      readonly providerCode: 'cbe_bank';
      readonly providerName: 'CBE Bank';
      readonly matchStatus: 'pending_lookup' | 'already_used';
      /** Present when the protected FT was already recorded, credited, or retried after source failure. */
      readonly duplicateState?:
        | 'credited'
        | 'same_account_pending'
        | 'other_account_pending'
        | 'closed'
        | 'recorded_elsewhere'
        | 'owner_review'
        | 'pdf_alternate_needed'
        | 'v2_alternate_needed'
        | 'both_sources_unavailable';
    }
  | {
      readonly version: 1;
      /** The official v2 source could not be read; request a canonical FT without rejecting payment. */
      readonly outcome: 'cbe_bank_v2_reference_needed';
    }
  | {
      readonly version: 1;
      /** A matched FT already has a durable support notice, so do not send a second prompt. */
      readonly outcome: 'cbe_bank_v2_support_queued';
    }
  | {
      readonly version: 1;
      /** The official v2 token was conclusively absent or invalid; no payment claim was made. */
      readonly outcome: 'cbe_bank_v2_invalid_receipt';
    }
  | {
      readonly version: 1;
      /** A customer-supplied FT differs from the official v2 payment reference; no claim was made. */
      readonly outcome: 'cbe_bank_v2_reference_conflict';
    }
  | {
      readonly version: 1;
      /** The official v2 receipt is readable but its bank status is not completed. */
      readonly outcome: 'cbe_bank_v2_not_completed';
    }
  | {
      readonly version: 1;
      /** Only this Telegram customer has a prior executed paid intent for this reference. */
      readonly outcome: 'telebirr_routine_candidate_already_used';
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly proofStatus: 'already_used';
      readonly verificationMode: 'same_customer_completed_ledger';
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_live_verification_queued';
      /** Compact opaque UUID presentation. It carries no reference, amount, or Player ID. */
      readonly proofToken: string;
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      readonly depositStatus: CustomerDepositStatusProjection;
      readonly financialMode: 'live';
    }
  | {
      readonly version: 1;
      readonly outcome: 'telebirr_live_deposit_status';
      /** Compact opaque UUID presentation. It carries no reference, amount, or Player ID. */
      readonly proofToken: string;
      readonly providerCode: 'telebirr';
      readonly providerName: 'TeleBirr';
      /** Amount is disclosed only after authoritative verification produced a settlement candidate. */
      readonly amountMinor: string | null;
      readonly currencyCode: 'ETB' | null;
      readonly depositStatus: CustomerDepositStatusProjection;
      readonly financialMode: 'live';
    }
  | {
      readonly version: 1;
      readonly outcome: 'deposit_status';
      readonly amountMinor: string;
      readonly currencyCode: 'ETB';
      readonly depositStatus: CustomerDepositStatusProjection;
    }
  | {
      readonly version: 1;
      readonly outcome:
        | 'invalid_player_id'
        | 'restart_required'
        | 'menu_required'
        | 'deposit_input_invalid'
        | 'deposit_status_unavailable'
        | 'deposit_unavailable';
    };

export interface TelegramPrivateActionSignatureInput {
  readonly timestamp: string;
  readonly nonce: string;
  readonly bodyByteLength: number;
  readonly bodySha256: string;
}

/**
 * This exact text is HMAC-signed by the future bot-side action transport and verified by the API.
 * The digest is calculated over the exact transmitted bytes, never a re-serialized JSON object.
 */
export function telegramPrivateActionSignatureInput(
  input: TelegramPrivateActionSignatureInput,
): string {
  return [
    'fetanagent-bot-api-private-action-v1',
    'POST',
    TELEGRAM_PRIVATE_ACTION_PATH,
    TELEGRAM_PRIVATE_ACTION_KEY_ID,
    input.timestamp,
    input.nonce,
    input.bodyByteLength.toString(),
    input.bodySha256,
  ].join('\n');
}

export function telegramPrivateActionNonceDigestInput(nonce: string): string {
  return `${TELEGRAM_PRIVATE_ACTION_NONCE_DIGEST_DOMAIN}\n${nonce}`;
}

/**
 * The transport's safe log projection intentionally excludes every customer-entered or opaque
 * action field. A caller must not substitute this for authorization or persistence.
 */
export function redactTelegramPrivateActionForLog(action: TelegramPrivateActionEnvelope): {
  readonly version: 1;
  readonly kind: TelegramPrivateActionEnvelope['kind'];
  readonly preferredLocale: 'en';
  readonly customerInputPresent: boolean;
} {
  return {
    version: action.version,
    kind: action.kind,
    preferredLocale: 'preferredLocale' in action ? action.preferredLocale : 'en',
    customerInputPresent:
      action.kind !== 'root_menu' &&
      action.kind !== 'referral_overview_command' &&
      action.kind !== 'referral_payout_preview_command' &&
      action.kind !== 'deposit_outcome_claim' &&
      action.kind !== 'deposit_outcome_complete' &&
      action.kind !== 'deposit_media_claim' &&
      action.kind !== 'deposit_media_complete' &&
      action.kind !== 'deposit_media_enqueue' &&
      action.kind !== 'player_validation_outcome_claim' &&
      action.kind !== 'player_validation_outcome_complete' &&
      action.kind !== 'referral_notification_claim' &&
      action.kind !== 'referral_notification_complete' &&
      !action.kind.startsWith('deposit_temporary_') &&
      !action.kind.startsWith('payment_instruction_'),
  };
}
