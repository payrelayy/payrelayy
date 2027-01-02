import {
  unprotectReceiverAccountReference,
  type DepositReferenceProtectionSecrets,
} from '@fetanagent/deposit-reference-protection';
import {
  IMPLEMENTED_PAYMENT_METHOD_CAPABILITIES,
  hasImplementedPaymentSource,
  isImplementedDepositRoute,
  isImplementedPaymentMethodCode,
  type ImplementedPaymentMethodCode,
} from '@fetanagent/config/payment-method-capabilities';
import { isCreditPlatformCatalogReady } from '@fetanagent/config/credit-platform-capabilities';

export type PaymentMethodCode = ImplementedPaymentMethodCode;

export interface OwnerPaymentMethod {
  readonly providerCode: PaymentMethodCode;
  readonly ownerEnabled: boolean;
  readonly readiness:
    | 'ready'
    | 'provider_unavailable'
    | 'receiver_missing'
    | 'receiver_not_protected'
    | 'payments_paused'
    | 'sms_route_paused'
    | 'verification_paused'
    | 'credit_worker_offline'
    | 'credit_worker_paused'
    | 'phone_not_paired'
    | 'new_receiver_sms_not_seen';
  readonly receiverName: string | null;
  readonly receiverMasked: string | null;
  readonly receiverReference?: string | null;
  readonly pendingJobs: number;
  readonly fencedAttempts: number;
  readonly changedAt: string;
}

export interface OwnerDepositAvailability {
  readonly enabled: boolean;
  readonly changedAt: string;
}

export interface PublicDepositCatalog {
  readonly version: 1;
  readonly platforms: readonly {
    readonly code: string;
    readonly displayName: string;
    readonly available: boolean;
  }[];
  readonly methods: readonly {
    readonly code: string;
    readonly displayName: string;
    readonly accepting: boolean;
    readonly implemented: boolean;
  }[];
}

export interface PaymentMethodsDatabase {
  query(sql: string, values: readonly (boolean | string)[]): Promise<{ rows: readonly unknown[] }>;
}

export class OwnerPaymentMethodsRejectedError extends Error {}
export class OwnerPaymentMethodsConflictError extends Error {}
export class OwnerPaymentMethodsUnavailableError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const READINESS = new Set([
  'ready',
  'provider_unavailable',
  'receiver_missing',
  'receiver_not_protected',
  'payments_paused',
  'sms_route_paused',
  'verification_paused',
  'credit_worker_offline',
  'credit_worker_paused',
  'phone_not_paired',
  'new_receiver_sms_not_seen',
]);
const REGISTRY_CODE = /^[a-z0-9_]{1,48}$/u;
const REGISTRY_ADAPTER_KEY = /^[a-z0-9_-]{1,48}$/u;
const REGISTRY_STATUSES = new Set(['active', 'inactive', 'blocked', 'archived']);

function registryRow(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new OwnerPaymentMethodsUnavailableError();
  const row = value as Record<string, unknown>;
  if (
    (row.entry_kind !== 'platform' && row.entry_kind !== 'method') ||
    typeof row.code !== 'string' ||
    !REGISTRY_CODE.test(row.code) ||
    typeof row.display_name !== 'string' ||
    row.display_name.trim() !== row.display_name ||
    row.display_name.length < 1 ||
    row.display_name.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(row.display_name) ||
    typeof row.record_status !== 'string' ||
    !REGISTRY_STATUSES.has(row.record_status)
  )
    throw new OwnerPaymentMethodsUnavailableError();
  if (row.entry_kind === 'platform') {
    // The 1win registry projection carries its live route readiness. Older
    // database revisions may still return null, which must remain Off.
    if (
      row.adapter_key !== null ||
      (row.code === 'onewin' || row.code === 'kemerbet'
        ? row.accepting !== null && typeof row.accepting !== 'boolean'
        : row.accepting !== null)
    )
      throw new OwnerPaymentMethodsUnavailableError();
  } else if (
    typeof row.adapter_key !== 'string' ||
    !REGISTRY_ADAPTER_KEY.test(row.adapter_key) ||
    typeof row.accepting !== 'boolean'
  ) {
    throw new OwnerPaymentMethodsUnavailableError();
  }
  return row;
}

