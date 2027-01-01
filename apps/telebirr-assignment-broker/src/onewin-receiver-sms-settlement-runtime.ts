import { Client, type ClientConfig } from 'pg';

import {
  guardedCa,
  readGuardedText,
  type TelebirrAssignmentBrokerConfigDependencies,
} from './telebirr-assignment-broker-config.js';
import { ROUTINE_PAID_POLL_DATABASE_TARGETS } from './routine-paid-poll-runtime.js';
import { createSerializedPostgresLane } from './serialized-postgres-lane.js';

const target = ROUTINE_PAID_POLL_DATABASE_TARGETS.production;
const RUNTIME = 'fetanagent_onewin_receiver_sms_settlement_runtime';
const FUNCTION = 'app.settle_next_onewin_receiver_sms_match()';
const DATABASE_URL_FILE = '/run/secrets/onewin_receiver_sms_settlement_database_url';
const CA_FILE = '/run/configs/supabase_ca_certificate';
const OUTCOMES = new Set(['disabled', 'empty', 'settled', 'held_review']);

export interface OnewinReceiverSmsSettlementConnection {
  readonly host: string;
  readonly user: string;
  readonly password: string;
  readonly ca: string;
}

export interface OnewinReceiverSmsSettlementClient {
  query(sql: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
  connect(): Promise<unknown>;
  end(): Promise<void>;
  on(event: 'error' | 'end', listener: () => void): void;
  removeListener(event: 'error' | 'end', listener: () => void): void;
}

export const ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL = `
  select current_user = '${RUNTIME}' and session_user = current_user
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
    and pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('${FUNCTION}'),'EXECUTE')
    and (select pg_catalog.count(*) from pg_catalog.pg_proc routine
      join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app' and
        pg_catalog.has_function_privilege(current_user,routine.oid,'EXECUTE')) = 1
    and exists (select 1 from pg_catalog.pg_proc routine
      join pg_catalog.pg_roles owner on owner.oid = routine.proowner
      where routine.oid = pg_catalog.to_regprocedure('${FUNCTION}')
        and routine.prosecdef and routine.prokind = 'f'
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and owner.rolname = 'postgres') as safe`;

function connectionFromUrl(raw: string, ca: string): OnewinReceiverSmsSettlementConnection {
  const url = new URL(raw.trim());
  const user = decodeURIComponent(url.username);
  const direct = url.hostname === target.directHost && user === RUNTIME;
  const pooled =
    url.hostname === target.sessionPoolerHost && user === `${RUNTIME}.${target.projectReference}`;
  const params = [...url.searchParams.entries()];
  const password = decodeURIComponent(url.password);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    (!direct && !pooled) ||
    url.port !== '5432' ||
    decodeURIComponent(url.pathname) !== '/postgres' ||
    password.length < 16 ||
    /[\r\n\0]/u.test(password) ||
    url.hash !== '' ||
    params.length !== 1 ||
    params[0]?.[0] !== 'sslmode' ||
    params[0]?.[1] !== 'verify-full'
  )
    throw new Error('1win receiver SMS settlement configuration unavailable');
  return Object.freeze({ host: url.hostname, user, password, ca });
}

/** Absent flag is inert; no live phone ingest or KemerBet matcher change. */
export function loadOnewinReceiverSmsSettlementConfig(
  environment: NodeJS.ProcessEnv,
  dependencies: TelebirrAssignmentBrokerConfigDependencies = {},
): OnewinReceiverSmsSettlementConnection | undefined {
  const flag = environment.ONEWIN_RECEIVER_SMS_SETTLEMENT_ENABLED;
  if (flag === undefined || flag === 'false') return undefined;
  if (
    flag !== 'true' ||
    environment.NODE_ENV !== 'production' ||
    environment.ONEWIN_RECEIVER_SMS_SETTLEMENT_DATABASE_URL_FILE !== DATABASE_URL_FILE ||
    environment.ONEWIN_RECEIVER_SMS_SETTLEMENT_DATABASE_URL !== undefined ||
    environment.NODE_EXTRA_CA_CERTS !== undefined
  )
    throw new Error('1win receiver SMS settlement configuration unavailable');
  const ca = guardedCa(readGuardedText(CA_FILE, dependencies, 'public_config'));
  return connectionFromUrl(readGuardedText(DATABASE_URL_FILE, dependencies, 'secret'), ca);
}

async function assertCatalog(client: OnewinReceiverSmsSettlementClient): Promise<void> {
  const result = await client.query(ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL, []);
  const row = result.rows[0];
  if (
    result.rows.length !== 1 ||
    typeof row !== 'object' ||
    row === null ||
    Array.isArray(row) ||
    Object.keys(row).length !== 1 ||
    !Object.hasOwn(row, 'safe') ||
    (row as { safe?: unknown }).safe !== true
  )
    throw new Error('1win receiver SMS settlement database unavailable');
}

export async function createOnewinReceiverSmsSettlementRuntime(
  connection: OnewinReceiverSmsSettlementConnection,
  createClient?: (config: ClientConfig) => OnewinReceiverSmsSettlementClient,
) {
  const config: ClientConfig = {
    host: connection.host,
    port: 5432,
    database: 'postgres',
    user: connection.user,
    password: connection.password,
    application_name: 'fetanagent_onewin_receiver_sms_settlement',
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    ssl: { ca: connection.ca, rejectUnauthorized: true },
  };
  const client = createClient?.(config) ?? new Client(config);
  const lane = createSerializedPostgresLane();
  let available = false;
  let closed = false;
  const unavailable = () => {
    available = false;
  };
  client.on('error', unavailable);
  client.on('end', unavailable);
  try {
    await client.connect();
    await assertCatalog(client);
    available = true;
  } catch {
    await client.end().catch(() => undefined);
    client.removeListener('error', unavailable);
    client.removeListener('end', unavailable);
    throw new Error('1win receiver SMS settlement database unavailable');
  }
  return Object.freeze({
    async poll(): Promise<'disabled' | 'empty' | 'settled' | 'held_review'> {
      if (!available || closed)
        throw new Error('1win receiver SMS settlement database unavailable');
      return lane.run(async () => {
        try {
          await assertCatalog(client);
          const result = await client.query(
            'select app.settle_next_onewin_receiver_sms_match() as outcome',
            [],
          );
          const row = result.rows[0];
          if (
            result.rows.length !== 1 ||
            typeof row !== 'object' ||
            row === null ||
            Array.isArray(row) ||
            Object.keys(row).length !== 1 ||
            !Object.hasOwn(row, 'outcome') ||
            !OUTCOMES.has((row as { outcome?: unknown }).outcome as string)
          )
            throw new Error();
          return (row as { outcome: 'disabled' | 'empty' | 'settled' | 'held_review' }).outcome;
        } catch {
          unavailable();
          throw new Error('1win receiver SMS settlement database unavailable');
        }
      });
    },
    async ready() {
      if (!available || closed) return false;
      try {
        await lane.run(() => assertCatalog(client));
        return available && !closed;
      } catch {
        unavailable();
        return false;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      unavailable();
      await lane.drain();
      await client.end();
      client.removeListener('error', unavailable);
      client.removeListener('end', unavailable);
    },
  });
}
