import { createHash, createHmac, randomBytes } from 'node:crypto';

import {
  TELEGRAM_PRIVATE_ACTION_CONTENT_TYPE,
  TELEGRAM_PRIVATE_ACTION_HEADERS,
  TELEGRAM_PRIVATE_ACTION_KEY_ID,
  TELEGRAM_PRIVATE_ACTION_PATH,
  isCustomerDepositStatusProjection,
  isTelegramDepositProofToken,
  parseTelegramPlayerRegistrationCapabilityCallback,
  telegramPrivateActionSignatureInput,
  type TelegramPrivateActionEnvelope,
  type TelegramPrivateActionResult,
} from '@fetanagent/contracts';

export interface TelegramPrivateActionClientConfig {
  readonly baseUrl: string;
  readonly transportHmacSecret: string;
}

export interface TelegramPrivateActionClientDependencies {
  readonly now?: () => Date;
  readonly nonce?: () => string;
  readonly fetch?: (
    input: string | URL,
    init?: RequestInit,
  ) => Promise<Pick<Response, 'status' | 'json'>>;
}

export class TelegramPrivateActionDeliveryError extends Error {
  constructor(readonly retryable: boolean) {
    super('The Telegram private action was not accepted.');
    this.name = 'TelegramPrivateActionDeliveryError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validReceiverPresentation(
  value: Record<string, unknown>,
  provider: 'telebirr' | 'cbe_birr' | 'cbe_bank' = 'telebirr',
): boolean {
  return (
    value.providerCode === provider &&
    value.providerName ===
      (provider === 'telebirr' ? 'TeleBirr' : provider === 'cbe_birr' ? 'CBE Birr' : 'CBE Bank') &&
    typeof value.receiverAccountHolderName === 'string' &&
    value.receiverAccountHolderName === value.receiverAccountHolderName.trim() &&
    Array.from(value.receiverAccountHolderName).length >= 2 &&
    Array.from(value.receiverAccountHolderName).length <= 160 &&
    !/[\u0000-\u001f\u007f]/u.test(value.receiverAccountHolderName) &&
    typeof value.receiverAccountMasked === 'string' &&
    /^\*{3}[0-9]{4}$/u.test(value.receiverAccountMasked)
  );
}

function validSelectedPlayerId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    Array.from(value).length <= 64 &&
    !/[\s\u0000-\u001f\u007f]/u.test(value)
  );
}

function validOptionalSelectedPlayerId(value: Record<string, unknown>): boolean {
  return !Object.hasOwn(value, 'selectedPlayerId') || validSelectedPlayerId(value.selectedPlayerId);
}

function validOnewinUserId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,14}$/u.test(value);
}

function validOnewinAvailableProviders(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 3) return false;
  const order = ['telebirr', 'cbe_birr', 'cbe_bank'];
  return value.every(
    (code, index) =>
      order.includes(code) &&
      (index === 0 || order.indexOf(code) > order.indexOf(value[index - 1])),
  );
}

function validCombinedReceivers(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return false;
  const order = ['telebirr', 'cbe_birr', 'cbe_bank'];
  if (
    new Set(value.map((receiver: unknown) => (isRecord(receiver) ? receiver.providerCode : null)))
      .size !== value.length
  )
    return false;
  return value.every((receiver: unknown, index: number) => {
    if (!isRecord(receiver)) return false;
    const provider = receiver.providerCode;
    return (
      (provider === 'telebirr' || provider === 'cbe_birr' || provider === 'cbe_bank') &&
      (index === 0 || order.indexOf(provider) > order.indexOf(value[index - 1]?.providerCode)) &&
      Object.keys(receiver).sort().join(',') ===
        'providerCode,providerName,receiverAccountHolderName,receiverAccountMasked,receiverAccountReference' &&
      validReceiverPresentation(receiver, provider) &&
      typeof receiver.receiverAccountReference === 'string' &&
      /^[0-9]{9,24}$/u.test(receiver.receiverAccountReference) &&
      receiver.receiverAccountMasked === `***${receiver.receiverAccountReference.slice(-4)}`
    );
  });
}

