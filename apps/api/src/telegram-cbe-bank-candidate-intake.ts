import type { ApiConfig } from '@fetanagent/config/api';
import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import {
  protectCbeBankV2Token,
  protectDepositProofReference,
} from '@fetanagent/deposit-reference-protection';

import { createTelegramActionSemanticHmac } from './telegram-action-capability.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const FT = /^FT[A-Z0-9]{10}$/u;
const STATUSES = new Set(['pending_lookup', 'already_used']);
const DUPLICATE_STATES = new Set([
  'none',
  'credited',
  'same_account_pending',
  'other_account_pending',
  'closed',
  'recorded_elsewhere',
  'owner_review',
  'pdf_alternate_needed',
  'v2_alternate_needed',
  'both_sources_unavailable',
]);
const FOLLOWUP_LOCK_RETRY_DELAYS_MS = [100, 200, 400, 800, 1_600, 1_600] as const;

function isLookupLockBusy(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '55P03';
}

export const CAPTURE_TELEGRAM_CBE_BANK_CANDIDATE_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_cbe_bank_candidate(
    $1::uuid,$2::text,$3::text,$4::text,$5::text,
    $6::smallint,$7::smallint,$8::text
  )
`;

export const CAPTURE_TELEGRAM_CBE_BANK_V2_CANDIDATE_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_cbe_bank_v2_candidate(
    $1::uuid,$2::text,$3::text,$4::text,$5::text,
    $6::smallint,$7::smallint,$8::text,$9::text,$10::text
  )
`;

// Optional during rollout: the new function is staged without a grant, then
// enabled only after the replacement API passes its exact-grant preflight.
export const CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_cbe_bank_v2_candidate_with_followup(
    $1::uuid,$2::text,$3::text,$4::text,$5::text,
    $6::smallint,$7::smallint,$8::text,$9::text,$10::text
  )
`;

// The new guarded routes are granted only after the API and lookup worker are
// compatible. Until then the existing capture functions remain the live path.
export const CAPTURE_TELEGRAM_CBE_BANK_EXPLICIT_RETRY_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
    $1::uuid,$2::text,$3::text,$4::text,$5::text,
    $6::smallint,$7::smallint,$8::text
  )
`;

export const CAPTURE_TELEGRAM_CBE_BANK_V2_EXPLICIT_RETRY_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
    $1::uuid,$2::text,$3::text,$4::text,$5::text,
    $6::smallint,$7::smallint,$8::text,$9::text,$10::text
  )
