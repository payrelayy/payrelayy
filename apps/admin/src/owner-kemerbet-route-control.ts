export class OwnerKemerbetRouteRejectedError extends Error {}
export class OwnerKemerbetRouteConflictError extends Error {}
export class OwnerKemerbetRouteUnavailableError extends Error {}

export interface OwnerKemerbetRouteControl {
  readonly enabled: boolean;
  readonly changedAt: string;
  readonly readinessCode: 'ready' | 'catalog_unavailable';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const READINESS = new Set(['ready', 'catalog_unavailable']);
const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export class PostgresOwnerKemerbetRouteControl {
  constructor(
    private readonly database: {
      query(
        sql: string,
        values: readonly (string | boolean)[],
      ): Promise<{
        readonly rows: readonly unknown[];
      }>;
    },
  ) {}

  private async requireGrant(signature: string): Promise<void> {
    const rows = (
      await this.database.query(
        `select coalesce(pg_catalog.has_function_privilege(current_user,
        pg_catalog.to_regprocedure($1::text), 'EXECUTE'),false) as allowed`,
        [signature],
      )
    ).rows;
    if (
      rows.length !== 1 ||
      !rows[0] ||
      typeof rows[0] !== 'object' ||
      Array.isArray(rows[0]) ||
      Object.keys(rows[0]).join(',') !== 'allowed' ||
      (rows[0] as { allowed?: unknown }).allowed !== true
    )
      throw new OwnerKemerbetRouteUnavailableError();
  }

  async get(actor: string): Promise<OwnerKemerbetRouteControl> {
    if (!UUID.test(actor)) throw new OwnerKemerbetRouteRejectedError();
    try {
      await this.requireGrant('app.get_owner_kemerbet_route_control(uuid)');
      const rows = (
        await this.database.query('select * from app.get_owner_kemerbet_route_control($1::uuid)', [
          actor,
        ])
      ).rows;
      if (rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object' || Array.isArray(rows[0]))
        throw new OwnerKemerbetRouteUnavailableError();
      const row = rows[0] as Record<string, unknown>;
      if (
        Object.keys(row).sort().join(',') !== 'changed_at,enabled,readiness_code' ||
        typeof row.enabled !== 'boolean' ||
        !(row.changed_at instanceof Date) ||
        !Number.isFinite(row.changed_at.getTime()) ||
        !READINESS.has(String(row.readiness_code))
      )
        throw new OwnerKemerbetRouteUnavailableError();
      return {
        enabled: row.enabled,
        changedAt: row.changed_at.toISOString(),
        readinessCode: row.readiness_code as OwnerKemerbetRouteControl['readinessCode'],
      };
    } catch (error) {
      if (error instanceof OwnerKemerbetRouteRejectedError) throw error;
      throw new OwnerKemerbetRouteUnavailableError();
    }
  }

  async set(
    actor: string,
    requestId: string,
    enabled: boolean,
    expectedChangedAt: string,
  ): Promise<boolean> {
    if (
      !UUID.test(actor) ||
      !UUID_V4.test(requestId) ||
      typeof enabled !== 'boolean' ||
      typeof expectedChangedAt !== 'string' ||
      !ISO_MILLISECONDS.test(expectedChangedAt) ||
      !Number.isFinite(Date.parse(expectedChangedAt)) ||
      new Date(expectedChangedAt).toISOString() !== expectedChangedAt
    )
      throw new OwnerKemerbetRouteRejectedError();
    try {
      await this.requireGrant(
        'app.set_owner_kemerbet_route_control(uuid,uuid,boolean,timestamp with time zone)',
      );
      const rows = (
        await this.database.query(
          'select app.set_owner_kemerbet_route_control($1::uuid,$2::uuid,$3::boolean,$4::timestamptz) as enabled',
          [actor, requestId, enabled, expectedChangedAt],
        )
      ).rows;
      if (
        rows.length !== 1 ||
        !rows[0] ||
        typeof rows[0] !== 'object' ||
        Array.isArray(rows[0]) ||
        Object.keys(rows[0]).join(',') !== 'enabled' ||
        (rows[0] as { enabled?: unknown }).enabled !== enabled
      )
        throw new OwnerKemerbetRouteUnavailableError();
      return enabled;
    } catch (error) {
      if (error instanceof OwnerKemerbetRouteUnavailableError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === '42501' || error.code === '22023')
          throw new OwnerKemerbetRouteRejectedError();
        if (error.code === 'P0001' || error.code === '40001')
          throw new OwnerKemerbetRouteConflictError();
      }
      throw new OwnerKemerbetRouteUnavailableError();
    }
  }
}
