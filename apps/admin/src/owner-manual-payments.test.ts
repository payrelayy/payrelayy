import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

import {
  protectDepositProofReference,
  protectReceiverAccountReference,
} from '@fetanagent/deposit-reference-protection';
import { protectReceiverSmsDisplayReference } from '@fetanagent/deposit-reference-protection/owner-payment-display';

import {
  OwnerManualPaymentConflictError,
  OwnerManualPaymentRejectedError,
  OwnerManualPaymentUnavailableError,
  PostgresOwnerManualPayments,
} from './owner-manual-payments.js';

const actor = '11111111-1111-4111-8111-111111111111';
const candidate = '22222222-2222-4222-8222-222222222222';
const ownerCase = '33333333-3333-4333-8333-333333333333';
const sms = '44444444-4444-4444-8444-444444444444';
const displaySecrets = {
  receiverSecrets: { encryptionSecret: '1'.repeat(64), fingerprintSecret: '2'.repeat(64) },
  proofSecrets: { encryptionSecret: '1'.repeat(64), fingerprintSecret: '2'.repeat(64) },
  smsDisplayEncryptionSecret: '3'.repeat(64),
};

describe('Owner manual payment boundary', () => {
  it('protects a new CBE Bank FT before recording an outside credit and opens it only for Owner history', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    let protectedValues: readonly (string | number | boolean | null)[] = [];
    const service = new PostgresOwnerManualPayments(
      {
        query: async (sql, values) => {
          if (sql.includes('app.record_owner_cbe_bank_manual_credit')) {
            protectedValues = values;
            expect(values[2]).toMatch(/^v2\.cbe_bank\./u);
            expect(values[3]).toMatch(/^[0-9a-f]{64}$/u);
            expect(values[4]).toBe('***BCDE');
            expect(JSON.stringify(values)).not.toContain('FT26001ABCDE');
            return {
              rows: [
                {
                  recorded: {
                    creditId: ownerCase,
                    status: 'manually_credited',
                    alreadyRecorded: false,
                  },
                },
              ],
            };
          }
          expect(sql).toContain('app.list_owner_cbe_bank_manual_credits');
          return {
            rows: [
              {
                credit_id: ownerCase,
                reference_ciphertext: protectedValues[2],
                reference_fingerprint: protectedValues[3],
                reference_masked: protectedValues[4],
                recorded_at: new Date('2026-12-23T10:00:00Z'),
              },
            ],
          };
        },
      },
      displaySecrets,
    );
    await expect(
      service.recordCbeBankManualCredit(actor, {
        requestId,
        reference: 'ft26001abcde',
        outsideCreditConfirmed: true,
      }),
    ).resolves.toEqual({
      creditId: ownerCase,
      status: 'manually_credited',
      alreadyRecorded: false,
    });
    await expect(service.listCbeBankManualCredits(actor)).resolves.toMatchObject([
      {
        creditId: ownerCase,
        reference: 'FT26001ABCDE',
      },
    ]);
  });

  it('opens one held bank reference only for the Owner review projection', async () => {
    const proof = protectDepositProofReference({
      provider: 'cbe_bank',
      reference: 'FT26001ABCDE',
      secrets: displaySecrets.proofSecrets,
    });
    const service = new PostgresOwnerManualPayments(
      {
        query: async (sql, values) => {
          expect(sql).toContain('app.list_owner_cbe_bank_review_cases');
          expect(values).toEqual([actor, 25]);
          return {
            rows: [
              {
                candidate_id: candidate,
                reference_ciphertext: proof.ciphertext,
                reference_fingerprint: proof.fingerprint,
                reference_masked: proof.masked,
                submitted_at: new Date('2026-12-23T10:00:00Z'),
                player_id: '12345678',
                reason_code: 'old_receiver',
                amount_minor: '23000',
                payment_at: new Date('2026-12-23T09:59:00Z'),
                receiver_masked: '***8468',
              },
            ],
          };
        },
      },
      displaySecrets,
    );
    await expect(service.listCbeBankReviewCases(actor)).resolves.toMatchObject([
      {
        candidateId: candidate,
        reference: 'FT26001ABCDE',
        playerId: '12345678',
        reasonCode: 'old_receiver',
        amountMinor: '23000',
      },
    ]);
  });

  it.each(['pending', 'approved', 'rejected'] as const)(
    'opens a %s CBE Bank submission for the Owner without wallet actions',
    async (status) => {
      const proof = protectDepositProofReference({
        provider: 'cbe_bank',
        reference: 'FT26001ABCDE',
        secrets: displaySecrets.proofSecrets,
      });
      const receiver = protectReceiverAccountReference({
        provider: 'cbe_bank',
        reference: '1000804108468',
        secrets: displaySecrets.receiverSecrets,
      });
      const service = new PostgresOwnerManualPayments(
        {
          query: async (sql, values) => {
            expect(sql).toContain('app.list_owner_cbe_bank_submitted_payments');
            expect(values).toEqual([actor, status, 25, 0]);
            return {
              rows: [
                {
                  candidate_id: candidate,
                  reference_ciphertext: proof.ciphertext,
                  reference_fingerprint: proof.fingerprint,
                  reference_masked: proof.masked,
                  submitted_at: new Date('2026-12-23T10:00:00Z'),
                  player_id: '12345678',
                  payment_at: new Date('2026-12-23T09:59:00Z'),
                  amount_minor: '23000',
                  receiver_account_id: '55555555-5555-4555-8555-555555555555',
                  receiver_account_masked: receiver.masked,
                  receiver_ciphertext: receiver.ciphertext,
                  receiver_fingerprint: receiver.fingerprint,
                  payment_status: status,
                  status_detail:
                    status === 'approved'
                      ? 'Automatic credit confirmed'
                      : status === 'rejected'
                        ? 'Payment not credited'
                        : 'Receipt lookup retrying',
                  review_reason: status === 'pending' ? 'settlement_failed' : null,

                  pause_review: false,
                  can_resolve_settlement_failed: status === 'pending',
                  completed_at: status === 'pending' ? null : new Date('2026-12-23T10:01:00Z'),
                },
              ],
            };
          },
        },
        displaySecrets,
      );
      await expect(service.listCbeBankSubmittedPayments(actor, status)).resolves.toEqual([
        {
          candidateId: candidate,
          referenceMasked: proof.masked,
          reference: 'FT26001ABCDE',
          submittedAt: '2026-12-23T10:00:00.000Z',
          playerId: '12345678',
          paymentAt: '2026-12-23T09:59:00.000Z',
          amountMinor: '23000',
          receiverAccountId: '55555555-5555-4555-8555-555555555555',
          receiverAccountMasked: receiver.masked,
          receiverAccount: '1000804108468',
          status,
          statusDetail:
            status === 'approved'
              ? 'Automatic credit confirmed'
              : status === 'rejected'
                ? 'Payment not credited'
                : 'Receipt lookup retrying',
          reviewReason: status === 'pending' ? 'settlement_failed' : null,
          pauseReview: false,
          canResolveSettlementFailed: status === 'pending',
          completedAt: status === 'pending' ? null : '2026-12-23T10:01:00.000Z',
        },
      ]);
    },
  );

  it.each(['approve', 'manually_credited', 'reject'] as const)(
    'records a guarded CBE Bank %s decision by candidate without sending an FT',
    async (decision) => {
      const requestId = '77777777-7777-4777-8777-777777777777';
      const service = new PostgresOwnerManualPayments({
        query: async (sql, values) => {
          expect(sql).toContain('app.resolve_owner_cbe_bank_submitted_payment');
          expect(values).toEqual([actor, candidate, requestId, decision, true, false]);
          expect(JSON.stringify(values)).not.toContain('FT26001ABCDE');
          return { rows: [{ resolution: { resolutionId: ownerCase, status: decision } }] };
        },
      });
      await expect(
        service.resolveCbeBankStoppedPayment(actor, candidate, requestId, decision),
      ).resolves.toEqual({ resolutionId: ownerCase, status: decision });
      await expect(
        service.resolveCbeBankStoppedPayment(actor, candidate, requestId, 'other' as 'reject'),
      ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
    },
  );

  it('passes a prior-credit assertion only for the explicitly confirmed bank resolution', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        expect(sql).toContain('$6::boolean');
        expect(values).toEqual([actor, candidate, requestId, 'manually_credited', true, true]);
        return {
          rows: [{ resolution: { resolutionId: ownerCase, status: 'manually_credited' } }],
        };
      },
    });
    await expect(
      service.resolveCbeBankStoppedPayment(actor, candidate, requestId, 'manually_credited', true),
    ).resolves.toEqual({ resolutionId: ownerCase, status: 'manually_credited' });
  });

  it('passes a bank-history-confirmed amount to the terminal unavailable resolution only', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    const receiverAccountId = '55555555-5555-4555-8555-555555555555';
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        expect(sql).toContain('app.resolve_owner_cbe_bank_unavailable_payment');
        expect(values).toEqual([
          actor,
          candidate,
          requestId,
          'approve',
          '30000',
          receiverAccountId,
          true,
          true,
        ]);
        return { rows: [{ resolution: { resolutionId: ownerCase, status: 'approve' } }] };
      },
    });
    await expect(
      service.resolveCbeBankUnavailablePayment(
        actor,
        candidate,
        requestId,
        'approve',
        '30000',
        receiverAccountId,
        true,
      ),
    ).resolves.toEqual({ resolutionId: ownerCase, status: 'approve' });
    await expect(
      service.resolveCbeBankUnavailablePayment(
        actor,
        candidate,
        requestId,
        'approve',
        '30000',
        receiverAccountId,
        false,
      ),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
    await expect(
      service.resolveCbeBankUnavailablePayment(
        actor,
        candidate,
        requestId,
        'approve',
        '30000',
        null,
        true,
      ),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
  });

  it.each(['pending', 'approved', 'rejected'] as const)(
    'opens the full CBE reference and receiver in a %s submission',
    async (status) => {
      const proof = protectDepositProofReference({
        provider: 'cbe_birr',
        reference: 'DJR41T3QX7U',
        secrets: displaySecrets.proofSecrets,
      });
      const receiver = protectReceiverAccountReference({
        provider: 'cbe_birr',
        reference: '251911111234',
        secrets: displaySecrets.receiverSecrets,
      });
      const service = new PostgresOwnerManualPayments(
        {
          query: async (sql) => {
            expect(sql).toContain('list_owner_submitted_payments_sensitive');
            expect(sql).toContain("case when payment_status = 'pending'");
            expect(sql).toContain('then app.owner_can_record_stopped_credit');
            expect(sql).toContain('else false end as can_record_stopped_credit');
            expect(sql).not.toContain('app.owner_can_record_fenced_outside_credit');
            return {
              rows: [
                {
                  case_id: status === 'pending' ? null : ownerCase,
                  candidate_id: candidate,
                  legacy_candidate_id: null,
                  payment_event_id: sms,
                  provider_code: 'cbe_birr',
                  reference_masked: proof.masked,
                  reference_ciphertext: proof.ciphertext,
                  reference_fingerprint: proof.fingerprint,
                  submitted_at: new Date('2026-10-23T09:00:00Z'),
                  payment_at: new Date('2026-10-23T09:00:00Z'),
                  amount_minor: '11000',
                  receiver_account_id: '55555555-5555-4555-8555-555555555555',
                  receiver_account_masked: receiver.masked,
                  receiver_ciphertext: receiver.ciphertext,
                  receiver_fingerprint: receiver.fingerprint,
                  player_id: '12345678',
                  payment_status: status,
                  status_detail: 'Verified',
                  owner_case_status:
                    status === 'pending'
                      ? null
                      : status === 'approved'
                        ? 'manually_credited'
                        : 'rejected',
                  rejection_reason: status === 'rejected' ? 'Owner rejected payment' : null,
                  decided_at: status === 'pending' ? null : new Date('2026-10-23T09:01:00Z'),
                  completed_at: status === 'approved' ? new Date('2026-10-23T09:02:00Z') : null,
                  can_approve: status === 'pending',
                  can_reject: status === 'pending',
                  can_record_stopped_credit: false,
                  can_record_fenced_outside_credit: false,

                  pause_review: false,
                },
              ],
            };
          },
        },
        displaySecrets,
      );
      await expect(service.listSubmittedPayments(actor, status)).resolves.toMatchObject([
        {
          reference: 'DJR41T3QX7U',
          receiverAccount: '251911111234',
          playerId: '12345678',
          status,
        },
      ]);
    },
  );

  it('loads a fenced Owner action in a separate bounded read', async () => {
    const calls: Array<{ sql: string; values: readonly (string | number | boolean | null)[] }> = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push({ sql, values });
        if (calls.length === 1)
          return {
            rows: [
              {
                case_id: null,
                candidate_id: candidate,
                legacy_candidate_id: null,
                payment_event_id: sms,
                provider_code: 'telebirr',
                reference_masked: '***E2UR',
                submitted_at: new Date('2026-12-21T13:30:00Z'),
                payment_at: new Date('2026-12-21T13:29:00Z'),
                amount_minor: '2500',
                receiver_account_id: null,
                receiver_account_masked: null,
                player_id: '30814261',
                payment_status: 'pending',
                status_detail: 'Automatic processing or reconciliation; check before manual credit',
                owner_case_status: null,
                rejection_reason: null,
                decided_at: null,
                completed_at: null,
                can_approve: false,
                can_reject: false,
                can_record_stopped_credit: false,
                can_record_fenced_outside_credit: false,

                pause_review: false,
              },
            ],
          };
        return { rows: [{ candidate_id: candidate, allowed: true }] };
      },
    });
    await expect(service.listSubmittedPayments(actor, 'pending')).resolves.toMatchObject([
      { candidateId: candidate, canRecordFencedOutsideCredit: true },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.sql).toContain('list_owner_submitted_payments');
    expect(calls[0]!.sql).not.toContain('app.owner_can_record_fenced_outside_credit');
    expect(calls[1]!.sql).toContain('app.owner_can_record_fenced_outside_credit');
    expect(calls[1]!.values).toEqual([actor, candidate]);
  });

  it('opens new SMS, opens older matched SMS, and marks older unmatched SMS unavailable', async () => {
    const receiver = protectReceiverAccountReference({
      provider: 'cbe_birr',
      reference: '251911111234',
      secrets: displaySecrets.receiverSecrets,
    });
    const proof = protectDepositProofReference({
      provider: 'cbe_birr',
      reference: 'DJR41T3QX7U',
      secrets: displaySecrets.proofSecrets,
    });
    const newDisplay = protectReceiverSmsDisplayReference({
      provider: 'cbe_birr',
      reference: 'NEW41T3QX7U',
      encryptionSecret: displaySecrets.smsDisplayEncryptionSecret,
    });
    const base = {
      payment_event_id: sms,
      provider_code: 'cbe_birr',
      payment_at: new Date('2026-10-23T09:00:00Z'),
      received_at: new Date('2026-10-23T09:00:15Z'),
      amount_minor: '11000',
      receiver_account_masked: receiver.masked,
      receiver_ciphertext: receiver.ciphertext,
      receiver_fingerprint: receiver.fingerprint,
      receiver_holder_name: 'Receiver',
      case_id: null,
      can_mark_manually_credited: false,
    };
    const digest = (reference: string) =>
      'sha256:' + createHash('sha256').update(reference).digest('hex');
    const service = new PostgresOwnerManualPayments(
      {
        query: async (sql) => {
          expect(sql).toContain('list_owner_receiver_sms_inbox_sensitive');
          return {
            rows: [
              {
                ...base,
                reference_masked: null,
                candidate_id: null,
                player_masked: null,
                player_id: null,
                payment_status: 'unmatched',
                reference_ciphertext: null,
                reference_source: 'unavailable',
                reference_digest: digest('OLD41T3QX7U'),
                reference_fingerprint: '0'.repeat(64),
                display_reference_masked: null,
              },
              {
                ...base,
                reference_masked: proof.masked,
                candidate_id: candidate,
                player_masked: '***5678',
                player_id: '12345678',
                payment_status: 'manually_credited',
                reference_ciphertext: proof.ciphertext,
                reference_source: 'candidate',
                reference_digest: digest('DJR41T3QX7U'),
                reference_fingerprint: proof.fingerprint,
                display_reference_masked: proof.masked,
              },
              {
                ...base,
                reference_masked: newDisplay.masked,
                candidate_id: null,
                player_masked: null,
                player_id: null,
                payment_status: 'unmatched',
                reference_ciphertext: newDisplay.ciphertext,
                reference_source: 'sms_display',
                reference_digest: digest('NEW41T3QX7U'),
                reference_fingerprint: '0'.repeat(64),
                display_reference_masked: newDisplay.masked,
              },
            ],
          };
        },
      },
      displaySecrets,
    );
    const payments = await service.listSms(actor);
    expect(payments.map((payment) => payment.reference)).toEqual([
      null,
      'DJR41T3QX7U',
      'NEW41T3QX7U',
    ]);
    expect(payments.map((payment) => payment.receiverAccount)).toEqual([
      '251911111234',
      '251911111234',
      '251911111234',
    ]);
    expect(payments[1]?.playerId).toBe('12345678');
  });
  it('returns the full Player ID for the protected submitted-payment list', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return {
          rows: [
            {
              case_id: null,
              candidate_id: candidate,
              legacy_candidate_id: null,
              payment_event_id: null,
              provider_code: 'cbe_birr',
              reference_masked: '***AB12',
              submitted_at: new Date('2026-10-23T09:00:00Z'),
              payment_at: null,
              amount_minor: null,
              receiver_account_id: null,
              receiver_account_masked: null,
              player_id: '12345678',
              payment_status: 'pending',
              status_detail: 'Waiting for incoming SMS',
              owner_case_status: null,
              rejection_reason: null,
              decided_at: null,
              completed_at: null,
              can_approve: true,
              can_reject: true,
              can_record_stopped_credit: false,
              can_record_fenced_outside_credit: false,

              pause_review: false,
            },
          ],
        };
      },
    });
    expect(await service.listSubmittedPayments(actor, 'pending')).toMatchObject([
      { playerId: '12345678', canApprove: true, status: 'pending' },
    ]);
    expect(calls[0]).toEqual([
      expect.stringContaining('app.list_owner_submitted_payments'),
      [actor, 'pending', 25, 0],
    ]);
  });

  it('accepts all three Owner actions only for an expired, unattempted payment', async () => {
    const row = {
      case_id: null,
      candidate_id: candidate,
      legacy_candidate_id: null,
      payment_event_id: sms,
      provider_code: 'telebirr',
      reference_masked: '***AB12',
      submitted_at: new Date('2026-10-30T11:30:00Z'),
      payment_at: new Date('2026-10-30T11:29:00Z'),
      amount_minor: '10300',
      receiver_account_id: '55555555-5555-4555-8555-555555555555',
      receiver_account_masked: '***1234',
      player_id: '12345678',
      payment_status: 'pending',
      status_detail: 'Automatic window expired; Owner decision needed',
      owner_case_status: null,
      rejection_reason: null,
      decided_at: null,
      completed_at: null,
      can_approve: true,
      can_reject: true,
      can_record_stopped_credit: true,
      can_record_fenced_outside_credit: false,

      pause_review: false,
    };
    const service = new PostgresOwnerManualPayments({
      query: async () => ({ rows: [row] }),
    });
    await expect(service.listSubmittedPayments(actor, 'pending')).resolves.toMatchObject([
      { canApprove: true, canReject: true, canRecordStoppedCredit: true },
    ]);
    row.status_detail = 'Automatic processing or reconciliation; check before manual credit';
    await expect(service.listSubmittedPayments(actor, 'pending')).rejects.toBeInstanceOf(
      OwnerManualPaymentUnavailableError,
    );
  });

  it('records approval before outside credit through one atomic database function', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return { rows: [{ approved: { caseId: ownerCase, status: 'manually_credited' } }] };
      },
    });
    const receiverAccountId = '55555555-5555-4555-8555-555555555555';
    expect(
      await service.approveForImmediateCredit(actor, candidate, {
        amountMinor: '3300',
        receiverAccountId,
        bankPaymentConfirmed: true,
      }),
    ).toEqual({ caseId: ownerCase, status: 'manually_credited' });
    expect(calls).toEqual([
      [
        expect.stringContaining('app.approve_owner_manual_payment_for_immediate_credit'),
        [actor, candidate, '3300', receiverAccountId, true],
      ],
    ]);
    await expect(
      service.approveForImmediateCredit(actor, candidate, {
        amountMinor: '0',
        receiverAccountId: null,
        bankPaymentConfirmed: false,
      }),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
    expect(calls).toHaveLength(1);
  });

  it('records a stopped pre-action review without authorizing another transfer', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return { rows: [{ completed: { caseId: ownerCase, status: 'manually_credited' } }] };
      },
    });
    expect(await service.recordStoppedCredit(actor, candidate)).toEqual({
      caseId: ownerCase,
      status: 'manually_credited',
    });
    expect(calls).toEqual([
      [expect.stringContaining('app.record_owner_stopped_credit'), [actor, candidate, true]],
    ]);
    await expect(service.recordStoppedCredit(actor, 'bad')).rejects.toBeInstanceOf(
      OwnerManualPaymentRejectedError,
    );
    expect(calls).toHaveLength(1);
  });

  it('records a reviewed fenced outside credit through one guarded database function', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return { rows: [{ completed: { caseId: ownerCase, status: 'manually_credited' } }] };
      },
    });
    expect(await service.recordFencedOutsideCredit(actor, candidate)).toEqual({
      caseId: ownerCase,
      status: 'manually_credited',
    });
    expect(calls).toEqual([
      [
        expect.stringContaining('app.record_owner_fenced_outside_credit'),
        [actor, candidate, true, true],
      ],
    ]);
    await expect(service.recordFencedOutsideCredit(actor, 'bad')).rejects.toBeInstanceOf(
      OwnerManualPaymentRejectedError,
    );
    expect(calls).toHaveLength(1);
  });

  it('returns only checked Owner system facts from the read-only overview', async () => {
    const service = new PostgresOwnerManualPayments({
      query: async () => ({
        rows: [
          {
            overview: {
              paymentVerificationMode: 'live',
              depositExecutionMode: 'live',
              telebirrReceiptLookupMode: 'disabled',
              paymentMethods: [
                { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
                { providerCode: 'telebirr', ownerEnabled: true, readiness: 'ready' },
              ],
              telebirrSmsLastReceivedAt: '2026-10-23T09:00:00Z',
              cbeSmsLastReceivedAt: null,
              routineCompanionLastSeenAt: '2026-10-23T09:04:59Z',
              openDepositJobs: 1,
              readyDepositJobs: 1,
              oldestReadyDepositJobAt: '2026-10-23T09:01:00Z',
              leasedDepositJobs: 0,
              overdueLeasedDepositJobs: 0,
              deadDepositJobs: 0,
              awaitingManualCredits: 2,
              pendingPlayerValidations: 1,
              oldestPendingPlayerValidationAt: '2026-10-23T09:02:00Z',
              checkedAt: '2026-10-23T09:05:00Z',
            },
          },
        ],
      }),
    });
    expect(await service.systemOverview(actor)).toMatchObject({
      paymentVerificationMode: 'live',
      telebirrReceiptLookupMode: 'disabled',
      paymentMethods: [
        { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
        { providerCode: 'telebirr', ownerEnabled: true, readiness: 'ready' },
      ],
      openDepositJobs: 1,
      awaitingManualCredits: 2,
      pendingPlayerValidations: 1,
      routineCompanionLastSeenAt: '2026-10-23T09:04:59Z',
    });
  });

  it('rejects inconsistent work-age facts instead of showing a false healthy status', async () => {
    const service = new PostgresOwnerManualPayments({
      query: async () => ({
        rows: [
          {
            overview: {
              paymentVerificationMode: 'live',
              depositExecutionMode: 'live',
              telebirrReceiptLookupMode: 'disabled',
              telebirrSmsLastReceivedAt: null,
              cbeSmsLastReceivedAt: null,
              routineCompanionLastSeenAt: null,
              openDepositJobs: 0,
              readyDepositJobs: 1,
              oldestReadyDepositJobAt: null,
              leasedDepositJobs: 0,
              overdueLeasedDepositJobs: 0,
              deadDepositJobs: 0,
              awaitingManualCredits: 0,
              pendingPlayerValidations: 0,
              oldestPendingPlayerValidationAt: null,
              checkedAt: '2026-10-23T09:05:00Z',
            },
          },
        ],
      }),
    });
    await expect(service.systemOverview(actor)).rejects.toBeInstanceOf(
      OwnerManualPaymentUnavailableError,
    );
  });

  it('lists masked pending cases and reserves approval without an execution job', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        if (sql.includes('list_owner_manual_payment_cases'))
          return {
            rows: [
              {
                case_id: null,
                candidate_id: candidate,
                legacy_candidate_id: null,
                payment_event_id: null,
                provider_code: 'cbe_birr',
                reference_masked: '***AB12',
                submitted_at: new Date('2026-10-23T09:00:00Z'),
                payment_at: null,
                amount_minor: null,
                receiver_account_id: null,
                receiver_account_masked: null,
                player_masked: '***5678',
                case_status: 'pending',
                rejection_reason: null,
                decided_at: null,
                completed_at: null,
              },
            ],
          };
        return { rows: [{ decision: { caseId: ownerCase, status: 'awaiting_manual_credit' } }] };
      },
    });
    expect(await service.listCases(actor, 'pending')).toMatchObject([
      { providerCode: 'cbe_birr', referenceMasked: '***AB12', amountMinor: null },
    ]);
    expect(await service.decide(actor, candidate, 'approve', null)).toEqual({
      caseId: ownerCase,
      status: 'awaiting_manual_credit',
    });
    expect(calls[1]).toEqual([
      expect.stringContaining('decide_owner_manual_payment_case'),
      [actor, candidate, 'approve', null],
    ]);
    expect(String(calls[1])).not.toContain('execution_job');
  });

  it('shows an unmatched signed SMS without disclosing its reference', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return {
          rows: [
            {
              payment_event_id: sms,
              provider_code: 'telebirr',
              payment_at: new Date('2026-10-23T09:00:00Z'),
              received_at: new Date('2026-10-23T09:00:15Z'),
              amount_minor: '3300',
              receiver_account_masked: '***1234',
              receiver_holder_name: 'Receiving account',
              reference_masked: null,
              candidate_id: null,
              player_masked: null,
              payment_status: 'unmatched',
              case_id: null,
              can_mark_manually_credited: true,
            },
          ],
        };
      },
    });
    expect(
      await service.listSms(
        actor,
        25,
        0,
        'telebirr',
        'unmatched',
        undefined,
        '2026-10-23',
        '2026-10-23',
      ),
    ).toMatchObject([
      {
        referenceMasked: null,
        candidateId: null,
        canMarkManuallyCredited: true,
      },
    ]);
    expect(calls).toEqual([
      [
        expect.stringContaining('list_owner_receiver_sms_inbox_filtered'),
        [actor, 'telebirr', 'unmatched', null, '2026-10-23', '2026-10-23', 25, 0],
      ],
    ]);
    await expect(
      service.listSms(actor, 25, 0, 'telebirr', 'unmatched', 'ABC!'),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
    await expect(
      service.listSms(actor, 25, 0, 'telebirr', 'unmatched', undefined, '2026-02-30'),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
    expect(calls).toHaveLength(1);
  });

  it('keeps low-value SMS visible and available for manual credit', async () => {
    const service = new PostgresOwnerManualPayments({
      query: async () => ({
        rows: [
          {
            payment_event_id: sms,
            provider_code: 'telebirr',
            payment_at: new Date('2026-10-25T21:19:00Z'),
            received_at: new Date('2026-10-25T21:19:15Z'),
            amount_minor: '100',
            receiver_account_masked: '***1234',
            receiver_holder_name: 'Receiving account',
            reference_masked: null,
            candidate_id: null,
            player_masked: null,
            payment_status: 'unmatched',
            case_id: null,
            can_mark_manually_credited: true,
          },
        ],
      }),
    });
    expect(await service.listSms(actor)).toMatchObject([
      { amountMinor: '100', canMarkManuallyCredited: true, status: 'unmatched' },
    ]);
  });

  it('lists older signed TeleBirr submissions in the same manual queue', async () => {
    const service = new PostgresOwnerManualPayments({
      query: async () => ({
        rows: [
          {
            case_id: null,
            candidate_id: null,
            legacy_candidate_id: candidate,
            payment_event_id: null,
            provider_code: 'telebirr',
            reference_masked: '***AB12',
            submitted_at: new Date('2026-10-23T09:00:00Z'),
            payment_at: new Date('2026-10-23T07:59:00Z'),
            amount_minor: '2500',
            receiver_account_id: null,
            receiver_account_masked: null,
            player_masked: '***5678',
            case_status: 'pending',
            rejection_reason: null,
            decided_at: null,
            completed_at: null,
          },
        ],
      }),
    });
    expect(await service.listCases(actor, 'pending')).toMatchObject([
      {
        candidateId: null,
        legacyCandidateId: candidate,
        providerCode: 'telebirr',
      },
    ]);
  });

  it('requires a confirmed completion and passes no-SMS bank details', async () => {
    const calls: unknown[] = [];
    const service = new PostgresOwnerManualPayments({
      query: async (sql, values) => {
        calls.push([sql, values]);
        return { rows: [{ completed: { caseId: ownerCase, status: 'manually_credited' } }] };
      },
    });
    const request = {
      caseId: ownerCase,
      paymentEventId: null,
      amountMinor: '3300',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      bankPaymentConfirmed: true,
      playerCreditedConfirmed: true as const,
    };
    expect(await service.complete(actor, request)).toEqual({
      caseId: ownerCase,
      status: 'manually_credited',
    });
    expect(calls[0]).toEqual([
      expect.stringContaining('complete_owner_manual_payment_case'),
      [actor, ownerCase, null, '3300', request.receiverAccountId, true, true],
    ]);
    await expect(
      service.complete(actor, { ...request, playerCreditedConfirmed: false as true }),
    ).rejects.toBeInstanceOf(OwnerManualPaymentRejectedError);
  });

  it('fails closed on unmasked data and duplicate-reference conflicts', async () => {
    const bad = new PostgresOwnerManualPayments({
      query: async () => ({
        rows: [
          {
            case_id: null,
            candidate_id: candidate,
            legacy_candidate_id: null,
            payment_event_id: null,
            provider_code: 'telebirr',
            reference_masked: 'FULL_REFERENCE',
            submitted_at: new Date(),
            payment_at: null,
            amount_minor: null,
            receiver_account_id: null,
            receiver_account_masked: null,
            player_masked: '***5678',
            case_status: 'pending',
            rejection_reason: null,
            decided_at: null,
            completed_at: null,
          },
        ],
      }),
    });
    await expect(bad.listCases(actor, 'pending')).rejects.toBeInstanceOf(
      OwnerManualPaymentUnavailableError,
    );
    const conflict = new PostgresOwnerManualPayments({
      query: async () => {
        throw Object.assign(new Error('duplicate'), { code: '23505' });
      },
    });
    await expect(conflict.decide(actor, candidate, 'approve', null)).rejects.toBeInstanceOf(
      OwnerManualPaymentConflictError,
    );
  });
});
