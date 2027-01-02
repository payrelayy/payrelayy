import { describe, expect, it, vi } from 'vitest';

import {
  OwnerOnewinRouteConflictError,
  PostgresOwnerOnewinRouteControl,
} from './owner-onewin-route-control.js';

const actor = '123e4567-e89b-42d3-a456-426614174000';
const requestId = '77777777-7777-4777-8777-777777777777';
const changedAt = '2027-01-01T12:00:00.000Z';

describe('Owner 1win platform route control', () => {
  it('reads only the separate granted 1win status and keeps shared methods out', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('has_function_privilege')
        ? [{ allowed: true }]
        : [{ enabled: false, changed_at: new Date(changedAt), readiness_code: 'ready' }],
    }));
    const control = new PostgresOwnerOnewinRouteControl({ query });
    expect(await control.get(actor)).toEqual({ enabled: false, changedAt, readinessCode: 'ready' });
    expect(query).toHaveBeenLastCalledWith(
      'select * from app.get_owner_onewin_route_control($1::uuid)',
      [actor],
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('provider_deposit_controls'))).toBe(false);
  });

  it('accepts post-deploy missing-catalog and missing-Owner readiness without reporting ready', async () => {
    for (const readinessCode of ['catalog_unavailable', 'owner_unavailable']) {
      const query = vi.fn(async (sql: string) => ({
        rows: sql.includes('has_function_privilege')
          ? [{ allowed: true }]
          : [{ enabled: false, changed_at: new Date(changedAt), readiness_code: readinessCode }],
      }));
      const control = new PostgresOwnerOnewinRouteControl({ query });
      await expect(control.get(actor)).resolves.toEqual({
        enabled: false,
        changedAt,
        readinessCode,
      });
    }
  });

  it('remains unavailable until the dedicated function grant exists', async () => {
    const query = vi.fn(async () => ({ rows: [{ allowed: false }] }));
    const control = new PostgresOwnerOnewinRouteControl({ query });
    await expect(control.get(actor)).rejects.toThrow('');
    await expect(control.set(actor, requestId, true, changedAt)).rejects.toThrow('');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('checks the previous timestamp and validates the resulting On or Off value', async () => {
    for (const enabled of [true, false]) {
      const query = vi.fn(async (sql: string) => ({
        rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [{ enabled }],
      }));
      const control = new PostgresOwnerOnewinRouteControl({ query });
      expect(await control.set(actor, requestId, enabled, changedAt)).toBe(enabled);
      expect(query).toHaveBeenLastCalledWith(
        'select app.set_owner_onewin_route_control($1::uuid,$2::uuid,$3::boolean,$4::timestamptz) as enabled',
        [actor, requestId, enabled, changedAt],
      );
    }
  });

  it('rejects a stale click and never treats a mismatched result as success', async () => {
    const conflict = new PostgresOwnerOnewinRouteControl({
      query: async (sql) => {
        if (sql.includes('has_function_privilege')) return { rows: [{ allowed: true }] };
        throw Object.assign(new Error('stale'), { code: '40001' });
      },
    });
    await expect(conflict.set(actor, requestId, true, changedAt)).rejects.toBeInstanceOf(
      OwnerOnewinRouteConflictError,
    );
    const mismatch = new PostgresOwnerOnewinRouteControl({
      query: async (sql) => ({
        rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [{ enabled: false }],
      }),
    });
    await expect(mismatch.set(actor, requestId, true, changedAt)).rejects.toThrow('');
  });
});
