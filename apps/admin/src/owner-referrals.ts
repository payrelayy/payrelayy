export class OwnerReferralsRejectedError extends Error {}
export class OwnerReferralsConflictError extends Error {}
export class OwnerReferralsUnavailableError extends Error {}

interface ReferralDatabase {
  query(
    sql: string,
    values: readonly (string | boolean | null)[],
  ): Promise<{ readonly rows: readonly unknown[] }>;
}

export interface OwnerReferralRequest {
  readonly id: string;
  readonly telegramId: string;
  readonly amountMinor: string;
  readonly playerId: string;
  readonly requestedAt: string;
}

export interface OwnerReferralDashboard {
  readonly enabled: boolean;
  readonly rewardMinor: string;
  readonly minimumFirstDepositMinor: string;
  readonly minimumPayoutMinor: string;
  readonly version: string;
  readonly invitedCount: number;
  readonly qualifiedCount: number;
  readonly pendingCount: number;
  readonly pendingMinor: string;
  readonly requests: readonly OwnerReferralRequest[];
}

export interface OwnerReferralHistoryRequest extends OwnerReferralRequest {
  readonly status: 'pending' | 'paid' | 'rejected';
  readonly decidedAt: string | null;
}

export interface OwnerReferralHistory {
  readonly status: 'pending' | 'paid' | 'rejected';
  readonly totalCount: number;
  readonly totalMinor: string;
  readonly requests: readonly OwnerReferralHistoryRequest[];
  readonly hasMore: boolean;
  readonly nextBeforeAt: string | null;
  readonly nextBeforeId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const NONNEGATIVE = /^(0|[1-9][0-9]*)$/u;
const POSITIVE = /^[1-9][0-9]*$/u;

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new OwnerReferralsUnavailableError();
  return value as Record<string, unknown>;
}

function minor(value: unknown): string {
  if (typeof value !== 'string' || !NONNEGATIVE.test(value))
    throw new OwnerReferralsUnavailableError();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new OwnerReferralsUnavailableError();
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
    throw new OwnerReferralsUnavailableError();
  return new Date(value).toISOString();
}

function parseRequest(raw: unknown): OwnerReferralRequest {
  const row = object(raw);
  if (
    typeof row.id !== 'string' ||
    !UUID.test(row.id) ||
    typeof row.telegramId !== 'string' ||
    !/^[1-9][0-9]{0,19}$/u.test(row.telegramId) ||
    typeof row.playerId !== 'string' ||
    !/^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(row.playerId)
  )
    throw new OwnerReferralsUnavailableError();
  return {
    id: row.id,
    telegramId: row.telegramId,
    amountMinor: minor(row.amountMinor),
    playerId: row.playerId,
    requestedAt: timestamp(row.requestedAt),
  };
}

function parseHistoryRequest(raw: unknown): OwnerReferralHistoryRequest {
  const row = object(raw);
  const request = parseRequest(row);
  if (
    !['pending', 'paid', 'rejected'].includes(String(row.status)) ||
    (row.status === 'pending' ? row.decidedAt !== null : row.decidedAt === null)
  )
    throw new OwnerReferralsUnavailableError();
  return {
    ...request,
    status: row.status as OwnerReferralHistoryRequest['status'],
    decidedAt: row.decidedAt === null ? null : timestamp(row.decidedAt),
  };
}

function oneValue(result: { readonly rows: readonly unknown[] }, key: string): unknown {
  if (result.rows.length !== 1) throw new OwnerReferralsUnavailableError();
  return object(result.rows[0])[key];
}

export class PostgresOwnerReferrals {
  constructor(private readonly database: ReferralDatabase) {}

  async dashboard(actor: string): Promise<OwnerReferralDashboard> {
    if (!UUID.test(actor)) throw new OwnerReferralsRejectedError();
    try {
      const value = object(
        oneValue(
          await this.database.query(
            'select app.get_owner_referral_dashboard($1::uuid) as dashboard',
            [actor],
          ),
          'dashboard',
        ),
      );
      if (!Array.isArray(value.requests) || value.requests.length > 50)
        throw new OwnerReferralsUnavailableError();
      const dashboard: OwnerReferralDashboard = {
        enabled: value.enabled === true,
        rewardMinor: minor(value.rewardMinor),
        minimumFirstDepositMinor: minor(value.minimumFirstDepositMinor),
        minimumPayoutMinor: minor(value.minimumPayoutMinor),
        version: minor(value.version),
        invitedCount: count(value.invitedCount),
        qualifiedCount: count(value.qualifiedCount),
        pendingCount: count(value.pendingCount),
        pendingMinor: minor(value.pendingMinor),
        requests: value.requests.map(parseRequest),
      };
      if (
        typeof value.enabled !== 'boolean' ||
        dashboard.pendingCount < dashboard.requests.length ||
        BigInt(dashboard.pendingMinor) <
          dashboard.requests.reduce((total, row) => total + BigInt(row.amountMinor), 0n)
      )
        throw new OwnerReferralsUnavailableError();
      return dashboard;
    } catch (error) {
      if (error instanceof OwnerReferralsUnavailableError) throw error;
      throw new OwnerReferralsUnavailableError();
    }
  }

