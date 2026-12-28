import { readFile } from 'node:fs/promises';

import { Client, type ClientConfig } from 'pg';

export type ProductionWorkerRole = 'lookup' | 'settlement';

const PROJECT = 'xzztugbgtulptnbpoelr';
const POOLER_HOST = 'aws-0-eu-west-1.pooler.supabase.com';
const DIRECT_HOST = `db.${PROJECT}.supabase.co`;
const CA_FILE = '/run/configs/supabase_ca_certificate';
const SECRET_FILES = {
  lookup: '/run/secrets/cbe_bank_lookup_database_url',
  settlement: '/run/secrets/cbe_bank_settlement_database_url',
  referenceEncryption: '/run/secrets/deposit_proof_reference_encryption_master',
  referenceFingerprint: '/run/secrets/deposit_proof_reference_fingerprint_master',
  receiverEncryption: '/run/secrets/deposit_proof_reference_encryption_master',
  receiverFingerprint: '/run/secrets/deposit_proof_reference_fingerprint_master',
} as const;

const HEX_SECRET = /^[0-9a-f]{64}$/u;

export function productionConnectionConfig(
  role: ProductionWorkerRole,
  rawUrl: string,
  ca: string,
): ClientConfig {
  const url = new URL(rawUrl.trim());
  const name = `fetanagent_cbe_bank_${role}_runtime`;
  const params = [...url.searchParams.entries()];
  const pooler =
    url.hostname === POOLER_HOST && decodeURIComponent(url.username) === `${name}.${PROJECT}`;
  const direct = url.hostname === DIRECT_HOST && decodeURIComponent(url.username) === name;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    (!pooler && !direct) ||
    url.port !== '5432' ||
    !HEX_SECRET.test(decodeURIComponent(url.password)) ||
    decodeURIComponent(url.pathname) !== '/postgres' ||
    url.hash !== '' ||
    params.length !== 1 ||
    params[0]?.[0] !== 'sslmode' ||
    params[0]?.[1] !== 'verify-full' ||
    !/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\r?\n?$/u.test(ca)
  )
    throw new Error('CBE Bank production database configuration is unavailable.');
  return Object.freeze({
    host: url.hostname,
    port: 5432,
    database: 'postgres',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: `fetanagent_cbe_bank_${role}`,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    ssl: { ca, rejectUnauthorized: true },
  });
}

async function readGuardedFile(path: string): Promise<string> {
  const contents = await readFile(path, 'utf8');
  if (!contents || contents.includes('\0'))
    throw new Error('CBE Bank production configuration is unavailable.');
  return contents.trim();
}

export async function productionSecrets(): Promise<{
  referenceSecrets: { encryptionSecret: string; fingerprintSecret: string };
  receiverSecrets: { encryptionSecret: string; fingerprintSecret: string };
}> {
  const [referenceEncryption, referenceFingerprint, receiverEncryption, receiverFingerprint] =
    await Promise.all([
      readGuardedFile(SECRET_FILES.referenceEncryption),
      readGuardedFile(SECRET_FILES.referenceFingerprint),
      readGuardedFile(SECRET_FILES.receiverEncryption),
      readGuardedFile(SECRET_FILES.receiverFingerprint),
    ]);
  if (
    ![referenceEncryption, referenceFingerprint, receiverEncryption, receiverFingerprint].every(
      (value) => HEX_SECRET.test(value),
    ) ||
    referenceEncryption === referenceFingerprint ||
    receiverEncryption === receiverFingerprint
  )
    throw new Error('CBE Bank production protection keys are unavailable.');
  return {
    referenceSecrets: {
      encryptionSecret: referenceEncryption,
      fingerprintSecret: referenceFingerprint,
    },
    receiverSecrets: {
      encryptionSecret: receiverEncryption,
      fingerprintSecret: receiverFingerprint,
    },
  };
}

export async function connectProduction(role: ProductionWorkerRole): Promise<Client> {
  const [rawUrl, ca] = await Promise.all([
    readGuardedFile(SECRET_FILES[role]),
    readGuardedFile(CA_FILE),
  ]);
  const client = new Client(productionConnectionConfig(role, rawUrl, ca));
  await client.connect();
  try {
    const functionNames =
      role === 'lookup'
        ? [
            'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
          ]
        : ['app.settle_next_cbe_bank_verified()'];
    // The claim grants change atomically at cutover; exactly the permitted
    // version set must be present, with at least one source claim for lookup.
    const optionalLegacyClaim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job()' : null;
    const optionalV2Claim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job_v2()' : null;
    const optionalV3Claim = role === 'lookup' ? 'app.claim_cbe_bank_lookup_job_v3()' : null;
    const result = await client.query<{ safe: boolean }>(
      `select current_user = $1::text and session_user = current_user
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
              pg_catalog.to_regprocedure($4::text),'EXECUTE'),false)::integer
            + coalesce(pg_catalog.has_function_privilege(current_user,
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
      [
        `fetanagent_cbe_bank_${role}_runtime`,
        functionNames,
        optionalLegacyClaim,
        optionalV2Claim,
        optionalV3Claim,
      ],
    );
    if (result.rows.length !== 1 || result.rows[0]?.safe !== true) throw new Error();
    client.on('error', () => {
      process.exitCode = 1;
    });
    return client;
  } catch {
    await client.end();
    throw new Error('CBE Bank production database configuration is unavailable.');
  }
}
