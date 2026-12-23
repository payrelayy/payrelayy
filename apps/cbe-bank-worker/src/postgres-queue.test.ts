import { describe, expect, it } from 'vitest';

import {
  createCbeBankPostgresLookupQueue,
  createCbeBankPostgresSettlementQueue,
  type CbeBankDatabase,
} from './postgres-queue.js';

const candidateId = '11111111-1111-4111-8111-111111111111';
const leaseToken = '22222222-2222-4222-8222-222222222222';
const receiverId = '33333333-3333-4333-8333-333333333333';
const row = {
  candidate_id: candidateId,
  lease_token: leaseToken,
  reference_ciphertext: `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
  reference_fingerprint: 'a'.repeat(64),
  reference_masked: '***BCDE',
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

describe('CBE Bank private PostgreSQL queues', () => {
  it('claims protected source work and sends only source facts to completion', async () => {
    const calls: Array<{ sql: string; values: readonly unknown[] }> = [];
    const database: CbeBankDatabase = {
      query: async (sql, values) => {
        calls.push({ sql, values });
        return { rows: sql.includes('claim_cbe_bank') ? [row] : [{ outcome: 'verified' }] };
      },
    };
    const queue = createCbeBankPostgresLookupQueue(database);
    expect(await queue.claim()).toMatchObject({
      candidateId,
      leaseToken,
      receivers: [{ id: receiverId, version: 1, active: true }],
    });
    await queue.complete(candidateId, leaseToken, {
      kind: 'found',
      receiverId,
      receiverVersion: 1,
      amountMinor: 23_000,
      occurredAt: '2026-12-23T11:00:00.000Z',
      pdfSha256: 'c'.repeat(64),
    });
    expect(calls[1]?.values).toEqual([
      candidateId,
      leaseToken,
      'found',
      receiverId,
      1,
      23_000,
      '2026-12-23T11:00:00.000Z',
      'c'.repeat(64),
      null,
    ]);
    expect(calls[1]?.sql).not.toContain('finalize');
  });

  it('fails closed on malformed source rows and a settlement result outside its protocol', async () => {
    expect(
      createCbeBankPostgresLookupQueue({
        query: async () => ({
          rows: [
            { ...row, receiver_revisions: [{ ...row.receiver_revisions[0], active: 'true' }] },
          ],
        }),
      }).claim(),
    ).rejects.toThrow('unavailable');
    expect(
      createCbeBankPostgresSettlementQueue({
        query: async () => ({ rows: [{ outcome: 'claimed_without_job' }] }),
      }).settle(),
    ).rejects.toThrow('unavailable');
  });
});
