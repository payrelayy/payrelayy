import {
  TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH,
  TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_REFERENCE_MAX_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_REFERENCE_MIN_CODE_POINTS,
  parseTelegramDepositProofStatusCallback,
  parseTelegramDepositProofTrackingHandle,
  parseTelegramPlayerRegistrationCapabilityCallback,
  type TelegramPrivateActionEnvelope,
  type TelegramPrivateActionIdentity,
  type TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { normalizeLocale } from '@fetanagent/i18n';
import type { TelebirrCandidateSourceKind } from '@fetanagent/telebirr-verification-foundation/candidate-extraction';

import {
  isBoundedTelegramDepositProofText,
  reduceTelegramAutoReceiverSmsProofInput,
  reduceTelegramAutoDepositProofInput,
  reduceTelegramDepositProofInput,
} from './telegram-deposit-proof-input.js';
import {
  TELEGRAM_CHANGE_PLAYER_CALLBACK_DATA,
  TELEGRAM_GUIDED_TELEBIRR_CALLBACK_DATA,
  TELEGRAM_GUIDED_CBE_CALLBACK_DATA,
  TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA,
  parseTelegramCombinedPaymentPromptReply,
  isTelegramCbeSmsPaymentPromptReply,
  isTelegramGuidedDepositPromptReply,
  isTelegramGuidedDepositPlayerPromptReply,
  parseTelegramGuidedDepositInput,
  parseTelegramGuidedDepositPlayerInput,
  parseTelegramTelebirrPaymentPromptReply,
} from './telegram-guided-deposit.js';
import {
  KEMERBET_ACCOUNT_INPUT_POLICY,
  ONEWIN_ACCOUNT_INPUT_POLICY,
  parseStandalonePlatformAccountId,
} from './platform-account-input.js';
import {
  ONEWIN_PLATFORM_CODE,
  TELEGRAM_KEMERBET_MENU_CALLBACK_DATA,
  TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA,
  TELEGRAM_ONEWIN_MENU_CALLBACK_DATA,
  TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA,
  TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
  onewinPaymentProviderFromCallback,
  type OnewinPaymentProviderCode,
} from './telegram-onewin-account.js';
import type {
  OnewinCombinedProofCandidate,
  OnewinSessionProofCandidate,
} from './telegram-onewin-proof-candidate.js';

export interface TelegramPrivateActionMetadata {
  readonly updateId: number;
  readonly chat: { readonly id: number; readonly type: string } | undefined;
  readonly from:
    | {
        readonly id: number;
        readonly isBot: boolean;
        readonly languageCode: string | undefined;
      }
    | undefined;
}

export interface TelegramRootMenuMetadata extends TelegramPrivateActionMetadata {
  /** This is reduced locally and is never placed in the private action envelope. */
  readonly command: string | undefined;
}

export interface TelegramPlayerRegistrationCallbackMetadata extends TelegramPrivateActionMetadata {
  readonly callbackData: unknown;
}

export interface TelegramPlayerIdTextMetadata extends TelegramPrivateActionMetadata {
  readonly text: unknown;
}

export interface TelegramDepositCommandMetadata extends TelegramPrivateActionMetadata {
  readonly command: unknown;
}

export interface TelegramGuidedDepositReplyMetadata extends TelegramPrivateActionMetadata {
  readonly text: unknown;
  readonly replyToMessage: unknown;
  readonly playerValidationEnabled?: boolean;
}

export interface TelegramStandalonePlayerIdMetadata extends TelegramPrivateActionMetadata {
  readonly text: unknown;
  readonly playerValidationEnabled?: boolean;
}

export interface TelegramGuidedDepositMediaMetadata extends TelegramPrivateActionMetadata {
  readonly replyToMessage: unknown;
  readonly caption: unknown;
  readonly extractedText: string;
  readonly sourceKind: Extract<TelebirrCandidateSourceKind, 'ocr_text' | 'pdf_text'>;
}

export type TelegramGuidedDepositDestinationSubmission =
  | {
      readonly kind: 'action';
      readonly action: Extract<
        TelegramPrivateActionEnvelope,
        { kind: 'save_player_selection_command' | 'player_validation_request_command' }
      >;
    }
  | { readonly kind: 'invalid_input' };

const MAXIMUM_TELEGRAM_IDENTIFIER = 9_007_199_254_740_991;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001F\u007F]/u;
const ETB_AMOUNT_PATTERN = /^(?:[1-9][0-9]{0,7})(?:\.[0-9]{1,2})?$/u;
const COMPACT_UUID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;

function isSafeTelegramIdentifier(value: number, permitsZero: boolean): boolean {
  return (
    Number.isSafeInteger(value) &&
    value <= MAXIMUM_TELEGRAM_IDENTIFIER &&
    (permitsZero ? value >= 0 : value > 0)
  );
}

function toTelegramPrivateActionIdentity(
  metadata: TelegramPrivateActionMetadata,
): TelegramPrivateActionIdentity | undefined {
  const { chat, from } = metadata;
  if (
    !chat ||
    !from ||
    chat.type !== 'private' ||
    from.isBot ||
    chat.id !== from.id ||
    !isSafeTelegramIdentifier(metadata.updateId, true) ||
    !isSafeTelegramIdentifier(from.id, false) ||
    !isSafeTelegramIdentifier(chat.id, false)
  ) {
    return undefined;
  }

  return {
    version: 1,
    updateId: metadata.updateId.toString(),
    telegramUserId: from.id.toString(),
    privateChatId: chat.id.toString(),
    // Every unsupported Telegram locale deliberately reduces to the product's English-only
    // customer-facing locale. The original language code never crosses this boundary.
    preferredLocale: normalizeLocale(from.languageCode),
  };
}

function validPlayerIdText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

