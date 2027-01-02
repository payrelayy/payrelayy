import type { ApiConfig } from '@fetanagent/config/api';
import type { TelegramPrivateActionResult } from '@fetanagent/contracts';
import {
  protectCbeBankV2Token,
  protectDepositProofReference,
} from '@fetanagent/deposit-reference-protection';

import { createTelegramActionSemanticHmac } from './telegram-action-capability.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const REFERENCE = /^[A-Z0-9]{8,32}$/u;
const FT = /^FT[A-Z0-9]{10}$/u;
const STATUSES = new Set([
  'pending_source',
  'review_pending',
  'duplicate_review',
  'duplicate_payment',
  'source_unavailable',
]);
const DUPLICATES = new Set(['none', 'already_claimed', 'candidate_conflict']);

export const CAPTURE_TELEGRAM_ONEWIN_PAYMENT_CANDIDATE_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_telegram_onewin_payment_candidate(
    $1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,
    $7::smallint,$8::smallint,$9::text,$10::text,$11::text
  )
`;
export const CAPTURE_LEASED_TELEGRAM_ONEWIN_MEDIA_CANDIDATE_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_leased_telegram_onewin_media_candidate(
    $1::bigint,$2::uuid,$3::text,$4::text,$5::text,$6::text,
    $7::smallint,$8::smallint,$9::text,$10::text,$11::text
  )
`;
export const CAPTURE_LEASED_TELEGRAM_ONEWIN_COMBINED_MEDIA_CANDIDATE_SQL = `
  select candidate_id, proof_status, submitted_at, request_replayed, duplicate_state
  from app.capture_leased_telegram_onewin_combined_media_candidate(
    $1::bigint,$2::uuid,$3::text,$4::text,$5::text,$6::text,
    $7::smallint,$8::smallint,$9::text,$10::text,$11::text
  )
`;

export interface OnewinCandidateDatabase {
  query(query: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

/** A bound customer reference nominates evidence; it cannot claim a transfer or credit 1win. */
export async function captureTelegramOnewinPaymentCandidate(
  database: OnewinCandidateDatabase,
  originInboundEventId: string,
  paymentSessionId: string,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
  transactionReference: string,
  config: ApiConfig,
  v2Token?: string,
  lease?: { readonly updateId: string; readonly leaseToken: string },
  combinedLease?: {
    readonly updateId: string;
    readonly leaseToken: string;
    readonly parentRequestId: string;
  },
): Promise<Extract<TelegramPrivateActionResult, { outcome: 'onewin_payment_candidate_received' }>> {
  const runtime = config.telegramPlayerActionRuntime;
  const reference = transactionReference.toUpperCase();
  if (
    !runtime.enabled ||
    !runtime.onewinCustomerFlowEnabled ||
    runtime.deploymentTarget !== 'production' ||
    config.financialActionsMode !== 'live' ||
    !config.telegramActionCapability.enabled ||
    runtime.depositProofReferenceProfileVersion !== 2 ||
    !UUID.test(originInboundEventId) ||
    !UUID.test(paymentSessionId) ||
    !REFERENCE.test(reference) ||
    (providerCode === 'cbe_bank' && !FT.test(reference)) ||
    (v2Token !== undefined && providerCode !== 'cbe_bank') ||
    (lease !== undefined && combinedLease !== undefined) ||
    (combinedLease !== undefined && !UUID.test(combinedLease.parentRequestId))
  )
    throw new Error('The 1win payment candidate intake is unavailable.');
  const secrets = {
    encryptionSecret: runtime.depositProofReferenceEncryptionMasterSecret,
    fingerprintSecret: runtime.depositProofReferenceFingerprintMasterSecret,
  };
  const protectedReference = protectDepositProofReference({
    provider: providerCode,
    reference,
    secrets,
  });
  const protectedV2Token =
    v2Token === undefined
      ? undefined
      : protectCbeBankV2Token({
          token: v2Token,
          referenceFingerprint: protectedReference.fingerprint,
          secrets,
        });
  const semanticHmac = createTelegramActionSemanticHmac({
    consumer:
      combinedLease === undefined
        ? 'capture_telegram_onewin_payment_candidate'
        : 'capture_leased_telegram_onewin_combined_media_candidate',
    originInboundEventId,
    paymentSessionId: combinedLease?.parentRequestId ?? paymentSessionId,
    providerCode,
    referenceFingerprint: protectedReference.fingerprint,
    referenceMasked: protectedReference.masked,
    keyVersion: protectedReference.keyVersion,
    profileVersion: runtime.depositProofReferenceProfileVersion,
    ...(protectedV2Token === undefined ? {} : { v2TokenFingerprint: protectedV2Token.fingerprint }),
    semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
  });
  const response = await database.query(
    combinedLease !== undefined
      ? CAPTURE_LEASED_TELEGRAM_ONEWIN_COMBINED_MEDIA_CANDIDATE_SQL
      : lease === undefined
        ? CAPTURE_TELEGRAM_ONEWIN_PAYMENT_CANDIDATE_SQL
        : CAPTURE_LEASED_TELEGRAM_ONEWIN_MEDIA_CANDIDATE_SQL,
    [
      ...(combinedLease !== undefined
        ? [combinedLease.updateId, combinedLease.leaseToken]
        : lease === undefined
          ? [originInboundEventId, paymentSessionId]
          : [lease.updateId, lease.leaseToken]),
      providerCode,
      protectedReference.ciphertext,
      protectedReference.fingerprint,
      protectedReference.masked,
      protectedReference.keyVersion,
      runtime.depositProofReferenceProfileVersion,
      semanticHmac,
      protectedV2Token?.ciphertext ?? null,
      protectedV2Token?.fingerprint ?? null,
    ],
  );
  const row = response.rows[0];
  if (
    response.rows.length !== 1 ||
    typeof row !== 'object' ||
    row === null ||
    Array.isArray(row) ||
    Object.keys(row).length !== 5 ||
    !('candidate_id' in row) ||
    typeof row.candidate_id !== 'string' ||
    !UUID.test(row.candidate_id) ||
    !('proof_status' in row) ||
    !STATUSES.has(String(row.proof_status)) ||
    !('submitted_at' in row) ||
    !(row.submitted_at instanceof Date) ||
    Number.isNaN(row.submitted_at.getTime()) ||
    !('request_replayed' in row) ||
    typeof row.request_replayed !== 'boolean' ||
    !('duplicate_state' in row) ||
    !DUPLICATES.has(String(row.duplicate_state)) ||
    (row.proof_status === 'duplicate_review' && row.duplicate_state === 'none') ||
    (row.proof_status !== 'duplicate_review' &&
      row.proof_status !== 'duplicate_payment' &&
      row.duplicate_state !== 'none')
  )
    throw new Error('The 1win payment candidate intake is unavailable.');
  return {
    version: 1,
    outcome: 'onewin_payment_candidate_received',
    providerCode,
    status: row.proof_status as
      | 'pending_source'
      | 'review_pending'
      | 'duplicate_review'
      | 'duplicate_payment'
      | 'source_unavailable',
    duplicateState: row.duplicate_state as 'none' | 'already_claimed' | 'candidate_conflict',
    requestReplayed: row.request_replayed,
  };
}
