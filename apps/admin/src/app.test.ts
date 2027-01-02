import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  OWNER_CONTROL_DATABASE_TARGETS,
  OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE,
  type OwnerControlDeploymentTarget,
  loadOwnerControlConfig,
} from '@fetanagent/config/owner-control';
import { describe, expect, it, vi } from 'vitest';

import { buildOwnerControlApp as buildOwnerControlAppProduction } from './app.js';
import { OwnerAuthenticationRejectedError } from './owner-auth.js';
import {
  OwnerKemerbetReadinessCohortRejectedError,
  type OwnerKemerbetReadinessCohortControl,
  type OwnerKemerbetReadinessCohortReceipt,
} from './owner-kemerbet-readiness-cohort.js';
import {
  OwnerKemerbetSessionRejectedError,
  type OwnerKemerbetSessionControl,
  type OwnerKemerbetSessionStatus,
} from './owner-kemerbet-session-control.js';
import { OWNER_DASHBOARD_JAVASCRIPT } from './owner-dashboard.js';
import { OwnerManualPaymentConflictError } from './owner-manual-payments.js';
import { OwnerOnewinRouteConflictError } from './owner-onewin-route-control.js';
import { OwnerKemerbetRouteConflictError } from './owner-kemerbet-route-control.js';
import {
  OwnerCompanionDevicePairingNotReadyError,
  type OwnerCompanionDevicePairingReceipt,
} from './owner-companion-device-pairing.js';
import {
  OwnerCompanionLookupNotReadyError,
  type OwnerCompanionLookupIssueReceipt,
  type OwnerCompanionLookupStatus,
} from './owner-companion-exact-five-lookup.js';
import {
  OwnerPrivateLivePilotRejectedError,
  OwnerPrivateLivePilotUnavailableError,
  type PrivateLivePilotStatus,
} from './owner-private-live-pilot.js';
import {
  OwnerTelebirrDevicePairingNotReadyError,
  type OwnerTelebirrDevicePairingReceipt,
} from './owner-telebirr-device-pairing.js';
import type { OwnerControlPostgresRuntime } from './postgres-runtime.js';

const authUserId = '11111111-1111-4111-8111-111111111111';
const inviteId = '22222222-2222-4222-8222-222222222222';
const pilotRevisionId = '33333333-3333-4333-8333-333333333333';
const pilotRequestId = '55555555-5555-4555-8555-555555555555';
const telebirrPairingPackage =
  'fetanagent-pairing-v1.' +
  Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      pairingId: '66666666-6666-4666-8666-666666666666',
      pairingNonceDigest: `sha256:${'b'.repeat(64)}`,
      expiresAt: '2026-09-04T12:10:00.000Z',
    }),
    'utf8',
  ).toString('base64url');
const companionPairingPackage =
  'fetanagent-companion-pairing-v1.' +
  Buffer.from(JSON.stringify({ pairingOnly: true, transferDisabled: true }), 'utf8').toString(
    'base64url',
  );
const bearer =
  'header.' +
  Buffer.from(
    JSON.stringify({
      sub: authUserId,
      session_id: '99999999-9999-4999-8999-999999999999',
    }),
  ).toString('base64url') +
  '.signature-with-safe-characters';
const receiverEncryptionMaster = 'c'.repeat(64);
const receiverFingerprintMaster = 'd'.repeat(64);
const cbeLookupEncryptionMaster = 'e'.repeat(64);
const cbeLookupFingerprintMaster = 'f'.repeat(64);
const receiverMasterProfile = JSON.stringify({
  encryptionMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from(receiverEncryptionMaster, 'hex'))
    .digest('hex')}`,
  fingerprintMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from(receiverFingerprintMaster, 'hex'))
    .digest('hex')}`,
  version: 2,
});

describe('separate read-only 1win Owner reviews', () => {
  it('requires Owner authentication and a dedicated read projection', async () => {
    const list = vi.fn(async (_limit: number, _offset: number) => []);
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ onewinPaymentReviews: { list } }),
    });
    try {
      const path = '/v1/owner/onewin-payment-reviews?limit=25&offset=0';
      expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: path + '&extra=1',
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const response = await app.inject({
        method: 'GET',
        url: path,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toContain('no-store');
      expect(response.json()).toEqual({ cases: [] });
      expect(list).toHaveBeenCalledWith(25, 0);
    } finally {
      await app.close();
    }
  });

  it('guards separate two-stage 1win manual decisions and completion', async () => {
    const caseId = '33333333-3333-4333-8333-333333333333';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const decide = vi.fn(async () => ({ caseId, status: 'awaiting_manual_credit' as const }));
    const complete = vi.fn(async () => ({ caseId, status: 'resolved' as const }));
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ onewinPaymentReviews: { list: async () => [], decide, complete } }),
    });
    const decisionUrl = `/v1/owner/onewin-payment-reviews/${caseId}/decision`;
    const completeUrl = `/v1/owner/onewin-payment-reviews/${caseId}/complete`;
    const headers = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-onewin-review-v1',
      'x-idempotency-key': requestId,
    };
    try {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: decisionUrl,
            payload: { decision: 'approve', reason: null, requestId, confirmed: true },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: decisionUrl,
            headers: { ...headers, 'x-fetanagent-owner-csrf': 'owner-manual-payment-v1' },
            payload: { decision: 'approve', reason: null, requestId, confirmed: true },
          })
        ).statusCode,
      ).toBe(400);
      expect(decide).not.toHaveBeenCalled();
      const approved = await app.inject({
        method: 'POST',
        url: decisionUrl,
        headers,
        payload: { decision: 'approve', reason: null, requestId, confirmed: true },
      });
      expect(approved.statusCode).toBe(200);
      expect(approved.json()).toEqual({ decision: { caseId, status: 'awaiting_manual_credit' } });
      expect(decide).toHaveBeenCalledWith(authUserId, caseId, 'approve', null);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: completeUrl,
            headers,
            payload: { playerCreditedConfirmed: false, requestId },
          })
        ).statusCode,
      ).toBe(400);
      expect(complete).not.toHaveBeenCalled();
      const completed = await app.inject({
        method: 'POST',
        url: completeUrl,
        headers,
        payload: { playerCreditedConfirmed: true, requestId },
      });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toEqual({ completed: { caseId, status: 'resolved' } });
      expect(complete).toHaveBeenCalledWith(authUserId, caseId, true);
    } finally {
      await app.close();
    }
  });

  it('requires both attestations for the separate 1win fenced outside-credit record', async () => {
    const caseId = '33333333-3333-4333-8333-333333333333';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const recordFencedOutsideCredit = vi.fn(async () => ({
      caseId,
      status: 'resolved' as const,
    }));
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        onewinPaymentReviews: {
          list: async () => [],
          recordFencedOutsideCredit,
        },
      }),
    });
    const url = `/v1/owner/onewin-payment-reviews/${caseId}/record-fenced-outside-credit`;
    const headers = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-onewin-review-v1',
      'x-idempotency-key': requestId,
    };
    try {
      for (const [playerCreditedConfirmed, originalAttemptReviewed] of [
        [false, true],
        [true, false],
      ]) {
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              headers,
              payload: { playerCreditedConfirmed, originalAttemptReviewed, requestId },
            })
          ).statusCode,
        ).toBe(400);
      }
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers, 'x-fetanagent-owner-csrf': 'owner-manual-payment-v1' },
            payload: { playerCreditedConfirmed: true, originalAttemptReviewed: true, requestId },
          })
        ).statusCode,
      ).toBe(400);
      expect(recordFencedOutsideCredit).not.toHaveBeenCalled();
      const recorded = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { playerCreditedConfirmed: true, originalAttemptReviewed: true, requestId },
      });
      expect(recorded.statusCode).toBe(200);
      expect(recorded.json()).toEqual({ recorded: { caseId, status: 'resolved' } });
      expect(recordFencedOutsideCredit).toHaveBeenCalledWith(authUserId, caseId, true, true);
    } finally {
      await app.close();
    }
  });

  it('guards a separate 1win platform switch with a stale-click timestamp', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    const changedAt = '2027-01-01T12:00:00.000Z';
    const get = vi.fn(async () => ({ enabled: false, changedAt, readinessCode: 'ready' as const }));
    const set = vi.fn(async () => true);
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ onewinRouteControl: { get, set } }),
    });
    const url = '/v1/owner/onewin-route-control';
    const headers = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-onewin-route-v1',
      'x-idempotency-key': requestId,
    };
    const payload = {
      confirmation: 'owner_confirmed_onewin_route_control',
      enabled: true,
      expectedChangedAt: changedAt,
      requestId,
    };
    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
      expect(
        (
          await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${bearer}` } })
        ).json(),
      ).toEqual({ control: { enabled: false, changedAt, readinessCode: 'ready' } });
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers, 'x-fetanagent-owner-csrf': 'owner-payment-methods-v1' },
            payload,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers,
            payload: { ...payload, expectedChangedAt: '2027-01-01T12:00:00Z' },
          })
        ).statusCode,
      ).toBe(400);
      expect(set).not.toHaveBeenCalled();
      const updated = await app.inject({ method: 'POST', url, headers, payload });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toEqual({ enabled: true });
      expect(set).toHaveBeenCalledWith(authUserId, requestId, true, changedAt);
      set.mockRejectedValueOnce(new OwnerOnewinRouteConflictError());
      expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('guards the KemerBet platform switch separately from payment methods', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    const changedAt = '2027-01-01T12:00:00.000Z';
    const get = vi.fn(async () => ({ enabled: true, changedAt, readinessCode: 'ready' as const }));
    const set = vi.fn(async () => false);
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ kemerbetRouteControl: { get, set } }),
    });
    const url = '/v1/owner/kemerbet-route-control';
    const headers = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-kemerbet-route-v1',
      'x-idempotency-key': requestId,
    };
    const payload = {
      confirmation: 'owner_confirmed_kemerbet_route_control',
      enabled: false,
      expectedChangedAt: changedAt,
      requestId,
    };
    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
      expect(
        (
          await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${bearer}` } })
        ).json(),
      ).toEqual({ control: { enabled: true, changedAt, readinessCode: 'ready' } });
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers, 'x-fetanagent-owner-csrf': 'owner-payment-methods-v1' },
            payload,
          })
        ).statusCode,
      ).toBe(400);
      expect(set).not.toHaveBeenCalled();
      const updated = await app.inject({ method: 'POST', url, headers, payload });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toEqual({ enabled: false });
      expect(set).toHaveBeenCalledWith(authUserId, requestId, false, changedAt);
      set.mockRejectedValueOnce(new OwnerKemerbetRouteConflictError());
      expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
});
const cbeLookupMasterProfile = JSON.stringify({
  encryptionMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from(cbeLookupEncryptionMaster, 'hex'))
    .digest('hex')}`,
  fingerprintMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from(cbeLookupFingerprintMaster, 'hex'))
    .digest('hex')}`,
  purpose: 'cbe_birr_receiver_lookup',
  version: 2,
});

function pilotStatus(overrides: Partial<PrivateLivePilotStatus> = {}): PrivateLivePilotStatus {
  return {
    configurationDigest: `sha256:${'a'.repeat(64)}`,
    contractVersion: 1 as const,
    expiresAt: '2026-08-21T22:00:00.000Z',
    financiallyActive: false,
    maximumAggregateMinor: '12500',
    maximumReservationCount: 5,
    pilotRevisionId,
    pilotStatus: 'draft' as const,
    playerCount: 5,
    providerCount: 1,
    reservedAmountMinor: '0',
    reservedDepositCount: 0,
    revision: 1,
    submittingCustomerCount: 1,
    switchMode: 'disabled' as const,
    withinActiveWindow: true,
    ...overrides,
  };
}

function pilotMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'private-live-pilot-v1',
    'x-idempotency-key': requestId,
  };
}

function receiverMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-receiver-rotation-v1',
    'x-idempotency-key': requestId,
  };
}

function devicePairingReceipt(
  overrides: Partial<OwnerTelebirrDevicePairingReceipt> = {},
): OwnerTelebirrDevicePairingReceipt {
  return {
    alreadyIssued: false,
    assignmentPollingAllowed: false,
    expiresAt: '2026-09-04T12:10:00.000Z',
    moneyMovementAllowed: false,
    pairingOnly: true,
    pairingPackage: telebirrPairingPackage,
    ...overrides,
  };
}

function companionDevicePairingReceipt(
  overrides: Partial<OwnerCompanionDevicePairingReceipt> = {},
): OwnerCompanionDevicePairingReceipt {
  return {
    alreadyIssued: false,
    devicePlatform: 'windows',
    expiresAt: '2026-09-04T12:10:00.000Z',
    lookupAllowed: false,
    moneyMovementAllowed: false,
    pairingOnly: true,
    pairingPackage: companionPairingPackage,
    transferDisabled: true,
    ...overrides,
  };
}

function companionDevicePairingMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-companion-device-pairing-v1',
    'x-idempotency-key': requestId,
  };
}

function companionLookupStatus(
  overrides: Partial<OwnerCompanionLookupStatus> = {},
): OwnerCompanionLookupStatus {
  return {
    assignmentId: '99999999-9999-4999-8999-999999999999',
    state: 'pending',
    issuedAt: '2026-09-05T12:00:00.000Z',
    expiresAt: '2026-09-05T12:10:00.000Z',
    playerCount: 5,
    platformCode: 'kemerbet',
    lookupMode: 'find_only',
    identifiersRedacted: true,
    transferDisabled: true,
    moneyMovementAllowed: false,
    moneyMoved: false,
    ...overrides,
  };
}

function companionLookupReceipt(
  overrides: Partial<OwnerCompanionLookupIssueReceipt> = {},
): OwnerCompanionLookupIssueReceipt {
  return { ...companionLookupStatus(), alreadyIssued: false, ...overrides };
}

function companionLookupMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-companion-exact-five-lookup-v1',
    'x-idempotency-key': requestId,
  };
}

function telebirrDevicePairingMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-telebirr-device-pairing-v1',
    'x-idempotency-key': requestId,
  };
}

function routineTelebirrPairingMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1',
    'x-idempotency-key': requestId,
  };
}

function kemerbetAgentProfileMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-kemerbet-agent-profile-v1',
    'x-idempotency-key': requestId,
  };
}

function kemerbetSessionMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-kemerbet-session-v1',
    'x-idempotency-key': requestId,
  };
}

function kemerbetReadinessCohortMutationHeaders(requestId = pilotRequestId) {
  return {
    authorization: `Bearer ${bearer}`,
    'content-type': 'application/json',
    origin: 'http://127.0.0.1:3002',
    'x-fetanagent-owner-csrf': 'owner-kemerbet-readiness-cohort-v1',
    'x-idempotency-key': requestId,
  };
}

const inactiveKemerbetSession: OwnerKemerbetSessionStatus = {
  active: false,
  loginRequired: false,
  phase: 'idle',
  signedIn: false,
  transferDisabled: true,
};

const quarantinedKemerbetSession: OwnerKemerbetSessionStatus = {
  active: false,
  loginRequired: false,
  phase: 'idle',
  quarantine: {
    reasonCode: 'unclean_session_generation',
    recoveryRequired: true,
  },
  signedIn: false,
  transferDisabled: true,
};

const activeKemerbetSession: OwnerKemerbetSessionStatus = {
  active: true,
  expiresAt: '2026-08-23T12:10:00.000Z',
  frameSequence: 1,
  generation: pilotRequestId,
  loginRequired: true,
  phase: 'login_required',
  signedIn: false,
  transferDisabled: true,
};

const noMarkerReadinessControl: OwnerKemerbetReadinessCohortControl = {
  completed: async () => false,
  lifecycle: async () => 'empty',
  prepare: async () => {
    throw new Error('readiness preparation was not expected');
  },
  rootReceipt: async () => undefined,
};

function buildOwnerControlApp(
  ...[appConfig, dependencies]: Parameters<typeof buildOwnerControlAppProduction>
) {
  return buildOwnerControlAppProduction(appConfig, {
    kemerbetReadinessCohortControl: noMarkerReadinessControl,
    ...dependencies,
  });
}

function readinessEligiblePlayers() {
  return [1, 2, 3, 4, 5].map((index) => ({
    decidedAt: '2026-08-25T09:00:00.000Z',
    decision: 'eligible' as const,
    decisionId: `10000000-0000-4000-8000-00000000000${index}`,
    decisionVersion: index,
    playerAccountId: `00000000-0000-4000-8000-00000000000${index}`,
    playerId: `PLAYER_${index}`,
    playerStatus: 'active' as const,
    platformCode: 'kemerbet' as const,
    reasonCode: 'financial_eligibility_approved' as const,
    validationStatus: 'valid' as const,
  }));
}

function config(
  devicePairingConfigured = false,
  companionDevicePairingConfigured = false,
  deploymentTarget: OwnerControlDeploymentTarget = 'production',
  routineReceiptSignerConfigured = false,
  cbeBirrReceiverV2RotationEnabled = false,
) {
  const target = OWNER_CONTROL_DATABASE_TARGETS[deploymentTarget];
  return loadOwnerControlConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INTERNAL_OWNER_CONTROL_RUNTIME_ENABLED: 'true',
    OWNER_CONTROL_DEPLOYMENT_TARGET: deploymentTarget,
    OWNER_CONTROL_DATABASE_URL: `postgresql://fetanagent_owner_control_runtime:password@${target.directHost}:5432/postgres?sslmode=verify-full`,
    OWNER_CONTROL_SUPABASE_URL: target.supabaseUrl,
    OWNER_CONTROL_SUPABASE_PUBLISHABLE_KEY: `sb_publishable_test_key_for_${deploymentTarget}_only`,
    OWNER_RECEIVER_REFERENCE_ENCRYPTION_MASTER: receiverEncryptionMaster,
    OWNER_RECEIVER_REFERENCE_FINGERPRINT_MASTER: receiverFingerprintMaster,
    OWNER_RECEIVER_REFERENCE_PROFILE: receiverMasterProfile,
    ...(cbeBirrReceiverV2RotationEnabled
      ? {
          INTERNAL_OWNER_CBE_BIRR_LOOKUP_KEY_LOADING_ENABLED: 'true',
          INTERNAL_OWNER_CBE_BIRR_V2_RECEIVER_ROTATION_ENABLED: 'true',
          OWNER_CBE_BIRR_LOOKUP_ENCRYPTION_MASTER: cbeLookupEncryptionMaster,
          OWNER_CBE_BIRR_LOOKUP_FINGERPRINT_MASTER: cbeLookupFingerprintMaster,
          OWNER_CBE_BIRR_LOOKUP_PROFILE: cbeLookupMasterProfile,
        }
      : {}),
    ...(devicePairingConfigured
      ? { OWNER_TELEBIRR_ASSIGNMENT_SIGNER_KEY_ID: 'telebirr_assignment_signer_2026_01' }
      : {}),
    ...(companionDevicePairingConfigured
      ? { OWNER_COMPANION_SERVER_SIGNER_KEY_ID: `companion-server-${deploymentTarget}-v1` }
      : {}),
    ...(routineReceiptSignerConfigured
      ? { OWNER_ROUTINE_ENROLLMENT_SIGNER_PRIVATE_KEY: 'A'.repeat(180) }
      : {}),
  });
}

function runtime(
  overrides: Partial<OwnerControlPostgresRuntime> = {},
): OwnerControlPostgresRuntime {
  return {
    browserSessions: {
      run: async () => ({
        absoluteExpiresAt: '2099-01-08T00:00:00.000Z',
        idleExpiresAt: '2099-01-01T12:00:00.000Z',
      }),
    },
    assessments: {
      assess: async (_actor, deposit, fixtureId) => ({
        alreadyRecorded: false,
        assessedAt: '2026-08-13T10:00:00.000Z',
        assessmentId: '44444444-4444-4444-8444-444444444444',
        depositIntentId: deposit.depositIntentId,
        fixtureId: fixtureId as 'valid-completed',
        outcome: 'would_review',
        reasonCode: 'payment_stale',
      }),
      list: async () => [],
      review: async (_actor, assessmentId, decision) => ({
        alreadyRecorded: false,
        assessmentId,
        decision,
        reviewedAt: '2026-08-13T10:01:00.000Z',
      }),
    },
    deposits: {
      list: async () => [],
    },
    eligibility: {
      decide: async (_actor, playerAccountId, decision) => ({
        alreadyRecorded: false,
        decidedAt: '2026-08-19T16:30:00.000Z',
        decision,
        decisionId: '44444444-4444-4444-8444-444444444444',
        decisionVersion: 1,
        playerAccountId,
        reasonCode:
          decision === 'eligible'
            ? 'financial_eligibility_approved'
            : 'financial_eligibility_revoked',
      }),
      list: async () => [],
    },
    kemerbetAgentProfiles: {
      list: async () => [],
      prepare: async (_actor, request) => ({
        configuredAt: '2026-08-22T19:30:00.000Z',
        configurationReason: request.configurationReason,
        platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
        platformCode: 'kemerbet',
        profileContractVersion: 1,
        profileLabel: 'Primary KemerBet agent revision 1',
        profileRevision: 1,
        profileStatus: 'active',
      }),
    },
    kemerbetReadinessCohorts: {
      claim: async () => ({
        alreadyClaimed: false,
        claimId: '88888888-8888-4888-8888-888888888888',
        players: readinessEligiblePlayers(),
        state: 'prepared',
      }),
      markExported: async (_actor, _requestId, claimId) => ({
        alreadyRecorded: false,
        claimId,
        state: 'exported',
        transitionedAt: '2026-08-25T09:05:00.000Z',
      }),
      recordRootReceipt: async () => {
        throw new Error('root receipt must not run without an exact filesystem receipt');
      },
    },
    playerRegistrations: {
      associate: async (_actor, requestId) => ({
        alreadyRecorded: false,
        associatedAt: '2026-08-11T12:15:00.000Z',
        playerAccountId: '33333333-3333-4333-8333-333333333333',
        requestId,
      }),
      list: async () => [],
      listAssociationCandidates: async () => [],
      review: async (_actor, requestId, decision) => ({
        alreadyRecorded: false,
        requestId,
        reviewedAt: '2026-08-11T12:10:00.000Z',
        status: decision,
      }),
    },
    privateLivePilot: {
      arm: async () => ({
        alreadyApplied: false,
        status: pilotStatus({ pilotStatus: 'armed', switchMode: 'dry_run' }),
      }),
      current: async () => undefined,
      prepare: async () => pilotStatus(),
      status: async () => pilotStatus(),
      stop: async () =>
        pilotStatus({
          pilotStatus: 'stopped',
          stopReasonCode: 'owner_stop',
          stoppedAt: '2026-08-21T20:30:00.000Z',
        }),
    },
    receivers: {
      list: async () => [],
      rotate: async (_actor, request) => ({
        accountHolderName: request.accountHolderName,
        accountReferenceMasked: `***${request.accountReference.slice(-4)}`,
        activeFrom: '2026-08-22T13:30:00.000Z',
        protectedReference: true,
        providerCode: request.providerCode,
        providerDisplayName: request.providerCode === 'cbe_birr' ? 'CBE Birr' : 'TeleBirr',
        receiverRevisionId: '66666666-6666-4666-8666-666666666666',
        receiverStatus: 'active',
        revision: 1,
        rotationReason: request.rotationReason,
      }),
    },
    companionDevicePairing: undefined,
    companionLookup: undefined,
    telebirrDevicePairing: undefined,
    telebirrShadowVerification: {
      status: async () => ({
        contractVersion: 1,
        verificationMode: 'shadow_no_money',
        pilotState: 'absent',
        switchMode: 'disabled',
        shadowModeReady: false,
        proofCount: '0',
        claimableProofCount: '0',
        activeAssignmentCount: '0',
        stagedEvidenceCount: '0',
        completedCount: '0',
        wouldVerifyCount: '0',
        wouldReviewCount: '0',
        wouldRejectCount: '0',
        quarantinedCount: '0',
        checkedAt: '2026-09-10T10:00:00.000Z',
      }),
    },
    ready: async () => true,
    close: async () => undefined,
    ...overrides,
  };
}

function verifiedAuthFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ id: authUserId }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

