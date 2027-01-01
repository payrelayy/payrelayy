import { readFile } from 'node:fs/promises';

import {
  BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST,
  BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST,
  FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE,
} from '@fetanagent/config/beta-admission';

export const ONE_WIN_CREDIT_DATABASE_URL_FILE = '/run/secrets/onewin_credit_database_url';
export const ONE_WIN_CREDIT_API_KEY_FILE = '/run/secrets/onewin_credit_api_key';
export const ONE_WIN_CREDIT_SUPABASE_CA_FILE = '/run/configs/supabase_ca_certificate';
export const ONE_WIN_CREDIT_DATABASE_ROLE = 'fetanagent_onewin_credit_runtime';

const PRINTABLE_SECRET = /^[\x21-\x7e]{1,4096}$/u;

export type OneWinCreditConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly apiKey: string;
      readonly database: {
        readonly host: string;
        readonly port: 5432;
        readonly database: 'postgres';
        readonly user: string;
        readonly password: string;
        readonly ca: string;
      };
    };

export interface OneWinConfigDependencies {
  readonly readSecretFile?: (path: string) => Promise<string>;
}

function unavailable(): never {
  throw new Error('1win credit worker configuration is unavailable.');
}

async function secret(path: string, dependencies: OneWinConfigDependencies): Promise<string> {
  let raw: string;
  try {
    raw = await (dependencies.readSecretFile ?? ((file) => readFile(file, 'utf8')))(path);
  } catch {
    return unavailable();
  }
  const value = raw.replace(/\r?\n$/u, '');
  if (!value || /[\r\n\0]/u.test(value)) return unavailable();
  return value;
}

function databaseFromUrl(raw: string): Omit<
  Extract<OneWinCreditConfig, { enabled: true }>['database'],
  'ca'
> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return unavailable();
  }
  let user: string;
  let password: string;
  try {
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    return unavailable();
  }
  const direct = url.hostname === BETA_ADMISSION_PRODUCTION_DATABASE_DIRECT_HOST;
  const pooler = url.hostname === BETA_ADMISSION_PRODUCTION_DATABASE_SESSION_POOLER_HOST;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    (!direct && !pooler) ||
    url.port !== '5432' ||
    url.pathname !== '/postgres' ||
    url.search !== '?sslmode=verify-full' ||
    url.hash !== '' ||
    !password ||
    (direct && user !== ONE_WIN_CREDIT_DATABASE_ROLE) ||
    (pooler &&
      user !==
        `${ONE_WIN_CREDIT_DATABASE_ROLE}.${FETANAGENT_PRODUCTION_SUPABASE_PROJECT_REFERENCE}`)
  )
    return unavailable();
  return {
    host: url.hostname,
    port: 5432,
    database: 'postgres',
    user,
    password,
  };
}

/** No secret or database is accessed until an explicit enabled deployment is supplied. */
export async function loadOneWinCreditConfig(
  environment: NodeJS.ProcessEnv,
  dependencies: OneWinConfigDependencies = {},
): Promise<OneWinCreditConfig> {
  const enabled = environment.ONEWIN_CREDIT_WORKER_ENABLED;
  if (enabled === undefined || enabled === 'false') return { enabled: false };
  if (enabled !== 'true') return unavailable();
  if (
    environment.NODE_ENV !== 'production' ||
    environment.ONEWIN_CREDIT_DATABASE_URL !== undefined ||
    environment.ONEWIN_CREDIT_API_KEY !== undefined ||
    environment.ONEWIN_CREDIT_DATABASE_URL_FILE !== ONE_WIN_CREDIT_DATABASE_URL_FILE ||
    environment.ONEWIN_CREDIT_API_KEY_FILE !== ONE_WIN_CREDIT_API_KEY_FILE
  )
    return unavailable();
  const database = databaseFromUrl(await secret(ONE_WIN_CREDIT_DATABASE_URL_FILE, dependencies));
  const apiKey = await secret(ONE_WIN_CREDIT_API_KEY_FILE, dependencies);
  let ca: string;
  try {
    ca = await (dependencies.readSecretFile ?? ((file) => readFile(file, 'utf8')))(
      ONE_WIN_CREDIT_SUPABASE_CA_FILE,
    );
  } catch {
    return unavailable();
  }
  if (!/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\r?\n?$/u.test(ca))
    return unavailable();
  if (!PRINTABLE_SECRET.test(apiKey)) return unavailable();
  return { enabled: true, database: { ...database, ca }, apiKey };
}
