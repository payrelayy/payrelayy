import { readFile } from 'node:fs/promises';

import { runCbeBankLookupBatch } from '@fetanagent/cbe-bank-receipt';
import { Client } from 'pg';

import {
  createCbeBankPostgresLookupQueue,
  createCbeBankPostgresSettlementQueue,
} from './postgres-queue.js';

const HEX_SECRET = /^[0-9a-f]{64}$/u;
const ROLES = {
  lookup: 'fetanagent_cbe_bank_lookup_runtime',
  settlement: 'fetanagent_cbe_bank_settlement_runtime',
} as const;

async function secretFile(environmentName: string): Promise<string> {
  const path = process.env[environmentName];
  if (!path || !/^(?:[A-Za-z]:[\\/]|\/)/u.test(path))
    throw new Error('CBE Bank local worker configuration is unavailable.');
  const value = (await readFile(path, 'utf8')).trim();
  if (!value || /[\r\n\0]/u.test(value))
    throw new Error('CBE Bank local worker configuration is unavailable.');
  return value;
}

async function connect(role: keyof typeof ROLES): Promise<Client> {
  const url = new URL(
    await secretFile(
      role === 'lookup'
        ? 'CBE_BANK_LOOKUP_DATABASE_URL_FILE'
        : 'CBE_BANK_SETTLEMENT_DATABASE_URL_FILE',
    ),
  );
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    decodeURIComponent(url.username) !== ROLES[role] ||
    !['127.0.0.1', 'localhost', 'postgres'].includes(url.hostname) ||
    url.hash ||
    url.search ||
    !url.password ||
    decodeURIComponent(url.pathname) !== '/postgres'
  )
    throw new Error('CBE Bank local worker database is unavailable.');
  const client = new Client({
    connectionString: url.toString(),
    application_name: `fetanagent_cbe_bank_${role}_local`,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
  });
  await client.connect();
  try {
    const functionNames =
      role === 'lookup'
        ? [
            'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
          ]
        : ['app.settle_next_cbe_bank_verified()'];
    const optionalLegacyClaim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job()' : null;
    const optionalV2Claim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job_v2()' : null;
    const optionalV3Claim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job_v3()' : null;
    const result = await client.query<{ safe: boolean }>(
      `
      select current_user = $1::text and session_user = current_user
        and not exists (select 1 from pg_catalog.pg_class relation
          join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
          where namespace.nspname = 'app' and relation.relkind in ('r','p','v','m','f')
            and pg_catalog.has_table_privilege(current_user,relation.oid,'SELECT,INSERT,UPDATE,DELETE'))
        and (select pg_catalog.count(*) from pg_catalog.pg_proc routine
          join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
          where namespace.nspname = 'app' and
            pg_catalog.has_function_privilege(current_user,routine.oid,'EXECUTE')) =
            pg_catalog.array_length($2::text[],1) +
            coalesce(pg_catalog.has_function_privilege(current_user,
              pg_catalog.to_regprocedure($3::text),'EXECUTE'),false)::integer +
            coalesce(pg_catalog.has_function_privilege(current_user,
              pg_catalog.to_regprocedure($4::text),'EXECUTE'),false)::integer +
            coalesce(pg_catalog.has_function_privilege(current_user,
              pg_catalog.to_regprocedure($5::text),'EXECUTE'),false)::integer
        and ($3::text is null or
          coalesce(pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure($3::text),'EXECUTE'),false) or
          coalesce(pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure($4::text),'EXECUTE'),false) or
          coalesce(pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure($5::text),'EXECUTE'),false))
        and not exists (select 1 from pg_catalog.unnest($2::text[]) name
          where not pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure(name),'EXECUTE')) as safe`,
      [ROLES[role], functionNames, optionalLegacyClaim, optionalV2Claim, optionalV3Claim],
    );
    if (result.rows.length !== 1 || result.rows[0]?.safe !== true)
      throw new Error('CBE Bank local worker database is unavailable.');
    return client;
  } catch {
    await client.end();
    throw new Error('CBE Bank local worker database is unavailable.');
  }
}

async function main(): Promise<void> {
  if (process.env.CBE_BANK_LOCAL_WORKER_ENABLED !== 'true' || process.env.NODE_ENV === 'production')
    throw new Error('CBE Bank local worker is disabled.');
  const referenceEncryption = await secretFile('CBE_BANK_REFERENCE_ENCRYPTION_SECRET_FILE');
  const referenceFingerprint = await secretFile('CBE_BANK_REFERENCE_FINGERPRINT_SECRET_FILE');
  const receiverEncryption = await secretFile('CBE_BANK_RECEIVER_ENCRYPTION_SECRET_FILE');
  const receiverFingerprint = await secretFile('CBE_BANK_RECEIVER_FINGERPRINT_SECRET_FILE');
  if (
    ![referenceEncryption, referenceFingerprint, receiverEncryption, receiverFingerprint].every(
      (secret) => HEX_SECRET.test(secret),
    )
  )
    throw new Error('CBE Bank local worker secrets are unavailable.');
  const lookup = await connect('lookup');
  let settlement: Client | undefined;
  try {
    settlement = await connect('settlement');
    const sourceQueue = createCbeBankPostgresLookupQueue(lookup);
    const settlementQueue = createCbeBankPostgresSettlementQueue(settlement);
    let stopping = false;
    process.once('SIGINT', () => {
      stopping = true;
    });
    process.once('SIGTERM', () => {
      stopping = true;
    });
    while (!stopping) {
      const lookedUp = await runCbeBankLookupBatch({
        queue: sourceQueue,
        maxJobs: 20,
        concurrency: 4,
        referenceSecrets: {
          encryptionSecret: referenceEncryption,
          fingerprintSecret: referenceFingerprint,
        },
        receiverSecrets: {
          encryptionSecret: receiverEncryption,
          fingerprintSecret: receiverFingerprint,
        },
      });
      let settled = 0;
      for (let count = 0; count < 20; count++) {
        const outcome = await settlementQueue.settle();
        if (outcome === 'idle') break;
        if (outcome === 'settled') settled++;
      }
      if (lookedUp || settled)
        console.info({ lookedUp, settled }, 'CBE Bank local batch completed.');
      await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
    }
  } finally {
    await Promise.allSettled([lookup.end(), settlement?.end()]);
  }
}

main().catch(() => {
  console.error('CBE Bank local worker stopped.');
  process.exitCode = 1;
});