function parseResult(value: unknown): TelegramPrivateActionResult | undefined {
  if (!isRecord(value) || value.version !== 1 || typeof value.outcome !== 'string')
    return undefined;
  const keys = Object.keys(value);
  const minor = (input: unknown): input is string =>
    typeof input === 'string' && /^(0|[1-9][0-9]{0,14})$/u.test(input);
  if (value.outcome === 'deposit_media_enqueued')
    return keys.length === 4 &&
      typeof value.accepted === 'boolean' &&
      typeof value.newlyEnqueued === 'boolean'
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (
    value.outcome === 'onewin_media_enqueued' ||
    value.outcome === 'onewin_combined_media_enqueued'
  )
    return keys.length === 4 &&
      typeof value.accepted === 'boolean' &&
      typeof value.newlyEnqueued === 'boolean'
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (value.outcome === 'onewin_media_binding')
    return keys.length === 4 &&
      ((value.providerCode === null && value.sessionToken === null) ||
        ((value.providerCode === 'telebirr' ||
          value.providerCode === 'cbe_birr' ||
          value.providerCode === 'cbe_bank') &&
          typeof value.sessionToken === 'string' &&
          /^[A-Za-z0-9_-]{22}$/u.test(value.sessionToken)))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (value.outcome === 'deposit_media_none' && keys.length === 2)
    return { version: 1, outcome: 'deposit_media_none' };
  if (value.outcome === 'onewin_media_none' && keys.length === 2)
    return { version: 1, outcome: 'onewin_media_none' };
  if (value.outcome === 'deposit_media_delivery') {
    const validId = (id: unknown, zero: boolean): id is string =>
      typeof id === 'string' &&
      /^(?:0|[1-9][0-9]{0,15})$/u.test(id) &&
      BigInt(id) <= 9007199254740991n &&
      (zero || id !== '0');
    return keys.length === 10 &&
      validId(value.updateId, true) &&
      validId(value.privateChatId, false) &&
      typeof value.leaseToken === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        value.leaseToken,
      ) &&
      typeof value.fileId === 'string' &&
      /^[^\s\u0000-\u001F\u007F]{1,256}$/u.test(value.fileId) &&
      ['photo', 'image', 'pdf'].includes(String(value.fileKind)) &&
      (value.fileSize === null ||
        (typeof value.fileSize === 'number' &&
          Number.isSafeInteger(value.fileSize) &&
          value.fileSize >= 0 &&
          value.fileSize <= 5 * 1024 * 1024)) &&
      (value.caption === null ||
        (typeof value.caption === 'string' && Array.from(value.caption).length <= 1024)) &&
      (value.selectedPlayerId === null || validSelectedPlayerId(value.selectedPlayerId))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (
    value.outcome === 'onewin_media_delivery' ||
    value.outcome === 'onewin_combined_media_delivery'
  ) {
    const validId = (id: unknown, zero: boolean): id is string =>
      typeof id === 'string' &&
      /^(?:0|[1-9][0-9]{0,15})$/u.test(id) &&
      BigInt(id) <= 9007199254740991n &&
      (zero || id !== '0');
    return keys.length === (value.outcome === 'onewin_media_delivery' ? 11 : 10) &&
      validId(value.updateId, true) &&
      validId(value.privateChatId, false) &&
      typeof value.leaseToken === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        value.leaseToken,
      ) &&
      typeof value.fileId === 'string' &&
      /^[^\s\u0000-\u001F\u007F]{1,256}$/u.test(value.fileId) &&
      ['photo', 'image', 'pdf'].includes(String(value.fileKind)) &&
      (value.fileSize === null ||
        (typeof value.fileSize === 'number' &&
          Number.isSafeInteger(value.fileSize) &&
          value.fileSize >= 0 &&
          value.fileSize <= 5 * 1024 * 1024)) &&
      (value.caption === null ||
        (typeof value.caption === 'string' &&
          Array.from(value.caption).length <= 1024 &&
          !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.caption))) &&
      (value.outcome === 'onewin_media_delivery'
        ? (value.providerCode === 'telebirr' ||
            value.providerCode === 'cbe_birr' ||
            value.providerCode === 'cbe_bank') &&
          typeof value.sessionToken === 'string' &&
          /^[A-Za-z0-9_-]{22}$/u.test(value.sessionToken)
        : typeof value.requestToken === 'string' && /^[A-Za-z0-9_-]{22}$/u.test(value.requestToken))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'deposit_media_completed')
    return keys.length === 3 && typeof value.accepted === 'boolean'
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (value.outcome === 'referral_overview') {
    return keys.length === 14 &&
      typeof value.enabled === 'boolean' &&
      typeof value.code === 'string' &&
      /^[0-9a-f]{32}$/u.test(value.code) &&
      minor(value.rewardMinor) &&
      minor(value.minimumFirstDepositMinor) &&
      minor(value.minimumPayoutMinor) &&
      minor(value.earnedMinor) &&
      minor(value.availableMinor) &&
      minor(value.pendingMinor) &&
      typeof value.invitedCount === 'number' &&
      Number.isSafeInteger(value.invitedCount) &&
      value.invitedCount >= 0 &&
      typeof value.qualifiedCount === 'number' &&
      Number.isSafeInteger(value.qualifiedCount) &&
      value.qualifiedCount >= 0 &&
      value.qualifiedCount <= value.invitedCount &&
      (value.pendingPlayerId === null || validSelectedPlayerId(value.pendingPlayerId)) &&
      (value.latestPayoutStatus === null ||
        ['pending', 'paid', 'rejected'].includes(String(value.latestPayoutStatus)))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'referral_payout_preview') {
    if (value.status === 'ready')
      return keys.length === 6 &&
        minor(value.amountMinor) &&
        validSelectedPlayerId(value.playerId) &&
        typeof value.confirmationToken === 'string' &&
        /^[0-9a-f]{32}$/u.test(value.confirmationToken)
        ? (value as unknown as TelegramPrivateActionResult)
        : undefined;
    return keys.length === 3 &&
      ['pending', 'paused', 'below_minimum', 'player_missing'].includes(String(value.status))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'referral_payout_request') {
    if (['pending', 'paid', 'rejected'].includes(String(value.status)))
      return keys.length === 5 && minor(value.amountMinor) && validSelectedPlayerId(value.playerId)
        ? (value as unknown as TelegramPrivateActionResult)
        : undefined;
    return keys.length === 3 &&
      ['paused', 'below_minimum', 'player_missing', 'changed'].includes(String(value.status))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (
    value.outcome === 'receiver_sms_screenshot_reference_probe' &&
    keys.length === 3 &&
    (value.correctionIndex === null ||
      (typeof value.correctionIndex === 'number' &&
        Number.isInteger(value.correctionIndex) &&
        value.correctionIndex >= 1 &&
        value.correctionIndex < 16))
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    (value.outcome === 'payment_instruction_recorded' ||
      value.outcome === 'payment_instruction_expiry_completed') &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (value.outcome === 'payment_instruction_expiry_none' && keys.length === 2) {
    return { version: 1, outcome: 'payment_instruction_expiry_none' };
  }
  if (
    value.outcome === 'payment_instruction_expiry_delivery' &&
    keys.length === 7 &&
    typeof value.instructionEventId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.instructionEventId,
    ) &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    typeof value.telegramMessageId === 'number' &&
    Number.isSafeInteger(value.telegramMessageId) &&
    value.telegramMessageId > 0 &&
    typeof value.suppressMenu === 'boolean'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    (value.outcome === 'deposit_temporary_recorded' ||
      value.outcome === 'deposit_temporary_cancelled' ||
      value.outcome === 'deposit_temporary_cleanup_completed') &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (value.outcome === 'deposit_temporary_cleanup_none' && keys.length === 2) {
    return { version: 1, outcome: 'deposit_temporary_cleanup_none' };
  }
  if (
    value.outcome === 'deposit_temporary_cleanup_delivery' &&
    keys.length === 6 &&
    typeof value.updateId === 'string' &&
    /^(?:0|[1-9][0-9]{0,15})$/u.test(value.updateId) &&
    BigInt(value.updateId) <= 9007199254740991n &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    typeof value.telegramMessageId === 'number' &&
    Number.isSafeInteger(value.telegramMessageId) &&
    value.telegramMessageId > 0
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (value.outcome === 'deposit_outcome_none' && keys.length === 2) {
    return { version: 1, outcome: 'deposit_outcome_none' };
  }
  if (value.outcome === 'onewin_outcome_none' && keys.length === 2)
    return { version: 1, outcome: 'onewin_outcome_none' } as TelegramPrivateActionResult;
  if (
    value.outcome === 'onewin_outcome_delivery' &&
    keys.length === 9 &&
    typeof value.notificationId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.notificationId,
    ) &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    value.platformCode === 'onewin' &&
    (([
      'source_unavailable',
      'sms_source_unavailable',
      'bank_settlement_unavailable',
      'duplicate_payment',
      'review_needed',
      'correction_needed',
      'rejected',
    ].includes(String(value.outcomeCode)) &&
      value.amountMinor === null &&
      value.showSupportButton === true) ||
      (value.outcomeCode === 'credited' &&
        typeof value.amountMinor === 'string' &&
        /^[1-9][0-9]*$/u.test(value.amountMinor) &&
        BigInt(value.amountMinor) <= 9223372036854775807n &&
        value.showSupportButton === false))
  )
    return value as unknown as TelegramPrivateActionResult;
  if (
    value.outcome === 'onewin_outcome_completed' &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  )
    return value as unknown as TelegramPrivateActionResult;
  if (
    value.outcome === 'deposit_outcome_delivery' &&
    keys.length === 8 &&
    typeof value.notificationId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.notificationId,
    ) &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    [
      'checking',
      'verified_waiting',
      'credited',
      'rejected',
      'wrong_receiver',
      'invalid_reference',
      'unrelated_receipt',
      'held_review',
      'older_pending',
      'old_rejected',
      'manual_review',
      'not_credited',
      'not_verified',
      'already_used',
      'cbe_bank_pdf_alternate',
      'cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable',
      'review_needed',
      'review_correction',
    ].includes(value.outcomeCode as string) &&
    (value.amountMinor === null ||
      (typeof value.amountMinor === 'string' &&
        /^[1-9][0-9]*$/u.test(value.amountMinor) &&
        BigInt(value.amountMinor) <= 9999999999n)) &&
    (value.outcomeCode === 'credited') === (value.amountMinor !== null) &&
    typeof value.referenceMasked === 'string' &&
    /^\*{3}[A-Z0-9]{4}$/u.test(value.referenceMasked)
  )
    return value as unknown as TelegramPrivateActionResult;
  if (
    value.outcome === 'deposit_outcome_completed' &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (value.outcome === 'player_validation_outcome_none' && keys.length === 2) {
    return { version: 1, outcome: 'player_validation_outcome_none' };
  }
  if (
    value.outcome === 'player_validation_outcome_delivery' &&
    keys.length === 6 &&
    typeof value.notificationId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.notificationId,
    ) &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    (value.outcomeCode === 'selected' || value.outcomeCode === 'review_required')
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'player_validation_outcome_completed' &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (value.outcome === 'referral_notification_none' && keys.length === 2)
    return { version: 1, outcome: 'referral_notification_none' };
  if (
    value.outcome === 'referral_notification_delivery' &&
    keys.length === 9 &&
    typeof value.notificationId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.notificationId,
    ) &&
    typeof value.leaseToken === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value.leaseToken,
    ) &&
    typeof value.privateChatId === 'string' &&
    /^[1-9][0-9]{0,15}$/u.test(value.privateChatId) &&
    BigInt(value.privateChatId) <= 9007199254740991n &&
    ['earned', 'credited', 'declined'].includes(String(value.outcomeCode)) &&
    minor(value.amountMinor) &&
    value.amountMinor !== '0' &&
    minor(value.availableMinor) &&
    typeof value.canRequestCredit === 'boolean'
  )
    return value as unknown as TelegramPrivateActionResult;
  if (
    value.outcome === 'referral_notification_completed' &&
    keys.length === 3 &&
    typeof value.accepted === 'boolean'
  )
    return value as unknown as TelegramPrivateActionResult;
  if (value.outcome === 'menu') {
    return keys.length === 4 &&
      parseTelegramPlayerRegistrationCapabilityCallback(value.callbackData) &&
      (value.selectedPlayerId === null || validSelectedPlayerId(value.selectedPlayerId))
      ? {
          version: 1,
          outcome: 'menu',
          callbackData: value.callbackData as string,
          selectedPlayerId: value.selectedPlayerId as string | null,
        }
      : undefined;
  }
  if (value.outcome === 'onewin_menu') {
    return keys.length === 4 &&
      (value.selectedUserId === null || validOnewinUserId(value.selectedUserId)) &&
      validOnewinAvailableProviders(value.availableProviderCodes) &&
      (value.selectedUserId !== null || (value.availableProviderCodes as unknown[]).length === 0)
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'deposit_platform_mode')
    return keys.length === 3 &&
      (value.platformCode === 'onewin' || value.platformCode === 'kemerbet')
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (value.outcome === 'kemerbet_platform_selected')
    return keys.length === 5 &&
      typeof value.alreadyProcessed === 'boolean' &&
      ((['none', 'cancelled', 'selected_with_pending_onewin'].includes(String(value.state)) &&
        value.platformCode === 'kemerbet') ||
        (['blocked_correction', 'blocked_payment_session'].includes(String(value.state)) &&
          value.platformCode === 'onewin'))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  if (value.outcome === 'onewin_capture_probe') {
    return keys.length === 3 && typeof value.active === 'boolean'
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_payment_session_probe') {
    return keys.length === 3 && typeof value.active === 'boolean'
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_payment_session_descriptor') {
    if (typeof value.status === 'string' && value.status.startsWith('combined_')) {
      const deadline = value.paymentDeadline;
      return keys.length === 8 &&
        (value.status === 'combined_active' ||
          value.status === 'combined_proof_pending' ||
          value.status === 'combined_expired_review' ||
          value.status === 'combined_correction_pending') &&
        value.platformCode === 'onewin' &&
        value.sessionToken === null &&
        value.providerCode === null &&
        typeof value.requestToken === 'string' &&
        /^[A-Za-z0-9_-]{22}$/u.test(value.requestToken) &&
        typeof deadline === 'string' &&
        !Number.isNaN(Date.parse(deadline)) &&
        new Date(deadline).toISOString() === deadline
        ? (value as unknown as TelegramPrivateActionResult)
        : undefined;
    }
    if (keys.length !== 7) return undefined;
    if (value.status === 'none')
      return (value.platformCode === 'onewin' || value.platformCode === 'kemerbet') &&
        value.sessionToken === null &&
        value.providerCode === null &&
        value.paymentDeadline === null
        ? (value as unknown as TelegramPrivateActionResult)
        : undefined;
    const deadline = value.paymentDeadline;
    return (value.status === 'active' ||
      value.status === 'proof_pending' ||
      value.status === 'expired_review' ||
      value.status === 'correction_pending') &&
      value.platformCode === 'onewin' &&
      typeof value.sessionToken === 'string' &&
      /^[A-Za-z0-9_-]{22}$/u.test(value.sessionToken) &&
      (value.providerCode === 'telebirr' ||
        value.providerCode === 'cbe_birr' ||
        value.providerCode === 'cbe_bank') &&
      typeof deadline === 'string' &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u.test(deadline) &&
      !Number.isNaN(Date.parse(deadline)) &&
      new Date(deadline).toISOString() === deadline
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (
    value.outcome === 'onewin_user_id_prompt' ||
    value.outcome === 'onewin_user_id_confirmation_needed' ||
    value.outcome === 'onewin_user_id_mismatch'
  ) {
    return keys.length === 3 && (value.purpose === 'selection' || value.purpose === 'correction')
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_user_id_received') {
    return keys.length === 5 &&
      (value.purpose === 'selection' || value.purpose === 'correction') &&
      validOnewinUserId(value.userId) &&
      validOnewinAvailableProviders(value.availableProviderCodes) &&
      (value.purpose !== 'correction' || (value.availableProviderCodes as unknown[]).length === 0)
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_payment_destination') {
    const deadline = value.paymentDeadline;
    return keys.length === 13 &&
      typeof value.sessionToken === 'string' &&
      /^[A-Za-z0-9_-]{22}$/u.test(value.sessionToken) &&
      validOnewinUserId(value.selectedUserId) &&
      isRecord(value) &&
      (value.providerCode === 'telebirr' ||
        value.providerCode === 'cbe_birr' ||
        value.providerCode === 'cbe_bank') &&
      validReceiverPresentation(value, value.providerCode) &&
      typeof value.receiverAccountReference === 'string' &&
      /^[0-9]{9,24}$/u.test(value.receiverAccountReference) &&
      value.receiverAccountMasked === `***${value.receiverAccountReference.slice(-4)}` &&
      value.minimumAmountMinor === '10000' &&
      value.maximumAmountMinor === '2500000' &&
      typeof deadline === 'string' &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u.test(deadline) &&
      !Number.isNaN(Date.parse(deadline)) &&
      new Date(deadline).toISOString() === deadline &&
      value.acceptsPayments === true
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_combined_destination') {
    const deadline = value.paymentDeadline;
    return keys.length === 9 &&
      typeof value.requestToken === 'string' &&
      /^[A-Za-z0-9_-]{22}$/u.test(value.requestToken) &&
      validOnewinUserId(value.selectedUserId) &&
      validCombinedReceivers(value.receivers) &&
      value.minimumAmountMinor === '10000' &&
      value.maximumAmountMinor === '2500000' &&
      typeof deadline === 'string' &&
      !Number.isNaN(Date.parse(deadline)) &&
      new Date(deadline).toISOString() === deadline &&
      value.acceptsPayments === true
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (value.outcome === 'onewin_payment_candidate_received') {
    const duplicate = value.duplicateState;
    return (keys.length === 5 ||
      (keys.length === 6 && typeof value.requestReplayed === 'boolean')) &&
      (value.providerCode === 'telebirr' ||
        value.providerCode === 'cbe_birr' ||
        value.providerCode === 'cbe_bank') &&
      ((value.status === 'pending_source' && duplicate === 'none') ||
        (value.status === 'review_pending' && duplicate === 'none') ||
        value.status === 'duplicate_payment' ||
        (value.status === 'source_unavailable' && duplicate === 'none') ||
        (value.status === 'duplicate_review' &&
          (duplicate === 'already_claimed' || duplicate === 'candidate_conflict')))
      ? (value as unknown as TelegramPrivateActionResult)
      : undefined;
  }
  if (
    (value.outcome === 'onewin_cbe_bank_v2_reference_needed' ||
      value.outcome === 'onewin_payment_proof_invalid') &&
    keys.length === 2
  )
    return value as TelegramPrivateActionResult;
  if (value.outcome === 'onewin_unavailable' && keys.length === 2)
    return { version: 1, outcome: 'onewin_unavailable' };
  if (
    value.outcome === 'player_selection_saved' &&
    keys.length === 3 &&
    validSelectedPlayerId(value.playerId)
  ) {
    return { version: 1, outcome: 'player_selection_saved', playerId: value.playerId };
  }
  if (
    value.outcome === 'cbe_birr_dry_run_instruction_preview' &&
    keys.length === 5 &&
    typeof value.instructionToken === 'string' &&
    /^[A-Za-z0-9_-]{22}$/u.test(value.instructionToken) &&
    typeof value.expiresAt === 'string' &&
    !Number.isNaN(Date.parse(value.expiresAt)) &&
    value.acceptsPayments === false
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'deposit_instructions' &&
    keys.length === 12 &&
    typeof value.depositToken === 'string' &&
    /^[A-Za-z0-9_-]{22}$/u.test(value.depositToken) &&
    typeof value.amountMinor === 'string' &&
    /^[1-9][0-9]*$/u.test(value.amountMinor) &&
    value.currencyCode === 'ETB' &&
    value.providerName === 'CBE Birr' &&
    typeof value.receiverAccountHolderName === 'string' &&
    typeof value.receiverAccountMasked === 'string' &&
    typeof value.customerInstruction === 'string' &&
    typeof value.paymentDeadline === 'string' &&
    !Number.isNaN(Date.parse(value.paymentDeadline)) &&
    isCustomerDepositStatusProjection(value.depositStatus) &&
    (value.financialMode === 'dry_run' || value.financialMode === 'live')
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'deposit_reference_received' &&
    keys.length === 4 &&
    isCustomerDepositStatusProjection(value.depositStatus) &&
    (value.financialMode === 'dry_run' || value.financialMode === 'live')
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_deposit_preview' &&
    (keys.length === 7 || (keys.length === 8 && Object.hasOwn(value, 'selectedPlayerId'))) &&
    validReceiverPresentation(value) &&
    validOptionalSelectedPlayerId(value) &&
    value.acceptsPayments === false
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_deposit_destination' &&
    (keys.length === 8 || (keys.length === 9 && Object.hasOwn(value, 'selectedPlayerId'))) &&
    validReceiverPresentation(value) &&
    validOptionalSelectedPlayerId(value) &&
    typeof value.receiverAccountReference === 'string' &&
    /^[0-9]{9,24}$/u.test(value.receiverAccountReference) &&
    value.receiverAccountMasked === `***${value.receiverAccountReference.slice(-4)}` &&
    value.acceptsPayments === true
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'cbe_sms_deposit_destination' &&
    keys.length === 9 &&
    validReceiverPresentation(value, 'cbe_birr') &&
    validSelectedPlayerId(value.selectedPlayerId) &&
    typeof value.receiverAccountReference === 'string' &&
    /^[0-9]{9,24}$/u.test(value.receiverAccountReference) &&
    value.receiverAccountMasked === `***${value.receiverAccountReference.slice(-4)}` &&
    value.acceptsPayments === true
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'combined_deposit_destination' &&
    keys.length === 5 &&
    validSelectedPlayerId(value.selectedPlayerId) &&
    value.acceptsPayments === true &&
    validCombinedReceivers(value.receivers)
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_deposit_destination_review' &&
    (keys.length === 10 || (keys.length === 11 && Object.hasOwn(value, 'selectedPlayerId'))) &&
    validReceiverPresentation(value) &&
    validOptionalSelectedPlayerId(value) &&
    typeof value.receiverAccountReference === 'string' &&
    /^[0-9]{9,24}$/u.test(value.receiverAccountReference) &&
    value.receiverAccountMasked === `***${value.receiverAccountReference.slice(-4)}` &&
    value.amountMinor === '2500' &&
    value.currencyCode === 'ETB' &&
    value.acceptsPayments === false
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    (value.outcome === 'deposit_proof_received' || value.outcome === 'deposit_proof_status') &&
    keys.length === 7 &&
    isTelegramDepositProofToken(value.proofToken) &&
    (value.providerCode === 'cbe_birr' || value.providerCode === 'telebirr') &&
    ((value.providerCode === 'cbe_birr' && value.providerName === 'CBE Birr') ||
      (value.providerCode === 'telebirr' && value.providerName === 'TeleBirr')) &&
    value.proofStatus === 'proof_received' &&
    value.financialMode === 'dry_run'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_shadow_verification_queued' &&
    keys.length === 6 &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    value.proofStatus === 'verification_queued' &&
    value.verificationMode === 'shadow_no_money'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_routine_candidate_recorded_no_money' &&
    keys.length === 6 &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    value.proofStatus === 'untrusted_received' &&
    value.verificationMode === 'not_started_no_money'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_routine_candidate_recorded_paid_pending' &&
    keys.length === 6 &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    value.proofStatus === 'pending_verification' &&
    value.verificationMode === 'phone_receipt_pending'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'receiver_sms_candidate_received' &&
    (keys.length === 5 || keys.length === 6) &&
    ((value.providerCode === 'cbe_birr' && value.providerName === 'CBE Birr') ||
      (value.providerCode === 'telebirr' && value.providerName === 'TeleBirr')) &&
    ['pending_sms', 'ready', 'older_review', 'held_review', 'already_used'].includes(
      value.matchStatus as string,
    ) &&
    (keys.length === 5 ||
      [
        'none',
        'credited',
        'same_account_pending',
        'other_account_pending',
        'closed',
        'recorded_elsewhere',
      ].includes(value.duplicateState as string))
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'cbe_bank_candidate_received' &&
    (keys.length === 5 || keys.length === 6) &&
    value.providerCode === 'cbe_bank' &&
    value.providerName === 'CBE Bank' &&
    (value.matchStatus === 'pending_lookup' || value.matchStatus === 'already_used') &&
    (keys.length === 5 ||
      [
        'credited',
        'same_account_pending',
        'other_account_pending',
        'closed',
        'recorded_elsewhere',
        'owner_review',
        'pdf_alternate_needed',
        'v2_alternate_needed',
        'both_sources_unavailable',
      ].includes(value.duplicateState as string))
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    (value.outcome === 'cbe_bank_v2_reference_needed' ||
      value.outcome === 'cbe_bank_v2_support_queued' ||
      value.outcome === 'cbe_bank_v2_invalid_receipt' ||
      value.outcome === 'cbe_bank_v2_reference_conflict' ||
      value.outcome === 'cbe_bank_v2_not_completed') &&
    keys.length === 2
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_routine_candidate_already_used' &&
    keys.length === 6 &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    value.proofStatus === 'already_used' &&
    value.verificationMode === 'same_customer_completed_ledger'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_live_verification_queued' &&
    keys.length === 7 &&
    isTelegramDepositProofToken(value.proofToken) &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    isCustomerDepositStatusProjection(value.depositStatus) &&
    value.financialMode === 'live'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'telebirr_live_deposit_status' &&
    keys.length === 9 &&
    isTelegramDepositProofToken(value.proofToken) &&
    value.providerCode === 'telebirr' &&
    value.providerName === 'TeleBirr' &&
    ((value.amountMinor === null && value.currencyCode === null) ||
      (typeof value.amountMinor === 'string' &&
        /^[1-9][0-9]*$/u.test(value.amountMinor) &&
        value.currencyCode === 'ETB')) &&
    isCustomerDepositStatusProjection(value.depositStatus) &&
    value.financialMode === 'live'
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    value.outcome === 'deposit_status' &&
    keys.length === 5 &&
    typeof value.amountMinor === 'string' &&
    /^[1-9][0-9]*$/u.test(value.amountMinor) &&
    value.currencyCode === 'ETB' &&
    isCustomerDepositStatusProjection(value.depositStatus)
  ) {
    return value as unknown as TelegramPrivateActionResult;
  }
  if (
    keys.length === 2 &&
    [
      'awaiting_player_id',
      'player_id_pending',
      'player_id_exists',
      'player_validation_queued',
      'invalid_player_id',
      'restart_required',
      'menu_required',
      'deposit_input_invalid',
      'deposit_status_unavailable',
      'deposit_unavailable',
      'player_selection_missing',
    ].includes(value.outcome)
  ) {
    return { version: 1, outcome: value.outcome } as TelegramPrivateActionResult;
  }
  return undefined;
}

function signature(secret: string, timestamp: string, nonce: string, rawBody: Buffer): string {
  const bodySha256 = createHash('sha256').update(rawBody).digest('hex');
  return `${TELEGRAM_PRIVATE_ACTION_KEY_ID}.${createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(
      telegramPrivateActionSignatureInput({
        timestamp,
        nonce,
        bodyByteLength: rawBody.byteLength,
        bodySha256,
      }),
      'utf8',
    )
    .digest('base64url')}`;
}

export async function deliverTelegramPrivateAction(
  action: TelegramPrivateActionEnvelope,
  config: TelegramPrivateActionClientConfig,
  dependencies: TelegramPrivateActionClientDependencies = {},
): Promise<TelegramPrivateActionResult> {
  const now = dependencies.now?.() ?? new Date();
  const timestamp = Math.floor(now.getTime() / 1_000).toString();
  const nonce = dependencies.nonce?.() ?? randomBytes(24).toString('base64url');
  if (!/^[A-Za-z0-9_-]{32}$/u.test(nonce) || !/^[0-9a-f]{64}$/u.test(config.transportHmacSecret)) {
    throw new TelegramPrivateActionDeliveryError(false);
  }
  const rawBody = Buffer.from(JSON.stringify(action), 'utf8');
  let response: Pick<Response, 'status' | 'json'>;
  try {
    response = await (dependencies.fetch ?? fetch)(
      new URL(TELEGRAM_PRIVATE_ACTION_PATH, config.baseUrl),
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': TELEGRAM_PRIVATE_ACTION_CONTENT_TYPE,
          [TELEGRAM_PRIVATE_ACTION_HEADERS.keyId]: TELEGRAM_PRIVATE_ACTION_KEY_ID,
          [TELEGRAM_PRIVATE_ACTION_HEADERS.timestamp]: timestamp,
          [TELEGRAM_PRIVATE_ACTION_HEADERS.nonce]: nonce,
          [TELEGRAM_PRIVATE_ACTION_HEADERS.signature]: signature(
            config.transportHmacSecret,
            timestamp,
            nonce,
            rawBody,
          ),
        },
        body: rawBody,
        signal: AbortSignal.timeout(
          action.kind === 'receiver_sms_screenshot_reference_probe'
            ? 1_500
            : action.kind === 'cbe_bank_v2_proof_command' ||
                action.kind === 'onewin_cbe_bank_v2_command' ||
                action.kind === 'onewin_media_cbe_bank_v2_candidate' ||
                action.kind === 'onewin_combined_cbe_bank_v2_command' ||
                action.kind === 'onewin_combined_media_cbe_bank_v2_candidate'
              ? 12_000
              : 5_000,
        ),
      },
    );
  } catch {
    throw new TelegramPrivateActionDeliveryError(true);
  }

  if (response.status !== 200) {
    throw new TelegramPrivateActionDeliveryError(
      response.status === 408 || response.status === 429 || response.status >= 500,
    );
  }
  try {
    const result = parseResult(await response.json());
    const onewinProofProvider =
      action.kind === 'onewin_payment_reference_command'
        ? action.providerCode
        : action.kind === 'onewin_cbe_bank_v2_command'
          ? 'cbe_bank'
          : action.kind === 'onewin_combined_reference_command' ||
              action.kind === 'onewin_combined_media_reference_candidate'
            ? action.providerCode
            : action.kind === 'onewin_combined_cbe_bank_v2_command' ||
                action.kind === 'onewin_combined_media_cbe_bank_v2_candidate'
              ? 'cbe_bank'
              : undefined;
    const onewinProofAction =
      action.kind === 'onewin_payment_reference_command' ||
      action.kind === 'onewin_cbe_bank_v2_command' ||
      action.kind === 'onewin_media_reference_candidate' ||
      action.kind === 'onewin_media_cbe_bank_v2_candidate' ||
      action.kind === 'onewin_combined_reference_command' ||
      action.kind === 'onewin_combined_cbe_bank_v2_command' ||
      action.kind === 'onewin_combined_media_reference_candidate' ||
      action.kind === 'onewin_combined_media_cbe_bank_v2_candidate';
    if (
      !result ||
      (result.outcome === 'deposit_platform_mode' &&
        action.kind !== 'deposit_platform_mode_probe_command') ||
      (result.outcome === 'kemerbet_platform_selected' &&
        action.kind !== 'kemerbet_platform_select_command') ||
      (result.outcome === 'onewin_menu' &&
        action.kind !== 'onewin_menu_command' &&
        action.kind !== 'onewin_platform_select_command') ||
      ((result.outcome === 'onewin_outcome_none' || result.outcome === 'onewin_outcome_delivery') &&
        action.kind !== 'onewin_outcome_claim') ||
      (result.outcome === 'onewin_outcome_completed' &&
        action.kind !== 'onewin_outcome_complete') ||
      ((result.outcome === 'onewin_media_none' ||
        result.outcome === 'onewin_media_delivery' ||
        result.outcome === 'onewin_combined_media_delivery') &&
        action.kind !== 'onewin_media_claim') ||
      (result.outcome === 'onewin_media_enqueued' && action.kind !== 'onewin_media_enqueue') ||
      (result.outcome === 'onewin_combined_media_enqueued' &&
        action.kind !== 'onewin_combined_media_enqueue') ||
      (result.outcome === 'onewin_media_binding' &&
        action.kind !== 'onewin_media_binding_lookup') ||
      (result.outcome === 'onewin_payment_session_descriptor' &&
        action.kind !== 'onewin_payment_session_descriptor_command') ||
      (result.outcome === 'onewin_payment_candidate_received' &&
        (!onewinProofAction ||
          (onewinProofProvider !== undefined && result.providerCode !== onewinProofProvider) ||
          ((action.kind === 'onewin_media_cbe_bank_v2_candidate' ||
            action.kind === 'onewin_combined_media_cbe_bank_v2_candidate') &&
            result.providerCode !== 'cbe_bank'))) ||
      (result.outcome === 'onewin_cbe_bank_v2_reference_needed' &&
        action.kind !== 'onewin_cbe_bank_v2_command' &&
        action.kind !== 'onewin_media_cbe_bank_v2_candidate' &&
        action.kind !== 'onewin_combined_cbe_bank_v2_command' &&
        action.kind !== 'onewin_combined_media_cbe_bank_v2_candidate') ||
      (result.outcome === 'onewin_payment_proof_invalid' && !onewinProofAction) ||
      (result.outcome === 'onewin_payment_destination' &&
        (action.kind !== 'onewin_payment_method_command' ||
          result.providerCode !== action.providerCode)) ||
      (result.outcome === 'onewin_combined_destination' &&
        action.kind !== 'onewin_combined_start_command')
    )
      throw new TelegramPrivateActionDeliveryError(false);
    return result;
  } catch (error) {
    if (error instanceof TelegramPrivateActionDeliveryError) throw error;
    throw new TelegramPrivateActionDeliveryError(false);
  }
}

export async function deliverTelegramPrivateActionWithRetry(
  action: TelegramPrivateActionEnvelope,
  config: TelegramPrivateActionClientConfig,
  dependencies: TelegramPrivateActionClientDependencies = {},
): Promise<TelegramPrivateActionResult> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await deliverTelegramPrivateAction(action, config, dependencies);
    } catch (error) {
      if (
        !(error instanceof TelegramPrivateActionDeliveryError) ||
        !error.retryable ||
        attempt === 2
      ) {
        throw error;
      }
    }
  }
  throw new TelegramPrivateActionDeliveryError(false);
}