/** Recognize only a private, exact `/deposit` command prefix for fixed invalid-input handling. */
export function isRecognizedTelegramDepositCommand(
  metadata: TelegramDepositCommandMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    typeof metadata.command === 'string' &&
    /^\/deposit(?:\s|$)/u.test(metadata.command)
  );
}

/** Recognize status requests so malformed handles receive the same generic unavailable reply. */
export function isRecognizedTelegramDepositStatusCommand(
  metadata: TelegramDepositCommandMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    typeof metadata.command === 'string' &&
    /^\/deposit_status(?:\s|$)/u.test(metadata.command)
  );
}

export function isRecognizedTelegramDepositProofStatusCallback(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    typeof metadata.callbackData === 'string' &&
    /^dps1(?:\.|$)/u.test(metadata.callbackData)
  );
}

/** The fixed callback opens a prompt only; it is not an action capability or API request. */
export function isTelegramGuidedDepositStartCallback(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    (metadata.callbackData === TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA ||
      metadata.callbackData === TELEGRAM_GUIDED_TELEBIRR_CALLBACK_DATA ||
      metadata.callbackData === TELEGRAM_GUIDED_CBE_CALLBACK_DATA)
  );
}

export function isTelegramCbeSmsDepositStartCallback(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    metadata.callbackData === TELEGRAM_GUIDED_CBE_CALLBACK_DATA
  );
}

export function isTelegramCbeSmsDepositStartCommand(
  metadata: TelegramDepositCommandMetadata,
): boolean {
  return toTelegramPrivateActionIdentity(metadata) !== undefined && metadata.command === '/cbe';
}

export function isTelegramSavedPlayerChangeCallback(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    metadata.callbackData === TELEGRAM_CHANGE_PLAYER_CALLBACK_DATA
  );
}

/** These reducers are inert until a separate default-off 1win customer-flow gate is enabled. */
export function reduceOnewinMenuCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_platform_select_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.callbackData === TELEGRAM_ONEWIN_MENU_CALLBACK_DATA
    ? { ...identity, kind: 'onewin_platform_select_command' }
    : undefined;
}

/** A deposit click only rereads server-owned selected ID and admitted method availability. */
export function reduceOnewinDepositMenuCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_platform_select_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.callbackData === TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA
    ? { ...identity, kind: 'onewin_platform_select_command' }
    : undefined;
}

export function reduceOnewinMethodCallback(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): OnewinPaymentProviderCode | undefined {
  return toTelegramPrivateActionIdentity(metadata)
    ? onewinPaymentProviderFromCallback(metadata.callbackData)
    : undefined;
}

/** SQL rechecks method readiness and reserves the exact receiver before any instructions. */
export function reduceOnewinPaymentMethodCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_payment_method_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const providerCode = identity
    ? onewinPaymentProviderFromCallback(metadata.callbackData)
    : undefined;
  return identity && providerCode
    ? { ...identity, kind: 'onewin_payment_method_command', providerCode }
    : undefined;
}

/** A single 1win Deposit click asks SQL for every currently ready receiver. */
export function reduceOnewinCombinedDepositCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_combined_start_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.callbackData === TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA
    ? { ...identity, kind: 'onewin_combined_start_command' }
    : undefined;
}

export function reduceOnewinCombinedStartAction(
  metadata: TelegramPrivateActionMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_combined_start_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'onewin_combined_start_command' } : undefined;
}

export function reduceOnewinMenuCommandAction(
  metadata: TelegramRootMenuMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_platform_select_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.command === '/onewin'
    ? { ...identity, kind: 'onewin_platform_select_command' }
    : undefined;
}

export function reduceOnewinUserIdBeginCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_user_id_begin_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.callbackData === TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA
    ? { ...identity, kind: 'onewin_user_id_begin_command' }
    : undefined;
}

export function reduceOnewinSavedUserIdChangeCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
):
  | Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_saved_user_id_change_begin_command' }>
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity && metadata.callbackData === TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA
    ? { ...identity, kind: 'onewin_saved_user_id_change_begin_command' }
    : undefined;
}

/** Probe is read-only and does not consume the update before the legacy ID router runs. */
export function reduceOnewinCaptureProbeAction(
  metadata: TelegramPlayerIdTextMetadata,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_capture_probe_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'onewin_capture_probe_command' } : undefined;
}

/** Read-only and non-consuming: the same Telegram update may then submit its proof. */
export function reduceOnewinPaymentSessionProbeAction(
  metadata: TelegramPrivateActionMetadata,
):
  | Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_payment_session_probe_command' }>
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'onewin_payment_session_probe_command' } : undefined;
}

/** Read-only and non-consuming: only the server can describe this chat's bound session. */
export function reduceOnewinPaymentSessionDescriptorAction(
  metadata: TelegramPrivateActionMetadata,
):
  | Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_payment_session_descriptor_command' }>
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'onewin_payment_session_descriptor_command' } : undefined;
}

/** Read-only platform choice; numeric shape alone never chooses the destination platform. */
export function reduceDepositPlatformModeProbeAction(
  metadata: TelegramPrivateActionMetadata,
):
  | Extract<TelegramPrivateActionEnvelope, { kind: 'deposit_platform_mode_probe_command' }>
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'deposit_platform_mode_probe_command' } : undefined;
}

/** An explicit KemerBet choice cancels only a nonfinancial 1win selection capture. */
export function reduceKemerbetPlatformSelectAction(
  metadata: TelegramPrivateActionMetadata,
):
  Extract<TelegramPrivateActionEnvelope, { kind: 'kemerbet_platform_select_command' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'kemerbet_platform_select_command' } : undefined;
}

export function reduceKemerbetMenuCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
):
  Extract<TelegramPrivateActionEnvelope, { kind: 'kemerbet_platform_select_command' }> | undefined {
  return metadata.callbackData === TELEGRAM_KEMERBET_MENU_CALLBACK_DATA
    ? reduceKemerbetPlatformSelectAction(metadata)
    : undefined;
}

