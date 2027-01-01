import type { CbeBankLookupCompletion, CbeBankLookupQueue } from '@fetanagent/cbe-bank-receipt';

import { jobFromRow, type CbeBankDatabase } from './postgres-queue.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function outcomeRow(rows: readonly unknown[], allowed: readonly string[], message: string): string {
  if (rows.length !== 1) throw new Error(message);
  const row = rows[0];
  if (
    typeof row !== 'object' ||
    row === null ||
    Array.isArray(row) ||
    Object.keys(row).length !== 1 ||
    !Object.hasOwn(row, 'outcome') ||
    !allowed.includes((row as { outcome?: unknown }).outcome as string)
  )
    throw new Error(message);
  return (row as { outcome: string }).outcome;
}

/**
 * Separate source queue for 1win. Bank evidence is read with the same fixed
 * PDF/v2 reader as KemerBet, but its candidate and lease never enter the live
 * KemerBet queue. SQL owns receiver, duplicate and policy decisions.
 */
export function createOnewinCbeBankPostgresLookupQueue(
  database: CbeBankDatabase,
): CbeBankLookupQueue {
  return Object.freeze({
    async claim() {
      const result = await database.query(
        'select * from app.claim_onewin_cbe_bank_lookup_job()',
        [],
      );
      if (result.rows.length === 0) return undefined;
      if (result.rows.length !== 1) throw new Error('1win CBE Bank lookup claim is unavailable.');
      return jobFromRow(result.rows[0]);
    },
    async complete(candidateId: string, leaseToken: string, completion: CbeBankLookupCompletion) {
      if (!UUID.test(candidateId) || !UUID.test(leaseToken))
        throw new Error('1win CBE Bank lookup completion is unavailable.');
      const found = completion.kind === 'found' || completion.kind === 'old_receiver';
      const review = completion.kind === 'review';
      const result = await database.query(
        `select app.complete_onewin_cbe_bank_lookup_job(
          $1::uuid,$2::uuid,$3::text,$4::uuid,$5::integer,
          $6::bigint,$7::timestamptz,$8::text,$9::text) as outcome`,
        [
          candidateId,
          leaseToken,
          completion.kind,
          found ? completion.receiverId : null,
          found ? completion.receiverVersion : null,
          found ? completion.amountMinor : null,
          found ? completion.occurredAt : null,
          found ? completion.pdfSha256 : null,
          review ? completion.reason : null,
        ],
      );
      outcomeRow(
        result.rows,
        ['verified', 'retry_wait', 'held_review'],
        '1win CBE Bank lookup completion is unavailable.',
      );
    },
  });
}

/** Source settlement cannot read the protected FT, receiver account or v2 token. */
export function createOnewinCbeBankPostgresSettlementQueue(database: CbeBankDatabase) {
  return Object.freeze({
    async settle(): Promise<'idle' | 'settled' | 'held_review'> {
      const result = await database.query(
        'select app.settle_next_onewin_cbe_bank_verified() as outcome',
        [],
      );
      return outcomeRow(
        result.rows,
        ['idle', 'settled', 'held_review'],
        '1win CBE Bank settlement is unavailable.',
      ) as 'idle' | 'settled' | 'held_review';
    },
  });
}
