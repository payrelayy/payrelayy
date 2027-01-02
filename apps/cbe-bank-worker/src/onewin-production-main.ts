import { writeFile } from 'node:fs/promises';

import { runCbeBankLookupBatch } from '@fetanagent/cbe-bank-receipt';

import { productionSecrets } from './production-config.js';
import { connectOnewinBankSource, type OnewinBankSourceRole } from './onewin-production-config.js';
import {
  createOnewinCbeBankPostgresLookupQueue,
  createOnewinCbeBankPostgresSettlementQueue,
} from './onewin-postgres-queue.js';

const HEARTBEAT = '/tmp/onewin-cbe-bank-source-heartbeat';
const IDLE_POLL_MS = 500;

async function main(): Promise<void> {
  const role = process.argv[2] as OnewinBankSourceRole | undefined;
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.ONEWIN_CBE_BANK_SOURCE_ENABLED !== 'true' ||
    (role !== 'lookup' && role !== 'settlement') ||
    process.argv.length !== 3
  )
    throw new Error('1win CBE Bank source worker is disabled.');
  const secrets = role === 'lookup' ? await productionSecrets() : undefined;
  const client = await connectOnewinBankSource(role);
  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });
  try {
    const lookup = role === 'lookup' ? createOnewinCbeBankPostgresLookupQueue(client) : undefined;
    const settlement =
      role === 'settlement' ? createOnewinCbeBankPostgresSettlementQueue(client) : undefined;
    while (!stopping) {
      let processed = 0;
      if (lookup && secrets) {
        processed = await runCbeBankLookupBatch({
          queue: lookup,
          maxJobs: 20,
          concurrency: 4,
          ...secrets,
        });
        if (processed)
          console.info({ component: 'onewin_cbe_bank_lookup', processed, detailsRedacted: true });
      }
      if (settlement) {
        let settled = 0;
        let held = 0;
        for (let count = 0; count < 20; count++) {
          const outcome = await settlement.settle();
          if (outcome === 'idle') break;
          if (outcome === 'settled') settled++;
          if (outcome === 'held_review') held++;
        }
        processed = settled + held;
        if (processed)
          console.info({
            component: 'onewin_cbe_bank_settlement',
            settled,
            held,
            detailsRedacted: true,
          });
      }
      await writeFile(HEARTBEAT, String(Date.now()), { mode: 0o600 });
      await new Promise<void>((resolve) => setTimeout(resolve, processed ? 0 : IDLE_POLL_MS));
    }
  } finally {
    await client.end();
  }
}

main().catch(() => {
  console.error({ component: 'onewin_cbe_bank_source', event: 'stopped', detailsRedacted: true });
  process.exitCode = 1;
});