/** Convert an extracted text candidate into a signed proof action for the original session. */
export function reduceOnewinTextProofAction(
  metadata: TelegramPrivateActionMetadata,
  descriptor: Extract<
    TelegramPrivateActionResult,
    { readonly outcome: 'onewin_payment_session_descriptor' }
  >,
  candidate: OnewinSessionProofCandidate,
):
  | Extract<
      TelegramPrivateActionEnvelope,
      { kind: 'onewin_payment_reference_command' | 'onewin_cbe_bank_v2_command' }
    >
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    (descriptor.status !== 'active' && descriptor.status !== 'proof_pending') ||
    (candidate.kind !== 'reference_candidate' && candidate.kind !== 'cbe_bank_v2_candidate') ||
    candidate.sourceKind !== 'sms' ||
    candidate.sessionToken !== descriptor.sessionToken ||
    candidate.providerCode !== descriptor.providerCode
  )
    return undefined;
  // A pending wallet proof may repeat its exact reference while waiting for a signed SMS.
  // After a bank FT, only an official v2 receipt may enrich the original candidate.
  if (
    descriptor.status === 'proof_pending' &&
    descriptor.providerCode === 'cbe_bank' &&
    candidate.kind !== 'cbe_bank_v2_candidate'
  )
    return undefined;
  if (candidate.kind === 'reference_candidate')
    return {
      ...identity,
      kind: 'onewin_payment_reference_command',
      sessionToken: candidate.sessionToken,
      providerCode: candidate.providerCode,
      proofKind: 'text',
      transactionReference: candidate.transactionReference,
    };
  if (candidate.kind === 'cbe_bank_v2_candidate')
    return {
      ...identity,
      kind: 'onewin_cbe_bank_v2_command',
      sessionToken: candidate.sessionToken,
      proofKind: 'v2_link',
      receiptUrl: candidate.receiptUrl,
      ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
    };
  return undefined;
}

/** The reference nominates one frozen method; SQL independently checks the request and source. */
export function reduceOnewinCombinedTextProofAction(
  metadata: TelegramPrivateActionMetadata,
  descriptor: Extract<
    TelegramPrivateActionResult,
    {
      readonly outcome: 'onewin_payment_session_descriptor';
      readonly status:
        | 'combined_active'
        | 'combined_proof_pending'
        | 'combined_expired_review'
        | 'combined_correction_pending';
    }
  >,
  candidate: OnewinCombinedProofCandidate,
):
  | Extract<
      TelegramPrivateActionEnvelope,
      { kind: 'onewin_combined_reference_command' | 'onewin_combined_cbe_bank_v2_command' }
    >
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    (descriptor.status !== 'combined_active' &&
      descriptor.status !== 'combined_proof_pending' &&
      descriptor.status !== 'combined_expired_review') ||
    (candidate.kind !== 'reference_candidate' && candidate.kind !== 'cbe_bank_v2_candidate') ||
    candidate.sourceKind !== 'sms' ||
    candidate.requestToken !== descriptor.requestToken
  )
    return undefined;
  if (candidate.kind === 'reference_candidate')
    return {
      ...identity,
      kind: 'onewin_combined_reference_command',
      requestToken: candidate.requestToken,
      providerCode: candidate.providerCode,
      proofKind: 'text',
      transactionReference: candidate.transactionReference,
    };
  return {
    ...identity,
    kind: 'onewin_combined_cbe_bank_v2_command',
    requestToken: candidate.requestToken,
    proofKind: 'v2_link',
    receiptUrl: candidate.receiptUrl,
    ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
  };
}

export function reduceOnewinCombinedMediaEnqueueAction(
  metadata: TelegramPrivateActionMetadata,
  requestToken: string,
  media: {
    readonly fileId: string;
    readonly kind: 'photo' | 'image' | 'pdf';
    readonly fileSize: number | undefined;
  },
  caption: string | null,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_combined_media_enqueue' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || !/^[A-Za-z0-9_-]{22}$/u.test(requestToken)) return undefined;
  return {
    ...identity,
    kind: 'onewin_combined_media_enqueue',
    requestToken,
    fileId: media.fileId,
    fileKind: media.kind,
    fileSize: media.fileSize ?? null,
    caption,
  };
}

export function reduceOnewinCombinedLeasedMediaProofAction(
  delivery: {
    readonly updateId: string;
    readonly leaseToken: string;
    readonly requestToken: string;
  },
  candidate: OnewinCombinedProofCandidate,
):
  | Extract<
      TelegramPrivateActionEnvelope,
      {
        kind:
          | 'onewin_combined_media_reference_candidate'
          | 'onewin_combined_media_cbe_bank_v2_candidate';
      }
    >
  | undefined {
  if (
    !/^(?:0|[1-9][0-9]{0,15})$/u.test(delivery.updateId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      delivery.leaseToken,
    ) ||
    (candidate.kind !== 'reference_candidate' && candidate.kind !== 'cbe_bank_v2_candidate') ||
    candidate.sourceKind === 'sms' ||
    candidate.requestToken !== delivery.requestToken
  )
    return undefined;
  if (candidate.kind === 'reference_candidate')
    return {
      version: 1,
      kind: 'onewin_combined_media_reference_candidate',
      updateId: delivery.updateId,
      leaseToken: delivery.leaseToken,
      providerCode: candidate.providerCode,
      transactionReference: candidate.transactionReference,
    };
  return {
    version: 1,
    kind: 'onewin_combined_media_cbe_bank_v2_candidate',
    updateId: delivery.updateId,
    leaseToken: delivery.leaseToken,
    receiptUrl: candidate.receiptUrl,
    ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
  };
}