  async history(
    actor: string,
    status: 'pending' | 'paid' | 'rejected',
    beforeAt: string | null,
    beforeId: string | null,
  ): Promise<OwnerReferralHistory> {
    if (
      !UUID.test(actor) ||
      !['pending', 'paid', 'rejected'].includes(status) ||
      (beforeAt === null) !== (beforeId === null) ||
      (beforeAt !== null && (!Number.isFinite(Date.parse(beforeAt)) || !UUID.test(beforeId!)))
    )
      throw new OwnerReferralsRejectedError();
    try {
      const value = object(
        oneValue(
          await this.database.query(
            'select app.get_owner_referral_history($1::uuid,$2::text,$3::timestamptz,$4::uuid,$5::integer) as result',
            [actor, status, beforeAt, beforeId, '25'],
          ),
          'result',
        ),
      );
      if (
        value.status !== status ||
        !Array.isArray(value.requests) ||
        value.requests.length > 25 ||
        typeof value.hasMore !== 'boolean' ||
        (value.hasMore
          ? typeof value.nextBeforeAt !== 'string' ||
            typeof value.nextBeforeId !== 'string' ||
            !UUID.test(value.nextBeforeId)
          : value.nextBeforeAt !== null || value.nextBeforeId !== null)
      )
        throw new OwnerReferralsUnavailableError();
      const history: OwnerReferralHistory = {
        status,
        totalCount: count(value.totalCount),
        totalMinor: minor(value.totalMinor),
        requests: value.requests.map(parseHistoryRequest),
        hasMore: value.hasMore,
        nextBeforeAt: value.nextBeforeAt === null ? null : timestamp(value.nextBeforeAt),
        nextBeforeId: value.nextBeforeId as string | null,
      };
      if (
        history.requests.some((row) => row.status !== status) ||
        history.totalCount < history.requests.length ||
        (history.hasMore && history.requests.length !== 25)
      )
        throw new OwnerReferralsUnavailableError();
      return history;
    } catch (error) {
      if (error instanceof OwnerReferralsUnavailableError) throw error;
      throw new OwnerReferralsUnavailableError();
    }
  }

  async setReward(
    actor: string,
    amountMinor: string,
  ): Promise<{ readonly rewardMinor: string; readonly version: string }> {
    if (
      !UUID.test(actor) ||
      !POSITIVE.test(amountMinor) ||
      BigInt(amountMinor) < 100n ||
      BigInt(amountMinor) > 100000n
    )
      throw new OwnerReferralsRejectedError();
    try {
      const value = object(
        oneValue(
          await this.database.query(
            'select app.set_owner_referral_reward($1::uuid,$2::bigint) as result',
            [actor, amountMinor],
          ),
          'result',
        ),
      );
      return { rewardMinor: minor(value.rewardMinor), version: minor(value.version) };
    } catch {
      throw new OwnerReferralsUnavailableError();
    }
  }

  async setEnabled(
    actor: string,
    enabled: boolean,
  ): Promise<{ readonly enabled: boolean; readonly version: string }> {
    if (!UUID.test(actor) || typeof enabled !== 'boolean') throw new OwnerReferralsRejectedError();
    try {
      const value = object(
        oneValue(
          await this.database.query(
            'select app.set_owner_referral_enabled($1::uuid,$2::boolean) as result',
            [actor, enabled],
          ),
          'result',
        ),
      );
      if (value.enabled !== enabled) throw new OwnerReferralsUnavailableError();
      return { enabled, version: minor(value.version) };
    } catch {
      throw new OwnerReferralsUnavailableError();
    }
  }

  async decide(
    actor: string,
    requestId: string,
    decision: 'paid' | 'rejected',
  ): Promise<{ readonly id: string; readonly status: 'paid' | 'rejected' }> {
    if (!UUID.test(actor) || !UUID.test(requestId) || !['paid', 'rejected'].includes(decision))
      throw new OwnerReferralsRejectedError();
    try {
      const value = object(
        oneValue(
          await this.database.query(
            'select app.decide_owner_referral_payout($1::uuid,$2::uuid,$3::text,$4::boolean) as result',
            [actor, requestId, decision, true],
          ),
          'result',
        ),
      );
      if (value.id !== requestId || value.status !== decision)
        throw new OwnerReferralsUnavailableError();
      return { id: requestId, status: decision };
    } catch (error) {
      if (error instanceof OwnerReferralsUnavailableError) throw error;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error.code === 'P0001' || error.code === '23505')
      )
        throw new OwnerReferralsConflictError();
      throw new OwnerReferralsUnavailableError();
    }
  }
}
