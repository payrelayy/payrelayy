import {
  assertOneWinDepositConfiguration,
  assertOneWinDepositInput,
  type OneWinDepositDependencies,
  type OneWinDepositRequest,
  type OneWinDepositResult,
} from './index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const POSITIVE_ID = /^[1-9][0-9]{0,15}$/u;

/** A protected SQL claim must supply one prepared attempt for one already verified payment. */
export interface OneWinPreparedCreditAttempt {
  readonly depositIntentId: string;
  readonly paymentClaimId: string;
  readonly targetId: string;
  readonly attemptId: string;
  readonly leaseToken: string;
  readonly finalActionFenced: false;
  readonly request: OneWinDepositRequest;
}

/** The SQL fence must attest the exact attempt and target immediately before the POST. */
export interface OneWinFencedCreditAttempt extends Omit<
  OneWinPreparedCreditAttempt,
  'finalActionFenced'
> {
  readonly finalActionFenced: true;
}

export type OneWinRecordedCreditResult = Exclude<
  OneWinDepositResult,
  { readonly kind: 'disabled' }
>;

/**
 * These methods must be backed by private, atomic SQL functions. In particular, claimPrepared
 * must never return an attempt whose final action was fenced or whose outcome is unresolved.
 */
export interface OneWinCreditDurableStore {
  claimPrepared(): Promise<OneWinPreparedCreditAttempt | null>;
  /** Persist an invalid local claim/request for Owner review before its lease can be reused. */
  holdPreFenceAttempt(
    prepared: OneWinPreparedCreditAttempt,
    reasonCode: 'invalid_binding' | 'invalid_request',
  ): Promise<void>;
  fenceFinalAction(
    prepared: OneWinPreparedCreditAttempt,
  ): Promise<OneWinFencedCreditAttempt | null>;
  recordResult(
    fenced: OneWinFencedCreditAttempt,
    result: OneWinRecordedCreditResult,
  ): Promise<void>;
}

export interface OneWinCreditWorkerDependencies {
  /** Both this guard and the SQL route control must be deliberately enabled for a live route. */
  readonly enabled?: boolean;
  readonly store: OneWinCreditDurableStore;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  /** Must be supplied explicitly by the protected server composition; absent means off. */
  readonly transport?: (
    request: OneWinDepositRequest,
    dependencies: OneWinDepositDependencies,
  ) => Promise<OneWinDepositResult>;
}

export type OneWinCreditCycleResult =
  | { readonly kind: 'disabled' | 'idle' | 'claim_unavailable' | 'preflight_rejected' }
  | {
      readonly kind:
        'preflight_hold_unavailable' | 'fence_denied' | 'fence_unavailable' | 'record_unavailable';
    }
  | {
      readonly kind: 'recorded';
      readonly resultKind: OneWinRecordedCreditResult['kind'];
    };

function validBinding(attempt: OneWinPreparedCreditAttempt): boolean {
  return (
    record(attempt) &&
    UUID.test(attempt.depositIntentId) &&
    UUID.test(attempt.paymentClaimId) &&
    UUID.test(attempt.targetId) &&
    UUID.test(attempt.attemptId) &&
    UUID.test(attempt.leaseToken) &&
    attempt.finalActionFenced === false
  );
}

function exactFencedBinding(
  prepared: OneWinPreparedCreditAttempt,
  fenced: OneWinFencedCreditAttempt | null,
): fenced is OneWinFencedCreditAttempt {
  return (
    record(fenced) &&
    record(fenced.request) &&
    fenced.finalActionFenced === true &&
    fenced.depositIntentId === prepared.depositIntentId &&
    fenced.paymentClaimId === prepared.paymentClaimId &&
    fenced.targetId === prepared.targetId &&
    fenced.attemptId === prepared.attemptId &&
    fenced.leaseToken === prepared.leaseToken &&
    fenced.request.userId === prepared.request.userId &&
    fenced.request.amountMinor === prepared.request.amountMinor &&
    fenced.request.idempotencyKey === prepared.request.idempotencyKey
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safePositiveIdText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    POSITIVE_ID.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    String(Number(value)) === value
  );
}

