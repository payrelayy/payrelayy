import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import type { OwnerControlConfig } from '@fetanagent/config/owner-control';
import { OwnerTelebirrFastAlertsUnavailableError } from './owner-telebirr-fast-alerts.js';
import {
  OwnerOldPaymentConflictError,
  OwnerOldPaymentRejectedError,
} from './owner-telebirr-old-payments.js';
import { OwnerTransactionsRejectedError } from './owner-telebirr-transactions.js';
import {
  OwnerManualPaymentConflictError,
  OwnerManualPaymentRejectedError,
} from './owner-manual-payments.js';
import {
  OwnerOnewinReviewConflictError,
  OwnerOnewinReviewRejectedError,
} from './owner-onewin-payment-reviews.js';
import {
  OwnerOnewinRouteConflictError,
  OwnerOnewinRouteRejectedError,
} from './owner-onewin-route-control.js';
import {
  OwnerKemerbetRouteConflictError,
  OwnerKemerbetRouteRejectedError,
} from './owner-kemerbet-route-control.js';
import { OwnerBusinessAnalyticsRejectedError } from './owner-business-analytics.js';
import { OwnerReferralsConflictError, OwnerReferralsRejectedError } from './owner-referrals.js';
import Fastify, { LogController } from 'fastify';
import { registerSupportContactRoutes } from './support-contact-routes.js';
import {
  OwnerKemerbetSigninConflictError,
  OwnerKemerbetSigninInvalidError,
  OwnerKemerbetSigninRejectedError,
} from './owner-kemerbet-signin.js';
import { registerWithdrawalContactRoutes } from './withdrawal-contact-routes.js';
import { registerPlatformPlayRoutes } from './platform-play-routes.js';
import {
  OwnerPaymentMethodsConflictError,
  OwnerPaymentMethodsRejectedError,
  OwnerPaymentMethodsUnavailableError,
  type PaymentMethodCode,
} from './owner-payment-methods.js';
import { OwnerCompanionConnectionRejectedError } from './owner-companion-connection.js';
import { OwnerDeviceHealthRejectedError } from './owner-device-health.js';
import {
  OwnerCompanionExecutionReadinessRejectedError,
  OwnerCompanionExecutionReadinessUnavailableError,
} from './owner-companion-execution-readiness.js';
import {
  OwnerExecutionApprovalConflictError,
  OwnerExecutionApprovalRejectedError,
} from './owner-telebirr-execution-approvals.js';
import {
  OwnerRoutineProcessingConflictError,
  OwnerRoutineProcessingRejectedError,
} from './owner-routine-telebirr-processing.js';

import {
  OwnerDepositIntakeRejectedError,
  OwnerDepositIntakeUnavailableError,
} from './owner-deposit-intake.js';
import {
  OwnerRoutineTelebirrReceiverReviewRejectedError,
  OwnerRoutineTelebirrReceiverReviewUnavailableError,
} from './owner-routine-telebirr-receiver-reviews.js';
import {
  OWNER_DRY_RUN_FIXTURE_IDS,
  OwnerDryRunFixtureAssessmentRejectedError,
  OwnerDryRunFixtureAssessmentUnavailableError,
  type OwnerDryRunFixtureReviewDecision,
} from './owner-dry-run-fixture-assessments.js';
import {
  OwnerAuthenticationRejectedError,
  OwnerAuthenticationUnavailableError,
  bearerTokenFromRawHeaders,
  ownerSessionIdFromVerifiedToken,
  verifyOwnerBearerToken,
} from './owner-auth.js';
import {
  OwnerKemerbetAgentProfileRejectedError,
  OwnerKemerbetAgentProfileUnavailableError,
  type OwnerKemerbetAgentProfileReason,
} from './owner-kemerbet-agent-profile.js';
import {
  FileOwnerKemerbetReadinessCohortControl,
  OwnerKemerbetReadinessCohortRejectedError,
  OwnerKemerbetReadinessCohortUnavailableError,
  type OwnerKemerbetReadinessCohortControl,
  type OwnerKemerbetReadinessCohortReceipt,
  type OwnerKemerbetReadinessLifecycleState,
} from './owner-kemerbet-readiness-cohort.js';
import { reconcileOwnerKemerbetReadinessRootReceipt } from './owner-kemerbet-readiness-reconciler.js';
import {
  OwnerKemerbetSessionRejectedError,
  OwnerKemerbetSessionUnavailableError,
  UnixOwnerKemerbetSessionControl,
  type OwnerKemerbetSessionControl,
  type OwnerKemerbetSessionInput,
  type OwnerKemerbetSessionStatus,
} from './owner-kemerbet-session-control.js';
import {
  OwnerPlayerDepositEligibilityRejectedError,
  OwnerPlayerDepositEligibilityUnavailableError,
  type OwnerPlayerDepositEligibilityDecision,
} from './owner-player-deposit-eligibility.js';
import {
  OwnerPlayerRegistrationReviewRejectedError,
  OwnerPlayerRegistrationReviewUnavailableError,
  type OwnerPlayerRegistrationDecision,
} from './owner-player-registration-reviews.js';
import {
  PRIVATE_LIVE_PILOT_LIFETIME_MS,
  OwnerPrivateLivePilotRejectedError,
  OwnerPrivateLivePilotUnavailableError,
  type PrepareApprovedPrivateLivePilotRequest,
  type PrivateLivePilotStopReason,
} from './owner-private-live-pilot.js';
import {
  OwnerReceiverAccountRejectedError,
  OwnerReceiverAccountUnavailableError,
  validOwnerReceiverAccountReference,
  type OwnerReceiverProvider,
  type OwnerReceiverRotationReason,
} from './owner-receiver-accounts.js';
import {
  OwnerCompanionDevicePairingNotReadyError,
  OwnerCompanionDevicePairingRejectedError,
  OwnerCompanionDevicePairingUnavailableError,
} from './owner-companion-device-pairing.js';
import {
  OwnerCompanionLookupNotReadyError,
  OwnerCompanionLookupRejectedError,
  OwnerCompanionLookupUnavailableError,
} from './owner-companion-exact-five-lookup.js';
import {
  OwnerTelebirrDevicePairingNotReadyError,
  OwnerTelebirrDevicePairingRejectedError,
  OwnerTelebirrDevicePairingUnavailableError,
} from './owner-telebirr-device-pairing.js';
import {
  OwnerRoutineTelebirrPairingNotReadyError,
  OwnerRoutineTelebirrPairingRejectedError,
  OwnerRoutineTelebirrPairingUnavailableError,
} from './owner-routine-telebirr-pairing.js';
import {
  ReceiverSmsSimplePairingRejectedError,
  ReceiverSmsSimplePairingUnavailableError,
  type ReceiverSmsSimplePairingRequest,
} from './owner-receiver-sms-simple-pairing.js';
import {
  OwnerRoutineTelebirrReceiptNotReadyError,
  OwnerRoutineTelebirrReceiptRejectedError,
  OwnerRoutineTelebirrReceiptUnavailableError,
} from './owner-routine-telebirr-receipt.js';
import {
  OwnerTelebirrShadowVerificationStatusRejectedError,
  OwnerTelebirrShadowVerificationStatusUnavailableError,
} from './owner-telebirr-shadow-verification-status.js';
import type { OwnerControlPostgresRuntime } from './postgres-runtime.js';
import {
  OWNER_DASHBOARD_CSS,
  OWNER_DASHBOARD_JAVASCRIPT,
  ownerDashboardContentSecurityPolicy,
  ownerDashboardHtml,
  ownerDashboardPublicConfig,
} from './owner-dashboard.js';

export interface OwnerControlAppDependencies {
  readonly fetch?: typeof fetch;
  readonly kemerbetReadinessCohortControl?: OwnerKemerbetReadinessCohortControl;
  readonly kemerbetSessionControl?: OwnerKemerbetSessionControl;
  readonly now?: () => Date;
  readonly runtime: OwnerControlPostgresRuntime;
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
    ? object
    : undefined;
}

const PLAYER_REGISTRATION_DECISIONS = new Set<OwnerPlayerRegistrationDecision>([
  'exists',
  'not_found',
  'review_required',
  'cancelled',
]);
const PLAYER_DEPOSIT_ELIGIBILITY_DECISIONS = new Set<OwnerPlayerDepositEligibilityDecision>([
  'eligible',
  'revoked',
]);
const DRY_RUN_FIXTURE_IDS = new Set<string>(OWNER_DRY_RUN_FIXTURE_IDS);
const DRY_RUN_FIXTURE_REVIEW_DECISIONS = new Set<OwnerDryRunFixtureReviewDecision>([
  'acknowledged',
  'manual_review_required',
]);
const PRIVATE_LIVE_PILOT_STOP_REASONS = new Set<PrivateLivePilotStopReason>([
  'cap_review',
  'execution_uncertainty',
  'owner_stop',
  'parser_drift',
  'pilot_complete',
  'provider_incident',
]);
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const OWNER_PILOT_CSRF_HEADER_VALUE = 'private-live-pilot-v1';
const OWNER_COMPANION_DEVICE_PAIRING_CSRF_HEADER_VALUE = 'owner-companion-device-pairing-v1';
const OWNER_COMPANION_LOOKUP_CSRF_HEADER_VALUE = 'owner-companion-exact-five-lookup-v1';
const OWNER_TELEBIRR_DEVICE_PAIRING_CSRF_HEADER_VALUE = 'owner-telebirr-device-pairing-v1';
const OWNER_ROUTINE_TELEBIRR_PAIRING_CSRF_HEADER_VALUE = 'owner-routine-telebirr-pairing-v1';
const OWNER_RECEIVER_CSRF_HEADER_VALUE = 'owner-receiver-rotation-v1';
const OWNER_PAYMENT_METHODS_CSRF_HEADER_VALUE = 'owner-payment-methods-v1';
const OWNER_DEPOSIT_AVAILABILITY_CSRF_HEADER_VALUE = 'owner-deposit-availability-v1';
const OWNER_KEMERBET_AGENT_CSRF_HEADER_VALUE = 'owner-kemerbet-agent-profile-v1';
const OWNER_KEMERBET_READINESS_COHORT_CSRF_HEADER_VALUE = 'owner-kemerbet-readiness-cohort-v1';
const OWNER_KEMERBET_SESSION_CSRF_HEADER_VALUE = 'owner-kemerbet-session-v1';
const OWNER_EXECUTION_APPROVAL_CSRF_HEADER_VALUE = 'owner-telebirr-execution-approval-v1';
const OWNER_OLD_PAYMENT_CSRF_HEADER_VALUE = 'owner-telebirr-old-payment-v1';
const OWNER_KEMERBET_AGENT_PROFILE_REASONS = new Set<OwnerKemerbetAgentProfileReason>([
  'agent_rotation',
  'initial_configuration',
  'owner_correction',
  'security_recovery',
]);
const OWNER_KEMERBET_SESSION_QUARANTINE_REASON_CODES = new Set([
  'browser_cleanup_unverified',
  'profile_integrity_unverified',
  'recheck_authorization_spent_failed_terminal',
  'security_recovery_cohort_required',
  'security_recovery_in_progress',
  'unclean_session_generation',
]);
const OWNER_KEMERBET_SECURITY_RECOVERY_SESSION = Object.freeze({
  active: false,
  loginRequired: false,
  phase: 'idle' as const,
  quarantine: Object.freeze({
    reasonCode: 'profile_integrity_unverified' as const,
    recoveryRequired: true as const,
  }),
  signedIn: false,
  transferDisabled: true as const,
});
const OWNER_KEMERBET_RECHECK_SPENT_TERMINAL_SESSION = Object.freeze({
  active: false,
  loginRequired: false,
  phase: 'idle' as const,
  quarantine: Object.freeze({
    reasonCode: 'recheck_authorization_spent_failed_terminal' as const,
    recoveryRequired: true as const,
  }),
  signedIn: false,
  transferDisabled: true as const,
});
const OWNER_KEMERBET_SECURITY_RECOVERY_COHORT_REQUIRED_SESSION = Object.freeze({
  active: false,
  loginRequired: false,
  phase: 'idle' as const,
  quarantine: Object.freeze({
    reasonCode: 'security_recovery_cohort_required' as const,
    recoveryRequired: true as const,
  }),
  signedIn: false,
  transferDisabled: true as const,
});
const OWNER_KEMERBET_SECURITY_RECOVERY_IN_PROGRESS_SESSION = Object.freeze({
  active: false,
  loginRequired: false,
  phase: 'idle' as const,
  quarantine: Object.freeze({
    reasonCode: 'security_recovery_in_progress' as const,
    recoveryRequired: true as const,
  }),
  signedIn: false,
  transferDisabled: true as const,
});
const OWNER_KEMERBET_COMPANION_IDLE_SESSION = Object.freeze({
  active: false,
  loginRequired: false,
  phase: 'idle' as const,
  signedIn: false,
  transferDisabled: true as const,
});

