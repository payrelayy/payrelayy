import { createHash } from 'node:crypto';

/** The Cash API endpoint is fixed. A caller cannot redirect a protected API key to another host. */
export const ONE_WIN_DEPOSIT_URL = 'https://api.1win.win/api/v1/client/deposit' as const;
export const ONE_WIN_DEPOSIT_MINIMUM_MINOR = 10_000 as const;
export const ONE_WIN_DEPOSIT_MAXIMUM_MINOR = 2_500_000 as const;

const MAX_RESPONSE_BYTES = 8_192;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 15_000;
/** The numeric API field can represent every accepted ID exactly. */
const USER_ID = /^[1-9][0-9]{0,14}$/u;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/u;
const PRINTABLE_SECRET = /^[\x21-\x7e]{1,4096}$/u;
const JSON_CONTENT_TYPE = /^application\/json(?:\s*;|$)/iu;
const EXACT_INVALID_USER_MESSAGE = 'Wrong user id, user not found';

export type OneWinDepositInputErrorCode =
  | 'invalid_user_id'
  | 'invalid_amount'
  | 'invalid_idempotency_key'
  | 'invalid_api_key'
  | 'invalid_timeout';

/** Invalid local inputs stop before a request; the error never includes account IDs or secrets. */
export class OneWinDepositInputError extends Error {
  constructor(readonly code: OneWinDepositInputErrorCode) {
    super(`Invalid 1win deposit input: ${code}.`);
    this.name = 'OneWinDepositInputError';
  }
}

/** Supplied only by a server worker after its durable payment claim and final-action fence. */
export interface OneWinDepositRequest {
  readonly userId: string;
  readonly amountMinor: number;
  /** A unique, durably persisted key for this exact authorized external attempt. */
  readonly idempotencyKey: string;
}

export interface OneWinDepositDependencies {
  /** A second local guard. Database route authority must also be checked by the worker. */
  readonly enabled?: boolean;
  /** The API key must be read from the protected server runtime, never from a bot or browser. */
  readonly apiKey?: string;
  /** For hermetic tests. Production uses the fixed HTTPS endpoint through global fetch. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export type OneWinDepositResult =
  | {
      /** No request was sent. The client is deliberately off by default. */
      readonly kind: 'disabled';
    }
  | {
      readonly kind: 'confirmed';
      readonly httpStatus: 201;
      readonly providerDepositId: string;
      readonly cashId: string;
      readonly userId: string;
      readonly amountMinor: number;
      /** SHA-256 of the exact bounded provider response, for durable evidence. */
      readonly evidenceDigest: string;
    }
  | {
      /** This exact provider rejection proves no credit for this User ID. */
      readonly kind: 'invalid_user_id';
      readonly httpStatus: 400;
      readonly errorCode: 'CASH01';
      readonly errorMessage: typeof EXACT_INVALID_USER_MESSAGE;
      readonly evidenceDigest: string;
    }
  | {
      /** Never submit a second attempt from this result without reconciliation or Owner review. */
      readonly kind: 'uncertain';
      readonly reason:
        | 'transport_failure'
        | 'timeout'
        | 'unexpected_status'
        | 'invalid_response'
        | 'unmatched_success_response'
        | 'unrecognized_rejection';
      readonly httpStatus?: number;
    };

function validateDependencies(
  dependencies: Pick<OneWinDepositDependencies, 'apiKey' | 'timeoutMs'>,
) {
  const apiKey = dependencies.apiKey;
  if (typeof apiKey !== 'string' || !PRINTABLE_SECRET.test(apiKey))
    throw new OneWinDepositInputError('invalid_api_key');
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > MAX_TIMEOUT_MS)
    throw new OneWinDepositInputError('invalid_timeout');
  return { timeoutMs, apiKey };
}

function validateRequest(request: OneWinDepositRequest, dependencies: OneWinDepositDependencies) {
  const validatedDependencies = validateDependencies(dependencies);
  if (typeof request.userId !== 'string' || !USER_ID.test(request.userId))
    throw new OneWinDepositInputError('invalid_user_id');
  if (
    !Number.isSafeInteger(request.amountMinor) ||
    request.amountMinor < ONE_WIN_DEPOSIT_MINIMUM_MINOR ||
    request.amountMinor > ONE_WIN_DEPOSIT_MAXIMUM_MINOR
  )
    throw new OneWinDepositInputError('invalid_amount');
  if (typeof request.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(request.idempotencyKey))
    throw new OneWinDepositInputError('invalid_idempotency_key');
  return validatedDependencies;
}

