import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import {
  TELEGRAM_PRIVATE_ACTION_CONTENT_TYPE,
  TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH,
  TELEGRAM_PRIVATE_ACTION_HEADERS,
  TELEGRAM_PRIVATE_ACTION_KEY_ID,
  TELEGRAM_PRIVATE_ACTION_MAX_BODY_BYTES,
  TELEGRAM_PRIVATE_ACTION_MAX_TIMESTAMP_SKEW_SECONDS,
  TELEGRAM_PRIVATE_ACTION_PATH,
  TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MAX_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MIN_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_REFERENCE_MAX_CODE_POINTS,
  TELEGRAM_PRIVATE_ACTION_REFERENCE_MIN_CODE_POINTS,
  isTelegramDepositProofToken,
  parseTelegramPlayerRegistrationCapabilityCallback,
  redactTelegramPrivateActionForLog,
  telegramPrivateActionNonceDigestInput,
  telegramPrivateActionSignatureInput,
  type TelegramPrivateActionEnvelope,
} from '@fetanagent/contracts';

export interface TelegramPrivateActionRequest {
  readonly headers: IncomingHttpHeaders;
  readonly rawHeaders: readonly string[];
  readonly method: string;
  readonly url: string | undefined;
}

/**
 * The store receives only a domain-separated SHA-256 digest. A durable implementation belongs to
 * a later approved runtime and must not share the private-inbox nonce table or digest namespace.
 */
export interface TelegramPrivateActionNonceStore {
  readonly durable: true;
  reserve(nonceDigest: string, expiresAtMs: number, nowMs: number): Promise<boolean>;
}

/** Test-only replay store. It is intentionally not wired to application startup or Fastify. */
export class InMemoryTelegramPrivateActionNonceStore {
  readonly durable = false;
  private readonly entries = new Map<string, number>();

  constructor(private readonly maximumEntries = 10_000) {}

  async reserve(nonceDigest: string, expiresAtMs: number, nowMs: number): Promise<boolean> {
    for (const [recordedDigest, expiry] of this.entries) {
      if (expiry <= nowMs) this.entries.delete(recordedDigest);
    }

    if (this.entries.has(nonceDigest) || this.entries.size >= this.maximumEntries) {
      return false;
    }

    this.entries.set(nonceDigest, expiresAtMs);
    return true;
  }
}

/**
 * This dispatch interface exists solely as a test seam for the local contract. It is not a
 * database capability, no implementation calls SQL, and production has no composed dispatcher.
 */
export interface TelegramPrivateActionDispatcher {
  dispatch(action: TelegramPrivateActionEnvelope): Promise<void>;
}

/**
 * Test-only in-memory dispatcher. Its raw action snapshot must not be logged; use
 * `redactedTelegramPrivateActionForLog` for any diagnostic projection instead.
 */
export class InMemoryTelegramPrivateActionDispatcher implements TelegramPrivateActionDispatcher {
  private readonly recordedActions: TelegramPrivateActionEnvelope[] = [];

  async dispatch(action: TelegramPrivateActionEnvelope): Promise<void> {
    this.recordedActions.push(action);
  }

  snapshotForTest(): readonly TelegramPrivateActionEnvelope[] {
    return [...this.recordedActions];
  }
}

export interface TelegramPrivateActionVerificationOptions {
  readonly transportHmacSecret: string;
  readonly now: Date;
  readonly nonceStore: TelegramPrivateActionNonceStore;
}

