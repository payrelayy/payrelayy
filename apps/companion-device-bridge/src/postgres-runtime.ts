import { createRequire } from 'node:module';
import { types as nodeUtilTypes } from 'node:util';

import type {
  CompanionDeviceBridgeConnectionConfig,
  CompanionExecutionBridgeConnectionConfig,
} from './config.js';
import {
  COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS,
} from './catalog-preflight.js';
import {
  PostgresCompanionDeviceState,
  type CompanionDeviceStateDatabase,
} from './postgres-state.js';

export {
  COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS,
} from './catalog-preflight.js';
interface CompanionDeviceBridgePostgresQuery {
  query(sql: string, values?: readonly string[]): Promise<{ readonly rows: readonly unknown[] }>;
}

export type CompanionDeviceBridgeInitialPreflightFailure =
  | Readonly<{ readonly kind: 'database_connection_unavailable' }>
  | Readonly<{ readonly kind: 'database_query_unavailable' }>
  | Readonly<{ readonly kind: 'catalog_response_invalid' }>
  | Readonly<{
      readonly kind: 'catalog_checks_rejected';
      readonly checks: readonly (typeof COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS)[number][];
    }>;

type CompanionDeviceBridgeCatalogPreflightAssessment =
  Readonly<{ readonly kind: 'passed' }> | CompanionDeviceBridgeInitialPreflightFailure;

export class CompanionDeviceBridgePostgresUnavailableError extends Error {
  constructor() {
    super('The companion device bridge database boundary is unavailable.');
    this.name = 'CompanionDeviceBridgePostgresUnavailableError';
  }
}

async function assessCompanionDeviceBridgeCatalogPreflight(
  database: CompanionDeviceBridgePostgresQuery,
  executionEnabled = false,
): Promise<CompanionDeviceBridgeCatalogPreflightAssessment> {
  let rows: readonly unknown[];
  try {
    rows = (
      await database.query(
        executionEnabled
          ? COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL
          : COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
        [],
      )
    ).rows;
  } catch {
    return Object.freeze({ kind: 'database_query_unavailable' as const });
  }
  try {
    if (rows.length !== 1) {
      return Object.freeze({ kind: 'catalog_response_invalid' as const });
    }
    const candidate = rows[0];
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      Array.isArray(candidate) ||
      nodeUtilTypes.isProxy(candidate) ||
      Object.getPrototypeOf(candidate) !== Object.prototype
    ) {
      return Object.freeze({ kind: 'catalog_response_invalid' as const });
    }
    const row = candidate as Record<string, unknown>;
    const keys = Object.keys(row).sort();
    const expected = [...COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS].sort();
    if (
      keys.length !== expected.length ||
      !keys.every((key, index) => key === expected[index]) ||
      !expected.every((key) => typeof row[key] === 'boolean')
    ) {
      return Object.freeze({ kind: 'catalog_response_invalid' as const });
    }
    const checks = Object.freeze(
      COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS.filter((key) => row[key] === false),
    );
    return checks.length === 0
      ? Object.freeze({ kind: 'passed' as const })
      : Object.freeze({ kind: 'catalog_checks_rejected' as const, checks });
  } catch {
    return Object.freeze({ kind: 'catalog_response_invalid' as const });
  }
}

export async function assertCompanionDeviceBridgeCatalogPreflight(
  database: CompanionDeviceBridgePostgresQuery,
  executionEnabled = false,
): Promise<void> {
  if (
    (await assessCompanionDeviceBridgeCatalogPreflight(database, executionEnabled)).kind !==
    'passed'
  ) {
    throw new CompanionDeviceBridgePostgresUnavailableError();
  }
}

interface CompanionDeviceBridgePool extends CompanionDeviceBridgePostgresQuery {
  connect(): Promise<{ release(destroy?: boolean): void }>;
  end(): Promise<void>;
  on(event: 'error', listener: (error: Error) => void): void;
  removeListener(event: 'error', listener: (error: Error) => void): void;
}

interface PgModule {
  readonly Pool: new (config: Readonly<Record<string, unknown>>) => CompanionDeviceBridgePool;
}

export interface CompanionDeviceBridgePostgresRuntimeDependencies {
  readonly createPool?: (config: Readonly<Record<string, unknown>>) => CompanionDeviceBridgePool;
  readonly onInitialPreflightFailure?: (
    failure: CompanionDeviceBridgeInitialPreflightFailure,
  ) => void;
}

