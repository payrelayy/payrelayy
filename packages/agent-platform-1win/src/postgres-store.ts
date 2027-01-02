import type {
  OneWinCreditDurableStore,
  OneWinFencedCreditAttempt,
  OneWinPreparedCreditAttempt,
  OneWinRecordedCreditResult,
} from './worker.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Only a dedicated, least-privilege SQL role may call these fixed private functions. */
export const ONE_WIN_SQL_SIGNATURES = [
  'app.claim_next_onewin_credit_work(text)',
  'app.hold_onewin_pre_fence_attempt(uuid,uuid,text)',
  'app.fence_onewin_credit_attempt(uuid,uuid)',
  'app.record_onewin_credit_result(uuid,uuid,text,integer,bigint,bigint,text,bigint,text,text,text,text)',
] as const;

export interface OneWinSqlClient {
  query(
    sql: string,
    values: readonly unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

function oneRow(rows: readonly Record<string, unknown>[]): Record<string, unknown> | null {
  if (rows.length > 1) throw new Error('1win private SQL result is unavailable.');
  return rows[0] ?? null;
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function preparedFromRow(row: Record<string, unknown>): OneWinPreparedCreditAttempt {
  const amount = Number(row.amount_minor);
  return {
    depositIntentId: stringField(row.deposit_intent_id),
    paymentClaimId: stringField(row.payment_claim_id),
    targetId: stringField(row.target_id),
    attemptId: stringField(row.attempt_id),
    leaseToken: stringField(row.lease_token),
    finalActionFenced: false,
    request: {
      userId: stringField(row.user_id),
      amountMinor: Number.isSafeInteger(amount) ? amount : NaN,
      idempotencyKey: stringField(row.idempotency_key),
    },
  };
}

function resultArguments(result: OneWinRecordedCreditResult): readonly unknown[] {
  if (result.kind === 'confirmed')
    return [
      'confirmed',
      result.httpStatus,
      result.providerDepositId,
      result.cashId,
      result.userId,
      result.amountMinor,
      null,
      null,
      result.evidenceDigest,
      null,
    ];
  if (result.kind === 'invalid_user_id')
    return [
      'invalid_user_id',
      result.httpStatus,
      null,
      null,
      null,
      null,
      result.errorCode,
      result.errorMessage,
      result.evidenceDigest,
      null,
    ];
  return [
    'uncertain',
    result.httpStatus ?? null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    result.reason,
  ];
}

/**
 * SQL owns payment evidence, one-use claim, route switch, lease, final-action fence, and review.
 * This adapter has no table reads or writes, and it cannot create an attempt on its own.
 */
export function createOneWinPostgresStore(
  client: OneWinSqlClient,
  workerId: string,
): OneWinCreditDurableStore {
  if (!UUID.test(workerId)) throw new Error('1win worker identity is unavailable.');
  return {
    async claimPrepared() {
      const result = await client.query(
        'select * from app.claim_next_onewin_credit_work($1::text)',
        [workerId],
      );
      const row = oneRow(result.rows);
      if (!row) return null;
      if (row.final_action_fenced !== false)
        throw new Error('1win private SQL claim is unavailable.');
      return preparedFromRow(row);
    },
    async holdPreFenceAttempt(prepared, reasonCode) {
      const result = await client.query(
        'select app.hold_onewin_pre_fence_attempt($1::uuid,$2::uuid,$3::text) as status',
        [prepared.attemptId, prepared.leaseToken, reasonCode],
      );
      if (oneRow(result.rows)?.status !== 'review_required')
        throw new Error('1win pre-fence hold is unavailable.');
    },
    async fenceFinalAction(prepared) {
      const result = await client.query(
        'select * from app.fence_onewin_credit_attempt($1::uuid,$2::uuid)',
        [prepared.attemptId, prepared.leaseToken],
      );
      const row = oneRow(result.rows);
      if (!row) return null;
      if (row.final_action_fenced !== true) return null;
      return {
        ...preparedFromRow(row),
        finalActionFenced: true,
      } satisfies OneWinFencedCreditAttempt;
    },
    async recordResult(fenced, outcome) {
      const result = await client.query(
        'select app.record_onewin_credit_result($1::uuid,$2::uuid,$3::text,$4::integer,$5::bigint,$6::bigint,$7::text,$8::bigint,$9::text,$10::text,$11::text,$12::text) as status',
        [fenced.attemptId, fenced.leaseToken, ...resultArguments(outcome)],
      );
      if (oneRow(result.rows)?.status !== outcome.kind)
        throw new Error('1win credit outcome recording is unavailable.');
    },
  };
}