function exactOwnerKemerbetSessionQuarantine(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const session = value as Record<string, unknown>;
  if (
    Object.keys(session).sort().join('\0') !==
      ['active', 'loginRequired', 'phase', 'quarantine', 'signedIn', 'transferDisabled']
        .sort()
        .join('\0') ||
    session.active !== false ||
    session.loginRequired !== false ||
    session.phase !== 'idle' ||
    session.signedIn !== false ||
    session.transferDisabled !== true ||
    typeof session.quarantine !== 'object' ||
    session.quarantine === null ||
    Array.isArray(session.quarantine)
  ) {
    return false;
  }
  const quarantine = session.quarantine as Record<string, unknown>;
  return (
    Object.keys(quarantine).sort().join('\0') ===
      ['reasonCode', 'recoveryRequired'].sort().join('\0') &&
    OWNER_KEMERBET_SESSION_QUARANTINE_REASON_CODES.has(String(quarantine.reasonCode)) &&
    quarantine.recoveryRequired === true
  );
}
const OWNER_RECEIVER_PROVIDERS = new Set<OwnerReceiverProvider>([
  'cbe_birr',
  'telebirr',
  'cbe_bank',
]);
const OWNER_RECEIVER_ROTATION_REASONS = new Set<OwnerReceiverRotationReason>([
  'account_rotation',
  'initial_configuration',
  'owner_correction',
  'provider_incident_recovery',
]);
const OWNER_RECEIVER_HOLDER_PATTERN =
  /^[^\s\u0000-\u001f\u007f](?:[^\u0000-\u001f\u007f]{0,158}[^\s\u0000-\u001f\u007f])?$/u;
const INTERACTIVE_SESSION_CACHE_TTL_MS = 5_000;
const INTERACTIVE_SESSION_CACHE_MAX_ENTRIES = 8;

interface InteractiveSessionCacheEntry<T> {
  readonly expiresAtMs: number;
  readonly value: Promise<T>;
}

function exactRawHeader(rawHeaders: readonly string[], name: string): string | undefined {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === name) {
      const value = rawHeaders[index + 1];
      if (value !== undefined) values.push(value);
    }
  }
  return values.length === 1 ? values[0] : undefined;
}

function exactIsoDate(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? parsed : undefined;
}

function projectKemerbetReadinessCohortReceipt(value: unknown) {
  const receipt = exactObject(value, [
    'alreadyPrepared',
    'identifiersRedacted',
    'moneyMoved',
    'playersPrepared',
    'transferDisabled',
  ]);
  if (
    typeof receipt?.alreadyPrepared !== 'boolean' ||
    receipt.identifiersRedacted !== true ||
    receipt.moneyMoved !== false ||
    receipt.playersPrepared !== 5 ||
    receipt.transferDisabled !== true
  ) {
    throw new OwnerKemerbetReadinessCohortUnavailableError();
  }
  return {
    alreadyPrepared: receipt.alreadyPrepared,
    identifiersRedacted: true,
    moneyMoved: false,
    playersPrepared: 5,
    transferDisabled: true,
  } as const;
}

function statusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
}

