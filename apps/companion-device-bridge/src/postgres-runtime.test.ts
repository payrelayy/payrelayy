import { describe, expect, it, vi } from 'vitest';

import type {
  CompanionDeviceBridgeConnectionConfig,
  CompanionExecutionBridgeConnectionConfig,
} from './config.js';
import { RELEASE_COMPANION_PAIRING_SQL } from './postgres-state.js';
import {
  COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL,
  COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS,
  CompanionDeviceBridgePostgresUnavailableError,
  assertCompanionDeviceBridgeCatalogPreflight,
  createCompanionDeviceBridgePostgresRuntime,
  createCompanionExecutionPostgresRuntime,
} from './postgres-runtime.js';

const connection: CompanionDeviceBridgeConnectionConfig = {
  ca: `-----BEGIN CERTIFICATE-----\n${'A'.repeat(64)}\n-----END CERTIFICATE-----\n`,
  database: 'postgres',
  host: 'db.xzztugbgtulptnbpoelr.supabase.co',
  password: 'synthetic-password-123456',
  port: 5432,
  user: 'fetanagent_companion_device_bridge_runtime',
};
const executionConnection: CompanionExecutionBridgeConnectionConfig = {
  ...connection,
  host: 'db.xzztugbgtulptnbpoelr.supabase.co',
  user: 'fetanagent_companion_execution_bridge_runtime',
};

function passingPreflight() {
  return Object.fromEntries(COMPANION_DEVICE_BRIDGE_PREFLIGHT_KEYS.map((key) => [key, true]));
}

function fakePool(options: { readonly badPreflight?: boolean } = {}) {
  let errorListener: ((error: Error) => void) | undefined;
  let failNextQuery = false;
  const release = vi.fn();
  const query = vi.fn(async (sql: string, values: readonly string[] = []) => {
    if (failNextQuery) {
      failNextQuery = false;
      throw new Error('transient connection failure');
    }
    if (
      sql === COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL ||
      sql === COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL
    ) {
      const row = passingPreflight();
      if (options.badPreflight) row.runtime_login_is_safe = false;
      return { rows: [row] };
    }
    if (sql === RELEASE_COMPANION_PAIRING_SQL) {
      expect(values).toEqual([`sha256:${'a'.repeat(64)}`]);
      return { rows: [{ released: true }] };
    }
    throw new Error('unexpected query');
  });
  const pool = {
    connect: vi.fn(async () => ({ release })),
    end: vi.fn(async () => undefined),
    on: vi.fn((_event: 'error', listener: (error: Error) => void) => {
      errorListener = listener;
    }),
    query,
    removeListener: vi.fn(),
  };
  return {
    pool,
    release,
    query,
    emitError: () => errorListener?.(new Error('connection lost')),
    failNextQuery: () => {
      failNextQuery = true;
    },
  };
}

