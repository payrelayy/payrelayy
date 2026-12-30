import { constants } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE,
  COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE,
  COMPANION_DEVICE_BRIDGE_EXECUTION_SIGNER_PRIVATE_KEY_FILE,
  COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE,
  COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE,
  COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE,
  COMPANION_ROUTINE_DEPOSIT_DATABASE_URL_FILE,
  loadCompanionDeviceBridgeConfig,
  redactedCompanionDeviceBridgeConfigForLog,
  type CompanionDeviceBridgeGuardedFileStat,
} from './config.js';

const directDatabaseUrl =
  'postgresql://fetanagent_companion_device_bridge_runtime:synthetic-password-123456@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full';
const databaseUrl =
  'postgresql://fetanagent_companion_device_bridge_runtime.xzztugbgtulptnbpoelr:synthetic-password-123456@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=verify-full';
const executionDatabaseUrl =
  'postgresql://fetanagent_companion_execution_bridge_runtime:synthetic-execution-password-123456@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full';
const executionPoolerDatabaseUrl = executionDatabaseUrl
  .replace(
    'fetanagent_companion_execution_bridge_runtime:',
    'fetanagent_companion_execution_bridge_runtime.xzztugbgtulptnbpoelr:',
  )
  .replace('db.xzztugbgtulptnbpoelr.supabase.co', 'aws-0-eu-west-1.pooler.supabase.com');
const routineDatabaseUrl =
  'postgresql://fetanagent_routine_deposit_broker_runtime:synthetic-routine-password-123456@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full';
const productionDatabaseUrl = databaseUrl;
const productionDirectDatabaseUrl = directDatabaseUrl;
const ca = `-----BEGIN CERTIFICATE-----\n${'A'.repeat(64)}\n-----END CERTIFICATE-----\n`;
const paddedCa = '-----BEGIN CERTIFICATE-----\nAQ==\n-----END CERTIFICATE-----\n';
const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = Buffer.from(keyPair.privateKey.export({ format: 'der', type: 'pkcs8' }));
const publicKey = Buffer.from(keyPair.publicKey.export({ format: 'der', type: 'spki' }));
const publicKeyDigest = `sha256:${createHash('sha256').update(publicKey).digest('hex')}`;
const executionKeyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const executionPrivateKey = Buffer.from(
  executionKeyPair.privateKey.export({ format: 'der', type: 'pkcs8' }),
);
const executionPublicKey = Buffer.from(
  executionKeyPair.publicKey.export({ format: 'der', type: 'spki' }),
);
const executionPublicKeyDigest = `sha256:${createHash('sha256').update(executionPublicKey).digest('hex')}`;
const manifest = JSON.stringify({
  contractVersion: 2,
  deploymentTarget: 'production',
  pairingAllowed: true,
  exactFiveReadOnlyLookupAllowed: true,
  financialActionAllowed: false,
  moneyMovementAllowed: false,
  serverSignerId: '11111111-1111-4111-8111-111111111111',
  serverSignerKeyId: 'companion-server-production-v1',
  serverSignerPublicKeySpkiSha256: publicKeyDigest,
});

const enabledEnvironment: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  FINANCIAL_ACTIONS_MODE: 'dry_run',
  INTERNAL_COMPANION_DEVICE_BRIDGE_ENABLED: 'true',
  COMPANION_DEVICE_BRIDGE_NO_MONEY_READ_ONLY_LOOKUP_ENABLED: 'true',
  COMPANION_DEVICE_BRIDGE_DEPLOYMENT_TARGET: 'production',
  COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE,
  COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE,
  COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE,
  NODE_EXTRA_CA_CERTS: COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE,
};