/** Validate protected secrets and timeout before a durable claim is leased. */
export function assertOneWinDepositConfiguration(
  dependencies: Pick<OneWinDepositDependencies, 'apiKey' | 'timeoutMs'>,
): void {
  validateDependencies(dependencies);
}

/** Preflight for an already claimed order; it performs no network or ledger action. */
export function assertOneWinDepositInput(
  request: OneWinDepositRequest,
  dependencies: Pick<OneWinDepositDependencies, 'apiKey' | 'timeoutMs'>,
): void {
  validateRequest(request, dependencies);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function positiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function amountToMinor(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const decimal = /^(\d{1,6})(?:\.(\d{1,2}))?$/u.exec(String(value));
  if (!decimal) return undefined;
  const minor = Number(decimal[1]) * 100 + Number((decimal[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : undefined;
}

async function readBoundedJson(response: Response): Promise<{
  readonly value: unknown;
  readonly digest: string;
} | null> {
  if (response.redirected || !JSON_CONTENT_TYPE.test(response.headers.get('content-type') ?? ''))
    return null;
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.byteLength;
    if (length > MAX_RESPONSE_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(part.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return {
      value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown,
      digest: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch {
    return null;
  }
}

/**
 * Performs at most one fixed-endpoint POST. This transport is not a payment claim or credit
 * authority: its caller must persist a unique idempotency key and fence the final action first.
 * A timeout or any response other than the exact known outcomes remains uncertain.
 */
export async function postOneWinDepositOnce(
  request: OneWinDepositRequest,
  dependencies: OneWinDepositDependencies,
): Promise<OneWinDepositResult> {
  if (dependencies.enabled !== true) return { kind: 'disabled' };
  const { timeoutMs, apiKey } = validateRequest(request, dependencies);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (dependencies.fetch ?? fetch)(ONE_WIN_DEPOSIT_URL, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'idempotency-key': request.idempotencyKey,
      },
      body: JSON.stringify({ userId: Number(request.userId), amount: request.amountMinor / 100 }),
      signal: controller.signal,
    });
    if (response.status !== 201 && response.status !== 400)
      return { kind: 'uncertain', reason: 'unexpected_status', httpStatus: response.status };
    const parsed = await readBoundedJson(response);
    if (!parsed)
      return { kind: 'uncertain', reason: 'invalid_response', httpStatus: response.status };
    const value = parsed.value;
    if (response.status === 400) {
      if (
        record(value) &&
        value.errorCode === 'CASH01' &&
        value.errorMessage === EXACT_INVALID_USER_MESSAGE &&
        !['id', 'depositId', 'transactionId', 'cashId', 'amount', 'userId'].some((field) =>
          Object.hasOwn(value, field),
        )
      )
        return {
          kind: 'invalid_user_id',
          httpStatus: 400,
          errorCode: 'CASH01',
          errorMessage: EXACT_INVALID_USER_MESSAGE,
          evidenceDigest: parsed.digest,
        };
      return { kind: 'uncertain', reason: 'unrecognized_rejection', httpStatus: 400 };
    }
    if (
      !record(value) ||
      Object.hasOwn(value, 'errorCode') ||
      Object.hasOwn(value, 'errorMessage') ||
      !positiveSafeInteger(value.id) ||
      !positiveSafeInteger(value.cashId) ||
      !positiveSafeInteger(value.userId) ||
      value.userId !== Number(request.userId) ||
      amountToMinor(value.amount) !== request.amountMinor
    )
      return { kind: 'uncertain', reason: 'unmatched_success_response', httpStatus: 201 };
    return {
      kind: 'confirmed',
      httpStatus: 201,
      providerDepositId: String(value.id),
      cashId: String(value.cashId),
      userId: request.userId,
      amountMinor: request.amountMinor,
      evidenceDigest: parsed.digest,
    };
  } catch {
    return {
      kind: 'uncertain',
      reason: controller.signal.aborted ? 'timeout' : 'transport_failure',
    };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
