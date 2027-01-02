import { describe, expect, it, vi } from 'vitest';

import {
  OwnerKemerbetRouteConflictError,
  PostgresOwnerKemerbetRouteControl,
} from './owner-kemerbet-route-control.js';

const actor = '123e4567-e89b-42d3-a456-426614174000';
const requestId = '77777777-7777-4777-8777-777777777777';
const changedAt = '2027-01-01T12:00:00.000Z';

describe('Owner KemerBet platform route control', () => {
  it('uses only the dedicated KemerBet functions', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('has_function_privilege')
        ? [{ allowed: true }]
        : [{ enabled: true, changed_at: new Date(changedAt), readiness_code: 'ready' }],
    }));
    const control = new PostgresOwnerKemerbetRouteControl({ query });
    await expect(control.get(actor)).resolves.toEqual({
      enabled: true,
      changedAt,
      readinessCode: 'ready',
    });
    expect(query).toHaveBeenLastCalledWith(
      'select * from app.get_owner_kemerbet_route_control($1::uuid)',
      [actor],
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('provider_deposit_controls'))).toBe(false);
  });

  it('keeps the switch unavailable before its post-deploy grant', async () => {
    const query = vi.fn(async () => ({ rows: [{ allowed: false }] }));
    const control = new PostgresOwnerKemerbetRouteControl({ query });
    await expect(control.get(actor)).rejects.toThrow();
    await expect(control.set(actor, requestId, false, changedAt)).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('validates the revision and both switch values', async () => {
    for (const enabled of [false, true]) {
      const query = vi.fn(async (sql: string) => ({
        rows: sql.includes('has_function_privilege') ? [{ allowed: true }] : [{ enabled }],
      }));
      const control = new PostgresOwnerKemerbetRouteControl({ query });
      await expect(control.set(actor, requestId, enabled, changedAt)).resolves.toBe(enabled);
      expect(query).toHaveBeenLastCalledWith(
        'select app.set_owner_kemerbet_route_control($1::uuid,$2::uuid,$3::boolean,$4::timestamptz) as enabled',
        [actor, requestId, enabled, changedAt],
      );
    }
  });

  it('rejects a stale click as a conflict', async () => {
    const control = new PostgresOwnerKemerbetRouteControl({
      query: async (sql) => {
        if (sql.includes('has_function_privilege')) return { rows: [{ allowed: true }] };
        throw Object.assign(new Error('stale'), { code: '40001' });
      },
    });
    await expect(control.set(actor, requestId, false, changedAt)).rejects.toBeInstanceOf(
      OwnerKemerbetRouteConflictError,
    );
  });
});