const productionEnvironment = {
  ...enabledEnvironment,
  COMPANION_DEVICE_BRIDGE_DEPLOYMENT_TARGET: 'production',
};
const productionManifest = manifest;
const executionManifest = JSON.stringify({
  contractVersion: 3,
  deploymentTarget: 'production',
  pairingAllowed: true,
  exactFiveReadOnlyLookupAllowed: true,
  executionTransportAllowed: true,
  serverProviderActionAllowed: false,
  serverMoneyMovementAllowed: false,
  serverSignerId: '11111111-1111-4111-8111-111111111111',
  serverSignerKeyId: 'companion-server-production-v1',
  serverSignerPublicKeySpkiSha256: publicKeyDigest,
  executionSignerKeyId: 'companion-execution-production-v1',
  executionSignerPublicKeySpki: executionPublicKey.toString('base64url'),
  executionSignerPublicKeySpkiSha256: executionPublicKeyDigest,
});
const executionEnvironment: NodeJS.ProcessEnv = {
  ...enabledEnvironment,
  INTERNAL_COMPANION_EXECUTION_V2_ENABLED: 'true',
  COMPANION_DEVICE_BRIDGE_EXECUTION_SIGNER_PRIVATE_KEY_FILE,
  COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE,
};
const routineEnvironment: NodeJS.ProcessEnv = {
  ...enabledEnvironment,
  INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED: 'true',
  COMPANION_DEVICE_BRIDGE_EXECUTION_SIGNER_PRIVATE_KEY_FILE,
  COMPANION_ROUTINE_DEPOSIT_DATABASE_URL_FILE,
};