async function nextEventLoopTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('Owner-control HTTP boundary', () => {
  it('records only a new CBE Bank FT through the Owner-only FT form endpoint', async () => {
    const requestId = '77777777-7777-4777-8777-777777777777';
    const creditId = '33333333-3333-4333-8333-333333333333';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => {
            throw new Error('unrelated manual decision');
          },
          complete: async () => {
            throw new Error('unrelated manual completion');
          },
          recordCbeBankManualCredit: async (actor, request) => {
            calls.push([actor, request]);
            if (request.reference === 'FT26001ABCDF') throw new OwnerManualPaymentConflictError();
            return { creditId, status: 'manually_credited' as const, alreadyRecorded: false };
          },
          listCbeBankManualCredits: async () => [],
        },
      }),
    });
    const headers = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
      'x-idempotency-key': requestId,
    };
    const url = '/v1/owner/cbe-bank-manual-credits';
    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url, headers })).json()).toEqual({ credits: [] });
      for (const payload of [
        { requestId, reference: 'FT26001ABCDE', outsideCreditConfirmed: false },
        { requestId, reference: 'FT26001ABCD', outsideCreditConfirmed: true },
        {
          requestId,
          reference: 'FT26001ABCDE',
          amountMinor: '23000',
          outsideCreditConfirmed: true,
        },
      ]) {
        expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
      }
      expect(calls).toEqual([]);
      const recorded = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { requestId, reference: 'ft26001abcde', outsideCreditConfirmed: true },
      });
      expect(recorded.statusCode).toBe(200);
      expect(recorded.json()).toEqual({
        recorded: {
          creditId,
          status: 'manually_credited',
          alreadyRecorded: false,
        },
      });
      expect(calls).toEqual([
        [
          authUserId,
          {
            requestId,
            reference: 'ft26001abcde',
            outsideCreditConfirmed: true,
          },
        ],
      ]);
      const conflict = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { requestId, reference: 'FT26001ABCDF', outsideCreditConfirmed: true },
      });
      expect(conflict.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('lets the authenticated Owner save sign-in credentials without returning the password', async () => {
    const accountId = '88888888-8888-4888-8888-888888888888';
    const settings = {
      platformAgentAccountId: accountId,
      username: 'agent',
      revision: 1,
      updatedAt: '2026-11-02T10:00:00.000Z',
    };
    const save = vi.fn(async () => settings);
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ kemerbetSignin: { get: async () => settings, set: save } }),
    });
    const url = '/v1/owner/kemerbet-signin';
    const headers = {
      authorization: `Bearer ${bearer}`,
      origin: 'http://127.0.0.1:3002',
      'content-type': 'application/json',
    };
    const payload = {
      platformAgentAccountId: accountId,
      username: 'agent',
      password: 'private-password',
      expectedRevision: 0,
    };
    try {
      expect((await app.inject({ url })).statusCode).toBe(403);
      expect((await app.inject({ url, headers })).json()).toEqual({ settings });
      const blocked = await app.inject({
        method: 'POST',
        url,
        headers: { ...headers, origin: 'https://other.example' },
        payload,
      });
      expect(blocked.statusCode).toBe(403);
      expect(save).not.toHaveBeenCalled();
      const result = await app.inject({ method: 'POST', url, headers, payload });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual({ settings });
      expect(result.body).not.toContain(payload.password);
      expect(save).toHaveBeenCalledWith(authUserId, accountId, 'agent', payload.password, 0);
    } finally {
      await app.close();
    }
  });

  it('starts and touches only a verified Owner Auth session and gates ordinary routes', async () => {
    const actions: string[] = [];
    const session = {
      absoluteExpiresAt: '2026-11-08T00:00:00.000Z',
      idleExpiresAt: '2026-11-01T12:00:00.000Z',
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        browserSessions: {
          run: async (actor, id, action) => {
            expect(actor).toBe(authUserId);
            expect(id).toBe('99999999-9999-4999-8999-999999999999');
            actions.push(action);
            return session;
          },
        },
      }),
    });
    const headers = {
      authorization: `Bearer ${bearer}`,
      origin: 'https://owner.fetanagent.com',
      'content-type': 'application/json',
    };
    const start = await app.inject({
      method: 'POST',
      url: '/v1/owner/browser-session',
      headers,
      payload: { action: 'start' },
    });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toEqual({ session });
    const touch = await app.inject({
      method: 'POST',
      url: '/v1/owner/browser-session',
      headers,
      payload: { action: 'touch' },
    });
    expect(touch.statusCode).toBe(200);
    const read = await app.inject({
      method: 'GET',
      url: '/v1/owner/browser-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(read.statusCode).toBe(200);
    const queue = await app.inject({
      method: 'GET',
      url: '/v1/owner/dry-run-deposit-intake?limit=25',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(queue.statusCode).toBe(200);
    expect(actions).toEqual(['start', 'touch', 'check', 'check']);
    const crossOrigin = await app.inject({
      method: 'POST',
      url: '/v1/owner/browser-session',
      headers: { ...headers, origin: 'https://example.test' },
      payload: { action: 'touch' },
    });
    expect(crossOrigin.statusCode).toBe(400);
    expect(actions).toHaveLength(4);
    await app.close();
  });

  it('rejects ordinary Owner routes after the server idle gate expires', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        browserSessions: {
          run: async () => {
            throw new OwnerAuthenticationRejectedError();
          },
        },
      }),
    });
    const queue = await app.inject({
      method: 'GET',
      url: '/v1/owner/dry-run-deposit-intake?limit=25',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(queue.statusCode).toBe(403);
    await app.close();
  });

  it('serves only authenticated read-only companion execution readiness without identifiers', async () => {
    const readiness = {
      activationAvailable: false,
      cancelledUntouchedJobs: 1,
      companionExecutionDisabled: true,
      customerResolutionPending: true,
      effectiveTrustedEpochAvailable: false,
      executionCapabilityDormant: true,
      financialSwitchesDisabled: true,
      identifiersRedacted: true,
      nextAction: 'customer_resolution_pending',
      openExecutionReviews: 1,
      openJobs: 0,
      pilotState: 'stopped',
      readOnly: true,
      untouchedQueuedJobs: 0,
    } as const;
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionExecutionReadiness: {
          status: async (actor) => {
            calls.push(actor);
            return readiness;
          },
        },
      }),
    });
    try {
      const path = '/v1/owner/companion-execution/readiness';
      expect((await app.inject(path)).statusCode).toBe(403);
      expect(calls).toEqual([]);
      expect(
        (
          await app.inject({
            url: `${path}?extra=1`,
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const response = await app.inject({
        url: path,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store, max-age=0');
      expect(response.json()).toEqual({ readiness });
      expect(calls).toEqual([authUserId]);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('saves only a persistent business policy through verified Owner and exact mutation headers', async () => {
    const platformAgentAccountId = '88888888-8888-4888-8888-888888888888';
    const requestId = '99999999-9999-4999-8999-999999999999';
    const configuration = {
      configurationState: 'not_configured' as const,
      executionEnabled: false as const,
      authorizationId: null,
      revision: null,
      platformAgentAccountId: null,
      authorizedAt: null,
      changedAt: null,
      policy: null,
    };
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineProcessing: {
          get: async (actor) => {
            calls.push(['get', actor]);
            return configuration;
          },
          save: async (actor, selectedAccount, key) => {
            calls.push(['save', actor, selectedAccount, key]);
            return configuration;
          },
          stop: async (actor, key) => {
            calls.push(['stop', actor, key]);
            return configuration;
          },
        },
      }),
    });
    const url = '/v1/owner/routine-telebirr-processing';
    const headers = {
      authorization: `Bearer ${bearer}`,
      origin: 'http://127.0.0.1:3002',
      'content-type': 'application/json',
      'x-fetanagent-owner-csrf': 'owner-routine-telebirr-processing-v1',
      'x-idempotency-key': requestId,
    };
    try {
      expect((await app.inject(url)).statusCode).toBe(403);
      expect((await app.inject({ url, headers })).json()).toEqual({ configuration });
      expect((await app.inject({ url: url + '?extra=true', headers })).statusCode).toBe(400);
      for (const invalidHeaders of [
        { ...headers, origin: 'https://untrusted.example.invalid' },
        { ...headers, 'x-idempotency-key': platformAgentAccountId },
        { ...headers, 'x-fetanagent-owner-csrf': 'owner-telebirr-execution-approval-v1' },
      ]) {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: url + '/save',
              headers: invalidHeaders,
              payload: { requestId, platformAgentAccountId },
            })
          ).statusCode,
        ).toBe(400);
      }
      for (const extra of [
        { executionEnabled: true },
        { amountMinor: 2500 },
        { actorAuthUserId: authUserId },
      ]) {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: url + '/save',
              headers,
              payload: { requestId, platformAgentAccountId, ...extra },
            })
          ).statusCode,
        ).toBe(400);
      }
      expect(calls).toEqual([['get', authUserId]]);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: url + '/save',
            headers,
            payload: { requestId, platformAgentAccountId },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: 'POST', url: url + '/stop', headers, payload: { requestId } }))
          .statusCode,
      ).toBe(200);
      expect(calls).toEqual([
        ['get', authUserId],
        ['save', authUserId, platformAgentAccountId, requestId],
        ['stop', authUserId, requestId],
      ]);
    } finally {
      await app.close();
    }
  });

  it('lists verified jobs and requires an interactive one-use Owner approval request', async () => {
    const jobId = '88888888-8888-4888-8888-888888888888';
    const requestId = '99999999-9999-4999-8999-999999999999';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        executionApprovals: {
          list: async (actor, limit) => {
            calls.push(['list', actor, limit]);
            return [
              {
                executionJobId: jobId,
                playerId: 'test-player',
                amountMinor: '2500',
                currencyCode: 'ETB',
                queuedAt: '2026-09-27T12:00:00.000Z',
                verifiedAt: '2026-09-27T11:59:00.000Z',
              },
            ];
          },
          approve: async (actor, selectedJob, selectedRequest) => {
            calls.push(['approve', actor, selectedJob, selectedRequest]);
            return {
              approvedAt: '2026-09-27T12:01:00.000Z',
              expiresAt: '2026-09-27T13:00:00.000Z',
              alreadyApproved: false,
            };
          },
        },
      }),
    });
    try {
      const listUrl = '/v1/owner/telebirr-execution/approvals';
      const approveUrl = `${listUrl}/${jobId}`;
      expect((await app.inject(listUrl)).statusCode).toBe(403);
      const listed = await app.inject({
        url: listUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().jobs).toHaveLength(1);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: approveUrl,
            payload: { requestId },
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      expect(calls).toEqual([['list', authUserId, 25]]);
      const approved = await app.inject({
        method: 'POST',
        url: approveUrl,
        payload: { requestId },
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-telebirr-execution-approval-v1',
          'x-idempotency-key': requestId,
        },
      });
      expect(approved.statusCode).toBe(200);
      expect(approved.json().approval.alreadyApproved).toBe(false);
      expect(calls).toEqual([
        ['list', authUserId, 25],
        ['approve', authUserId, jobId, requestId],
      ]);
    } finally {
      await app.close();
    }
  });

  it('keeps the older-payment inbox read-only and routes decisions to manual review', async () => {
    const candidateId = '66666666-6666-4666-8666-666666666666';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrOldPayments: {
          list: async (actor, limit) => {
            calls.push(['list', actor, limit]);
            return [
              {
                candidateId,
                submittedAt: '2026-10-20T10:00:00.000Z',
                paymentAt: '2026-10-20T08:59:00.000Z',
                amountMinor: '2500',
                referenceMasked: '***AB12',
                playerMasked: '***5678',
              },
            ];
          },
        },
      }),
    });
    try {
      const listUrl = '/v1/owner/telebirr-old-payments';
      const decisionUrl = `${listUrl}/${candidateId}/decision`;
      expect((await app.inject(listUrl)).statusCode).toBe(403);
      const listed = await app.inject({
        url: listUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().pending).toHaveLength(1);
      expect(listed.body).not.toContain('12345678');
      expect(
        (
          await app.inject({
            method: 'POST',
            url: decisionUrl,
            payload: { decision: 'reject', requestId, confirmed: false },
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const decided = await app.inject({
        method: 'POST',
        url: decisionUrl,
        payload: { decision: 'reject', requestId, confirmed: true },
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-telebirr-old-payment-v1',
          'x-idempotency-key': requestId,
        },
      });
      expect(decided.statusCode).toBe(409);
      expect(decided.json()).toEqual({ error: 'use_manual_payment_review' });
      expect(calls).toEqual([['list', authUserId, 25]]);
    } finally {
      await app.close();
    }
  });

  it('serves filtered masked Transactions only to an authenticated Owner', async () => {
    const calls: unknown[] = [];
    const page = {
      rows: [
        {
          candidateId: '66666666-6666-4666-8666-666666666666',
          submittedAt: '2026-10-20T10:00:00.000Z',
          paymentAt: '2026-10-20T08:59:00.000Z',
          amountMinor: '2500',
          referenceMasked: '***AB12',
          playerMasked: '***5678',
          statusGroup: 'pending' as const,
          statusDetail: 'waiting_approval' as const,
          reason: 'Payment older than 1 hour',
          decidedBy: null,
          decidedAt: null,
          canDecide: true,
        },
      ],
      total: 1,
      pending: 1,
      credited: 0,
      rejected: 0,
      waitingCount: 2,
    };
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrTransactions: {
          list: async (actor, filters) => {
            calls.push([actor, filters]);
            return page;
          },
        },
      }),
    });
    try {
      const url = '/v1/owner/transactions?status=pending&from=2026-10-20&last4=AB12';
      expect((await app.inject(url)).statusCode).toBe(403);
      expect(
        (
          await app.inject({
            url: '/v1/owner/transactions?last4=ABCDE',
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const listed = await app.inject({ url, headers: { authorization: `Bearer ${bearer}` } });
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toEqual(page);
      expect(listed.body).not.toContain('12345678');
      expect(calls).toEqual([
        [
          authUserId,
          {
            status: 'pending',
            from: '2026-10-20',
            last4: 'AB12',
            limit: 25,
            offset: 0,
          },
        ],
      ]);
    } finally {
      await app.close();
    }
  });

  it('retains the older SMS read view but disables its automatic-credit decision', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receiverSmsOldPayments: {
          list: async (actor, limit) => {
            calls.push(['list', actor, limit]);
            return [
              {
                candidateId,
                providerCode: 'cbe_birr' as const,
                submittedAt: '2026-10-20T10:00:00.000Z',
                paymentAt: '2026-10-20T08:59:00.000Z',
                amountMinor: '2500',
                referenceMasked: '***AB12',
                playerMasked: '***5678',
                reviewKind: 'older_approval' as const,
                reasonCode: 'old_payment' as const,
              },
            ];
          },
        },
      }),
    });
    try {
      const listUrl = '/v1/owner/receiver-sms-old-payments';
      const decisionUrl = `${listUrl}/${candidateId}/decision`;
      expect((await app.inject(listUrl)).statusCode).toBe(403);
      const listed = await app.inject({
        url: listUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().pending).toHaveLength(1);
      expect(listed.body).not.toContain('FULL_REFERENCE');
      expect(
        (
          await app.inject({
            method: 'POST',
            url: decisionUrl,
            payload: { decision: 'reject', requestId, confirmed: false },
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const decided = await app.inject({
        method: 'POST',
        url: decisionUrl,
        payload: { decision: 'reject', requestId, confirmed: true },
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-receiver-sms-old-payment-v1',
          'x-idempotency-key': requestId,
        },
      });
      expect(decided.statusCode).toBe(409);
      expect(decided.json().error).toBe('use_manual_payment_review');
      expect(calls).toEqual([['list', authUserId, 25]]);
    } finally {
      await app.close();
    }
  });

  it('requires Owner identity and explicit confirmation for manual payment decisions', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const caseId = '33333333-3333-4333-8333-333333333333';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async (actor, candidate, decision, reason) => {
            calls.push([actor, candidate, decision, reason]);
            return { caseId, status: 'awaiting_manual_credit' as const };
          },
          complete: async (actor, completion) => {
            calls.push(['complete', actor, completion]);
            return { caseId, status: 'manually_credited' as const };
          },
        },
      }),
    });
    try {
      const url = `/v1/owner/manual-payment-cases/${candidateId}/decision`;
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload: { decision: 'approve', reason: null, requestId, confirmed: true },
          })
        ).statusCode,
      ).toBe(400);
      const decided = await app.inject({
        method: 'POST',
        url,
        payload: { decision: 'approve', reason: null, requestId, confirmed: true },
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
          'x-idempotency-key': requestId,
        },
      });
      expect(decided.statusCode).toBe(200);
      expect(decided.json()).toEqual({ decision: { caseId, status: 'awaiting_manual_credit' } });
      expect(calls).toEqual([[authUserId, candidateId, 'approve', null]]);
      const completion = {
        caseId,
        paymentEventId: null,
        amountMinor: '3300',
        receiverAccountId: '55555555-5555-4555-8555-555555555555',
        bankPaymentConfirmed: true,
        playerCreditedConfirmed: true,
        requestId,
      };
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/owner/manual-payments/complete',
            payload: { ...completion, playerCreditedConfirmed: false },
            headers,
          })
        ).statusCode,
      ).toBe(400);
      const finished = await app.inject({
        method: 'POST',
        url: '/v1/owner/manual-payments/complete',
        payload: completion,
        headers,
      });
      expect(finished.statusCode).toBe(200);
      expect(finished.json()).toEqual({ completed: { caseId, status: 'manually_credited' } });
      expect(calls[1]).toEqual([
        'complete',
        authUserId,
        {
          caseId,
          paymentEventId: null,
          amountMinor: '3300',
          receiverAccountId: completion.receiverAccountId,
          bankPaymentConfirmed: true,
          playerCreditedConfirmed: true,
        },
      ]);
    } finally {
      await app.close();
    }
  });

  it.each(['approve', 'manually_credited', 'reject'] as const)(
    'requires an authenticated, idempotent Owner request for CBE Bank %s',
    async (decision) => {
      const candidateId = '22222222-2222-4222-8222-222222222222';
      const requestId = '77777777-7777-4777-8777-777777777777';
      const calls: unknown[] = [];
      const app = buildOwnerControlApp(config(false, false, 'production'), {
        fetch: verifiedAuthFetch(),
        runtime: runtime({
          manualPayments: {
            listCases: async () => [],
            listSms: async () => [],
            decide: async () => ({ caseId: candidateId, status: 'rejected' as const }),
            complete: async () => ({ caseId: candidateId, status: 'manually_credited' as const }),
            isPauseReview: async () => false,
            resolveCbeBankStoppedPayment: async (actor, candidate, request, value) => {
              calls.push([actor, candidate, request, value]);
              return { resolutionId: candidateId, status: value };
            },
          },
        }),
      });
      try {
        const url = `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve`;
        const payload = { decision, requestId, confirmed: true };
        const headers = {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
          'x-idempotency-key': requestId,
        };
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              payload,
              headers: {
                ...headers,
                authorization: '',
              },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              payload: {
                ...payload,
                amountMinor: '500000',
              },
              headers,
            })
          ).statusCode,
        ).toBe(400);
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              payload,
              headers: {
                ...headers,
                'x-idempotency-key': candidateId,
              },
            })
          ).statusCode,
        ).toBe(400);
        const resolved = await app.inject({ method: 'POST', url, payload, headers });
        expect(resolved.statusCode).toBe(200);
        expect(resolved.json()).toEqual({
          resolution: { resolutionId: candidateId, status: decision },
        });
        expect(calls).toEqual([[authUserId, candidateId, requestId, decision]]);
      } finally {
        await app.close();
      }
    },
  );

  it.each(['approve', 'reject'] as const)(
    'requires bank-history confirmation for unavailable CBE Bank %s',
    async (decision) => {
      const candidateId = '22222222-2222-4222-8222-222222222222';
      const receiverAccountId = '55555555-5555-4555-8555-555555555555';
      const requestId = '77777777-7777-4777-8777-777777777777';
      const calls: unknown[] = [];
      const app = buildOwnerControlApp(config(false, false, 'production'), {
        fetch: verifiedAuthFetch(),
        runtime: runtime({
          manualPayments: {
            listCases: async () => [],
            listSms: async () => [],
            decide: async () => ({ caseId: candidateId, status: 'rejected' as const }),
            complete: async () => ({ caseId: candidateId, status: 'manually_credited' as const }),
            isPauseReview: async () => false,
            resolveCbeBankUnavailablePayment: async (
              actor,
              candidate,
              request,
              value,
              amount,
              receiver,
              bankConfirmed,
            ) => {
              calls.push([actor, candidate, request, value, amount, receiver, bankConfirmed]);
              return { resolutionId: candidateId, status: value };
            },
          },
        }),
      });
      try {
        const url = `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve-unavailable`;
        const headers = {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3002',
          'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
          'x-idempotency-key': requestId,
        };
        const payload = {
          decision,
          requestId,
          amountMinor: decision === 'approve' ? '30000' : null,
          receiverAccountId: decision === 'approve' ? receiverAccountId : null,
          bankHistoryConfirmed: true,
          confirmed: true,
        };
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              payload: { ...payload, bankHistoryConfirmed: false },
              headers,
            })
          ).statusCode,
        ).toBe(400);
        if (decision === 'approve')
          expect(
            (
              await app.inject({
                method: 'POST',
                url,
                payload: { ...payload, amountMinor: '100' },
                headers,
              })
            ).statusCode,
          ).toBe(400);
        const result = await app.inject({ method: 'POST', url, payload, headers });
        expect(result.statusCode).toBe(200);
        expect(result.json()).toEqual({
          resolution: { resolutionId: candidateId, status: decision },
        });
        expect(calls.at(-1)).toEqual([
          authUserId,
          candidateId,
          requestId,
          decision,
          payload.amountMinor,
          payload.receiverAccountId,
          payload.bankHistoryConfirmed,
        ]);
      } finally {
        await app.close();
      }
    },
  );

  it('requires an earlier Player credit before recording a pause-held bank approval', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const decisions: string[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => ({ caseId: candidateId, status: 'rejected' as const }),
          complete: async () => ({ caseId: candidateId, status: 'manually_credited' as const }),
          isPauseReview: async () => true,
          resolveCbeBankStoppedPayment: async (_actor, _candidate, _request, decision) => {
            decisions.push(decision);
            return { resolutionId: candidateId, status: decision };
          },
        },
      }),
    });
    try {
      const url = `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve`;
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      const payload = { decision: 'manually_credited', requestId, confirmed: true };
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers,
            payload: { ...payload, decision: 'approve' },
          })
        ).statusCode,
      ).toBe(400);
      expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
      const accepted = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...payload, playerAlreadyCredited: true },
      });
      expect(accepted.statusCode).toBe(200);
      expect(decisions).toEqual(['manually_credited']);
    } finally {
      await app.close();
    }
  });

  it('routes a pause-held wallet approval to the earlier-credit record only', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => ({ caseId: candidateId, status: 'rejected' as const }),
          complete: async () => ({ caseId: candidateId, status: 'manually_credited' as const }),
          isPauseReview: async () => true,
          approveForImmediateCredit: async () => {
            calls.push('ordinary');
            return { caseId: candidateId, status: 'manually_credited' as const };
          },
          recordPausedWalletCredit: async () => {
            calls.push('earlier_credit');
            return { caseId: candidateId, status: 'manually_credited' as const };
          },
        },
      }),
    });
    try {
      const url = `/v1/owner/submitted-payments/${candidateId}/approve`;
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      const payload = {
        amountMinor: null,
        receiverAccountId: null,
        bankPaymentConfirmed: false,
        requestId,
        confirmed: true,
      };
      expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
      const accepted = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...payload, playerAlreadyCredited: true },
      });
      expect(accepted.statusCode).toBe(200);
      expect(calls).toEqual(['earlier_credit']);
    } finally {
      await app.close();
    }
  });

  it('protects the full-ID list and single-action manual approval', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => ({ caseId: candidateId, status: 'rejected' as const }),
          complete: async () => ({ caseId: candidateId, status: 'manually_credited' as const }),
          isPauseReview: async () => false,
          recordPausedWalletCredit: async () => ({
            caseId: candidateId,
            status: 'manually_credited' as const,
          }),
          listSubmittedPayments: async (actor, status) => {
            calls.push(['list', actor, status]);
            return [];
          },
          listCbeBankSubmittedPayments: async (actor, status, limit, offset) => {
            calls.push(['bank-list', actor, status, limit, offset]);
            return [];
          },
          approveForImmediateCredit: async (actor, candidate, details) => {
            calls.push(['approve', actor, candidate, details]);
            return { caseId: candidateId, status: 'manually_credited' as const };
          },
        },
      }),
    });
    try {
      const url = '/v1/owner/submitted-payments?status=pending';
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
      const listed = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.headers['cache-control']).toContain('no-store');
      expect(listed.json()).toEqual({ payments: [] });
      const bankUrl = '/v1/owner/cbe-bank-submitted-payments?status=approved&limit=25&offset=0';
      expect((await app.inject({ method: 'GET', url: bankUrl })).statusCode).toBe(403);
      const bankListed = await app.inject({
        method: 'GET',
        url: bankUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(bankListed.statusCode).toBe(200);
      expect(bankListed.headers['cache-control']).toContain('no-store');
      expect(bankListed.json()).toEqual({ payments: [] });
      expect(calls).toContainEqual(['bank-list', authUserId, 'approved', 25, 0]);
      const approvalUrl = `/v1/owner/submitted-payments/${candidateId}/approve`;
      const payload = {
        amountMinor: '3300',
        receiverAccountId: '55555555-5555-4555-8555-555555555555',
        bankPaymentConfirmed: true,
        requestId,
        confirmed: true,
      };
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: approvalUrl,
            payload: { ...payload, playerCreditedConfirmed: true },
            headers,
          })
        ).statusCode,
      ).toBe(400);
      const approved = await app.inject({ method: 'POST', url: approvalUrl, payload, headers });
      expect(approved.statusCode).toBe(200);
      expect(approved.json()).toEqual({
        approved: { caseId: candidateId, status: 'manually_credited' },
      });
      expect(calls).toEqual([
        ['list', authUserId, 'pending'],
        ['bank-list', authUserId, 'approved', 25, 0],
        [
          'approve',
          authUserId,
          candidateId,
          {
            amountMinor: '3300',
            receiverAccountId: payload.receiverAccountId,
            bankPaymentConfirmed: true,
          },
        ],
      ]);
    } finally {
      await app.close();
    }
  });

  it('requires Owner identity and an explicit outside-credit attestation for a stopped attempt', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const caseId = '33333333-3333-4333-8333-333333333333';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => ({ caseId, status: 'rejected' as const }),
          complete: async () => ({ caseId, status: 'manually_credited' as const }),
          recordStoppedCredit: async (actor, candidate) => {
            calls.push([actor, candidate]);
            return { caseId, status: 'manually_credited' as const };
          },
        },
      }),
    });
    try {
      const url = `/v1/owner/stopped-credits/${candidateId}/record`;
      const payload = { playerCreditedConfirmed: true, requestId };
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload: {
              ...payload,
              playerCreditedConfirmed: false,
            },
            headers,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload,
            headers: {
              ...headers,
              authorization: 'Bearer invalid',
            },
          })
        ).statusCode,
      ).toBe(403);
      const recorded = await app.inject({ method: 'POST', url, payload, headers });
      expect(recorded.statusCode).toBe(200);
      expect(recorded.json()).toEqual({ completed: { caseId, status: 'manually_credited' } });
      expect(calls).toEqual([[authUserId, candidateId]]);
    } finally {
      await app.close();
    }
  });

  it('requires both Owner attestations before recording a fenced outside credit', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const caseId = '33333333-3333-4333-8333-333333333333';
    const requestId = '77777777-7777-4777-8777-777777777777';
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async () => [],
          decide: async () => ({ caseId, status: 'rejected' as const }),
          complete: async () => ({ caseId, status: 'manually_credited' as const }),
          recordFencedOutsideCredit: async (actor, candidate) => {
            calls.push([actor, candidate]);
            return { caseId, status: 'manually_credited' as const };
          },
        },
      }),
    });
    try {
      const url = `/v1/owner/fenced-outside-credits/${candidateId}/record`;
      const payload = { playerCreditedConfirmed: true, originalAttemptReviewed: true, requestId };
      const headers = {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-manual-payment-v1',
        'x-idempotency-key': requestId,
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload: { ...payload, originalAttemptReviewed: false },
            headers,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload: { ...payload, playerCreditedConfirmed: false },
            headers,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload,
            headers: {
              ...headers,
              authorization: 'Bearer invalid',
            },
          })
        ).statusCode,
      ).toBe(403);
      const recorded = await app.inject({ method: 'POST', url, payload, headers });
      expect(recorded.statusCode).toBe(200);
      expect(recorded.json()).toEqual({ completed: { caseId, status: 'manually_credited' } });
      expect(calls).toEqual([[authUserId, candidateId]]);
    } finally {
      await app.close();
    }
  });

  it('validates Owner SMS search filters before querying the read-only inbox', async () => {
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        manualPayments: {
          listCases: async () => [],
          listSms: async (actor, limit, offset, provider, status, last4, from, to) => {
            calls.push([actor, limit, offset, provider, status, last4, from, to]);
            return [];
          },
          systemOverview: async () => ({
            paymentVerificationMode: 'live' as const,
            depositExecutionMode: 'live' as const,
            telebirrReceiptLookupMode: 'disabled' as const,
            paymentMethods: [
              {
                providerCode: 'cbe_birr' as const,
                ownerEnabled: false,
                readiness: 'payments_paused' as const,
              },
              {
                providerCode: 'telebirr' as const,
                ownerEnabled: false,
                readiness: 'payments_paused' as const,
              },
            ],
            telebirrSmsLastReceivedAt: null,
            cbeSmsLastReceivedAt: null,
            routineCompanionLastSeenAt: null,
            openDepositJobs: 0,
            readyDepositJobs: 0,
            oldestReadyDepositJobAt: null,
            leasedDepositJobs: 0,
            overdueLeasedDepositJobs: 0,
            deadDepositJobs: 0,
            awaitingManualCredits: 0,
            pendingPlayerValidations: 0,
            oldestPendingPlayerValidationAt: null,
            checkedAt: '2026-10-23T09:05:00Z',
          }),
          decide: async () => ({
            caseId: '33333333-3333-4333-8333-333333333333',
            status: 'awaiting_manual_credit' as const,
          }),
          complete: async () => ({
            caseId: '33333333-3333-4333-8333-333333333333',
            status: 'manually_credited' as const,
          }),
        },
      }),
    });
    try {
      const url =
        '/v1/owner/receiver-sms-inbox?provider=cbe_birr&status=unmatched' +
        '&last4=AB12&from=2026-10-01&to=2026-10-23&limit=25&offset=50';
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
      const found = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(found.statusCode).toBe(200);
      expect(found.json()).toEqual({ payments: [] });
      expect(calls).toEqual([
        [authUserId, 25, 50, 'cbe_birr', 'unmatched', 'AB12', '2026-10-01', '2026-10-23'],
      ]);
      const latest = await app.inject({
        method: 'GET',
        url: '/v1/owner/receiver-sms-inbox',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(latest.statusCode).toBe(200);
      expect(calls[1]).toEqual([authUserId, 50, 0, 'all', 'all', undefined, undefined, undefined]);
      const invalid = await app.inject({
        method: 'GET',
        url: '/v1/owner/receiver-sms-inbox?provider=other&limit=25',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(invalid.statusCode).toBe(400);
      expect(calls).toHaveLength(2);
      const overview = await app.inject({
        method: 'GET',
        url: '/v1/owner/system-overview',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(overview.statusCode).toBe(200);
      expect(overview.headers['cache-control']).toContain('no-store');
      expect(overview.json()).toMatchObject({
        paymentVerificationMode: 'live',
        openDepositJobs: 0,
      });
    } finally {
      await app.close();
    }
  });

  it('serves read-only business metrics and a bounded Telegram ID directory to the Owner', async () => {
    const calls: unknown[] = [];
    const user = {
      telegramId: '123456789',
      status: 'active' as const,
      joinedAt: '2026-11-20T10:00:00.000Z',
      lastActiveAt: null,
      playerCount: 1,
      playerIds: ['32584710'],
      automaticCredits: 2,
      automaticAmountMinor: '12900',
    };
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        businessAnalytics: {
          metrics: async (actor) => {
            calls.push(['metrics', actor]);
            const period = {
              newUsers: 1,
              automaticCredits: 2,
              automaticAmountMinor: '12900',
              manualRecords: 0,
              manualRecordedAmountMinor: '0',
            };
            return {
              checkedAt: '2026-11-27T09:00:00.000Z',
              timeZone: 'Africa/Addis_Ababa',
              registeredUsers: 340,
              today: period,
              week: period,
              month: period,
            };
          },
          listUsers: async (actor, telegramId, limit, offset) => {
            calls.push(['users', actor, telegramId, limit, offset]);
            return [user, user];
          },
        },
      }),
    });
    try {
      const metricsUrl = '/v1/owner/business-metrics';
      expect((await app.inject({ method: 'GET', url: metricsUrl })).statusCode).toBe(403);
      const metrics = await app.inject({
        method: 'GET',
        url: metricsUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(metrics.statusCode).toBe(200);
      expect(metrics.headers['cache-control']).toContain('no-store');
      expect(metrics.json().registeredUsers).toBe(340);
      const users = await app.inject({
        method: 'GET',
        url: '/v1/owner/users?telegramId=123456789&limit=1&offset=5',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(users.statusCode).toBe(200);
      expect(users.headers['cache-control']).toContain('no-store');
      expect(users.json()).toEqual({ users: [user], hasMore: true });
      expect(calls).toEqual([
        ['metrics', authUserId],
        ['users', authUserId, '123456789', 2, 5],
      ]);
      const bad = await app.inject({
        method: 'GET',
        url: '/v1/owner/users?telegramId=abc',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(bad.statusCode).toBe(400);
      expect(calls).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('keeps referral reward controls behind the Owner session and exact mutation headers', async () => {
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        referrals: {
          dashboard: async (actor) => {
            calls.push(['dashboard', actor]);
            return {
              enabled: true,
              rewardMinor: '1000',
              minimumFirstDepositMinor: '2500',
              minimumPayoutMinor: '2500',
              version: '1',
              invitedCount: 3,
              qualifiedCount: 2,
              pendingCount: 1,
              pendingMinor: '3000',
              requests: [
                {
                  id: pilotRevisionId,
                  telegramId: '123456789',
                  amountMinor: '3000',
                  playerId: '32584710',
                  requestedAt: '2026-12-02T10:00:00.000Z',
                },
              ],
            };
          },
          history: async (actor, status, beforeAt, beforeId) => {
            calls.push(['history', actor, status, beforeAt, beforeId]);
            return {
              status,
              totalCount: status === 'paid' ? 1 : 0,
              totalMinor: status === 'paid' ? '3000' : '0',
              requests:
                status === 'paid'
                  ? [
                      {
                        id: pilotRevisionId,
                        telegramId: '123456789',
                        amountMinor: '3000',
                        playerId: '32584710',
                        requestedAt: '2026-12-02T10:00:00.000Z',
                        decidedAt: '2026-12-03T10:00:00.000Z',
                        status: 'paid' as const,
                      },
                    ]
                  : [],
              hasMore: false,
              nextBeforeAt: null,
              nextBeforeId: null,
            };
          },
          setReward: async (actor, amount) => {
            calls.push(['set', actor, amount]);
            return { rewardMinor: amount, version: '2' };
          },
          setEnabled: async (actor, enabled) => {
            calls.push(['enabled', actor, enabled]);
            return { enabled, version: '3' };
          },
          decide: async (actor, id, decision) => {
            calls.push(['decide', actor, id, decision]);
            return { id, status: decision };
          },
        },
      }),
    });
    const mutationHeaders = {
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:3002',
      'x-fetanagent-owner-csrf': 'owner-referrals-v1',
      'x-idempotency-key': pilotRequestId,
    };
    try {
      expect((await app.inject({ method: 'GET', url: '/v1/owner/referrals' })).statusCode).toBe(
        403,
      );
      const dashboard = await app.inject({
        method: 'GET',
        url: '/v1/owner/referrals',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(dashboard.statusCode).toBe(200);
      expect(dashboard.headers['cache-control']).toContain('no-store');
      expect(dashboard.json().requests[0].playerId).toBe('32584710');
      const historyUrl = '/v1/owner/referrals/history?status=paid';
      expect((await app.inject({ method: 'GET', url: historyUrl })).statusCode).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/v1/owner/referrals/history?status=other',
            headers: { authorization: `Bearer ${bearer}` },
          })
        ).statusCode,
      ).toBe(400);
      const history = await app.inject({
        method: 'GET',
        url: historyUrl,
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(history.statusCode).toBe(200);
      expect(history.headers['cache-control']).toContain('no-store');
      expect(history.json().requests[0]).toMatchObject({ status: 'paid', amountMinor: '3000' });

      const rewardUrl = '/v1/owner/referrals/reward';
      const rewardPayload = { rewardMinor: '1200', requestId: pilotRequestId };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: rewardUrl,
            headers: { ...mutationHeaders, 'x-fetanagent-owner-csrf': 'wrong' },
            payload: rewardPayload,
          })
        ).statusCode,
      ).toBe(400);
      const changed = await app.inject({
        method: 'POST',
        url: rewardUrl,
        headers: mutationHeaders,
        payload: rewardPayload,
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().rewardMinor).toBe('1200');

      const enabledUrl = '/v1/owner/referrals/enabled';
      expect(
        (
          await app.inject({
            method: 'POST',
            url: enabledUrl,
            headers: { ...mutationHeaders, 'x-fetanagent-owner-csrf': 'wrong' },
            payload: { enabled: false, requestId: pilotRequestId },
          })
        ).statusCode,
      ).toBe(400);
      const disabled = await app.inject({
        method: 'POST',
        url: enabledUrl,
        headers: mutationHeaders,
        payload: { enabled: false, requestId: pilotRequestId },
      });
      expect(disabled.statusCode).toBe(200);
      expect(disabled.json()).toEqual({ enabled: false, version: '3' });

      const decisionUrl = `/v1/owner/referrals/${pilotRevisionId}/decision`;
      expect(
        (
          await app.inject({
            method: 'POST',
            url: decisionUrl,
            headers: mutationHeaders,
            payload: { decision: 'paid', decisionConfirmed: false, requestId: pilotRequestId },
          })
        ).statusCode,
      ).toBe(400);
      const decided = await app.inject({
        method: 'POST',
        url: decisionUrl,
        headers: mutationHeaders,
        payload: { decision: 'rejected', decisionConfirmed: true, requestId: pilotRequestId },
      });
      expect(decided.statusCode).toBe(200);
      expect(decided.json()).toEqual({ id: pilotRevisionId, status: 'rejected' });
      expect(calls).toEqual([
        ['dashboard', authUserId],
        ['history', authUserId, 'paid', null, null],
        ['set', authUserId, '1200'],
        ['enabled', authUserId, false],
        ['decide', authUserId, pilotRevisionId, 'rejected'],
      ]);
    } finally {
      await app.close();
    }
  });

  it('registers support configuration with verified Owner identity and no-store public projection', async () => {
    const baseline = { telegramUsername: null, revision: 0, updatedAt: null };
    const calls: unknown[] = [];
    const app = buildOwnerControlApp(config(false, false, 'production'), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        supportContact: {
          get: async (actor) => {
            calls.push(actor);
            return baseline;
          },
          set: async (actor, username, revision) => {
            calls.push([actor, username, revision]);
            return {
              telegramUsername: 'support_name',
              revision: 1,
              updatedAt: '2026-09-09T12:00:00.000Z',
            };
          },
          publicContact: async () => ({ telegramUsername: null }),
        },
      }),
    });
    try {
      const publicResponse = await app.inject('/v1/public/support-contact');
      expect(publicResponse.statusCode).toBe(200);
      expect(publicResponse.json()).toEqual({ supportContact: { telegramUsername: null } });
      expect(publicResponse.headers['cache-control']).toBe('no-store, max-age=0');
      expect(publicResponse.headers['access-control-allow-origin']).toBeUndefined();
      expect((await app.inject('/v1/owner/support-contact')).statusCode).toBe(403);
      expect(calls).toEqual([]);
      const headers = { authorization: `Bearer ${bearer}`, origin: 'https://owner.fetanagent.com' };
      const ownerResponse = await app.inject({ url: '/v1/owner/support-contact', headers });
      expect(ownerResponse.statusCode).toBe(200);
      expect(ownerResponse.json()).toEqual({ supportContact: baseline });
      expect(ownerResponse.headers['cache-control']).toBe('no-store, max-age=0');
      const saved = await app.inject({
        method: 'POST',
        url: '/v1/owner/support-contact',
        headers,
        payload: { telegramUsername: '@Support_Name', expectedRevision: 0 },
      });
      expect(saved.statusCode).toBe(200);
      expect(calls).toEqual([authUserId, [authUserId, 'support_name', 0]]);
    } finally {
      await app.close();
    }
  });

  it('serves a no-store, loopback-only Owner page with strict browser policy', async () => {
    const app = buildOwnerControlApp(config(), { runtime: runtime() });
    const response = await app.inject({ method: 'GET', url: '/owner' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store, max-age=0');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['content-security-policy']).toContain(
      `connect-src 'self' https://${OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE}.supabase.co`,
    );
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['permissions-policy']).toContain('payment=()');
    expect(response.body).toContain('FetanAgent Owner');
    expect(response.body).toMatch(/inactive for twelve hours, with a seven-day sign-in limit/u);
    expect(response.body).toContain('id="owner-session-warning"');
    expect(response.body).toContain('id="owner-session-status"');
    expect(response.body).toContain('KemerBet Player ID requests');
    expect(response.body).toContain('This does not prove ownership');
    expect(response.body).toContain('Explicit ownership confirmation');
    expect(response.body).toContain('Player ID ownership associations');
    expect(response.body).toContain('Deposit eligibility decisions');
    expect(response.body).toContain('Change a receiver');
    expect(response.body).toContain('Previous payment records stay intact');
    expect(response.body).toMatch(/does not open a deposit[\s\S]*or move money/u);
    expect(response.body).toContain('TeleBirr five-Player pilot');
    expect(response.body).toContain('25 ETB maximum per deposit and Player');
    expect(response.body).toContain('Emergency stop');
    expect(response.body).toContain('TeleBirr verifier phone pairing');
    expect(response.body).toContain('id="telebirr-device-pairing-button"');
    expect(response.body).toMatch(/Assignment\s+polling and money movement remain disabled/u);
    expect(response.body).toContain('Dry-run deposit intake');
    expect(response.body).toContain('Private KemerBet sign-in');
    expect(response.body).toContain('Transfer is blocked');
    expect(response.body).toContain('KemerBet no-money Companion setup');
    expect(response.body).toContain('Local identity validation');
    expect(response.body).toContain('Windows-protected fingerprint');
    expect(response.body).toContain('Required no-money lookup setup');
    expect(response.body).toContain('id="kemerbet-lookup-profile-setup"');
    expect(response.body).toMatch(
      /id="kemerbet-lookup-profile-setup"\s+role="region" aria-labelledby="kemerbet-agent-title">/u,
    );
    expect(response.body).not.toContain('id="kemerbet-legacy-profile-controls"');
    expect(response.body).toContain('Prepare no-money KemerBet profile');
    expect(response.body).toContain('id="kemerbet-agent-refresh-button" type="button" disabled');
    expect(response.body).toMatch(/Public-key enrollment only/u);
    expect(response.body).toContain('id="companion-device-pairing-form"');
    expect(response.body).toContain('releases/latest/download/FetanAgent-Windows-Companion.zip');
    expect(response.body).toContain('aria-labelledby="kemerbet-session-title" hidden inert');
    expect(response.body).toContain('This browser tab can keep');
    expect(response.body).toMatch(/retained\s+for up to twelve hours/u);
    expect(response.body).toContain('including across Owner-page re-authentication');
    expect(response.body).toContain('id="kemerbet-session-confirmation"');
    expect(response.body).toContain(
      'id="kemerbet-session-status" role="status"\n              aria-live="polite" aria-atomic="true"',
    );
    expect(response.body).toContain(
      'I approve opening a ten-minute private KemerBet sign-in browser.',
    );
    expect(response.body).not.toContain('sb_publishable_');
    await app.close();
  });

  it('keeps Owner open for companion downloads and provides a safe official fallback', async () => {
    const app = buildOwnerControlApp(config(), { runtime: runtime() });
    const response = await app.inject({ method: 'GET', url: '/owner' });
    expect(response.statusCode).toBe(200);
    const repositorySlug = ['pay', 'relayy'].join('');
    const releasesUrl = `https://github.com/${repositorySlug}/${repositorySlug}/releases`;
    const downloadUrl = `${releasesUrl}/latest/download/FetanAgent-Windows-Companion.zip`;
    const links = [...response.body.matchAll(/<a\s[^>]*>[\s\S]*?<\/a>/gu)].map((match) => match[0]);
    for (const url of [downloadUrl, `${downloadUrl}.sha256`]) {
      const matches = links.filter((link) => link.includes(`href="${url}"`));
      expect(matches).toHaveLength(1);
      const link = matches[0]!;
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
      expect(link).toContain('aria-describedby="companion-download-help"');
      expect(link).toContain('(new tab)');
    }
    const releaseLinks = links.filter((link) => link.includes(`href="${releasesUrl}"`));
    expect(releaseLinks).toHaveLength(1);
    expect(releaseLinks[0]).toContain('target="_blank"');
    expect(releaseLinks[0]).toContain('rel="noopener noreferrer"');
    expect(releaseLinks[0]).toContain('>official FetanAgent GitHub releases page (new tab)</a>');
    expect(response.body).toContain('id="companion-download-help"');
    expect(response.body).toContain('already connected, no download or re-pairing is needed');
    expect(response.body).toContain('&ldquo;Not Found&rdquo; or is blocked');
    expect(response.body).toMatch(
      /report the exact error text without passwords,\s+pairing packages, or signed download URLs/u,
    );
    expect(response.body).toMatch(
      /Do not turn off browser or antivirus\s+protection to force a download/u,
    );
    expect(response.body).toContain('A download error does not require a new pairing.');
    await app.close();
  });

  it('returns only public production Auth configuration to the private page', async () => {
    const app = buildOwnerControlApp(config(), { runtime: runtime() });
    const response = await app.inject({ method: 'GET', url: '/owner/config.json' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      companionDevicePairingConfigured: false,
      deploymentTarget: 'production',
      publishableKey: 'sb_publishable_test_key_for_production_only',
      supabaseUrl: `https://${OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE}.supabase.co`,
      telebirrDevicePairingConfigured: false,
    });
    expect(response.body).not.toContain('password');
    await app.close();

    const configuredApp = buildOwnerControlApp(config(true), { runtime: runtime() });
    const configured = await configuredApp.inject({ method: 'GET', url: '/owner/config.json' });
    expect(configured.json()).toMatchObject({ telebirrDevicePairingConfigured: true });
    expect(configured.body).not.toContain('telebirr_assignment_signer_2026_01');
    await configuredApp.close();
  });

  it('restores a rotating idle Owner session after a same-tab reload', async () => {
    const app = buildOwnerControlApp(config(), { runtime: runtime() });
    const response = await app.inject({ method: 'GET', url: '/owner/app.js' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('/auth/v1/token?grant_type=password');
    expect(response.body).toContain('/auth/v1/token?grant_type=refresh_token');
    expect(response.body).toContain('/auth/v1/logout?scope=local');
    expect(response.body).toContain("credentials: 'omit'");
    expect(response.body).toContain("authorization: 'Bearer ' + accessToken");
    expect(response.body).not.toMatch(/localStorage|document\.cookie|indexedDB/u);
    expect(response.body).toContain(
      "const OWNER_SESSION_STORAGE_KEY = 'fetanagent.owner.session.v2'",
    );
    expect(response.body).toContain('window.sessionStorage.setItem(');
    expect(response.body).toContain('window.sessionStorage.getItem(OWNER_SESSION_STORAGE_KEY)');
    expect(response.body).toContain('window.sessionStorage.removeItem(OWNER_SESSION_STORAGE_KEY)');
    expect(response.body).toContain('absoluteExpiresAt: ownerAbsoluteExpiresAt');
    expect(response.body).toContain('idleExpiresAt: ownerSessionExpiresAt');
    expect(response.body).toContain('void restoreOwnerSession()');
    expect(response.body).toContain('Owner session restored after reload.');
    expect(response.body).toContain('const OWNER_IDLE_LIFETIME_MS = 12 * 60 * 60 * 1_000');
    expect(response.body).toContain('const OWNER_ABSOLUTE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000');
    expect(response.body).toContain('const ACCESS_TOKEN_REFRESH_MARGIN_MS = 60 * 1_000');
    expect(response.body).toContain('const OWNER_TOKEN_REQUEST_TIMEOUT_MS = 10 * 1_000');
    expect(response.body).toContain('const OWNER_API_REQUEST_TIMEOUT_MS = 25 * 1_000');
    expect(response.body).toContain('const OWNER_RECONCILIATION_REQUEST_TIMEOUT_MS = 4 * 1_000');
    expect(response.body).toContain('new AbortController()');
    expect(response.body).toContain('const response = await deadline.run(');
    expect(response.body).toContain('return await deadline.run(() => target[property](...args))');
    expect(response.body).toContain("error.message === 'owner_transport_timeout'");
    expect(response.body).toContain("error.message === 'owner_transport_network'");
    expect(response.body).toContain('body: JSON.stringify({ refresh_token: refreshToken })');
    expect(response.body).toContain('value.refresh_token.length < 12');
    expect(response.body).not.toContain('value.refresh_token.length < 20');
    expect(response.body).toContain('Supabase accepted sign-in but returned an unusable session.');
    expect(response.body).toContain('async function loadOwnerDashboardAfterAuthentication(');
    expect(response.body).toContain(
      'Owner authentication succeeded, but dashboard data is temporarily unavailable.',
    );
    expect(response.body).toContain('Your session remains active; select Refresh to retry.');
    expect(response.body).toMatch(
      /signOut\(failureNotice\);\s*return;\s*\} finally \{\s*if \(tokenRequest\) tokenRequest\.deadline\.finish\(\);\s*setBusy\(loginForm, false\);\s*\}\s*await loadOwnerDashboardAfterAuthentication\(/u,
    );
    expect(response.body).toContain(
      'Your saved Owner session is temporarily unreachable. Its idle deadline remains',
    );
    expect(response.body).toContain(
      'Your saved Owner session was rejected or expired. Sign in again to continue.',
    );
    expect(response.body).not.toMatch(
      /setNotice\('Signed in\.[^']*'\);\s*await loadOwnerPlayerQueues\(\);/u,
    );
    expect(response.body).not.toMatch(
      /setNotice\('Owner session restored after reload\.'\);\s*await loadOwnerPlayerQueues\(\);/u,
    );
    expect(response.body).toContain('ownerSessionExpiresAt = currentTime + OWNER_IDLE_LIFETIME_MS');
    expect(response.body).toContain('Your Owner page was inactive for twelve hours.');
    expect(response.body).toContain('refreshToken = undefined');
    expect(response.body).not.toContain('service_role');
    expect(response.body).toContain('/v1/owner/player-registration-requests?limit=25');
    expect(response.body).toContain(
      '/v1/owner/player-registration-association-candidates?limit=25',
    );
    expect(response.body).toContain('/v1/owner/dry-run-deposit-intake?limit=25');
    expect(response.body).toContain('/v1/owner/routine-telebirr-receiver-change-reviews?limit=25');
    expect(response.body).toContain('/v1/owner/routine-telebirr-fast-alerts');
    expect(response.body).toContain('/v1/owner/dry-run-fixture-assessments?limit=50');
    expect(response.body).toContain('/v1/owner/player-deposit-eligibility?limit=50');
    expect(response.body).toContain('/v1/owner/private-live-deposit-pilots/current');
    expect(response.body).toContain('/v1/owner/receiver-accounts');
    expect(response.body).toContain('/v1/owner/kemerbet-agent-profiles');
    expect(response.body).toContain('owner_confirmed_receiver_rotation');
    expect(response.body).toContain("'x-fetanagent-owner-csrf': 'owner-receiver-rotation-v1'");
    expect(response.body).toContain('owner_confirmed_kemerbet_agent_profile');
    expect(response.body).toContain("'x-fetanagent-owner-csrf': 'owner-kemerbet-agent-profile-v1'");
    expect(response.body).toContain('KEMERBET_AGENT_PROFILE_REQUEST_STORAGE_KEY');
    expect(response.body).toContain('readPendingKemerbetAgentProfileRequest()');
    expect(response.body).toContain('persistPendingKemerbetAgentProfileRequest({');
    expect(response.body).toContain('kemerbetLifecycleApplicationGeneration');
    expect(response.body).toContain('currentKemerbetLifecycleObservation(');
    expect(response.body).toContain('beginKemerbetSessionMutation()');
    expect(response.body).toContain('kemerbetAgentProfileLoadSerial');
    expect(response.body).toContain('currentKemerbetAgentProfileLoad(');
    expect(response.body).toContain('kemerbetAgentProfileMutationSerial');
    expect(response.body).toContain('beginKemerbetAgentProfileMutation()');
    expect(response.body).toContain('currentKemerbetAgentProfileMutation(');
    expect(response.body).toContain(
      'The authoritative KemerBet recovery lifecycle is being refreshed.',
    );
    expect(response.body).toContain('exact request ID and original reason are retained');
    expect(response.body).toContain(
      'verify one active no-money KemerBet lookup profile, exactly five eligible Players',
    );
    expect(response.body).toContain(
      'Profile and signer prerequisites are present; the server will recheck all no-money readiness gates',
    );
    expect(response.body).toContain('/v1/owner/kemerbet-session/start');
    expect(response.body).toContain('/v1/owner/kemerbet-session/frame?generation=');
    expect(response.body).toContain('/v1/owner/kemerbet-session/input');
    expect(response.body).toContain('/v1/owner/kemerbet-session/stop');
    expect(response.body).toContain("'x-fetanagent-owner-csrf': 'owner-kemerbet-session-v1'");
    expect(response.body).toContain('owner_confirmed_private_kemerbet_sign_in');
    expect(response.body).toContain("'unclean_session_generation'");
    expect(response.body).toContain("'browser_cleanup_unverified'");
    expect(response.body).toContain("'profile_integrity_unverified'");
    expect(response.body).toContain("'recheck_authorization_spent_failed_terminal'");
    expect(response.body).toContain("'security_recovery_cohort_required'");
    expect(response.body).toContain("'security_recovery_in_progress'");
    expect(response.body).toContain('terminally failed');
    expect(response.body).toContain('It is non-retryable.');
    expect(response.body).toContain('function requireKemerbetReadinessCohortMutation()');
    expect(response.body).toContain("value.phase !== 'idle'");
    expect(response.body).toContain("kemerbetAgentProfileReason.value = 'security_recovery'");
    expect(response.body).toContain(
      'Security recovery must retire it before another private sign-in.',
    );
    expect(response.body).toContain('function privateKemerbetSessionMutationAllowed()');
    expect(response.body).toContain('kemerbetSecurityRecoverySessionAllowed');
    expect(response.body).toContain(
      'kemerbetSessionConfirmation.disabled = !privateKemerbetSessionMutationAllowed()',
    );
    expect(response.body).toContain(
      'const baseDelay = recoveryRequired && !currentKemerbetSession?.active ? 15000',
    );
    expect(response.body).toContain('Status-only recovery checks continue automatically.');
    expect(response.body).toContain('let kemerbetSecurityRecoveryRequired = false');
    expect(response.body).toContain('function applyKemerbetQuarantineMutationBoundary()');
    expect(response.body).toContain("failure.error === 'kemerbet_security_recovery_required'");
    expect(response.body).toContain('kemerbetSecurityRecoveryRequired = true');
    expect(response.body).toContain(
      'document.querySelectorAll(\'[data-kemerbet-state-mutation="ordinary"]\')',
    );
    expect(
      response.body.match(/requireOrdinaryKemerbetMutation\(\)/gu)?.length,
    ).toBeGreaterThanOrEqual(5);
    expect(response.body).toContain("pilotStopButton.disabled = pilot.pilotStatus === 'stopped'");
    expect(response.body).toContain(
      'async function stopCurrentPilot() {\n  if (!currentPilot) return;',
    );
    expect(response.body.match(/requirePilotDryRunMutation\(\)/gu)?.length).toBeGreaterThanOrEqual(
      3,
    );
    expect(
      response.body.match(/requirePrivateKemerbetSessionMutation\(\)/gu)?.length,
    ).toBeGreaterThanOrEqual(4);
    expect(response.body).toContain(
      "(configurationReason === 'security_recovery') !== recoveryRequired",
    );
    expect(response.body).toMatch(
      /await loadKemerbetAgentProfiles\(\);[\s\S]*await Promise\.all\(\[/u,
    );
    expect(response.body).not.toContain('kemerbetAgentProfileForm.requestSubmit');
    expect(response.body).toContain('response.status !== 202');
    expect(response.body).toContain('kemerbetSessionReconnectNeeded = true');
    expect(response.body).toContain('displayedKemerbetFrameSequence');
    expect(response.body).toContain('KEMERBET_TEXT_BATCH_DELAY_MS = 180');
    expect(response.body).toContain("queueKemerbetSessionInput({ kind: 'text', text })");
    expect(response.body).toContain('flushKemerbetPendingText();');
    expect(response.body).not.toContain('imageBase64');
    expect(response.body).toContain('!kemerbetSessionConfirmation.checked');
    expect(response.body).toContain('kemerbetSessionStatus.textContent = startingMessage');
    expect(response.body).toContain('kemerbetSessionStatus.textContent = failureMessage');
    expect(response.body).toContain('if (currentKemerbetSession?.active)');
    expect(response.body).toContain('The private KemerBet sign-in browser is already open.');
    expect(response.body).toContain('KemerBet is already signed in.');
    expect(response.body).toContain('Check the approval box again before retrying.');
    expect(response.body).not.toContain(
      "window.confirm(\n    'Start a ten-minute private KemerBet sign-in browser?",
    );
    expect(response.body).toContain('owner_confirmed_stop_private_kemerbet_session');
    expect(response.body).toContain('createImageBitmap');
    expect(response.body).toContain('KemerBet signed in and retained until');
    expect(response.body).toContain(
      'The authenticated session is retained and preview input is locked.',
    );
    expect(response.body).toContain('owner_confirmed_fixed_telebirr_five_player_pilot');
    expect(response.body).toContain('/v1/owner/telebirr-device-pairing');
    expect(response.body).toContain('owner_confirmed_pairing_only_no_money');
    expect(response.body).toContain(
      "'x-fetanagent-owner-csrf': 'owner-telebirr-device-pairing-v1'",
    );
    expect(response.body).toContain('TELEBIRR_DEVICE_PAIRING_REQUEST_STORAGE_KEY');
    expect(response.body).not.toContain('localStorage');
    expect(response.body).toContain('owner_confirmed_emergency_stop');
    expect(response.body).toContain("'x-fetanagent-owner-csrf': 'private-live-pilot-v1'");
    expect(response.body).toContain('Run advisory fixture');
    expect(response.body).toContain('does not verify, approve, credit, or execute a payment');
    expect(response.body).toContain("reviewButton('Found on KemerBet'");
    expect(response.body).toContain('Confirm ownership only');
    expect(response.body).toContain('does not grant deposit eligibility');
    expect(response.body).not.toContain('enable deposit intake');
    expect(response.body).toContain('Approve deposit eligibility');
    expect(response.body).toContain('Revoke deposit eligibility');
    expect(response.body).not.toContain('innerHTML');
    expect(response.body).not.toContain('/v1/owner/telegram-beta-invites');
    expect(response.body).not.toContain('/FetanAgentBot');
    expect(() => new Function(OWNER_DASHBOARD_JAVASCRIPT)).not.toThrow();
    await app.close();
  });

  it('binds the production Owner page, Auth config, and browser policy to production only', async () => {
    const app = buildOwnerControlApp(config(false, false, 'production'), { runtime: runtime() });
    const [page, publicConfig] = await Promise.all([
      app.inject({ method: 'GET', url: '/owner' }),
      app.inject({ method: 'GET', url: '/owner/config.json' }),
    ]);

    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain(
      `connect-src 'self' https://${OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE}.supabase.co`,
    );
    expect(page.headers['content-security-policy']?.match(/https?:\/\/[^ ;]+/gu)).toEqual([
      `https://${OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE}.supabase.co`,
    ]);
    expect(page.body).toContain('Private production control');
    expect(page.body).toContain('Production · Owner access');
    expect(page.body).toContain('Review payments, manage Players, and keep FetanAgent running.');
    expect(page.body).toContain('id="owner-nav-advanced"');
    expect(page.body).toContain(
      'Production control. Financial actions remain governed by explicit audited switches.',
    );
    expect(page.body).not.toContain('Private staging control');
    expect(publicConfig.json()).toEqual({
      companionDevicePairingConfigured: false,
      deploymentTarget: 'production',
      publishableKey: 'sb_publishable_test_key_for_production_only',
      supabaseUrl: `https://${OWNER_CONTROL_PRODUCTION_PROJECT_REFERENCE}.supabase.co`,
      telebirrDevicePairingConfigured: false,
    });
    await app.close();
  });

  it('serves an aggregate-only one-use KemerBet readiness-cohort control', async () => {
    const app = buildOwnerControlApp(config(), { runtime: runtime() });
    const [page, script] = await Promise.all([
      app.inject({ method: 'GET', url: '/owner' }),
      app.inject({ method: 'GET', url: '/owner/app.js' }),
    ]);

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('KemerBet readiness cohort');
    expect(page.body).toContain('id="kemerbet-readiness-cohort-button"');
    expect(page.body).toContain('The browser sends no Player identifiers, amount, or digest');
    expect(script.statusCode).toBe(200);
    expect(script.body).toContain('/v1/owner/kemerbet-readiness-cohort/prepare');
    expect(script.body).toContain(
      "'x-fetanagent-owner-csrf': 'owner-kemerbet-readiness-cohort-v1'",
    );
    expect(script.body).toContain(
      "confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer'",
    );
    expect(script.body).toContain("currentPilot?.pilotStatus === 'draft'");
    expect(script.body).toContain("currentPilot?.pilotStatus === 'armed'");
    expect(script.body).toContain('!currentPilotLoaded || hasOpenPilot');
    expect(script.body).toContain("failure?.error === 'readiness_cohort_open_pilot'");
    expect(script.body).toContain('Date.parse(pilot.expiresAt) <= Date.now()');
    expect(script.body).toContain(
      'Stop that pilot below before preparing the one-use KemerBet readiness',
    );
    const handler = script.body.slice(
      script.body.indexOf('async function prepareKemerbetReadinessCohort()'),
      script.body.indexOf('function pilotMutationHeaders(requestId)'),
    );
    expect(handler).toContain('body: JSON.stringify({');
    expect(handler).not.toMatch(/playerIds|playerId\b|configurationDigest|amountMinor/u);
    expect(handler).toContain('validKemerbetReadinessCohortReceipt');
    expect(handler).toContain('readPendingKemerbetReadinessRequestId()');
    expect(handler).toContain('reconcilePendingKemerbetReadinessCohort()');
    expect(handler).toContain('persistPendingKemerbetReadinessRequestId(requestId)');
    expect(handler).not.toContain('console.');
    expect(script.body).toContain(
      "'alreadyPrepared,identifiersRedacted,moneyMoved,playersPrepared,transferDisabled'",
    );
    expect(() => new Function(script.body)).not.toThrow();
    await app.close();
  });

  it('does not expose the retired beta-invite routes or Owner form', async () => {
    const app = buildOwnerControlApp(config(), {
      runtime: runtime(),
    });
    const issue = await app.inject({
      method: 'POST',
      url: '/v1/owner/telegram-beta-invites',
      payload: { expiresInSeconds: 86_400 },
    });
    const revoke = await app.inject({
      method: 'POST',
      url: `/v1/owner/telegram-beta-invites/${inviteId}/revoke`,
      payload: { reasonCode: 'owner_cancelled' },
    });
    const page = await app.inject({ method: 'GET', url: '/owner' });
    expect(issue.statusCode).toBe(404);
    expect(revoke.statusCode).toBe(404);
    expect(page.body).not.toContain('Telegram beta invite');
    expect(page.body).not.toContain('invite-form');
    await app.close();
  });

  it('returns a bounded authenticated KemerBet Player-ID review queue', async () => {
    let observed: readonly (number | string)[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        playerRegistrations: {
          associate: async () => {
            throw new Error('not called');
          },
          list: async (actor, limit) => {
            observed = [actor, limit ?? -1];
            return [
              {
                createdAt: '2026-08-11T12:00:00.000Z',
                playerId: 'STAGING-TEST-20260811-01',
                platformCode: 'kemerbet',
                requestId: inviteId,
                status: 'pending_validation',
                updatedAt: '2026-08-11T12:00:00.000Z',
              },
            ];
          },
          listAssociationCandidates: async () => [],
          review: async () => {
            throw new Error('not called');
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/v1/owner/player-registration-requests?limit=20',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      requests: [{ playerId: 'STAGING-TEST-20260811-01', status: 'pending_validation' }],
    });
    expect(observed).toEqual([authUserId, 20]);
    await app.close();
  });

  it('records only an allowlisted non-claiming review decision', async () => {
    let observed: readonly string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        playerRegistrations: {
          associate: async () => {
            throw new Error('not called');
          },
          list: async () => [],
          listAssociationCandidates: async () => [],
          review: async (actor, id, decision) => {
            observed = [actor, id, decision];
            return {
              alreadyRecorded: false,
              requestId: id,
              reviewedAt: '2026-08-11T12:10:00.000Z',
              status: decision,
            };
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'POST',
      url: `/v1/owner/player-registration-requests/${inviteId}/review`,
      headers: { authorization: `Bearer ${bearer}` },
      payload: { decision: 'review_required' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ requestId: inviteId, status: 'review_required' });
    expect(observed).toEqual([authUserId, inviteId, 'review_required']);
    await app.close();
  });

  it('returns a bounded authenticated dry-run deposit projection', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        deposits: {
          list: async (actor, limit) => {
            expect([actor, limit]).toEqual([authUserId, 20]);
            return [
              {
                amountMinor: '2500',
                currencyCode: 'ETB',
                depositIntentId: inviteId,
                depositStatus: 'intake_received',
                openedAt: '2026-08-12T10:00:00.000Z',
                paymentDeadline: '2026-08-12T11:00:00.000Z',
                playerId: '28379330',
                providerCode: 'cbe_birr',
                receiverAccountMasked: '****1234',
                submissionStatus: 'received',
                submittedAt: '2026-08-12T10:05:00.000Z',
                submittedReferenceMasked: '***A1B2',
              },
            ];
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/v1/owner/dry-run-deposit-intake?limit=20',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      deposits: [{ playerId: '28379330', submittedReferenceMasked: '***A1B2' }],
    });
    expect(response.body).not.toContain('ciphertext');
    await app.close();
  });

  it('exposes only a bounded authenticated read-only receiver-change review queue', async () => {
    let observed: readonly (number | string | undefined)[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receiverChangeReviews: {
          list: async (actor, limit, beforeCaseId) => {
            observed = [actor, limit ?? -1, beforeCaseId];
            return [
              {
                caseId: inviteId,
                playerId: '28379330',
                referenceMasked: '***AB12',
                instructedReceiverMasked: '***7494',
                candidateReceiverMasked: '***7002',
                submittedAt: '2026-10-15T12:01:00.000Z',
                recordedAt: '2026-10-15T12:01:01.000Z',
                reasonCode: 'receiver_changed_during_instruction',
              },
            ];
          },
        },
      }),
    });
    const url = '/v1/owner/routine-telebirr-receiver-change-reviews?limit=20';
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: url + '&unexpected=true',
          headers: { authorization: 'Bearer ' + bearer },
        })
      ).statusCode,
    ).toBe(400);
    const response = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: 'Bearer ' + bearer },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      reviews: [{ referenceMasked: '***AB12', reasonCode: 'receiver_changed_during_instruction' }],
    });
    expect(response.body).not.toMatch(/ciphertext|fingerprint|private_chat_id/iu);
    expect(observed).toEqual([authUserId, 20, undefined]);
    const older = await app.inject({
      method: 'GET',
      url: url + '&beforeCaseId=' + inviteId,
      headers: { authorization: 'Bearer ' + bearer },
    });
    expect(older.statusCode).toBe(200);
    expect(observed).toEqual([authUserId, 20, inviteId]);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: url + '&beforeCaseId=bad',
          headers: { authorization: 'Bearer ' + bearer },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });

  it('shows an Owner-only count of held TeleBirr checks without payment identifiers', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrFastAlerts: {
          status: async (actor) => {
            expect(actor).toBe(authUserId);
            return { heldCount: 2, receiptLayoutChanged: true };
          },
        },
      }),
    });
    const url = '/v1/owner/routine-telebirr-fast-alerts';
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
    const response = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ heldCount: 2, receiptLayoutChanged: true });
    expect(response.body).not.toMatch(/reference|player|phone|receiptText/iu);
    await app.close();
  });

  it('records and reviews only an advisory redacted fixture result', async () => {
    const depositIntentId = '55555555-5555-4555-8555-555555555555';
    const assessmentId = '44444444-4444-4444-8444-444444444444';
    let observedReview: readonly string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      now: () => new Date('2026-08-13T10:00:00.000Z'),
      runtime: runtime({
        deposits: {
          list: async () => [
            {
              amountMinor: '2500',
              currencyCode: 'ETB',
              depositIntentId,
              depositStatus: 'intake_received',
              openedAt: '2026-08-09T10:00:00.000Z',
              paymentDeadline: '2026-08-09T11:00:00.000Z',
              playerId: '28379330',
              providerCode: 'cbe_birr',
              receiverAccountMasked: '****1234',
              submissionStatus: 'received',
              submittedAt: '2026-08-09T10:05:00.000Z',
              submittedReferenceMasked: '***7890',
            },
          ],
        },
        assessments: {
          assess: async (_actor, deposit, fixtureId) => ({
            alreadyRecorded: false,
            assessedAt: '2026-08-13T10:00:00.000Z',
            assessmentId,
            depositIntentId: deposit.depositIntentId,
            fixtureId: fixtureId as 'pending-status',
            outcome: 'would_review',
            reasonCode: 'fixture_status_pending',
          }),
          list: async () => [],
          review: async (actor, id, decision) => {
            observedReview = [actor, id, decision];
            return {
              alreadyRecorded: false,
              assessmentId: id,
              decision,
              reviewedAt: '2026-08-13T10:01:00.000Z',
            };
          },
        },
      }),
    });
    const assessmentResponse = await app.inject({
      method: 'POST',
      url: `/v1/owner/dry-run-deposit-intake/${depositIntentId}/fixture-assessments`,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      payload: { fixtureId: 'pending-status' },
    });
    expect(assessmentResponse.statusCode).toBe(201);
    expect(assessmentResponse.json()).toMatchObject({
      outcome: 'would_review',
      reasonCode: 'fixture_status_pending',
    });

    const reviewResponse = await app.inject({
      method: 'POST',
      url: `/v1/owner/dry-run-fixture-assessments/${assessmentId}/review`,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      payload: { decision: 'manual_review_required' },
    });
    expect(reviewResponse.statusCode).toBe(200);
    expect(observedReview).toEqual([authUserId, assessmentId, 'manual_review_required']);
    await app.close();
  });

  it('lists and explicitly associates a reviewed KemerBet Player ID', async () => {
    let associated: readonly string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        playerRegistrations: {
          associate: async (actor, id) => {
            associated = [actor, id];
            return {
              alreadyRecorded: false,
              associatedAt: '2026-08-11T12:15:00.000Z',
              playerAccountId: '33333333-3333-4333-8333-333333333333',
              requestId: id,
            };
          },
          list: async () => [],
          listAssociationCandidates: async () => [
            {
              playerId: '28379330',
              platformCode: 'kemerbet',
              requestId: inviteId,
              reviewedAt: '2026-08-11T12:10:00.000Z',
            },
          ],
          review: async () => {
            throw new Error('not called');
          },
        },
      }),
    });
    const listResponse = await app.inject({
      method: 'GET',
      url: '/v1/owner/player-registration-association-candidates?limit=25',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json()).toMatchObject({ candidates: [{ playerId: '28379330' }] });
    const associateResponse = await app.inject({
      method: 'POST',
      url: `/v1/owner/player-registration-requests/${inviteId}/associate`,
      headers: { authorization: `Bearer ${bearer}` },
      payload: { confirmation: 'owner_verified_platform_ownership' },
    });
    expect(associateResponse.statusCode).toBe(200);
    expect(associated).toEqual([authUserId, inviteId]);
    await app.close();
  });

  it('lists and explicitly decides deposit eligibility without starting a financial action', async () => {
    const playerAccountId = '33333333-3333-4333-8333-333333333333';
    let observedDecision: readonly string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        eligibility: {
          list: async (actor, limit) => {
            expect([actor, limit]).toEqual([authUserId, 50]);
            return [
              {
                playerAccountId,
                playerId: '28379330',
                playerStatus: 'active',
                platformCode: 'kemerbet',
                validationStatus: 'valid',
              },
            ];
          },
          decide: async (actor, id, decision) => {
            observedDecision = [actor, id, decision];
            return {
              alreadyRecorded: false,
              decidedAt: '2026-08-19T16:30:00.000Z',
              decision,
              decisionId: '44444444-4444-4444-8444-444444444444',
              decisionVersion: 1,
              playerAccountId: id,
              reasonCode: 'financial_eligibility_approved',
            };
          },
        },
      }),
    });

    const listResponse = await app.inject({
      method: 'GET',
      url: '/v1/owner/player-deposit-eligibility?limit=50',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json()).toMatchObject({ players: [{ playerId: '28379330' }] });

    const decideResponse = await app.inject({
      method: 'POST',
      url: `/v1/owner/player-deposit-eligibility/${playerAccountId}/decide`,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      payload: {
        confirmation: 'owner_confirmed_financial_eligibility',
        decision: 'eligible',
      },
    });
    expect(decideResponse.statusCode).toBe(200);
    expect(observedDecision).toEqual([authUserId, playerAccountId, 'eligible']);
    await app.close();
  });

  it('rejects a mismatched deposit-eligibility confirmation before authentication', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: async () => {
        throw new Error('authentication must not run');
      },
      runtime: runtime(),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/player-deposit-eligibility/33333333-3333-4333-8333-333333333333/decide',
      payload: {
        confirmation: 'owner_confirmed_financial_revocation',
        decision: 'eligible',
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    await app.close();
  });

  it.each([
    [false, 201],
    [true, 200],
  ] as const)(
    'prepares the current five-Player readiness cohort with an aggregate-only receipt (replay %s)',
    async (alreadyPrepared, expectedStatus) => {
      let observedRequestId: string | undefined;
      let observedClaimRequest: readonly string[] | undefined;
      let observedExport: readonly string[] | undefined;
      const control: OwnerKemerbetReadinessCohortControl = {
        completed: async () => false,
        rootReceipt: async () => undefined,
        prepare: async (players, requestId) => {
          expect(players).toEqual(readinessEligiblePlayers());
          observedRequestId = requestId;
          return {
            alreadyPrepared,
            identifiersRedacted: true,
            moneyMoved: false,
            playersPrepared: 5,
            transferDisabled: true,
          };
        },
      };
      const app = buildOwnerControlApp(config(), {
        fetch: verifiedAuthFetch(),
        kemerbetReadinessCohortControl: control,
        runtime: runtime({
          kemerbetReadinessCohorts: {
            claim: async (actor, requestId) => {
              observedClaimRequest = [actor, requestId];
              return {
                alreadyClaimed: false,
                claimId: '88888888-8888-4888-8888-888888888888',
                players: readinessEligiblePlayers(),
                state: 'prepared',
              };
            },
            markExported: async (actor, requestId, claimId) => {
              observedExport = [actor, requestId, claimId];
              return {
                alreadyRecorded: false,
                claimId,
                state: 'exported',
                transitionedAt: '2026-08-25T09:05:00.000Z',
              };
            },
            recordRootReceipt: async () => {
              throw new Error('root receipt must not run');
            },
          },
        }),
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-readiness-cohort/prepare',
        headers: kemerbetReadinessCohortMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
          requestId: pilotRequestId,
        },
      });

      expect(response.statusCode).toBe(expectedStatus);
      expect(observedRequestId).toBe(pilotRequestId);
      expect(observedClaimRequest).toEqual([authUserId, pilotRequestId]);
      expect(observedExport).toEqual([
        authUserId,
        pilotRequestId,
        '88888888-8888-4888-8888-888888888888',
      ]);
      expect(response.json()).toEqual({
        alreadyPrepared,
        identifiersRedacted: true,
        moneyMoved: false,
        playersPrepared: 5,
        transferDisabled: true,
      });
      expect(response.body).not.toContain('PLAYER_');
      expect(response.body).not.toContain('sha256:');
      await app.close();
    },
  );

  it('fails closed when an exported DB claim has neither a staged pair nor a root receipt', async () => {
    let lifecycleReads = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        lifecycle: async () => {
          lifecycleReads += 1;
          return 'security_recovery_profile_finalized';
        },
        prepare: async () => {
          throw new Error('an exported claim without files must never be treated as staged');
        },
        rootReceipt: async () => undefined,
      },
      runtime: runtime({
        kemerbetReadinessCohorts: {
          claim: async () => ({
            alreadyClaimed: true,
            claimId: '88888888-8888-4888-8888-888888888888',
            players: readinessEligiblePlayers(),
            state: 'exported',
          }),
          markExported: async () => {
            throw new Error('export must not repeat');
          },
          recordRootReceipt: async () => {
            throw new Error('no root receipt exists');
          },
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(lifecycleReads).toBe(2);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'owner_control_unavailable' });
    expect(response.body).not.toContain('PLAYER_');
    await app.close();
  });

  it('reports an expired open pilot before creating or staging a readiness claim', async () => {
    const events: string[] = [];
    const defaultPrivateLivePilot = runtime().privateLivePilot;
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => {
          throw new Error('completion probe must not run');
        },
        prepare: async () => {
          throw new Error('cohort staging must not run');
        },
        rootReceipt: async () => {
          events.push('root-receipt');
          return undefined;
        },
      },
      runtime: runtime({
        kemerbetReadinessCohorts: {
          claim: async () => {
            throw new Error('readiness claim must not run');
          },
          markExported: async () => {
            throw new Error('export must not run');
          },
          recordRootReceipt: async () => {
            throw new Error('root receipt persistence must not run');
          },
        },
        privateLivePilot: {
          ...defaultPrivateLivePilot,
          current: async () =>
            pilotStatus({
              expiresAt: '2026-08-22T23:50:06.000Z',
              pilotStatus: 'draft',
              withinActiveWindow: false,
            }),
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(events).toEqual(['root-receipt', 'root-receipt']);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'readiness_cohort_open_pilot' });
    expect(response.body).not.toContain(pilotRevisionId);
    expect(response.body).not.toContain('PLAYER_');
    await app.close();
  });

  it('fails closed when the private-pilot preflight is unavailable', async () => {
    const defaultPrivateLivePilot = runtime().privateLivePilot;
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => {
          throw new Error('completion probe must not run');
        },
        prepare: async () => {
          throw new Error('cohort staging must not run');
        },
        rootReceipt: async () => undefined,
      },
      runtime: runtime({
        kemerbetReadinessCohorts: {
          claim: async () => {
            throw new Error('readiness claim must not run');
          },
          markExported: async () => {
            throw new Error('export must not run');
          },
          recordRootReceipt: async () => {
            throw new Error('root receipt persistence must not run');
          },
        },
        privateLivePilot: {
          ...defaultPrivateLivePilot,
          current: async () => {
            throw new OwnerPrivateLivePilotUnavailableError();
          },
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'owner_control_unavailable' });
    expect(response.body).not.toContain('PLAYER_');
    await app.close();
  });

  it.each([
    ['imported', 'imported'],
    ['completed', 'succeeded'],
  ] as const)(
    'handles an exact root %s receipt before reusing the %s DB claim',
    async (event, claimState) => {
      const order: string[] = [];
      let observedReceipt: readonly string[] | undefined;
      const claimId = '88888888-8888-4888-8888-888888888888';
      const app = buildOwnerControlApp(config(), {
        fetch: verifiedAuthFetch(),
        kemerbetReadinessCohortControl: {
          completed: async () => {
            throw new Error('legacy completion probe must not run');
          },
          prepare: async () => {
            throw new Error('the consumed one-use input must not be restaged');
          },
          rootReceipt: async () => {
            order.push('root-receipt');
            return { claimId, event };
          },
        },
        runtime: runtime({
          kemerbetReadinessCohorts: {
            claim: async () => {
              order.push('claim');
              return {
                alreadyClaimed: true,
                claimId,
                players: readinessEligiblePlayers(),
                state: claimState,
              };
            },
            markExported: async () => {
              throw new Error('export must not repeat after root import');
            },
            recordRootReceipt: async (recordedClaimId, receiptId, recordedEvent) => {
              order.push('record-root-receipt');
              observedReceipt = [recordedClaimId, receiptId, recordedEvent];
              return {
                alreadyRecorded: false,
                claimId: recordedClaimId,
                event: recordedEvent,
                receiptId,
                state: recordedEvent === 'completed' ? 'succeeded' : 'imported',
                recordedAt: '2026-08-25T09:10:00.000Z',
              };
            },
          },
        }),
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-readiness-cohort/prepare',
        headers: kemerbetReadinessCohortMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
          requestId: pilotRequestId,
        },
      });

      if (event === 'imported') {
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: 'kemerbet_security_recovery_required' });
        expect(order).toEqual(['root-receipt']);
        expect(observedReceipt).toBeUndefined();
        await app.close();
        return;
      }
      expect(response.statusCode).toBe(200);
      expect(order).toEqual([
        'root-receipt',
        'root-receipt',
        'record-root-receipt',
        'claim',
        'root-receipt',
      ]);
      expect(observedReceipt?.[0]).toBe(claimId);
      expect(observedReceipt?.[1]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      );
      expect(observedReceipt?.[2]).toBe(event);
      expect(response.json()).toEqual({
        alreadyPrepared: true,
        identifiersRedacted: true,
        moneyMoved: false,
        playersPrepared: 5,
        transferDisabled: true,
      });
      expect(response.body).not.toContain(claimId);
      expect(response.body).not.toContain('PLAYER_');
      await app.close();
    },
  );

  it('rejects readiness-cohort identifier fields before authentication', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: async () => {
        throw new Error('authentication must not run');
      },
      kemerbetReadinessCohortControl: {
        completed: async () => {
          throw new Error('cohort control must not run');
        },
        rootReceipt: async () => {
          throw new Error('cohort control must not run');
        },
        prepare: async () => {
          throw new Error('cohort control must not run');
        },
      },
      runtime: runtime(),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        playerIds: ['PLAYER_1'],
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    await app.close();
  });

  it.each([
    ['invalid CSRF header', { 'x-fetanagent-owner-csrf': 'wrong-boundary' }],
    ['mismatched idempotency header', { 'x-idempotency-key': inviteId }],
  ])('rejects %s before authentication', async (_label, override) => {
    const app = buildOwnerControlApp(config(), {
      fetch: async () => {
        throw new Error('authentication must not run');
      },
      kemerbetReadinessCohortControl: {
        completed: async () => {
          throw new Error('cohort control must not run');
        },
        rootReceipt: async () => {
          throw new Error('cohort control must not run');
        },
        prepare: async () => {
          throw new Error('cohort control must not run');
        },
      },
      runtime: runtime(),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: { ...kemerbetReadinessCohortMutationHeaders(), ...override },
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    await app.close();
  });

  it('maps a rejected readiness cohort to a fixed conflict without exposing identifiers', async () => {
    const control: OwnerKemerbetReadinessCohortControl = {
      completed: async () => false,
      rootReceipt: async () => undefined,
      prepare: async () => {
        throw new OwnerKemerbetReadinessCohortRejectedError();
      },
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: control,
      runtime: runtime({
        eligibility: {
          decide: async () => {
            throw new Error('decision must not run');
          },
          list: async () => readinessEligiblePlayers(),
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'readiness_cohort_not_ready' });
    expect(response.body).not.toContain('PLAYER_');
    await app.close();
  });

  it('refuses a non-fixed readiness receipt without leaking injected fields', async () => {
    const injectedPlayerId = 'DO_NOT_RETURN_PLAYER';
    const control: OwnerKemerbetReadinessCohortControl = {
      completed: async () => false,
      rootReceipt: async () => undefined,
      prepare: async () =>
        ({
          alreadyPrepared: false,
          identifiersRedacted: true,
          moneyMoved: false,
          playerIds: [injectedPlayerId],
          playersPrepared: 5,
          transferDisabled: true,
        }) as OwnerKemerbetReadinessCohortReceipt,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: control,
      runtime: runtime({
        eligibility: {
          decide: async () => {
            throw new Error('decision must not run');
          },
          list: async () => readinessEligiblePlayers(),
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'owner_control_unavailable' });
    expect(response.body).not.toContain(injectedPlayerId);
    await app.close();
  });

  it('rejects arbitrary Player-ID review notes and decisions before authentication', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: async () => {
        throw new Error('authentication must not run');
      },
      runtime: runtime(),
    });
    const response = await app.inject({
      method: 'POST',
      url: `/v1/owner/player-registration-requests/${inviteId}/review`,
      payload: { decision: 'validated', note: 'raw evidence' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    await app.close();
  });

  it('lists only masked receiver history and rotates an exact Owner-confirmed account', async () => {
    let observed: unknown;
    let observedDisplay: unknown;
    const receiver = {
      accountHolderName: 'FetanAgent Receiver',
      accountReferenceMasked: '***3456',
      activeFrom: '2026-08-22T13:30:00.000Z',
      protectedReference: true,
      providerCode: 'telebirr' as const,
      providerDisplayName: 'TeleBirr',
      receiverRevisionId: '66666666-6666-4666-8666-666666666666',
      receiverStatus: 'active' as const,
      revision: 2,
      rotationReason: 'account_rotation' as const,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receivers: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            return [receiver];
          },
          rotate: async (actor, request) => {
            expect(actor).toBe(authUserId);
            observed = request;
            return receiver;
          },
          setCustomerDisplayName: async (actor, requestId, revisionId, name) => {
            observedDisplay = { actor, requestId, revisionId, name };
            return name;
          },
        },
      }),
    });

    const listed = await app.inject({
      method: 'GET',
      url: '/v1/owner/receiver-accounts',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({ receivers: [receiver] });
    expect(listed.body).not.toContain('0000003456');

    const rotated = await app.inject({
      method: 'POST',
      url: '/v1/owner/receiver-accounts/rotate',
      headers: receiverMutationHeaders(),
      payload: {
        accountHolderName: 'FetanAgent Receiver',
        accountReference: '0000003456',
        confirmation: 'owner_confirmed_receiver_rotation',
        providerCode: 'telebirr',
        requestId: pilotRequestId,
        rotationReason: 'account_rotation',
      },
    });
    expect(rotated.statusCode).toBe(201);
    expect(observed).toEqual({
      accountHolderName: 'FetanAgent Receiver',
      accountReference: '0000003456',
      providerCode: 'telebirr',
      requestId: pilotRequestId,
      rotationReason: 'account_rotation',
    });
    expect(rotated.json()).toEqual({ receiver });
    expect(rotated.body).not.toContain('0000003456');
    const renamed = await app.inject({
      method: 'POST',
      url: '/v1/owner/receiver-accounts/display-name',
      headers: receiverMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_receiver_display_name',
        customerDisplayName: 'Short Bot Name',
        receiverRevisionId: receiver.receiverRevisionId,
        requestId: pilotRequestId,
      },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ customerDisplayName: 'Short Bot Name' });
    expect(observedDisplay).toEqual({
      actor: authUserId,
      requestId: pilotRequestId,
      revisionId: receiver.receiverRevisionId,
      name: 'Short Bot Name',
    });
    await app.close();
  });

  it('shows public availability without auth and reserves method changes for the Owner', async () => {
    const methods = [
      {
        providerCode: 'cbe_birr' as const,
        ownerEnabled: true,
        readiness: 'ready' as const,
        receiverName: 'Receiver',
        receiverMasked: '***3456',
        pendingJobs: 0,
        fencedAttempts: 0,
        changedAt: '2026-10-23T18:00:00.000Z',
      },
      {
        providerCode: 'telebirr' as const,
        ownerEnabled: false,
        readiness: 'phone_not_paired' as const,
        receiverName: 'Receiver',
        receiverMasked: '***7890',
        pendingJobs: 1,
        fencedAttempts: 0,
        changedAt: '2026-10-23T18:00:00.000Z',
      },
    ];
    const set = vi.fn(async () => methods);
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        paymentMethods: {
          list: async () => methods,
          publicStatus: async () => ({ cbe_birr: true, telebirr: false }),
          publicCatalog: async () => ({
            version: 1,
            platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: true }],
            methods: [
              { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
              { code: 'telebirr', displayName: 'TeleBirr', accepting: false, implemented: true },
            ],
          }),
          set,
        },
      }),
    });
    const publicResponse = await app.inject({ method: 'GET', url: '/v1/public/payment-methods' });
    expect(publicResponse.statusCode).toBe(200);
    expect(publicResponse.json()).toEqual({ methods: { cbe_birr: true, telebirr: false } });
    expect(publicResponse.body).not.toContain('Receiver');
    const catalogResponse = await app.inject({ method: 'GET', url: '/v1/public/deposit-catalog' });
    expect(catalogResponse.statusCode).toBe(200);
    expect(catalogResponse.json()).toMatchObject({
      version: 1,
      platforms: [{ code: 'kemerbet', available: true }],
      methods: [
        { code: 'cbe_birr', accepting: true },
        { code: 'telebirr', accepting: false },
      ],
    });
    expect(catalogResponse.headers['cache-control']).toContain('no-store');
    expect(catalogResponse.body).not.toContain('Receiver');
    const privateResponse = await app.inject({
      method: 'GET',
      url: '/v1/owner/payment-methods',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(privateResponse.statusCode).toBe(200);
    expect(privateResponse.json()).toEqual({ methods });
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/owner/payment-methods',
      payload: {
        confirmation: 'owner_confirmed_payment_method_control',
        enabled: false,
        providerCode: 'cbe_birr',
        requestId: pilotRequestId,
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(set).not.toHaveBeenCalled();
    const changed = await app.inject({
      method: 'POST',
      url: '/v1/owner/payment-methods',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-payment-methods-v1',
        'x-idempotency-key': pilotRequestId,
      },
      payload: {
        confirmation: 'owner_confirmed_payment_method_control',
        enabled: false,
        providerCode: 'cbe_birr',
        requestId: pilotRequestId,
      },
    });
    expect(changed.statusCode).toBe(200);
    expect(set).toHaveBeenCalledWith(authUserId, pilotRequestId, 'cbe_birr', false);
    await app.close();
  });

  it('rejects malformed receiver, cross-origin, and extra-field requests before authentication', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const base = {
      accountHolderName: 'FetanAgent Receiver',
      accountReference: '0000003456',
      confirmation: 'owner_confirmed_receiver_rotation',
      providerCode: 'telebirr',
      requestId: pilotRequestId,
      rotationReason: 'account_rotation',
    };
    for (const candidate of [
      {
        payload: { ...base, accountReference: '+0000003456' },
        headers: receiverMutationHeaders(),
      },
      {
        payload: { ...base, providerCode: 'cbe_birr', accountReference: '0000003456' },
        headers: receiverMutationHeaders(),
      },
      {
        payload: { ...base, providerCode: 'cbe_birr', accountReference: '25100000345' },
        headers: receiverMutationHeaders(),
      },
      { payload: { ...base, amount: 25 }, headers: receiverMutationHeaders() },
      { payload: base, headers: { ...receiverMutationHeaders(), origin: 'https://evil.example' } },
      {
        payload: base,
        headers: {
          ...receiverMutationHeaders(),
          'x-fetanagent-owner-csrf': 'private-live-pilot-v1',
        },
      },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/receiver-accounts/rotate',
        headers: candidate.headers,
        payload: candidate.payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('keeps the CBE Birr v2 receiver upgrade route absent by default and validates its exact Owner request when enabled', async () => {
    const disabled = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime(),
    });
    const disabledResponse = await disabled.inject({
      method: 'POST',
      url: '/v1/owner/cbe-birr-receiver-v2/protection-upgrade',
      headers: receiverMutationHeaders(),
      payload: {},
    });
    expect(disabledResponse.statusCode).toBe(404);
    const disabledDashboard = await disabled.inject({ method: 'GET', url: '/owner' });
    expect(disabledDashboard.body).not.toContain('id="cbe-upgrade-form"');
    await disabled.close();

    let observed: unknown;
    const receiver = {
      accountReferenceMasked: '***3456',
      activeFrom: '2026-10-18T16:30:00.000Z',
      lookupProtected: true as const,
      receiverRevisionId: pilotRequestId,
      receiverStatus: 'active' as const,
      revision: 2,
      rotationReason: 'protection_upgrade' as const,
    };
    const enabled = buildOwnerControlApp(config(false, false, 'production', false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receivers: {
          list: async () => [],
          rotate: async () => {
            throw new Error('legacy rotation must not run');
          },
          upgradeCbeBirrProtection: async (actor, request) => {
            expect(actor).toBe(authUserId);
            observed = request;
            return receiver;
          },
        },
      }),
    });
    const enabledDashboard = await enabled.inject({ method: 'GET', url: '/owner' });
    expect(enabledDashboard.body).toContain('id="cbe-upgrade-form"');
    const payload = {
      accountHolderName: 'Synthetic Receiver',
      accountReference: '251000003456',
      confirmation: 'owner_confirmed_cbe_birr_same_receiver_protection_upgrade',
      expectedVersion: 2,
      requestId: pilotRequestId,
    };
    const valid = await enabled.inject({
      method: 'POST',
      url: '/v1/owner/cbe-birr-receiver-v2/protection-upgrade',
      headers: receiverMutationHeaders(),
      payload,
    });
    expect(valid.statusCode).toBe(201);
    expect(observed).toEqual({
      accountHolderName: payload.accountHolderName,
      accountReference: payload.accountReference,
      expectedVersion: 2,
      requestId: pilotRequestId,
    });
    expect(valid.json()).toEqual({ receiver });
    expect(valid.body).not.toContain(payload.accountReference);
    await enabled.close();
  });

  it('rejects malformed CBE Birr v2 upgrade requests before Owner authentication', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(false, false, 'production', false, true), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const base = {
      accountHolderName: 'Synthetic Receiver',
      accountReference: '251000003456',
      confirmation: 'owner_confirmed_cbe_birr_same_receiver_protection_upgrade',
      expectedVersion: 2,
      requestId: pilotRequestId,
    };
    for (const candidate of [
      { payload: { ...base, accountReference: '000003456' }, headers: receiverMutationHeaders() },
      { payload: { ...base, expectedVersion: 0 }, headers: receiverMutationHeaders() },
      { payload: { ...base, expectedVersion: 2.5 }, headers: receiverMutationHeaders() },
      { payload: { ...base, extra: true }, headers: receiverMutationHeaders() },
      {
        payload: { ...base, confirmation: 'owner_confirmed_receiver_rotation' },
        headers: receiverMutationHeaders(),
      },
      { payload: base, headers: { ...receiverMutationHeaders(), origin: 'https://evil.example' } },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/cbe-birr-receiver-v2/protection-upgrade',
        headers: candidate.headers,
        payload: candidate.payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('keeps the CBE provisioning snapshot route gated and returns only matched metadata to Owner', async () => {
    const url = '/v1/owner/cbe-birr-receiver-v2/provisioning-snapshot';
    const payload = {
      confirmation: 'owner_confirmed_cbe_birr_provisioning_snapshot',
      receiverRevisionId: pilotRequestId,
      receiverVersion: 3,
      requestId: pilotRevisionId,
    };
    const disabled = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime(),
    });
    expect(
      (
        await disabled.inject({
          method: 'POST',
          url,
          headers: receiverMutationHeaders(pilotRevisionId),
          payload,
        })
      ).statusCode,
    ).toBe(404);
    await disabled.close();

    const snapshot = Object.freeze({
      receiverRevisionId: pilotRequestId,
      receiverVersion: 3,
      protectionProfileVersion: 2 as const,
      encryptionKeyVersion: 2 as const,
      fingerprintKeyVersion: 2 as const,
      receiverPhone: 'synthetic-field-that-must-not-escape',
    });
    let observed: unknown;
    const enabled = buildOwnerControlApp(config(false, false, 'production', false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receivers: {
          list: async () => [],
          rotate: async () => {
            throw new Error('rotation must not run');
          },
          readCbeBirrProvisioningSnapshot: async (actor, approvedRevision) => {
            expect(actor).toBe(authUserId);
            observed = approvedRevision;
            return snapshot;
          },
        },
      }),
    });
    const result = await enabled.inject({
      method: 'POST',
      url,
      headers: receiverMutationHeaders(pilotRevisionId),
      payload,
    });
    expect(result.statusCode).toBe(200);
    expect(observed).toEqual({ receiverRevisionId: pilotRequestId, receiverVersion: 3 });
    expect(result.json()).toEqual({
      snapshot: {
        receiverRevisionId: pilotRequestId,
        receiverVersion: 3,
        protectionProfileVersion: 2,
        encryptionKeyVersion: 2,
        fingerprintKeyVersion: 2,
      },
    });
    expect(result.body).not.toMatch(/phone|account|keyHex|ciphertext/iu);
    await enabled.close();
  });

  it('rejects malformed CBE provisioning snapshot requests before Owner authentication', async () => {
    let authenticationCalls = 0;
    const url = '/v1/owner/cbe-birr-receiver-v2/provisioning-snapshot';
    const app = buildOwnerControlApp(config(false, false, 'production', false, true), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const payload = {
      confirmation: 'owner_confirmed_cbe_birr_provisioning_snapshot',
      receiverRevisionId: pilotRequestId,
      receiverVersion: 3,
      requestId: pilotRevisionId,
    };
    for (const candidate of [
      {
        payload: { ...payload, receiverRevisionId: 'not-a-uuid' },
        headers: receiverMutationHeaders(pilotRevisionId),
      },
      {
        payload: { ...payload, receiverVersion: 0 },
        headers: receiverMutationHeaders(pilotRevisionId),
      },
      {
        payload: { ...payload, receiverVersion: 3.5 },
        headers: receiverMutationHeaders(pilotRevisionId),
      },
      { payload: { ...payload, extra: true }, headers: receiverMutationHeaders(pilotRevisionId) },
      {
        payload: { ...payload, confirmation: 'unconfirmed' },
        headers: receiverMutationHeaders(pilotRevisionId),
      },
      {
        payload,
        headers: { ...receiverMutationHeaders(pilotRevisionId), origin: 'https://evil.example' },
      },
    ]) {
      const response = await app.inject({ method: 'POST', url, ...candidate });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('fails closed for unauthenticated or unavailable CBE provisioning snapshots', async () => {
    const url = '/v1/owner/cbe-birr-receiver-v2/provisioning-snapshot';
    const payload = {
      confirmation: 'owner_confirmed_cbe_birr_provisioning_snapshot',
      receiverRevisionId: pilotRequestId,
      receiverVersion: 3,
      requestId: pilotRevisionId,
    };
    const app = buildOwnerControlApp(config(false, false, 'production', false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receivers: {
          list: async () => [],
          rotate: async () => {
            throw new Error('rotation must not run');
          },
          readCbeBirrProvisioningSnapshot: async () => {
            throw new Error('synthetic-private-database-detail');
          },
        },
      }),
    });
    const unauthenticated = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-fetanagent-owner-csrf': 'owner-receiver-rotation-v1',
        'x-idempotency-key': pilotRevisionId,
      },
      payload,
    });
    expect(unauthenticated.statusCode).toBe(403);
    const unavailable = await app.inject({
      method: 'POST',
      url,
      headers: receiverMutationHeaders(pilotRevisionId),
      payload,
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain('synthetic-private-database-detail');
    await app.close();
  });

  it('lists and prepares only a credential-free KemerBet agent profile', async () => {
    let observed: unknown;
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => inactiveKemerbetSession,
        start: async () => inactiveKemerbetSession,
        status: async (accountId) => {
          expect(accountId).toBe(profile.platformAgentAccountId);
          return inactiveKemerbetSession;
        },
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            return [profile];
          },
          prepare: async (actor, request) => {
            expect(actor).toBe(authUserId);
            observed = request;
            return profile;
          },
        },
      }),
    });

    const listed = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-agent-profiles',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({ profiles: [profile] });

    const prepared = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'initial_configuration',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(prepared.statusCode).toBe(201);
    expect(prepared.json()).toEqual({ profile });
    expect(observed).toEqual({
      configurationReason: 'initial_configuration',
      requestId: pilotRequestId,
    });
    expect(prepared.body).not.toMatch(/password|cookie|otp|credential/iu);
    await app.close();
  });

  it('returns a domain conflict without invalidating an authenticated Owner session', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => inactiveKemerbetSession,
        start: async () => {
          throw new OwnerKemerbetSessionRejectedError();
        },
        status: async () => inactiveKemerbetSession,
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [profile],
          prepare: async () => profile,
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/start',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_private_kemerbet_sign_in',
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'kemerbet_session_rejected' });
    await app.close();
  });

  it('requires the current profile session to be inactive before retiring that profile', async () => {
    let prepareCalls = 0;
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => activeKemerbetSession,
        start: async () => activeKemerbetSession,
        status: async (accountId) => {
          expect(accountId).toBe(profile.platformAgentAccountId);
          return activeKemerbetSession;
        },
        stop: async () => activeKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [profile],
          prepare: async () => {
            prepareCalls += 1;
            return profile;
          },
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'agent_rotation',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'kemerbet_session_must_stop' });
    expect(prepareCalls).toBe(0);
    await app.close();
  });

  it.each(['staged', 'imported', 'retryable_failed'] as const)(
    'blocks ordinary profile mutation while the one-use readiness lifecycle is %s',
    async (lifecycle) => {
      const profile = {
        configuredAt: '2026-08-22T19:30:00.000Z',
        configurationReason: 'initial_configuration' as const,
        platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
        platformCode: 'kemerbet' as const,
        profileContractVersion: 1 as const,
        profileLabel: 'Primary KemerBet agent revision 1',
        profileRevision: 1,
        profileStatus: 'active' as const,
      };
      let prepareCalls = 0;
      let statusCalls = 0;
      const app = buildOwnerControlApp(config(), {
        fetch: verifiedAuthFetch(),
        kemerbetReadinessCohortControl: {
          completed: async () => false,
          lifecycle: async () => lifecycle,
          prepare: async () => {
            throw new Error('cohort preparation must not run');
          },
          rootReceipt: async () =>
            lifecycle === 'staged'
              ? undefined
              : {
                  claimId: '99999999-9999-4999-8999-999999999999',
                  event: lifecycle,
                },
        },
        kemerbetSessionControl: {
          frame: async () => undefined,
          input: async () => inactiveKemerbetSession,
          start: async () => inactiveKemerbetSession,
          status: async () => {
            statusCalls += 1;
            return inactiveKemerbetSession;
          },
          stop: async () => inactiveKemerbetSession,
        },
        runtime: runtime({
          kemerbetAgentProfiles: {
            list: async () => [profile],
            prepare: async () => {
              prepareCalls += 1;
              return profile;
            },
          },
        }),
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: kemerbetAgentProfileMutationHeaders(),
        payload: {
          configurationReason: 'agent_rotation',
          confirmation: 'owner_confirmed_kemerbet_agent_profile',
          requestId: pilotRequestId,
        },
      });
      expect(response.statusCode).toBe(lifecycle === 'staged' ? 403 : 409);
      expect(prepareCalls).toBe(0);
      expect(statusCalls).toBe(0);
      await app.close();
    },
  );

  it('permits security recovery only for the exact terminal root marker and records the redacted DB acknowledgment', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const recoveredProfile = {
      ...profile,
      configuredAt: '2026-08-28T15:00:00.000Z',
      configurationReason: 'security_recovery' as const,
      platformAgentAccountId: '88888888-8888-4888-8888-888888888888',
      profileLabel: 'Primary KemerBet agent revision 2',
      profileRevision: 2,
    };
    const claimId = '99999999-9999-4999-8999-999999999999';
    const canonicalReceiptId = '66666666-6666-4666-8666-666666666666';
    let recoverCalls = 0;
    const acknowledgments: unknown[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        acknowledgeSecurityRecovery: async (acknowledgment) => {
          acknowledgments.push(acknowledgment);
          return {
            alreadyAcknowledged: false,
            identifiersRedacted: true,
            moneyMoved: false,
            transferDisabled: true,
          };
        },
        completed: async () => false,
        lifecycle: async () => 'security_recovery_failed_terminal',
        prepare: async () => {
          throw new Error('cohort preparation must not run');
        },
        rootReceipt: async () => ({
          claimId,
          event: 'security_recovery_failed_terminal',
        }),
      },
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => quarantinedKemerbetSession,
        start: async () => quarantinedKemerbetSession,
        status: async () => quarantinedKemerbetSession,
        stop: async () => quarantinedKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [profile],
          prepare: async () => {
            throw new Error('plain profile preparation must not run');
          },
          recover: async (actor, request) => {
            expect(actor).toBe(authUserId);
            expect(request).toEqual({ claimId, receiptId: pilotRequestId });
            recoverCalls += 1;
            return {
              claimId,
              profile: recoveredProfile,
              receiptId: canonicalReceiptId,
              recordedAt: '2026-08-28T14:59:59.000Z',
            };
          },
        },
      }),
    });

    const ordinaryRotation = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'agent_rotation',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(ordinaryRotation.statusCode).toBe(409);
    expect(ordinaryRotation.json()).toEqual({ error: 'kemerbet_security_recovery_required' });
    expect(recoverCalls).toBe(0);

    const recovery = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'security_recovery',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(recovery.statusCode).toBe(201);
    expect(recovery.json()).toEqual({ profile: recoveredProfile });
    expect(recoverCalls).toBe(1);
    expect(acknowledgments).toEqual([
      {
        claimId,
        platformAgentAccountId: recoveredProfile.platformAgentAccountId,
        profileRevision: 2,
        receiptId: canonicalReceiptId,
      },
    ]);
    await app.close();
  });

  it('blocks state-expanding recovery actions while keeping the emergency pilot stop reachable', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const claimId = '99999999-9999-4999-8999-999999999999';
    const controlCalls: string[] = [];
    let readinessDatabaseCalls = 0;
    let pilotCalls = 0;
    const stateMutationCalls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        prepare: async () => {
          controlCalls.push('prepare-cohort');
          throw new Error('cohort preparation must remain blocked');
        },
        rootReceipt: async () => ({
          claimId,
          event: 'security_recovery_failed_terminal',
        }),
      },
      kemerbetSessionControl: {
        frame: async () => {
          controlCalls.push('frame');
          throw new Error('frame must remain blocked');
        },
        input: async () => {
          controlCalls.push('input');
          throw new Error('input must remain blocked');
        },
        start: async () => {
          controlCalls.push('start');
          throw new Error('start must remain blocked');
        },
        status: async () => {
          controlCalls.push('status');
          throw new Error('socket status must not override the exact root marker');
        },
        stop: async () => {
          controlCalls.push('stop');
          throw new Error('stop must remain blocked');
        },
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [profile],
          prepare: async () => {
            stateMutationCalls.push('profile-prepare');
            throw new Error('profile preparation must not run');
          },
        },
        kemerbetReadinessCohorts: {
          claim: async () => {
            readinessDatabaseCalls += 1;
            throw new Error('claim must remain blocked');
          },
          markExported: async () => {
            readinessDatabaseCalls += 1;
            throw new Error('export must remain blocked');
          },
          recordRootReceipt: async () => {
            readinessDatabaseCalls += 1;
            throw new Error('terminal receipt belongs only to atomic profile recovery');
          },
        },
        privateLivePilot: {
          ...runtime().privateLivePilot,
          arm: async () => {
            stateMutationCalls.push('pilot-arm');
            throw new Error('pilot arm must remain blocked');
          },
          current: async () => {
            pilotCalls += 1;
            return undefined;
          },
          prepare: async () => {
            stateMutationCalls.push('pilot-prepare');
            throw new Error('pilot preparation must remain blocked');
          },
          stop: async () => {
            stateMutationCalls.push('pilot-stop');
            return pilotStatus({
              pilotStatus: 'stopped',
              stopReasonCode: 'execution_uncertainty',
              stoppedAt: '2026-08-21T20:30:00.000Z',
            });
          },
        },
        eligibility: {
          ...runtime().eligibility,
          decide: async () => {
            stateMutationCalls.push('eligibility-decide');
            throw new Error('eligibility mutation must remain blocked');
          },
        },
        playerRegistrations: {
          ...runtime().playerRegistrations,
          associate: async () => {
            stateMutationCalls.push('player-associate');
            throw new Error('association mutation must remain blocked');
          },
          review: async () => {
            stateMutationCalls.push('player-review');
            throw new Error('review mutation must remain blocked');
          },
        },
        receivers: {
          ...runtime().receivers,
          rotate: async () => {
            stateMutationCalls.push('receiver-rotate');
            throw new Error('receiver mutation must remain blocked');
          },
        },
      }),
    });

    const status = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'profile_integrity_unverified',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    });

    const safeStatusReads = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/v1/owner/kemerbet-agent-profiles',
        headers: { authorization: `Bearer ${bearer}` },
      }),
      app.inject({
        method: 'GET',
        url: '/v1/owner/private-live-deposit-pilots/current',
        headers: { authorization: `Bearer ${bearer}` },
      }),
    ]);
    expect(safeStatusReads.map((response) => response.statusCode)).toEqual([200, 200]);

    const blocked = await Promise.all([
      app.inject({
        method: 'GET',
        url: `/v1/owner/kemerbet-session/frame?generation=${pilotRequestId}&after=0`,
        headers: { authorization: `Bearer ${bearer}` },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/start',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_private_kemerbet_sign_in',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/input',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          frameSequence: 1,
          kind: 'pointer',
          requestId: pilotRequestId,
          sessionGeneration: pilotRequestId,
          x: 1,
          y: 1,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/stop',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_stop_private_kemerbet_session',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-readiness-cohort/prepare',
        headers: kemerbetReadinessCohortMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/owner/player-registration-requests/${pilotRequestId}/review`,
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
        },
        payload: { decision: 'exists' },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/owner/player-registration-requests/${pilotRequestId}/associate`,
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
        },
        payload: { confirmation: 'owner_verified_platform_ownership' },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/owner/player-deposit-eligibility/${pilotRevisionId}/decide`,
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
        },
        payload: {
          confirmation: 'owner_confirmed_financial_eligibility',
          decision: 'eligible',
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/receiver-accounts/rotate',
        headers: receiverMutationHeaders(),
        payload: {
          accountHolderName: 'Exact Receiver',
          accountReference: '0912345678',
          confirmation: 'owner_confirmed_receiver_rotation',
          providerCode: 'telebirr',
          requestId: pilotRequestId,
          rotationReason: 'owner_correction',
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: kemerbetAgentProfileMutationHeaders(),
        payload: {
          configurationReason: 'agent_rotation',
          confirmation: 'owner_confirmed_kemerbet_agent_profile',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/private-live-deposit-pilots/prepare',
        headers: pilotMutationHeaders(),
        payload: {
          activeFrom: '2026-08-28T12:00:00.000Z',
          confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
          expiresAt: '2026-08-29T00:00:00.000Z',
          playerIds: ['PLAYER_1', 'PLAYER_2', 'PLAYER_3', 'PLAYER_4', 'PLAYER_5'],
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
        headers: pilotMutationHeaders(pilotRevisionId),
        payload: {
          confirmation: 'owner_confirmed_dry_run_only',
          requestId: pilotRevisionId,
        },
      }),
    ]);
    for (const response of blocked) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'kemerbet_security_recovery_required' });
    }
    expect(controlCalls).toEqual([]);
    expect(readinessDatabaseCalls).toBe(0);
    expect(pilotCalls).toBe(1);
    expect(stateMutationCalls).toEqual([]);

    const emergencyStop = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/stop`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_emergency_stop',
        reasonCode: 'execution_uncertainty',
        requestId: pilotRevisionId,
      },
    });
    expect(emergencyStop.statusCode).toBe(200);
    expect(emergencyStop.json()).toMatchObject({
      pilot: {
        financiallyActive: false,
        pilotStatus: 'stopped',
        stopReasonCode: 'execution_uncertainty',
        switchMode: 'disabled',
      },
    });
    expect(stateMutationCalls).toEqual(['pilot-stop']);
    await app.close();
  });

  it('allows only exact cohort preparation while the recovered profile awaits durable cohort binding', async () => {
    const oldClaimId = '99999999-9999-4999-8999-999999999999';
    const newClaimId = '88888888-8888-4888-8888-888888888888';
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        lifecycle: async () => 'security_recovery_profile_finalized',
        prepare: async (_players, requestId, claimId) => {
          calls.push(`stage:${requestId}:${claimId}`);
          return {
            alreadyPrepared: false,
            identifiersRedacted: true,
            moneyMoved: false,
            playersPrepared: 5,
            transferDisabled: true,
          };
        },
        rootReceipt: async () => ({
          claimId: oldClaimId,
          event: 'security_recovery_profile_finalized',
        }),
      },
      kemerbetSessionControl: {
        frame: async () => {
          calls.push('frame');
          return undefined;
        },
        input: async () => {
          calls.push('input');
          return inactiveKemerbetSession;
        },
        start: async () => {
          calls.push('start');
          return inactiveKemerbetSession;
        },
        status: async () => inactiveKemerbetSession,
        stop: async () => {
          calls.push('stop');
          return inactiveKemerbetSession;
        },
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => {
            calls.push('profiles');
            return [];
          },
          prepare: async () => {
            calls.push('profile-prepare');
            throw new Error('profile mutation must remain blocked');
          },
        },
        kemerbetReadinessCohorts: {
          claim: async (actor, requestId) => {
            expect(actor).toBe(authUserId);
            expect(requestId).toBe(pilotRequestId);
            calls.push('claim');
            return {
              alreadyClaimed: false,
              claimId: newClaimId,
              players: readinessEligiblePlayers(),
              state: 'prepared',
            };
          },
          markExported: async (actor, requestId, claimId) => {
            expect([actor, requestId, claimId]).toEqual([authUserId, pilotRequestId, newClaimId]);
            calls.push('export');
            return {
              alreadyRecorded: false,
              claimId,
              state: 'exported',
              transitionedAt: '2026-08-28T16:00:00.000Z',
            };
          },
          recordRootReceipt: async () => {
            calls.push('record-root-receipt');
            throw new Error('the phase latch is not a cohort result');
          },
        },
        privateLivePilot: {
          ...runtime().privateLivePilot,
          current: async () => {
            calls.push('pilot-current');
            return undefined;
          },
        },
        receivers: {
          ...runtime().receivers,
          rotate: async () => {
            calls.push('receiver-rotate');
            throw new Error('receiver mutation must remain blocked');
          },
        },
      }),
    });

    const [started, receiver, profile] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/start',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_private_kemerbet_sign_in',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/receiver-accounts/rotate',
        headers: receiverMutationHeaders(),
        payload: {
          accountHolderName: 'Exact Receiver',
          accountReference: '0912345678',
          confirmation: 'owner_confirmed_receiver_rotation',
          providerCode: 'telebirr',
          requestId: pilotRequestId,
          rotationReason: 'owner_correction',
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: kemerbetAgentProfileMutationHeaders(),
        payload: {
          configurationReason: 'security_recovery',
          confirmation: 'owner_confirmed_kemerbet_agent_profile',
          requestId: pilotRequestId,
        },
      }),
    ]);
    expect(started.statusCode).toBe(409);
    expect(receiver.statusCode).toBe(409);
    expect(profile.statusCode).toBe(403);
    expect(calls).toEqual([]);

    const recoveryStatus = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(recoveryStatus.statusCode).toBe(200);
    expect(recoveryStatus.json()).toEqual({
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'security_recovery_cohort_required',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    });
    expect(calls).toEqual([]);

    const prepared = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });
    expect(prepared.statusCode).toBe(201);
    expect(prepared.json()).toEqual({
      alreadyPrepared: false,
      identifiersRedacted: true,
      moneyMoved: false,
      playersPrepared: 5,
      transferDisabled: true,
    });
    expect(calls).toEqual([
      'pilot-current',
      'claim',
      `stage:${pilotRequestId}:${newClaimId}`,
      'export',
    ]);
    await app.close();
  });

  it('projects spent recheck authorization as non-retryable and blocks every mutation mode', async () => {
    const claimId = '88888888-8888-4888-8888-888888888888';
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        lifecycle: async () => 'recheck_authorization_spent_failed_terminal',
        prepare: async () => {
          calls.push('cohort-prepare');
          throw new Error('spent authorization must not be prepared');
        },
        rootReceipt: async () => ({
          claimId,
          event: 'recheck_authorization_spent_failed_terminal',
        }),
      },
      kemerbetSessionControl: {
        frame: async () => {
          calls.push('frame');
          return undefined;
        },
        input: async () => {
          calls.push('input');
          return inactiveKemerbetSession;
        },
        start: async () => {
          calls.push('start');
          return inactiveKemerbetSession;
        },
        status: async () => {
          calls.push('status');
          return inactiveKemerbetSession;
        },
        stop: async () => {
          calls.push('stop');
          return inactiveKemerbetSession;
        },
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => {
            calls.push('profiles');
            return [];
          },
          prepare: async () => {
            calls.push('profile-prepare');
            throw new Error('spent authorization must not rotate a profile');
          },
        },
        kemerbetReadinessCohorts: {
          claim: async () => {
            calls.push('claim');
            throw new Error('spent authorization must not claim another cohort');
          },
          markExported: async () => {
            calls.push('export');
            throw new Error('spent authorization must not export another cohort');
          },
          recordRootReceipt: async () => {
            calls.push('record');
            throw new Error('spent authorization is already terminal');
          },
        },
      }),
    });

    const status = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'recheck_authorization_spent_failed_terminal',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    });

    const [ordinary, cohort, recovery] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/start',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_private_kemerbet_sign_in',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-readiness-cohort/prepare',
        headers: kemerbetReadinessCohortMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
          requestId: pilotRequestId,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: kemerbetAgentProfileMutationHeaders(),
        payload: {
          configurationReason: 'security_recovery',
          confirmation: 'owner_confirmed_kemerbet_agent_profile',
          requestId: pilotRequestId,
        },
      }),
    ]);
    expect(ordinary.statusCode).toBe(409);
    expect(cohort.statusCode).toBe(409);
    expect(recovery.statusCode).toBe(403);
    expect(calls).toEqual([]);
    await app.close();
  });

  it('allows the private session and companion-gated dry-run pilot lanes for a staged cohort', async () => {
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        lifecycle: async () => 'security_recovery_cohort_staged',
        prepare: async () => {
          calls.push('cohort-prepare');
          throw new Error('recovery cohort must not be replaced');
        },
        rootReceipt: async () => undefined,
      },
      kemerbetSessionControl: {
        frame: async () => {
          calls.push('frame');
          return {
            generation: pilotRequestId,
            image: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
            sequence: 1,
          };
        },
        input: async () => {
          calls.push('input');
          return activeKemerbetSession;
        },
        start: async () => {
          calls.push('start');
          return activeKemerbetSession;
        },
        status: async () => {
          calls.push('status');
          return inactiveKemerbetSession;
        },
        stop: async () => {
          calls.push('stop');
          return inactiveKemerbetSession;
        },
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [
            {
              configuredAt: '2026-08-30T17:00:00.000Z',
              configurationReason: 'security_recovery',
              platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
              platformCode: 'kemerbet',
              profileContractVersion: 1,
              profileLabel: 'Primary KemerBet agent revision 2',
              profileRevision: 2,
              profileStatus: 'active',
            },
          ],
          prepare: async () => {
            throw new Error('profile rotation must remain blocked');
          },
        },
        kemerbetReadinessCohorts: {
          ...runtime().kemerbetReadinessCohorts,
          claim: async () => {
            calls.push('claim');
            throw new Error('recovery cohort must not be replaced');
          },
        },
        privateLivePilot: {
          ...runtime().privateLivePilot,
          arm: async () => {
            calls.push('pilot-arm');
            return {
              alreadyApplied: false,
              status: pilotStatus({ pilotStatus: 'armed', switchMode: 'dry_run' }),
            };
          },
          prepare: async () => {
            calls.push('pilot-prepare');
            return pilotStatus();
          },
          stop: async () => {
            calls.push('pilot-stop');
            return pilotStatus({
              pilotStatus: 'stopped',
              stopReasonCode: 'execution_uncertainty',
              stoppedAt: '2026-09-05T18:30:00.000Z',
            });
          },
        },
      }),
    });

    const status = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      securityRecoverySessionAllowed: true,
      session: inactiveKemerbetSession,
    });

    const start = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/start',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_private_kemerbet_sign_in',
        requestId: pilotRequestId,
      },
    });
    expect(start.statusCode).toBe(202);
    expect(start.json()).toEqual({
      securityRecoverySessionAllowed: true,
      session: activeKemerbetSession,
    });

    const frame = await app.inject({
      method: 'GET',
      url: `/v1/owner/kemerbet-session/frame?generation=${pilotRequestId}&after=0`,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(frame.statusCode).toBe(200);
    expect(frame.headers['x-fetanagent-frame-sequence']).toBe('1');

    const input = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/input',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        frameSequence: 1,
        kind: 'pointer',
        requestId: pilotRequestId,
        sessionGeneration: pilotRequestId,
        x: 10,
        y: 20,
      },
    });
    expect(input.statusCode).toBe(200);
    expect(input.json()).toEqual({
      securityRecoverySessionAllowed: true,
      session: activeKemerbetSession,
    });

    const stop = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/stop',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_stop_private_kemerbet_session',
        requestId: pilotRequestId,
      },
    });
    expect(stop.statusCode).toBe(202);
    expect(stop.json()).toEqual({
      securityRecoverySessionAllowed: true,
      session: inactiveKemerbetSession,
    });

    const cohort = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-readiness-cohort/prepare',
      headers: kemerbetReadinessCohortMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
        requestId: pilotRequestId,
      },
    });
    expect(cohort.statusCode).toBe(409);

    const prepared = await app.inject({
      method: 'POST',
      url: '/v1/owner/private-live-deposit-pilots/prepare',
      headers: pilotMutationHeaders(),
      payload: {
        activeFrom: '2026-09-05T18:00:00.000Z',
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: '2026-09-06T06:00:00.000Z',
        playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
        requestId: pilotRequestId,
      },
    });
    expect(prepared.statusCode).toBe(201);

    const armed = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_dry_run_only',
        requestId: pilotRevisionId,
      },
    });
    expect(armed.statusCode).toBe(200);
    expect(armed.json()).toMatchObject({
      status: { financiallyActive: false, pilotStatus: 'armed', switchMode: 'dry_run' },
    });

    const pilotStop = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/stop`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_emergency_stop',
        reasonCode: 'execution_uncertainty',
        requestId: pilotRevisionId,
      },
    });
    expect(pilotStop.statusCode).toBe(200);
    expect(pilotStop.json()).toMatchObject({
      pilot: { financiallyActive: false, pilotStatus: 'stopped', switchMode: 'disabled' },
    });
    expect(calls).toEqual([
      'status',
      'start',
      'frame',
      'input',
      'stop',
      'pilot-prepare',
      'pilot-arm',
      'pilot-stop',
    ]);
    await app.close();
  });

  it('does not require the retired hosted-session socket for a configured companion recovery cohort', async () => {
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      kemerbetReadinessCohortControl: {
        completed: async () => false,
        lifecycle: async () => 'security_recovery_cohort_staged',
        prepare: async () => {
          throw new Error('the existing recovery cohort must not be replaced');
        },
        rootReceipt: async () => undefined,
      },
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => {
          throw new Error('the retired hosted session must not receive input');
        },
        start: async () => {
          throw new Error('the retired hosted session must not start');
        },
        status: async () => {
          calls.push('hosted-status');
          throw new Error('the retired hosted-session socket is absent');
        },
        stop: async () => {
          throw new Error('the retired hosted session must not stop');
        },
      },
      runtime: runtime({
        privateLivePilot: {
          ...runtime().privateLivePilot,
          prepare: async () => {
            calls.push('pilot-prepare');
            return pilotStatus();
          },
        },
      }),
    });

    const status = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'security_recovery_in_progress',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    });

    const prepared = await app.inject({
      method: 'POST',
      url: '/v1/owner/private-live-deposit-pilots/prepare',
      headers: pilotMutationHeaders(),
      payload: {
        activeFrom: '2026-09-05T18:00:00.000Z',
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: '2026-09-06T06:00:00.000Z',
        playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
        requestId: pilotRequestId,
      },
    });
    expect(prepared.statusCode).toBe(201);
    expect(calls).toEqual(['pilot-prepare']);
    await app.close();
  });

  it.each(['imported', 'retryable_failed'] as const)(
    'keeps every mutation blocked while recovery remains %s',
    async (lifecycle) => {
      const calls: string[] = [];
      const app = buildOwnerControlApp(config(), {
        fetch: verifiedAuthFetch(),
        kemerbetReadinessCohortControl: {
          completed: async () => false,
          lifecycle: async () => lifecycle,
          prepare: async () => {
            calls.push('cohort-prepare');
            throw new Error('recovery cohort must not be replaced');
          },
          rootReceipt: async () => ({
            claimId: '88888888-8888-4888-8888-888888888888',
            event: lifecycle,
          }),
        },
        kemerbetSessionControl: {
          frame: async () => undefined,
          input: async () => inactiveKemerbetSession,
          start: async () => {
            calls.push('start');
            return inactiveKemerbetSession;
          },
          status: async () => {
            calls.push('status');
            return inactiveKemerbetSession;
          },
          stop: async () => inactiveKemerbetSession,
        },
        runtime: runtime({
          kemerbetReadinessCohorts: {
            ...runtime().kemerbetReadinessCohorts,
            claim: async () => {
              calls.push('claim');
              throw new Error('recovery cohort must not be replaced');
            },
          },
        }),
      });

      const status = await app.inject({
        method: 'GET',
        url: '/v1/owner/kemerbet-session',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toMatchObject({
        session: {
          quarantine: {
            reasonCode: 'security_recovery_in_progress',
            recoveryRequired: true,
          },
          transferDisabled: true,
        },
      });

      const [start, cohort] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/v1/owner/kemerbet-session/start',
          headers: kemerbetSessionMutationHeaders(),
          payload: {
            confirmation: 'owner_confirmed_private_kemerbet_sign_in',
            requestId: pilotRequestId,
          },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/owner/kemerbet-readiness-cohort/prepare',
          headers: kemerbetReadinessCohortMutationHeaders(),
          payload: {
            confirmation: 'owner_confirmed_kemerbet_readiness_five_player_no_transfer',
            requestId: pilotRequestId,
          },
        }),
      ]);
      expect(start.statusCode).toBe(409);
      expect(cohort.statusCode).toBe(409);
      expect(calls).toEqual([]);
      await app.close();
    },
  );

  it('never treats generic private-session unavailability as recovery authority', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    let prepareCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => inactiveKemerbetSession,
        start: async () => inactiveKemerbetSession,
        status: async () => {
          throw new Error('unavailable');
        },
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [profile],
          prepare: async () => {
            prepareCalls += 1;
            return profile;
          },
        },
      }),
    });
    const recovery = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'security_recovery',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(recovery.statusCode).toBe(403);
    expect(prepareCalls).toBe(0);
    await app.close();
  });

  it('serializes profile retirement behind Start and rejects it after the session becomes active', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const startEntered = deferred<void>();
    const releaseStart = deferred<void>();
    const secondAuthenticationStarted = deferred<void>();
    let authenticationCalls = 0;
    let databasePrepareCalls = 0;
    let profileListCalls = 0;
    let profileReadWhileStartPending = false;
    let sessionActive = false;
    let startPending = false;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        if (authenticationCalls === 2) secondAuthenticationStarted.resolve();
        return new Response(JSON.stringify({ id: authUserId }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => activeKemerbetSession,
        start: async (accountId) => {
          expect(accountId).toBe(profile.platformAgentAccountId);
          sessionActive = true;
          startPending = true;
          startEntered.resolve();
          await releaseStart.promise;
          startPending = false;
          return activeKemerbetSession;
        },
        status: async (accountId) => {
          expect(accountId).toBe(profile.platformAgentAccountId);
          return sessionActive ? activeKemerbetSession : inactiveKemerbetSession;
        },
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            profileListCalls += 1;
            if (startPending) profileReadWhileStartPending = true;
            return [profile];
          },
          prepare: async () => {
            databasePrepareCalls += 1;
            return profile;
          },
        },
      }),
    });

    const startResponse = app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/start',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_private_kemerbet_sign_in',
        requestId: pilotRequestId,
      },
    });
    await startEntered.promise;

    let prepareSettled = false;
    const prepareResponse = app
      .inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: kemerbetAgentProfileMutationHeaders(),
        payload: {
          configurationReason: 'agent_rotation',
          confirmation: 'owner_confirmed_kemerbet_agent_profile',
          requestId: pilotRequestId,
        },
      })
      .then((response) => {
        prepareSettled = true;
        return response;
      });
    await secondAuthenticationStarted.promise;
    await nextEventLoopTurn();

    expect(prepareSettled).toBe(false);
    expect(profileListCalls).toBe(1);
    expect(databasePrepareCalls).toBe(0);
    expect(profileReadWhileStartPending).toBe(false);

    releaseStart.resolve();
    const [started, prepared] = await Promise.all([startResponse, prepareResponse]);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ session: activeKemerbetSession });
    expect(prepared.statusCode).toBe(409);
    expect(prepared.json()).toEqual({ error: 'kemerbet_session_must_stop' });
    expect(profileListCalls).toBe(2);
    expect(databasePrepareCalls).toBe(0);
    expect(profileReadWhileStartPending).toBe(false);
    expect(authenticationCalls).toBe(2);
    await app.close();
  });

  it('serializes Start behind profile retirement and binds it to the newly active profile', async () => {
    const oldProfile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const newProfile = {
      ...oldProfile,
      configuredAt: '2026-08-27T12:00:00.000Z',
      configurationReason: 'agent_rotation' as const,
      platformAgentAccountId: '88888888-8888-4888-8888-888888888888',
      profileLabel: 'Primary KemerBet agent revision 2',
      profileRevision: 2,
    };
    const rotationRequestId = '66666666-6666-4666-8666-666666666666';
    const prepareEntered = deferred<void>();
    const releasePrepare = deferred<void>();
    const secondAuthenticationStarted = deferred<void>();
    const events: string[] = [];
    const startedAccountIds: string[] = [];
    let authenticationCalls = 0;
    let databasePrepareCalls = 0;
    let preparePending = false;
    let profileListCalls = 0;
    let profileReadWhilePreparePending = false;
    let rotated = false;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        if (authenticationCalls === 2) secondAuthenticationStarted.resolve();
        return new Response(JSON.stringify({ id: authUserId }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => activeKemerbetSession,
        start: async (accountId) => {
          events.push(`start:${accountId}`);
          startedAccountIds.push(accountId);
          return activeKemerbetSession;
        },
        status: async (accountId) => {
          events.push(`status:${accountId}`);
          expect(accountId).toBe(oldProfile.platformAgentAccountId);
          return inactiveKemerbetSession;
        },
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            profileListCalls += 1;
            if (preparePending) profileReadWhilePreparePending = true;
            const profile = rotated ? newProfile : oldProfile;
            events.push(`list:${profile.platformAgentAccountId}`);
            return [profile];
          },
          prepare: async (actor, request) => {
            expect(actor).toBe(authUserId);
            expect(request).toEqual({
              configurationReason: 'agent_rotation',
              requestId: rotationRequestId,
            });
            databasePrepareCalls += 1;
            preparePending = true;
            events.push('prepare:entered');
            prepareEntered.resolve();
            await releasePrepare.promise;
            rotated = true;
            preparePending = false;
            events.push('prepare:completed');
            return newProfile;
          },
        },
      }),
    });

    const prepareResponse = app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(rotationRequestId),
      payload: {
        configurationReason: 'agent_rotation',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: rotationRequestId,
      },
    });
    await prepareEntered.promise;

    let startSettled = false;
    const startResponse = app
      .inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/start',
        headers: kemerbetSessionMutationHeaders(),
        payload: {
          confirmation: 'owner_confirmed_private_kemerbet_sign_in',
          requestId: pilotRequestId,
        },
      })
      .then((response) => {
        startSettled = true;
        return response;
      });
    await secondAuthenticationStarted.promise;
    await nextEventLoopTurn();

    expect(startSettled).toBe(false);
    expect(profileListCalls).toBe(1);
    expect(databasePrepareCalls).toBe(1);
    expect(startedAccountIds).toEqual([]);
    expect(profileReadWhilePreparePending).toBe(false);

    releasePrepare.resolve();
    const [prepared, started] = await Promise.all([prepareResponse, startResponse]);
    expect(prepared.statusCode).toBe(201);
    expect(prepared.json()).toEqual({ profile: newProfile });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ session: activeKemerbetSession });
    expect(startedAccountIds).toEqual([newProfile.platformAgentAccountId]);
    expect(profileListCalls).toBe(2);
    expect(databasePrepareCalls).toBe(1);
    expect(profileReadWhilePreparePending).toBe(false);
    expect(authenticationCalls).toBe(2);
    expect(events).toEqual([
      `list:${oldProfile.platformAgentAccountId}`,
      `status:${oldProfile.platformAgentAccountId}`,
      'prepare:entered',
      'prepare:completed',
      `list:${newProfile.platformAgentAccountId}`,
      `start:${newProfile.platformAgentAccountId}`,
    ]);
    await app.close();
  });

  it('invalidates the interactive active-profile cache after a safe profile rotation', async () => {
    const oldProfile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const newProfile = {
      ...oldProfile,
      configuredAt: '2026-08-22T19:35:00.000Z',
      configurationReason: 'agent_rotation' as const,
      platformAgentAccountId: '88888888-8888-4888-8888-888888888888',
      profileLabel: 'Primary KemerBet agent revision 2',
      profileRevision: 2,
    };
    let rotated = false;
    const observedStatusAccounts: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: {
        frame: async () => undefined,
        input: async () => inactiveKemerbetSession,
        start: async () => inactiveKemerbetSession,
        status: async (accountId) => {
          observedStatusAccounts.push(accountId);
          return accountId === oldProfile.platformAgentAccountId
            ? inactiveKemerbetSession
            : inactiveKemerbetSession;
        },
        stop: async () => inactiveKemerbetSession,
      },
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async () => [rotated ? newProfile : oldProfile],
          prepare: async () => {
            rotated = true;
            return newProfile;
          },
        },
      }),
    });

    for (const expectedAccountId of [oldProfile.platformAgentAccountId]) {
      const status = await app.inject({
        method: 'GET',
        url: '/v1/owner/kemerbet-session',
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toEqual({ session: inactiveKemerbetSession });
      expect(observedStatusAccounts.at(-1)).toBe(expectedAccountId);
    }
    const prepared = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-agent-profiles/prepare',
      headers: kemerbetAgentProfileMutationHeaders(),
      payload: {
        configurationReason: 'agent_rotation',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId: pilotRequestId,
      },
    });
    expect(prepared.statusCode).toBe(201);

    const afterRotation = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(afterRotation.statusCode).toBe(200);
    expect(observedStatusAccounts).toEqual([
      oldProfile.platformAgentAccountId,
      oldProfile.platformAgentAccountId,
      newProfile.platformAgentAccountId,
    ]);
    await app.close();
  });

  it('rejects credential fields and invalid KemerBet profile mutation headers before authentication', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const base = {
      configurationReason: 'initial_configuration',
      confirmation: 'owner_confirmed_kemerbet_agent_profile',
      requestId: pilotRequestId,
    };
    for (const candidate of [
      {
        payload: { ...base, password: 'forbidden' },
        headers: kemerbetAgentProfileMutationHeaders(),
      },
      {
        payload: base,
        headers: { ...kemerbetAgentProfileMutationHeaders(), origin: 'https://evil.example' },
      },
      {
        payload: base,
        headers: {
          ...kemerbetAgentProfileMutationHeaders(),
          'x-fetanagent-owner-csrf': 'owner-receiver-rotation-v1',
        },
      },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-agent-profiles/prepare',
        headers: candidate.headers,
        payload: candidate.payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('rejects malformed private-preview text batches before authentication', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const base = {
      frameSequence: 1,
      kind: 'text',
      requestId: pilotRequestId,
      sessionGeneration: pilotRequestId,
    };
    for (const payload of [
      { ...base, text: '' },
      { ...base, text: 'A'.repeat(65) },
      { ...base, text: 'contains`backtick' },
      { ...base, text: 'contains\nnewline' },
      { ...base, text: 'valid', password: 'forbidden' },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/input',
        headers: kemerbetSessionMutationHeaders(),
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('controls only the active profile through the exact private no-transfer session boundary', async () => {
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const observed: unknown[] = [];
    const control: OwnerKemerbetSessionControl = {
      frame: async (accountId, generation, after) => {
        observed.push(['frame', accountId, generation, after]);
        return {
          generation,
          image: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
          sequence: 1,
        };
      },
      status: async (accountId) => {
        observed.push(['status', accountId]);
        return activeKemerbetSession;
      },
      start: async (accountId, requestId) => {
        observed.push(['start', accountId, requestId]);
        return activeKemerbetSession;
      },
      input: async (accountId, value) => {
        observed.push(['input', accountId, value]);
        return activeKemerbetSession;
      },
      stop: async (accountId, requestId) => {
        observed.push(['stop', accountId, requestId]);
        return inactiveKemerbetSession;
      },
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      kemerbetSessionControl: control,
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            return [profile];
          },
          prepare: async () => profile,
        },
      }),
    });

    const status = await app.inject({
      method: 'GET',
      url: '/v1/owner/kemerbet-session',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ session: activeKemerbetSession });

    const started = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/start',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_private_kemerbet_sign_in',
        requestId: pilotRequestId,
      },
    });
    expect(started.statusCode).toBe(202);

    const frame = await app.inject({
      method: 'GET',
      url: `/v1/owner/kemerbet-session/frame?generation=${pilotRequestId}&after=0`,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(frame.statusCode).toBe(200);
    expect(frame.headers['content-type']).toBe('image/jpeg');
    expect(frame.headers['x-fetanagent-frame-sequence']).toBe('1');

    for (const payload of [
      {
        frameSequence: 1,
        kind: 'pointer',
        requestId: pilotRequestId,
        sessionGeneration: pilotRequestId,
        x: 123,
        y: 456,
      },
      {
        frameSequence: 1,
        key: 'A',
        kind: 'key',
        requestId: pilotRequestId,
        sessionGeneration: pilotRequestId,
      },
      {
        frameSequence: 1,
        kind: 'text',
        requestId: pilotRequestId,
        sessionGeneration: pilotRequestId,
        text: 'owner-login',
      },
    ]) {
      const input = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/input',
        headers: kemerbetSessionMutationHeaders(),
        payload,
      });
      expect(input.statusCode).toBe(200);
      expect(input.json()).toEqual({ session: activeKemerbetSession });
    }

    const stopped = await app.inject({
      method: 'POST',
      url: '/v1/owner/kemerbet-session/stop',
      headers: kemerbetSessionMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_stop_private_kemerbet_session',
        requestId: pilotRequestId,
      },
    });
    expect(stopped.statusCode).toBe(202);
    expect(stopped.json()).toEqual({ session: inactiveKemerbetSession });
    expect(observed).toEqual([
      ['status', profile.platformAgentAccountId],
      ['start', profile.platformAgentAccountId, pilotRequestId],
      ['frame', profile.platformAgentAccountId, pilotRequestId, 0],
      [
        'input',
        profile.platformAgentAccountId,
        {
          frameSequence: 1,
          kind: 'pointer',
          requestId: pilotRequestId,
          sessionGeneration: pilotRequestId,
          x: 123,
          y: 456,
        },
      ],
      [
        'input',
        profile.platformAgentAccountId,
        {
          frameSequence: 1,
          key: 'A',
          kind: 'key',
          requestId: pilotRequestId,
          sessionGeneration: pilotRequestId,
        },
      ],
      [
        'input',
        profile.platformAgentAccountId,
        {
          frameSequence: 1,
          kind: 'text',
          requestId: pilotRequestId,
          sessionGeneration: pilotRequestId,
          text: 'owner-login',
        },
      ],
      ['stop', profile.platformAgentAccountId, pilotRequestId],
    ]);
    expect(JSON.stringify(observed)).not.toMatch(/password|otp|cookie|amount|transfer/iu);
    await app.close();
  });

  it('coalesces and caches interactive Owner and profile checks for at most five seconds', async () => {
    let nowMs = Date.parse('2026-08-27T12:00:00.000Z');
    let authenticationCalls = 0;
    let profileCalls = 0;
    const profile = {
      configuredAt: '2026-08-22T19:30:00.000Z',
      configurationReason: 'initial_configuration' as const,
      platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
      platformCode: 'kemerbet' as const,
      profileContractVersion: 1 as const,
      profileLabel: 'Primary KemerBet agent revision 1',
      profileRevision: 1,
      profileStatus: 'active' as const,
    };
    const control: OwnerKemerbetSessionControl = {
      frame: async () => undefined,
      input: async () => activeKemerbetSession,
      start: async () => activeKemerbetSession,
      status: async () => activeKemerbetSession,
      stop: async () => inactiveKemerbetSession,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        return new Response(JSON.stringify({ id: authUserId }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
      kemerbetSessionControl: control,
      now: () => new Date(nowMs),
      runtime: runtime({
        kemerbetAgentProfiles: {
          list: async (actor) => {
            expect(actor).toBe(authUserId);
            profileCalls += 1;
            return [profile];
          },
          prepare: async () => profile,
        },
      }),
    });
    const ownerHeaders = { authorization: `Bearer ${bearer}` };
    const statusRequest = () =>
      app.inject({ method: 'GET', url: '/v1/owner/kemerbet-session', headers: ownerHeaders });
    const frameRequest = () =>
      app.inject({
        method: 'GET',
        url: `/v1/owner/kemerbet-session/frame?generation=${pilotRequestId}&after=1`,
        headers: ownerHeaders,
      });

    const [status, frame] = await Promise.all([statusRequest(), frameRequest()]);
    expect(status.statusCode).toBe(200);
    expect(frame.statusCode).toBe(204);
    expect(authenticationCalls).toBe(1);
    expect(profileCalls).toBe(1);

    expect((await statusRequest()).statusCode).toBe(200);
    expect(authenticationCalls).toBe(1);
    expect(profileCalls).toBe(1);

    nowMs += 5_001;
    expect((await frameRequest()).statusCode).toBe(204);
    expect(authenticationCalls).toBe(2);
    expect(profileCalls).toBe(2);

    const source = readFileSync(new URL('./app.ts', import.meta.url), 'utf8');
    expect(source).toContain("createHash('sha256').update(token, 'utf8').digest('hex')");
    expect(source).toContain('const INTERACTIVE_SESSION_CACHE_MAX_ENTRIES = 8');
    await app.close();
  });

  it('rejects private session credential, amount, Transfer, and cross-origin fields before auth', async () => {
    let authenticationCalls = 0;
    const controlCalls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      kemerbetSessionControl: {
        frame: async () => undefined,
        status: async () => {
          controlCalls.push('status');
          return inactiveKemerbetSession;
        },
        start: async () => {
          controlCalls.push('start');
          return activeKemerbetSession;
        },
        input: async () => {
          controlCalls.push('input');
          return activeKemerbetSession;
        },
        stop: async () => {
          controlCalls.push('stop');
          return inactiveKemerbetSession;
        },
      },
      runtime: runtime(),
    });
    const base = {
      confirmation: 'owner_confirmed_private_kemerbet_sign_in',
      requestId: pilotRequestId,
    };
    for (const candidate of [
      { payload: { ...base, password: 'forbidden' }, headers: kemerbetSessionMutationHeaders() },
      { payload: { ...base, amount: 25 }, headers: kemerbetSessionMutationHeaders() },
      { payload: { ...base, transfer: true }, headers: kemerbetSessionMutationHeaders() },
      {
        payload: base,
        headers: { ...kemerbetSessionMutationHeaders(), origin: 'https://evil.example' },
      },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/kemerbet-session/start',
        headers: candidate.headers,
        payload: candidate.payload,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    expect(controlCalls).toEqual([]);
    await app.close();
  });

  it('issues only an authenticated, idempotent, no-money Windows companion package', async () => {
    const calls: Array<readonly string[]> = [];
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionDevicePairing: {
          issue: async (actor, requestId) => {
            calls.push([actor, requestId]);
            return calls.length === 1
              ? companionDevicePairingReceipt()
              : companionDevicePairingReceipt({ alreadyIssued: true });
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
      requestId: pilotRequestId,
    };

    const fresh = await app.inject({
      method: 'POST',
      url: '/v1/owner/companion-device-pairing',
      headers: companionDevicePairingMutationHeaders(),
      payload,
    });
    expect(fresh.statusCode).toBe(201);
    expect(fresh.json()).toEqual(companionDevicePairingReceipt());

    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/companion-device-pairing',
      headers: companionDevicePairingMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(companionDevicePairingReceipt({ alreadyIssued: true }));
    expect(calls).toEqual([
      [authUserId, pilotRequestId],
      [authUserId, pilotRequestId],
    ]);
    expect(replay.body).not.toContain('server_signer');
    await app.close();
  });

  it('keeps Windows companion pairing disabled until its independent signer is configured', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run for a public disabled state');
      }) as typeof fetch,
      runtime: runtime({
        companionDevicePairing: {
          issue: async () => {
            throw new Error('pairing must remain disabled');
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/companion-device-pairing',
      headers: companionDevicePairingMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        requestId: pilotRequestId,
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'companion_device_pairing_not_configured' });
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('rejects Windows pairing authority fields before auth and maps no-ready state', async () => {
    let authenticationCalls = 0;
    const invalidApp = buildOwnerControlApp(config(false, true), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    for (const candidate of [
      {
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        requestId: pilotRequestId,
        signerKeyId: 'browser-controlled',
      },
      {
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        minimumCompanionVersion: '0.0.0',
        requestId: pilotRequestId,
      },
      {
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        requestId: pilotRequestId,
        transferAllowed: true,
      },
    ]) {
      const response = await invalidApp.inject({
        method: 'POST',
        url: '/v1/owner/companion-device-pairing',
        headers: companionDevicePairingMutationHeaders(),
        payload: candidate,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await invalidApp.close();

    const notReadyApp = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionDevicePairing: {
          issue: async () => {
            throw new OwnerCompanionDevicePairingNotReadyError();
          },
        },
      }),
    });
    const notReady = await notReadyApp.inject({
      method: 'POST',
      url: '/v1/owner/companion-device-pairing',
      headers: companionDevicePairingMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_windows_companion_pairing_only_no_money',
        requestId: pilotRequestId,
      },
    });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json()).toEqual({ error: 'companion_device_pairing_not_ready' });
    await notReadyApp.close();
  });

  it('serves no-store Owner-only connection status without sending any device command', async () => {
    const calls: string[] = [];
    const connection = {
      pairedDeviceCount: 1,
      validDeviceCount: 1,
      connectedDeviceCount: 0,
      lastSeenAt: null,
      checkedAt: '2026-09-08T11:00:10.000Z',
    };
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionConnection: {
          status: async (actor) => {
            calls.push(actor);
            return connection;
          },
        },
      }),
    });
    const denied = await app.inject({ method: 'GET', url: '/v1/owner/companion-connection' });
    expect(denied.statusCode).toBe(403);
    expect(calls).toEqual([]);
    const query = await app.inject({
      method: 'GET',
      url: '/v1/owner/companion-connection?device=anything',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(query.statusCode).toBe(400);
    expect(calls).toEqual([]);
    const result = await app.inject({
      method: 'GET',
      url: '/v1/owner/companion-connection',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store, max-age=0');
    expect(result.json()).toEqual({ connection });
    expect(calls).toEqual([authUserId]);
    await app.close();
  });

  it('does not expose a private database error from the connection endpoint', async () => {
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionConnection: {
          status: async () => {
            throw new Error('private database detail');
          },
        },
      }),
    });
    const result = await app.inject({
      method: 'GET',
      url: '/v1/owner/companion-connection',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(result.statusCode).toBe(503);
    expect(result.json()).toEqual({ error: 'owner_control_unavailable' });
    await app.close();
  });

  it('serves only the no-store authenticated aggregate TeleBirr shadow status', async () => {
    const calls: string[] = [];
    const shadowVerification = {
      contractVersion: 1 as const,
      verificationMode: 'shadow_no_money' as const,
      pilotState: 'armed' as const,
      switchMode: 'dry_run' as const,
      shadowModeReady: true,
      proofCount: '3',
      claimableProofCount: '1',
      activeAssignmentCount: '1',
      stagedEvidenceCount: '2',
      completedCount: '1',
      wouldVerifyCount: '1',
      wouldReviewCount: '0',
      wouldRejectCount: '0',
      quarantinedCount: '1',
      checkedAt: '2026-09-10T10:00:00.000Z',
    };
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrShadowVerification: {
          status: async (actor) => {
            calls.push(actor);
            return shadowVerification;
          },
        },
      }),
    });

    const denied = await app.inject({
      method: 'GET',
      url: '/v1/owner/telebirr-shadow-verification/status',
    });
    expect(denied.statusCode).toBe(403);
    const invalid = await app.inject({
      method: 'GET',
      url: '/v1/owner/telebirr-shadow-verification/status?proof=anything',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(invalid.statusCode).toBe(400);
    expect(calls).toEqual([]);
    const accepted = await app.inject({
      method: 'GET',
      url: '/v1/owner/telebirr-shadow-verification/status',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['cache-control']).toBe('no-store, max-age=0');
    expect(accepted.json()).toEqual({ shadowVerification });
    expect(accepted.body).not.toMatch(
      /player|customer|reference|digest|signature|assignmentId|proofRequestId/iu,
    );
    expect(accepted.body).not.toMatch(
      /settlement_candidate|settled|review_required|definite_reject/iu,
    );
    expect(calls).toEqual([authUserId]);
    await app.close();
  });

  it('issues and reads only an authenticated, idempotent, exact-five no-money lookup', async () => {
    const calls: Array<readonly string[]> = [];
    const status = companionLookupStatus({
      state: 'completed',
      foundCount: 4,
      notFoundCount: 0,
      reviewRequiredCount: 1,
      completedAt: '2026-09-05T12:04:00.000Z',
    });
    const app = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionLookup: {
          issue: async (actor, requestId) => {
            calls.push(['issue', actor, requestId]);
            return calls.filter(([kind]) => kind === 'issue').length === 1
              ? companionLookupReceipt()
              : companionLookupReceipt({ alreadyIssued: true });
          },
          status: async (actor) => {
            calls.push(['status', actor]);
            return status;
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_exact_five_find_only_no_money',
      requestId: pilotRequestId,
    };

    const fresh = await app.inject({
      method: 'POST',
      url: '/v1/owner/companion-exact-five-lookup',
      headers: companionLookupMutationHeaders(),
      payload,
    });
    expect(fresh.statusCode).toBe(201);
    expect(fresh.json()).toEqual(companionLookupReceipt());
    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/companion-exact-five-lookup',
      headers: companionLookupMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(companionLookupReceipt({ alreadyIssued: true }));
    const observed = await app.inject({
      method: 'GET',
      url: '/v1/owner/companion-exact-five-lookup/status',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(observed.statusCode).toBe(200);
    expect(observed.json()).toEqual({ lookup: status });
    expect(observed.body).not.toContain('playerIds');
    expect(calls).toEqual([
      ['issue', authUserId, pilotRequestId],
      ['issue', authUserId, pilotRequestId],
      ['status', authUserId],
    ]);
    await app.close();
  });

  it('rejects companion lookup authority and financial fields before authentication', async () => {
    let authenticationCalls = 0;
    const issueCalls: string[] = [];
    const app = buildOwnerControlApp(config(false, true), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime({
        companionLookup: {
          issue: async () => {
            issueCalls.push('issue');
            return companionLookupReceipt();
          },
          status: async () => undefined,
        },
      }),
    });
    for (const candidate of [
      {
        confirmation: 'owner_confirmed_exact_five_find_only_no_money',
        requestId: pilotRequestId,
        playerIds: ['forbidden'],
      },
      {
        confirmation: 'owner_confirmed_exact_five_find_only_no_money',
        requestId: pilotRequestId,
        amount: 25,
      },
      {
        confirmation: 'owner_confirmed_exact_five_find_only_no_money',
        requestId: pilotRequestId,
        transferAllowed: true,
      },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/companion-exact-five-lookup',
        headers: companionLookupMutationHeaders(),
        payload: candidate,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid_request' });
    }
    expect(authenticationCalls).toBe(0);
    expect(issueCalls).toEqual([]);
    await app.close();
  });

  it('keeps companion lookup disabled until configured and maps guarded readiness separately', async () => {
    let authenticationCalls = 0;
    const disabled = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const payload = {
      confirmation: 'owner_confirmed_exact_five_find_only_no_money',
      requestId: pilotRequestId,
    };
    const disabledResponse = await disabled.inject({
      method: 'POST',
      url: '/v1/owner/companion-exact-five-lookup',
      headers: companionLookupMutationHeaders(),
      payload,
    });
    expect(disabledResponse.statusCode).toBe(409);
    expect(disabledResponse.json()).toEqual({ error: 'companion_lookup_not_configured' });
    expect(authenticationCalls).toBe(0);
    await disabled.close();

    const notReady = buildOwnerControlApp(config(false, true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        companionLookup: {
          issue: async () => {
            throw new OwnerCompanionLookupNotReadyError();
          },
          status: async () => undefined,
        },
      }),
    });
    const notReadyResponse = await notReady.inject({
      method: 'POST',
      url: '/v1/owner/companion-exact-five-lookup',
      headers: companionLookupMutationHeaders(),
      payload,
    });
    expect(notReadyResponse.statusCode).toBe(409);
    expect(notReadyResponse.json()).toEqual({ error: 'companion_lookup_not_ready' });
    await notReady.close();
  });

  it('issues only an authenticated, idempotent, pairing-only Android package', async () => {
    const calls: Array<readonly string[]> = [];
    const app = buildOwnerControlApp(config(true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrDevicePairing: {
          issue: async (actor, requestId) => {
            calls.push([actor, requestId]);
            return calls.length === 1
              ? devicePairingReceipt()
              : devicePairingReceipt({ alreadyIssued: true });
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_pairing_only_no_money',
      requestId: pilotRequestId,
    };

    const fresh = await app.inject({
      method: 'POST',
      url: '/v1/owner/telebirr-device-pairing',
      headers: telebirrDevicePairingMutationHeaders(),
      payload,
    });
    expect(fresh.statusCode).toBe(201);
    expect(fresh.json()).toEqual(devicePairingReceipt());

    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/telebirr-device-pairing',
      headers: telebirrDevicePairingMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(devicePairingReceipt({ alreadyIssued: true }));
    expect(calls).toEqual([
      [authUserId, pilotRequestId],
      [authUserId, pilotRequestId],
    ]);
    expect(replay.body).not.toContain('assignment_signer');
    await app.close();
  });

  it('issues the receiver SMS code only to Owner and lets the phone use one public pairing route', async () => {
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        receiverSmsSimplePairing: {
          issue: async (actor) => {
            calls.push(`issue:${actor}`);
            return { code: 'ABCDEFGHJKLM' };
          },
          activate: async (phone) => {
            calls.push(`pair:${phone.code}`);
            return {
              enrollmentId: 'e14d77f8-24a5-4579-8517-797a69e3c108',
              deviceId: phone.deviceId,
              keyId: phone.keyId,
              alreadyEnrolled: false,
            };
          },
        },
      }),
    });
    const ownerPayload = {
      confirmation: 'owner_confirmed_receiver_sms_pairing_code',
      requestId: pilotRequestId,
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/owner/receiver-sms-pairing-code',
          payload: ownerPayload,
        })
      ).statusCode,
    ).toBe(400);
    const unauthenticatedHeaders = { ...routineTelebirrPairingMutationHeaders() };
    delete (unauthenticatedHeaders as Partial<typeof unauthenticatedHeaders>).authorization;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/owner/receiver-sms-pairing-code',
          headers: unauthenticatedHeaders,
          payload: ownerPayload,
        })
      ).statusCode,
    ).toBe(403);
    const issued = await app.inject({
      method: 'POST',
      url: '/v1/owner/receiver-sms-pairing-code',
      headers: routineTelebirrPairingMutationHeaders(),
      payload: ownerPayload,
    });
    expect(issued.statusCode).toBe(201);
    expect(issued.json()).toEqual({ code: 'ABCDEFGHJKLM' });
    expect(issued.headers['cache-control']).toContain('no-store');
    const phonePayload = {
      code: 'ABCDEFGHJKLM',
      deviceId: 'routine_device_example',
      keyId: 'routine_key_example',
      publicKeySpki: 'spki',
      signature: 'signature',
    };
    const paired = await app.inject({
      method: 'POST',
      url: '/v1/public/receiver-sms-phone:pair',
      payload: phonePayload,
    });
    expect(paired.statusCode).toBe(200);
    expect(paired.json()).toEqual({
      enrollmentId: 'e14d77f8-24a5-4579-8517-797a69e3c108',
      deviceId: phonePayload.deviceId,
      keyId: phonePayload.keyId,
      alreadyEnrolled: false,
    });
    expect(paired.headers['cache-control']).toContain('no-store');
    expect(calls).toEqual([`issue:${authUserId}`, 'pair:ABCDEFGHJKLM']);
    await app.close();
  });

  it('issues an authenticated routine-only challenge with exact replay and no enrollment', async () => {
    const calls: Array<readonly string[]> = [];
    const receipt = {
      alreadyIssued: false,
      assignmentPollingAllowed: false as const,
      challengePackage: 'fetanagent-routine-pairing-v1.synthetic',
      enrollmentAllowed: false as const,
      expiresAt: '2026-10-06T12:10:00.000Z',
      moneyMovementAllowed: false as const,
      pairingOnly: true as const,
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineTelebirrPairing: {
          issue: async (actor, requestId) => {
            calls.push([actor, requestId]);
            return { ...receipt, alreadyIssued: calls.length > 1 };
          },
          enroll: async () => {
            throw new Error('Pairing proof was not expected in this challenge test.');
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_routine_pairing_challenge_only_no_money',
      requestId: pilotRequestId,
    };
    const first = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-challenge',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual(receipt);
    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-challenge',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ...receipt, alreadyIssued: true });
    expect(calls).toEqual([
      [authUserId, pilotRequestId],
      [authUserId, pilotRequestId],
    ]);
    await app.close();
  });

  it('requires Owner authentication and exact mutation headers for a no-money proof receipt', async () => {
    const calls: Array<readonly unknown[]> = [];
    const receipt = {
      alreadyEnrolled: false,
      assignmentPollingAllowed: false as const,
      enrollmentId: '33333333-3333-4333-8333-333333333333',
      moneyMovementAllowed: false as const,
      pairingOnly: true as const,
      validUntil: '2026-11-05T12:00:00.000Z',
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineTelebirrPairing: {
          issue: async () => {
            throw new Error('No challenge issuance expected in proof test.');
          },
          enroll: async (actor, proof) => {
            calls.push([actor, proof]);
            return { ...receipt, alreadyEnrolled: calls.length > 1 };
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_routine_pairing_proof_only_no_money',
      proof: { synthetic: true },
      requestId: pilotRequestId,
    };
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-proof',
      headers: { ...routineTelebirrPairingMutationHeaders(), 'x-fetanagent-owner-csrf': 'wrong' },
      payload,
    });
    expect(invalid.statusCode).toBe(400);
    const headersWithoutBearer = routineTelebirrPairingMutationHeaders();
    delete (headersWithoutBearer as { authorization?: string }).authorization;
    const unauthorized = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-proof',
      headers: headersWithoutBearer,
      payload,
    });
    expect(unauthorized.statusCode).toBe(403);
    expect(calls).toHaveLength(0);
    const first = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-proof',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual(receipt);
    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-proof',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ...receipt, alreadyEnrolled: true });
    expect(calls).toEqual([
      [authUserId, payload.proof],
      [authUserId, payload.proof],
    ]);
    await app.close();
  });

  it('retrieves only the existing Owner-linked signed routine receipt when a separate signer is configured', async () => {
    const calls: Array<readonly string[]> = [];
    const receipt = {
      assignmentPollingAllowed: false as const,
      financialActionAllowed: false as const,
      moneyMovementAllowed: false as const,
      receiptPackage: 'fetanagent-routine-enrollment-receipt-v1.synthetic',
      validUntil: '2026-10-28T00:00:00.000Z',
    };
    const unconfigured = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({ routineTelebirrReceipt: { issue: async () => receipt } }),
    });
    const payload = {
      confirmation: 'owner_confirmed_existing_routine_enrollment_receipt_only_no_money',
      enrollmentId: '225181c2-0747-4bb5-94e4-18fafcf67ed3',
      requestId: pilotRequestId,
    };
    const disabled = await unconfigured.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-enrollment-receipt',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(disabled.statusCode).toBe(409);
    await unconfigured.close();

    const app = buildOwnerControlApp(config(false, false, 'production', true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineTelebirrReceipt: {
          issue: async (actor, target) => {
            calls.push([actor, target]);
            return receipt;
          },
        },
      }),
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-enrollment-receipt',
      headers: routineTelebirrPairingMutationHeaders(),
      payload: { ...payload, deviceId: 'browser-chosen-device' },
    });
    expect(bad.statusCode).toBe(400);
    const missingTarget = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-enrollment-receipt',
      headers: routineTelebirrPairingMutationHeaders(),
      payload: { confirmation: payload.confirmation, requestId: payload.requestId },
    });
    expect(missingTarget.statusCode).toBe(400);
    const noAuthHeaders = routineTelebirrPairingMutationHeaders();
    delete (noAuthHeaders as { authorization?: string }).authorization;
    const noAuth = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-enrollment-receipt',
      headers: noAuthHeaders,
      payload,
    });
    expect(noAuth.statusCode).toBe(403);
    expect(calls).toHaveLength(0);
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-enrollment-receipt',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual(receipt);
    expect(calls).toEqual([[authUserId, payload.enrollmentId]]);
    await app.close();
  });

  it('revokes only an exact routine phone enrollment through an authenticated Owner, even without a receipt signer', async () => {
    const enrollmentId = '55555555-5555-4555-8555-555555555555';
    const calls: Array<readonly string[]> = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineTelebirrPairing: {
          issue: async () => {
            throw new Error('Unexpected pairing issue.');
          },
          enroll: async () => {
            throw new Error('Unexpected pairing enrollment.');
          },
          revoke: async (actor, target) => {
            calls.push([actor, target]);
            return {
              alreadyRevoked: calls.length > 1,
              assignmentPollingAllowed: false,
              enrollmentId: target,
              moneyMovementAllowed: false,
              revokedAt: '2026-10-06T20:00:00.000Z',
            };
          },
        },
      }),
    });
    const payload = {
      confirmation: 'owner_confirmed_exact_routine_phone_revocation',
      enrollmentId,
      requestId: pilotRequestId,
    };
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-phone:revoke',
      headers: routineTelebirrPairingMutationHeaders(),
      payload: { ...payload, providerCode: 'telebirr' },
    });
    expect(invalid.statusCode).toBe(400);
    const noAuthHeaders = routineTelebirrPairingMutationHeaders();
    delete (noAuthHeaders as { authorization?: string }).authorization;
    const unauthorized = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-phone:revoke',
      headers: noAuthHeaders,
      payload,
    });
    expect(unauthorized.statusCode).toBe(403);
    expect(calls).toHaveLength(0);
    const first = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-phone:revoke',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toContain('no-store');
    expect(first.json()).toEqual({
      alreadyRevoked: false,
      assignmentPollingAllowed: false,
      enrollmentId,
      moneyMovementAllowed: false,
      revokedAt: '2026-10-06T20:00:00.000Z',
    });
    const replay = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-phone:revoke',
      headers: routineTelebirrPairingMutationHeaders(),
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ alreadyRevoked: true });
    expect(calls).toEqual([
      [authUserId, enrollmentId],
      [authUserId, enrollmentId],
    ]);
    await app.close();
  });

  it('lists current routine phones for the authenticated Owner without receipt-signing authority', async () => {
    const enrollmentId = '55555555-5555-4555-8555-555555555555';
    const calls: string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        routineTelebirrPairing: {
          issue: async () => {
            throw new Error('Unexpected pairing issue.');
          },
          enroll: async () => {
            throw new Error('Unexpected pairing enrollment.');
          },
          listActivePhones: async (actor) => {
            calls.push(actor);
            return {
              assignmentPollingAllowed: false,
              moneyMovementAllowed: false,
              phones: [
                {
                  deviceId: 'routine-device-a',
                  deviceKeyId: 'routine-key-a',
                  enrollmentId,
                  validUntil: '2026-11-05T20:00:00.000Z',
                },
              ],
            };
          },
        },
      }),
    });
    const unauthorized = await app.inject({
      method: 'GET',
      url: '/v1/owner/routine-telebirr-phones',
    });
    expect(unauthorized.statusCode).toBe(403);
    const listed = await app.inject({
      method: 'GET',
      url: '/v1/owner/routine-telebirr-phones',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.headers['cache-control']).toContain('no-store');
    expect(listed.json()).toEqual({
      assignmentPollingAllowed: false,
      moneyMovementAllowed: false,
      phones: [
        {
          deviceId: 'routine-device-a',
          deviceKeyId: 'routine-key-a',
          enrollmentId,
          validUntil: '2026-11-05T20:00:00.000Z',
        },
      ],
    });
    expect(calls).toEqual([authUserId]);
    await app.close();
  });

  it('rejects browser-supplied routine pairing authority and invalid CSRF before authentication', async () => {
    let authCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authCalls += 1;
        throw new Error('must not authenticate an invalid request');
      }) as typeof fetch,
      runtime: runtime(),
    });
    for (const payload of [
      {
        confirmation: 'owner_confirmed_routine_pairing_challenge_only_no_money',
        requestId: pilotRequestId,
        receiverRevisionId: pilotRequestId,
      },
      {
        confirmation: 'owner_confirmed_routine_pairing_challenge_only_no_money',
        requestId: pilotRequestId,
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/owner/routine-telebirr-pairing-challenge',
        headers: routineTelebirrPairingMutationHeaders(),
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    const badCsrf = await app.inject({
      method: 'POST',
      url: '/v1/owner/routine-telebirr-pairing-challenge',
      headers: {
        ...routineTelebirrPairingMutationHeaders(),
        'x-fetanagent-owner-csrf': 'owner-telebirr-device-pairing-v1',
      },
      payload: {
        confirmation: 'owner_confirmed_routine_pairing_challenge_only_no_money',
        requestId: pilotRequestId,
      },
    });
    expect(badCsrf.statusCode).toBe(400);
    expect(authCalls).toBe(0);
    await app.close();
  });

  it('keeps Android pairing disabled until its reviewed signer is configured', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run for a public disabled state');
      }) as typeof fetch,
      runtime: runtime({
        telebirrDevicePairing: {
          issue: async () => {
            throw new Error('pairing must remain disabled');
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/telebirr-device-pairing',
      headers: telebirrDevicePairingMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_pairing_only_no_money',
        requestId: pilotRequestId,
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'device_pairing_not_configured' });
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('rejects Android pairing authority fields before authentication and maps no-ready state', async () => {
    let authenticationCalls = 0;
    const invalidApp = buildOwnerControlApp(config(true), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    for (const candidate of [
      {
        confirmation: 'owner_confirmed_pairing_only_no_money',
        requestId: pilotRequestId,
        signerKeyId: 'browser-controlled',
      },
      {
        confirmation: 'owner_confirmed_pairing_only_no_money',
        minimumAppVersion: '0.0.0',
        requestId: pilotRequestId,
      },
      {
        confirmation: 'owner_confirmed_pairing_only_no_money',
        expiresAt: '2099-01-01T00:00:00.000Z',
        requestId: pilotRequestId,
      },
    ]) {
      const response = await invalidApp.inject({
        method: 'POST',
        url: '/v1/owner/telebirr-device-pairing',
        headers: telebirrDevicePairingMutationHeaders(),
        payload: candidate,
      });
      expect(response.statusCode).toBe(400);
    }
    expect(authenticationCalls).toBe(0);
    await invalidApp.close();

    const notReadyApp = buildOwnerControlApp(config(true), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        telebirrDevicePairing: {
          issue: async () => {
            throw new OwnerTelebirrDevicePairingNotReadyError();
          },
        },
      }),
    });
    const notReady = await notReadyApp.inject({
      method: 'POST',
      url: '/v1/owner/telebirr-device-pairing',
      headers: telebirrDevicePairingMutationHeaders(),
      payload: {
        confirmation: 'owner_confirmed_pairing_only_no_money',
        requestId: pilotRequestId,
      },
    });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json()).toEqual({ error: 'device_pairing_not_ready' });
    await notReadyApp.close();
  });

  it('strongly authenticates and prepares only an exact dormant pilot request', async () => {
    let observedActor = '';
    let observedRequest: unknown;
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        privateLivePilot: {
          arm: async () => {
            throw new Error('not called');
          },
          current: async () => {
            throw new Error('not called');
          },
          prepare: async (actor, request) => {
            observedActor = actor;
            observedRequest = request;
            return pilotStatus();
          },
          status: async () => {
            throw new Error('not called');
          },
          stop: async () => {
            throw new Error('not called');
          },
        },
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/private-live-deposit-pilots/prepare',
      headers: pilotMutationHeaders(),
      payload: {
        activeFrom: '2026-08-21T20:00:00.000Z',
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: '2026-08-22T08:00:00.000Z',
        playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
        requestId: pilotRequestId,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(observedActor).toBe(authUserId);
    expect(observedRequest).toMatchObject({
      playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
      requestId: pilotRequestId,
    });
    expect(response.json()).toEqual({ pilot: pilotStatus() });
    expect(response.body).not.toContain('PLAYER-1');
    await app.close();
  });

  it('reports pilot readiness conflicts without discarding the authenticated Owner session', async () => {
    const rejected = async () => {
      throw new OwnerPrivateLivePilotRejectedError();
    };
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        privateLivePilot: {
          ...runtime().privateLivePilot,
          arm: rejected,
          prepare: rejected,
          stop: rejected,
        },
      }),
    });

    const prepare = await app.inject({
      method: 'POST',
      url: '/v1/owner/private-live-deposit-pilots/prepare',
      headers: pilotMutationHeaders(),
      payload: {
        activeFrom: '2026-08-21T20:00:00.000Z',
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: '2026-08-22T08:00:00.000Z',
        playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
        requestId: pilotRequestId,
      },
    });
    const arm = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_dry_run_only',
        requestId: pilotRevisionId,
      },
    });
    const stop = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/stop`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_emergency_stop',
        reasonCode: 'execution_uncertainty',
        requestId: pilotRevisionId,
      },
    });

    for (const response of [prepare, arm, stop]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'pilot_not_ready' });
    }
    await app.close();
  });

  it('rejects browser-supplied provider, amount, reservation, or customer authority', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/owner/private-live-deposit-pilots/prepare',
      headers: pilotMutationHeaders(),
      payload: {
        activeFrom: '2026-08-21T20:00:00.000Z',
        confirmation: 'owner_confirmed_fixed_telebirr_five_player_pilot',
        expiresAt: '2026-08-22T08:00:00.000Z',
        maximumAggregateMinor: 12_500,
        playerIds: ['PLAYER-1', 'PLAYER-2', 'PLAYER-3', 'PLAYER-4', 'PLAYER-5'],
        providerCodes: ['telebirr'],
        requestId: pilotRequestId,
        submittingCustomerIds: ['44444444-4444-4444-8444-444444444444'],
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_request' });
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('rejects cross-origin, missing-CSRF, non-JSON, and mismatched idempotency requests before auth', async () => {
    let authenticationCalls = 0;
    const app = buildOwnerControlApp(config(), {
      fetch: (async () => {
        authenticationCalls += 1;
        throw new Error('authentication must not run');
      }) as typeof fetch,
      runtime: runtime(),
    });
    const payload = {
      confirmation: 'owner_confirmed_dry_run_only',
      requestId: pilotRevisionId,
    };
    const invalidHeaders = [
      { ...pilotMutationHeaders(pilotRevisionId), origin: 'https://attacker.example' },
      {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3002',
        'x-idempotency-key': pilotRevisionId,
      },
      { ...pilotMutationHeaders(pilotRevisionId), 'content-type': 'text/plain' },
      {
        ...pilotMutationHeaders(pilotRevisionId),
        'content-type': 'application/json; charset=utf-8',
      },
      {
        ...pilotMutationHeaders(pilotRevisionId),
        'x-idempotency-key': '66666666-6666-4666-8666-666666666666',
      },
    ];

    for (const headers of invalidHeaders) {
      const response = await app.inject({
        method: 'POST',
        url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
        headers,
        payload: headers['content-type'] === 'text/plain' ? JSON.stringify(payload) : payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid_request' });
    }
    const mismatchedResourceIdentity = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
      headers: pilotMutationHeaders(pilotRequestId),
      payload: {
        confirmation: 'owner_confirmed_dry_run_only',
        requestId: pilotRequestId,
      },
    });
    expect(mismatchedResourceIdentity.statusCode).toBe(400);
    expect(authenticationCalls).toBe(0);
    await app.close();
  });

  it('returns a replay-safe dry-run arm receipt and rejects the wrong method', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        privateLivePilot: {
          arm: async (actor, id) => {
            expect([actor, id]).toEqual([authUserId, pilotRevisionId]);
            return {
              alreadyApplied: true,
              status: pilotStatus({ pilotStatus: 'armed', switchMode: 'dry_run' }),
            };
          },
          current: async () => {
            throw new Error('not called');
          },
          prepare: async () => {
            throw new Error('not called');
          },
          status: async () => {
            throw new Error('not called');
          },
          stop: async () => {
            throw new Error('not called');
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_dry_run_only',
        requestId: pilotRevisionId,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      alreadyApplied: true,
      status: { financiallyActive: false, pilotStatus: 'armed', switchMode: 'dry_run' },
    });

    const wrongMethod = await app.inject({
      method: 'PUT',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/arm`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_dry_run_only',
        requestId: pilotRevisionId,
      },
    });
    expect(wrongMethod.statusCode).toBe(404);
    await app.close();
  });

  it('keeps the authenticated emergency stop directly reachable', async () => {
    let stopped: readonly string[] = [];
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        privateLivePilot: {
          arm: async () => {
            throw new Error('not called');
          },
          current: async () => {
            throw new Error('not called');
          },
          prepare: async () => {
            throw new Error('not called');
          },
          status: async () => {
            throw new Error('not called');
          },
          stop: async (actor, id, reasonCode) => {
            stopped = [actor, id, reasonCode];
            return pilotStatus({
              pilotStatus: 'stopped',
              stopReasonCode: reasonCode,
              stoppedAt: '2026-08-21T20:30:00.000Z',
            });
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'POST',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/stop`,
      headers: pilotMutationHeaders(pilotRevisionId),
      payload: {
        confirmation: 'owner_confirmed_emergency_stop',
        reasonCode: 'execution_uncertainty',
        requestId: pilotRevisionId,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(stopped).toEqual([authUserId, pilotRevisionId, 'execution_uncertainty']);
    expect(response.json()).toMatchObject({
      pilot: { financiallyActive: false, pilotStatus: 'stopped', switchMode: 'disabled' },
    });
    await app.close();
  });

  it('requires the verified Owner bearer subject for status without exposing request inputs', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime(),
    });
    const forbidden = await app.inject({
      method: 'GET',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/status`,
    });
    expect(forbidden.statusCode).toBe(403);

    const accepted = await app.inject({
      method: 'GET',
      url: `/v1/owner/private-live-deposit-pilots/${pilotRevisionId}/status`,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual({ pilot: pilotStatus() });
    await app.close();
  });

  it('loads the current pilot after authentication without requiring a copied pilot identifier', async () => {
    const app = buildOwnerControlApp(config(), {
      fetch: verifiedAuthFetch(),
      runtime: runtime({
        privateLivePilot: {
          arm: async () => {
            throw new Error('not called');
          },
          current: async (actor) => {
            expect(actor).toBe(authUserId);
            return pilotStatus({ pilotStatus: 'armed', switchMode: 'dry_run' });
          },
          prepare: async () => {
            throw new Error('not called');
          },
          status: async () => {
            throw new Error('not called');
          },
          stop: async () => {
            throw new Error('not called');
          },
        },
      }),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/v1/owner/private-live-deposit-pilots/current',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      pilot: pilotStatus({ pilotStatus: 'armed', switchMode: 'dry_run' }),
    });
    await app.close();
  });
});