export interface CompanionDeviceBridgePostgresRuntime {
  readonly state: PostgresCompanionDeviceState;
  readonly database: CompanionDeviceStateDatabase;
  ready(): Promise<boolean>;
  close(): Promise<void>;
}

export async function createCompanionDeviceBridgePostgresRuntime(
  connection: CompanionDeviceBridgeConnectionConfig,
  signerKeyId: string,
  dependencies: CompanionDeviceBridgePostgresRuntimeDependencies = {},
): Promise<CompanionDeviceBridgePostgresRuntime> {
  return createPostgresRuntime(connection, signerKeyId, undefined, false, dependencies);
}

export async function createCompanionExecutionPostgresRuntime(
  connection: CompanionExecutionBridgeConnectionConfig,
  signerKeyId: string,
  executionSignerKeyId: string,
  dependencies: CompanionDeviceBridgePostgresRuntimeDependencies = {},
): Promise<CompanionDeviceBridgePostgresRuntime> {
  return createPostgresRuntime(connection, signerKeyId, executionSignerKeyId, true, dependencies);
}

async function createPostgresRuntime(
  connection: CompanionDeviceBridgeConnectionConfig | CompanionExecutionBridgeConnectionConfig,
  signerKeyId: string,
  executionSignerKeyId: string | undefined,
  executionEnabled: boolean,
  dependencies: CompanionDeviceBridgePostgresRuntimeDependencies,
): Promise<CompanionDeviceBridgePostgresRuntime> {
  const { ca, ...postgresConnection } = connection;
  const poolConfig = Object.freeze({
    ...postgresConnection,
    application_name: executionEnabled
      ? 'fetanagent_companion_execution_bridge'
      : 'fetanagent_companion_device_bridge',
    allowExitOnIdle: false,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    max: 1,
    min: 0,
    query_timeout: 20_000,
    statement_timeout: 15_000,
    ssl: { ca, rejectUnauthorized: true },
  });
  const pool =
    dependencies.createPool?.(poolConfig) ??
    (() => {
      const require = createRequire(import.meta.url);
      const { Pool } = require('pg') as PgModule;
      return new Pool(poolConfig);
    })();
  let closed = false;
  // node-postgres removes an idle client that emits an error. Keep the pool itself usable so its
  // next preflight can open a fresh TLS connection instead of latching this continuous service
  // into a permanent unavailable state. The listener deliberately observes no error details.
  const discardIdleClientError = () => undefined;
  pool.on('error', discardIdleClientError);

  const raw: CompanionDeviceBridgePostgresQuery = {
    query: (sql, values = []) => pool.query(sql, values),
  };
  const reportInitialPreflightFailure = (failure: CompanionDeviceBridgeInitialPreflightFailure) => {
    try {
      dependencies.onInitialPreflightFailure?.(failure);
    } catch {
      // Diagnostics are observational only and can never change the fail-closed runtime outcome.
    }
  };
  const guarded: CompanionDeviceStateDatabase = {
    async query(sql, values) {
      if (closed) throw new CompanionDeviceBridgePostgresUnavailableError();
      try {
        await assertCompanionDeviceBridgeCatalogPreflight(raw, executionEnabled);
        const result = await raw.query(sql, values);
        if (closed) throw new Error();
        return result;
      } catch {
        throw new CompanionDeviceBridgePostgresUnavailableError();
      }
    },
  };

  let connected = false;
  try {
    const client = await pool.connect();
    client.release();
    connected = true;
    const assessment = await assessCompanionDeviceBridgeCatalogPreflight(raw, executionEnabled);
    if (assessment.kind !== 'passed') {
      reportInitialPreflightFailure(assessment);
      throw new Error();
    }
  } catch {
    if (!connected) {
      reportInitialPreflightFailure(
        Object.freeze({ kind: 'database_connection_unavailable' as const }),
      );
    }
    await pool.end().catch(() => undefined);
    pool.removeListener('error', discardIdleClientError);
    throw new CompanionDeviceBridgePostgresUnavailableError();
  }

  const state = new PostgresCompanionDeviceState(guarded, signerKeyId, executionSignerKeyId);
  return Object.freeze({
    state,
    database: guarded,
    async ready() {
      if (closed) return false;
      try {
        await assertCompanionDeviceBridgeCatalogPreflight(raw, executionEnabled);
        return !closed;
      } catch {
        return false;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await pool.end();
      } catch {
        throw new CompanionDeviceBridgePostgresUnavailableError();
      } finally {
        pool.removeListener('error', discardIdleClientError);
      }
    },
  });
}