/** The API atomically binds this Telegram media update to the selected 1win payment session. */
export function reduceOnewinMediaEnqueueAction(
  metadata: TelegramPrivateActionMetadata,
  session: { readonly sessionToken: string; readonly providerCode: OnewinPaymentProviderCode },
  media: {
    readonly fileId: string;
    readonly kind: 'photo' | 'image' | 'pdf';
    readonly fileSize: number | undefined;
  },
  caption: string | null,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_media_enqueue' }> | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || !/^[A-Za-z0-9_-]{22}$/u.test(session.sessionToken)) return undefined;
  return {
    ...identity,
    kind: 'onewin_media_enqueue',
    sessionToken: session.sessionToken,
    providerCode: session.providerCode,
    fileId: media.fileId,
    fileKind: media.kind,
    fileSize: media.fileSize ?? null,
    caption,
  };
}

/** A leased media proof action never reselects the customer's current account or platform. */
export function reduceOnewinLeasedMediaProofAction(
  delivery: { readonly updateId: string; readonly leaseToken: string },
  session: { readonly sessionToken: string; readonly providerCode: OnewinPaymentProviderCode },
  candidate: OnewinSessionProofCandidate,
):
  | Extract<
      TelegramPrivateActionEnvelope,
      { kind: 'onewin_media_reference_candidate' | 'onewin_media_cbe_bank_v2_candidate' }
    >
  | undefined {
  if (
    !/^(?:0|[1-9][0-9]{0,15})$/u.test(delivery.updateId) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      delivery.leaseToken,
    ) ||
    (candidate.kind !== 'reference_candidate' && candidate.kind !== 'cbe_bank_v2_candidate') ||
    candidate.sourceKind === 'sms' ||
    candidate.sessionToken !== session.sessionToken ||
    candidate.providerCode !== session.providerCode
  )
    return undefined;
  if (candidate.kind === 'reference_candidate')
    return {
      version: 1,
      kind: 'onewin_media_reference_candidate',
      updateId: delivery.updateId,
      leaseToken: delivery.leaseToken,
      transactionReference: candidate.transactionReference,
    };
  return {
    version: 1,
    kind: 'onewin_media_cbe_bank_v2_candidate',
    updateId: delivery.updateId,
    leaseToken: delivery.leaseToken,
    receiptUrl: candidate.receiptUrl,
    ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
  };
}

/** Only call after a durable server check says this chat has an active 1win capture. */
export function reduceOnewinUserIdTextAction(
  metadata: TelegramPlayerIdTextMetadata,
  serverConfirmedCaptureActive: boolean,
): Extract<TelegramPrivateActionEnvelope, { kind: 'onewin_user_id_text_command' }> | undefined {
  if (serverConfirmedCaptureActive !== true) return undefined;
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;
  const userId = parseStandalonePlatformAccountId(
    metadata.text,
    ONEWIN_PLATFORM_CODE,
    ONEWIN_ACCOUNT_INPUT_POLICY,
  );
  return userId && /^[1-9][0-9]{0,14}$/u.test(userId)
    ? { ...identity, kind: 'onewin_user_id_text_command', userId }
    : undefined;
}

export function reduceTelegramSavedTelebirrDestinationAction(
  metadata: TelegramPrivateActionMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'saved_telebirr_destination_command' } : undefined;
}

export function reduceTelegramSavedCbeSmsDestinationAction(
  metadata: TelegramPrivateActionMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'saved_cbe_sms_destination_command' } : undefined;
}

export function reduceTelegramSavedCombinedDestinationAction(
  metadata: TelegramPrivateActionMetadata,
  methods: { readonly telebirr: boolean; readonly cbe_birr: boolean; readonly cbe_bank?: boolean },
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;
  const providerCodes = [
    ...(methods.telebirr ? ['telebirr' as const] : []),
    ...(methods.cbe_birr ? ['cbe_birr' as const] : []),
    ...(methods.cbe_bank ? ['cbe_bank' as const] : []),
  ];
  return providerCodes.length > 0
    ? { ...identity, kind: 'saved_combined_destination_command', providerCodes }
    : undefined;
}

/** `/deposit` is the discoverable guided entry point; argument-bearing legacy commands still work. */
export function isTelegramGuidedDepositStartCommand(
  metadata: TelegramDepositCommandMetadata,
): boolean {
  return toTelegramPrivateActionIdentity(metadata) !== undefined && metadata.command === '/deposit';
}

/** Help contains no customer data and is available only in the matching private chat. */
export function isTelegramPrivateHelpCommand(metadata: TelegramDepositCommandMetadata): boolean {
  return toTelegramPrivateActionIdentity(metadata) !== undefined && metadata.command === '/help';
}

export function isTelegramSavedPlayerChangeCommand(
  metadata: TelegramDepositCommandMetadata,
): boolean {
  return (
    toTelegramPrivateActionIdentity(metadata) !== undefined &&
    metadata.command === '/change_player_id'
  );
}

/**
 * Reduce only the exact root-menu commands. This is a pure local reducer; it is not wired to a
 * grammY handler, polling loop, HTTP client, or dispatcher.
 */
export function reduceTelegramRootMenuAction(
  metadata: TelegramRootMenuMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const referral = /^\/start r_([0-9a-f]{32})$/u.exec(metadata.command ?? '');
  if (metadata.command !== '/start' && metadata.command !== '/menu' && !referral) return undefined;
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;
  if (metadata.command === '/start' || metadata.command === '/menu')
    return { ...identity, kind: 'root_menu' };
  return referral?.[1] ? { ...identity, kind: 'root_menu', referralCode: referral[1] } : undefined;
}

export function reduceTelegramReferralCommandAction(
  metadata: TelegramRootMenuMetadata,
): TelegramPrivateActionEnvelope | undefined {
  if (metadata.command !== '/invite') return undefined;
  const identity = toTelegramPrivateActionIdentity(metadata);
  return identity ? { ...identity, kind: 'referral_overview_command' } : undefined;
}