export function buildOwnerControlApp(
  config: OwnerControlConfig,
  dependencies: OwnerControlAppDependencies,
) {
  if (!config.runtime.enabled) throw new Error('The Owner-control runtime is disabled.');
  const runtimeConfig = config.runtime;
  const kemerbetReadinessCohortControl =
    dependencies.kemerbetReadinessCohortControl ?? new FileOwnerKemerbetReadinessCohortControl();
  const kemerbetSessionControl =
    dependencies.kemerbetSessionControl ?? new UnixOwnerKemerbetSessionControl();
  const privatePilotMutationOrigins = new Set([
    'https://owner.fetanagent.com',
    `http://127.0.0.1:${config.server.port}`,
    `http://localhost:${config.server.port}`,
  ]);
  const app = Fastify({
    bodyLimit: 4 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
    logger: {
      level: config.logLevel,
      redact: {
        paths: [
          'req.headers',
          'req.body',
          'res.body',
          '*.token',
          '*.inviteUrl',
          '*.pairingPackage',
          '*.challengePackage',
          '*.password',
        ],
        censor: '[REDACTED]',
      },
    },
  });
  const interactiveOwnerSubjects = new Map<
    string,
    InteractiveSessionCacheEntry<{ authUserId: string; sessionId: string }>
  >();
  const interactiveKemerbetProfiles = new Map<string, InteractiveSessionCacheEntry<string>>();
  let kemerbetProfileLifecycleLane = Promise.resolve();

  function serializeKemerbetProfileLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const result = kemerbetProfileLifecycleLane.then(operation, operation);
    kemerbetProfileLifecycleLane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function interactiveCacheNowMs(): number {
    return dependencies.now ? dependencies.now().getTime() : performance.now();
  }

  function cachedInteractiveValue<T>(
    cache: Map<string, InteractiveSessionCacheEntry<T>>,
    key: string,
    load: () => Promise<T>,
  ): Promise<T> {
    const timestamp = interactiveCacheNowMs();
    for (const [candidateKey, entry] of cache) {
      if (entry.expiresAtMs <= timestamp) cache.delete(candidateKey);
    }
    const cached = cache.get(key);
    if (cached && cached.expiresAtMs > timestamp) return cached.value;

    const value = load();
    const entry = { expiresAtMs: timestamp + INTERACTIVE_SESSION_CACHE_TTL_MS, value };
    cache.set(key, entry);
    while (cache.size > INTERACTIVE_SESSION_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
    void value.catch(() => {
      if (cache.get(key) === entry) cache.delete(key);
    });
    return value;
  }

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store, max-age=0').header('pragma', 'no-cache');
    return payload;
  });

  const browserHeaders = {
    'content-security-policy': ownerDashboardContentSecurityPolicy(runtimeConfig),
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy':
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  } as const;

  app.get('/owner', async (_request, reply) =>
    reply
      .headers(browserHeaders)
      .type('text/html; charset=utf-8')
      .send(ownerDashboardHtml(runtimeConfig)),
  );
  app.get('/owner/app.js', async (_request, reply) =>
    reply
      .headers(browserHeaders)
      .type('text/javascript; charset=utf-8')
      .send(OWNER_DASHBOARD_JAVASCRIPT),
  );
  app.get('/owner/styles.css', async (_request, reply) =>
    reply.headers(browserHeaders).type('text/css; charset=utf-8').send(OWNER_DASHBOARD_CSS),
  );
  app.get('/owner/config.json', async (_request, reply) =>
    reply.headers(browserHeaders).send(ownerDashboardPublicConfig(runtimeConfig)),
  );
  app.setErrorHandler((error, request, reply) => {
    const code = statusCode(error);
    if (code !== undefined && code >= 400 && code < 500) {
      return reply.code(400).send({ error: 'invalid_request' });
    }
    request.log.warn('Owner control request handling is unavailable.');
    return reply.code(503).send({ error: 'owner_control_unavailable' });
  });

  async function verifiedOwnerBrowserSession(rawHeaders: readonly string[]) {
    const token = bearerTokenFromRawHeaders(rawHeaders);
    if (!token) throw new OwnerAuthenticationRejectedError();
    const verified = await verifyOwnerBearerToken(
      token,
      {
        publishableKey: runtimeConfig.publishableKey,
        supabaseUrl: runtimeConfig.supabaseUrl,
      },
      dependencies.fetch,
    );
    return {
      authUserId: verified.authUserId,
      sessionId: ownerSessionIdFromVerifiedToken(token, verified.authUserId),
    };
  }

  async function ownerSubject(rawHeaders: readonly string[]): Promise<string> {
    const verified = await verifiedOwnerBrowserSession(rawHeaders);
    await dependencies.runtime.browserSessions.run(
      verified.authUserId,
      verified.sessionId,
      'check',
    );
    return verified.authUserId;
  }

  app.get('/v1/owner/browser-session', async (request, reply) => {
    try {
      if (Object.keys(request.query as Record<string, unknown>).length !== 0) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const verified = await verifiedOwnerBrowserSession(request.raw.rawHeaders);
      const session = await dependencies.runtime.browserSessions.run(
        verified.authUserId,
        verified.sessionId,
        'check',
      );
      return reply.send({ session });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Body: unknown }>('/v1/owner/browser-session', async (request, reply) => {
    try {
      if (
        Object.keys(request.query as Record<string, unknown>).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        !exactObject(request.body, ['action']) ||
        !['start', 'touch'].includes((request.body as { action: unknown }).action as string)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const verified = await verifiedOwnerBrowserSession(request.raw.rawHeaders);
      const session = await dependencies.runtime.browserSessions.run(
        verified.authUserId,
        verified.sessionId,
        (request.body as { action: 'start' | 'touch' }).action,
      );
      return reply.send({ session });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  registerSupportContactRoutes(app, {
    supportContact: dependencies.runtime.supportContact,
    ownerSubject,
    mutationOrigins: privatePilotMutationOrigins,
  });
  app.get('/v1/owner/kemerbet-signin', async (request, reply) => {
    try {
      if (Object.keys(request.query as Record<string, unknown>).length)
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.kemerbetSignin) throw new Error();
      return reply.header('cache-control', 'no-store').send({
        settings: await dependencies.runtime.kemerbetSignin.get(actor),
      });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerKemerbetSigninRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });
  app.post<{ Body: unknown }>(
    '/v1/owner/kemerbet-signin',
    { bodyLimit: 1_024 },
    async (request, reply) => {
      try {
        if (
          Object.keys(request.query as Record<string, unknown>).length ||
          !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '')
        )
          return reply.code(403).send({ error: 'forbidden' });
        const body = exactObject(request.body, [
          'expectedRevision',
          'password',
          'platformAgentAccountId',
          'username',
        ]);
        if (
          !body ||
          typeof body.platformAgentAccountId !== 'string' ||
          typeof body.username !== 'string' ||
          typeof body.password !== 'string' ||
          typeof body.expectedRevision !== 'number'
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.kemerbetSignin) throw new Error();
        const settings = await dependencies.runtime.kemerbetSignin.set(
          actor,
          body.platformAgentAccountId,
          body.username,
          body.password,
          body.expectedRevision,
        );
        return reply.header('cache-control', 'no-store').send({ settings });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerKemerbetSigninRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerKemerbetSigninInvalidError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerKemerbetSigninConflictError)
          return reply.code(409).send({ error: 'settings_changed' });
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );
  registerWithdrawalContactRoutes(app, {
    withdrawalContact: dependencies.runtime.withdrawalContact,
    ownerSubject,
    mutationOrigins: privatePilotMutationOrigins,
  });
  registerPlatformPlayRoutes(app, {
    destinations: dependencies.runtime.platformPlayDestinations,
    ownerSubject,
    mutationOrigins: privatePilotMutationOrigins,
  });

  async function interactiveOwnerSubject(rawHeaders: readonly string[]): Promise<string> {
    const token = bearerTokenFromRawHeaders(rawHeaders);
    if (!token) throw new OwnerAuthenticationRejectedError();
    const tokenDigest = createHash('sha256').update(token, 'utf8').digest('hex');
    const verified = await cachedInteractiveValue(
      interactiveOwnerSubjects,
      tokenDigest,
      async () => {
        const verified = await verifyOwnerBearerToken(
          token,
          {
            publishableKey: runtimeConfig.publishableKey,
            supabaseUrl: runtimeConfig.supabaseUrl,
          },
          dependencies.fetch,
        );
        return {
          authUserId: verified.authUserId,
          sessionId: ownerSessionIdFromVerifiedToken(token, verified.authUserId),
        };
      },
    );
    await dependencies.runtime.browserSessions.run(
      verified.authUserId,
      verified.sessionId,
      'check',
    );
    return verified.authUserId;
  }

  function validPrivatePilotMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') === OWNER_PILOT_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validExecutionApprovalMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_EXECUTION_APPROVAL_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validTelebirrDevicePairingMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_TELEBIRR_DEVICE_PAIRING_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validRoutineTelebirrPairingMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_ROUTINE_TELEBIRR_PAIRING_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validCompanionDevicePairingMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_COMPANION_DEVICE_PAIRING_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validCompanionLookupMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_COMPANION_LOOKUP_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validReceiverMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') === OWNER_RECEIVER_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validPaymentMethodsMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_PAYMENT_METHODS_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validDepositAvailabilityMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_DEPOSIT_AVAILABILITY_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validKemerbetAgentProfileMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_KEMERBET_AGENT_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validKemerbetSessionMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_KEMERBET_SESSION_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  function validKemerbetReadinessCohortMutationHeaders(
    rawHeaders: readonly string[],
    requestId: unknown,
  ): boolean {
    return (
      typeof requestId === 'string' &&
      UUID_V4_PATTERN.test(requestId) &&
      exactRawHeader(rawHeaders, 'content-type') === 'application/json' &&
      privatePilotMutationOrigins.has(exactRawHeader(rawHeaders, 'origin') ?? '') &&
      exactRawHeader(rawHeaders, 'x-fetanagent-owner-csrf') ===
        OWNER_KEMERBET_READINESS_COHORT_CSRF_HEADER_VALUE &&
      exactRawHeader(rawHeaders, 'x-idempotency-key') === requestId
    );
  }

  async function activeKemerbetAgentProfileId(authUserId: string): Promise<string> {
    const profiles = await dependencies.runtime.kemerbetAgentProfiles.list(authUserId);
    const active = profiles.filter((profile) => profile.profileStatus === 'active');
    if (active.length !== 1) throw new OwnerKemerbetSessionRejectedError();
    return active[0]!.platformAgentAccountId;
  }

  async function interactiveKemerbetAgentProfileId(authUserId: string): Promise<string> {
    return cachedInteractiveValue(interactiveKemerbetProfiles, authUserId, () =>
      activeKemerbetAgentProfileId(authUserId),
    );
  }

  async function kemerbetReadinessLifecycle(): Promise<OwnerKemerbetReadinessLifecycleState> {
    if (typeof kemerbetReadinessCohortControl.lifecycle === 'function') {
      return kemerbetReadinessCohortControl.lifecycle();
    }
    return (await kemerbetReadinessCohortControl.rootReceipt())?.event ?? 'empty';
  }

  type KemerbetStateMutationMode =
    | 'ordinary'
    | 'pilot_dry_run'
    | 'pilot_stop'
    | 'private_session'
    | 'readiness_cohort'
    | 'security_recovery';
  type KemerbetStateMutationResult<T> =
    | { readonly state: 'blocked' }
    | {
        readonly securityRecoverySessionAllowed: boolean;
        readonly state: 'completed';
        readonly value: T;
      };

  async function runKemerbetStateMutation<T>(
    mode: KemerbetStateMutationMode,
    mutation: () => Promise<T>,
  ): Promise<KemerbetStateMutationResult<T>> {
    return serializeKemerbetProfileLifecycle(async () => {
      const lifecycle = await kemerbetReadinessLifecycle();
      if (
        mode !== 'pilot_stop' &&
        (lifecycle === 'recheck_authorization_spent_failed_terminal' ||
          (lifecycle === 'security_recovery_cohort_staged' &&
            mode !== 'private_session' &&
            mode !== 'pilot_dry_run') ||
          lifecycle === 'imported' ||
          lifecycle === 'retryable_failed' ||
          ((mode === 'ordinary' || mode === 'pilot_dry_run' || mode === 'private_session') &&
            (lifecycle === 'security_recovery_failed_terminal' ||
              lifecycle === 'security_recovery_profile_finalized')) ||
          (mode === 'readiness_cohort' && lifecycle === 'security_recovery_failed_terminal') ||
          (mode === 'security_recovery' && lifecycle !== 'security_recovery_failed_terminal'))
      ) {
        return { state: 'blocked' };
      }
      return {
        securityRecoverySessionAllowed:
          mode === 'private_session' && lifecycle === 'security_recovery_cohort_staged',
        state: 'completed',
        value: await mutation(),
      };
    });
  }

  function kemerbetSessionPayload(
    session: OwnerKemerbetSessionStatus,
    securityRecoverySessionAllowed: boolean,
  ): {
    readonly securityRecoverySessionAllowed?: true;
    readonly session: OwnerKemerbetSessionStatus;
  } {
    return securityRecoverySessionAllowed && session.quarantine === undefined
      ? { securityRecoverySessionAllowed: true, session }
      : { session };
  }

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/dry-run-deposit-intake',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const deposits = await dependencies.runtime.deposits.list(authUserId, limit);
        return reply.code(200).send({ deposits });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerDepositIntakeRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerDepositIntakeUnavailableError) {
          request.log.warn('Owner dry-run deposit intake is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get('/v1/owner/routine-telebirr-fast-alerts', async (request, reply) => {
    try {
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.telebirrFastAlerts)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const summary = await dependencies.runtime.telebirrFastAlerts.status(authUserId);
      return reply.code(200).send(summary);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerTelebirrFastAlertsUnavailableError)
        request.log.warn('Owner TeleBirr alert summary is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{ Querystring: { limit?: string; beforeCaseId?: string } }>(
    '/v1/owner/routine-telebirr-receiver-change-reviews',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit' && key !== 'beforeCaseId')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const beforeCaseId = request.query.beforeCaseId;
        if (
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          (beforeCaseId !== undefined && !UUID_V4_PATTERN.test(beforeCaseId))
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.receiverChangeReviews) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const reviews = await dependencies.runtime.receiverChangeReviews.list(
          authUserId,
          limit,
          beforeCaseId,
        );
        return reply.code(200).send({ reviews });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerRoutineTelebirrReceiverReviewRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerRoutineTelebirrReceiverReviewUnavailableError) {
          request.log.warn('Owner TeleBirr receiver-change review queue is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { depositIntentId: string } }>(
    '/v1/owner/dry-run-deposit-intake/:depositIntentId/fixture-assessments',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['fixtureId']);
        const fixtureId = body?.fixtureId;
        if (typeof fixtureId !== 'string' || !DRY_RUN_FIXTURE_IDS.has(fixtureId)) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const deposits = await dependencies.runtime.deposits.list(authUserId, 50);
        const deposit = deposits.find(
          (item) => item.depositIntentId === request.params.depositIntentId,
        );
        if (!deposit) return reply.code(403).send({ error: 'forbidden' });
        const assessment = await dependencies.runtime.assessments.assess(
          authUserId,
          deposit,
          fixtureId,
          dependencies.now?.() ?? new Date(),
        );
        return reply.code(201).send(assessment);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerDepositIntakeRejectedError ||
          error instanceof OwnerDryRunFixtureAssessmentRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner dry-run fixture assessment is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/dry-run-fixture-assessments',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const assessments = await dependencies.runtime.assessments.list(authUserId, limit);
        return reply.code(200).send({ assessments });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerDryRunFixtureAssessmentRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerDryRunFixtureAssessmentUnavailableError) {
          request.log.warn('Owner dry-run fixture assessment list is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { assessmentId: string } }>(
    '/v1/owner/dry-run-fixture-assessments/:assessmentId/review',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision']);
        const decision = body?.decision;
        if (
          typeof decision !== 'string' ||
          !DRY_RUN_FIXTURE_REVIEW_DECISIONS.has(decision as OwnerDryRunFixtureReviewDecision)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const receipt = await dependencies.runtime.assessments.review(
          authUserId,
          request.params.assessmentId,
          decision as OwnerDryRunFixtureReviewDecision,
        );
        return reply.code(200).send(receipt);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerDryRunFixtureAssessmentRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner dry-run fixture review is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/player-registration-requests',
    async (request, reply) => {
      try {
        const queryKeys = Object.keys(request.query);
        if (queryKeys.some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const rawLimit = request.query.limit;
        const limit = rawLimit === undefined ? 25 : Number(rawLimit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const requests = await dependencies.runtime.playerRegistrations.list(authUserId, limit);
        return reply.code(200).send({ requests });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerRegistrationReviewRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner Player ID review queue is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { requestId: string } }>(
    '/v1/owner/player-registration-requests/:requestId/review',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision']);
        const decision = body?.decision;
        if (
          typeof decision !== 'string' ||
          !PLAYER_REGISTRATION_DECISIONS.has(decision as OwnerPlayerRegistrationDecision)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const mutation = await runKemerbetStateMutation('ordinary', () =>
          dependencies.runtime.playerRegistrations.review(
            authUserId,
            request.params.requestId,
            decision as OwnerPlayerRegistrationDecision,
          ),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(200).send(mutation.value);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerRegistrationReviewRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerPlayerRegistrationReviewUnavailableError) {
          request.log.warn('Owner Player ID review is unavailable.');
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        request.log.warn('Owner Player ID review is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/player-registration-association-candidates',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const candidates = await dependencies.runtime.playerRegistrations.listAssociationCandidates(
          authUserId,
          limit,
        );
        return reply.code(200).send({ candidates });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerRegistrationReviewRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner Player ID association queue is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { requestId: string } }>(
    '/v1/owner/player-registration-requests/:requestId/associate',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['confirmation']);
        if (body?.confirmation !== 'owner_verified_platform_ownership') {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const mutation = await runKemerbetStateMutation('ordinary', () =>
          dependencies.runtime.playerRegistrations.associate(authUserId, request.params.requestId),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(200).send(mutation.value);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerRegistrationReviewRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner Player ID association is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/player-deposit-eligibility',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const players = await dependencies.runtime.eligibility.list(authUserId, limit);
        return reply.code(200).send({ players });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerDepositEligibilityRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner Player-ID deposit-eligibility list is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/kemerbet-readiness-cohort/prepare', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        typeof request.query !== 'object' ||
        request.query === null ||
        Object.keys(request.query).length !== 0 ||
        body?.confirmation !== 'owner_confirmed_kemerbet_readiness_five_player_no_transfer' ||
        !validKemerbetReadinessCohortMutationHeaders(request.raw.rawHeaders, body?.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      request.log.info({ phase: 'auth_complete' }, 'Owner readiness phase completed.');
      const mutation = await runKemerbetStateMutation('readiness_cohort', async () => {
        request.log.info({ phase: 'lane_entered' }, 'Owner readiness phase completed.');
        const requestId = body.requestId as string;
        // Reconcile any exact root-owned import/completion receipt before deciding whether the
        // one-use input is still absent. This closes the crash window where root consumed the files
        // before the Owner request could persist its exported transition.
        const reconciliation = await reconcileOwnerKemerbetReadinessRootReceipt(
          kemerbetReadinessCohortControl,
          dependencies.runtime.kemerbetReadinessCohorts,
        );
        if (reconciliation === 'security_recovery_required') {
          return undefined;
        }
        const openPilot = await dependencies.runtime.privateLivePilot.current(authUserId);
        if (openPilot?.pilotStatus === 'draft' || openPilot?.pilotStatus === 'armed') {
          return { state: 'open_pilot' as const };
        }
        const claim = await dependencies.runtime.kemerbetReadinessCohorts.claim(
          authUserId,
          requestId,
        );
        request.log.info({ phase: 'claim_complete' }, 'Owner readiness phase completed.');
        if (claim.state === 'failed_terminal') {
          throw new OwnerKemerbetReadinessCohortRejectedError();
        }
        let prepared: OwnerKemerbetReadinessCohortReceipt;
        if (claim.state === 'prepared') {
          prepared = projectKemerbetReadinessCohortReceipt(
            await kemerbetReadinessCohortControl.prepare(claim.players, requestId, claim.claimId),
          );
          request.log.info({ phase: 'files_published' }, 'Owner readiness phase completed.');
          await dependencies.runtime.kemerbetReadinessCohorts.markExported(
            authUserId,
            requestId,
            claim.claimId,
          );
          request.log.info({ phase: 'export_marked' }, 'Owner readiness phase completed.');
        } else {
          const lifecycle = await kemerbetReadinessLifecycle();
          if (
            !new Set<OwnerKemerbetReadinessLifecycleState>([
              'completed',
              'imported',
              'retryable_failed',
              'security_recovery_cohort_staged',
              'staged',
            ]).has(lifecycle)
          ) {
            // Never claim that a prior export succeeded when neither the frozen stage nor a root
            // receipt exists. The same request ID remains safe to reconcile after repair.
            throw new OwnerKemerbetReadinessCohortUnavailableError();
          }
          prepared = projectKemerbetReadinessCohortReceipt({
            alreadyPrepared: true,
            identifiersRedacted: true,
            moneyMoved: false,
            playersPrepared: 5,
            transferDisabled: true,
          });
          request.log.info({ phase: 'stage_reconciled' }, 'Owner readiness phase completed.');
        }
        return { receipt: prepared, state: 'prepared' as const };
      });
      if (mutation.state === 'blocked' || mutation.value === undefined) {
        return reply.code(409).send({ error: 'kemerbet_security_recovery_required' });
      }
      if (mutation.value.state === 'open_pilot') {
        return reply.code(409).send({ error: 'readiness_cohort_open_pilot' });
      }
      return reply
        .code(mutation.value.receipt.alreadyPrepared ? 200 : 201)
        .send(mutation.value.receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerPlayerDepositEligibilityRejectedError ||
        error instanceof OwnerPrivateLivePilotRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerKemerbetReadinessCohortRejectedError) {
        return reply.code(409).send({ error: 'readiness_cohort_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerPlayerDepositEligibilityUnavailableError ||
        error instanceof OwnerPrivateLivePilotUnavailableError ||
        error instanceof OwnerKemerbetReadinessCohortUnavailableError
      ) {
        request.log.warn('Owner KemerBet readiness-cohort preparation is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { playerAccountId: string } }>(
    '/v1/owner/player-deposit-eligibility/:playerAccountId/decide',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['confirmation', 'decision']);
        const decision = body?.decision;
        if (
          typeof decision !== 'string' ||
          !PLAYER_DEPOSIT_ELIGIBILITY_DECISIONS.has(
            decision as OwnerPlayerDepositEligibilityDecision,
          ) ||
          body?.confirmation !==
            (decision === 'eligible'
              ? 'owner_confirmed_financial_eligibility'
              : 'owner_confirmed_financial_revocation')
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const mutation = await runKemerbetStateMutation('ordinary', () =>
          dependencies.runtime.eligibility.decide(
            authUserId,
            request.params.playerAccountId,
            decision as OwnerPlayerDepositEligibilityDecision,
          ),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(200).send(mutation.value);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPlayerDepositEligibilityRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerPlayerDepositEligibilityUnavailableError) {
          request.log.warn('Owner Player-ID deposit-eligibility decision is unavailable.');
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        request.log.warn('Owner Player-ID deposit-eligibility decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/receiver-accounts',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const receivers = await dependencies.runtime.receivers.list(authUserId);
        return reply.code(200).send({ receivers });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerReceiverAccountRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (
          error instanceof OwnerAuthenticationUnavailableError ||
          error instanceof OwnerReceiverAccountUnavailableError
        ) {
          request.log.warn('Owner receiver-account history is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/public/payment-methods',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const methods = await dependencies.runtime.paymentMethods?.publicStatus();
        if (!methods) throw new OwnerPaymentMethodsUnavailableError();
        return reply.header('cache-control', 'no-store').send({ methods });
      } catch {
        return reply.code(503).send({ error: 'payment_methods_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/public/deposit-catalog',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const catalog = await dependencies.runtime.paymentMethods?.publicCatalog?.();
        if (!catalog) throw new OwnerPaymentMethodsUnavailableError();
        return reply.header('cache-control', 'no-store').send(catalog);
      } catch {
        return reply.code(503).send({ error: 'deposit_catalog_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/payment-methods',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const methods = await dependencies.runtime.paymentMethods?.list(authUserId);
        if (!methods) throw new OwnerPaymentMethodsUnavailableError();
        return reply.header('cache-control', 'no-store').send({ methods });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPaymentMethodsRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/payment-methods', async (request, reply) => {
    const body = exactObject(request.body, [
      'confirmation',
      'enabled',
      'providerCode',
      'requestId',
    ]);
    if (
      body?.confirmation !== 'owner_confirmed_payment_method_control' ||
      (body.providerCode !== 'telebirr' &&
        body.providerCode !== 'cbe_birr' &&
        body.providerCode !== 'cbe_bank') ||
      typeof body.enabled !== 'boolean' ||
      !validPaymentMethodsMutationHeaders(request.raw.rawHeaders, body.requestId)
    )
      return reply.code(400).send({ error: 'invalid_request' });
    try {
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const methods = await dependencies.runtime.paymentMethods?.set(
        authUserId,
        body.requestId as string,
        body.providerCode as PaymentMethodCode,
        body.enabled,
      );
      if (!methods) throw new OwnerPaymentMethodsUnavailableError();
      return reply.header('cache-control', 'no-store').send({ methods });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerPaymentMethodsRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerPaymentMethodsConflictError)
        return reply.code(409).send({ error: 'payment_method_not_ready' });
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/deposit-availability',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const availability = await dependencies.runtime.paymentMethods?.availability?.(authUserId);
        if (!availability) throw new OwnerPaymentMethodsUnavailableError();
        return reply.header('cache-control', 'no-store').send({ availability });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPaymentMethodsRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/deposit-availability', async (request, reply) => {
    const body = exactObject(request.body, ['confirmation', 'enabled', 'requestId']);
    if (
      body?.confirmation !== 'owner_confirmed_deposit_availability' ||
      typeof body.enabled !== 'boolean' ||
      !validDepositAvailabilityMutationHeaders(request.raw.rawHeaders, body.requestId)
    )
      return reply.code(400).send({ error: 'invalid_request' });
    try {
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const availability = await dependencies.runtime.paymentMethods?.setAvailability?.(
        authUserId,
        body.requestId as string,
        body.enabled,
      );
      if (!availability) throw new OwnerPaymentMethodsUnavailableError();
      return reply.header('cache-control', 'no-store').send({ availability });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerPaymentMethodsRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerPaymentMethodsConflictError)
        return reply.code(409).send({ error: 'payment_method_not_ready' });
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/receiver-accounts/rotate', async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'accountHolderName',
        'accountReference',
        'confirmation',
        'providerCode',
        'requestId',
        'rotationReason',
      ]);
      const providerCode = body?.providerCode;
      const rotationReason = body?.rotationReason;
      if (
        body?.confirmation !== 'owner_confirmed_receiver_rotation' ||
        typeof providerCode !== 'string' ||
        !OWNER_RECEIVER_PROVIDERS.has(providerCode as OwnerReceiverProvider) ||
        typeof rotationReason !== 'string' ||
        !OWNER_RECEIVER_ROTATION_REASONS.has(rotationReason as OwnerReceiverRotationReason) ||
        typeof body.accountHolderName !== 'string' ||
        !OWNER_RECEIVER_HOLDER_PATTERN.test(body.accountHolderName) ||
        typeof body.accountReference !== 'string' ||
        !validOwnerReceiverAccountReference(providerCode, body.accountReference) ||
        !validReceiverMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('ordinary', () =>
        dependencies.runtime.receivers.rotate(authUserId, {
          accountHolderName: body.accountHolderName as string,
          accountReference: body.accountReference as string,
          providerCode: providerCode as OwnerReceiverProvider,
          requestId: body.requestId as string,
          rotationReason: rotationReason as OwnerReceiverRotationReason,
        }),
      );
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply.code(201).send({ receiver: mutation.value });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerReceiverAccountRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      request.log.warn('Owner receiver-account rotation is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/receiver-accounts/display-name', async (request, reply) => {
    const body = exactObject(request.body, [
      'confirmation',
      'customerDisplayName',
      'receiverRevisionId',
      'requestId',
    ]);
    if (
      body?.confirmation !== 'owner_confirmed_receiver_display_name' ||
      typeof body.customerDisplayName !== 'string' ||
      !OWNER_RECEIVER_HOLDER_PATTERN.test(body.customerDisplayName) ||
      body.customerDisplayName.length < 2 ||
      typeof body.receiverRevisionId !== 'string' ||
      !UUID_V4_PATTERN.test(body.receiverRevisionId) ||
      !validReceiverMutationHeaders(request.raw.rawHeaders, body.requestId)
    )
      return reply.code(400).send({ error: 'invalid_request' });
    try {
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation(
        'ordinary',
        () =>
          dependencies.runtime.receivers.setCustomerDisplayName?.(
            authUserId,
            body.requestId as string,
            body.receiverRevisionId as string,
            body.customerDisplayName as string,
          ) ?? Promise.reject(new OwnerReceiverAccountUnavailableError()),
      );
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply.header('cache-control', 'no-store').send({
            customerDisplayName: mutation.value,
          });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerReceiverAccountRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner receiver display-name change is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  if (runtimeConfig.cbeBirrReceiverV2RotationEnabled) {
    app.post('/v1/owner/cbe-birr-receiver-v2/provisioning-snapshot', async (request, reply) => {
      try {
        const body = exactObject(request.body, [
          'confirmation',
          'receiverRevisionId',
          'receiverVersion',
          'requestId',
        ]);
        if (
          body?.confirmation !== 'owner_confirmed_cbe_birr_provisioning_snapshot' ||
          typeof body.receiverRevisionId !== 'string' ||
          !UUID_V4_PATTERN.test(body.receiverRevisionId) ||
          typeof body.receiverVersion !== 'number' ||
          !Number.isSafeInteger(body.receiverVersion) ||
          body.receiverVersion < 1 ||
          body.receiverVersion > 2_147_483_647 ||
          !validReceiverMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const receivers = dependencies.runtime.receivers;
        if (!receivers.readCbeBirrProvisioningSnapshot) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const snapshot = await receivers.readCbeBirrProvisioningSnapshot(authUserId, {
          receiverRevisionId: body.receiverRevisionId,
          receiverVersion: body.receiverVersion,
        });
        return reply.code(200).send({
          snapshot: {
            receiverRevisionId: snapshot.receiverRevisionId,
            receiverVersion: snapshot.receiverVersion,
            protectionProfileVersion: snapshot.protectionProfileVersion,
            encryptionKeyVersion: snapshot.encryptionKeyVersion,
            fingerprintKeyVersion: snapshot.fingerprintKeyVersion,
          },
        });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerReceiverAccountRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner CBE Birr provisioning snapshot is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    });

    app.post('/v1/owner/cbe-birr-receiver-v2/protection-upgrade', async (request, reply) => {
      try {
        const body = exactObject(request.body, [
          'accountHolderName',
          'accountReference',
          'confirmation',
          'expectedVersion',
          'requestId',
        ]);
        if (
          body?.confirmation !== 'owner_confirmed_cbe_birr_same_receiver_protection_upgrade' ||
          typeof body.accountHolderName !== 'string' ||
          !OWNER_RECEIVER_HOLDER_PATTERN.test(body.accountHolderName) ||
          body.accountHolderName.length < 2 ||
          !validOwnerReceiverAccountReference('cbe_birr', body.accountReference) ||
          typeof body.expectedVersion !== 'number' ||
          !Number.isInteger(body.expectedVersion) ||
          body.expectedVersion < 1 ||
          body.expectedVersion > 2_147_483_647 ||
          !validReceiverMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const receivers = dependencies.runtime.receivers;
        if (!receivers.upgradeCbeBirrProtection) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const mutation = await runKemerbetStateMutation('ordinary', () =>
          receivers.upgradeCbeBirrProtection!(authUserId, {
            accountHolderName: body.accountHolderName as string,
            accountReference: body.accountReference as string,
            expectedVersion: body.expectedVersion as number,
            requestId: body.requestId as string,
          }),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(201).send({ receiver: mutation.value });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerReceiverAccountRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner CBE Birr receiver protection upgrade is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    });
  }

  app.get('/v1/owner/kemerbet-agent-profiles', async (request, reply) => {
    try {
      if (
        typeof request.query !== 'object' ||
        request.query === null ||
        Object.keys(request.query).length !== 0
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const profiles = await dependencies.runtime.kemerbetAgentProfiles.list(authUserId);
      return reply.code(200).send({ profiles });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerKemerbetAgentProfileRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerKemerbetAgentProfileUnavailableError
      ) {
        request.log.warn('Owner KemerBet agent-profile history is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/kemerbet-agent-profiles/prepare', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['configurationReason', 'confirmation', 'requestId']);
      const configurationReason = body?.configurationReason;
      if (
        body?.confirmation !== 'owner_confirmed_kemerbet_agent_profile' ||
        typeof configurationReason !== 'string' ||
        !OWNER_KEMERBET_AGENT_PROFILE_REASONS.has(
          configurationReason as OwnerKemerbetAgentProfileReason,
        ) ||
        !validKemerbetAgentProfileMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const mutationMode: KemerbetStateMutationMode =
        configurationReason === 'security_recovery' ? 'security_recovery' : 'ordinary';
      const mutation = await runKemerbetStateMutation(mutationMode, async () => {
        const currentProfiles = await dependencies.runtime.kemerbetAgentProfiles.list(authUserId);
        const currentActiveProfiles = currentProfiles.filter(
          (candidate) => candidate.profileStatus === 'active',
        );
        if (currentActiveProfiles.length > 1) {
          throw new OwnerKemerbetAgentProfileUnavailableError();
        }
        const currentActiveProfile = currentActiveProfiles[0];
        if (typeof kemerbetReadinessCohortControl.lifecycle !== 'function') {
          throw new OwnerKemerbetAgentProfileUnavailableError();
        }
        const readinessLifecycle = await kemerbetReadinessCohortControl.lifecycle();
        if (readinessLifecycle === 'security_recovery_failed_terminal') {
          if (configurationReason !== 'security_recovery') {
            throw new OwnerKemerbetAgentProfileRejectedError();
          }
          if (
            !currentActiveProfile ||
            typeof dependencies.runtime.kemerbetAgentProfiles.recover !== 'function' ||
            typeof kemerbetReadinessCohortControl.acknowledgeSecurityRecovery !== 'function'
          ) {
            throw new OwnerKemerbetAgentProfileUnavailableError();
          }
          const rootReceipt = await kemerbetReadinessCohortControl.rootReceipt();
          if (rootReceipt?.event !== 'security_recovery_failed_terminal') {
            throw new OwnerKemerbetAgentProfileUnavailableError();
          }
          const recovery = await dependencies.runtime.kemerbetAgentProfiles.recover(authUserId, {
            claimId: rootReceipt.claimId,
            receiptId: body.requestId as string,
          });
          await kemerbetReadinessCohortControl.acknowledgeSecurityRecovery({
            claimId: recovery.claimId,
            platformAgentAccountId: recovery.profile.platformAgentAccountId,
            profileRevision: recovery.profile.profileRevision,
            receiptId: recovery.receiptId,
          });
          interactiveKemerbetProfiles.delete(authUserId);
          return recovery.profile;
        }
        if (configurationReason === 'security_recovery') {
          throw new OwnerKemerbetAgentProfileRejectedError();
        }
        if (readinessLifecycle !== 'empty' && readinessLifecycle !== 'completed') {
          throw new OwnerKemerbetAgentProfileRejectedError();
        }
        if (currentActiveProfile) {
          const currentSession = await kemerbetSessionControl.status(
            currentActiveProfile.platformAgentAccountId,
          );
          if (currentSession.active) return undefined;
          const exactQuarantineObserved = exactOwnerKemerbetSessionQuarantine(currentSession);
          if (exactQuarantineObserved) {
            throw new OwnerKemerbetAgentProfileRejectedError();
          }
        }
        const profile = await dependencies.runtime.kemerbetAgentProfiles.prepare(authUserId, {
          configurationReason: configurationReason as OwnerKemerbetAgentProfileReason,
          requestId: body.requestId as string,
        });
        interactiveKemerbetProfiles.delete(authUserId);
        return profile;
      });
      if (mutation.state === 'blocked') {
        return mutationMode === 'security_recovery'
          ? reply.code(403).send({ error: 'forbidden' })
          : reply.code(409).send({ error: 'kemerbet_security_recovery_required' });
      }
      return mutation.value === undefined
        ? reply.code(409).send({ error: 'kemerbet_session_must_stop' })
        : reply.code(201).send({ profile: mutation.value });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerKemerbetAgentProfileRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      request.log.warn('Owner KemerBet agent-profile preparation is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/v1/owner/kemerbet-session', async (request, reply) => {
    try {
      if (
        typeof request.query !== 'object' ||
        request.query === null ||
        Object.keys(request.query).length !== 0
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await interactiveOwnerSubject(request.raw.rawHeaders);
      const payload = await serializeKemerbetProfileLifecycle(async () => {
        const lifecycle = await kemerbetReadinessLifecycle();
        if (lifecycle === 'recheck_authorization_spent_failed_terminal') {
          return { session: OWNER_KEMERBET_RECHECK_SPENT_TERMINAL_SESSION };
        }
        if (lifecycle === 'security_recovery_failed_terminal') {
          return { session: OWNER_KEMERBET_SECURITY_RECOVERY_SESSION };
        }
        if (lifecycle === 'security_recovery_profile_finalized') {
          return { session: OWNER_KEMERBET_SECURITY_RECOVERY_COHORT_REQUIRED_SESSION };
        }
        if (lifecycle === 'security_recovery_cohort_staged') {
          if (runtimeConfig.companionDevicePairing.configured) {
            return { session: OWNER_KEMERBET_SECURITY_RECOVERY_IN_PROGRESS_SESSION };
          }
          const accountId = await interactiveKemerbetAgentProfileId(authUserId);
          return kemerbetSessionPayload(await kemerbetSessionControl.status(accountId), true);
        }
        if (lifecycle === 'imported' || lifecycle === 'retryable_failed') {
          return { session: OWNER_KEMERBET_SECURITY_RECOVERY_IN_PROGRESS_SESSION };
        }
        if (runtimeConfig.companionDevicePairing.configured) {
          return { session: OWNER_KEMERBET_COMPANION_IDLE_SESSION };
        }
        const accountId = await interactiveKemerbetAgentProfileId(authUserId);
        return { session: await kemerbetSessionControl.status(accountId) };
      });
      return reply.code(200).send(payload);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerKemerbetAgentProfileRejectedError ||
        error instanceof OwnerKemerbetSessionRejectedError
      ) {
        return reply.code(409).send({ error: 'kemerbet_session_rejected' });
      }
      request.log.warn('Owner KemerBet session status is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/v1/owner/kemerbet-session/frame', async (request, reply) => {
    try {
      const query = exactObject(request.query, ['after', 'generation']);
      const generation = query?.generation;
      const afterValue = query?.after;
      if (
        typeof generation !== 'string' ||
        !UUID_V4_PATTERN.test(generation) ||
        typeof afterValue !== 'string' ||
        !/^(?:0|[1-9][0-9]{0,9})$/u.test(afterValue)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const after = Number(afterValue);
      if (!Number.isSafeInteger(after)) return reply.code(400).send({ error: 'invalid_request' });
      const authUserId = await interactiveOwnerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('private_session', async () => {
        const accountId = await interactiveKemerbetAgentProfileId(authUserId);
        return kemerbetSessionControl.frame(accountId, generation, after);
      });
      if (mutation.state === 'blocked') {
        return reply.code(409).send({ error: 'kemerbet_security_recovery_required' });
      }
      const frame = mutation.value;
      if (!frame) return reply.code(204).send();
      return reply
        .header('cache-control', 'no-store, max-age=0')
        .header('x-fetanagent-frame-sequence', String(frame.sequence))
        .header('x-fetanagent-session-generation', frame.generation)
        .type('image/jpeg')
        .code(200)
        .send(frame.image);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerKemerbetAgentProfileRejectedError ||
        error instanceof OwnerKemerbetSessionRejectedError
      ) {
        return reply.code(409).send({ error: 'kemerbet_session_rejected' });
      }
      request.log.warn('Owner KemerBet session frame is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/kemerbet-session/start', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_private_kemerbet_sign_in' ||
        !validKemerbetSessionMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await interactiveOwnerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('private_session', async () => {
        const accountId = await interactiveKemerbetAgentProfileId(authUserId);
        return kemerbetSessionControl.start(accountId, body.requestId as string);
      });
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply
            .code(202)
            .send(kemerbetSessionPayload(mutation.value, mutation.securityRecoverySessionAllowed));
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerKemerbetAgentProfileRejectedError ||
        error instanceof OwnerKemerbetSessionRejectedError
      ) {
        return reply.code(409).send({ error: 'kemerbet_session_rejected' });
      }
      request.log.warn('Owner KemerBet session start is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/kemerbet-session/input', async (request, reply) => {
    try {
      const candidate = request.body as Record<string, unknown> | undefined;
      const body =
        candidate?.kind === 'pointer'
          ? exactObject(candidate, [
              'frameSequence',
              'kind',
              'requestId',
              'sessionGeneration',
              'x',
              'y',
            ])
          : candidate?.kind === 'key'
            ? exactObject(candidate, [
                'frameSequence',
                'key',
                'kind',
                'requestId',
                'sessionGeneration',
              ])
            : candidate?.kind === 'text'
              ? exactObject(candidate, [
                  'frameSequence',
                  'kind',
                  'requestId',
                  'sessionGeneration',
                  'text',
                ])
              : undefined;
      const pointerValid =
        body?.kind === 'pointer' &&
        Number.isInteger(body.x) &&
        Number(body.x) >= 0 &&
        Number(body.x) < 1280 &&
        Number.isInteger(body.y) &&
        Number(body.y) >= 0 &&
        Number(body.y) < 720;
      const keyValid =
        body?.kind === 'key' &&
        typeof body.key === 'string' &&
        (['Backspace', 'Delete', 'Enter', 'Escape', 'Tab'].includes(body.key) ||
          (/^[\u0020-\u007e]$/u.test(body.key) && body.key !== '`'));
      const textValid =
        body?.kind === 'text' &&
        typeof body.text === 'string' &&
        /^[\u0020-\u007e]{1,64}$/u.test(body.text) &&
        !body.text.includes('`');
      if (
        (!pointerValid && !keyValid && !textValid) ||
        typeof body?.sessionGeneration !== 'string' ||
        !UUID_V4_PATTERN.test(body.sessionGeneration) ||
        !Number.isSafeInteger(body.frameSequence) ||
        Number(body.frameSequence) < 1 ||
        !validKemerbetSessionMutationHeaders(request.raw.rawHeaders, body?.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await interactiveOwnerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('private_session', async () => {
        const accountId = await interactiveKemerbetAgentProfileId(authUserId);
        return kemerbetSessionControl.input(
          accountId,
          body as unknown as OwnerKemerbetSessionInput,
        );
      });
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply
            .code(200)
            .send(kemerbetSessionPayload(mutation.value, mutation.securityRecoverySessionAllowed));
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerKemerbetAgentProfileRejectedError ||
        error instanceof OwnerKemerbetSessionRejectedError
      ) {
        return reply.code(409).send({ error: 'kemerbet_session_rejected' });
      }
      request.log.warn('Owner KemerBet session input is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/kemerbet-session/stop', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_stop_private_kemerbet_session' ||
        !validKemerbetSessionMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await interactiveOwnerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('private_session', async () => {
        const accountId = await interactiveKemerbetAgentProfileId(authUserId);
        return kemerbetSessionControl.stop(accountId, body.requestId as string);
      });
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply
            .code(202)
            .send(kemerbetSessionPayload(mutation.value, mutation.securityRecoverySessionAllowed));
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerKemerbetAgentProfileRejectedError ||
        error instanceof OwnerKemerbetSessionRejectedError
      ) {
        return reply.code(409).send({ error: 'kemerbet_session_rejected' });
      }
      if (error instanceof OwnerKemerbetSessionUnavailableError) {
        request.log.warn('Owner KemerBet session stop is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/companion-device-pairing', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_windows_companion_pairing_only_no_money' ||
        !validCompanionDevicePairingMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      if (!runtimeConfig.companionDevicePairing.configured) {
        return reply.code(409).send({ error: 'companion_device_pairing_not_configured' });
      }
      if (!dependencies.runtime.companionDevicePairing) {
        request.log.warn('Configured Owner companion device pairing adapter is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.companionDevicePairing.issue(
        authUserId,
        body.requestId as string,
      );
      return reply.code(receipt.alreadyIssued ? 200 : 201).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerCompanionDevicePairingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerCompanionDevicePairingNotReadyError) {
        return reply.code(409).send({ error: 'companion_device_pairing_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerCompanionDevicePairingUnavailableError
      ) {
        request.log.warn('Owner companion device pairing issuance is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/companion-exact-five-lookup', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_exact_five_find_only_no_money' ||
        !validCompanionLookupMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      if (!runtimeConfig.companionDevicePairing.configured) {
        return reply.code(409).send({ error: 'companion_lookup_not_configured' });
      }
      if (!dependencies.runtime.companionLookup) {
        request.log.warn('Configured Owner companion lookup adapter is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.companionLookup.issue(
        authUserId,
        body.requestId as string,
      );
      return reply.code(receipt.alreadyIssued ? 200 : 201).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerCompanionLookupRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerCompanionLookupNotReadyError) {
        return reply.code(409).send({ error: 'companion_lookup_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerCompanionLookupUnavailableError
      ) {
        request.log.warn('Owner companion lookup issuance is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/companion-connection',
    async (request, reply) => {
      try {
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        if (!dependencies.runtime.companionConnection) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const connection = await dependencies.runtime.companionConnection.status(authUserId);
        return reply.code(200).send({ connection });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerCompanionConnectionRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/device-health',
    async (request, reply) => {
      try {
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (Object.keys(request.query).length !== 0)
          return reply.code(400).send({ error: 'invalid_request' });
        if (!dependencies.runtime.deviceHealth)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const health = await dependencies.runtime.deviceHealth.status(authUserId);
        return reply.header('cache-control', 'no-store').code(200).send({ health });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerDeviceHealthRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/companion-exact-five-lookup/status',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        if (!runtimeConfig.companionDevicePairing.configured) {
          return reply.code(409).send({ error: 'companion_lookup_not_configured' });
        }
        if (!dependencies.runtime.companionLookup) {
          request.log.warn('Configured Owner companion lookup adapter is unavailable.');
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const status = await dependencies.runtime.companionLookup.status(authUserId);
        return reply.code(200).send({ lookup: status ?? null });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerCompanionLookupRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (
          error instanceof OwnerAuthenticationUnavailableError ||
          error instanceof OwnerCompanionLookupUnavailableError
        ) {
          request.log.warn('Owner companion lookup status is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/telebirr-shadow-verification/status',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const status = await dependencies.runtime.telebirrShadowVerification.status(authUserId);
        return reply.code(200).send({ shadowVerification: status });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerTelebirrShadowVerificationStatusRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (
          error instanceof OwnerAuthenticationUnavailableError ||
          error instanceof OwnerTelebirrShadowVerificationStatusUnavailableError
        ) {
          request.log.warn('Owner TeleBirr shadow-verification status is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/telebirr-device-pairing', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_pairing_only_no_money' ||
        !validTelebirrDevicePairingMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      if (!runtimeConfig.devicePairing.configured) {
        return reply.code(409).send({ error: 'device_pairing_not_configured' });
      }
      if (!dependencies.runtime.telebirrDevicePairing) {
        request.log.warn('Configured Owner TeleBirr device pairing adapter is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }

      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.telebirrDevicePairing.issue(
        authUserId,
        body.requestId as string,
      );
      return reply.code(receipt.alreadyIssued ? 200 : 201).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerTelebirrDevicePairingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerTelebirrDevicePairingNotReadyError) {
        return reply.code(409).send({ error: 'device_pairing_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerTelebirrDevicePairingUnavailableError
      ) {
        request.log.warn('Owner TeleBirr device pairing issuance is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/routine-telebirr-pairing-challenge', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_routine_pairing_challenge_only_no_money' ||
        !validRoutineTelebirrPairingMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      if (!dependencies.runtime.routineTelebirrPairing) {
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.routineTelebirrPairing.issue(
        authUserId,
        body.requestId as string,
      );
      return reply.code(receipt.alreadyIssued ? 200 : 201).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerRoutineTelebirrPairingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerRoutineTelebirrPairingNotReadyError) {
        return reply.code(409).send({ error: 'routine_pairing_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerRoutineTelebirrPairingUnavailableError
      ) {
        request.log.warn('Owner routine TeleBirr pairing challenge is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/receiver-sms-pairing-code', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_receiver_sms_pairing_code' ||
        !validRoutineTelebirrPairingMutationHeaders(request.raw.rawHeaders, body.requestId)
      )
        return reply.code(400).send({ error: 'invalid_request' });
      if (!dependencies.runtime.receiverSmsSimplePairing)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const result = await dependencies.runtime.receiverSmsSimplePairing.issue(authUserId);
      return reply.header('cache-control', 'no-store').code(201).send(result);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof ReceiverSmsSimplePairingRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof ReceiverSmsSimplePairingUnavailableError
      )
        request.log.warn('Owner receiver SMS pairing code is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/public/receiver-sms-phone:pair', { bodyLimit: 1_024 }, async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'code',
        'deviceId',
        'keyId',
        'publicKeySpki',
        'signature',
      ]);
      if (!body) return reply.code(400).send({ error: 'invalid_request' });
      if (!dependencies.runtime.receiverSmsSimplePairing)
        return reply.code(503).send({ error: 'temporarily_unavailable' });
      const result = await dependencies.runtime.receiverSmsSimplePairing.activate(
        body as unknown as ReceiverSmsSimplePairingRequest,
      );
      return reply.header('cache-control', 'no-store').code(200).send(result);
    } catch (error) {
      if (error instanceof ReceiverSmsSimplePairingRejectedError)
        return reply.code(403).send({ error: 'pairing_rejected' });
      if (error instanceof ReceiverSmsSimplePairingUnavailableError)
        request.log.warn('Receiver SMS pairing is unavailable.');
      return reply.code(503).send({ error: 'temporarily_unavailable' });
    }
  });

  app.post(
    '/v1/owner/routine-telebirr-pairing-proof',
    { bodyLimit: 8_192 },
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['confirmation', 'proof', 'requestId']);
        if (
          body?.confirmation !== 'owner_confirmed_routine_pairing_proof_only_no_money' ||
          !validRoutineTelebirrPairingMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        if (!dependencies.runtime.routineTelebirrPairing) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const receipt = await dependencies.runtime.routineTelebirrPairing.enroll(
          authUserId,
          body.proof,
        );
        return reply.code(receipt.alreadyEnrolled ? 200 : 201).send(receipt);
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerRoutineTelebirrPairingRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerRoutineTelebirrPairingNotReadyError) {
          return reply.code(409).send({ error: 'routine_pairing_not_ready' });
        }
        if (
          error instanceof OwnerAuthenticationUnavailableError ||
          error instanceof OwnerRoutineTelebirrPairingUnavailableError
        ) {
          request.log.warn('Owner routine TeleBirr pairing proof is unavailable.');
        }
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/routine-telebirr-enrollment-receipt', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'enrollmentId', 'requestId']);
      if (
        body?.confirmation !==
          'owner_confirmed_existing_routine_enrollment_receipt_only_no_money' ||
        !validRoutineTelebirrPairingMutationHeaders(request.raw.rawHeaders, body.requestId) ||
        typeof body.enrollmentId !== 'string'
      )
        return reply.code(400).send({ error: 'invalid_request' });
      if (!runtimeConfig.routineEnrollmentReceiptSigner.configured) {
        return reply.code(409).send({ error: 'routine_receipt_signer_not_configured' });
      }
      if (!dependencies.runtime.routineTelebirrReceipt) {
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.routineTelebirrReceipt.issue(
        authUserId,
        body.enrollmentId,
      );
      return reply.code(200).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerRoutineTelebirrReceiptRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerRoutineTelebirrReceiptNotReadyError) {
        return reply.code(409).send({ error: 'routine_receipt_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerRoutineTelebirrReceiptUnavailableError
      ) {
        request.log.warn('Owner routine TeleBirr enrollment receipt is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/routine-telebirr-phone:revoke', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['confirmation', 'enrollmentId', 'requestId']);
      if (
        body?.confirmation !== 'owner_confirmed_exact_routine_phone_revocation' ||
        !validRoutineTelebirrPairingMutationHeaders(request.raw.rawHeaders, body.requestId) ||
        typeof body.enrollmentId !== 'string'
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      if (!dependencies.runtime.routineTelebirrPairing?.revoke) {
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const receipt = await dependencies.runtime.routineTelebirrPairing.revoke(
        authUserId,
        body.enrollmentId,
      );
      return reply.header('cache-control', 'no-store').code(200).send(receipt);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerRoutineTelebirrPairingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerRoutineTelebirrPairingUnavailableError
      ) {
        request.log.warn('Owner routine TeleBirr phone revocation is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/v1/owner/routine-telebirr-phones', async (request, reply) => {
    try {
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.routineTelebirrPairing?.listActivePhones) {
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
      const inventory =
        await dependencies.runtime.routineTelebirrPairing.listActivePhones(authUserId);
      return reply.header('cache-control', 'no-store').code(200).send(inventory);
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerRoutineTelebirrPairingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerRoutineTelebirrPairingUnavailableError
      ) {
        request.log.warn('Owner routine TeleBirr phone inventory is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/private-live-deposit-pilots/prepare', async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'activeFrom',
        'confirmation',
        'expiresAt',
        'playerIds',
        'requestId',
      ]);
      const activeFrom = exactIsoDate(body?.activeFrom);
      const expiresAt = exactIsoDate(body?.expiresAt);
      const playerIds = body?.playerIds;
      if (
        !body ||
        body.confirmation !== 'owner_confirmed_fixed_telebirr_five_player_pilot' ||
        !activeFrom ||
        !expiresAt ||
        expiresAt.getTime() !== activeFrom.getTime() + PRIVATE_LIVE_PILOT_LIFETIME_MS ||
        !Array.isArray(playerIds) ||
        playerIds.length !== 5 ||
        playerIds.some((value) => typeof value !== 'string') ||
        !validPrivatePilotMutationHeaders(request.raw.rawHeaders, body.requestId)
      ) {
        return reply.code(400).send({ error: 'invalid_request' });
      }

      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const mutation = await runKemerbetStateMutation('pilot_dry_run', () =>
        dependencies.runtime.privateLivePilot.prepare(authUserId, {
          activeFrom,
          expiresAt,
          playerIds: playerIds as unknown as PrepareApprovedPrivateLivePilotRequest['playerIds'],
          requestId: body.requestId as string,
        }),
      );
      return mutation.state === 'blocked'
        ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
        : reply.code(201).send({ pilot: mutation.value });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (error instanceof OwnerPrivateLivePilotRejectedError) {
        return reply.code(409).send({ error: 'pilot_not_ready' });
      }
      if (
        error instanceof OwnerAuthenticationUnavailableError ||
        error instanceof OwnerPrivateLivePilotUnavailableError
      ) {
        request.log.warn('Owner private live-deposit pilot preparation is unavailable.');
      }
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { pilotRevisionId: string } }>(
    '/v1/owner/private-live-deposit-pilots/:pilotRevisionId/arm',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['confirmation', 'requestId']);
        if (
          body?.confirmation !== 'owner_confirmed_dry_run_only' ||
          // Arm and stop use the immutable pilot UUID as their durable idempotency identity.
          body.requestId !== request.params.pilotRevisionId ||
          !validPrivatePilotMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const mutation = await runKemerbetStateMutation('pilot_dry_run', () =>
          dependencies.runtime.privateLivePilot.arm(authUserId, request.params.pilotRevisionId),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(200).send(mutation.value);
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerPrivateLivePilotRejectedError) {
          return reply.code(409).send({ error: 'pilot_not_ready' });
        }
        request.log.warn('Owner private live-deposit pilot arming is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { pilotRevisionId: string } }>(
    '/v1/owner/private-live-deposit-pilots/:pilotRevisionId/stop',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['confirmation', 'reasonCode', 'requestId']);
        const reasonCode = body?.reasonCode;
        if (
          body?.confirmation !== 'owner_confirmed_emergency_stop' ||
          body.requestId !== request.params.pilotRevisionId ||
          typeof reasonCode !== 'string' ||
          !PRIVATE_LIVE_PILOT_STOP_REASONS.has(reasonCode as PrivateLivePilotStopReason) ||
          !validPrivatePilotMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const mutation = await runKemerbetStateMutation('pilot_stop', () =>
          dependencies.runtime.privateLivePilot.stop(
            authUserId,
            request.params.pilotRevisionId,
            reasonCode as PrivateLivePilotStopReason,
          ),
        );
        return mutation.state === 'blocked'
          ? reply.code(409).send({ error: 'kemerbet_security_recovery_required' })
          : reply.code(200).send({ pilot: mutation.value });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerPrivateLivePilotRejectedError) {
          return reply.code(409).send({ error: 'pilot_not_ready' });
        }
        request.log.warn('Owner private live-deposit pilot emergency stop is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/private-live-deposit-pilots/current',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const status = await dependencies.runtime.privateLivePilot.current(authUserId);
        return reply.code(200).send({ pilot: status ?? null });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerPrivateLivePilotRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner current private live-deposit pilot status is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/companion-execution/readiness',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).length !== 0) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        const readiness =
          await dependencies.runtime.companionExecutionReadiness?.status(authUserId);
        if (!readiness) throw new OwnerCompanionExecutionReadinessUnavailableError();
        return reply.code(200).send({ readiness });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerCompanionExecutionReadinessRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner companion execution readiness is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/telebirr-execution/approvals',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit')) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.executionApprovals) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const jobs = await dependencies.runtime.executionApprovals.list(authUserId, limit);
        return reply.code(200).send({ jobs });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerExecutionApprovalRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        request.log.warn('Owner TeleBirr execution approval list is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/telebirr-old-payments',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit'))
          return reply.code(400).send({ error: 'invalid_request' });
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
          return reply.code(400).send({ error: 'invalid_request' });
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.telebirrOldPayments)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const pending = await dependencies.runtime.telebirrOldPayments.list(authUserId, limit);
        return reply.code(200).send({ pending });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerOldPaymentRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner old-payment inbox is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{
    Querystring: { limit?: string };
  }>('/v1/owner/receiver-sms-old-payments', async (request, reply) => {
    try {
      if (Object.keys(request.query).some((key) => key !== 'limit'))
        return reply.code(400).send({ error: 'invalid_request' });
      const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
        return reply.code(400).send({ error: 'invalid_request' });
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.receiverSmsOldPayments)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const pending = await dependencies.runtime.receiverSmsOldPayments.list(authUserId, limit);
      return reply.code(200).send({ pending });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerOldPaymentRejectedError
      )
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner SMS old-payment inbox is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{
    Querystring: {
      status?: string;
      from?: string;
      to?: string;
      last4?: string;
      limit?: string;
      offset?: string;
    };
  }>('/v1/owner/transactions', async (request, reply) => {
    try {
      if (
        Object.keys(request.query).some(
          (key) => !['status', 'from', 'to', 'last4', 'limit', 'offset'].includes(key),
        )
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const filters = {
        status: request.query.status ?? 'all',
        from: request.query.from,
        to: request.query.to,
        last4: request.query.last4,
        limit: request.query.limit === undefined ? 25 : Number(request.query.limit),
        offset: request.query.offset === undefined ? 0 : Number(request.query.offset),
      };
      if (
        !['all', 'pending', 'credited', 'rejected'].includes(filters.status) ||
        !Number.isSafeInteger(filters.limit) ||
        filters.limit < 1 ||
        filters.limit > 50 ||
        !Number.isSafeInteger(filters.offset) ||
        filters.offset < 0 ||
        (filters.last4 !== undefined && !/^[A-Z0-9]{4}$/u.test(filters.last4)) ||
        (filters.from !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(filters.from)) ||
        (filters.to !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(filters.to))
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.telebirrTransactions)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const page = await dependencies.runtime.telebirrTransactions.list(authUserId, {
        status: filters.status as 'all' | 'pending' | 'credited' | 'rejected',
        ...(filters.from === undefined ? {} : { from: filters.from }),
        ...(filters.to === undefined ? {} : { to: filters.to }),
        ...(filters.last4 === undefined ? {} : { last4: filters.last4 }),
        limit: filters.limit,
        offset: filters.offset,
      });
      return reply.code(200).send(page);
    } catch (error) {
      if (error instanceof OwnerTransactionsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner transactions are unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/receiver-sms-old-payments/:candidateId/decision',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision', 'requestId', 'confirmed']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' && body.decision !== 'reject') ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-receiver-sms-old-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        await ownerSubject(request.raw.rawHeaders);
        // The old procedure enqueues an automatic transfer. It is intentionally
        // unavailable now that Owner approval means a manual reservation.
        return reply.code(409).send({ error: 'use_manual_payment_review' });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerOldPaymentRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOldPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner SMS old-payment decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get('/v1/owner/system-overview', async (request, reply) => {
    try {
      if (Object.keys(request.query as Record<string, unknown>).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.manualPayments?.systemOverview)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const overview = await dependencies.runtime.manualPayments.systemOverview(actor);
      return reply.header('Cache-Control', 'no-store').code(200).send(overview);
    } catch (error) {
      if (error instanceof OwnerManualPaymentRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner system overview is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/v1/owner/business-metrics', async (request, reply) => {
    try {
      if (Object.keys(request.query as Record<string, unknown>).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.businessAnalytics)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const metrics = await dependencies.runtime.businessAnalytics.metrics(actor);
      return reply.header('Cache-Control', 'no-store').code(200).send(metrics);
    } catch (error) {
      if (error instanceof OwnerBusinessAnalyticsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner business metrics are unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/v1/owner/referrals', async (request, reply) => {
    try {
      if (Object.keys(request.query as Record<string, unknown>).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.referrals)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const dashboard = await dependencies.runtime.referrals.dashboard(actor);
      return reply.header('Cache-Control', 'no-store').code(200).send(dashboard);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerReferralsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      request.log.warn('Owner referral dashboard is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{
    Querystring: { status?: string; beforeAt?: string; beforeId?: string };
  }>('/v1/owner/referrals/history', async (request, reply) => {
    try {
      const { status, beforeAt, beforeId } = request.query;
      if (
        Object.keys(request.query).some(
          (key) => !['status', 'beforeAt', 'beforeId'].includes(key),
        ) ||
        (status !== 'pending' && status !== 'paid' && status !== 'rejected') ||
        (beforeAt === undefined) !== (beforeId === undefined) ||
        (beforeAt !== undefined &&
          (typeof beforeAt !== 'string' ||
            !Number.isFinite(Date.parse(beforeAt)) ||
            typeof beforeId !== 'string' ||
            !UUID_V4_PATTERN.test(beforeId)))
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.referrals)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const history = await dependencies.runtime.referrals.history(
        actor,
        status,
        beforeAt ?? null,
        beforeId ?? null,
      );
      return reply.header('Cache-Control', 'no-store').code(200).send(history);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerReferralsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      request.log.warn('Owner referral history is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/referrals/reward', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['rewardMinor', 'requestId']);
      if (
        !body ||
        typeof body.rewardMinor !== 'string' ||
        !/^[1-9][0-9]{0,5}$/u.test(body.rewardMinor) ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        Object.keys(request.query as Record<string, unknown>).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-referrals-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.referrals)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const setting = await dependencies.runtime.referrals.setReward(actor, body.rewardMinor);
      return reply.header('Cache-Control', 'no-store').code(200).send(setting);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerReferralsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      request.log.warn('Owner referral reward update is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post('/v1/owner/referrals/enabled', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['enabled', 'requestId']);
      if (
        !body ||
        typeof body.enabled !== 'boolean' ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        Object.keys(request.query as Record<string, unknown>).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-referrals-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.referrals)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const setting = await dependencies.runtime.referrals.setEnabled(actor, body.enabled);
      return reply.header('Cache-Control', 'no-store').code(200).send(setting);
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerReferralsRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      request.log.warn('Owner referral availability update is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { requestId: string } }>(
    '/v1/owner/referrals/:requestId/decision',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision', 'decisionConfirmed', 'requestId']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.requestId) ||
          (body.decision !== 'paid' && body.decision !== 'rejected') ||
          body.decisionConfirmed !== true ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          Object.keys(request.query as Record<string, unknown>).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-referrals-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.referrals)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const result = await dependencies.runtime.referrals.decide(
          actor,
          request.params.requestId,
          body.decision,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send(result);
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerReferralsRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerReferralsConflictError)
          return reply.code(409).send({ error: 'referral_request_changed' });
        request.log.warn('Owner referral payout decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { telegramId?: string; limit?: string; offset?: string } }>(
    '/v1/owner/users',
    async (request, reply) => {
      try {
        if (
          Object.keys(request.query).some((key) => !['telegramId', 'limit', 'offset'].includes(key))
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const telegramId = request.query.telegramId ?? null;
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
        if (
          (telegramId !== null && !/^[1-9][0-9]{0,19}$/u.test(telegramId)) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > 10000
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.businessAnalytics)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const rows = await dependencies.runtime.businessAnalytics.listUsers(
          actor,
          telegramId,
          limit + 1,
          offset,
        );
        return reply
          .header('Cache-Control', 'no-store')
          .code(200)
          .send({
            users: rows.slice(0, limit),
            hasMore: rows.length > limit,
          });
      } catch (error) {
        if (error instanceof OwnerBusinessAnalyticsRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner user directory is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { status?: string; limit?: string; offset?: string } }>(
    '/v1/owner/manual-payment-cases',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => !['status', 'limit', 'offset'].includes(key)))
          return reply.code(400).send({ error: 'invalid_request' });
        const status = request.query.status ?? 'pending';
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
        if (
          !['pending', 'awaiting_manual_credit', 'manually_credited', 'rejected'].includes(
            status,
          ) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > 10000
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const cases = await dependencies.runtime.manualPayments.listCases(
          actor,
          status as 'pending' | 'awaiting_manual_credit' | 'manually_credited' | 'rejected',
          limit,
          offset,
        );
        return reply.code(200).send({ cases });
      } catch (error) {
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner manual payment cases are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { status?: string; limit?: string; offset?: string } }>(
    '/v1/owner/submitted-payments',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => !['status', 'limit', 'offset'].includes(key)))
          return reply.code(400).send({ error: 'invalid_request' });
        const status = request.query.status ?? 'pending';
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
        if (
          !['pending', 'approved', 'rejected'].includes(status) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > 10000
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.listSubmittedPayments)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const payments = await dependencies.runtime.manualPayments.listSubmittedPayments(
          actor,
          status as 'pending' | 'approved' | 'rejected',
          limit,
          offset,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ payments });
      } catch (error) {
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner submitted payments are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { status?: string; limit?: string; offset?: string } }>(
    '/v1/owner/cbe-bank-submitted-payments',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => !['status', 'limit', 'offset'].includes(key)))
          return reply.code(400).send({ error: 'invalid_request' });
        const status = request.query.status ?? 'pending';
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
        if (
          !['pending', 'approved', 'rejected'].includes(status) ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > 10000
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.listCbeBankSubmittedPayments)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const payments = await dependencies.runtime.manualPayments.listCbeBankSubmittedPayments(
          actor,
          status as 'pending' | 'approved' | 'rejected',
          limit,
          offset,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ payments });
      } catch (error) {
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner CBE Bank submitted payments are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/kemerbet-route-control',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.kemerbetRouteControl?.get)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const control = await dependencies.runtime.kemerbetRouteControl.get(actor);
        return reply.header('Cache-Control', 'no-store').code(200).send({ control });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerKemerbetRouteRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        request.log.warn('Owner KemerBet route status is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/kemerbet-route-control', async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'confirmation',
        'enabled',
        'expectedChangedAt',
        'requestId',
      ]);
      if (
        !body ||
        body.confirmation !== 'owner_confirmed_kemerbet_route_control' ||
        typeof body.enabled !== 'boolean' ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        typeof body.expectedChangedAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(body.expectedChangedAt) ||
        !Number.isFinite(Date.parse(body.expectedChangedAt)) ||
        new Date(body.expectedChangedAt).toISOString() !== body.expectedChangedAt ||
        Object.keys(request.query as object).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-kemerbet-route-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.kemerbetRouteControl?.set)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const enabled = await dependencies.runtime.kemerbetRouteControl.set(
        actor,
        body.requestId,
        body.enabled,
        body.expectedChangedAt,
      );
      return reply.header('Cache-Control', 'no-store').code(200).send({ enabled });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerKemerbetRouteRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerKemerbetRouteConflictError)
        return reply.code(409).send({ error: 'kemerbet_route_not_ready' });
      request.log.warn('Owner KemerBet route change is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{ Querystring: Record<string, string> }>(
    '/v1/owner/onewin-route-control',
    async (request, reply) => {
      if (Object.keys(request.query).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      try {
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.onewinRouteControl?.get)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const control = await dependencies.runtime.onewinRouteControl.get(actor);
        return reply.header('Cache-Control', 'no-store').code(200).send({ control });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOnewinRouteRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        request.log.warn('Owner 1win route status is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/onewin-route-control', async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'confirmation',
        'enabled',
        'expectedChangedAt',
        'requestId',
      ]);
      if (
        !body ||
        body.confirmation !== 'owner_confirmed_onewin_route_control' ||
        typeof body.enabled !== 'boolean' ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        typeof body.expectedChangedAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(body.expectedChangedAt) ||
        !Number.isFinite(Date.parse(body.expectedChangedAt)) ||
        new Date(body.expectedChangedAt).toISOString() !== body.expectedChangedAt ||
        Object.keys(request.query as object).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-onewin-route-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.onewinRouteControl?.set)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const enabled = await dependencies.runtime.onewinRouteControl.set(
        actor,
        body.requestId,
        body.enabled,
        body.expectedChangedAt,
      );
      return reply.header('Cache-Control', 'no-store').code(200).send({ enabled });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerOnewinRouteRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerOnewinRouteConflictError)
        return reply.code(409).send({ error: 'onewin_route_not_ready' });
      request.log.warn('Owner 1win route change is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get<{ Querystring: { limit?: string; offset?: string } }>(
    '/v1/owner/onewin-payment-reviews',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => !['limit', 'offset'].includes(key)))
          return reply.code(400).send({ error: 'invalid_request' });
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
        if (
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50 ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > 10000
        )
          return reply.code(400).send({ error: 'invalid_request' });
        await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.onewinPaymentReviews?.list)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const cases = await dependencies.runtime.onewinPaymentReviews.list(limit, offset);
        return reply.header('Cache-Control', 'no-store').code(200).send({ cases });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOnewinReviewRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        request.log.warn('Owner 1win payment reviews are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { caseId: string } }>(
    '/v1/owner/onewin-payment-reviews/:caseId/decision',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision', 'reason', 'requestId', 'confirmed']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.caseId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' && body.decision !== 'reject') ||
          (body.decision === 'approve' && body.reason !== null) ||
          (body.decision === 'reject' &&
            (typeof body.reason !== 'string' ||
              body.reason.trim() !== body.reason ||
              body.reason.length < 10 ||
              body.reason.length > 240 ||
              /[\u0000-\u001f\u007f]/u.test(body.reason))) ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-onewin-review-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.onewinPaymentReviews?.decide)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const decision = await dependencies.runtime.onewinPaymentReviews.decide(
          actor,
          request.params.caseId,
          body.decision,
          body.reason as string | null,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ decision });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOnewinReviewRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerOnewinReviewConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner 1win payment decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { caseId: string } }>(
    '/v1/owner/onewin-payment-reviews/:caseId/complete',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['playerCreditedConfirmed', 'requestId']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.caseId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          body.playerCreditedConfirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-onewin-review-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.onewinPaymentReviews?.complete)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const completed = await dependencies.runtime.onewinPaymentReviews.complete(
          actor,
          request.params.caseId,
          true,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ completed });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOnewinReviewRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerOnewinReviewConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner 1win manual credit completion is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { caseId: string } }>(
    '/v1/owner/onewin-payment-reviews/:caseId/record-fenced-outside-credit',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, [
          'playerCreditedConfirmed',
          'originalAttemptReviewed',
          'requestId',
        ]);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.caseId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          body.playerCreditedConfirmed !== true ||
          body.originalAttemptReviewed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-onewin-review-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.onewinPaymentReviews?.recordFencedOutsideCredit)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const recorded = await dependencies.runtime.onewinPaymentReviews.recordFencedOutsideCredit(
          actor,
          request.params.caseId,
          true,
          true,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ recorded });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerOnewinReviewRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerOnewinReviewConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner 1win reviewed outside-credit record is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/cbe-bank-submitted-payments/:candidateId/resolve',
    async (request, reply) => {
      try {
        const body =
          exactObject(request.body, ['decision', 'requestId', 'confirmed']) ??
          exactObject(request.body, [
            'decision',
            'requestId',
            'confirmed',
            'playerAlreadyCredited',
          ]);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' &&
            body.decision !== 'manually_credited' &&
            body.decision !== 'reject') ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.isPauseReview)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const pauseReview = await dependencies.runtime.manualPayments.isPauseReview(
          actor,
          'cbe_bank',
          request.params.candidateId,
        );
        if (
          pauseReview &&
          (body.decision === 'approve' ||
            (body.decision === 'manually_credited' && body.playerAlreadyCredited !== true))
        )
          return reply.code(400).send({ error: 'invalid_request' });
        if (!dependencies.runtime.manualPayments?.resolveCbeBankStoppedPayment)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const resolution = await dependencies.runtime.manualPayments.resolveCbeBankStoppedPayment(
          actor,
          request.params.candidateId,
          body.requestId,
          body.decision as 'approve' | 'manually_credited' | 'reject',
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ resolution });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner CBE Bank stopped-payment resolution is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/cbe-bank-submitted-payments/:candidateId/resolve-unavailable',
    async (request, reply) => {
      try {
        const body =
          exactObject(request.body, [
            'decision',
            'requestId',
            'amountMinor',
            'receiverAccountId',
            'bankHistoryConfirmed',
            'confirmed',
          ]) ??
          exactObject(request.body, [
            'decision',
            'requestId',
            'amountMinor',
            'receiverAccountId',
            'bankHistoryConfirmed',
            'confirmed',
            'playerAlreadyCredited',
          ]);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' && body.decision !== 'reject') ||
          (body.decision === 'approve' &&
            (typeof body.amountMinor !== 'string' ||
              !/^[1-9][0-9]*$/u.test(body.amountMinor) ||
              body.amountMinor.length > 7 ||
              BigInt(body.amountMinor) < 2500n ||
              BigInt(body.amountMinor) > 2500000n ||
              typeof body.receiverAccountId !== 'string' ||
              !UUID_V4_PATTERN.test(body.receiverAccountId) ||
              body.bankHistoryConfirmed !== true)) ||
          (body.decision === 'reject' &&
            (body.amountMinor !== null ||
              body.receiverAccountId !== null ||
              body.bankHistoryConfirmed !== true)) ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.isPauseReview)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const pauseReview = await dependencies.runtime.manualPayments.isPauseReview(
          actor,
          'cbe_bank',
          request.params.candidateId,
        );
        if (pauseReview && body.decision === 'approve' && body.playerAlreadyCredited !== true)
          return reply.code(400).send({ error: 'invalid_request' });
        if (!dependencies.runtime.manualPayments?.resolveCbeBankUnavailablePayment)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const resolution =
          await dependencies.runtime.manualPayments.resolveCbeBankUnavailablePayment(
            actor,
            request.params.candidateId,
            body.requestId,
            body.decision as 'approve' | 'reject',
            body.amountMinor as string | null,
            body.receiverAccountId as string | null,
            body.bankHistoryConfirmed as boolean,
          );
        return reply.header('Cache-Control', 'no-store').code(200).send({ resolution });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner CBE Bank unavailable-payment resolution is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/cbe-bank-reviews',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit'))
          return reply.code(400).send({ error: 'invalid_request' });
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.listCbeBankReviewCases)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const reviews = await dependencies.runtime.manualPayments.listCbeBankReviewCases(
          actor,
          limit,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ reviews });
      } catch (error) {
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner CBE Bank reviews are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/v1/owner/cbe-bank-manual-credits',
    async (request, reply) => {
      try {
        if (Object.keys(request.query).some((key) => key !== 'limit'))
          return reply.code(400).send({ error: 'invalid_request' });
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.listCbeBankManualCredits)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const credits = await dependencies.runtime.manualPayments.listCbeBankManualCredits(
          actor,
          limit,
        );
        return reply.header('Cache-Control', 'no-store').code(200).send({ credits });
      } catch (error) {
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner CBE Bank manual credits are unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/cbe-bank-manual-credits', async (request, reply) => {
    try {
      const body = exactObject(request.body, ['requestId', 'reference', 'outsideCreditConfirmed']);
      if (
        !body ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        typeof body.reference !== 'string' ||
        !/^FT[A-Z0-9]{10}$/iu.test(body.reference.trim()) ||
        body.outsideCreditConfirmed !== true ||
        Object.keys(request.query as object).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-manual-payment-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.manualPayments?.recordCbeBankManualCredit)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const recorded = await dependencies.runtime.manualPayments.recordCbeBankManualCredit(actor, {
        requestId: body.requestId,
        reference: body.reference,
        outsideCreditConfirmed: true,
      });
      return reply.header('Cache-Control', 'no-store').code(200).send({ recorded });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerManualPaymentRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerManualPaymentConflictError)
        return reply.code(409).send({ error: 'payment_not_ready' });
      request.log.warn('Owner CBE Bank manual credit is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/submitted-payments/:candidateId/approve',
    async (request, reply) => {
      try {
        const body =
          exactObject(request.body, [
            'amountMinor',
            'receiverAccountId',
            'bankPaymentConfirmed',
            'requestId',
            'confirmed',
          ]) ??
          exactObject(request.body, [
            'amountMinor',
            'receiverAccountId',
            'bankPaymentConfirmed',
            'requestId',
            'confirmed',
            'playerAlreadyCredited',
          ]);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.amountMinor !== null &&
            (typeof body.amountMinor !== 'string' || !/^[1-9][0-9]*$/u.test(body.amountMinor))) ||
          (body.receiverAccountId !== null &&
            (typeof body.receiverAccountId !== 'string' ||
              !UUID_V4_PATTERN.test(body.receiverAccountId))) ||
          typeof body.bankPaymentConfirmed !== 'boolean' ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (
          !dependencies.runtime.manualPayments?.approveForImmediateCredit ||
          !dependencies.runtime.manualPayments.recordPausedWalletCredit ||
          !dependencies.runtime.manualPayments.isPauseReview
        )
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const pauseReview = await dependencies.runtime.manualPayments.isPauseReview(
          actor,
          'wallet',
          request.params.candidateId,
        );
        if (pauseReview && body.playerAlreadyCredited !== true)
          return reply.code(400).send({ error: 'invalid_request' });
        const approval = pauseReview
          ? dependencies.runtime.manualPayments.recordPausedWalletCredit.bind(
              dependencies.runtime.manualPayments,
            )
          : dependencies.runtime.manualPayments.approveForImmediateCredit.bind(
              dependencies.runtime.manualPayments,
            );
        const approved = await approval(actor, request.params.candidateId, {
          amountMinor: body.amountMinor as string | null,
          receiverAccountId: body.receiverAccountId as string | null,
          bankPaymentConfirmed: body.bankPaymentConfirmed as boolean,
        });
        return reply.header('Cache-Control', 'no-store').code(200).send({ approved });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner submitted payment approval is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{
    Querystring: {
      limit?: string;
      offset?: string;
      provider?: string;
      status?: string;
      last4?: string;
      from?: string;
      to?: string;
    };
  }>('/v1/owner/receiver-sms-inbox', async (request, reply) => {
    try {
      if (
        Object.keys(request.query).some(
          (key) => !['limit', 'offset', 'provider', 'status', 'last4', 'from', 'to'].includes(key),
        )
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      const offset = request.query.offset === undefined ? 0 : Number(request.query.offset);
      const provider = request.query.provider ?? 'all';
      const status = request.query.status ?? 'all';
      const last4 = request.query.last4;
      const from = request.query.from;
      const to = request.query.to;
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 50 ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 10000 ||
        !['all', 'telebirr', 'cbe_birr'].includes(provider) ||
        ![
          'all',
          'unmatched',
          'submission_waiting',
          'pending_review',
          'auto_processing',
          'auto_credited',
          'auto_not_credited',
          'auto_used',
          'awaiting_manual_credit',
          'manually_credited',
          'rejected',
        ].includes(status) ||
        (last4 !== undefined && !/^[A-Z0-9]{4}$/u.test(last4)) ||
        (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(from)) ||
        (to !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(to)) ||
        (from !== undefined && to !== undefined && from > to)
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.manualPayments)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const payments = await dependencies.runtime.manualPayments.listSms(
        actor,
        limit,
        offset,
        provider,
        status,
        last4,
        from,
        to,
      );
      return reply.code(200).send({ payments });
    } catch (error) {
      if (error instanceof OwnerManualPaymentRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      request.log.warn('Owner receiving-phone inbox is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/manual-payment-cases/:candidateId/decision',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision', 'reason', 'requestId', 'confirmed']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' && body.decision !== 'reject') ||
          (body.decision === 'approve' && body.reason !== null) ||
          (body.decision === 'reject' &&
            (typeof body.reason !== 'string' ||
              body.reason.trim() !== body.reason ||
              body.reason.length < 10 ||
              body.reason.length > 240 ||
              /[\u0000-\u001f\u007f]/u.test(body.reason))) ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const decision = await dependencies.runtime.manualPayments.decide(
          actor,
          request.params.candidateId,
          body.decision,
          body.reason as string | null,
        );
        return reply.code(200).send({ decision });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner manual payment decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post('/v1/owner/manual-payments/complete', async (request, reply) => {
    try {
      const body = exactObject(request.body, [
        'caseId',
        'paymentEventId',
        'amountMinor',
        'receiverAccountId',
        'bankPaymentConfirmed',
        'playerCreditedConfirmed',
        'requestId',
      ]);
      if (
        !body ||
        typeof body.requestId !== 'string' ||
        !UUID_V4_PATTERN.test(body.requestId) ||
        (body.caseId !== null &&
          (typeof body.caseId !== 'string' || !UUID_V4_PATTERN.test(body.caseId))) ||
        (body.paymentEventId !== null &&
          (typeof body.paymentEventId !== 'string' ||
            !UUID_V4_PATTERN.test(body.paymentEventId))) ||
        (body.caseId === null) === (body.paymentEventId === null) ||
        (body.amountMinor !== null &&
          (typeof body.amountMinor !== 'string' || !/^[1-9][0-9]*$/u.test(body.amountMinor))) ||
        (body.receiverAccountId !== null &&
          (typeof body.receiverAccountId !== 'string' ||
            !UUID_V4_PATTERN.test(body.receiverAccountId))) ||
        typeof body.bankPaymentConfirmed !== 'boolean' ||
        body.playerCreditedConfirmed !== true ||
        Object.keys(request.query as object).length !== 0 ||
        exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
        !privatePilotMutationOrigins.has(exactRawHeader(request.raw.rawHeaders, 'origin') ?? '') ||
        exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
          'owner-manual-payment-v1' ||
        exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const actor = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.manualPayments)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const completed = await dependencies.runtime.manualPayments.complete(actor, {
        caseId: body.caseId as string | null,
        paymentEventId: body.paymentEventId as string | null,
        amountMinor: body.amountMinor as string | null,
        receiverAccountId: body.receiverAccountId as string | null,
        bankPaymentConfirmed: body.bankPaymentConfirmed as boolean,
        playerCreditedConfirmed: true,
      });
      return reply.code(200).send({ completed });
    } catch (error) {
      if (error instanceof OwnerAuthenticationRejectedError)
        return reply.code(403).send({ error: 'forbidden' });
      if (error instanceof OwnerManualPaymentRejectedError)
        return reply.code(400).send({ error: 'invalid_request' });
      if (error instanceof OwnerManualPaymentConflictError)
        return reply.code(409).send({ error: 'payment_not_ready' });
      request.log.warn('Owner manual payment completion is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/stopped-credits/:candidateId/record',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['playerCreditedConfirmed', 'requestId']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          body.playerCreditedConfirmed !== true ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.recordStoppedCredit)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const completed = await dependencies.runtime.manualPayments.recordStoppedCredit(
          actor,
          request.params.candidateId,
        );
        return reply.code(200).send({ completed });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner stopped-credit record is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/stopped-credits/:candidateId/reject',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['requestId', 'confirmedNoCredit']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          body.confirmedNoCredit !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.rejectPausedStoppedWalletPayment)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const completed =
          await dependencies.runtime.manualPayments.rejectPausedStoppedWalletPayment(
            actor,
            request.params.candidateId,
            body.requestId,
          );
        return reply.header('Cache-Control', 'no-store').code(200).send({ completed });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner paused-payment rejection is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/fenced-outside-credits/:candidateId/record',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, [
          'playerCreditedConfirmed',
          'originalAttemptReviewed',
          'requestId',
        ]);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          body.playerCreditedConfirmed !== true ||
          body.originalAttemptReviewed !== true ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-manual-payment-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        const actor = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.manualPayments?.recordFencedOutsideCredit)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const completed = await dependencies.runtime.manualPayments.recordFencedOutsideCredit(
          actor,
          request.params.candidateId,
        );
        return reply.code(200).send({ completed });
      } catch (error) {
        if (error instanceof OwnerAuthenticationRejectedError)
          return reply.code(403).send({ error: 'forbidden' });
        if (error instanceof OwnerManualPaymentRejectedError)
          return reply.code(400).send({ error: 'invalid_request' });
        if (error instanceof OwnerManualPaymentConflictError)
          return reply.code(409).send({ error: 'payment_not_ready' });
        request.log.warn('Owner fenced outside-credit record is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.post<{ Params: { candidateId: string } }>(
    '/v1/owner/telebirr-old-payments/:candidateId/decision',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['decision', 'requestId', 'confirmed']);
        if (
          !body ||
          !UUID_V4_PATTERN.test(request.params.candidateId) ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          (body.decision !== 'approve' && body.decision !== 'reject') ||
          body.confirmed !== true ||
          Object.keys(request.query as object).length !== 0 ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            OWNER_OLD_PAYMENT_CSRF_HEADER_VALUE ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId
        )
          return reply.code(400).send({ error: 'invalid_request' });
        await ownerSubject(request.raw.rawHeaders);
        return reply.code(409).send({ error: 'use_manual_payment_review' });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerOldPaymentRejectedError
        )
          return reply.code(403).send({ error: 'forbidden' });
        request.log.warn('Owner old-payment decision is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get('/v1/owner/routine-telebirr-processing', async (request, reply) => {
    try {
      if (Object.keys(request.query as object).length !== 0)
        return reply.code(400).send({ error: 'invalid_request' });
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      if (!dependencies.runtime.routineProcessing)
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      const configuration = await dependencies.runtime.routineProcessing.get(authUserId);
      return reply.code(200).send({ configuration });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerRoutineProcessingRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      request.log.warn('Owner routine processing configuration is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  for (const operation of ['save', 'stop'] as const) {
    app.post('/v1/owner/routine-telebirr-processing/' + operation, async (request, reply) => {
      try {
        const body = exactObject(
          request.body,
          operation === 'save' ? ['requestId', 'platformAgentAccountId'] : ['requestId'],
        );
        if (
          Object.keys(request.query as object).length !== 0 ||
          !body ||
          typeof body.requestId !== 'string' ||
          !UUID_V4_PATTERN.test(body.requestId) ||
          exactRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json' ||
          !privatePilotMutationOrigins.has(
            exactRawHeader(request.raw.rawHeaders, 'origin') ?? '',
          ) ||
          exactRawHeader(request.raw.rawHeaders, 'x-fetanagent-owner-csrf') !==
            'owner-routine-telebirr-processing-v1' ||
          exactRawHeader(request.raw.rawHeaders, 'x-idempotency-key') !== body.requestId ||
          (operation === 'save' &&
            (typeof body.platformAgentAccountId !== 'string' ||
              !UUID_V4_PATTERN.test(body.platformAgentAccountId)))
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.routineProcessing)
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        const configuration =
          operation === 'save'
            ? await dependencies.runtime.routineProcessing.save(
                authUserId,
                body.platformAgentAccountId as string,
                body.requestId,
              )
            : await dependencies.runtime.routineProcessing.stop(authUserId, body.requestId);
        return reply.code(200).send({ configuration });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerRoutineProcessingRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerRoutineProcessingConflictError)
          return reply.code(409).send({ error: 'routine_configuration_not_ready' });
        request.log.warn('Owner routine processing configuration could not be confirmed.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    });
  }

  app.post<{ Params: { executionJobId: string } }>(
    '/v1/owner/telebirr-execution/approvals/:executionJobId',
    async (request, reply) => {
      try {
        const body = exactObject(request.body, ['requestId']);
        if (
          !body ||
          !validExecutionApprovalMutationHeaders(request.raw.rawHeaders, body.requestId)
        ) {
          return reply.code(400).send({ error: 'invalid_request' });
        }
        const authUserId = await ownerSubject(request.raw.rawHeaders);
        if (!dependencies.runtime.executionApprovals) {
          return reply.code(503).send({ error: 'owner_control_unavailable' });
        }
        const approval = await dependencies.runtime.executionApprovals.approve(
          authUserId,
          request.params.executionJobId,
          body.requestId as string,
        );
        return reply.code(200).send({ approval });
      } catch (error) {
        if (
          error instanceof OwnerAuthenticationRejectedError ||
          error instanceof OwnerExecutionApprovalRejectedError
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        if (error instanceof OwnerExecutionApprovalConflictError) {
          return reply.code(409).send({ error: 'deposit_not_ready' });
        }
        request.log.warn('Owner TeleBirr execution approval is unavailable.');
        return reply.code(503).send({ error: 'owner_control_unavailable' });
      }
    },
  );

  app.get<{
    Params: { pilotRevisionId: string };
    Querystring: Record<string, string>;
  }>('/v1/owner/private-live-deposit-pilots/:pilotRevisionId/status', async (request, reply) => {
    try {
      if (Object.keys(request.query).length !== 0) {
        return reply.code(400).send({ error: 'invalid_request' });
      }
      const authUserId = await ownerSubject(request.raw.rawHeaders);
      const status = await dependencies.runtime.privateLivePilot.status(
        authUserId,
        request.params.pilotRevisionId,
      );
      return reply.code(200).send({ pilot: status });
    } catch (error) {
      if (
        error instanceof OwnerAuthenticationRejectedError ||
        error instanceof OwnerPrivateLivePilotRejectedError
      ) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      request.log.warn('Owner private live-deposit pilot status is unavailable.');
      return reply.code(503).send({ error: 'owner_control_unavailable' });
    }
  });

  app.get('/healthz', async () => ({ status: 'ok', service: 'fetanagent-owner-control' }));
  app.get('/readyz', async (_request, reply) => {
    const ready = await dependencies.runtime.ready();
    return ready ? reply.code(200).send({ ready: true }) : reply.code(503).send({ ready: false });
  });
  app.addHook('onClose', async () => dependencies.runtime.close());
  return app;
}
