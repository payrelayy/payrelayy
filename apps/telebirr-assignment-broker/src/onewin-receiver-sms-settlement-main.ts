import { writeFile } from 'node:fs/promises';

import {
  createOnewinReceiverSmsSettlementRuntime,
  loadOnewinReceiverSmsSettlementConfig,
} from './onewin-receiver-sms-settlement-runtime.js';

const HEARTBEAT = '/tmp/onewin-receiver-sms-settlement-heartbeat';
const IDLE_POLL_MS = 500;

async function main(): Promise<void> {
  if (process.argv.length !== 2) throw new Error('1win receiver SMS settlement is disabled.');
  const config = loadOnewinReceiverSmsSettlementConfig(process.env);
  if (!config) throw new Error('1win receiver SMS settlement is disabled.');
  const runtime = await createOnewinReceiverSmsSettlementRuntime(config);
  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });
  try {
    while (!stopping) {
      let settled = 0;
      let held = 0;
      for (let count = 0; count < 20 && !stopping; count++) {
        const outcome = await runtime.poll();
        if (outcome === 'empty' || outcome === 'disabled') break;
        if (outcome === 'settled') settled++;
        if (outcome === 'held_review') held++;
      }
      if (settled || held)
        console.info({
          component: 'onewin_receiver_sms_settlement',
          settled,
          held,
          detailsRedacted: true,
        });
      await writeFile(HEARTBEAT, String(Date.now()), { mode: 0o600 });
      await new Promise<void>((resolve) => setTimeout(resolve, settled + held ? 0 : IDLE_POLL_MS));
    }
  } finally {
    await runtime.close();
  }
}

main().catch(() => {
  console.error({
    component: 'onewin_receiver_sms_settlement',
    event: 'stopped',
    detailsRedacted: true,
  });
  process.exitCode = 1;
});
