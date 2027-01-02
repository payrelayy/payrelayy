import type {
  CbeBankLookupCompletion,
  CbeBankLookupJob,
  CbeBankLookupQueue,
} from '@fetanagent/cbe-bank-receipt';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HEX = /^[0-9a-f]{64}$/u;
const CIPHERTEXT =
  /^v2[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$/u;
const RECEIVER_CIPHERTEXT =
  /^receiver-v1[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{12,32}$/u;
const V2_CIPHERTEXT =
  /^cbe-bank-v2-token-v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{26,90}$/u;

export interface CbeBankDatabase {
  query(query: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Shared strict source-row parser for platform-specific CBE Bank queues. */
export function jobFromRow(value: unknown): CbeBankLookupJob {
  const row = record(value);
  const hasV2Columns =
    row !== undefined &&
    Object.hasOwn(row, 'v2_token_ciphertext') &&
    Object.hasOwn(row, 'v2_token_fingerprint');
  const hasSourceKind = row !== undefined && Object.hasOwn(row, 'source_kind');
  if (
    !row ||
    Object.keys(row).sort().join() !==
      (hasSourceKind
        ? 'candidate_id,lease_token,receiver_revisions,reference_ciphertext,reference_fingerprint,reference_masked,source_kind,v2_token_ciphertext,v2_token_fingerprint'
        : hasV2Columns
          ? 'candidate_id,lease_token,receiver_revisions,reference_ciphertext,reference_fingerprint,reference_masked,v2_token_ciphertext,v2_token_fingerprint'
          : 'candidate_id,lease_token,receiver_revisions,reference_ciphertext,reference_fingerprint,reference_masked') ||
    (hasSourceKind && (!hasV2Columns || (row.source_kind !== 'pdf' && row.source_kind !== 'v2'))) ||
    typeof row.candidate_id !== 'string' ||
    !UUID.test(row.candidate_id) ||
    typeof row.lease_token !== 'string' ||
    !UUID.test(row.lease_token) ||
    typeof row.reference_ciphertext !== 'string' ||
    !CIPHERTEXT.test(row.reference_ciphertext) ||
    typeof row.reference_fingerprint !== 'string' ||
    !HEX.test(row.reference_fingerprint) ||
    typeof row.reference_masked !== 'string' ||
    !/^\*{3}[A-Z0-9]{4}$/u.test(row.reference_masked) ||
    !Array.isArray(row.receiver_revisions) ||
    row.receiver_revisions.length < 1 ||
    row.receiver_revisions.length > 8 ||
    (hasV2Columns && (row.v2_token_ciphertext === null) !== (row.v2_token_fingerprint === null)) ||
    (hasSourceKind && row.source_kind === 'pdf' && row.v2_token_ciphertext !== null) ||
    (hasSourceKind && row.source_kind === 'v2' && row.v2_token_ciphertext === null) ||
    (hasV2Columns &&
      row.v2_token_ciphertext !== null &&
      (typeof row.v2_token_ciphertext !== 'string' ||
        !V2_CIPHERTEXT.test(row.v2_token_ciphertext) ||
        typeof row.v2_token_fingerprint !== 'string' ||
        !HEX.test(row.v2_token_fingerprint)))
  )
    throw new Error('CBE Bank lookup row is unavailable.');
  const receivers = row.receiver_revisions.map((value: unknown) => {
    const receiver = record(value);
    if (
      !receiver ||
      Object.keys(receiver).sort().join() !==
        'active,ciphertext,fingerprint,holderName,id,masked,version' ||
      typeof receiver.id !== 'string' ||
      !UUID.test(receiver.id) ||
      !Number.isSafeInteger(receiver.version) ||
      (receiver.version as number) < 1 ||
      typeof receiver.ciphertext !== 'string' ||
      !RECEIVER_CIPHERTEXT.test(receiver.ciphertext) ||
      typeof receiver.fingerprint !== 'string' ||
      !HEX.test(receiver.fingerprint) ||
      typeof receiver.masked !== 'string' ||
      !/^\*{3}[0-9]{4}$/u.test(receiver.masked) ||
      typeof receiver.holderName !== 'string' ||
      receiver.holderName.trim().length < 3 ||
      receiver.holderName.length > 160 ||
      typeof receiver.active !== 'boolean'
    )
      throw new Error('CBE Bank receiver row is unavailable.');
    return {
      id: receiver.id,
      version: receiver.version as number,
      ciphertext: receiver.ciphertext,
      fingerprint: receiver.fingerprint,
      masked: receiver.masked,
      holderName: receiver.holderName,
      active: receiver.active,
    };
  });
  return {
    candidateId: row.candidate_id,
    leaseToken: row.lease_token,
    referenceCiphertext: row.reference_ciphertext,
    referenceFingerprint: row.reference_fingerprint,
    referenceMasked: row.reference_masked,
    ...(typeof row.v2_token_ciphertext === 'string' && typeof row.v2_token_fingerprint === 'string'
      ? {
          v2TokenCiphertext: row.v2_token_ciphertext,
          v2TokenFingerprint: row.v2_token_fingerprint,
        }
      : {}),
    ...(hasSourceKind ? { sourceKind: row.source_kind as 'pdf' | 'v2' } : {}),
    receivers,
  };
}

/** Source role has only claim and complete. It cannot make a claim or enqueue credit. */
export function createCbeBankPostgresLookupQueue(database: CbeBankDatabase): CbeBankLookupQueue {
  return {
    async claim() {
      const version = await database.query(
        `select coalesce(pg_catalog.has_function_privilege(current_user,
          pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v3()'),
          'EXECUTE'),false) as v3_available,
          coalesce(pg_catalog.has_function_privilege(current_user,
          pg_catalog.to_regprocedure('app.claim_cbe_bank_lookup_job_v2()'),
          'EXECUTE'),false) as v2_available`,
        [],
      );
      const state = record(version.rows[0]);
      if (
        version.rows.length !== 1 ||
        !state ||
        Object.keys(state).join() !== 'v3_available,v2_available' ||
        typeof state.v3_available !== 'boolean' ||
        typeof state.v2_available !== 'boolean'
      )
        throw new Error('CBE Bank lookup source version is unavailable.');
      const result = await database.query(
        state.v3_available
          ? 'select * from app.claim_cbe_bank_lookup_job_v3()'
          : state.v2_available
            ? 'select * from app.claim_cbe_bank_lookup_job_v2()'
            : 'select * from app.claim_cbe_bank_lookup_job()',
        [],
      );
      if (result.rows.length === 0) return undefined;
      if (result.rows.length !== 1) throw new Error('CBE Bank lookup claim is unavailable.');
      return jobFromRow(result.rows[0]);
    },
    async complete(candidateId: string, leaseToken: string, completion: CbeBankLookupCompletion) {
      if (!UUID.test(candidateId) || !UUID.test(leaseToken))
        throw new Error('CBE Bank lookup completion is unavailable.');
      const found = completion.kind === 'found' || completion.kind === 'old_receiver';
      const review = completion.kind === 'review';
      const result = await database.query(
        `select app.complete_cbe_bank_lookup_job(
          $1::uuid,$2::uuid,$3::text,$4::uuid,$5::integer,
          $6::bigint,$7::timestamptz,$8::text,$9::text) as outcome`,
        [
          candidateId,
          leaseToken,
          completion.kind,
          found ? completion.receiverId : null,
          found ? completion.receiverVersion : null,
          found ? completion.amountMinor : null,
          found ? completion.occurredAt : null,
          found ? completion.pdfSha256 : null,
          review ? completion.reason : null,
        ],
      );
      const row = record(result.rows[0]);
      if (
        result.rows.length !== 1 ||
        !row ||
        Object.keys(row).join() !== 'outcome' ||
        !['verified', 'retry_wait', 'held_review'].includes(String(row.outcome))
      )
        throw new Error('CBE Bank lookup completion is unavailable.');
    },
  };
}

/** Independent settlement role can process verified rows, but never read FT or receiver secrets. */
export function createCbeBankPostgresSettlementQueue(database: CbeBankDatabase) {
  return {
    async settle(): Promise<'idle' | 'settled' | 'held_review'> {
      const result = await database.query(
        'select app.settle_next_cbe_bank_verified() as outcome',
        [],
      );
      const row = record(result.rows[0]);
      if (
        result.rows.length !== 1 ||
        !row ||
        Object.keys(row).join() !== 'outcome' ||
        !['idle', 'settled', 'held_review'].includes(String(row.outcome))
      )
        throw new Error('CBE Bank settlement is unavailable.');
      return row.outcome as 'idle' | 'settled' | 'held_review';
    },
  };
}
