import { describe, expect, it, vi } from 'vitest';

import {
  BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST,
  BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST,
  FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE,
} from '@fetanagent/config/beta-admission';

import {
  loadOneWinCreditConfig,
  ONE_WIN_CREDIT_API_KEY_FILE,
  ONE_WIN_CREDIT_DATABASE_ROLE,
  ONE_WIN_CREDIT_DATABASE_URL_FILE,
  ONE_WIN_CREDIT_SUPABASE_CA_FILE,
} from './config.js';

const ca = '-----BEGIN CERTIFICATE-----\nsynthetic-test-ca\n-----END CERTIFICATE-----\n';

const enabled = {
  NODE_ENV: 'production',
  ONEWIN_CREDIT_WORKER_ENABLED: 'true',
  ONEWIN_CREDIT_DATABASE_URL_FILE: ONE_WIN_CREDIT_DATABASE_URL_FILE,
  ONEWIN_CREDIT_API_KEY_FILE: ONE_WIN_CREDIT_API_KEY_FILE,
};
const directUrl = `postgresql://${ONE_WIN_CREDIT_DATABASE_ROLE}:private-password@${BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST}:5432/postgres?sslmode=verify-full`;

function secrets(databaseUrl = directUrl, apiKey = 'server-only-test-key', certificate = ca) {
  return vi.fn(async (path: string) => {
    if (path === ONE_WIN_CREDIT_DATABASE_URL_FILE) return `${databaseUrl}\n`;
    if (path === ONE_WIN_CREDIT_API_KEY_FILE) return `${apiKey}\n`;
    if (path === ONE_WIN_CREDIT_SUPABASE_CA_FILE) return certificate;
    throw new Error('unrecognized secret path');
  });
}

describe('protected 1win credit worker startup config', () => {
  it('is off by default and reads no secrets', async () => {
    const readSecretFile = secrets();
    expect(await loadOneWinCreditConfig({}, { readSecretFile })).toEqual({ enabled: false });
    expect(
      await loadOneWinCreditConfig({ ONEWIN_CREDIT_WORKER_ENABLED: 'false' }, { readSecretFile }),
    ).toEqual({ enabled: false });
    expect(readSecretFile).not.toHaveBeenCalled();
  });

  it('accepts only the dedicated runtime role, production host, and protected files', async () => {
    const readSecretFile = secrets();
    expect(await loadOneWinCreditConfig(enabled, { readSecretFile })).toEqual({
      enabled: true,
      apiKey: 'server-only-test-key',
      database: {
        host: BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST,
        port: 5432,
        database: 'postgres',
        user: ONE_WIN_CREDIT_DATABASE_ROLE,
        password: 'private-password',
        ca,
      },
    });
    expect(readSecretFile.mock.calls.map(([path]) => path)).toEqual([
      ONE_WIN_CREDIT_DATABASE_URL_FILE,
      ONE_WIN_CREDIT_API_KEY_FILE,
      ONE_WIN_CREDIT_SUPABASE_CA_FILE,
    ]);

    const poolerUrl = `postgresql://${ONE_WIN_CREDIT_DATABASE_ROLE}.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}:private-password@${BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST}:5432/postgres?sslmode=verify-full`;
    expect(
      await loadOneWinCreditConfig(enabled, { readSecretFile: secrets(poolerUrl) }),
    ).toMatchObject({
      enabled: true,
      database: {
        host: BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST,
        user: `${ONE_WIN_CREDIT_DATABASE_ROLE}.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}`,
      },
    });
  });

  it('rejects plaintext secrets, wrong paths, roles, projects, and weak transport', async () => {
    for (const environment of [
      { ...enabled, ONEWIN_CREDIT_DATABASE_URL: directUrl },
      { ...enabled, ONEWIN_CREDIT_API_KEY: 'secret' },
      { ...enabled, ONEWIN_CREDIT_DATABASE_URL_FILE: '/tmp/other' },
      { ...enabled, ONEWIN_CREDIT_API_KEY_FILE: '/tmp/other' },
      { ...enabled, ONEWIN_CREDIT_WORKER_ENABLED: 'yes' },
      { ...enabled, NODE_ENV: 'development' },
    ]) {
      await expect(
        loadOneWinCreditConfig(environment, { readSecretFile: secrets() }),
      ).rejects.toThrow('configuration is unavailable');
    }
    for (const url of [
      directUrl.replace(ONE_WIN_CREDIT_DATABASE_ROLE, 'postgres'),
      directUrl.replace(BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST, 'db.other.supabase.co'),
      directUrl.replace('sslmode=verify-full', 'sslmode=require'),
      directUrl.replace(':5432/', ':6543/'),
      directUrl.replace('/postgres?', '/other?'),
    ]) {
      await expect(
        loadOneWinCreditConfig(enabled, { readSecretFile: secrets(url) }),
      ).rejects.toThrow('configuration is unavailable');
    }
    await expect(
      loadOneWinCreditConfig(enabled, { readSecretFile: secrets(directUrl, 'bad\nkey') }),
    ).rejects.toThrow('configuration is unavailable');
    for (const certificate of ['', 'not-a-certificate', ca + 'extra']) {
      await expect(
        loadOneWinCreditConfig(enabled, {
          readSecretFile: secrets(directUrl, 'server-only-test-key', certificate),
        }),
      ).rejects.toThrow('configuration is unavailable');
    }
    await expect(
      loadOneWinCreditConfig(enabled, {
        readSecretFile: async (path) => {
          if (path === ONE_WIN_CREDIT_SUPABASE_CA_FILE) throw new Error('missing certificate');
          return secrets()(path);
        },
      }),
    ).rejects.toThrow('configuration is unavailable');
  });
});
