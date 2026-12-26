import {
  protectReceiverAccountReference,
  unprotectReceiverAccountReference,
  type DepositReferenceProtectionSecrets,
  type DepositProofReferenceProvider,
} from '@fetanagent/deposit-reference-protection';
import { prepareCbeBirrReceiverRotation } from '@fetanagent/deposit-reference-protection/cbe-birr-receiver-rotation';

export type OwnerReceiverProvider = DepositProofReferenceProvider;
export type OwnerReceiverRotationReason =
  | 'account_rotation'
  | 'initial_configuration'
  | 'owner_correction'
  | 'provider_incident_recovery'
  | 'protection_upgrade';

export interface OwnerReceiverAccount {
  readonly accountHolderName: string;
  readonly customerDisplayName?: string;
  readonly accountReferenceMasked: string;
  readonly accountReference?: string;
  readonly activeFrom: string;
  readonly protectedReference: boolean;
  readonly providerCode: OwnerReceiverProvider;
  readonly providerDisplayName: string;
  readonly receiverRevisionId: string;
  readonly receiverStatus: 'active' | 'inactive';
  readonly retiredAt?: string;
  readonly revision: number;
  readonly rotationReason?: OwnerReceiverRotationReason;
}

export interface RotateOwnerReceiverAccountRequest {
  readonly accountHolderName: string;
  readonly accountReference: string;
  readonly providerCode: OwnerReceiverProvider;
  readonly requestId: string;
  readonly rotationReason: OwnerReceiverRotationReason;
}

export interface UpgradeOwnerCbeBirrReceiverProtectionRequest {
  readonly accountHolderName: string;
  readonly accountReference: string;
  readonly expectedVersion: number;
  readonly requestId: string;
}

export interface OwnerCbeBirrReceiverV2Revision {
  readonly accountReferenceMasked: string;
  readonly activeFrom: string;
  readonly lookupProtected: true;
  readonly receiverRevisionId: string;
  readonly receiverStatus: 'active';
  readonly revision: number;
  readonly rotationReason: 'protection_upgrade';
}

/** Point-in-time, nonsecret identity for a later guarded child-key provisioner. */
export interface OwnerCbeBirrProvisioningSnapshot {
  readonly receiverRevisionId: string;
  readonly receiverVersion: number;
  readonly protectionProfileVersion: 2;
  readonly encryptionKeyVersion: 2;
  readonly fingerprintKeyVersion: 2;
}

export interface OwnerReceiverDatabase {
  query(
    sql: string,
    values: readonly (boolean | number | string)[],
  ): Promise<{ readonly rows: readonly unknown[] }>;
}

export class OwnerReceiverAccountRejectedError extends Error {
  constructor() {
    super('The Owner receiver-account operation was rejected.');
    this.name = 'OwnerReceiverAccountRejectedError';
  }
}

