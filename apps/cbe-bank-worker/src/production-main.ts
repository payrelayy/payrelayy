import { writeFile } from 'node:fs/promises';

import { runCbeBankLookupBatch } from '@fetanagent/cbe-bank-receipt';

import {
  createCbeBankPostgresLookupQueue,
  createCbeBankPostgresSettlementQueue,
} from './postgres-queue.js';
import {
  connectProduction,
  productionSecrets,
  type ProductionWorkerRole,
} from './production-config.js';

const HEARTBEAT = '/tmp/cbe-bank-worker-heartbeat';
const IDLE_POLL_MS = 500;

async function main(): Promise<void> {
  const role = process.argv[2] as ProductionWorkerRole | undefined;
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.CBE_BANK_PRODUCTION_WORKER_ENABLED !== 'true' ||
    (role !== 'lookup' && role !== 'settlement') ||
    process.argv.length !== 3
  )
    throw new Error('CBE Bank production worker is disabled.');
  const secrets = role === 'lookup' ? await productionSecrets() : undefined;
  const client = await connectProduction(role);
  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });
  try {
    const lookup = role === 'lookup' ? createCbeBankPostgresLookupQueue(client) : undefined;
    const settlement =
      role === 'settlement' ? createCbeBankPostgresSettlementQueue(client) : undefined;
    while (!stopping) {
      let processed = 0;
      if (lookup && secrets) {
        processed = await runCbeBankLookupBatch({
          queue: lookup,
          maxJobs: 20,
          concurrency: 4,
          onResult: (result) =>
            console.info(
              JSON.stringify({
                component: 'cbe_bank_lookup',
                event: 'source_result',
                ...result,
              }),
            ),
          ...secrets,
        });
        if (processed) console.info({ count: processed }, 'CBE Bank lookup batch completed.');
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
        if (processed) console.info({ settled, held }, 'CBE Bank settlement batch completed.');
      }
      await writeFile(HEARTBEAT, String(Date.now()), { mode: 0o600 });
      // Drain a busy queue immediately. Bound idle polling to keep a newly submitted
      // receipt from waiting behind the previous fixed two-second sleep.
      await new Promise<void>((resolve) => setTimeout(resolve, processed ? 0 : IDLE_POLL_MS));
    }
  } finally {
    await client.end();
  }
}

main().catch(() => {
  console.error('CBE Bank production worker stopped.');
  process.exitCode = 1;
});