function normalizeResult(
  result: unknown,
  request: OneWinDepositRequest,
): OneWinRecordedCreditResult {
  if (record(result) && result.kind === 'confirmed') {
    if (
      safePositiveIdText(result.providerDepositId) &&
      safePositiveIdText(result.cashId) &&
      result.httpStatus === 201 &&
      result.userId === request.userId &&
      result.amountMinor === request.amountMinor &&
      typeof result.evidenceDigest === 'string' &&
      DIGEST.test(result.evidenceDigest)
    )
      return {
        kind: 'confirmed',
        httpStatus: 201,
        providerDepositId: result.providerDepositId,
        cashId: result.cashId,
        userId: request.userId,
        amountMinor: request.amountMinor,
        evidenceDigest: result.evidenceDigest,
      };
  } else if (record(result) && result.kind === 'invalid_user_id') {
    if (
      result.httpStatus === 400 &&
      result.errorCode === 'CASH01' &&
      result.errorMessage === 'Wrong user id, user not found' &&
      typeof result.evidenceDigest === 'string' &&
      DIGEST.test(result.evidenceDigest)
    )
      return {
        kind: 'invalid_user_id',
        httpStatus: 400,
        errorCode: 'CASH01',
        errorMessage: 'Wrong user id, user not found',
        evidenceDigest: result.evidenceDigest,
      };
  } else if (record(result) && result.kind === 'uncertain') {
    if (
      result.reason === 'transport_failure' ||
      result.reason === 'timeout' ||
      result.reason === 'unexpected_status' ||
      result.reason === 'invalid_response' ||
      result.reason === 'unmatched_success_response' ||
      result.reason === 'unrecognized_rejection'
    )
      return {
        kind: 'uncertain',
        reason: result.reason,
        ...(typeof result.httpStatus === 'number' &&
        Number.isInteger(result.httpStatus) &&
        result.httpStatus >= 100 &&
        result.httpStatus <= 599
          ? { httpStatus: result.httpStatus }
          : {}),
      };
  }
  return { kind: 'uncertain', reason: 'invalid_response' };
}

/**
 * One guarded attempt per invocation. This has no scheduler, database connection, or secret loader
 * and is off by default. The SQL store owns the one-use claim, lease, fence, terminal state, and
 * notification. An uncertain or unrecorded fenced attempt must be reconciled, never re-posted.
 */
export async function runOneWinCreditCycle(
  dependencies: OneWinCreditWorkerDependencies,
): Promise<OneWinCreditCycleResult> {
  if (dependencies.enabled !== true || !dependencies.transport) return { kind: 'disabled' };
  const clientDependencies: OneWinDepositDependencies = {
    enabled: true,
    ...(dependencies.apiKey === undefined ? {} : { apiKey: dependencies.apiKey }),
    ...(dependencies.timeoutMs === undefined ? {} : { timeoutMs: dependencies.timeoutMs }),
  };
  try {
    assertOneWinDepositConfiguration(clientDependencies);
  } catch {
    return { kind: 'preflight_rejected' };
  }
  let prepared: OneWinPreparedCreditAttempt | null;
  try {
    prepared = await dependencies.store.claimPrepared();
  } catch {
    return { kind: 'claim_unavailable' };
  }
  if (!prepared) return { kind: 'idle' };
  if (!validBinding(prepared)) {
    try {
      await dependencies.store.holdPreFenceAttempt(prepared, 'invalid_binding');
    } catch {
      return { kind: 'preflight_hold_unavailable' };
    }
    return { kind: 'preflight_rejected' };
  }
  try {
    assertOneWinDepositInput(prepared.request, clientDependencies);
  } catch {
    try {
      await dependencies.store.holdPreFenceAttempt(prepared, 'invalid_request');
    } catch {
      return { kind: 'preflight_hold_unavailable' };
    }
    return { kind: 'preflight_rejected' };
  }
  let fenced: OneWinFencedCreditAttempt | null;
  try {
    fenced = await dependencies.store.fenceFinalAction(prepared);
  } catch {
    return { kind: 'fence_unavailable' };
  }
  if (!exactFencedBinding(prepared, fenced)) return { kind: 'fence_denied' };
  let result: OneWinRecordedCreditResult;
  try {
    result = normalizeResult(
      await dependencies.transport(prepared.request, clientDependencies),
      prepared.request,
    );
  } catch {
    result = { kind: 'uncertain', reason: 'transport_failure' };
  }
  try {
    await dependencies.store.recordResult(fenced, result);
  } catch {
    return { kind: 'record_unavailable' };
  }
  return { kind: 'recorded', resultKind: result.kind };
}