describe('companion device bridge PostgreSQL runtime', () => {
  it('uses one verify-full connection and rechecks the exact function-only catalog boundary', async () => {
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      'array_agg(namespace.nspname::text order by namespace.nspname)',
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).not.toContain(
      'array_agg(namespace.nspname order by namespace.nspname)',
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain('defaults.defaclnamespace = 0');
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).not.toContain(
      'namespace.oid = defaults.defaclnamespace',
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain('count(*) in (14, 15)');
    for (const functionName of [
      'claim_telegram_player_validation_assignment',
      'probe_telegram_player_validation_idle_v2',
      'complete_telegram_player_validation_assignment',
      'release_telegram_player_validation_assignment',
      'accept_and_finalize_telegram_player_validation_result',
      'confirm_superseded_telegram_player_validation_result',
    ]) {
      expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
        `pg_catalog.to_regprocedure('app.${functionName}`,
      );
      expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).not.toContain(
        `pg_catalog.to_regprocedure('app.${functionName}`,
      );
    }
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).not.toContain(
      "pg_catalog.to_regprocedure('app.finalize_telegram_player_validation",
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).not.toContain(
      "pg_catalog.to_regprocedure('app.accept_telegram_player_validation_result",
    );
    const fake = fakePool();
    let observedConfig: Readonly<Record<string, unknown>> | undefined;
    const runtime = await createCompanionDeviceBridgePostgresRuntime(
      connection,
      'companion-server-production-v1',
      {
        createPool: (config) => {
          observedConfig = config;
          return fake.pool;
        },
      },
    );
    expect(observedConfig).toMatchObject({
      application_name: 'fetanagent_companion_device_bridge',
      idleTimeoutMillis: 30_000,
      max: 1,
      min: 0,
      user: 'fetanagent_companion_device_bridge_runtime',
      ssl: { ca: connection.ca, rejectUnauthorized: true },
    });
    expect(observedConfig).not.toHaveProperty('connectionString');
    expect(fake.release).toHaveBeenCalledTimes(1);
    await runtime.state.releasePairing(`sha256:${'a'.repeat(64)}`);
    expect(fake.query.mock.calls.map(([sql]) => sql)).toEqual([
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      RELEASE_COMPANION_PAIRING_SQL,
    ]);
    await expect(runtime.ready()).resolves.toBe(true);
    await runtime.close();
    expect(fake.pool.end).toHaveBeenCalledTimes(1);
    await expect(runtime.ready()).resolves.toBe(false);
  });

  it('requires exactly seven execution procedures on the separate execution login', async () => {
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      'fetanagent_companion_execution_bridge',
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      'execution_group_membership_is_dormant_or_exact',
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      'execution_group_has_no_upstream_membership',
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).toContain('count(*) = 7');
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).toContain(
      "role.rolvaliduntil <= pg_catalog.clock_timestamp() + interval '2 hours'",
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      "role.rolvaliduntil = 'infinity'::timestamptz",
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).toContain(
      "current_user = 'fetanagent_companion_execution_bridge_runtime'",
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      "pg_catalog.to_regprocedure('app.claim_agent_platform_companion_pairing",
    );
    for (const functionName of [
      'claim_agent_platform_companion_pairing',
      'complete_agent_platform_companion_pairing',
      'release_agent_platform_companion_pairing',
      'claim_agent_platform_companion_lookup_assignment',
      'complete_agent_platform_companion_lookup_assignment',
      'release_agent_platform_companion_lookup_assignment',
      'accept_agent_platform_companion_lookup_result',
    ]) {
      expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).not.toContain(
        `pg_catalog.to_regprocedure('app.${functionName}`,
      );
    }
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).toContain(
      "where member.rolname = 'fetanagent_companion_execution_bridge_runtime'",
    );
    expect(COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL).not.toContain(
      "where member.rolname = 'fetanagent_companion_device_bridge_runtime'\n            and membership.inherit_option\n            and not membership.set_option\n            and not membership.admin_option\n        ) <= 1",
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.claim_agent_platform_companion_execution_assignment',
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).toContain(
      'table(claim_state text, claim_material jsonb, signed_enrollment jsonb, signed_assignment jsonb, player_id text, signed_authority jsonb, signed_result jsonb)',
    );
    expect(COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      'table(claim_state text, enrollment_body jsonb, assignment_body jsonb',
    );

    const fake = fakePool();
    let observedConfig: Readonly<Record<string, unknown>> | undefined;
    const runtime = await createCompanionExecutionPostgresRuntime(
      executionConnection,
      'companion-server-production-v1',
      'companion_execution_signer_2026_01',
      {
        createPool: (config) => {
          observedConfig = config;
          return fake.pool;
        },
      },
    );
    expect(observedConfig).toMatchObject({
      application_name: 'fetanagent_companion_execution_bridge',
      max: 1,
      user: 'fetanagent_companion_execution_bridge_runtime',
    });
    expect(fake.query.mock.calls.map(([sql]) => sql)).toEqual([
      COMPANION_DEVICE_BRIDGE_EXECUTION_CATALOG_PREFLIGHT_SQL,
    ]);
    await runtime.close();
  });

  it('fails startup closed when any catalog assertion is false', async () => {
    const fake = fakePool({ badPreflight: true });
    const failures: unknown[] = [];
    await expect(
      createCompanionDeviceBridgePostgresRuntime(connection, 'companion-server-production-v1', {
        createPool: () => fake.pool,
        onInitialPreflightFailure: (failure) => failures.push(failure),
      }),
    ).rejects.toThrow(CompanionDeviceBridgePostgresUnavailableError);
    expect(failures).toEqual([
      { kind: 'catalog_checks_rejected', checks: ['runtime_login_is_safe'] },
    ]);
    expect(fake.pool.end).toHaveBeenCalledTimes(1);
  });

  it('reports only fixed safe classifications for connection, query, and response failures', async () => {
    const cases = [
      {
        expected: { kind: 'database_connection_unavailable' },
        pool: {
          ...fakePool().pool,
          connect: vi.fn(async () => Promise.reject(new Error('secret'))),
        },
      },
      {
        expected: { kind: 'database_query_unavailable' },
        pool: { ...fakePool().pool, query: vi.fn(async () => Promise.reject(new Error('secret'))) },
      },
      {
        expected: { kind: 'catalog_response_invalid' },
        pool: { ...fakePool().pool, query: vi.fn(async () => ({ rows: [] })) },
      },
    ] as const;
    for (const testCase of cases) {
      const failures: unknown[] = [];
      await expect(
        createCompanionDeviceBridgePostgresRuntime(connection, 'companion-server-production-v1', {
          createPool: () => testCase.pool,
          onInitialPreflightFailure: (failure) => failures.push(failure),
        }),
      ).rejects.toThrow(CompanionDeviceBridgePostgresUnavailableError);
      expect(failures).toEqual([testCase.expected]);
      expect(JSON.stringify(failures)).not.toContain('secret');
    }
  });

  it('rejects malformed, extra, or proxied preflight rows', async () => {
    for (const row of [
      { ...passingPreflight(), unexpected: true },
      { ...passingPreflight(), runtime_login_identity_allowed: 'true' },
      new Proxy(passingPreflight(), {}),
      Object.defineProperty(passingPreflight(), 'runtime_login_identity_allowed', {
        enumerable: true,
        get: () => {
          throw new Error('untrusted accessor detail');
        },
      }),
    ]) {
      await expect(
        assertCompanionDeviceBridgeCatalogPreflight({
          query: async () => ({ rows: [row] }),
        }),
      ).rejects.toThrow(CompanionDeviceBridgePostgresUnavailableError);
    }
  });

  it('reconnects safely after an idle client error without logging its detail', async () => {
    const fake = fakePool();
    const runtime = await createCompanionDeviceBridgePostgresRuntime(
      connection,
      'companion-server-production-v1',
      { createPool: () => fake.pool },
    );
    fake.emitError();
    await expect(runtime.ready()).resolves.toBe(true);
    fake.failNextQuery();
    await expect(runtime.ready()).resolves.toBe(false);
    await expect(runtime.state.releasePairing(`sha256:${'a'.repeat(64)}`)).resolves.toBeUndefined();
    expect(fake.query.mock.calls.map(([sql]) => sql)).toEqual([
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
      RELEASE_COMPANION_PAIRING_SQL,
    ]);
    await runtime.close();
  });
});