const MAXIMUM_TELEGRAM_IDENTIFIER = 9_007_199_254_740_991n;
const SIGNATURE_PATTERN = /^v1\.([A-Za-z0-9_-]{43})$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const TIMESTAMP_PATTERN = /^[1-9][0-9]{9,12}$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001F\u007F]/u;
const ROOT_MENU_KEYS = new Set([
  'version',
  'kind',
  'updateId',
  'telegramUserId',
  'privateChatId',
  'preferredLocale',
]);
const REFERRAL_ROOT_KEYS = new Set([...ROOT_MENU_KEYS, 'referralCode']);
const REFERRAL_CONFIRM_KEYS = new Set([...ROOT_MENU_KEYS, 'confirmationToken']);
const COMBINED_DESTINATION_KEYS = new Set([...ROOT_MENU_KEYS, 'providerCodes']);
const SAVED_PROOF_KEYS = new Set([...ROOT_MENU_KEYS, 'transactionReference']);
const SAVED_RECEIVER_SMS_PROOF_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'providerCode',
  'transactionReference',
]);
const CBE_BANK_V2_PROOF_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'receiptUrl',
  'playerId',
  'claimedReference',
]);
const SCREENSHOT_REFERENCE_PROBE_KEYS = new Set([
  'version',
  'kind',
  'providerCode',
  'transactionReference',
]);
const MEDIA_ENQUEUE_KEYS = new Set([
  'version',
  'kind',
  'updateId',
  'privateChatId',
  'fileId',
  'fileKind',
  'fileSize',
  'caption',
  'promptPlayerId',
]);
const MEDIA_COMPLETE_KEYS = new Set([
  'version',
  'kind',
  'updateId',
  'leaseToken',
  'processingResult',
]);
const ONEWIN_MEDIA_ENQUEUE_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'sessionToken',
  'providerCode',
  'fileId',
  'fileKind',
  'fileSize',
  'caption',
]);
const ONEWIN_COMBINED_MEDIA_ENQUEUE_KEYS = new Set(
  [...ONEWIN_MEDIA_ENQUEUE_KEYS]
    .filter((key) => key !== 'sessionToken' && key !== 'providerCode')
    .concat('requestToken'),
);
const ONEWIN_MEDIA_LEASE_KEYS = new Set(['version', 'kind', 'updateId', 'leaseToken']);
const ONEWIN_MEDIA_REFERENCE_KEYS = new Set([...ONEWIN_MEDIA_LEASE_KEYS, 'transactionReference']);
const ONEWIN_COMBINED_MEDIA_REFERENCE_KEYS = new Set([
  ...ONEWIN_MEDIA_REFERENCE_KEYS,
  'providerCode',
]);
const ONEWIN_MEDIA_V2_KEYS = new Set([
  ...ONEWIN_MEDIA_LEASE_KEYS,
  'receiptUrl',
  'claimedReference',
]);
const CALLBACK_KEYS = new Set([...ROOT_MENU_KEYS, 'callbackData']);
const PLAYER_ID_TEXT_KEYS = new Set([...ROOT_MENU_KEYS, 'playerId']);
const ONEWIN_USER_ID_TEXT_KEYS = new Set([...ROOT_MENU_KEYS, 'userId']);
const ONEWIN_PAYMENT_METHOD_KEYS = new Set([...ROOT_MENU_KEYS, 'providerCode']);
const ONEWIN_PAYMENT_REFERENCE_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'sessionToken',
  'providerCode',
  'proofKind',
  'transactionReference',
]);
const ONEWIN_COMBINED_PAYMENT_REFERENCE_KEYS = new Set(
  [...ONEWIN_PAYMENT_REFERENCE_KEYS].filter((key) => key !== 'sessionToken').concat('requestToken'),
);
const ONEWIN_CBE_BANK_V2_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'sessionToken',
  'proofKind',
  'receiptUrl',
  'claimedReference',
]);
const ONEWIN_COMBINED_CBE_BANK_V2_KEYS = new Set(
  [...ONEWIN_CBE_BANK_V2_KEYS].filter((key) => key !== 'sessionToken').concat('requestToken'),
);
const TELEBIRR_DESTINATION_KEYS = new Set([...ROOT_MENU_KEYS, 'playerId']);
const DEPOSIT_INTENT_KEYS = new Set([...ROOT_MENU_KEYS, 'playerId', 'amountEtb']);
const DEPOSIT_REFERENCE_KEYS = new Set([...ROOT_MENU_KEYS, 'depositToken', 'transactionReference']);
const DEPOSIT_PROOF_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'providerCode',
  'playerId',
  'transactionReference',
]);
const CBE_BIRR_BOUND_PROOF_KEYS = new Set([
  ...ROOT_MENU_KEYS,
  'instructionToken',
  'playerId',
  'transactionReference',
]);
const DEPOSIT_STATUS_KEYS = new Set([...ROOT_MENU_KEYS, 'depositToken']);
const DEPOSIT_PROOF_STATUS_KEYS = new Set([...ROOT_MENU_KEYS, 'proofToken']);
const ETB_AMOUNT_PATTERN = /^(?:[1-9][0-9]{0,7})(?:\.[0-9]{1,2})?$/u;
const COMPACT_UUID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const DIRECT_PROOF_REFERENCE_PATTERN = /^[A-Za-z0-9]+$/u;
const CBE_BANK_V2_URL_PATTERN = /^https:\/\/mbreciept\.cbe\.com\.et\/v2-[A-Za-z0-9_-]{16,64}$/u;
const NOTIFICATION_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const OUTCOME_CLAIM_KEYS = new Set(['version', 'kind']);
const OUTCOME_COMPLETE_KEYS = new Set([
  'version',
  'kind',
  'notificationId',
  'leaseToken',
  'deliveryResult',
  'telegramMessageId',
]);
const TEMPORARY_RECORD_KEYS = new Set([
  'version',
  'kind',
  'updateId',
  'privateChatId',
  'telegramMessageId',
]);
const TEMPORARY_CLEANUP_COMPLETE_KEYS = new Set([
  'version',
  'kind',
  'updateId',
  'leaseToken',
  'deletionResult',
]);
const INSTRUCTION_EXPIRY_COMPLETE_KEYS = new Set([
  'version',
  'kind',
  'instructionEventId',
  'leaseToken',
  'expiryResult',
]);

function oneHeaderValue(request: TelegramPrivateActionRequest, name: string): string | undefined {
  const values: string[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const headerName = request.rawHeaders[index];
    const headerValue = request.rawHeaders[index + 1];
    if (headerName?.toLowerCase() === name && headerValue !== undefined) {
      values.push(headerValue);
    }
  }

  if (values.length > 0) return values.length === 1 ? values[0] : undefined;

  const value = request.headers[name];
  if (Array.isArray(value)) return undefined;
  return typeof value === 'string' ? value : undefined;
}

function hasDuplicateHeader(request: TelegramPrivateActionRequest, name: string): boolean {
  let rawHeaderCount = 0;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() === name) rawHeaderCount += 1;
  }

  if (rawHeaderCount > 0) return rawHeaderCount > 1;

  return Array.isArray(request.headers[name]);
}

function canonicalTelegramIdentifier(value: unknown, permitsZero: boolean): string | undefined {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/.test(value)) {
    return undefined;
  }

  const numericValue = BigInt(value);
  if (numericValue > MAXIMUM_TELEGRAM_IDENTIFIER || (!permitsZero && numericValue === 0n)) {
    return undefined;
  }

  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function parseActionIdentity(value: Record<string, unknown>):
  | {
      readonly version: 1;
      readonly updateId: string;
      readonly telegramUserId: string;
      readonly privateChatId: string;
      readonly preferredLocale: 'en';
    }
  | undefined {
  const updateId = canonicalTelegramIdentifier(value.updateId, true);
  const telegramUserId = canonicalTelegramIdentifier(value.telegramUserId, false);
  const privateChatId = canonicalTelegramIdentifier(value.privateChatId, false);

  if (
    value.version !== 1 ||
    updateId === undefined ||
    telegramUserId === undefined ||
    privateChatId === undefined ||
    telegramUserId !== privateChatId ||
    value.preferredLocale !== 'en'
  ) {
    return undefined;
  }

  return { version: 1, updateId, telegramUserId, privateChatId, preferredLocale: 'en' };
}

function validPlayerIdText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

function validDestinationPlayerId(value: unknown): value is string {
  return validPlayerIdText(value) && value === value.trim() && !/\s/u.test(value);
}

function validDepositReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    Array.from(value).length >= TELEGRAM_PRIVATE_ACTION_REFERENCE_MIN_CODE_POINTS &&
    Array.from(value).length <= TELEGRAM_PRIVATE_ACTION_REFERENCE_MAX_CODE_POINTS &&
    /^[A-Za-z0-9._-]+$/u.test(value)
  );
}

function validDepositProofReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    Array.from(value).length >= TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MIN_CODE_POINTS &&
    Array.from(value).length <= TELEGRAM_PRIVATE_ACTION_PROOF_REFERENCE_MAX_CODE_POINTS &&
    DIRECT_PROOF_REFERENCE_PATTERN.test(value)
  );
}

/**
 * Strictly parse the versioned action envelope after transport authentication. It intentionally
 * performs only structural safety validation; platform and database authorization do not exist at
 * this stage.
 */
export function parseTelegramPrivateActionEnvelope(
  rawBody: Buffer,
): TelegramPrivateActionEnvelope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
  } catch {
    return undefined;
  }

  if (!isRecord(parsed) || typeof parsed.kind !== 'string') return undefined;

  switch (parsed.kind) {
    case 'deposit_media_enqueue': {
      const updateId = canonicalTelegramIdentifier(parsed.updateId, true);
      const privateChatId = canonicalTelegramIdentifier(parsed.privateChatId, false);
      if (
        parsed.version !== 1 ||
        Object.keys(parsed).length !== MEDIA_ENQUEUE_KEYS.size ||
        !hasOnlyKeys(parsed, MEDIA_ENQUEUE_KEYS) ||
        updateId === undefined ||
        privateChatId === undefined ||
        typeof parsed.fileId !== 'string' ||
        !/^[^\s\u0000-\u001F\u007F]{1,256}$/u.test(parsed.fileId) ||
        !['photo', 'image', 'pdf'].includes(parsed.fileKind as string) ||
        !(
          parsed.fileSize === null ||
          (typeof parsed.fileSize === 'number' &&
            Number.isSafeInteger(parsed.fileSize) &&
            parsed.fileSize >= 0 &&
            parsed.fileSize <= 5 * 1024 * 1024)
        ) ||
        !(
          parsed.caption === null ||
          (typeof parsed.caption === 'string' &&
            Array.from(parsed.caption).length <= 1024 &&
            !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(parsed.caption))
        ) ||
        !(parsed.promptPlayerId === null || validDestinationPlayerId(parsed.promptPlayerId))
      )
        return undefined;
      return {
        version: 1,
        kind: 'deposit_media_enqueue',
        updateId,
        privateChatId,
        fileId: parsed.fileId,
        fileKind: parsed.fileKind as 'photo' | 'image' | 'pdf',
        fileSize: parsed.fileSize as number | null,
        caption: parsed.caption as string | null,
        promptPlayerId: parsed.promptPlayerId as string | null,
      };
    }
    case 'onewin_media_enqueue':
    case 'onewin_combined_media_enqueue': {
      const combined = parsed.kind === 'onewin_combined_media_enqueue';
      if (
        !hasOnlyKeys(
          parsed,
          combined ? ONEWIN_COMBINED_MEDIA_ENQUEUE_KEYS : ONEWIN_MEDIA_ENQUEUE_KEYS,
        )
      )
        return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof (combined ? parsed.requestToken : parsed.sessionToken) !== 'string' ||
        !COMPACT_UUID_PATTERN.test(
          (combined ? parsed.requestToken : parsed.sessionToken) as string,
        ) ||
        (!combined &&
          parsed.providerCode !== 'telebirr' &&
          parsed.providerCode !== 'cbe_birr' &&
          parsed.providerCode !== 'cbe_bank') ||
        typeof parsed.fileId !== 'string' ||
        !/^[^\s\u0000-\u001F\u007F]{1,256}$/u.test(parsed.fileId) ||
        (parsed.fileKind !== 'photo' && parsed.fileKind !== 'image' && parsed.fileKind !== 'pdf') ||
        !(
          parsed.fileSize === null ||
          (typeof parsed.fileSize === 'number' &&
            Number.isSafeInteger(parsed.fileSize) &&
            parsed.fileSize >= 0 &&
            parsed.fileSize <= 5 * 1024 * 1024)
        ) ||
        !(
          parsed.caption === null ||
          (typeof parsed.caption === 'string' &&
            Array.from(parsed.caption).length <= 1024 &&
            !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(parsed.caption))
        )
      )
        return undefined;
      const base = {
        ...identity,
        fileId: parsed.fileId,
        fileKind: parsed.fileKind as 'photo' | 'image' | 'pdf',
        fileSize: parsed.fileSize,
        caption: parsed.caption,
      };
      return combined
        ? {
            ...base,
            kind: 'onewin_combined_media_enqueue',
            requestToken: parsed.requestToken as string,
          }
        : {
            ...base,
            kind: 'onewin_media_enqueue',
            sessionToken: parsed.sessionToken as string,
            providerCode: parsed.providerCode as 'telebirr' | 'cbe_birr' | 'cbe_bank',
          };
    }
    case 'onewin_media_binding_lookup':
    case 'onewin_media_reference_candidate':
    case 'onewin_media_cbe_bank_v2_candidate': {
      const allowed =
        parsed.kind === 'onewin_media_binding_lookup'
          ? ONEWIN_MEDIA_LEASE_KEYS
          : parsed.kind === 'onewin_media_reference_candidate'
            ? ONEWIN_MEDIA_REFERENCE_KEYS
            : ONEWIN_MEDIA_V2_KEYS;
      const updateId = canonicalTelegramIdentifier(parsed.updateId, true);
      if (
        parsed.version !== 1 ||
        !hasOnlyKeys(parsed, allowed) ||
        updateId === undefined ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken)
      )
        return undefined;
      if (parsed.kind === 'onewin_media_binding_lookup')
        return { version: 1, kind: parsed.kind, updateId, leaseToken: parsed.leaseToken };
      if (parsed.kind === 'onewin_media_reference_candidate')
        return validDepositProofReference(parsed.transactionReference)
          ? {
              version: 1,
              kind: parsed.kind,
              updateId,
              leaseToken: parsed.leaseToken,
              transactionReference: parsed.transactionReference,
            }
          : undefined;
      if (
        typeof parsed.receiptUrl !== 'string' ||
        !CBE_BANK_V2_URL_PATTERN.test(parsed.receiptUrl) ||
        (parsed.claimedReference !== undefined &&
          (typeof parsed.claimedReference !== 'string' ||
            !/^FT[A-Z0-9]{10}$/u.test(parsed.claimedReference)))
      )
        return undefined;
      return {
        version: 1,
        kind: parsed.kind,
        updateId,
        leaseToken: parsed.leaseToken,
        receiptUrl: parsed.receiptUrl,
        ...(parsed.claimedReference === undefined
          ? {}
          : { claimedReference: parsed.claimedReference }),
      };
    }
    case 'onewin_combined_media_reference_candidate': {
      const updateId = canonicalTelegramIdentifier(parsed.updateId, true);
      return parsed.version === 1 &&
        hasOnlyKeys(parsed, ONEWIN_COMBINED_MEDIA_REFERENCE_KEYS) &&
        updateId !== undefined &&
        typeof parsed.leaseToken === 'string' &&
        NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) &&
        (parsed.providerCode === 'telebirr' ||
          parsed.providerCode === 'cbe_birr' ||
          parsed.providerCode === 'cbe_bank') &&
        validDepositProofReference(parsed.transactionReference) &&
        (parsed.providerCode !== 'cbe_bank' ||
          /^FT[A-Z0-9]{10}$/u.test(parsed.transactionReference as string))
        ? {
            version: 1,
            kind: parsed.kind,
            updateId,
            leaseToken: parsed.leaseToken,
            providerCode: parsed.providerCode,
            transactionReference: parsed.transactionReference,
          }
        : undefined;
    }
    case 'onewin_combined_media_cbe_bank_v2_candidate': {
      const updateId = canonicalTelegramIdentifier(parsed.updateId, true);
      return parsed.version === 1 &&
        hasOnlyKeys(parsed, ONEWIN_MEDIA_V2_KEYS) &&
        updateId !== undefined &&
        typeof parsed.leaseToken === 'string' &&
        NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) &&
        typeof parsed.receiptUrl === 'string' &&
        CBE_BANK_V2_URL_PATTERN.test(parsed.receiptUrl) &&
        (parsed.claimedReference === undefined ||
          (typeof parsed.claimedReference === 'string' &&
            /^FT[A-Z0-9]{10}$/u.test(parsed.claimedReference)))
        ? {
            version: 1,
            kind: parsed.kind,
            updateId,
            leaseToken: parsed.leaseToken,
            receiptUrl: parsed.receiptUrl,
            ...(parsed.claimedReference === undefined
              ? {}
              : { claimedReference: parsed.claimedReference as string }),
          }
        : undefined;
    }
    case 'deposit_media_claim':
    case 'onewin_media_claim':
      return parsed.version === 1 &&
        Object.keys(parsed).length === 2 &&
        hasOnlyKeys(parsed, OUTCOME_CLAIM_KEYS)
        ? { version: 1, kind: parsed.kind }
        : undefined;
    case 'deposit_media_complete': {
      if (
        parsed.version !== 1 ||
        Object.keys(parsed).length !== MEDIA_COMPLETE_KEYS.size ||
        !hasOnlyKeys(parsed, MEDIA_COMPLETE_KEYS) ||
        canonicalTelegramIdentifier(parsed.updateId, true) === undefined ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) ||
        !['complete', 'retry'].includes(parsed.processingResult as string)
      )
        return undefined;
      return {
        version: 1,
        kind: 'deposit_media_complete',
        updateId: parsed.updateId as string,
        leaseToken: parsed.leaseToken,
        processingResult: parsed.processingResult as 'complete' | 'retry',
      };
    }
    case 'payment_instruction_record':
    case 'deposit_temporary_record':
    case 'deposit_temporary_cancel': {
      if (
        parsed.version !== 1 ||
        !hasOnlyKeys(parsed, TEMPORARY_RECORD_KEYS) ||
        Object.keys(parsed).length !== TEMPORARY_RECORD_KEYS.size
      )
        return undefined;
      const updateId = canonicalTelegramIdentifier(parsed.updateId, true);
      const privateChatId = canonicalTelegramIdentifier(parsed.privateChatId, false);
      if (
        updateId === undefined ||
        privateChatId === undefined ||
        typeof parsed.telegramMessageId !== 'number' ||
        !Number.isSafeInteger(parsed.telegramMessageId) ||
        parsed.telegramMessageId <= 0
      ) {
        return undefined;
      }
      return {
        version: 1,
        kind: parsed.kind,
        updateId,
        privateChatId,
        telegramMessageId: parsed.telegramMessageId,
      };
    }
    case 'payment_instruction_expiry_claim':
      return parsed.version === 1 &&
        Object.keys(parsed).length === 2 &&
        hasOnlyKeys(parsed, OUTCOME_CLAIM_KEYS)
        ? { version: 1, kind: 'payment_instruction_expiry_claim' }
        : undefined;
    case 'payment_instruction_expiry_complete': {
      if (
        parsed.version !== 1 ||
        !hasOnlyKeys(parsed, INSTRUCTION_EXPIRY_COMPLETE_KEYS) ||
        Object.keys(parsed).length !== INSTRUCTION_EXPIRY_COMPLETE_KEYS.size ||
        typeof parsed.instructionEventId !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.instructionEventId) ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) ||
        !['complete', 'retry', 'unavailable'].includes(parsed.expiryResult as string)
      )
        return undefined;
      return {
        version: 1,
        kind: 'payment_instruction_expiry_complete',
        instructionEventId: parsed.instructionEventId,
        leaseToken: parsed.leaseToken,
        expiryResult: parsed.expiryResult as 'complete' | 'retry' | 'unavailable',
      };
    }
    case 'deposit_temporary_cleanup_claim':
      return parsed.version === 1 &&
        Object.keys(parsed).length === 2 &&
        hasOnlyKeys(parsed, OUTCOME_CLAIM_KEYS)
        ? { version: 1, kind: 'deposit_temporary_cleanup_claim' }
        : undefined;
    case 'deposit_temporary_cleanup_complete': {
      if (
        parsed.version !== 1 ||
        !hasOnlyKeys(parsed, TEMPORARY_CLEANUP_COMPLETE_KEYS) ||
        Object.keys(parsed).length !== TEMPORARY_CLEANUP_COMPLETE_KEYS.size ||
        canonicalTelegramIdentifier(parsed.updateId, true) === undefined ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) ||
        !['deleted', 'retry', 'unavailable'].includes(parsed.deletionResult as string)
      ) {
        return undefined;
      }
      return {
        version: 1,
        kind: 'deposit_temporary_cleanup_complete',
        updateId: parsed.updateId as string,
        leaseToken: parsed.leaseToken,
        deletionResult: parsed.deletionResult as 'deleted' | 'retry' | 'unavailable',
      };
    }
    case 'deposit_outcome_claim':
    case 'onewin_outcome_claim':
      return parsed.version === 1 &&
        Object.keys(parsed).length === 2 &&
        hasOnlyKeys(parsed, OUTCOME_CLAIM_KEYS)
        ? { version: 1, kind: parsed.kind }
        : undefined;
    case 'receiver_sms_screenshot_reference_probe': {
      if (
        parsed.version !== 1 ||
        Object.keys(parsed).length !== SCREENSHOT_REFERENCE_PROBE_KEYS.size ||
        !hasOnlyKeys(parsed, SCREENSHOT_REFERENCE_PROBE_KEYS) ||
        (parsed.providerCode !== 'telebirr' && parsed.providerCode !== 'cbe_birr') ||
        typeof parsed.transactionReference !== 'string' ||
        !/^[A-Z0-9]{10,11}$/u.test(parsed.transactionReference) ||
        !/[0-9]/u.test(parsed.transactionReference) ||
        parsed.transactionReference.length !== (parsed.providerCode === 'telebirr' ? 10 : 11)
      )
        return undefined;
      return {
        version: 1,
        kind: 'receiver_sms_screenshot_reference_probe',
        providerCode: parsed.providerCode,
        transactionReference: parsed.transactionReference,
      };
    }
    case 'deposit_outcome_complete':
    case 'onewin_outcome_complete':
      if (
        parsed.version !== 1 ||
        Object.keys(parsed).length !== OUTCOME_COMPLETE_KEYS.size ||
        !hasOnlyKeys(parsed, OUTCOME_COMPLETE_KEYS) ||
        typeof parsed.notificationId !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.notificationId) ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) ||
        !['sent', 'retry', 'unavailable'].includes(parsed.deliveryResult as string) ||
        !(
          parsed.telegramMessageId === null ||
          (typeof parsed.telegramMessageId === 'number' &&
            Number.isSafeInteger(parsed.telegramMessageId) &&
            parsed.telegramMessageId > 0)
        ) ||
        (parsed.deliveryResult === 'sent') !== (parsed.telegramMessageId !== null)
      )
        return undefined;
      return {
        version: 1,
        kind: parsed.kind,
        notificationId: parsed.notificationId,
        leaseToken: parsed.leaseToken,
        deliveryResult: parsed.deliveryResult as 'sent' | 'retry' | 'unavailable',
        telegramMessageId: parsed.telegramMessageId as number | null,
      };
    case 'player_validation_outcome_claim':
    case 'referral_notification_claim':
      return parsed.version === 1 &&
        Object.keys(parsed).length === 2 &&
        hasOnlyKeys(parsed, OUTCOME_CLAIM_KEYS)
        ? { version: 1, kind: parsed.kind }
        : undefined;
    case 'player_validation_outcome_complete':
    case 'referral_notification_complete':
      if (
        parsed.version !== 1 ||
        Object.keys(parsed).length !== OUTCOME_COMPLETE_KEYS.size ||
        !hasOnlyKeys(parsed, OUTCOME_COMPLETE_KEYS) ||
        typeof parsed.notificationId !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.notificationId) ||
        typeof parsed.leaseToken !== 'string' ||
        !NOTIFICATION_UUID_PATTERN.test(parsed.leaseToken) ||
        !['sent', 'retry', 'unavailable'].includes(parsed.deliveryResult as string) ||
        !(
          parsed.telegramMessageId === null ||
          (typeof parsed.telegramMessageId === 'number' &&
            Number.isSafeInteger(parsed.telegramMessageId) &&
            parsed.telegramMessageId > 0)
        ) ||
        (parsed.deliveryResult === 'sent') !== (parsed.telegramMessageId !== null)
      )
        return undefined;
      return {
        version: 1,
        kind: parsed.kind,
        notificationId: parsed.notificationId,
        leaseToken: parsed.leaseToken,
        deliveryResult: parsed.deliveryResult as 'sent' | 'retry' | 'unavailable',
        telegramMessageId: parsed.telegramMessageId as number | null,
      };
    case 'root_menu': {
      if (!hasOnlyKeys(parsed, REFERRAL_ROOT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity) return undefined;
      if (parsed.referralCode === undefined) return { ...identity, kind: 'root_menu' };
      return typeof parsed.referralCode === 'string' && /^[0-9a-f]{32}$/u.test(parsed.referralCode)
        ? { ...identity, kind: 'root_menu', referralCode: parsed.referralCode }
        : undefined;
    }
    case 'referral_overview_command':
    case 'referral_payout_preview_command':
    case 'onewin_menu_command':
    case 'deposit_platform_mode_probe_command':
    case 'onewin_platform_select_command':
    case 'kemerbet_platform_select_command':
    case 'onewin_capture_probe_command':
    case 'onewin_payment_session_probe_command':
    case 'onewin_payment_session_descriptor_command':
    case 'onewin_combined_start_command':
    case 'onewin_user_id_begin_command':
    case 'onewin_saved_user_id_change_begin_command': {
      if (!hasOnlyKeys(parsed, ROOT_MENU_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity ? { ...identity, kind: parsed.kind } : undefined;
    }
    case 'referral_payout_confirm_command': {
      if (!hasOnlyKeys(parsed, REFERRAL_CONFIRM_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.confirmationToken === 'string' &&
        /^[0-9a-f]{32}$/u.test(parsed.confirmationToken)
        ? {
            ...identity,
            kind: 'referral_payout_confirm_command',
            confirmationToken: parsed.confirmationToken,
          }
        : undefined;
    }
    case 'saved_telebirr_destination_command': {
      if (!hasOnlyKeys(parsed, ROOT_MENU_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity ? { ...identity, kind: 'saved_telebirr_destination_command' } : undefined;
    }
    case 'saved_cbe_sms_destination_command': {
      if (!hasOnlyKeys(parsed, ROOT_MENU_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity ? { ...identity, kind: 'saved_cbe_sms_destination_command' } : undefined;
    }
    case 'saved_combined_destination_command': {
      if (!hasOnlyKeys(parsed, COMBINED_DESTINATION_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity || !Array.isArray(parsed.providerCodes)) return undefined;
      const codes = parsed.providerCodes;
      const ordered = ['telebirr', 'cbe_birr', 'cbe_bank'];
      if (
        codes.length < 1 ||
        codes.length > 3 ||
        codes.some(
          (code, index) =>
            typeof code !== 'string' ||
            !ordered.includes(code) ||
            (index > 0 && ordered.indexOf(code) <= ordered.indexOf(codes[index - 1])),
        )
      )
        return undefined;
      return {
        ...identity,
        kind: 'saved_combined_destination_command',
        providerCodes: codes as Array<'telebirr' | 'cbe_birr' | 'cbe_bank'>,
      };
    }
    case 'save_player_selection_command': {
      if (!hasOnlyKeys(parsed, PLAYER_ID_TEXT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity && validDestinationPlayerId(parsed.playerId)
        ? { ...identity, kind: 'save_player_selection_command', playerId: parsed.playerId }
        : undefined;
    }
    case 'player_validation_request_command': {
      if (!hasOnlyKeys(parsed, PLAYER_ID_TEXT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.playerId === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(parsed.playerId)
        ? { ...identity, kind: 'player_validation_request_command', playerId: parsed.playerId }
        : undefined;
    }
    case 'onewin_user_id_text_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_USER_ID_TEXT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.userId === 'string' &&
        /^[1-9][0-9]{0,14}$/u.test(parsed.userId)
        ? { ...identity, kind: 'onewin_user_id_text_command', userId: parsed.userId }
        : undefined;
    }
    case 'onewin_payment_method_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_PAYMENT_METHOD_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        (parsed.providerCode === 'telebirr' ||
          parsed.providerCode === 'cbe_birr' ||
          parsed.providerCode === 'cbe_bank')
        ? { ...identity, kind: 'onewin_payment_method_command', providerCode: parsed.providerCode }
        : undefined;
    }
    case 'onewin_payment_reference_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_PAYMENT_REFERENCE_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.sessionToken !== 'string' ||
        !COMPACT_UUID_PATTERN.test(parsed.sessionToken) ||
        (parsed.providerCode !== 'telebirr' &&
          parsed.providerCode !== 'cbe_birr' &&
          parsed.providerCode !== 'cbe_bank') ||
        (parsed.proofKind !== 'text' &&
          parsed.proofKind !== 'photo' &&
          parsed.proofKind !== 'document') ||
        !validDepositProofReference(parsed.transactionReference) ||
        (parsed.providerCode === 'cbe_bank' &&
          !/^FT[A-Z0-9]{10}$/u.test(parsed.transactionReference))
      )
        return undefined;
      return {
        ...identity,
        kind: 'onewin_payment_reference_command',
        sessionToken: parsed.sessionToken,
        providerCode: parsed.providerCode,
        proofKind: parsed.proofKind,
        transactionReference: parsed.transactionReference,
      };
    }
    case 'onewin_combined_reference_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_COMBINED_PAYMENT_REFERENCE_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.requestToken === 'string' &&
        COMPACT_UUID_PATTERN.test(parsed.requestToken) &&
        (parsed.providerCode === 'telebirr' ||
          parsed.providerCode === 'cbe_birr' ||
          parsed.providerCode === 'cbe_bank') &&
        (parsed.proofKind === 'text' ||
          parsed.proofKind === 'photo' ||
          parsed.proofKind === 'document') &&
        validDepositProofReference(parsed.transactionReference) &&
        (parsed.providerCode !== 'cbe_bank' ||
          /^FT[A-Z0-9]{10}$/u.test(parsed.transactionReference as string))
        ? {
            ...identity,
            kind: parsed.kind,
            requestToken: parsed.requestToken,
            providerCode: parsed.providerCode,
            proofKind: parsed.proofKind,
            transactionReference: parsed.transactionReference,
          }
        : undefined;
    }
    case 'onewin_cbe_bank_v2_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_CBE_BANK_V2_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.sessionToken !== 'string' ||
        !COMPACT_UUID_PATTERN.test(parsed.sessionToken) ||
        (parsed.proofKind !== 'v2_link' &&
          parsed.proofKind !== 'photo' &&
          parsed.proofKind !== 'document') ||
        typeof parsed.receiptUrl !== 'string' ||
        !CBE_BANK_V2_URL_PATTERN.test(parsed.receiptUrl) ||
        (parsed.claimedReference !== undefined &&
          (typeof parsed.claimedReference !== 'string' ||
            !/^FT[A-Z0-9]{10}$/u.test(parsed.claimedReference)))
      )
        return undefined;
      return {
        ...identity,
        kind: 'onewin_cbe_bank_v2_command',
        sessionToken: parsed.sessionToken,
        proofKind: parsed.proofKind,
        receiptUrl: parsed.receiptUrl,
        ...(parsed.claimedReference === undefined
          ? {}
          : { claimedReference: parsed.claimedReference }),
      };
    }
    case 'onewin_combined_cbe_bank_v2_command': {
      if (!hasOnlyKeys(parsed, ONEWIN_COMBINED_CBE_BANK_V2_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.requestToken === 'string' &&
        COMPACT_UUID_PATTERN.test(parsed.requestToken) &&
        (parsed.proofKind === 'v2_link' ||
          parsed.proofKind === 'photo' ||
          parsed.proofKind === 'document') &&
        typeof parsed.receiptUrl === 'string' &&
        CBE_BANK_V2_URL_PATTERN.test(parsed.receiptUrl) &&
        (parsed.claimedReference === undefined ||
          (typeof parsed.claimedReference === 'string' &&
            /^FT[A-Z0-9]{10}$/u.test(parsed.claimedReference)))
        ? {
            ...identity,
            kind: parsed.kind,
            requestToken: parsed.requestToken,
            proofKind: parsed.proofKind,
            receiptUrl: parsed.receiptUrl,
            ...(parsed.claimedReference === undefined
              ? {}
              : { claimedReference: parsed.claimedReference as string }),
          }
        : undefined;
    }
    case 'saved_telebirr_proof_command': {
      if (!hasOnlyKeys(parsed, SAVED_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity && validDepositProofReference(parsed.transactionReference)
        ? {
            ...identity,
            kind: 'saved_telebirr_proof_command',
            transactionReference: parsed.transactionReference,
          }
        : undefined;
    }
    case 'saved_receiver_sms_proof_command': {
      if (!hasOnlyKeys(parsed, SAVED_RECEIVER_SMS_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        (parsed.providerCode === 'cbe_birr' || parsed.providerCode === 'telebirr') &&
        validDepositProofReference(parsed.transactionReference)
        ? {
            ...identity,
            kind: 'saved_receiver_sms_proof_command',
            providerCode: parsed.providerCode,
            transactionReference: parsed.transactionReference,
          }
        : undefined;
    }
    case 'saved_cbe_bank_proof_command': {
      if (!hasOnlyKeys(parsed, SAVED_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      return identity &&
        typeof parsed.transactionReference === 'string' &&
        /^FT[A-Z0-9]{10}$/u.test(parsed.transactionReference)
        ? {
            ...identity,
            kind: 'saved_cbe_bank_proof_command',
            transactionReference: parsed.transactionReference,
          }
        : undefined;
    }
    case 'cbe_bank_v2_proof_command': {
      if (!hasOnlyKeys(parsed, CBE_BANK_V2_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.receiptUrl !== 'string' ||
        !CBE_BANK_V2_URL_PATTERN.test(parsed.receiptUrl) ||
        (parsed.playerId !== undefined && !validPlayerIdText(parsed.playerId)) ||
        (parsed.claimedReference !== undefined &&
          (typeof parsed.claimedReference !== 'string' ||
            !/^FT[A-Z0-9]{10}$/u.test(parsed.claimedReference)))
      )
        return undefined;
      return {
        ...identity,
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: parsed.receiptUrl,
        ...(parsed.playerId === undefined ? {} : { playerId: parsed.playerId }),
        ...(parsed.claimedReference === undefined
          ? {}
          : { claimedReference: parsed.claimedReference }),
      };
    }
    case 'player_registration_callback': {
      if (!hasOnlyKeys(parsed, CALLBACK_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.callbackData !== 'string' ||
        !parseTelegramPlayerRegistrationCapabilityCallback(parsed.callbackData)
      ) {
        return undefined;
      }

      return {
        ...identity,
        kind: 'player_registration_callback',
        callbackData: parsed.callbackData,
      };
    }
    case 'player_id_text': {
      if (!hasOnlyKeys(parsed, PLAYER_ID_TEXT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity || !validPlayerIdText(parsed.playerId)) return undefined;

      return { ...identity, kind: 'player_id_text', playerId: parsed.playerId };
    }
    case 'telebirr_deposit_destination_command': {
      if (!hasOnlyKeys(parsed, TELEBIRR_DESTINATION_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity || !validDestinationPlayerId(parsed.playerId)) return undefined;

      return {
        ...identity,
        kind: 'telebirr_deposit_destination_command',
        playerId: parsed.playerId,
      };
    }
    case 'deposit_intent_command': {
      if (!hasOnlyKeys(parsed, DEPOSIT_INTENT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        !validPlayerIdText(parsed.playerId) ||
        typeof parsed.amountEtb !== 'string' ||
        !ETB_AMOUNT_PATTERN.test(parsed.amountEtb)
      ) {
        return undefined;
      }
      return {
        ...identity,
        kind: 'deposit_intent_command',
        playerId: parsed.playerId,
        amountEtb: parsed.amountEtb,
      };
    }
    case 'deposit_reference_command': {
      if (!hasOnlyKeys(parsed, DEPOSIT_REFERENCE_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.depositToken !== 'string' ||
        parsed.depositToken.length !== TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH ||
        !COMPACT_UUID_PATTERN.test(parsed.depositToken) ||
        !validDepositReference(parsed.transactionReference)
      ) {
        return undefined;
      }
      return {
        ...identity,
        kind: 'deposit_reference_command',
        depositToken: parsed.depositToken,
        transactionReference: parsed.transactionReference,
      };
    }
    case 'deposit_proof_command': {
      if (!hasOnlyKeys(parsed, DEPOSIT_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        (parsed.providerCode !== 'cbe_birr' &&
          parsed.providerCode !== 'telebirr' &&
          parsed.providerCode !== 'cbe_bank') ||
        !validPlayerIdText(parsed.playerId) ||
        !validDepositProofReference(parsed.transactionReference) ||
        (parsed.providerCode === 'cbe_bank' &&
          !/^FT[A-Z0-9]{10}$/u.test(parsed.transactionReference))
      ) {
        return undefined;
      }
      return {
        ...identity,
        kind: 'deposit_proof_command',
        providerCode: parsed.providerCode,
        playerId: parsed.playerId,
        transactionReference: parsed.transactionReference,
      };
    }
    case 'cbe_birr_dry_run_instruction_command': {
      if (!hasOnlyKeys(parsed, PLAYER_ID_TEXT_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity || !validDestinationPlayerId(parsed.playerId)) return undefined;
      return {
        ...identity,
        kind: 'cbe_birr_dry_run_instruction_command',
        playerId: parsed.playerId,
      };
    }
    case 'cbe_birr_bound_dry_run_proof_command': {
      if (!hasOnlyKeys(parsed, CBE_BIRR_BOUND_PROOF_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        !validDestinationPlayerId(parsed.playerId) ||
        typeof parsed.instructionToken !== 'string' ||
        !COMPACT_UUID_PATTERN.test(parsed.instructionToken) ||
        typeof parsed.transactionReference !== 'string' ||
        !/^SYNTHCBE[A-Z0-9]{4,24}$/u.test(parsed.transactionReference)
      ) {
        return undefined;
      }
      return {
        ...identity,
        kind: 'cbe_birr_bound_dry_run_proof_command',
        instructionToken: parsed.instructionToken,
        playerId: parsed.playerId,
        transactionReference: parsed.transactionReference,
      };
    }
    case 'deposit_proof_status_command': {
      if (!hasOnlyKeys(parsed, DEPOSIT_PROOF_STATUS_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (!identity || !isTelegramDepositProofToken(parsed.proofToken)) return undefined;
      return { ...identity, kind: 'deposit_proof_status_command', proofToken: parsed.proofToken };
    }
    case 'deposit_status_command': {
      if (!hasOnlyKeys(parsed, DEPOSIT_STATUS_KEYS)) return undefined;
      const identity = parseActionIdentity(parsed);
      if (
        !identity ||
        typeof parsed.depositToken !== 'string' ||
        parsed.depositToken.length !== TELEGRAM_PRIVATE_ACTION_DEPOSIT_TOKEN_LENGTH ||
        !COMPACT_UUID_PATTERN.test(parsed.depositToken)
      ) {
        return undefined;
      }
      return { ...identity, kind: 'deposit_status_command', depositToken: parsed.depositToken };
    }
    default:
      return undefined;
  }
}

function bodyDigest(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}

function nonceDigest(nonce: string): string {
  return createHash('sha256')
    .update(telegramPrivateActionNonceDigestInput(nonce), 'utf8')
    .digest('hex');
}

function transportSignature(
  transportHmacSecret: string,
  timestamp: string,
  nonce: string,
  rawBody: Buffer,
): string {
  return createHmac('sha256', Buffer.from(transportHmacSecret, 'hex'))
    .update(
      telegramPrivateActionSignatureInput({
        timestamp,
        nonce,
        bodyByteLength: rawBody.byteLength,
        bodySha256: bodyDigest(rawBody),
      }),
      'utf8',
    )
    .digest('base64url');
}

/**
 * Verify an inert action request without registering an HTTP route, creating a pool, accessing a
 * credential other than the supplied test key, or dispatching an action. Every rejected request
 * returns `undefined` so raw callback/text material cannot surface through error messages.
 */
export async function verifyTelegramPrivateActionRequest(
  request: TelegramPrivateActionRequest,
  rawBody: Buffer,
  options: TelegramPrivateActionVerificationOptions,
): Promise<TelegramPrivateActionEnvelope | undefined> {
  if (options.nonceStore.durable !== true) return undefined;

  const requiredOrOptionalHeaders = [
    'content-type',
    'content-encoding',
    TELEGRAM_PRIVATE_ACTION_HEADERS.keyId,
    TELEGRAM_PRIVATE_ACTION_HEADERS.timestamp,
    TELEGRAM_PRIVATE_ACTION_HEADERS.nonce,
    TELEGRAM_PRIVATE_ACTION_HEADERS.signature,
  ];

  if (
    requiredOrOptionalHeaders.some((name) => hasDuplicateHeader(request, name)) ||
    request.method !== 'POST' ||
    request.url !== TELEGRAM_PRIVATE_ACTION_PATH ||
    rawBody.byteLength > TELEGRAM_PRIVATE_ACTION_MAX_BODY_BYTES ||
    oneHeaderValue(request, 'content-type') !== TELEGRAM_PRIVATE_ACTION_CONTENT_TYPE ||
    oneHeaderValue(request, 'content-encoding') !== undefined ||
    oneHeaderValue(request, TELEGRAM_PRIVATE_ACTION_HEADERS.keyId) !==
      TELEGRAM_PRIVATE_ACTION_KEY_ID
  ) {
    return undefined;
  }

  const timestamp = oneHeaderValue(request, TELEGRAM_PRIVATE_ACTION_HEADERS.timestamp);
  const nonce = oneHeaderValue(request, TELEGRAM_PRIVATE_ACTION_HEADERS.nonce);
  const presentedSignature = oneHeaderValue(request, TELEGRAM_PRIVATE_ACTION_HEADERS.signature);
  if (!timestamp || !TIMESTAMP_PATTERN.test(timestamp) || !nonce || !NONCE_PATTERN.test(nonce)) {
    return undefined;
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(options.now.getTime() / 1000);
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(nowSeconds - timestampSeconds) > TELEGRAM_PRIVATE_ACTION_MAX_TIMESTAMP_SKEW_SECONDS
  ) {
    return undefined;
  }

  const signatureMatch = presentedSignature?.match(SIGNATURE_PATTERN);
  if (!signatureMatch?.[1]) return undefined;

  const expectedSignature = transportSignature(
    options.transportHmacSecret,
    timestamp,
    nonce,
    rawBody,
  );
  if (
    !timingSafeEqual(Buffer.from(expectedSignature, 'utf8'), Buffer.from(signatureMatch[1], 'utf8'))
  ) {
    return undefined;
  }

  const action = parseTelegramPrivateActionEnvelope(rawBody);
  if (!action) return undefined;

  const nowMs = options.now.getTime();
  const expiresAtMs = Math.max(
    nowMs + TELEGRAM_PRIVATE_ACTION_MAX_TIMESTAMP_SKEW_SECONDS * 1000,
    (timestampSeconds + TELEGRAM_PRIVATE_ACTION_MAX_TIMESTAMP_SKEW_SECONDS) * 1000,
  );
  if (!(await options.nonceStore.reserve(nonceDigest(nonce), expiresAtMs, nowMs))) return undefined;

  return action;
}

/** Test-only composition helper. It is deliberately not imported by Fastify application startup. */
export async function verifyAndDispatchTelegramPrivateActionForTest(
  request: TelegramPrivateActionRequest,
  rawBody: Buffer,
  options: TelegramPrivateActionVerificationOptions,
  dispatcher: TelegramPrivateActionDispatcher,
): Promise<boolean> {
  const action = await verifyTelegramPrivateActionRequest(request, rawBody, options);
  if (!action) return false;

  await dispatcher.dispatch(action);
  return true;
}

export function createTelegramPrivateActionSignatureForTest(
  transportHmacSecret: string,
  timestamp: string,
  nonce: string,
  rawBody: Buffer,
): string {
  return `${TELEGRAM_PRIVATE_ACTION_KEY_ID}.${transportSignature(
    transportHmacSecret,
    timestamp,
    nonce,
    rawBody,
  )}`;
}

export { redactTelegramPrivateActionForLog };
