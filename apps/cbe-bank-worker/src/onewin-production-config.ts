import { readFile } from 'node:fs/promises';

import { Client, type ClientConfig } from 'pg';

export type OnewinBankSourceRole = 'lookup' | 'settlement';

const PROJECT = 'xzztugbgtulptnbpoelr';
const POOLER_HOST = 'aws-0-eu-west-1.pooler.supabase.com';
const DIRECT_HOST = `db.${PROJECT}.supabase.co`;
const CA_FILE = '/run/configs/supabase_ca_certificate';
const SECRET_FILES = {
  lookup: '/run/secrets/onewin_cbe_bank_lookup_database_url',
  settlement: '/run/secrets/onewin_cbe_bank_settlement_database_url',
} as const;
const HEX_SECRET = /^[0-9a-f]{64}$/u;
const FUNCTIONS = {
  lookup: [
    'app.claim_onewin_cbe_bank_lookup_job()',
    'app.complete_onewin_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
  ],
  settlement: ['app.settle_next_onewin_cbe_bank_verified()'],
} as const;

export function onewinBankSourceConnectionConfig(
  role: OnewinBankSourceRole,
  rawUrl: string,
  ca: string,
): ClientConfig {
  const url = new URL(rawUrl.trim());
  const name = `fetanagent_onewin_cbe_bank_${role}_runtime`;
  const pooler =
    url.hostname === POOLER_HOST && decodeURIComponent(url.username) === `${name}.${PROJECT}`;
  const direct = url.hostname === DIRECT_HOST && decodeURIComponent(url.username) === name;
  const params = [...url.searchParams.entries()];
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
    throw new Error('1win CBE Bank source configuration is unavailable.');
  return Object.freeze({
    host: url.hostname,
    port: 5432,
    database: 'postgres',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: `fetanagent_onewin_cbe_bank_${role}`,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    ssl: { ca, rejectUnauthorized: true },
  });
}

async function guardedFile(path: string): Promise<string> {
  const raw = await readFile(path, 'utf8');
  if (path === CA_FILE) {
    if (!/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\r?\n?$/u.test(raw))
      throw new Error('1win CBE Bank source configuration is unavailable.');
    return raw;
  }
  const value = raw.trim();
  if (!value || /[\r\n\0]/u.test(value))
    throw new Error('1win CBE Bank source configuration is unavailable.');
  return value;
}

/** No table rights; no public data functions; exact role-specific source functions. */
export const ONEWIN_BANK_SOURCE_PREFLIGHT_SQL = `
  select current_user = $1::text and session_user = current_user
    and exists (select 1 from pg_catalog.pg_roles role
      where role.rolname = current_user and role.rolcanlogin and not role.rolinherit
        and not role.rolsuper and not role.rolcreatedb and not role.rolcreaterole
        and not role.rolreplication and not role.rolbypassrls
        and role.rolconnlimit = 1)
    and pg_catalog.has_schema_privilege(current_user,'app','USAGE')
    and not pg_catalog.has_schema_privilege(current_user,'app','CREATE')
    and not exists (select 1 from pg_catalog.pg_class relation
      join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
      where namespace.nspname = 'app'
        and ((relation.relkind = 'S' and pg_catalog.has_sequence_privilege(
          current_user,relation.oid,'USAGE,SELECT,UPDATE'))
          or (relation.relkind in ('r','p','v','m','f') and (
            pg_catalog.has_table_privilege(current_user,relation.oid,
              'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            or pg_catalog.has_any_column_privilege(current_user,relation.oid,
              'SELECT,INSERT,UPDATE,REFERENCES')))))
    and (select pg_catalog.count(*) from pg_catalog.pg_proc routine
      join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app' and
        pg_catalog.has_function_privilege(current_user,routine.oid,'EXECUTE')) =
        pg_catalog.array_length($2::text[],1)
    and not exists (select 1 from pg_catalog.unnest($2::text[]) function_name
      where not coalesce(pg_catalog.has_function_privilege(current_user,
        pg_catalog.to_regprocedure(function_name),'EXECUTE'),false))
    and not exists (select 1 from pg_catalog.unnest($2::text[]) function_name
      join pg_catalog.pg_proc routine on routine.oid =
        pg_catalog.to_regprocedure(function_name)
      join pg_catalog.pg_roles owner on owner.oid = routine.proowner
      where not routine.prosecdef or routine.prokind <> 'f'
        or routine.proconfig <> array['search_path=pg_catalog, pg_temp']::text[]
        or owner.rolname <> 'postgres') as safe`;

export async function connectOnewinBankSource(
  role: OnewinBankSourceRole,
  dependencies: {
    readonly read?: (path: string) => Promise<string>;
    readonly createClient?: (
      config: ClientConfig,
    ) => Pick<Client, 'connect' | 'query' | 'end' | 'on'>;
  } = {},
) {
  const read = dependencies.read ?? guardedFile;
  const [rawUrl, ca] = await Promise.all([read(SECRET_FILES[role]), read(CA_FILE)]);
  const config = onewinBankSourceConnectionConfig(role, rawUrl, ca);
  const client = dependencies.createClient?.(config) ?? new Client(config);
  try {
    await client.connect();
    const result = await client.query(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL, [
      `fetanagent_onewin_cbe_bank_${role}_runtime`,
      FUNCTIONS[role],
    ]);
    if (result.rows.length !== 1 || result.rows[0]?.safe !== true) throw new Error();
    client.on('error', () => {
      process.exitCode = 1;
    });
    return client;
  } catch {
    await client.end();
    throw new Error('1win CBE Bank source database is unavailable.');
  }
}
