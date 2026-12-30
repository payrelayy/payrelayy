import { describe, expect, it } from 'vitest';

import {
  BETA_ADMISSION_DATABASE_DIRECT_HOST,
  BETA_ADMISSION_DATABASE_SESSION_POOLER_HOST,
  BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST,
  BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST,
  loadBetaAdmissionConfig,
  FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE,
  redactedBetaAdmissionConfigForLog,
} from './beta-admission.js';

const directDatabaseUrl = `postgresql://fetanagent_beta_admission_runtime:db-password@${BETA_ADMISSION_DATABASE_DIRECT_HOST}:5432/postgres?sslmode=verify-full`;

function enabledEnvironment(databaseUrl = directDatabaseUrl): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    INTERNAL_TELEGRAM_BETA_ADMISSION_RUNTIME_ENABLED: 'true',
    BETA_ADMISSION_DEPLOYMENT_TARGET: 'production',
    BETA_ADMISSION_DATABASE_URL: databaseUrl,
    BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'a'.repeat(64),
    BETA_ADMISSION_PAYLOAD_HMAC_SECRET: 'b'.repeat(64),
  };
}

describe('beta-admission runtime configuration', () => {
  it('is disabled by default without reading any secret input', () => {
    const environment = new Proxy(
      { NODE_ENV: 'test' },
      {
        get(target, property, receiver) {
          if (
            typeof property === 'string' &&
            /(?:DATABASE_URL|HMAC_SECRET)(?:_FILE)?$/.test(property)
          ) {
            throw new Error(`disabled runtime must not read ${property}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    ) as NodeJS.ProcessEnv;

    expect(loadBetaAdmissionConfig(environment)).toMatchObject({
      server: { host: '127.0.0.1', port: 3001 },
      runtime: { enabled: false },
    });
  });

  it('accepts the exact production direct database login', () => {
    expect(loadBetaAdmissionConfig(enabledEnvironment()).runtime).toMatchObject({
      enabled: true,
      stage: 'production',
      projectReference: FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE,
      connection: {
        database: 'postgres',
        host: BETA_ADMISSION_DATABASE_DIRECT_HOST,
        port: 5432,
      },
      tlsMode: 'verify-full',
    });
  });

  it('accepts the exact production session-pooler login', () => {
    const poolerDatabaseUrl = `postgresql://fetanagent_beta_admission_runtime.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}:db-password@${BETA_ADMISSION_DATABASE_SESSION_POOLER_HOST}:5432/postgres?sslmode=verify-full`;
    expect(loadBetaAdmissionConfig(enabledEnvironment(poolerDatabaseUrl)).runtime).toMatchObject({
      enabled: true,
      stage: 'production',
      connection: {
        host: BETA_ADMISSION_DATABASE_SESSION_POOLER_HOST,
        user: `fetanagent_beta_admission_runtime.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}`,
      },
    });
  });

  it('rejects a retired staging target even with a production database URL', () => {
    expect(() =>
      loadBetaAdmissionConfig({
        ...enabledEnvironment(),
        BETA_ADMISSION_DEPLOYMENT_TARGET: 'staging',
      }),
    ).toThrow('must be explicitly set to production');
  });

  it('accepts the production target only with its exact database route', () => {
    const productionDatabaseUrl = `postgresql://fetanagent_beta_admission_runtime:db-password@${BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST}:5432/postgres?sslmode=verify-full`;
    expect(
      loadBetaAdmissionConfig({
        ...enabledEnvironment(productionDatabaseUrl),
        BETA_ADMISSION_DEPLOYMENT_TARGET: 'production',
      }).runtime,
    ).toMatchObject({
      enabled: true,
      stage: 'production',
      projectReference: FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE,
      connection: { host: BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST },
    });
    const productionPoolerDatabaseUrl = `postgresql://fetanagent_beta_admission_runtime.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}:db-password@${BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST}:5432/postgres?sslmode=verify-full`;
    expect(
      loadBetaAdmissionConfig({
        ...enabledEnvironment(productionPoolerDatabaseUrl),
        BETA_ADMISSION_DEPLOYMENT_TARGET: 'production',
      }).runtime,
    ).toMatchObject({
      enabled: true,
      stage: 'production',
      connection: {
        host: BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST,
        user: `fetanagent_beta_admission_runtime.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}`,
      },
    });
    expect(() =>
      loadBetaAdmissionConfig(
        enabledEnvironment(
          'postgresql://fetanagent_beta_admission_runtime:db-password@db.other-project.supabase.co:5432/postgres?sslmode=verify-full',
        ),
      ),
    ).toThrow('exact deployment-target direct or session-pooler database endpoint');
  });

  it('rejects broad roles, transaction pooling, and weak or ambiguous TLS URLs', () => {
    const invalidUrls = [
      `postgresql://postgres:pw@db.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}.supabase.co:5432/postgres?sslmode=verify-full`,
      `postgresql://fetanagent_beta_admission_runtime:pw@${BETA_ADMISSION_DATABASE_SESSION_POOLER_HOST}:5432/postgres?sslmode=verify-full`,
      `postgresql://fetanagent_beta_admission_runtime.wrong-project:pw@${BETA_ADMISSION_DATABASE_SESSION_POOLER_HOST}:5432/postgres?sslmode=verify-full`,
      `postgresql://fetanagent_beta_admission_runtime.other-project:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`,
      `postgresql://fetanagent_beta_admission_runtime.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}:pw@aws-1-eu-west-1.pooler.supabase.com:6543/postgres?sslmode=verify-full`,
      `postgresql://fetanagent_beta_admission_runtime:pw@db.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}.supabase.co:5432/postgres?sslmode=require`,
      `postgresql://fetanagent_beta_admission_runtime:pw@db.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}.supabase.co:5432/postgres?sslmode=verify-full&application_name=unsafe`,
    ];

    for (const databaseUrl of invalidUrls) {
      expect(() => loadBetaAdmissionConfig(enabledEnvironment(databaseUrl))).toThrow();
    }
  });

  it('requires distinct lowercase 32-byte transport and payload HMAC keys', () => {
    expect(() =>
      loadBetaAdmissionConfig({
        ...enabledEnvironment(),
        BETA_ADMISSION_PAYLOAD_HMAC_SECRET: 'a'.repeat(64),
      }),
    ).toThrow('must be distinct');
    expect(() =>
      loadBetaAdmissionConfig({
        ...enabledEnvironment(),
        BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'A'.repeat(64),
      }),
    ).toThrow('32-byte lowercase hexadecimal');
  });

  it('supports mutually exclusive absolute secret files and trims one terminal newline', () => {
    const fileValues: Record<string, string> = {
      '/run/secrets/database-url': `${directDatabaseUrl}\n`,
      '/run/secrets/transport-hmac': `${'a'.repeat(64)}\n`,
      '/run/secrets/payload-hmac': `${'b'.repeat(64)}\n`,
    };
    const config = loadBetaAdmissionConfig(
      {
        NODE_ENV: 'test',
        INTERNAL_TELEGRAM_BETA_ADMISSION_RUNTIME_ENABLED: 'true',
        BETA_ADMISSION_DEPLOYMENT_TARGET: 'production',
        BETA_ADMISSION_DATABASE_URL_FILE: '/run/secrets/database-url',
        BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE: '/run/secrets/transport-hmac',
        BETA_ADMISSION_PAYLOAD_HMAC_SECRET_FILE: '/run/secrets/payload-hmac',
      },
      { readSecretFile: (path) => fileValues[path] ?? '' },
    );

    expect(config.runtime.enabled && config.runtime.connection.password).toBe('db-password');
    expect(() =>
      loadBetaAdmissionConfig({
        ...enabledEnvironment(),
        BETA_ADMISSION_DATABASE_URL_FILE: '/run/secrets/database-url',
      }),
    ).toThrow('must not both be configured');
  });

  it('requires the exact private secret-file mounts in the production container', () => {
    expect(() =>
      loadBetaAdmissionConfig({
        ...enabledEnvironment(),
        NODE_ENV: 'production',
      }),
    ).toThrow('BETA_ADMISSION_DATABASE_URL_FILE is required');
    expect(() =>
      loadBetaAdmissionConfig(
        {
          NODE_ENV: 'production',
          INTERNAL_TELEGRAM_BETA_ADMISSION_RUNTIME_ENABLED: 'true',
          BETA_ADMISSION_DEPLOYMENT_TARGET: 'production',
          BETA_ADMISSION_DATABASE_URL_FILE: '/tmp/database-url',
          BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE: '/run/secrets/beta_admission_bot_transport_hmac',
          BETA_ADMISSION_PAYLOAD_HMAC_SECRET_FILE: '/run/secrets/beta_admission_payload_hmac',
        },
        { readSecretFile: () => directDatabaseUrl },
      ),
    ).toThrow('approved private runtime secret path');
  });

  it('redacts every secret and database identity from the log projection', () => {
    const config = loadBetaAdmissionConfig(enabledEnvironment());
    const serialized = JSON.stringify(redactedBetaAdmissionConfigForLog(config));

    expect(serialized).not.toContain('db-password');
    expect(serialized).not.toContain('a'.repeat(64));
    expect(serialized).not.toContain('fetanagent_beta_admission_runtime');
    expect(serialized).toContain('"connectionConfigured":true');
  });
});