export function reduceTelegramReferralCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.callbackData !== 'string') return undefined;
  if (metadata.callbackData === 'rwp1.preview')
    return { ...identity, kind: 'referral_payout_preview_command' };
  const confirmation = /^rwp1\.confirm\.([0-9a-f]{32})$/u.exec(metadata.callbackData);
  return confirmation?.[1]
    ? { ...identity, kind: 'referral_payout_confirm_command', confirmationToken: confirmation[1] }
    : undefined;
}

/**
 * Reduce a structurally valid opaque capability callback. The raw callback remains strictly
 * in-memory for a later reviewed API boundary and must never be logged or treated as authority.
 */
export function reduceTelegramPlayerRegistrationCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    typeof metadata.callbackData !== 'string' ||
    !parseTelegramPlayerRegistrationCapabilityCallback(metadata.callbackData)
  ) {
    return undefined;
  }

  return {
    ...identity,
    kind: 'player_registration_callback',
    callbackData: metadata.callbackData,
  };
}

/** Re-checking a proof always goes to the API with the caller's private-chat identity. */
export function reduceTelegramDepositProofStatusCallbackAction(
  metadata: TelegramPlayerRegistrationCallbackMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const proofToken = parseTelegramDepositProofStatusCallback(metadata.callbackData);
  return identity && proofToken
    ? { ...identity, kind: 'deposit_proof_status_command', proofToken }
    : undefined;
}

/**
 * Reduce bounded, control-character-free Player ID text without attempting platform validation
 * or normalization. A later private database wrapper remains the authority for both.
 */
export function reduceTelegramPlayerIdTextAction(
  metadata: TelegramPlayerIdTextMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || !validPlayerIdText(metadata.text)) return undefined;

  return {
    ...identity,
    kind: 'player_id_text',
    playerId: metadata.text,
  };
}

/** Recognize one eight-digit Player ID in a private message without treating prose as proof. */
export function reduceTelegramStandalonePlayerIdSubmission(
  metadata: TelegramStandalonePlayerIdMetadata,
):
  | Extract<
      TelegramPrivateActionEnvelope,
      { kind: 'save_player_selection_command' | 'player_validation_request_command' }
    >
  | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;
  const playerId = parseStandalonePlatformAccountId(
    metadata.text,
    'kemerbet',
    KEMERBET_ACCOUNT_INPUT_POLICY,
  );
  if (!playerId) return undefined;
  return {
    ...identity,
    kind: metadata.playerValidationEnabled
      ? 'player_validation_request_command'
      : 'save_player_selection_command',
    playerId,
  };
}

/**
 * Save the Player ID only after a reply to the exact bot prompt. Payment instructions are fetched
 * by a separate user action, so a failed save cannot disclose or start a payment destination.
 */
export function reduceTelegramGuidedDepositDestinationSubmission(
  metadata: TelegramGuidedDepositReplyMetadata,
): TelegramGuidedDepositDestinationSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || !isTelegramGuidedDepositPlayerPromptReply(metadata.replyToMessage)) {
    return undefined;
  }
  const playerId = parseTelegramGuidedDepositPlayerInput(metadata.text);
  if (!playerId) return { kind: 'invalid_input' };
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: metadata.playerValidationEnabled
        ? 'player_validation_request_command'
        : 'save_player_selection_command',
      playerId,
    },
  };
}

/** Classify CBE Birr material before the legacy TeleBirr reducer can interpret its reference. */
export function isCbeBirrReceiptText(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    /(?:cbepay1\.cbe\.com\.et|\bCBE\s?Birr\b|\bCredit Account\b)/iu.test(text)
  );
}

/** CBE Birr proof identifies only a reference; the receiving phone SMS supplies amount and time. */
export function reduceTelegramSavedCbeSmsProofSubmission(
  metadata: TelegramDepositCommandMetadata,
  autoDetectProvider = false,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const command = metadata.command;
  if (!identity || typeof command !== 'string') return undefined;
  const explicit = /^\/cbe\s+([\s\S]+)$/u.exec(command);
  if (command.startsWith('/') && !explicit) return undefined;
  const inputText = explicit?.[1] ?? (isCbeBirrReceiptText(command) ? command : undefined);
  if (inputText === undefined) return undefined;
  const proof = autoDetectProvider
    ? reduceTelegramAutoReceiverSmsProofInput(inputText)
    : reduceTelegramDepositProofInput('cbe_birr', inputText);
  if (proof.kind !== 'candidate') return proof;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'saved_receiver_sms_proof_command',
      providerCode:
        'providerCode' in proof &&
        (proof.providerCode === 'telebirr' || proof.providerCode === 'cbe_birr')
          ? proof.providerCode
          : 'cbe_birr',
      transactionReference: proof.transactionReference,
    },
  };
}

export function reduceTelegramCbeSmsReplySubmission(
  metadata: TelegramDepositCommandMetadata & { readonly replyToMessage: unknown },
): TelegramDepositProofSubmission | undefined {
  if (!isTelegramCbeSmsPaymentPromptReply(metadata.replyToMessage)) return undefined;
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.command !== 'string') return { kind: 'invalid_input' };
  const input = reduceTelegramDepositProofInput('cbe_birr', metadata.command);
  if (input.kind !== 'candidate') return input;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'saved_receiver_sms_proof_command',
      providerCode: 'cbe_birr',
      transactionReference: input.transactionReference,
    },
  };
}

