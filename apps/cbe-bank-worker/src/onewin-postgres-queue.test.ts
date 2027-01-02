import { describe, expect, it } from 'vitest';

import {
  createOnewinCbeBankPostgresLookupQueue,
  createOnewinCbeBankPostgresSettlementQueue,
} from './onewin-postgres-queue.js';

const candidateId = '11111111-1111-4111-8111-111111111111';
const leaseToken = '22222222-2222-4222-8222-222222222222';
const receiverId = '33333333-3333-4333-8333-333333333333';
const sourceRow = {
  candidate_id: candidateId,
  lease_token: leaseToken,
  reference_ciphertext: `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
  reference_fingerprint: 'a'.repeat(64),
  reference_masked: '***BCDE',
  v2_token_ciphertext: null,
  v2_token_fingerprint: null,
  source_kind: 'pdf',
  receiver_revisions: [
    {
      id: receiverId,
      version: 1,
      ciphertext: `receiver-v1.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(18)}`,
      fingerprint: 'b'.repeat(64),
      masked: '***6789',
      holderName: 'Synthetic Receiver',
      active: true,
    },
  ],
};

describe('1win CBE Bank source queues', () => {
  it('claims only the 1win lease and completes source evidence without KemerBet SQL', async () => {
    const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
    const queue = createOnewinCbeBankPostgresLookupQueue({
      async query(sql, values) {
        calls.push({ sql, values });
        return { rows: sql.includes('claim_onewin') ? [sourceRow] : [{ outcome: 'verified' }] };
      },
    });
    expect(await queue.claim()).toMatchObject({
      candidateId,
      leaseToken,
      sourceKind: 'pdf',
      receivers: [{ id: receiverId, active: true }],
    });
    await queue.complete(candidateId, leaseToken, {
      kind: 'found',
      receiverId,
      receiverVersion: 1,
      amountMinor: 23_000,
      occurredAt: '2027-01-01T10:00:00.000Z',
      pdfSha256: 'c'.repeat(64),
    });
    expect(calls.map((call) => call.sql)).toEqual([
      'select * from app.claim_onewin_cbe_bank_lookup_job()',
      expect.stringContaining('app.complete_onewin_cbe_bank_lookup_job'),
    ]);
    expect(calls[1]?.values).toEqual([
      candidateId,
      leaseToken,
      'found',
      receiverId,
      1,
      23_000,
      '2027-01-01T10:00:00.000Z',
      'c'.repeat(64),
      null,
    ]);
    expect(calls.join('')).not.toContain('execute_deposit');
  });

  it('preserves the v2/PDF source selector and fails closed on conflicting data', async () => {
    const v2Row = {
      ...sourceRow,
      source_kind: 'v2',
      v2_token_ciphertext: `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(30)}`,
      v2_token_fingerprint: 'c'.repeat(64),
    };
    expect(
      await createOnewinCbeBankPostgresLookupQueue({
        query: async () => ({ rows: [v2Row] }),
      }).claim(),
    ).toMatchObject({ sourceKind: 'v2', v2TokenFingerprint: 'c'.repeat(64) });
    await expect(
      createOnewinCbeBankPostgresLookupQueue({
        query: async () => ({ rows: [{ ...v2Row, source_kind: 'pdf' }] }),
      }).claim(),
    ).rejects.toThrow('unavailable');
    await expect(
      createOnewinCbeBankPostgresLookupQueue({
        query: async () => ({ rows: [sourceRow, sourceRow] }),
      }).claim(),
    ).rejects.toThrow('unavailable');
  });

  it('rejects unknown completion and settlement outcomes', async () => {
    const queue = createOnewinCbeBankPostgresLookupQueue({
      query: async () => ({ rows: [{ outcome: 'credited' }] }),
    });
    await expect(
      queue.complete(candidateId, leaseToken, { kind: 'not_found_yet' }),
    ).rejects.toThrow('unavailable');
    await expect(queue.complete('invalid', leaseToken, { kind: 'unavailable' })).rejects.toThrow(
      'unavailable',
    );
    await expect(
      createOnewinCbeBankPostgresSettlementQueue({
        query: async () => ({ rows: [{ outcome: 'credited' }] }),
      }).settle(),
    ).rejects.toThrow('unavailable');
    const sql: string[] = [];
    expect(
      await createOnewinCbeBankPostgresSettlementQueue({
        async query(query) {
          sql.push(query);
          return { rows: [{ outcome: 'held_review' }] };
        },
      }).settle(),
    ).toBe('held_review');
    expect(sql).toEqual(['select app.settle_next_onewin_cbe_bank_verified() as outcome']);
  });
});
