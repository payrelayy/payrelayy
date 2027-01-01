import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

import { postOneWinDepositOnce } from '@fetanagent/agent-platform-1win';
import { createOneWinPostgresStore } from '@fetanagent/agent-platform-1win/postgres-store';
import { runOneWinCreditCycle } from '@fetanagent/agent-platform-1win/worker';
import { Client } from 'pg';

import { loadOneWinCreditConfig } from './config.js';
import { assertOneWinCreditDatabaseBoundary } from './preflight.js';

const HEARTBEAT = '/tmp/onewin-credit-worker-heartbeat';

async function main(): Promise<void> {
  const config = await loadOneWinCreditConfig(process.env);
  if (!config.enabled) return;
  const client = new Client({
    ...config.database,
    ssl: { ca: config.database.ca, rejectUnauthorized: true, servername: config.database.host },
    application_name: 'fetanagent_onewin_credit_worker',
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
  });
  await client.connect();
  try {
    await assertOneWinCreditDatabaseBoundary(client);
    const workerId = randomUUID();
    const store = createOneWinPostgresStore(
      { query: (sql, values) => client.query(sql, [...values]) },
      workerId,
    );
    let stopping = false;
    process.once('SIGINT', () => {
      stopping = true;
    });
    process.once('SIGTERM', () => {
      stopping = true;
    });
    while (!stopping) {
      const result = await runOneWinCreditCycle({
        enabled: true,
        store,
        apiKey: config.apiKey,
        transport: postOneWinDepositOnce,
      });
      if (result.kind !== 'idle' && result.kind !== 'recorded')
        throw new Error('1win credit worker halted for protected review.');
      await writeFile(HEARTBEAT, String(Date.now()), { mode: 0o600 });
      if (result.kind === 'idle') {
        await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
        continue;
      }
    }
  } finally {
    await client.end();
  }
}

main().catch(() => {
  console.error('1win credit worker stopped.');
  process.exitCode = 1;
});
