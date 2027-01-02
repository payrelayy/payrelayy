import { describe, expect, it, vi } from 'vitest';

import { ONE_WIN_SQL_SIGNATURES } from '@fetanagent/agent-platform-1win/postgres-store';

import { ONE_WIN_CREDIT_DATABASE_ROLE } from './config.js';
import { assertOneWinCreditDatabaseBoundary } from './preflight.js';

describe('1win credit database boundary', () => {
  it('checks the exact private function surface before any financial claim', async () => {
    const query = vi.fn(async () => ({ rows: [{ safe: true }] }));
    await assertOneWinCreditDatabaseBoundary({ query });
    const [sql, values] = query.mock.calls[0]! as [string, readonly unknown[]];
    expect(sql).toContain('current_user = $1::text');
    expect(sql).toContain('role.rolconnlimit = 1');
    expect(sql).toContain("not pg_catalog.has_schema_privilege(current_user, 'app', 'CREATE')");
    expect(sql).toContain('USAGE,SELECT,UPDATE');
    expect(sql).toContain('TRIGGER,MAINTAIN');
    expect(sql).toContain('pg_catalog.has_any_column_privilege');
    expect(sql).toContain('not routine.prosecdef');
    expect(sql).toContain("routine.prokind <> 'f'");
    expect(sql).toContain(
      "routine.proconfig is distinct from array['search_path=pg_catalog, pg_temp']::text[]",
    );
    expect(sql).toContain("owner.rolname is distinct from 'postgres'");
    expect(values).toEqual([ONE_WIN_CREDIT_DATABASE_ROLE, [...ONE_WIN_SQL_SIGNATURES]]);
  });

  it('fails closed if the role, grants, or catalog acknowledgement is wrong', async () => {
    for (const rows of [
      [],
      [{ safe: false }],
      [{ safe: null }],
      [{ safe: true }, { safe: true }],
    ]) {
      await expect(
        assertOneWinCreditDatabaseBoundary({ query: vi.fn(async () => ({ rows })) }),
      ).rejects.toThrow('database boundary is unavailable');
    }
  });
});
