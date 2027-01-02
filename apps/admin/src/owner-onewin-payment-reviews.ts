export class OwnerOnewinReviewUnavailableError extends Error {}
export class OwnerOnewinReviewRejectedError extends Error {}
export class OwnerOnewinReviewConflictError extends Error {}

export interface OwnerOnewinReviewCase {
  readonly caseId: string;
  readonly candidateId: string;
  readonly paymentSessionId: string;
  readonly userId: string;
  readonly providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank';
  readonly referenceMasked: string;
  readonly submittedAt: string;
  readonly paymentOccurredAt: string;
  readonly paymentAmountMinor: string;
  readonly receiverAccountId: string | null;
  readonly receiverAccountVersion: number | null;
  readonly paymentClaimId: string | null;
  readonly depositIntentId: string | null;
  readonly creditAttemptId: string | null;
  readonly attemptStatus:
    | 'prepared'
    | 'final_action_fenced'
    | 'invalid_user_id'
    | 'confirmed'
    | 'uncertain'
    | 'review_required'
    | null;
  readonly finalActionFencedAt: string | null;
  readonly reasonCode: string;
  readonly status: 'open' | 'awaiting_manual_credit';
  readonly createdAt: string;
  readonly canApprove: boolean;
  readonly canReject: boolean;
  readonly canComplete: boolean;
  readonly canRecordFencedOutsideCredit: boolean;
  readonly reviewNoticeStatus: 'pending' | 'leased' | 'sent' | 'unavailable' | 'cancelled' | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const REASONS = new Set([
  'amount_out_of_range',
  'payment_too_old',
  'method_off_at_payment',
  'global_pause_at_payment',
  'method_off_at_submission',
  'global_pause_at_submission',
  'platform_off_at_payment',
  'platform_off_at_submission',
  'platform_paused_before_credit',
  'method_paused_before_credit',
  'global_paused_before_credit',
  'source_late_after_hold',
  'receiver_mismatch',
  'duplicate_payment',
  'source_ambiguity',
  'credit_preflight_failed',
  'credit_uncertain',
  'correction_unresolved',
]);
const ATTEMPTS = new Set([
  'prepared',
  'final_action_fenced',
  'invalid_user_id',
  'confirmed',
  'uncertain',
  'review_required',
]);
const COLUMNS = [
  'attempt_status',
  'can_approve',
  'can_complete',
  'can_record_fenced_outside_credit',
  'can_reject',
  'candidate_id',
  'case_id',
  'created_at',
  'credit_attempt_id',
  'deposit_intent_id',
  'final_action_fenced_at',
  'payment_amount_minor',
  'payment_claim_id',
  'payment_occurred_at',
  'payment_session_id',
  'provider_code',
  'reason_code',
  'receiver_account_id',
  'receiver_account_version',
  'reference_masked',
  'review_notice_status',
  'status',
  'submitted_at',
  'user_id',
]
  .sort()
  .join(',');

function uuid(value: unknown, optional = false): string | null {
  if (optional && value === null) return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw new OwnerOnewinReviewUnavailableError();
  return value;
}

function date(value: unknown, optional = false): string | null {
  if (optional && value === null) return null;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new OwnerOnewinReviewUnavailableError();
  return value.toISOString();
}

function parseCase(value: unknown): OwnerOnewinReviewCase {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new OwnerOnewinReviewUnavailableError();
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).sort().join(',') !== COLUMNS ||
    typeof row.user_id !== 'string' ||
    !/^[1-9][0-9]{0,14}$/u.test(row.user_id) ||
    !['telebirr', 'cbe_birr', 'cbe_bank'].includes(String(row.provider_code)) ||
    typeof row.reference_masked !== 'string' ||
    !/^\*{3}[A-Z0-9]{4}$/u.test(row.reference_masked) ||
    typeof row.payment_amount_minor !== 'string' ||
    !/^[1-9][0-9]*$/u.test(row.payment_amount_minor) ||
    BigInt(row.payment_amount_minor) > 9999999999n ||
    !REASONS.has(String(row.reason_code)) ||
    (row.status !== 'open' && row.status !== 'awaiting_manual_credit') ||
    (row.attempt_status !== null && !ATTEMPTS.has(String(row.attempt_status))) ||
    (row.receiver_account_version !== null &&
      (!Number.isSafeInteger(row.receiver_account_version) ||
        Number(row.receiver_account_version) <= 0)) ||
    (row.receiver_account_id === null) !== (row.receiver_account_version === null) ||
    (row.credit_attempt_id === null) !== (row.attempt_status === null) ||
    ((row.credit_attempt_id === null) !== (row.final_action_fenced_at === null) &&
      row.final_action_fenced_at !== null) ||
    typeof row.can_approve !== 'boolean' ||
    typeof row.can_reject !== 'boolean' ||
    typeof row.can_complete !== 'boolean' ||
    typeof row.can_record_fenced_outside_credit !== 'boolean' ||
    (row.review_notice_status !== null &&
      !['pending', 'leased', 'sent', 'unavailable', 'cancelled'].includes(
        String(row.review_notice_status),
      )) ||
    (row.can_approve && (row.status !== 'open' || row.final_action_fenced_at !== null)) ||
    (row.can_reject && row.status !== 'open') ||
    (row.can_complete &&
      (row.status !== 'awaiting_manual_credit' || row.final_action_fenced_at !== null)) ||
    (row.can_record_fenced_outside_credit &&
      (row.status !== 'open' ||
        row.payment_claim_id === null ||
        row.deposit_intent_id === null ||
        row.credit_attempt_id === null ||
        row.final_action_fenced_at === null ||
        row.attempt_status !== 'review_required' ||
        row.can_approve ||
        row.can_reject ||
        row.can_complete))
  )
    throw new OwnerOnewinReviewUnavailableError();
  const caseId = uuid(row.case_id)!;
  const candidateId = uuid(row.candidate_id)!;
  const paymentSessionId = uuid(row.payment_session_id)!;
  const receiverAccountId = uuid(row.receiver_account_id, true);
  const paymentClaimId = uuid(row.payment_claim_id, true);
  const depositIntentId = uuid(row.deposit_intent_id, true);
  const creditAttemptId = uuid(row.credit_attempt_id, true);
  if (paymentClaimId !== null && depositIntentId === null)
    throw new OwnerOnewinReviewUnavailableError();
  return {
    caseId,
    candidateId,
    paymentSessionId,
    userId: row.user_id,
    providerCode: row.provider_code as OwnerOnewinReviewCase['providerCode'],
    referenceMasked: row.reference_masked,
    submittedAt: date(row.submitted_at)!,
    paymentOccurredAt: date(row.payment_occurred_at)!,
    paymentAmountMinor: row.payment_amount_minor,
    receiverAccountId,
    receiverAccountVersion: row.receiver_account_version as number | null,
    paymentClaimId,
    depositIntentId,
    creditAttemptId,
    attemptStatus: row.attempt_status as OwnerOnewinReviewCase['attemptStatus'],
    finalActionFencedAt: date(row.final_action_fenced_at, true),
    reasonCode: row.reason_code as string,
    status: row.status,
    createdAt: date(row.created_at)!,
    canApprove: row.can_approve,
    canReject: row.can_reject,
    canComplete: row.can_complete,
    canRecordFencedOutsideCredit: row.can_record_fenced_outside_credit,
    reviewNoticeStatus: row.review_notice_status as OwnerOnewinReviewCase['reviewNoticeStatus'],
  };
}