export function reduceTelegramSavedCbeSmsMediaSubmission(
  metadata: Omit<TelegramGuidedDepositMediaMetadata, 'replyToMessage'> & {
    readonly replyToMessage?: unknown;
  },
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    (!isCbeBirrReceiptText(metadata.extractedText) &&
      !isCbeBirrReceiptText(metadata.caption) &&
      !isTelegramCbeSmsPaymentPromptReply(metadata.replyToMessage))
  )
    return undefined;
  if (metadata.caption !== undefined && typeof metadata.caption !== 'string') {
    return { kind: 'invalid_input' };
  }
  const input = reduceTelegramDepositProofInput(
    'cbe_birr',
    `${metadata.caption ?? ''}\n${metadata.extractedText}`,
    metadata.sourceKind,
  );
  if (input.kind !== 'candidate') return input;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'saved_receiver_sms_proof_command',
      providerCode: 'cbe_birr',
      transactionReference: input.transactionReference,
    },
  };
}

export function reduceTelegramSavedTelebirrProofSubmission(
  metadata: TelegramDepositCommandMetadata,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const inputText = metadata.command;
  if (
    !identity ||
    typeof inputText !== 'string' ||
    inputText.startsWith('/') ||
    isCbeBirrReceiptText(inputText)
  )
    return undefined;
  const looksLikeReference = /^(?=[A-Za-z0-9]{8,32}$)(?=.*[0-9])[A-Za-z0-9]+$/u.test(
    inputText.trim(),
  );
  const looksLikeReceipt = /(?:https:\/\/|transaction|receipt|reference|txn\s*id)/iu.test(
    inputText,
  );
  if (!looksLikeReference && !looksLikeReceipt) return undefined;
  const proof = reduceTelegramDepositProofInput('telebirr', inputText);
  if (proof.kind !== 'candidate') return proof;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'saved_telebirr_proof_command',
      transactionReference: proof.transactionReference,
    },
  };
}

export function reduceTelegramSavedTelebirrMediaSubmission(
  metadata: Omit<TelegramGuidedDepositMediaMetadata, 'replyToMessage'>,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    isCbeBirrReceiptText(metadata.extractedText) ||
    isCbeBirrReceiptText(metadata.caption)
  )
    return undefined;
  if (typeof metadata.caption !== 'undefined' && typeof metadata.caption !== 'string') {
    return { kind: 'invalid_input' };
  }
  const caption = (metadata.caption ?? '').trim();
  const labelledCaption = /^[A-Za-z0-9]{8,32}$/u.test(caption)
    ? `Transaction ID: ${caption}`
    : caption;
  const recognized = metadata.extractedText.trim();
  const labelledRecognized = /^[A-Za-z0-9]{8,32}$/u.test(recognized)
    ? `Transaction ID: ${recognized}`
    : metadata.extractedText;
  const input = reduceTelegramDepositProofInput(
    'telebirr',
    labelledCaption ? `${labelledCaption}\n${labelledRecognized}` : labelledRecognized,
    metadata.sourceKind,
  );
  if (input.kind !== 'candidate') return input;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'saved_telebirr_proof_command',
      transactionReference: input.transactionReference,
    },
  };
}

/** Parse the explicit Player-ID + amount command without guessing which linked account to use. */
export function reduceTelegramDepositIntentCommand(
  metadata: TelegramDepositCommandMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.command !== 'string') return undefined;
  const match = /^\/deposit ([^\s]+) ([^\s]+)$/u.exec(metadata.command);
  if (!match) return undefined;
  const [, playerId, amountEtb] = match;
  if (!validPlayerIdText(playerId) || !amountEtb || !ETB_AMOUNT_PATTERN.test(amountEtb)) {
    return undefined;
  }
  return { ...identity, kind: 'deposit_intent_command', playerId, amountEtb };
}

export type TelegramDepositProofSubmission =
  | {
      readonly kind: 'action';
      readonly action: Extract<
        TelegramPrivateActionEnvelope,
        {
          kind:
            | 'deposit_proof_command'
            | 'saved_telebirr_proof_command'
            | 'saved_receiver_sms_proof_command'
            | 'saved_cbe_bank_proof_command'
            | 'cbe_bank_v2_proof_command';
        }
      >;
    }
  | { readonly kind: 'selection_required' }
  | { readonly kind: 'invalid_input' }
  | { readonly kind: 'ask_ft' };

/** Choose the SMS ledger from one extracted reference, regardless of the instruction replied to. */
export function reduceTelegramAutoReceiverSmsTextSubmission(
  metadata: TelegramDepositCommandMetadata & { readonly replyToMessage: unknown },
  cbeBankEnabled = false,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const command = metadata.command;
  if (!identity || typeof command !== 'string' || command.startsWith('/')) return undefined;

  const paymentPlayerId = parseTelegramTelebirrPaymentPromptReply(metadata.replyToMessage);
  const legacyReply = isTelegramGuidedDepositPromptReply(metadata.replyToMessage);
  const cbeReply = isTelegramCbeSmsPaymentPromptReply(metadata.replyToMessage);
  const combinedPlayerId = parseTelegramCombinedPaymentPromptReply(metadata.replyToMessage);
  const legacyInput = legacyReply ? parseTelegramGuidedDepositInput(command) : undefined;
  const playerId = paymentPlayerId ?? combinedPlayerId ?? legacyInput?.playerId;
  const proofText = legacyReply ? legacyInput?.proofText : command;
  const looksLikeProof =
    (cbeBankEnabled && /\bFT[A-Za-z0-9]{10}\b/iu.test(command)) ||
    /^(?=[A-Za-z0-9]{8,32}$)(?=.*[0-9])[A-Za-z0-9]+$/u.test(command.trim()) ||
    /(?:https:\/\/|transaction|receipt|reference|txn\s*id|order\s*id|invoice)/iu.test(command);
  if (!paymentPlayerId && !legacyReply && !cbeReply && !combinedPlayerId && !looksLikeProof)
    return undefined;
  if (typeof proofText !== 'string') return { kind: 'invalid_input' };
  const input = reduceTelegramAutoDepositProofInput(proofText, 'sms', cbeBankEnabled);
  if (input.kind === 'cbe_bank_v2')
    return {
      kind: 'action',
      action: {
        ...identity,
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: input.receiptUrl,
        ...(playerId ? { playerId } : {}),
        ...(input.claimedReference ? { claimedReference: input.claimedReference } : {}),
      },
    };
  if (input.kind !== 'candidate') return input;
  return playerId
    ? {
        kind: 'action',
        action: {
          ...identity,
          kind: 'deposit_proof_command',
          providerCode: input.providerCode,
          playerId,
          transactionReference: input.transactionReference,
        },
      }
    : input.providerCode === 'cbe_bank'
      ? {
          kind: 'action',
          action: {
            ...identity,
            kind: 'saved_cbe_bank_proof_command',
            transactionReference: input.transactionReference,
          },
        }
      : {
          kind: 'action',
          action: {
            ...identity,
            kind: 'saved_receiver_sms_proof_command',
            providerCode: input.providerCode,
            transactionReference: input.transactionReference,
          },
        };
}

