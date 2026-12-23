import { describe, expect, it } from 'vitest';

import { productionConnectionConfig } from './production-config.js';

const ca = '-----BEGIN CERTIFICATE-----\nY2VydA==\n-----END CERTIFICATE-----\n';
const password = 'a'.repeat(64);
const base = `postgresql://fetanagent_cbe_bank_lookup_runtime.xzztugbgtulptnbpoelr:${password}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`;

describe('production CBE Bank database boundary', () => {
  it('accepts only the exact protected lookup role, target and TLS mode', () => {
    const connection = productionConnectionConfig('lookup', base, ca);
    expect(connection.user).toBe('fetanagent_cbe_bank_lookup_runtime.xzztugbgtulptnbpoelr');
    expect(connection.ssl).toEqual({ ca, rejectUnauthorized: true });
    for (const bad of [
      base.replace('lookup_runtime', 'settlement_runtime'),
      base.replace('aws-0-eu-west-1.pooler.supabase.com', 'localhost'),
      base.replace('sslmode=verify-full', 'sslmode=require'),
      base.replace(password, 'short'),
      `${base}&application_name=override`,
    ])
      expect(() => productionConnectionConfig('lookup', bad, ca)).toThrow();
    expect(() => productionConnectionConfig('lookup', base, '')).toThrow();
    const direct = `postgresql://fetanagent_cbe_bank_lookup_runtime:${password}@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full`;
    expect(productionConnectionConfig('lookup', direct, ca).host).toBe(
      'db.xzztugbgtulptnbpoelr.supabase.co',
    );
  });
});