export class OwnerReceiverAccountUnavailableError extends Error {
  constructor() {
    super('The Owner receiver-account operation is unavailable.');
    this.name = 'OwnerReceiverAccountUnavailableError';
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const HOLDER_PATTERN =
  /^[^\s\u0000-\u001f\u007f](?:[^\u0000-\u001f\u007f]{0,158}[^\s\u0000-\u001f\u007f])?$/u;
const CURRENT_MASK_PATTERN = /^\*\*\*[0-9]{4}$/u;
const LEGACY_MASK_PATTERN = /^\*\*\*\*[0-9]{4}$/u;
const LEGACY_SYNTHETIC_MASK = '****TEST';
const TELEBIRR_REFERENCE_PATTERN = /^[0-9]{9,24}$/u;
const CBE_BIRR_RECEIVER_PHONE_PATTERN = /^251[0-9]{9}$/u;
const CBE_BANK_ACCOUNT_PATTERN = /^1000[0-9]{9}$/u;
const PROVIDERS = new Set<OwnerReceiverProvider>(['cbe_birr', 'telebirr', 'cbe_bank']);
const ROTATION_REASONS = new Set<OwnerReceiverRotationReason>([
  'account_rotation',
  'initial_configuration',
  'owner_correction',
  'provider_incident_recovery',
  'protection_upgrade',
]);

/**
 * A CBE Birr receiver is a full Ethiopian wallet phone, not a local nine-digit value.
 * The official receipt lookup's PH selector needs the full value, but PH alone never
 * proves the receipt credited this receiver. Existing revisions are not rewritten.
 */
export function validOwnerReceiverAccountReference(
  providerCode: unknown,
  accountReference: unknown,
): boolean {
  if (typeof accountReference !== 'string') return false;
  return providerCode === 'cbe_birr'
    ? CBE_BIRR_RECEIVER_PHONE_PATTERN.test(accountReference)
    : providerCode === 'telebirr'
      ? TELEBIRR_REFERENCE_PATTERN.test(accountReference)
      : providerCode === 'cbe_bank'
        ? CBE_BANK_ACCOUNT_PATTERN.test(accountReference)
        : false;
}

const LIST_SQL = `
  select provider_code,
         provider_display_name,
         receiver_revision_id,
         revision,
         account_holder_name,
         account_reference_masked,
         receiver_status,
         active_from,
         retired_at,
         rotation_reason,
         protected_reference,
         app.customer_receiver_display_name(receiver_revision_id) as customer_display_name
    from app.list_owner_receiver_accounts($1::uuid)
`;
const LIST_LEGACY_SQL = `
  select provider_code, provider_display_name, receiver_revision_id, revision,
         account_holder_name, account_reference_masked, receiver_status,
         active_from, retired_at, rotation_reason, protected_reference
    from app.list_owner_receiver_accounts($1::uuid)
`;
const LIST_SENSITIVE_SQL = `
  select provider_code, provider_display_name, receiver_revision_id, revision,
         account_holder_name, account_reference_masked, receiver_status,
         active_from, retired_at, rotation_reason, protected_reference,
         account_reference_ciphertext, account_reference_fingerprint,
         app.customer_receiver_display_name(receiver_revision_id) as customer_display_name
    from app.list_owner_receiver_accounts_sensitive($1::uuid)
`;
const LIST_SENSITIVE_LEGACY_SQL = `
  select provider_code, provider_display_name, receiver_revision_id, revision,
         account_holder_name, account_reference_masked, receiver_status,
         active_from, retired_at, rotation_reason, protected_reference,
         account_reference_ciphertext, account_reference_fingerprint
    from app.list_owner_receiver_accounts_sensitive($1::uuid)
`;
const CUSTOMER_DISPLAY_NAME_AVAILABLE_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.customer_receiver_display_name(uuid)')::oid,
    'EXECUTE'), false) as available
`;

const ROTATE_SQL = `
  select provider_code,
         receiver_revision_id,
         revision,
         account_holder_name,
         account_reference_masked,
         receiver_status,
         active_from,
         retired_at,
         rotation_reason,
         protected_reference
    from app.rotate_owner_receiver_account(
      $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::text,
      $8::smallint, $9::smallint, $10::smallint, $11::text
    )
`;

const ROTATE_CBE_BIRR_V2_SQL = `
  select receiver_revision_id, revision, receiver_status, active_from, lookup_protected
    from app.rotate_owner_cbe_birr_receiver_lookup_v2(
      $1::uuid, $2::uuid, $3::uuid, $4::integer, $5::text, $6::text,
      $7::text, $8::text, $9::text, $10::text, $11::text, $12::text
    )
`;

const ROTATE_CBE_BANK_SQL = `
  select receiver_revision_id, revision, account_holder_name,
    account_reference_masked, receiver_status, active_from, retired_at
  from app.rotate_owner_cbe_bank_receiver(
    $1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text)
`;

const CBE_BIRR_PROVISIONING_SNAPSHOT_SQL = `
  select receiver_revision_id, receiver_version, protection_profile_version,
         encryption_key_version, fingerprint_key_version
    from app.inspect_owner_cbe_birr_provisioning_snapshot($1::uuid)
`;

const SET_CUSTOMER_DISPLAY_NAME_SQL = `
  select app.set_owner_receiver_customer_display_name(
    $1::uuid, $2::uuid, $3::uuid, $4::text
  ) as customer_display_name