function executionFiles(runtimeManifest = executionManifest, key = executionPrivateKey) {
  return {
    [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
    [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: runtimeManifest,
    [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
    [COMPANION_DEVICE_BRIDGE_EXECUTION_SIGNER_PRIVATE_KEY_FILE]: key,
    [COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE]: executionDatabaseUrl,
    [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
  };
}

function routineFiles(url = routineDatabaseUrl) {
  return {
    [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
    [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: executionManifest,
    [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
    [COMPANION_DEVICE_BRIDGE_EXECUTION_SIGNER_PRIVATE_KEY_FILE]: executionPrivateKey,
    [COMPANION_ROUTINE_DEPOSIT_DATABASE_URL_FILE]: url,
    [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
  };
}

function productionFiles(url = productionDatabaseUrl, runtimeManifest = productionManifest) {
  return {
    [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: url,
    [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: runtimeManifest,
    [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
    [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
  };
}

interface FileOverrides {
  readonly before?: Partial<CompanionDeviceBridgeGuardedFileStat>;
  readonly opened?: Partial<CompanionDeviceBridgeGuardedFileStat>;
  readonly after?: Partial<CompanionDeviceBridgeGuardedFileStat>;
  readonly realpath?: string;
}

function guardedDependencies(
  values: Readonly<Record<string, string | Buffer>> = {
    [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
    [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
    [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
    [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
  },
  target?: string,
  overrides: FileOverrides = {},
  effectiveUserId = 10_001,
) {
  const bytesFor = (path: string): Buffer => {
    const value = values[path];
    if (value === undefined) throw new Error('missing synthetic file');
    return Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'utf8');
  };
  const statFor = (
    path: string,
    override: Partial<CompanionDeviceBridgeGuardedFileStat> = {},
  ): CompanionDeviceBridgeGuardedFileStat => {
    const bytes = bytesFor(path);
    const publicConfig =
      path === COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE ||
      path === COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE;
    const result = {
      dev: 7,
      ino: path.length,
      mode: publicConfig ? 0o100444 : 0o100400,
      mtimeMs: 1_700_000_000_000,
      size: bytes.byteLength,
      uid: 0,
      isFile: () => true,
      isSymbolicLink: () => false,
      ...override,
    };
    bytes.fill(0);
    return result;
  };
  const returnedBuffers: Buffer[] = [];
  const fileSystem = {
    lstat: vi.fn((path: string) => statFor(path, path === target ? overrides.before : {})),
    realpath: vi.fn((path: string) =>
      path === target && overrides.realpath !== undefined ? overrides.realpath : path,
    ),
    open: vi.fn((path: string, _flags: number) => {
      let stats = 0;
      return {
        close: vi.fn(),
        read: vi.fn(() => {
          const bytes = bytesFor(path);
          returnedBuffers.push(bytes);
          return bytes;
        }),
        stat: vi.fn(() => {
          stats += 1;
          return statFor(
            path,
            path === target ? (stats === 1 ? overrides.opened : overrides.after) : {},
          );
        }),
      };
    }),
  };
  return { effectiveUserId, fileSystem, platform: 'linux' as const, returnedBuffers };
}

describe('companion device bridge configuration', () => {
  it('is disabled by default without reading a file', () => {
    const dependencies = guardedDependencies();
    expect(loadCompanionDeviceBridgeConfig({}, dependencies)).toEqual({ enabled: false });
    expect(dependencies.fileSystem.open).not.toHaveBeenCalled();
  });

  it('loads only fixed guarded files and derives the public signer from a canonical P-256 key', async () => {
    const dependencies = guardedDependencies();
    const config = loadCompanionDeviceBridgeConfig(enabledEnvironment, dependencies);
    expect(config.enabled).toBe(true);
    if (!config.enabled) throw new Error('expected enabled config');
    expect(config.connection).toMatchObject({
      database: 'postgres',
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      password: 'synthetic-password-123456',
      port: 5432,
      user: 'fetanagent_companion_device_bridge_runtime.xzztugbgtulptnbpoelr',
      ca,
    });
    expect(config.serverSignerId).toBe('11111111-1111-4111-8111-111111111111');
    expect(config.signer.keyId).toBe('companion-server-production-v1');
    expect(Buffer.from(config.signer.publicKeySpkiDer)).toEqual(publicKey);
    const transcript = Buffer.from('bounded-companion-pairing-transcript', 'utf8');
    const signature = await config.signer.signP1363(transcript);
    expect(Buffer.from(signature, 'base64url')).toHaveLength(64);
    expect(
      verify(
        'sha256',
        transcript,
        {
          key: keyPair.publicKey,
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);

    expect(dependencies.fileSystem.lstat).toHaveBeenCalledTimes(4);
    for (const path of [
      COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE,
      COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE,
      COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE,
      COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE,
    ]) {
      expect(dependencies.fileSystem.open).toHaveBeenCalledWith(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
    }
    expect(dependencies.returnedBuffers).toHaveLength(4);
    expect(dependencies.returnedBuffers.every((bytes) => bytes.every((value) => value === 0))).toBe(
      true,
    );
  });

  it('also accepts only the exact production direct route and bare runtime role', () => {
    const config = loadCompanionDeviceBridgeConfig(
      enabledEnvironment,
      guardedDependencies({
        [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: directDatabaseUrl,
        [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
        [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
        [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
      }),
    );
    expect(config).toMatchObject({
      enabled: true,
      connection: {
        host: 'db.xzztugbgtulptnbpoelr.supabase.co',
        user: 'fetanagent_companion_device_bridge_runtime',
      },
    });
  });

  it('loads a separately pinned execution signer only behind the v3 transport gate', async () => {
    const dependencies = guardedDependencies(executionFiles());
    const config = loadCompanionDeviceBridgeConfig(executionEnvironment, dependencies);
    expect(config.enabled).toBe(true);
    if (!config.enabled || !config.execution.enabled) throw new Error('expected execution config');
    expect(config.signer.keyId).toBe('companion-server-production-v1');
    expect(config.execution.signer.keyId).toBe('companion-execution-production-v1');
    expect(config.execution.connection).toMatchObject({
      host: 'db.xzztugbgtulptnbpoelr.supabase.co',
      user: 'fetanagent_companion_execution_bridge_runtime',
      ca,
    });
    expect(Buffer.from(config.execution.signer.publicKeySpkiDer)).toEqual(executionPublicKey);
    expect(Buffer.from(config.execution.signer.publicKeySpkiDer)).not.toEqual(publicKey);
    const transcript = Buffer.from('execution-trust-root-check', 'utf8');
    const signature = await config.execution.signer.signP1363(transcript);
    expect(
      verify(
        'sha256',
        transcript,
        { key: executionKeyPair.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
    expect(dependencies.fileSystem.lstat).toHaveBeenCalledTimes(6);
    expect(redactedCompanionDeviceBridgeConfigForLog(config)).toMatchObject({
      executionTransportConfigured: true,
      executionSignerConfigured: true,
      financialActionAllowed: false,
      moneyMovementAllowed: false,
    });
  });

  it('accepts only the exact session-pooler route for the dedicated execution login', () => {
    const config = loadCompanionDeviceBridgeConfig(
      executionEnvironment,
      guardedDependencies({
        ...executionFiles(),
        [COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE]: executionPoolerDatabaseUrl,
      }),
    );
    if (!config.enabled || !config.execution.enabled) throw new Error('expected execution config');
    expect(config.execution.connection).toMatchObject({
      host: 'aws-0-eu-west-1.pooler.supabase.com',
      user: 'fetanagent_companion_execution_bridge_runtime.xzztugbgtulptnbpoelr',
    });
  });

  it('loads a separately credentialed routine broker behind its own gate', async () => {
    const dependencies = guardedDependencies(routineFiles());
    const config = loadCompanionDeviceBridgeConfig(routineEnvironment, dependencies);
    if (!config.enabled || !config.routine.enabled) throw new Error('expected routine config');
    expect(config.routine.idleProbeEnabled).toBe(false);
    expect(config.execution.enabled).toBe(false);
    expect(config.routine.connection).toMatchObject({
      host: 'db.xzztugbgtulptnbpoelr.supabase.co',
      user: 'fetanagent_routine_deposit_broker_runtime',
      ca,
    });
    expect(config.routine.signer.keyId).toBe('companion-execution-production-v1');
    const probeConfig = loadCompanionDeviceBridgeConfig(
      { ...routineEnvironment, INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED: 'true' },
      guardedDependencies(routineFiles()),
    );
    if (!probeConfig.enabled || !probeConfig.routine.enabled)
      throw new Error('expected routine config');
    expect(probeConfig.routine.idleProbeEnabled).toBe(true);
    const transcript = Buffer.from('routine-deposit-trust-root-check', 'utf8');
    const signature = await config.routine.signer.signP1363(transcript);
    expect(
      verify(
        'sha256',
        transcript,
        { key: executionKeyPair.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
    expect(dependencies.fileSystem.lstat).toHaveBeenCalledTimes(6);
    expect(redactedCompanionDeviceBridgeConfigForLog(config)).toMatchObject({
      executionTransportConfigured: false,
      executionSignerConfigured: true,
      routineDepositTransportConfigured: true,
      financialActionAllowed: false,
      moneyMovementAllowed: false,
    });
  });

  it('rejects enabling the one-job pilot and routine deposit transports together', () => {
    const dependencies = guardedDependencies({});
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        {
          ...executionEnvironment,
          INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED: 'true',
          COMPANION_ROUTINE_DEPOSIT_DATABASE_URL_FILE,
        },
        dependencies,
      ),
    ).toThrow('configuration is unavailable');
    expect(dependencies.fileSystem.open).not.toHaveBeenCalled();
  });

  it('rejects a routine broker that reuses the baseline database password', () => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        routineEnvironment,
        guardedDependencies(
          routineFiles(
            routineDatabaseUrl.replace(
              'synthetic-routine-password-123456',
              'synthetic-password-123456',
            ),
          ),
        ),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([
    ['baseline runtime identity', databaseUrl],
    ['baseline direct identity', directDatabaseUrl],
    [
      'execution identity on a session pooler',
      executionDatabaseUrl.replace(
        'db.xzztugbgtulptnbpoelr.supabase.co',
        'aws-0-eu-west-1.pooler.supabase.com',
      ),
    ],
    ['wrong TLS', executionDatabaseUrl.replace('verify-full', 'require')],
    ['extra connection parameter', `${executionDatabaseUrl}&application_name=other`],
    [
      'reused baseline password',
      executionDatabaseUrl.replace(
        'synthetic-execution-password-123456',
        'synthetic-password-123456',
      ),
    ],
  ])('rejects execution database URL with %s', (_name, url) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        executionEnvironment,
        guardedDependencies({
          ...executionFiles(),
          [COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE]: url,
        }),
      ),
    ).toThrow('configuration is unavailable');
  });

  it('requires the dedicated guarded execution database file only behind the execution gate', () => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        executionEnvironment,
        guardedDependencies({
          ...executionFiles(),
          [COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE]: '',
        }),
      ),
    ).toThrow('configuration is unavailable');
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        {
          ...enabledEnvironment,
          COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE,
        },
        guardedDependencies(),
      ),
    ).toThrow('configuration is unavailable');
  });

  it('rejects a writable execution database secret without reporting its contents', () => {
    const dependencies = guardedDependencies(
      executionFiles(),
      COMPANION_DEVICE_BRIDGE_EXECUTION_DATABASE_URL_FILE,
      { before: { mode: 0o100600 } },
    );
    expect(() => loadCompanionDeviceBridgeConfig(executionEnvironment, dependencies)).toThrow(
      'configuration is unavailable',
    );
  });

  it.each([
    ['v2 manifest behind the execution gate', manifest, executionPrivateKey],
    ['v3 manifest without the execution gate', executionManifest, executionPrivateKey],
    [
      'reused no-money private key',
      executionManifest
        .replace('companion-execution-production-v1', 'companion-server-production-v1')
        .replace(executionPublicKey.toString('base64url'), publicKey.toString('base64url'))
        .replace(executionPublicKeyDigest, publicKeyDigest),
      privateKey,
    ],
    ['execution manifest/key mismatch', executionManifest, privateKey],
  ])('rejects %s', (_name, runtimeManifest, key) => {
    const environment =
      runtimeManifest === executionManifest && _name === 'v3 manifest without the execution gate'
        ? enabledEnvironment
        : executionEnvironment;
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        environment,
        guardedDependencies(executionFiles(runtimeManifest, key)),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([
    ['non-production', { NODE_ENV: 'test' }],
    ['live financial mode', { FINANCIAL_ACTIONS_MODE: 'live' }],
    [
      'missing no-money lookup gate',
      { COMPANION_DEVICE_BRIDGE_NO_MONEY_READ_ONLY_LOOKUP_ENABLED: 'false' },
    ],
    ['retired staging target', { COMPANION_DEVICE_BRIDGE_DEPLOYMENT_TARGET: 'staging' }],
    ['unknown target', { COMPANION_DEVICE_BRIDGE_DEPLOYMENT_TARGET: 'preview' }],
    ['wrong CA path', { NODE_EXTRA_CA_CERTS: '/tmp/ca' }],
    ['wrong database file', { COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE: '/tmp/database' }],
    ['wrong signer file', { COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE: '/tmp/key' }],
    ['wrong manifest file', { COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE: '/tmp/manifest' }],
  ])('rejects enabled runtime with %s', (_name, override) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        { ...enabledEnvironment, ...(override as NodeJS.ProcessEnv) },
        guardedDependencies(),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([productionDatabaseUrl, productionDirectDatabaseUrl])(
    'loads a production-bound bridge from the exact production route %s',
    (url) => {
      const dependencies = guardedDependencies(productionFiles(url));
      const config = loadCompanionDeviceBridgeConfig(productionEnvironment, dependencies);
      expect(config).toMatchObject({
        enabled: true,
        deploymentTarget: 'production',
        projectReference: 'xzztugbgtulptnbpoelr',
        signer: { keyId: 'companion-server-production-v1' },
      });
      expect(redactedCompanionDeviceBridgeConfigForLog(config)).toMatchObject({
        deploymentTarget: 'production',
        pairingAllowed: true,
        exactFiveReadOnlyLookupAllowed: true,
        financialActionAllowed: false,
        moneyMovementAllowed: false,
      });
      expect(
        dependencies.returnedBuffers.every((bytes) => bytes.every((value) => value === 0)),
      ).toBe(true);
    },
  );

  it('loads a separately trusted production v2 signer without financial authority', () => {
    const runtimeManifest = productionManifest.replace(
      'companion-server-production-v1',
      'companion-server-production-v2',
    );
    const config = loadCompanionDeviceBridgeConfig(
      productionEnvironment,
      guardedDependencies(productionFiles(productionDatabaseUrl, runtimeManifest)),
    );
    expect(config).toMatchObject({
      enabled: true,
      signer: { keyId: 'companion-server-production-v2' },
    });
    expect(redactedCompanionDeviceBridgeConfigForLog(config)).toMatchObject({
      financialActionAllowed: false,
      moneyMovementAllowed: false,
    });
  });

  it.each([
    [
      'foreign session route',
      databaseUrl.replace('xzztugbgtulptnbpoelr', 'aaaaaaaaaaaaaaaaaaaa'),
      productionManifest,
    ],
    [
      'foreign direct route',
      directDatabaseUrl.replace('xzztugbgtulptnbpoelr', 'aaaaaaaaaaaaaaaaaaaa'),
      productionManifest,
    ],
    [
      'foreign pooler login',
      productionDatabaseUrl.replace('xzztugbgtulptnbpoelr', 'aaaaaaaaaaaaaaaaaaaa'),
      productionManifest,
    ],
    ['staging pooler host', productionDatabaseUrl.replace('aws-0-', 'aws-1-'), productionManifest],
    ['transaction pooling', productionDatabaseUrl.replace(':5432/', ':6543/'), productionManifest],
    ['unverified TLS', productionDatabaseUrl.replace('verify-full', 'require'), productionManifest],
    [
      'retired staging manifest',
      productionDatabaseUrl,
      manifest.replace('"deploymentTarget":"production"', '"deploymentTarget":"staging"'),
    ],
    [
      'foreign signer identity',
      productionDatabaseUrl,
      productionManifest.replace('companion-server-production-v1', 'foreign-signer-v1'),
    ],
    [
      'financial authority',
      productionDatabaseUrl,
      productionManifest.replace('"financialActionAllowed":false', '"financialActionAllowed":true'),
    ],
    [
      'money movement',
      productionDatabaseUrl,
      productionManifest.replace('"moneyMovementAllowed":false', '"moneyMovementAllowed":true'),
    ],
  ])('rejects production with %s', (_name, url, runtimeManifest) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        productionEnvironment,
        guardedDependencies(productionFiles(url, runtimeManifest)),
      ),
    ).toThrow('configuration is unavailable');
  });

  it('rejects production files under a retired staging target', () => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        { ...enabledEnvironment, COMPANION_DEVICE_BRIDGE_DEPLOYMENT_TARGET: 'staging' },
        guardedDependencies(productionFiles()),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([
    'DATABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'COMPANION_DEVICE_BRIDGE_DATABASE_URL',
    'COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY',
    'OWNER_CONTROL_DATABASE_URL_FILE',
    'KEMERBET_EXECUTOR_DATABASE_URL_FILE',
  ])('rejects broader or inline secret %s', (name) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        { ...enabledEnvironment, [name]: 'must-not-enter-this-runtime' },
        guardedDependencies(),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([
    ['wrong role', databaseUrl.replace('fetanagent_companion_device_bridge_runtime', 'postgres')],
    ['wrong host', databaseUrl.replace('aws-0-eu-west-1.pooler.supabase.com', 'localhost')],
    [
      'bare role on the session pooler',
      databaseUrl.replace(
        'fetanagent_companion_device_bridge_runtime.xzztugbgtulptnbpoelr',
        'fetanagent_companion_device_bridge_runtime',
      ),
    ],
    [
      'project-suffixed role on the direct route',
      directDatabaseUrl.replace(
        'fetanagent_companion_device_bridge_runtime:',
        'fetanagent_companion_device_bridge_runtime.xzztugbgtulptnbpoelr:',
      ),
    ],
    ['transaction pooler port', databaseUrl.replace(':5432/', ':6543/')],
    ['wrong TLS', databaseUrl.replace('verify-full', 'require')],
    ['extra query', `${databaseUrl}&application_name=other`],
    ['short password', databaseUrl.replace('synthetic-password-123456', 'short')],
    ['newline', `${databaseUrl}\n`],
  ])('rejects database URL with %s', (_name, value) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        enabledEnvironment,
        guardedDependencies({
          [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: value,
          [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
          [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
          [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
        }),
      ),
    ).toThrow('configuration is unavailable');
  });

  it.each([
    ['standard Base64 padding', paddedCa],
    ['no terminal newline', paddedCa.slice(0, -1)],
    ['an exact certificate chain', `${ca}${paddedCa}`],
  ])('accepts canonical CA PEM with %s', (_name, value) => {
    const config = loadCompanionDeviceBridgeConfig(
      enabledEnvironment,
      guardedDependencies({
        [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
        [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
        [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
        [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: value,
      }),
    );
    expect(config.enabled).toBe(true);
    if (!config.enabled) throw new Error('expected enabled config');
    expect(config.connection.ca).toBe(value);
  });

  it.each([
    ['noncanonical padding', paddedCa.replace('AQ==', 'AQ=')],
    ['a carriage return', paddedCa.replaceAll('\n', '\r\n')],
    ['a blank chain separator', `${ca}\n${paddedCa}`],
    ['trailing text', `${paddedCa}unexpected`],
  ])('rejects CA PEM with %s', (_name, value) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        enabledEnvironment,
        guardedDependencies({
          [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
          [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
          [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: privateKey,
          [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: value,
        }),
      ),
    ).toThrow('configuration is unavailable');
  });

  it('rejects a private key that does not match the public manifest digest', () => {
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const otherKey = Buffer.from(other.privateKey.export({ format: 'der', type: 'pkcs8' }));
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        enabledEnvironment,
        guardedDependencies({
          [COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE]: databaseUrl,
          [COMPANION_DEVICE_BRIDGE_RUNTIME_MANIFEST_FILE]: manifest,
          [COMPANION_DEVICE_BRIDGE_SIGNER_PRIVATE_KEY_FILE]: otherKey,
          [COMPANION_DEVICE_BRIDGE_SUPABASE_CA_FILE]: ca,
        }),
      ),
    ).toThrow('configuration is unavailable');
    otherKey.fill(0);
  });

  it.each([
    ['symbolic link', { before: { isSymbolicLink: () => true } }],
    ['writable secret', { before: { mode: 0o100600 } }],
    ['foreign owner', { before: { uid: 20_002 } }],
    ['path substitution', { realpath: '/tmp/substitution' }],
    ['inode swap', { opened: { ino: 999 } }],
    ['size change', { after: { size: 1 } }],
  ])('rejects guarded-file %s', (_name, overrides) => {
    expect(() =>
      loadCompanionDeviceBridgeConfig(
        enabledEnvironment,
        guardedDependencies(
          undefined,
          COMPANION_DEVICE_BRIDGE_DATABASE_URL_FILE,
          overrides as FileOverrides,
        ),
      ),
    ).toThrow('configuration is unavailable');
  });

  it('projects zero secrets and contains no calendar shutdown', async () => {
    const config = loadCompanionDeviceBridgeConfig(enabledEnvironment, guardedDependencies());
    const projection = redactedCompanionDeviceBridgeConfigForLog(config);
    expect(projection).toEqual({
      enabled: true,
      deploymentTarget: 'production',
      connectionConfigured: true,
      signerConfigured: true,
      executionTransportConfigured: false,
      executionSignerConfigured: false,
      routineDepositTransportConfigured: false,
      pairingAllowed: true,
      exactFiveReadOnlyLookupAllowed: true,
      financialActionAllowed: false,
      moneyMovementAllowed: false,
    });
    expect(JSON.stringify(projection)).not.toContain('synthetic-password');
    expect(JSON.stringify(projection)).not.toContain('companion-server-production-v1');
    const source = await readFile(new URL('./config.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/shutdownAt|stopAt|2026-09-04/u);
  });
});