`;

export interface CbeBankCandidateDatabase {
  query(query: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

type Action = Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_proof_command' }>;

/** A protected FT enters the durable lookup queue; no customer material supplies payment facts. */
export async function captureTelegramCbeBankCandidate(
  database: CbeBankCandidateDatabase,
  originInboundEventId: string,
  action: Action,
  config: ApiConfig,
  v2Token?: string,
  v2FollowupAvailable = false,
  explicitRetryAvailable = false,
): Promise<TelegramPrivateActionResult> {
  const runtime = config.telegramPlayerActionRuntime;
  if (
    !runtime.enabled ||
    !runtime.cbeBankCandidateEnabled ||
    !runtime.receiverSmsCandidateProductionEnabled ||
    runtime.deploymentTarget !== 'production' ||
    config.financialActionsMode !== 'live' ||
    !config.telegramActionCapability.enabled ||
    action.providerCode !== 'cbe_bank' ||
    !UUID.test(originInboundEventId) ||
    !FT.test(action.transactionReference)
  ) {
    throw new Error('CBE Bank candidate intake is unavailable.');
  }
  const protectedReference = protectDepositProofReference({
    provider: 'cbe_bank',
    reference: action.transactionReference,
    secrets: {
      encryptionSecret: runtime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret: runtime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  const semanticHmac = createTelegramActionSemanticHmac({
    consumer: 'capture_telegram_cbe_bank_candidate',
    originInboundEventId,
    playerId: action.playerId,
    providerCode: 'cbe_bank',
    referenceFingerprint: protectedReference.fingerprint,
    referenceMasked: protectedReference.masked,
    keyVersion: protectedReference.keyVersion,
    profileVersion: runtime.depositProofReferenceProfileVersion,
    semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
  });
  const protectedV2Token = v2Token
    ? protectCbeBankV2Token({
        token: v2Token,
        referenceFingerprint: protectedReference.fingerprint,
        secrets: {
          encryptionSecret: runtime.depositProofReferenceEncryptionMasterSecret,
          fingerprintSecret: runtime.depositProofReferenceFingerprintMasterSecret,
        },
      })
    : undefined;
  const query = explicitRetryAvailable
    ? protectedV2Token
      ? CAPTURE_TELEGRAM_CBE_BANK_V2_EXPLICIT_RETRY_SQL
      : CAPTURE_TELEGRAM_CBE_BANK_EXPLICIT_RETRY_SQL
    : protectedV2Token
      ? v2FollowupAvailable
        ? CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL
        : CAPTURE_TELEGRAM_CBE_BANK_V2_CANDIDATE_SQL
      : CAPTURE_TELEGRAM_CBE_BANK_CANDIDATE_SQL;
  const values = [
    originInboundEventId,
    action.playerId,
    protectedReference.ciphertext,
    protectedReference.fingerprint,
    protectedReference.masked,
    protectedReference.keyVersion,
    runtime.depositProofReferenceProfileVersion,
    semanticHmac,
    ...(protectedV2Token ? [protectedV2Token.ciphertext, protectedV2Token.fingerprint] : []),
  ];
  let result: { readonly rows: readonly unknown[] };
  let retries = 0;
  for (;;) {
    try {
      result = await database.query(query, values);
      break;
    } catch (error) {
      if (
        !(explicitRetryAvailable || (protectedV2Token && v2FollowupAvailable)) ||
        !isLookupLockBusy(error) ||
        retries >= FOLLOWUP_LOCK_RETRY_DELAYS_MS.length
      ) {
        throw error;
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, FOLLOWUP_LOCK_RETRY_DELAYS_MS[retries++]),
      );
    }
  }
  const row = result.rows[0];
  if (
    result.rows.length !== 1 ||
    typeof row !== 'object' ||
    row === null ||
    Array.isArray(row) ||
    Object.keys(row).length !== 5 ||
    !('candidate_id' in row) ||
    typeof row.candidate_id !== 'string' ||
    !UUID.test(row.candidate_id) ||
    !('proof_status' in row) ||
    typeof row.proof_status !== 'string' ||
    !STATUSES.has(row.proof_status) ||
    !('submitted_at' in row) ||
    !(row.submitted_at instanceof Date) ||
    Number.isNaN(row.submitted_at.getTime()) ||
    !('request_replayed' in row) ||
    typeof row.request_replayed !== 'boolean' ||
    !('duplicate_state' in row) ||
    typeof row.duplicate_state !== 'string' ||
    !DUPLICATE_STATES.has(row.duplicate_state)
  ) {
    throw new Error('CBE Bank candidate intake is unavailable.');
  }
  return {
    version: 1,
    outcome: 'cbe_bank_candidate_received',
    providerCode: 'cbe_bank',
    providerName: 'CBE Bank',
    matchStatus: row.proof_status as 'pending_lookup' | 'already_used',
    ...(row.duplicate_state === 'none'
      ? {}
      : {
          duplicateState: row.duplicate_state as
            | 'credited'
            | 'same_account_pending'
            | 'other_account_pending'
            | 'closed'
            | 'recorded_elsewhere'
            | 'owner_review'
            | 'pdf_alternate_needed'
            | 'v2_alternate_needed'
            | 'both_sources_unavailable',
        }),
  };
}