function decodeMethod(
  value: unknown,
  revealSecrets?: DepositReferenceProtectionSecrets,
): OwnerPaymentMethod {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new OwnerPaymentMethodsUnavailableError();
  const row = value as Record<string, unknown>;
  if (
    !isImplementedPaymentMethodCode(row.provider_code) ||
    typeof row.owner_enabled !== 'boolean' ||
    typeof row.readiness !== 'string' ||
    !READINESS.has(row.readiness) ||
    (row.receiver_name !== null && typeof row.receiver_name !== 'string') ||
    (row.receiver_masked !== null &&
      (typeof row.receiver_masked !== 'string' || !/^\*{3}[0-9]{4}$/u.test(row.receiver_masked))) ||
    (row.receiver_name === null) !== (row.receiver_masked === null) ||
    typeof row.pending_jobs !== 'string' ||
    !/^(0|[1-9][0-9]*)$/u.test(row.pending_jobs) ||
    typeof row.fenced_attempts !== 'string' ||
    !/^(0|[1-9][0-9]*)$/u.test(row.fenced_attempts) ||
    !(row.changed_at instanceof Date) ||
    !Number.isFinite(row.changed_at.getTime())
  )
    throw new OwnerPaymentMethodsUnavailableError();
  const pendingJobs = Number(row.pending_jobs);
  const fencedAttempts = Number(row.fenced_attempts);
  if (!Number.isSafeInteger(pendingJobs) || !Number.isSafeInteger(fencedAttempts))
    throw new OwnerPaymentMethodsUnavailableError();
  return Object.freeze({
    providerCode: row.provider_code,
    ownerEnabled: row.owner_enabled,
    readiness: row.readiness as OwnerPaymentMethod['readiness'],
    receiverName: row.receiver_name as string | null,
    receiverMasked: row.receiver_masked as string | null,
    ...(revealSecrets
      ? {
          receiverReference:
            row.receiver_masked === null
              ? null
              : unprotectReceiverAccountReference({
                  ciphertext: String(row.receiver_ciphertext),
                  fingerprint: String(row.receiver_fingerprint),
                  masked: row.receiver_masked as string,
                  provider: row.provider_code,
                  secrets: revealSecrets,
                }),
        }
      : {}),
    pendingJobs,
    fencedAttempts,
    changedAt: row.changed_at.toISOString(),
  });
}

export class PostgresOwnerPaymentMethods {
  constructor(
    private readonly database: PaymentMethodsDatabase,
    private readonly revealSecrets?: DepositReferenceProtectionSecrets,
  ) {}

  async list(authUserId: string): Promise<readonly OwnerPaymentMethod[]> {
    if (!UUID.test(authUserId)) throw new OwnerPaymentMethodsRejectedError();
    try {
      const result = await this.database.query(
        this.revealSecrets
          ? `select provider_code, owner_enabled, readiness, receiver_name,
                    receiver_masked, pending_jobs, fenced_attempts, changed_at,
                    receiver_ciphertext, receiver_fingerprint
               from app.list_owner_provider_deposit_controls_sensitive($1::uuid)`
          : `select provider_code, owner_enabled, readiness, receiver_name,
                    receiver_masked, pending_jobs, fenced_attempts, changed_at
               from app.list_owner_provider_deposit_controls($1::uuid)`,
        [authUserId],
      );
      const methods = result.rows.map((row) => decodeMethod(row, this.revealSecrets));
      if (
        methods.length < 2 ||
        methods.length > Object.keys(IMPLEMENTED_PAYMENT_METHOD_CAPABILITIES).length ||
        !methods.some((method) => method.providerCode === 'telebirr') ||
        !methods.some((method) => method.providerCode === 'cbe_birr') ||
        new Set(methods.map((method) => method.providerCode)).size !== methods.length
      )
        throw new OwnerPaymentMethodsUnavailableError();
      return Object.freeze(methods);
    } catch {
      throw new OwnerPaymentMethodsUnavailableError();
    }
  }

