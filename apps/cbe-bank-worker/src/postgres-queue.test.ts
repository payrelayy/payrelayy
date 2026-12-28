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
  v2_token_ciphertext: null,
  v2_token_fingerprint: null,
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
        if (sql.includes('v3_available'))
          return { rows: [{ v3_available: false, v2_available: true }] };
        return { rows: sql.includes('claim_cbe_bank') ? [row] : [{ outcome: 'verified' }] };
      },
    };
    const queue = createCbeBankPostgresLookupQueue(database);
    expect(await queue.claim()).toMatchObject({
      candidateId,
      leaseToken,
      receivers: [{ id: receiverId, version: 1, active: true }],
    });
    expect(calls[1]?.sql).toContain('claim_cbe_bank_lookup_job_v2');
    await queue.complete(candidateId, leaseToken, {
      kind: 'found',
      receiverId,
      receiverVersion: 1,
      amountMinor: 23_000,
      occurredAt: '2026-12-23T11:00:00.000Z',
      pdfSha256: 'c'.repeat(64),
    });
    expect(calls[2]?.values).toEqual([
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
    expect(calls[2]?.sql).not.toContain('finalize');
  });

  it('uses the legacy claim before the v2 migration and switches after it appears', async () => {
    let v2Available = false;
    const sql: string[] = [];
    const queue = createCbeBankPostgresLookupQueue({
      async query(query) {
        sql.push(query);
        if (query.includes('v3_available'))
          return { rows: [{ v3_available: false, v2_available: v2Available }] };
        return {
          rows: [
            v2Available
              ? row
              : (() => {
                  const { v2_token_ciphertext, v2_token_fingerprint, ...legacy } = row;
                  void v2_token_ciphertext;
                  void v2_token_fingerprint;
                  return legacy;
                })(),
          ],
        };
      },
    });
    expect(await queue.claim()).toMatchObject({ candidateId });
    expect(sql[1]).toContain('claim_cbe_bank_lookup_job()');
    v2Available = true;
    expect(await queue.claim()).toMatchObject({ candidateId });
    expect(sql[3]).toContain('claim_cbe_bank_lookup_job_v2()');
  });

  it('uses the v3 source selector and rejects a mismatched protected token', async () => {
    const sql: string[] = [];
    const queue = createCbeBankPostgresLookupQueue({
      async query(query) {
        sql.push(query);
        if (query.includes('v3_available'))
          return { rows: [{ v3_available: true, v2_available: true }] };
        return { rows: [{ ...row, source_kind: 'pdf' }] };
      },
    });
    expect(await queue.claim()).toMatchObject({ candidateId, sourceKind: 'pdf' });
    expect(sql[1]).toContain('claim_cbe_bank_lookup_job_v3()');
    const selectedV2 = await createCbeBankPostgresLookupQueue({
      async query(query) {
        if (query.includes('v3_available'))
          return { rows: [{ v3_available: true, v2_available: true }] };
        return {
          rows: [
            {
              ...row,
              source_kind: 'v2',
              v2_token_ciphertext: `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(30)}`,
              v2_token_fingerprint: 'c'.repeat(64),
            },
          ],
        };
      },
    }).claim();
    expect(selectedV2).toMatchObject({ candidateId, sourceKind: 'v2' });
    expect(selectedV2?.v2TokenCiphertext).toMatch(/^cbe-bank-v2-token-v1/u);
    await expect(
      createCbeBankPostgresLookupQueue({
        async query(query) {
          if (query.includes('v3_available'))
            return { rows: [{ v3_available: true, v2_available: true }] };
          return {
            rows: [
              {
                ...row,
                source_kind: 'pdf',
                v2_token_ciphertext: `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(30)}`,
                v2_token_fingerprint: 'c'.repeat(64),
              },
            ],
          };
        },
      }).claim(),
    ).rejects.toThrow('unavailable');
  });

  it('fails closed on malformed source rows and a settlement result outside its protocol', async () => {
    await expect(
      createCbeBankPostgresLookupQueue({
        query: async (sql) =>
          sql.includes('v3_available')
            ? { rows: [{ v3_available: false, v2_available: true }] }
            : { rows: [{ ...row, v2_token_ciphertext: 'raw-token' }] },
      }).claim(),
    ).rejects.toThrow('unavailable');
    expect(
      createCbeBankPostgresLookupQueue({
        query: async (sql) =>
          sql.includes('v3_available')
            ? { rows: [{ v3_available: false, v2_available: true }] }
            : {
                rows: [
                  {
                    ...row,
                    receiver_revisions: [{ ...row.receiver_revisions[0], active: 'true' }],
                  },
                ],
              },
      }).claim(),
    ).rejects.toThrow('unavailable');
    expect(
      createCbeBankPostgresSettlementQueue({
        query: async () => ({ rows: [{ outcome: 'claimed_without_job' }] }),
      }).settle(),
    ).rejects.toThrow('unavailable');
  });
});
