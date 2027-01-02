import { describe, expect, it, vi } from 'vitest';
import { protectReceiverAccountReference } from '@fetanagent/deposit-reference-protection';

import {
  OwnerPaymentMethodsRejectedError,
  OwnerPaymentMethodsUnavailableError,
  PostgresOwnerPaymentMethods,
  type PaymentMethodsDatabase,
} from './owner-payment-methods.js';

const owner = '11111111-1111-4111-8111-111111111111';
const request = '22222222-2222-4222-8222-222222222222';
const at = new Date('2026-10-23T18:00:00Z');
const rows = [
  {
    provider_code: 'cbe_birr',
    owner_enabled: true,
    readiness: 'ready',
    receiver_name: 'Receiver',
    receiver_masked: '***1234',
    pending_jobs: '0',
    fenced_attempts: '0',
    changed_at: at,
  },
  {
    provider_code: 'telebirr',
    owner_enabled: false,
    readiness: 'phone_not_paired',
    receiver_name: 'Receiver',
    receiver_masked: '***5678',
    pending_jobs: '1',
    fenced_attempts: '0',
    changed_at: at,
  },
];

describe('Owner payment-method adapter', () => {
  it('opens full active CBE and TeleBirr receiving numbers for the Owner', async () => {
    const secrets = { encryptionSecret: '1'.repeat(64), fingerprintSecret: '2'.repeat(64) };
    const cbe = protectReceiverAccountReference({
      provider: 'cbe_birr',
      reference: '251911111234',
      secrets,
    });
    const telebirr = protectReceiverAccountReference({
      provider: 'telebirr',
      reference: '0911115678',
      secrets,
    });
    const query = vi.fn<PaymentMethodsDatabase['query']>(async (sql) => {
      expect(sql).toContain('list_owner_provider_deposit_controls_sensitive');
      return {
        rows: [
          {
            ...rows[0],
            receiver_masked: cbe.masked,
            receiver_ciphertext: cbe.ciphertext,
            receiver_fingerprint: cbe.fingerprint,
          },
          {
            ...rows[1],
            receiver_masked: telebirr.masked,
            receiver_ciphertext: telebirr.ciphertext,
            receiver_fingerprint: telebirr.fingerprint,
          },
        ],
      };
    });
    const control = new PostgresOwnerPaymentMethods({ query }, secrets);
    await expect(control.list(owner)).resolves.toMatchObject([
      { receiverReference: '251911111234' },
      { receiverReference: '0911115678' },
    ]);
  });
  it('returns exactly two validated masked methods and uses an idempotent switch request', async () => {
    const query = vi.fn<PaymentMethodsDatabase['query']>(async (sql, values) => {
      if (sql.includes('set_owner_provider_deposit_control')) {
        expect(values).toEqual([owner, request, 'cbe_birr', false]);
        return { rows: [{ set_owner_provider_deposit_control: false }] };
      }
      expect(values).toEqual([owner]);
      return { rows };
    });
    const control = new PostgresOwnerPaymentMethods({ query });
    const methods = await control.set(owner, request, 'cbe_birr', false);
    expect(methods).toHaveLength(2);
    expect(methods[0]).toMatchObject({
      providerCode: 'cbe_birr',
      receiverMasked: '***1234',
      pendingJobs: 0,
    });
    expect(methods[1]).toMatchObject({ providerCode: 'telebirr', pendingJobs: 1 });
    expect(JSON.stringify(methods)).not.toContain('receiver-v1');
  });

  it('fails closed on a duplicate or malformed database projection', async () => {
    for (const result of [
      [rows[0], rows[0]],
      [rows[0]],
      [{ ...rows[0], receiver_masked: '251911111234' }, rows[1]],
    ]) {
      const control = new PostgresOwnerPaymentMethods({ query: async () => ({ rows: result }) });
      await expect(control.list(owner)).rejects.toBeInstanceOf(OwnerPaymentMethodsUnavailableError);
    }
  });

  it('rejects malformed requests before querying', async () => {
    const query = vi.fn<PaymentMethodsDatabase['query']>();
    const control = new PostgresOwnerPaymentMethods({ query });
    await expect(control.set(owner, 'not-a-request-id', 'telebirr', true)).rejects.toBeInstanceOf(
      OwnerPaymentMethodsRejectedError,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('publishes only boolean availability flags', async () => {
    const control = new PostgresOwnerPaymentMethods({ query: async () => ({ rows: [] }) });
    vi.spyOn(control, 'publicCatalog').mockResolvedValue({
      version: 1,
      platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: true }],
      methods: [
        { code: 'cbe_birr', displayName: 'CBE Birr', accepting: false, implemented: true },
        { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
      ],
    });
    await expect(control.publicStatus()).resolves.toEqual({ cbe_birr: false, telebirr: true });
  });

  it('projects registry rows without activating an unimplemented adapter', async () => {
    const control = new PostgresOwnerPaymentMethods({
      query: async (sql, values) => {
        if (sql.includes('has_function_privilege'))
          return { rows: [{ allowed: !sql.includes('public_deposit_registry_platform_v3') }] };
        expect(sql).toContain('app.public_deposit_registry_onewin_v2()');
        expect(values).toEqual([]);
        return {
          rows: [
            {
              entry_kind: 'platform',
              code: 'kemerbet',
              display_name: 'KemerBet',
              adapter_key: null,
              record_status: 'active',
              accepting: null,
            },
            {
              entry_kind: 'platform',
              code: 'onewin',
              display_name: '1win',
              adapter_key: null,
              record_status: 'active',
              accepting: false,
            },
            {
              entry_kind: 'platform',
              code: 'future_platform',
              display_name: 'Future Platform',
              adapter_key: null,
              record_status: 'active',
              accepting: null,
            },
            {
              entry_kind: 'method',
              code: 'cbe_birr',
              display_name: 'CBE Birr',
              adapter_key: 'cbe_birr',
              record_status: 'active',
              accepting: false,
            },
            {
              entry_kind: 'method',
              code: 'telebirr',
              display_name: 'TeleBirr',
              adapter_key: 'telebirr',
              record_status: 'active',
              accepting: true,
            },
            {
              entry_kind: 'method',
              code: 'cbe_bank',
              display_name: 'CBE Bank',
              adapter_key: 'cbe-bank-vat-receipt-v1',
              record_status: 'active',
              accepting: true,
            },
            {
              entry_kind: 'method',
              code: 'future_bank',
              display_name: 'Future Bank',
              adapter_key: 'future_bank',
              record_status: 'active',
              accepting: true,
            },
          ],
        };
      },
    });
    await expect(control.publicCatalog()).resolves.toEqual({
      version: 1,
      platforms: [
        { code: 'kemerbet', displayName: 'KemerBet', available: true },
        { code: 'onewin', displayName: '1win', available: false },
        { code: 'future_platform', displayName: 'Future Platform', available: false },
      ],
      methods: [
        { code: 'cbe_birr', displayName: 'CBE Birr', accepting: false, implemented: true },
        { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
        { code: 'cbe_bank', displayName: 'CBE Bank', accepting: true, implemented: true },
        { code: 'future_bank', displayName: 'Future Bank', accepting: false, implemented: false },
      ],
    });
  });

  it('publishes 1win only when its guarded route reports ready', async () => {
    for (const accepting of [null, false, true]) {
      const control = new PostgresOwnerPaymentMethods({
        query: async (sql) => {
          if (sql.includes('has_function_privilege'))
            return {
              rows: [
                {
                  allowed:
                    !sql.includes('public_deposit_registry_platform_v3') && accepting !== null,
                },
              ],
            };
          expect(sql).toContain(
            accepting === null
              ? 'app.public_deposit_registry()'
              : 'app.public_deposit_registry_onewin_v2()',
          );
          return {
            rows: [
              {
                entry_kind: 'platform',
                code: 'kemerbet',
                display_name: 'KemerBet',
                adapter_key: null,
                record_status: 'active',
                accepting: null,
              },
              {
                entry_kind: 'platform',
                code: 'onewin',
                display_name: '1win',
                adapter_key: null,
                record_status: 'active',
                accepting,
              },
              {
                entry_kind: 'method',
                code: 'cbe_birr',
                display_name: 'CBE Birr',
                adapter_key: 'cbe_birr',
                record_status: 'active',
                accepting: true,
              },
              {
                entry_kind: 'method',
                code: 'telebirr',
                display_name: 'TeleBirr',
                adapter_key: 'telebirr',
                record_status: 'active',
                accepting: true,
              },
            ],
          };
        },
      });
      const catalog = await control.publicCatalog();
      expect(catalog.platforms.find((platform) => platform.code === 'onewin')?.available).toBe(
        accepting === true,
      );
      expect(catalog.platforms.find((platform) => platform.code === 'kemerbet')?.available).toBe(
        true,
      );
    }
  });

  it('hides KemerBet while keeping shared method availability for 1win', async () => {
    const control = new PostgresOwnerPaymentMethods({
      query: async (sql) => {
        if (sql.includes('has_function_privilege')) return { rows: [{ allowed: true }] };
        expect(sql).toContain('app.public_deposit_registry_platform_v3()');
        return {
          rows: [
            {
              entry_kind: 'platform',
              code: 'kemerbet',
              display_name: 'KemerBet',
              adapter_key: null,
              record_status: 'active',
              accepting: false,
            },
            {
              entry_kind: 'platform',
              code: 'onewin',
              display_name: '1win',
              adapter_key: null,
              record_status: 'active',
              accepting: true,
            },
            {
              entry_kind: 'method',
              code: 'cbe_birr',
              display_name: 'CBE Birr',
              adapter_key: 'cbe_birr',
              record_status: 'active',
              accepting: true,
            },
            {
              entry_kind: 'method',
              code: 'telebirr',
              display_name: 'TeleBirr',
              adapter_key: 'telebirr',
              record_status: 'active',
              accepting: true,
            },
          ],
        };
      },
    });
    await expect(control.publicCatalog()).resolves.toMatchObject({
      platforms: [
        { code: 'kemerbet', available: false },
        { code: 'onewin', available: true },
      ],
      methods: [
        { code: 'cbe_birr', accepting: true },
        { code: 'telebirr', accepting: true },
      ],
    });
    await expect(control.publicStatus()).resolves.toEqual({ cbe_birr: false, telebirr: false });
  });

  it('fails the catalog closed when a required or malformed registry row is missing', async () => {
    const platform = {
      entry_kind: 'platform',
      code: 'kemerbet',
      display_name: 'KemerBet',
      adapter_key: null,
      record_status: 'active',
      accepting: null,
    };
    const cbe = {
      entry_kind: 'method',
      code: 'cbe_birr',
      display_name: 'CBE Birr',
      adapter_key: 'cbe_birr',
      record_status: 'active',
      accepting: true,
    };
    const telebirr = {
      entry_kind: 'method',
      code: 'telebirr',
      display_name: 'TeleBirr',
      adapter_key: 'telebirr',
      record_status: 'active',
      accepting: true,
    };
    for (const result of [
      [platform, cbe],
      [platform, cbe, cbe],
      [platform, cbe, { ...telebirr, display_name: 'Bad\nName' }],
    ]) {
      const control = new PostgresOwnerPaymentMethods({
        query: async (sql) =>
          sql.includes('has_function_privilege')
            ? { rows: [{ allowed: false }] }
            : { rows: result },
      });
      await expect(control.publicCatalog()).rejects.toBeInstanceOf(
        OwnerPaymentMethodsUnavailableError,
      );
    }
  });

  it('resumes all deposits with one audited request and returns the saved state', async () => {
    const query = vi.fn<PaymentMethodsDatabase['query']>(async (sql, values) => {
      if (sql.includes('set_owner_deposit_availability')) {
        expect(values).toEqual([owner, request, true]);
        return { rows: [{ set_owner_deposit_availability: true }] };
      }
      expect(values).toEqual([owner]);
      return { rows: [{ enabled: true, changed_at: at }] };
    });
    const control = new PostgresOwnerPaymentMethods({ query });
    await expect(control.setAvailability(owner, request, true)).resolves.toEqual({
      enabled: true,
      changedAt: at.toISOString(),
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