  async set(
    authUserId: string,
    requestId: string,
    providerCode: PaymentMethodCode,
    enabled: boolean,
  ): Promise<readonly OwnerPaymentMethod[]> {
    if (
      !UUID.test(authUserId) ||
      !UUID_V4.test(requestId) ||
      !isImplementedPaymentMethodCode(providerCode) ||
      typeof enabled !== 'boolean'
    )
      throw new OwnerPaymentMethodsRejectedError();
    try {
      await this.database.query(
        `select app.set_owner_provider_deposit_control(
          $1::uuid, $2::uuid, $3::text, $4::boolean)`,
        [authUserId, requestId, providerCode, enabled],
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0001')
        throw new OwnerPaymentMethodsConflictError();
      throw new OwnerPaymentMethodsUnavailableError();
    }
    return this.list(authUserId);
  }

  async availability(authUserId: string): Promise<OwnerDepositAvailability> {
    if (!UUID.test(authUserId)) throw new OwnerPaymentMethodsRejectedError();
    try {
      const result = await this.database.query(
        'select enabled, changed_at from app.get_owner_deposit_availability($1::uuid)',
        [authUserId],
      );
      if (result.rows.length !== 1) throw new OwnerPaymentMethodsUnavailableError();
      const row = result.rows[0];
      if (!row || typeof row !== 'object' || Array.isArray(row))
        throw new OwnerPaymentMethodsUnavailableError();
      const value = row as Record<string, unknown>;
      if (
        typeof value.enabled !== 'boolean' ||
        !(value.changed_at instanceof Date) ||
        !Number.isFinite(value.changed_at.getTime())
      )
        throw new OwnerPaymentMethodsUnavailableError();
      return Object.freeze({ enabled: value.enabled, changedAt: value.changed_at.toISOString() });
    } catch (error) {
      if (error instanceof OwnerPaymentMethodsRejectedError) throw error;
      throw new OwnerPaymentMethodsUnavailableError();
    }
  }

  async setAvailability(
    authUserId: string,
    requestId: string,
    enabled: boolean,
  ): Promise<OwnerDepositAvailability> {
    if (!UUID.test(authUserId) || !UUID_V4.test(requestId) || typeof enabled !== 'boolean')
      throw new OwnerPaymentMethodsRejectedError();
    try {
      await this.database.query(
        'select app.set_owner_deposit_availability($1::uuid,$2::uuid,$3::boolean)',
        [authUserId, requestId, enabled],
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0001')
        throw new OwnerPaymentMethodsConflictError();
      throw new OwnerPaymentMethodsUnavailableError();
    }
    return this.availability(authUserId);
  }

  async publicStatus(): Promise<Readonly<Record<'telebirr' | 'cbe_birr', boolean>>> {
    try {
      const catalog = await this.publicCatalog();
      const flags = new Map(catalog.methods.map((method) => [method.code, method.accepting]));
      if (!flags.has('telebirr') || !flags.has('cbe_birr'))
        throw new OwnerPaymentMethodsUnavailableError();
      const kemerbetAvailable = catalog.platforms.some(
        (platform) => platform.code === 'kemerbet' && platform.available,
      );
      return Object.freeze({
        telebirr: kemerbetAvailable && flags.get('telebirr')!,
        cbe_birr: kemerbetAvailable && flags.get('cbe_birr')!,
      });
    } catch {
      throw new OwnerPaymentMethodsUnavailableError();
    }
  }

  async publicCatalog(): Promise<PublicDepositCatalog> {
    try {
      const platformGrant = await this.database.query(
        `select coalesce(pg_catalog.has_function_privilege(current_user,
          pg_catalog.to_regprocedure('app.public_deposit_registry_platform_v3()'),
          'EXECUTE'), false) as allowed`,
        [],
      );
      if (
        platformGrant.rows.length !== 1 ||
        !platformGrant.rows[0] ||
        typeof platformGrant.rows[0] !== 'object' ||
        Array.isArray(platformGrant.rows[0]) ||
        Object.keys(platformGrant.rows[0]).join(',') !== 'allowed' ||
        typeof (platformGrant.rows[0] as { allowed?: unknown }).allowed !== 'boolean'
      )
        throw new OwnerPaymentMethodsUnavailableError();
      const platformReady = (platformGrant.rows[0] as { allowed: boolean }).allowed;
      // The versioned projection is installed before the successor Owner app,
      // then granted only after its exact function allowlist is deployed.
      const versionGrant = await this.database.query(
        `select coalesce(pg_catalog.has_function_privilege(current_user,
          pg_catalog.to_regprocedure('app.public_deposit_registry_onewin_v2()'),
          'EXECUTE'), false) as allowed`,
        [],
      );
      if (
        versionGrant.rows.length !== 1 ||
        !versionGrant.rows[0] ||
        typeof versionGrant.rows[0] !== 'object' ||
        Array.isArray(versionGrant.rows[0]) ||
        Object.keys(versionGrant.rows[0]).join(',') !== 'allowed' ||
        typeof (versionGrant.rows[0] as { allowed?: unknown }).allowed !== 'boolean'
      )
        throw new OwnerPaymentMethodsUnavailableError();
      const versionReady = (versionGrant.rows[0] as { allowed: boolean }).allowed;
      const result = await this.database.query(
        `select entry_kind, code, display_name, adapter_key, record_status, accepting
           from app.${platformReady ? 'public_deposit_registry_platform_v3' : versionReady ? 'public_deposit_registry_onewin_v2' : 'public_deposit_registry'}()`,
        [],
      );
      if (result.rows.length < 3 || result.rows.length > 64)
        throw new OwnerPaymentMethodsUnavailableError();
      const rows = result.rows.map(registryRow);
      const platforms = rows.filter((row) => row.entry_kind === 'platform');
      const methods = rows.filter((row) => row.entry_kind === 'method');
      if (
        platforms.length > 32 ||
        methods.length > 32 ||
        !platforms.some((row) => row.code === 'kemerbet') ||
        !methods.some((row) => row.code === 'telebirr') ||
        !methods.some((row) => row.code === 'cbe_birr') ||
        new Set(platforms.map((row) => row.code)).size !== platforms.length ||
        new Set(methods.map((row) => row.code)).size !== methods.length
      )
        throw new OwnerPaymentMethodsUnavailableError();
      return Object.freeze({
        version: 1,
        platforms: Object.freeze(
          platforms.map((row) =>
            Object.freeze({
              code: row.code as string,
              displayName: row.display_name as string,
              available:
                isCreditPlatformCatalogReady(row.code) &&
                row.record_status === 'active' &&
                (row.code === 'onewin'
                  ? row.accepting === true
                  : row.code !== 'kemerbet' || !platformReady || row.accepting === true),
            }),
          ),
        ),
        methods: Object.freeze(
          methods.map((row) => {
            const implemented =
              isImplementedDepositRoute('kemerbet', row.code) &&
              hasImplementedPaymentSource(row.code, row.adapter_key, row.display_name);
            return Object.freeze({
              code: row.code as string,
              displayName: row.display_name as string,
              accepting: implemented && row.record_status === 'active' && row.accepting === true,
              implemented,
            });
          }),
        ),
      });
    } catch {
      throw new OwnerPaymentMethodsUnavailableError();
    }
  }
}