export class PostgresOwnerOnewinPaymentReviews {
  constructor(
    private readonly database: {
      query(
        sql: string,
        values: readonly (string | number | boolean | null)[],
      ): Promise<{ readonly rows: readonly unknown[] }>;
    },
  ) {}

  private async requireGrant(signature: string): Promise<void> {
    const grant = (
      await this.database.query(
        `select coalesce(pg_catalog.has_function_privilege(current_user,
        pg_catalog.to_regprocedure($1::text), 'EXECUTE'),false) as allowed`,
        [signature],
      )
    ).rows;
    if (
      grant.length !== 1 ||
      !grant[0] ||
      typeof grant[0] !== 'object' ||
      Array.isArray(grant[0]) ||
      Object.keys(grant[0]).sort().join(',') !== 'allowed' ||
      !('allowed' in grant[0]) ||
      grant[0].allowed !== true
    )
      throw new OwnerOnewinReviewUnavailableError();
  }

  async list(limit: number, offset: number): Promise<readonly OwnerOnewinReviewCase[]> {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 10000
    )
      throw new OwnerOnewinReviewRejectedError();
    try {
      await this.requireGrant('app.list_owner_onewin_review_cases(integer,integer)');
      const rows = (
        await this.database.query(
          'select * from app.list_owner_onewin_review_cases($1::integer,$2::integer)',
          [limit, offset],
        )
      ).rows;
      if (rows.length > limit) throw new OwnerOnewinReviewUnavailableError();
      return rows.map(parseCase);
    } catch {
      throw new OwnerOnewinReviewUnavailableError();
    }
  }

  async decide(
    actor: string,
    caseId: string,
    decision: 'approve' | 'reject',
    rejectionReason: string | null,
  ): Promise<{ readonly caseId: string; readonly status: 'awaiting_manual_credit' | 'resolved' }> {
    if (
      !UUID.test(actor) ||
      !UUID.test(caseId) ||
      (decision !== 'approve' && decision !== 'reject') ||
      (decision === 'approve' && rejectionReason !== null) ||
      (decision === 'reject' &&
        (typeof rejectionReason !== 'string' ||
          rejectionReason.trim() !== rejectionReason ||
          rejectionReason.length < 10 ||
          rejectionReason.length > 240 ||
          /[\u0000-\u001f\u007f]/u.test(rejectionReason)))
    )
      throw new OwnerOnewinReviewRejectedError();
    try {
      await this.requireGrant('app.decide_owner_onewin_review_case(uuid,uuid,text,text)');
      const rows = (
        await this.database.query(
          'select app.decide_owner_onewin_review_case($1::uuid,$2::uuid,$3::text,$4::text) as decision',
          [actor, caseId, decision, rejectionReason],
        )
      ).rows;
      if (
        rows.length !== 1 ||
        !rows[0] ||
        typeof rows[0] !== 'object' ||
        Array.isArray(rows[0]) ||
        Object.keys(rows[0]).join(',') !== 'decision'
      )
        throw new OwnerOnewinReviewUnavailableError();
      const result = (rows[0] as { decision: unknown }).decision;
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        Object.keys(result).sort().join(',') !== 'caseId,status' ||
        !UUID.test((result as { caseId?: string }).caseId ?? '') ||
        (result as { caseId: string }).caseId !== caseId ||
        (result as { status?: string }).status !==
          (decision === 'approve' ? 'awaiting_manual_credit' : 'resolved')
      )
        throw new OwnerOnewinReviewUnavailableError();
      return result as {
        readonly caseId: string;
        readonly status: 'awaiting_manual_credit' | 'resolved';
      };
    } catch (error) {
      if (error instanceof OwnerOnewinReviewUnavailableError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === '42501' || error.code === '22023')
          throw new OwnerOnewinReviewRejectedError();
        if (error.code === 'P0001' || error.code === '23505')
          throw new OwnerOnewinReviewConflictError();
      }
      throw new OwnerOnewinReviewUnavailableError();
    }
  }

  async complete(
    actor: string,
    caseId: string,
    playerCreditedConfirmed: true,
  ): Promise<{ readonly caseId: string; readonly status: 'resolved' }> {
    if (!UUID.test(actor) || !UUID.test(caseId) || playerCreditedConfirmed !== true)
      throw new OwnerOnewinReviewRejectedError();
    try {
      await this.requireGrant('app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)');
      const rows = (
        await this.database.query(
          'select app.complete_owner_onewin_manual_credit($1::uuid,$2::uuid,$3::boolean) as completed',
          [actor, caseId, true],
        )
      ).rows;
      if (
        rows.length !== 1 ||
        !rows[0] ||
        typeof rows[0] !== 'object' ||
        Array.isArray(rows[0]) ||
        Object.keys(rows[0]).join(',') !== 'completed'
      )
        throw new OwnerOnewinReviewUnavailableError();
      const result = (rows[0] as { completed: unknown }).completed;
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        Object.keys(result).sort().join(',') !== 'caseId,status' ||
        !UUID.test((result as { caseId?: string }).caseId ?? '') ||
        (result as { caseId: string }).caseId !== caseId ||
        (result as { status?: string }).status !== 'resolved'
      )
        throw new OwnerOnewinReviewUnavailableError();
      return result as { readonly caseId: string; readonly status: 'resolved' };
    } catch (error) {
      if (error instanceof OwnerOnewinReviewUnavailableError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === '42501' || error.code === '22023')
          throw new OwnerOnewinReviewRejectedError();
        if (error.code === 'P0001' || error.code === '23505')
          throw new OwnerOnewinReviewConflictError();
      }
      throw new OwnerOnewinReviewUnavailableError();
    }
  }

  async recordFencedOutsideCredit(
    actor: string,
    caseId: string,
    playerCreditedConfirmed: true,
    originalAttemptReviewed: true,
  ): Promise<{ readonly caseId: string; readonly status: 'resolved' }> {
    if (
      !UUID.test(actor) ||
      !UUID.test(caseId) ||
      playerCreditedConfirmed !== true ||
      originalAttemptReviewed !== true
    )
      throw new OwnerOnewinReviewRejectedError();
    try {
      await this.requireGrant(
        'app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)',
      );
      const rows = (
        await this.database.query(
          'select app.record_owner_onewin_fenced_outside_credit($1::uuid,$2::uuid,$3::boolean,$4::boolean) as recorded',
          [actor, caseId, true, true],
        )
      ).rows;
      if (
        rows.length !== 1 ||
        !rows[0] ||
        typeof rows[0] !== 'object' ||
        Array.isArray(rows[0]) ||
        Object.keys(rows[0]).join(',') !== 'recorded'
      )
        throw new OwnerOnewinReviewUnavailableError();
      const result = (rows[0] as { recorded: unknown }).recorded;
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        Object.keys(result).sort().join(',') !== 'caseId,status' ||
        !UUID.test((result as { caseId?: string }).caseId ?? '') ||
        (result as { caseId: string }).caseId !== caseId ||
        (result as { status?: string }).status !== 'resolved'
      )
        throw new OwnerOnewinReviewUnavailableError();
      return result as { readonly caseId: string; readonly status: 'resolved' };
    } catch (error) {
      if (error instanceof OwnerOnewinReviewUnavailableError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === '42501' || error.code === '22023')
          throw new OwnerOnewinReviewRejectedError();
        if (error.code === 'P0001' || error.code === '23505')
          throw new OwnerOnewinReviewConflictError();
      }
      throw new OwnerOnewinReviewUnavailableError();
    }
  }
}
