import { describe, expect, it, vi } from 'vitest';

const defaultFileRead = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', () => ({ readFile: defaultFileRead }));

import {
  connectOnewinBankSource,
  ONEWIN_BANK_SOURCE_PREFLIGHT_SQL,
  onewinBankSourceConnectionConfig,
} from './onewin-production-config.js';

const ca = '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n';
const password = 'a'.repeat(64);
const lookupUrl = `postgresql://fetanagent_onewin_cbe_bank_lookup_runtime.xzztugbgtulptnbpoelr:${password}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`;

describe('1win CBE Bank source production boundary', () => {
  it('accepts only the dedicated role on the fixed project', () => {
    expect(onewinBankSourceConnectionConfig('lookup', lookupUrl, ca).user).toBe(
      'fetanagent_onewin_cbe_bank_lookup_runtime.xzztugbgtulptnbpoelr',
    );
    expect(() => onewinBankSourceConnectionConfig('settlement', lookupUrl, ca)).toThrow(
      'unavailable',
    );
    expect(() =>
      onewinBankSourceConnectionConfig(
        'lookup',
        lookupUrl.replace('aws-0-eu-west-1.pooler.supabase.com', 'evil.example'),
        ca,
      ),
    ).toThrow('unavailable');
    expect(() =>
      onewinBankSourceConnectionConfig(
        'lookup',
        lookupUrl.replace('sslmode=verify-full', 'sslmode=require'),
        ca,
      ),
    ).toThrow('unavailable');
  });

  it('requires exactly the role-specific private grant surface before it returns a connection', async () => {
    const query = vi.fn(async () => ({ rows: [{ safe: true }] }));
    const connect = vi.fn(async () => undefined);
    const end = vi.fn(async () => undefined);
    const on = vi.fn();
    const fake = { query, connect, end, on };
    const client = await connectOnewinBankSource('lookup', {
      read: async (path) =>
        path.endsWith('.pem') || path.includes('certificate') ? ca : lookupUrl,
      createClient: () => fake as never,
    });
    expect(client).toBe(fake);
    expect(query).toHaveBeenCalledWith(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL, [
      'fetanagent_onewin_cbe_bank_lookup_runtime',
      [
        'app.claim_onewin_cbe_bank_lookup_job()',
        'app.complete_onewin_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
      ],
    ]);
    expect(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL).toContain('pg_catalog.has_table_privilege');
    expect(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL).toContain('pg_catalog.has_any_column_privilege');
    expect(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL).toContain('pg_catalog.array_length');
    expect(ONEWIN_BANK_SOURCE_PREFLIGHT_SQL).toContain('routine.prosecdef');
    expect(connect).toHaveBeenCalledOnce();
    expect(end).not.toHaveBeenCalled();
  });

  it('closes and rejects a connection whose private grants differ', async () => {
    const end = vi.fn(async () => undefined);
    await expect(
      connectOnewinBankSource('lookup', {
        read: async (path) => (path.includes('certificate') ? ca : lookupUrl),
        createClient: () =>
          ({
            connect: async () => undefined,
            query: async () => ({ rows: [{ safe: false }] }),
            end,
            on: () => undefined,
          }) as never,
      }),
    ).rejects.toThrow('unavailable');
    expect(end).toHaveBeenCalledOnce();
  });

  it('reads a multiline PEM from the default production file and rejects malformed CA', async () => {
    const createClient = vi.fn(
      (_config: unknown) =>
        ({
          connect: async () => undefined,
          query: async () => ({ rows: [{ safe: true }] }),
          end: async () => undefined,
          on: () => undefined,
        }) as never,
    );
    defaultFileRead.mockImplementation(async (path: string) =>
      path === '/run/configs/supabase_ca_certificate' ? ca : `${lookupUrl}\n`,
    );
    await connectOnewinBankSource('lookup', { createClient });
    expect(defaultFileRead.mock.calls.map(([path]) => path).sort()).toEqual([
      '/run/configs/supabase_ca_certificate',
      '/run/secrets/onewin_cbe_bank_lookup_database_url',
    ]);
    expect(createClient.mock.calls[0]?.[0]).toMatchObject({
      ssl: { ca, rejectUnauthorized: true },
    });

    defaultFileRead.mockImplementation(async (path: string) =>
      path === '/run/configs/supabase_ca_certificate' ? 'malformed CA' : lookupUrl,
    );
    await expect(connectOnewinBankSource('lookup', { createClient })).rejects.toThrow(
      'configuration is unavailable',
    );
    expect(createClient).toHaveBeenCalledOnce();
  });
});