export function reduceTelegramAutoReceiverSmsMediaSubmission(
  metadata: TelegramGuidedDepositMediaMetadata,
  cbeBankEnabled = false,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;
  if (metadata.caption !== undefined && typeof metadata.caption !== 'string') {
    return { kind: 'invalid_input' };
  }
  const labelBareReference = (value: string): string =>
    /^[A-Za-z0-9]{8,32}$/u.test(value.trim()) ? `Transaction ID: ${value.trim()}` : value;
  const caption = labelBareReference(metadata.caption ?? '');
  const recognized = labelBareReference(metadata.extractedText);
  const input = reduceTelegramAutoDepositProofInput(
    caption ? `${caption}\n${recognized}` : recognized,
    metadata.sourceKind,
    cbeBankEnabled,
  );
  const playerId = parseTelegramTelebirrPaymentPromptReply(metadata.replyToMessage);
  if (input.kind === 'cbe_bank_v2')
    return {
      kind: 'action',
      action: {
        ...identity,
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: input.receiptUrl,
        ...(playerId ? { playerId } : {}),
        ...(input.claimedReference ? { claimedReference: input.claimedReference } : {}),
      },
    };
  if (input.kind !== 'candidate') return input;
  return playerId
    ? {
        kind: 'action',
        action: {
          ...identity,
          kind: 'deposit_proof_command',
          providerCode: input.providerCode,
          playerId,
          transactionReference: input.transactionReference,
        },
      }
    : input.providerCode === 'cbe_bank'
      ? {
          kind: 'action',
          action: {
            ...identity,
            kind: 'saved_cbe_bank_proof_command',
            transactionReference: input.transactionReference,
          },
        }
      : {
          kind: 'action',
          action: {
            ...identity,
            kind: 'saved_receiver_sms_proof_command',
            providerCode: input.providerCode,
            transactionReference: input.transactionReference,
          },
        };
}

/**
 * Convert one explicit reply to the bot's guided prompt into the established protected action.
 * This is stateless: all required customer input is present in the new Telegram update, so no
 * Player ID or payment reference is retained in bot memory between messages.
 */
export function reduceTelegramGuidedDepositProofSubmission(
  metadata: TelegramGuidedDepositReplyMetadata,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity) return undefined;

  const paymentPlayerId = parseTelegramTelebirrPaymentPromptReply(metadata.replyToMessage);
  const legacyReply = isTelegramGuidedDepositPromptReply(metadata.replyToMessage);
  if (!paymentPlayerId && !legacyReply) return undefined;

  const legacyInput = legacyReply ? parseTelegramGuidedDepositInput(metadata.text) : undefined;
  const playerId = paymentPlayerId ?? legacyInput?.playerId;
  const proofText = paymentPlayerId ? metadata.text : legacyInput?.proofText;
  if (!playerId || typeof proofText !== 'string') return { kind: 'invalid_input' };
  const proofInput = reduceTelegramDepositProofInput('telebirr', proofText);
  if (proofInput.kind !== 'candidate') return proofInput;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId,
      transactionReference: proofInput.transactionReference,
    },
  };
}

/**
 * Media is only a reference source for a reply to our exact payment prompt. The reference still
 * crosses the same protected action boundary as typed input. A conflicting caption and image/PDF
 * must require explicit customer selection rather than choosing either one silently.
 */
export function reduceTelegramGuidedDepositMediaSubmission(
  metadata: TelegramGuidedDepositMediaMetadata,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  const playerId = parseTelegramTelebirrPaymentPromptReply(metadata.replyToMessage);
  if (!identity || !playerId) return undefined;
  if (typeof metadata.caption !== 'undefined' && typeof metadata.caption !== 'string') {
    return { kind: 'invalid_input' };
  }
  const caption = (metadata.caption ?? '').trim();
  // A bare reference in an attachment caption is compared with the recognized reference too.
  const labelledCaption = /^[A-Za-z0-9]{8,32}$/u.test(caption)
    ? `Transaction ID: ${caption}`
    : caption;
  const recognized = metadata.extractedText.trim();
  const labelledRecognized = /^[A-Za-z0-9]{8,32}$/u.test(recognized)
    ? `Transaction ID: ${recognized}`
    : metadata.extractedText;
  const text = labelledCaption ? `${labelledCaption}\n${labelledRecognized}` : labelledRecognized;
  const input = reduceTelegramDepositProofInput('telebirr', text, metadata.sourceKind);
  if (input.kind !== 'candidate') return input;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId,
      transactionReference: input.transactionReference,
    },
  };
}

/**
 * Parse an explicit, amount-free proof command. TeleBirr additionally accepts receipt URL/SMS
 * candidate text. Ambiguity never selects a reference or forwards the original message.
 */
