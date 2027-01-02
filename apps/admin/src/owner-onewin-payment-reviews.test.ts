import { describe, expect, it, vi } from 'vitest';

import { PostgresOwnerOnewinPaymentReviews } from './owner-onewin-payment-reviews.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
const at = new Date('2027-01-01T12:00:00.000Z');
const row = {
  case_id: id,
  candidate_id: id,
  payment_session_id: id,
  user_id: '123456789',
  provider_code: 'cbe_bank',
  reference_masked: '***V39R',
  submitted_at: at,
  payment_occurred_at: at,
  payment_amount_minor: '10000',
  receiver_account_id: null,
  receiver_account_version: null,
  payment_claim_id: null,
  deposit_intent_id: null,
  credit_attempt_id: null,
  attempt_status: null,
  final_action_fenced_at: null,
  reason_code: 'payment_too_old',
  status: 'open',
  created_at: at,
  can_approve: false,
  can_reject: false,
  can_complete: false,
  can_record_fenced_outside_credit: false,
  review_notice_status: null,
};

describe('Owner 1win payment review projection', () => {
  it('reads only the separate guarded 1win projection and exposes no action by default', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [row],
    }));
    const reviews = new PostgresOwnerOnewinPaymentReviews({ query });
    expect(await reviews.list(25, 0)).toEqual([
      {
        caseId: id,
        candidateId: id,
        paymentSessionId: id,
        userId: '123456789',
        providerCode: 'cbe_bank',
        referenceMasked: '***V39R',
        submittedAt: at.toISOString(),
        paymentOccurredAt: at.toISOString(),
        paymentAmountMinor: '10000',
        receiverAccountId: null,
        receiverAccountVersion: null,
        paymentClaimId: null,
        depositIntentId: null,
        creditAttemptId: null,
        attemptStatus: null,
        finalActionFencedAt: null,
        reasonCode: 'payment_too_old',
        status: 'open',
        createdAt: at.toISOString(),
        canApprove: false,
        canReject: false,
        canComplete: false,
        canRecordFencedOutsideCredit: false,
        reviewNoticeStatus: null,
      },
    ]);
    expect(query).toHaveBeenLastCalledWith(
      'select * from app.list_owner_onewin_review_cases($1::integer,$2::integer)',
      [25, 0],
    );
  });

  it('fails closed on an unsafe approval, malformed account, or extra SQL field', async () => {
    for (const unsafe of [
      { ...row, can_approve: true, can_reject: true, final_action_fenced_at: at },
      { ...row, can_complete: true },
      { ...row, can_record_fenced_outside_credit: true },
      { ...row, review_notice_status: 'unknown' },
      { ...row, user_id: '0' },
      { ...row, user_id: '0123456' },
      { ...row, user_id: '1234567890123456' },
      { ...row, user_id: '١٢٣٤٥٦' },
      { ...row, unexpected: 'value' },
    ]) {
      const reviews = new PostgresOwnerOnewinPaymentReviews({
        query: async (sql) => ({
          rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [unsafe],
        }),
      });
      await expect(reviews.list(25, 0)).rejects.toThrow('');
    }
    const noGrant = new PostgresOwnerOnewinPaymentReviews({
      query: async () => ({ rows: [{ allowed: false }] }),
    });
    await expect(noGrant.list(25, 0)).rejects.toThrow('');
  });

  it('accepts varied-length 1win IDs without changing the KemerBet review path', async () => {
    for (const userId of ['1', '123456', '1234567890', '123456789012345']) {
      const reviews = new PostgresOwnerOnewinPaymentReviews({
        query: async (sql) => ({
          rows: sql.includes('has_function_privilege')
            ? [{ allowed: true }]
            : [{ ...row, user_id: userId }],
        }),
      });
      expect((await reviews.list(25, 0))[0]?.userId).toBe(userId);
    }
  });

  it('shows paid reviews held after a platform pause or late source', async () => {
    for (const reason of [
      'platform_off_at_payment',
      'platform_off_at_submission',
      'platform_paused_before_credit',
      'method_paused_before_credit',
      'global_paused_before_credit',
      'source_late_after_hold',
    ]) {
      const reviews = new PostgresOwnerOnewinPaymentReviews({
        query: async (sql) => ({
          rows: sql.includes('has_function_privilege')
            ? [{ allowed: true }]
            : [{ ...row, reason_code: reason }],
        }),
      });
      expect((await reviews.list(25, 0))[0]?.reasonCode).toBe(reason);
    }
  });

  it('preserves a pending manual-credit case without inferring a credited outcome', async () => {
    const pending = { ...row, status: 'awaiting_manual_credit' };
    const reviews = new PostgresOwnerOnewinPaymentReviews({
      query: async (sql) => ({
        rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [pending],
      }),
    });
    const result = await reviews.list(25, 0);
    expect(result[0]).toMatchObject({
      status: 'awaiting_manual_credit',
      canApprove: false,
      canReject: false,
      canComplete: false,
      canRecordFencedOutsideCredit: false,
      reviewNoticeStatus: null,
    });
  });

  it('exposes fenced outside credit only for an isolated reviewed 1win attempt', async () => {
    const fenced = {
      ...row,
      payment_claim_id: id,
      deposit_intent_id: id,
      credit_attempt_id: id,
      attempt_status: 'review_required',
      final_action_fenced_at: at,
      can_record_fenced_outside_credit: true,
    };
    const reviews = new PostgresOwnerOnewinPaymentReviews({
      query: async (sql) => ({
        rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [fenced],
      }),
    });
    expect((await reviews.list(25, 0))[0]).toMatchObject({
      canRecordFencedOutsideCredit: true,
      canApprove: false,
      canReject: false,
      attemptStatus: 'review_required',
      finalActionFencedAt: at.toISOString(),
    });
  });

  it('uses separate guarded decision and completion functions without a credit API call', async () => {
    const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
    const reviews = new PostgresOwnerOnewinPaymentReviews({
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (sql.includes('has_function_privilege')) return { rows: [{ allowed: true }] };
        return {
          rows: sql.includes('decide_owner_onewin')
            ? [{ decision: { caseId: id, status: 'awaiting_manual_credit' } }]
            : [{ completed: { caseId: id, status: 'resolved' } }],
        };
      },
    });
    expect(await reviews.decide(id, id, 'approve', null)).toEqual({
      caseId: id,
      status: 'awaiting_manual_credit',
    });
    expect(await reviews.complete(id, id, true)).toEqual({ caseId: id, status: 'resolved' });
    expect(calls.map((call) => call.values)).toEqual([
      ['app.decide_owner_onewin_review_case(uuid,uuid,text,text)'],
      [id, id, 'approve', null],
      ['app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)'],
      [id, id, true],
    ]);
    expect(calls.some((call) => call.sql.includes('client/deposit'))).toBe(false);
  });

  it('does not call mutations without grants or for malformed decisions', async () => {
    const query = vi.fn(async () => ({ rows: [{ allowed: false }] }));
    const reviews = new PostgresOwnerOnewinPaymentReviews({ query });
    await expect(reviews.decide(id, id, 'approve', null)).rejects.toThrow('');
    await expect(reviews.complete(id, id, true)).rejects.toThrow('');
    await expect(reviews.recordFencedOutsideCredit(id, id, true, true)).rejects.toThrow('');
    expect(query).toHaveBeenCalledTimes(3);
    await expect(reviews.decide(id, id, 'reject', 'short')).rejects.toThrow('');
    await expect(reviews.complete(id, 'bad-id', true)).rejects.toThrow('');
    await expect(reviews.recordFencedOutsideCredit(id, id, true, false as true)).rejects.toThrow(
      '',
    );
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('records an already completed outside credit without calling the 1win API', async () => {
    const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
    const reviews = new PostgresOwnerOnewinPaymentReviews({
      query: async (sql, values) => {
        calls.push({ sql, values });
        return {
          rows: sql.includes('has_function_privilege')
            ? [{ allowed: true }]
            : [{ recorded: { caseId: id, status: 'resolved' } }],
        };
      },
    });
    expect(await reviews.recordFencedOutsideCredit(id, id, true, true)).toEqual({
      caseId: id,
      status: 'resolved',
    });
    expect(calls.map((call) => call.values)).toEqual([
      ['app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)'],
      [id, id, true, true],
    ]);
    expect(calls.some((call) => call.sql.includes('/client/deposit'))).toBe(false);
  });
});