`;

const CBE_BIRR_PROVISIONING_SNAPSHOT_COLUMNS = [
  'encryption_key_version',
  'fingerprint_key_version',
  'protection_profile_version',
  'receiver_revision_id',
  'receiver_version',
] as const;

function rowObject(row: unknown): Record<string, unknown> {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new OwnerReceiverAccountUnavailableError();
  }
  return row as Record<string, unknown>;
}

function isoDate(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new OwnerReceiverAccountUnavailableError();
  }
  return value.toISOString();
}

function receiverFromRow(
  rowValue: unknown,
  projection: 'history' | 'rotation',
  revealSecrets?: DepositReferenceProtectionSecrets,
): OwnerReceiverAccount | undefined {
  const row = rowObject(rowValue);
  if (row.receiver_revision_id === null) return undefined;
  const providerCode: OwnerReceiverProvider | undefined =
    row.provider_code === 'cbe_birr' ||
    row.provider_code === 'telebirr' ||
    row.provider_code === 'cbe_bank'
      ? row.provider_code
      : undefined;
  const expectedProviderDisplayName =
    providerCode === 'cbe_birr'
      ? 'CBE Birr'
      : providerCode === 'telebirr'
        ? 'TeleBirr'
        : providerCode === 'cbe_bank'
          ? 'CBE Bank'
          : undefined;
  if (
    providerCode === undefined ||
    expectedProviderDisplayName === undefined ||
    (projection === 'history' && row.provider_display_name !== expectedProviderDisplayName) ||
    typeof row.receiver_revision_id !== 'string' ||
    !UUID_PATTERN.test(row.receiver_revision_id) ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < 1 ||
    typeof row.account_holder_name !== 'string' ||
    !HOLDER_PATTERN.test(row.account_holder_name) ||
    (projection === 'history' &&
      row.customer_display_name !== null &&
      row.customer_display_name !== undefined &&
      (typeof row.customer_display_name !== 'string' ||
        !HOLDER_PATTERN.test(row.customer_display_name))) ||
    typeof row.account_reference_masked !== 'string' ||
    (!CURRENT_MASK_PATTERN.test(row.account_reference_masked) &&
      !LEGACY_MASK_PATTERN.test(row.account_reference_masked) &&
      row.account_reference_masked !== LEGACY_SYNTHETIC_MASK) ||
    (row.receiver_status !== 'active' && row.receiver_status !== 'inactive') ||
    typeof row.protected_reference !== 'boolean'
  ) {
    throw new OwnerReceiverAccountUnavailableError();
  }
  const active = row.receiver_status === 'active';
  const protectedReference = row.protected_reference;
  const currentMask = CURRENT_MASK_PATTERN.test(row.account_reference_masked as string);
  if (
    (active && row.retired_at !== null) ||
    (!active && !(row.retired_at instanceof Date)) ||
    (!currentMask && active) ||
    (!currentMask && protectedReference) ||
    (protectedReference && row.rotation_reason === null) ||
    (row.rotation_reason !== null &&
      (typeof row.rotation_reason !== 'string' ||
        !ROTATION_REASONS.has(row.rotation_reason as OwnerReceiverRotationReason)))
  ) {
    throw new OwnerReceiverAccountUnavailableError();
  }
  return {
    accountHolderName: row.account_holder_name,
    ...(projection === 'history' && typeof row.customer_display_name === 'string'
      ? { customerDisplayName: row.customer_display_name }
      : {}),
    accountReferenceMasked: row.account_reference_masked,
    ...(revealSecrets
      ? {
          accountReference: unprotectReceiverAccountReference({
            ciphertext: String(row.account_reference_ciphertext),
            fingerprint: String(row.account_reference_fingerprint),
            masked: row.account_reference_masked,
            provider: providerCode,
            secrets: revealSecrets,
          }),
        }
      : {}),
    activeFrom: isoDate(row.active_from),
    protectedReference,
    providerCode,
    providerDisplayName: expectedProviderDisplayName,
    receiverRevisionId: row.receiver_revision_id,
    receiverStatus: row.receiver_status,
    ...(row.retired_at instanceof Date ? { retiredAt: isoDate(row.retired_at) } : {}),
    revision: Number(row.revision),
    ...(typeof row.rotation_reason === 'string'
      ? { rotationReason: row.rotation_reason as OwnerReceiverRotationReason }
      : {}),
  };
}

function validateRotation(authUserId: string, request: RotateOwnerReceiverAccountRequest): void {
  if (
    !UUID_PATTERN.test(authUserId) ||
    !UUID_V4_PATTERN.test(request.requestId) ||
    !PROVIDERS.has(request.providerCode) ||
    !HOLDER_PATTERN.test(request.accountHolderName) ||
    !validOwnerReceiverAccountReference(request.providerCode, request.accountReference) ||
    !ROTATION_REASONS.has(request.rotationReason) ||
    request.rotationReason === 'protection_upgrade'
  ) {
    throw new OwnerReceiverAccountRejectedError();
  }
}

export class PostgresOwnerReceiverAccounts {
  constructor(
    private readonly database: OwnerReceiverDatabase,
    private readonly secrets: DepositReferenceProtectionSecrets,
    private readonly cbeBirrLookupSecrets?: DepositReferenceProtectionSecrets,
    private readonly revealFullReferences = false,
  ) {}

  async setCustomerDisplayName(
    authUserId: string,
    requestId: string,
    receiverRevisionId: string,
    customerDisplayName: string,
  ): Promise<string> {
    if (
      !UUID_PATTERN.test(authUserId) ||
      !UUID_V4_PATTERN.test(requestId) ||
      !UUID_PATTERN.test(receiverRevisionId) ||
      !HOLDER_PATTERN.test(customerDisplayName) ||
      customerDisplayName.length < 2
    ) {
      throw new OwnerReceiverAccountRejectedError();
    }
    try {
      const result = await this.database.query(SET_CUSTOMER_DISPLAY_NAME_SQL, [
        authUserId,
        requestId,
        receiverRevisionId,
        customerDisplayName,
      ]);
      const row = result.rows.length === 1 ? rowObject(result.rows[0]) : undefined;
      if (!row || row.customer_display_name !== customerDisplayName)
        throw new OwnerReceiverAccountUnavailableError();
      return customerDisplayName;
    } catch {
      throw new OwnerReceiverAccountUnavailableError();
    }
  }

  async list(authUserId: string): Promise<readonly OwnerReceiverAccount[]> {
    if (!UUID_PATTERN.test(authUserId)) throw new OwnerReceiverAccountRejectedError();
    try {
      const capability = await this.database.query(CUSTOMER_DISPLAY_NAME_AVAILABLE_SQL, []);
      const displayNameAvailable =
        capability.rows.length === 1 && rowObject(capability.rows[0])?.available === true;
      const result = await this.database.query(
        this.revealFullReferences
          ? displayNameAvailable
            ? LIST_SENSITIVE_SQL
            : LIST_SENSITIVE_LEGACY_SQL
          : displayNameAvailable
            ? LIST_SQL
            : LIST_LEGACY_SQL,
        [authUserId],
      );
      const receivers = result.rows
        .map((value) =>
          receiverFromRow(value, 'history', this.revealFullReferences ? this.secrets : undefined),
        )
        .filter((value) => value !== undefined);
      if (
        receivers.length > 100 ||
        new Set(receivers.map((receiver) => receiver.receiverRevisionId)).size !==
          receivers.length ||
        receivers
          .filter((receiver) => receiver.receiverStatus === 'active')
          .some((receiver, index, active) =>
            active.some(
              (other, otherIndex) =>
                otherIndex !== index && other.providerCode === receiver.providerCode,
            ),
          )
      ) {
        throw new OwnerReceiverAccountUnavailableError();
      }
      return Object.freeze(receivers.map((receiver) => Object.freeze(receiver)));
    } catch (error) {
      if (error instanceof OwnerReceiverAccountRejectedError) throw error;
      throw new OwnerReceiverAccountUnavailableError();
    }
  }

  async readCbeBirrProvisioningSnapshot(
    authUserId: string,
    approvedRevision: Readonly<{ receiverRevisionId: string; receiverVersion: number }>,
  ): Promise<OwnerCbeBirrProvisioningSnapshot> {
    const expectedRevisionId = approvedRevision?.receiverRevisionId;
    const expectedVersion = approvedRevision?.receiverVersion;
    if (
      !UUID_PATTERN.test(authUserId) ||
      typeof approvedRevision !== 'object' ||
      approvedRevision === null ||
      typeof expectedRevisionId !== 'string' ||
      !UUID_V4_PATTERN.test(expectedRevisionId) ||
      typeof expectedVersion !== 'number' ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1 ||
      expectedVersion > 2_147_483_647
    ) {
      throw new OwnerReceiverAccountRejectedError();
    }
    try {
      const result = await this.database.query(CBE_BIRR_PROVISIONING_SNAPSHOT_SQL, [authUserId]);
      const row = result.rows.length === 1 ? rowObject(result.rows[0]) : undefined;
      if (
        row === undefined ||
        Object.keys(row).sort().join(',') !== CBE_BIRR_PROVISIONING_SNAPSHOT_COLUMNS.join(',') ||
        typeof row.receiver_revision_id !== 'string' ||
        !UUID_V4_PATTERN.test(row.receiver_revision_id) ||
        row.receiver_revision_id !== expectedRevisionId ||
        typeof row.receiver_version !== 'number' ||
        !Number.isSafeInteger(row.receiver_version) ||
        row.receiver_version < 1 ||
        row.receiver_version > 2_147_483_647 ||
        row.receiver_version !== expectedVersion ||
        row.protection_profile_version !== 2 ||
        row.encryption_key_version !== 2 ||
        row.fingerprint_key_version !== 2
      ) {
        throw new OwnerReceiverAccountUnavailableError();
      }
      return Object.freeze({
        receiverRevisionId: row.receiver_revision_id,
        receiverVersion: row.receiver_version,
        protectionProfileVersion: 2,
        encryptionKeyVersion: 2,
        fingerprintKeyVersion: 2,
      });
    } catch {
      throw new OwnerReceiverAccountUnavailableError();
    }
  }

  async rotate(
    authUserId: string,
    request: RotateOwnerReceiverAccountRequest,
  ): Promise<OwnerReceiverAccount> {
    validateRotation(authUserId, request);
    try {
      if (request.providerCode === 'cbe_bank') {
        const protectedReference = protectReceiverAccountReference({
          provider: 'cbe_bank',
          reference: request.accountReference,
          secrets: this.secrets,
        });
        const result = await this.database.query(ROTATE_CBE_BANK_SQL, [
          authUserId,
          request.requestId,
          request.accountHolderName,
          protectedReference.ciphertext,
          protectedReference.fingerprint,
          protectedReference.masked,
          request.rotationReason,
        ]);
        const row = result.rows.length === 1 ? rowObject(result.rows[0]) : undefined;
        if (
          !row ||
          typeof row.receiver_revision_id !== 'string' ||
          !UUID_PATTERN.test(row.receiver_revision_id)
        )
          throw new OwnerReceiverAccountUnavailableError();
        const saved = (await this.list(authUserId)).find(
          (receiver) => receiver.receiverRevisionId === row.receiver_revision_id,
        );
        if (
          !saved ||
          saved.providerCode !== 'cbe_bank' ||
          saved.accountHolderName !== request.accountHolderName ||
          saved.accountReferenceMasked !== protectedReference.masked ||
          saved.rotationReason !== request.rotationReason ||
          !saved.protectedReference
        )
          throw new OwnerReceiverAccountUnavailableError();
        return Object.freeze(saved);
      }
      if (request.providerCode === 'cbe_birr') {
        if (!this.cbeBirrLookupSecrets) throw new OwnerReceiverAccountUnavailableError();
        const history = await this.list(authUserId);
        const cbeHistory = history.filter((receiver) => receiver.providerCode === 'cbe_birr');
        const priorRequest = cbeHistory.find(
          (receiver) => receiver.receiverRevisionId === request.requestId,
        );
        const expectedVersion =
          priorRequest?.revision ??
          Math.max(0, ...cbeHistory.map((receiver) => receiver.revision)) + 1;
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion > 2_147_483_647)
          throw new OwnerReceiverAccountUnavailableError();
        const prepared = prepareCbeBirrReceiverRotation({
          receiverRevisionId: request.requestId,
          receiverVersion: expectedVersion,
          receiverPhone: request.accountReference,
          referenceSecrets: this.secrets,
          lookupSecrets: this.cbeBirrLookupSecrets,
        });
        const result = await this.database.query(ROTATE_CBE_BIRR_V2_SQL, [
          authUserId,
          request.requestId,
          request.requestId,
          expectedVersion,
          request.accountHolderName,
          prepared.reference.ciphertext,
          prepared.reference.fingerprint,
          prepared.reference.masked,
          prepared.lookup.ciphertext,
          prepared.lookup.fingerprint,
          prepared.lookup.masked,
          request.rotationReason,
        ]);
        const row = result.rows.length === 1 ? rowObject(result.rows[0]) : undefined;
        if (
          !row ||
          row.receiver_revision_id !== request.requestId ||
          row.revision !== expectedVersion ||
          row.lookup_protected !== true
        )
          throw new OwnerReceiverAccountUnavailableError();
        const receiver = (await this.list(authUserId)).find(
          (entry) => entry.receiverRevisionId === request.requestId,
        );
        if (
          !receiver ||
          receiver.providerCode !== 'cbe_birr' ||
          receiver.accountHolderName !== request.accountHolderName ||
          receiver.accountReferenceMasked !== prepared.reference.masked ||
          receiver.rotationReason !== request.rotationReason ||
          !receiver.protectedReference
        )
          throw new OwnerReceiverAccountUnavailableError();
        return Object.freeze(receiver);
      }
      const protectedReference = protectReceiverAccountReference({
        provider: request.providerCode,
        reference: request.accountReference,
        secrets: this.secrets,
      });
      const result = await this.database.query(ROTATE_SQL, [
        authUserId,
        request.requestId,
        request.providerCode,
        request.accountHolderName,
        protectedReference.ciphertext,
        protectedReference.fingerprint,
        protectedReference.masked,
        protectedReference.profileVersion,
        protectedReference.keyVersion,
        1,
        request.rotationReason,
      ]);
      // The rotation function returns the provider code, not the display-name column in history.
      // Derive its public label from the validated provider code without misreporting a committed save.
      const receiver =
        result.rows.length === 1 ? receiverFromRow(result.rows[0], 'rotation') : undefined;
      if (
        !receiver ||
        receiver.providerCode !== request.providerCode ||
        receiver.accountHolderName !== request.accountHolderName ||
        receiver.rotationReason !== request.rotationReason ||
        !receiver.protectedReference
      ) {
        throw new OwnerReceiverAccountUnavailableError();
      }
      return Object.freeze(receiver);
    } catch (error) {
      if (error instanceof OwnerReceiverAccountRejectedError) throw error;
      throw new OwnerReceiverAccountUnavailableError();
    }
  }

  async upgradeCbeBirrProtection(
    authUserId: string,
    request: UpgradeOwnerCbeBirrReceiverProtectionRequest,
  ): Promise<OwnerCbeBirrReceiverV2Revision> {
    if (
      !UUID_PATTERN.test(authUserId) ||
      !UUID_V4_PATTERN.test(request.requestId) ||
      !HOLDER_PATTERN.test(request.accountHolderName) ||
      request.accountHolderName.length < 2 ||
      !validOwnerReceiverAccountReference('cbe_birr', request.accountReference) ||
      !Number.isInteger(request.expectedVersion) ||
      request.expectedVersion < 1 ||
      request.expectedVersion > 2_147_483_647
    ) {
      throw new OwnerReceiverAccountRejectedError();
    }
    if (!this.cbeBirrLookupSecrets) throw new OwnerReceiverAccountUnavailableError();
    try {
      // The request UUID is the revision UUID, so a retry presents the same immutable identity.
      // SQL checks the expected version and the active v1 receiver fingerprint atomically.
      const prepared = prepareCbeBirrReceiverRotation({
        receiverRevisionId: request.requestId,
        receiverVersion: request.expectedVersion,
        receiverPhone: request.accountReference,
        referenceSecrets: this.secrets,
        lookupSecrets: this.cbeBirrLookupSecrets,
      });
      const result = await this.database.query(ROTATE_CBE_BIRR_V2_SQL, [
        authUserId,
        request.requestId,
        request.requestId,
        request.expectedVersion,
        request.accountHolderName,
        prepared.reference.ciphertext,
        prepared.reference.fingerprint,
        prepared.reference.masked,
        prepared.lookup.ciphertext,
        prepared.lookup.fingerprint,
        prepared.lookup.masked,
        'protection_upgrade',
      ]);
      const row = result.rows.length === 1 ? rowObject(result.rows[0]) : undefined;
      if (
        !row ||
        row.receiver_revision_id !== request.requestId ||
        row.revision !== request.expectedVersion ||
        row.receiver_status !== 'active' ||
        row.lookup_protected !== true
      ) {
        throw new OwnerReceiverAccountUnavailableError();
      }
      return Object.freeze({
        accountReferenceMasked: prepared.reference.masked,
        activeFrom: isoDate(row.active_from),
        lookupProtected: true,
        receiverRevisionId: request.requestId,
        receiverStatus: 'active',
        revision: request.expectedVersion,
        rotationReason: 'protection_upgrade',
      });
    } catch {
      throw new OwnerReceiverAccountUnavailableError();
    }
  }
}