export function reduceTelegramDepositProofSubmission(
  metadata: TelegramDepositCommandMetadata,
  autoDetectProvider = false,
  cbeBankEnabled = false,
): TelegramDepositProofSubmission | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (
    !identity ||
    typeof metadata.command !== 'string' ||
    !isRecognizedTelegramDepositCommand(metadata)
  ) {
    return undefined;
  }
  if (!isBoundedTelegramDepositProofText(metadata.command)) return { kind: 'invalid_input' };
  const match = /^\/deposit (cbe_birr|telebirr|cbe_bank) ([^\s]+) ([\s\S]+)$/u.exec(
    metadata.command,
  );
  if (!match) return { kind: 'invalid_input' };
  const [, providerCode, playerId, proofText] = match;
  if (
    (providerCode !== 'cbe_birr' && providerCode !== 'telebirr' && providerCode !== 'cbe_bank') ||
    !validPlayerIdText(playerId) ||
    !proofText
  ) {
    return { kind: 'invalid_input' };
  }
  const input =
    providerCode === 'cbe_bank'
      ? cbeBankEnabled
        ? reduceTelegramAutoDepositProofInput(proofText, 'sms', true)
        : { kind: 'invalid_input' as const }
      : autoDetectProvider
        ? reduceTelegramAutoDepositProofInput(proofText, 'sms', cbeBankEnabled)
        : reduceTelegramDepositProofInput(providerCode, proofText);
  if (input.kind === 'cbe_bank_v2')
    return {
      kind: 'action',
      action: {
        ...identity,
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: input.receiptUrl,
        playerId,
        ...(input.claimedReference ? { claimedReference: input.claimedReference } : {}),
      },
    };
  if (input.kind !== 'candidate') return input;
  return {
    kind: 'action',
    action: {
      ...identity,
      kind: 'deposit_proof_command',
      providerCode:
        'providerCode' in input &&
        (input.providerCode === 'telebirr' ||
          input.providerCode === 'cbe_birr' ||
          input.providerCode === 'cbe_bank')
          ? input.providerCode
          : providerCode,
      playerId,
      transactionReference: input.transactionReference,
    },
  };
}

/** Action-only compatibility helper; the handler uses the full result for safe input guidance. */
export function reduceTelegramDepositProofCommand(
  metadata: TelegramDepositCommandMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const result = reduceTelegramDepositProofSubmission(metadata);
  return result?.kind === 'action' ? result.action : undefined;
}

/** Explicit staging simulation; only synthetic references cross the private action boundary. */
export function reduceTelegramCbeBirrDryRunCommand(
  metadata: TelegramDepositCommandMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.command !== 'string') return undefined;
  const instruction = /^\/cbe_test ([^\s]+)$/u.exec(metadata.command);
  if (instruction) {
    const playerId = instruction[1];
    return playerId && validPlayerIdText(playerId)
      ? { ...identity, kind: 'cbe_birr_dry_run_instruction_command', playerId }
      : undefined;
  }
  const proof = /^\/cbe_test_proof ([A-Za-z0-9_-]{22}) ([^\s]+) (SYNTHCBE[A-Z0-9]{4,24})$/u.exec(
    metadata.command,
  );
  if (!proof) return undefined;
  const [, instructionToken, playerId, transactionReference] = proof;
  return instructionToken &&
    playerId &&
    transactionReference &&
    COMPACT_UUID_PATTERN.test(instructionToken) &&
    validPlayerIdText(playerId)
    ? {
        ...identity,
        kind: 'cbe_birr_bound_dry_run_proof_command',
        instructionToken,
        playerId,
        transactionReference,
      }
    : undefined;
}

/** Parse an exact compact deposit token and a bounded single-token transaction reference. */
export function reduceTelegramDepositReferenceCommand(
  metadata: TelegramDepositCommandMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.command !== 'string') return undefined;
  const match = /^\/reference ([A-Za-z0-9_-]+) ([^\s]+)$/u.exec(metadata.command);
  if (!match) return undefined;
  const [, depositToken, transactionReference] = match;
  if (
    !depositToken ||
    depositToken.length !== TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH ||
    !COMPACT_UUID_PATTERN.test(depositToken) ||
    !transactionReference ||
    Array.from(transactionReference).length < TELEGRAM_PRIVATE_ACTION_REFERENCE_MIN_CODE_POINTS ||
    Array.from(transactionReference).length > TELEGRAM_PRIVATE_ACTION_REFERENCE_MAX_CODE_POINTS ||
    !/^[A-Za-z0-9._-]+$/u.test(transactionReference)
  ) {
    return undefined;
  }
  return {
    ...identity,
    kind: 'deposit_reference_command',
    depositToken,
    transactionReference,
  };
}

/** Parse an exact compact status token without treating its presentation as authority. */
export function reduceTelegramDepositStatusCommand(
  metadata: TelegramDepositCommandMetadata,
): TelegramPrivateActionEnvelope | undefined {
  const identity = toTelegramPrivateActionIdentity(metadata);
  if (!identity || typeof metadata.command !== 'string') return undefined;
  if (metadata.command.startsWith('/deposit_status p1.')) {
    const proofToken = parseTelegramDepositProofTrackingHandle(
      metadata.command.slice('/deposit_status '.length),
    );
    return proofToken
      ? { ...identity, kind: 'deposit_proof_status_command', proofToken }
      : undefined;
  }
  const match = /^\/deposit_status ([A-Za-z0-9_-]+)$/u.exec(metadata.command);
  const depositToken = match?.[1];
  if (
    !depositToken ||
    depositToken.length !== TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH ||
    !COMPACT_UUID_PATTERN.test(depositToken)
  ) {
    return undefined;
  }
  return { ...identity, kind: 'deposit_status_command', depositToken };
}
