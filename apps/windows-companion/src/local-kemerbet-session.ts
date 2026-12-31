import { mkdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL,
  KEMERBET_AGENT_LOGIN_URL,
  KEMERBET_AGENT_LOGIN_RETRY_URL,
  KEMERBET_LOCAL_SESSION_FAILURE_CAPTCHA_SELECTOR,
  KEMERBET_LOCAL_SESSION_FAILURE_SIGN_IN_FORM_SELECTOR,
  KEMERBET_MAX_AUTHENTICATED_LIFETIME_SECONDS,
  KEMERBET_MAX_LOGIN_LIFETIME_SECONDS,
} from '@fetanagent/agent-platform-kemerbet';
import type { ExactFivePlayerIds } from '@fetanagent/agent-platform-companion-contracts';
import type { RoutineDepositHistoryWindow } from '@fetanagent/agent-platform-companion-execution-contracts';
import { chromium, type BrowserContext, type Page } from 'playwright-core';

import type { WindowsCompanionConfig } from './config.js';
import { verifyLocalKemerBetIdentity } from './local-kemerbet-identity.js';
import {
  createLocalKemerBetDepositAuthorization,
  dismissRoutineSuccessModal,
  executeExactOneUseLocalKemerBetDeposit,
  executeRoutineOneUseLocalKemerBetDeposit,
  LocalKemerBetDepositError,
  rehearseNoMoneyRoutineDepositPreflight,
  type LocalKemerBetFinalAction,
  type LocalKemerBetRoutineDepositDispatchOutcome,
  type LocalKemerBetRoutineFinalAction,
  type LocalKemerBetRoutinePreflightReporter,
} from './local-kemerbet-deposit.js';
import {
  createLocalKemerBetLookupAuthorization,
  executeExactFiveLocalKemerBetLookup,
  executeSingleLocalKemerBetLookup,
  type LocalKemerBetLookupOutcome,
  type LocalKemerBetLookupTiming,
} from './local-kemerbet-lookup.js';
import { ensureKemerBetAgentWindow } from './local-kemerbet-window.js';
import {
  routineHistoryReadAuthorization,
  scanRoutineKemerBetHistory,
  type RoutineHistoryScan,
} from './routine-kemerbet-history.js';
import {
  installProviderMutationBoundary,
  type LocalKemerBetDepositDispatchOutcome,
} from './provider-route.js';
import type { LocalKemerBetGuardPhase, RoutineHistoryReadAuthorization } from './request-guard.js';
import {
  installProviderSessionPassiveDiagnostics,
  type ProviderSessionDiagnosticEvent,
} from './provider-session-diagnostic.js';
import { installProviderSessionWebSocketBoundary } from './provider-websocket.js';
import { acquireSessionLock, releaseSessionLock, type SessionLock } from './session-lock.js';
import type { KemerBetSigninCredentials } from './kemerbet-signin-client.js';

// KemerBet's agent client can return to login after roughly ten minutes. Prefer seven
// minutes without Player work, but make refresh due by eight minutes under frequent work.
// The guarded page is reloaded only between operations and its bound identity is re-verified.
const KEMERBET_IDLE_RELOAD_MS = 7 * 60 * 1_000;
const KEMERBET_MAX_RELOAD_MS = 8 * 60 * 1_000;
const KEMERBET_BUSY_RELOAD_RETRY_MS = 15 * 1_000;
const KEMERBET_ROUTINE_IDENTITY_RETRY_MS = 15 * 1_000;
const KEMERBET_AUTO_SIGNIN_RETRY_MS = 15 * 1_000;
// A slow provider page must release the serial credit lane well before the five-minute
// execution lease expires. This budget applies only before the one-shot final-action fence.
const KEMERBET_ROUTINE_PREFLIGHT_BUDGET_MS = 60_000;
// A lease can arrive just after a guarded idle refresh disarms Player work.
// Wait briefly for that same page to commit and reverify its bound identity.
const KEMERBET_GUARDED_RELOAD_WAIT_MS = 20_000;

function isPreparedIntegrityMismatch(error: unknown): boolean {
  if (!(error instanceof LocalKemerBetDepositError)) return false;
  switch (error.failureStage) {
    case 'prepared_identity_mismatch':
    case 'prepared_currency_mismatch':
    case 'prepared_amount_mismatch':
    case 'prepared_notes_mismatch':
      return true;
    default:
      return false;
  }
}

export type LocalKemerBetSessionState =
  | 'starting'
  | 'login_required'
  | 'signed_in_candidate'
  | 'verifying_identity'
  | 'signed_in_verified'
  | 'review_paused'
  | 'stopping'
  | 'stopped'
  | 'failed';

/** The browser was not admitted for a lookup, so no provider Find could have started. */
export class LocalKemerBetSessionUnavailableError extends Error {
  constructor() {
    super('The local KemerBet lookup session is unavailable.');
    this.name = 'LocalKemerBetSessionUnavailableError';
  }
}

export interface LocalKemerBetSessionEvent {
  readonly state: LocalKemerBetSessionState;
  readonly transferDisabled: true;
  readonly detailsRedacted: true;
  readonly reason?:
    | 'candidate_lifetime_complete'
    | 'browser_closed'
    | 'identity_binding_created'
    | 'identity_binding_unavailable'
    | 'identity_confirmation_required'
    | 'identity_mismatch'
    | 'login_lifetime_expired'
    | 'mutation_attempt_blocked'
    | 'profile_in_use'
    | 'profile_path_unsafe'
    | 'provider_request_failed'
    | 'shutdown_unconfirmed'
    | 'session_lifetime_complete'
    | 'startup_failed'
    | 'unexpected_page';
}

export interface LocalKemerBetSession {
  readonly done: Promise<void>;
  readonly verified: Promise<boolean>;
  isSignedInVerified(): boolean;
  executeSingleLookup(
    playerId: string,
    observe?: LocalKemerBetLookupTiming,
  ): Promise<LocalKemerBetLookupOutcome>;
  executeExactFiveLookup(
    playerIds: ExactFivePlayerIds,
  ): Promise<
    readonly [
      LocalKemerBetLookupOutcome,
      LocalKemerBetLookupOutcome,
      LocalKemerBetLookupOutcome,
      LocalKemerBetLookupOutcome,
      LocalKemerBetLookupOutcome,
    ]
  >;
  executeExactOneUseDeposit(
    playerId: string,
    acquireFinalAction: () => Promise<LocalKemerBetFinalAction>,
  ): Promise<LocalKemerBetDepositDispatchOutcome>;
  executeRoutineOneUseDeposit(
    playerId: string,
    amountMinor: number,
    acquireFinalAction: () => Promise<LocalKemerBetRoutineFinalAction>,
  ): Promise<LocalKemerBetRoutineDepositDispatchOutcome>;
  /** Close the exact success result only after the server has settled or isolated its attempt. */
  dismissSettledRoutineSuccess(): Promise<void>;
  /** Leave a durably isolated payment's form before claiming another payment. */
  resetAfterContainedRoutineDeposit(): Promise<void>;
  scanRoutineDepositHistory(
    playerId: string,
    amountMinor: number,
    window: RoutineDepositHistoryWindow,
  ): Promise<RoutineHistoryScan>;
  rehearseNoMoneyRoutinePreflight(playerId: string, amountMinor: number): Promise<void>;
  /** Permanently disarm this launch after an integrity or review-persistence failure without hiding Chrome. */
  pauseForReview(): void;
  stop(): Promise<void>;
}

function classifyPageUrl(
  rawUrl: string,
): 'authenticated_candidate' | 'login' | 'provider_other' | 'unsupported' {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'unsupported';
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return 'unsupported';
  if (
    url.origin === new URL(KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL).origin &&
    (url.pathname === '/agents' || url.pathname === '/agents/') &&
    url.search === ''
  ) {
    return 'authenticated_candidate';
  }
  if (url.href === KEMERBET_AGENT_LOGIN_URL || url.href === KEMERBET_AGENT_LOGIN_RETRY_URL) {
    return 'login';
  }
  if (url.origin === new URL(KEMERBET_AGENT_LOGIN_URL).origin) return 'provider_other';
  return 'unsupported';
}

async function assertStableProfilePath(profileRoot: string): Promise<void> {
  const expected = resolve(profileRoot).toLocaleLowerCase('en-US');
  const actual = (await realpath(profileRoot)).toLocaleLowerCase('en-US');
  if (expected !== actual) {
    throw Object.assign(new Error('The companion profile path is redirected.'), {
      code: 'FETANAGENT_PROFILE_PATH_UNSAFE',
    });
  }
}

export async function startLocalKemerBetSession(
  config: WindowsCompanionConfig,
  report: (event: LocalKemerBetSessionEvent) => void,
  reportDiagnostic: (event: ProviderSessionDiagnosticEvent) => void = () => undefined,
  reportRoutinePreflight: LocalKemerBetRoutinePreflightReporter = () => undefined,
  getSigninCredentials?: () => Promise<KemerBetSigninCredentials | undefined>,
): Promise<LocalKemerBetSession> {
  report({ state: 'starting', transferDisabled: true, detailsRedacted: true });

  let phase: LocalKemerBetGuardPhase = 'manual_login';
  let expectedAgentIdentity = config.takeExpectedAgentIdentity();
  const lookupAuthorization = createLocalKemerBetLookupAuthorization();
  const depositAuthorization = createLocalKemerBetDepositAuthorization();
  let operationInProgress = false;
  let routineSuccessModalPending = false;
  let historyReadAuthorization: RoutineHistoryReadAuthorization | undefined;
  let signedInCandidate = false;
  let signedInVerified = false;
  let reviewPaused = false;
  let stopping = false;
  let terminal = false;
  let identityVerificationEpoch = 0;
  let loginDeadlineEpoch = 0;
  let candidateDeadlineEpoch = 0;
  let identityVerificationPromise: Promise<void> | undefined;
  let loginTimer: NodeJS.Timeout | undefined;
  let candidateTimer: NodeJS.Timeout | undefined;
  let sessionTimer: NodeJS.Timeout | undefined;
  let signedInReloadTimer: NodeJS.Timeout | undefined;
  let guardedReload:
    { page: Page; committed: boolean; ready: Promise<void>; resolveReady: () => void } | undefined;
  let signedInVerifiedAt: number | undefined;
  let lastPlayerWorkCompletedAt: number | undefined;
  let identityRetryTimer: NodeJS.Timeout | undefined;
  let autoSigninRetryTimer: NodeJS.Timeout | undefined;
  let autoSigninInProgress = false;
  let autoSigninRevision: number | undefined;
  let autoSigninAttempts = 0;
  let context: BrowserContext | undefined;
  let localPage: Page | undefined;
  let observePage!: (candidate: Page) => Promise<void>;
  let notePlayerWorkCompleted: () => void;
  let lock: SessionLock | undefined;
  let resolveDone!: () => void;
  let rejectDone!: (error: Error) => void;
  let resolveVerified!: (verified: boolean) => void;
  let verifiedSettled = false;
  const done = new Promise<void>((resolvePromise, rejectPromise) => {
    resolveDone = resolvePromise;
    rejectDone = rejectPromise;
  });
  // A blocked request can stop startup before startLocalKemerBetSession returns to its caller.
  // The returned promise still rejects, without an unhandled rejection in that startup window.
  void done.catch(() => undefined);
  const verified = new Promise<boolean>((resolvePromise) => {
    resolveVerified = resolvePromise;
  });
  const settleVerified = (value: boolean): void => {
    if (verifiedSettled) return;
    verifiedSettled = true;
    resolveVerified(value);
  };

  const settleGuardedReload = (): void => {
    const pending = guardedReload;
    if (!pending) return;
    if (
      !terminal &&
      !stopping &&
      !reviewPaused &&
      phase === 'signed_in_read_only' &&
      !(pending.committed && signedInVerified)
    )
      return;
    guardedReload = undefined;
    pending.resolveReady();
  };

  const disarmLoginDeadline = (): void => {
    loginDeadlineEpoch += 1;
    if (loginTimer !== undefined) clearTimeout(loginTimer);
    loginTimer = undefined;
  };

  const disarmCandidateDeadline = (): void => {
    candidateDeadlineEpoch += 1;
    if (candidateTimer !== undefined) clearTimeout(candidateTimer);
    candidateTimer = undefined;
  };

  const disarmSignedInReload = (): void => {
    if (signedInReloadTimer !== undefined) clearTimeout(signedInReloadTimer);
    signedInReloadTimer = undefined;
  };

  const disarmIdentityRetry = (): void => {
    if (identityRetryTimer !== undefined) clearTimeout(identityRetryTimer);
    identityRetryTimer = undefined;
  };

  const disarmAutoSigninRetry = (): void => {
    if (autoSigninRetryTimer !== undefined) clearTimeout(autoSigninRetryTimer);
    autoSigninRetryTimer = undefined;
  };

  const finish = async (
    state: 'failed' | 'stopped',
    reason?: LocalKemerBetSessionEvent['reason'],
  ): Promise<void> => {
    if (terminal) return;
    terminal = true;
    settleVerified(false);
    lookupAuthorization.clear();
    depositAuthorization.clear();
    stopping = true;
    settleGuardedReload();
    identityVerificationEpoch += 1;
    disarmLoginDeadline();
    disarmCandidateDeadline();
    disarmSignedInReload();
    disarmIdentityRetry();
    disarmAutoSigninRetry();
    if (sessionTimer) clearTimeout(sessionTimer);
    let browserClosed = context === undefined;
    let lockReleased = lock === undefined;
    try {
      await context?.close();
      browserClosed = true;
    } catch {
      // Keep the mutation boundary attached if shutdown cannot be confirmed.
    }
    if (browserClosed) {
      try {
        await releaseSessionLock(lock);
        lock = undefined;
        lockReleased = true;
      } catch {
        // A subsequent start still verifies the lock owner before recovering a stale lock.
      }
    }
    const shutdownConfirmed = browserClosed && lockReleased;
    const finalState = shutdownConfirmed ? state : 'failed';
    const finalReason = shutdownConfirmed ? reason : 'shutdown_unconfirmed';
    report({
      state: finalState,
      transferDisabled: true,
      detailsRedacted: true,
      ...(finalReason === undefined ? {} : { reason: finalReason }),
    });
    if (finalState === 'failed') rejectDone(new Error('The local KemerBet session failed closed.'));
    else resolveDone();
  };

  const armLoginDeadline = (): void => {
    // The routine worker must remain available for a later Owner credential update or
    // network recovery, including before its first verified sign-in. No Player work is
    // admitted while KemerBet is signed out.
    if (config.routineDepositsEnabled) return;
    if (terminal || loginTimer !== undefined) return;
    const deadlineEpoch = ++loginDeadlineEpoch;
    loginTimer = setTimeout(() => {
      if (deadlineEpoch !== loginDeadlineEpoch) return;
      loginTimer = undefined;
      if (terminal || signedInCandidate || signedInVerified || phase !== 'manual_login') {
        return;
      }
      void finish('failed', 'login_lifetime_expired');
    }, KEMERBET_MAX_LOGIN_LIFETIME_SECONDS * 1_000);
    loginTimer.unref();
  };

  const armCandidateDeadline = (): void => {
    // Non-routine enrollment/execution windows retain their original non-sliding 12-hour cap.
    // Routine mode is separately proof-bound, re-verifies the local account on every refresh,
    // and loses its server lease when the process or verified provider session is unavailable.
    if (config.routineDepositsEnabled) return;
    if (terminal || candidateTimer !== undefined) return;
    const deadlineEpoch = ++candidateDeadlineEpoch;
    candidateTimer = setTimeout(() => {
      if (deadlineEpoch !== candidateDeadlineEpoch) return;
      candidateTimer = undefined;
      if (terminal || phase !== 'signed_in_read_only') {
        return;
      }
      void finish('stopped', 'candidate_lifetime_complete');
    }, KEMERBET_MAX_AUTHENTICATED_LIFETIME_SECONDS * 1_000);
    candidateTimer.unref();
  };

  try {
    await mkdir(config.profileRoot, { recursive: true });
    await assertStableProfilePath(config.profileRoot);
    lock = await acquireSessionLock(config.dataRoot);
    context = await chromium.launchPersistentContext(config.profileRoot, {
      acceptDownloads: false,
      channel: 'chrome',
      chromiumSandbox: true,
      headless: false,
      offline: true,
      serviceWorkers: 'block',
      viewport: null,
      args: ['--no-first-run', '--no-default-browser-check'],
    });

    // KemerBet's admin hub requests a refresh token when its session needs renewal. Admit only
    // that exact socket and its non-financial UpdateSession invocation; all other sockets close.
    // The separate HTTP guard still confines the resulting refresh to /Account/RefreshToken.
    await installProviderSessionWebSocketBoundary(context, () => phase, reportDiagnostic);

    const pages = context.pages();
    const page = pages[0] ?? (await context.newPage());
    localPage = page;
    for (const extra of pages.slice(1)) await extra.close();
    installProviderSessionPassiveDiagnostics(context, page, reportDiagnostic);

    await installProviderMutationBoundary(
      context,
      () => phase,
      (reason) => {
        if (!stopping) {
          // A refused notification or other unapproved request must not destroy the login
          // window. Its network operation stays blocked while the owner retains visible feedback.
          report({
            state: reviewPaused
              ? 'review_paused'
              : signedInVerified
                ? 'signed_in_verified'
                : signedInCandidate
                  ? 'signed_in_candidate'
                  : 'login_required',
            transferDisabled: true,
            detailsRedacted: true,
            reason,
          });
        }
      },
      lookupAuthorization,
      depositAuthorization,
      () => historyReadAuthorization,
    );

    const beginIdentityVerification = async (): Promise<void> => {
      if (terminal || reviewPaused || signedInVerified) return;
      if (identityVerificationPromise !== undefined) {
        await identityVerificationPromise;
        if (
          !terminal &&
          !signedInVerified &&
          identityRetryTimer === undefined &&
          classifyPageUrl(page.url()) === 'authenticated_candidate'
        ) {
          await beginIdentityVerification();
        }
        return;
      }
      const verificationEpoch = ++identityVerificationEpoch;
      report({ state: 'verifying_identity', transferDisabled: true, detailsRedacted: true });
      const task = (async () => {
        try {
          const result = await verifyLocalKemerBetIdentity({
            dataRoot: config.dataRoot,
            ...(expectedAgentIdentity === undefined ? {} : { expectedAgentIdentity }),
            page,
            releaseSha: config.releaseSha,
          });
          if (
            terminal ||
            verificationEpoch !== identityVerificationEpoch ||
            classifyPageUrl(page.url()) !== 'authenticated_candidate'
          ) {
            return;
          }
          expectedAgentIdentity = undefined;
          signedInVerified = true;
          signedInVerifiedAt = Date.now();
          lastPlayerWorkCompletedAt = signedInVerifiedAt;
          disarmIdentityRetry();
          settleVerified(true);
          report({
            state: 'signed_in_verified',
            transferDisabled: true,
            detailsRedacted: true,
            ...(result.bindingCreated ? { reason: 'identity_binding_created' as const } : {}),
          });
          armCandidateDeadline();
          armSignedInReload();
          settleGuardedReload();
        } catch (error) {
          if (terminal || verificationEpoch !== identityVerificationEpoch) return;
          // A previously verified routine window may briefly lose the account header while
          // KemerBet rebuilds the page after a guarded refresh. Never claim Player work in
          // that state, but do not close the owner's Chrome window for an unavailable header.
          // A different visible identity still fails closed immediately.
          if (
            config.routineDepositsEnabled &&
            verifiedSettled &&
            identityFailureReason(error) === 'identity_binding_unavailable' &&
            classifyPageUrl(page.url()) === 'authenticated_candidate'
          ) {
            signedInVerified = false;
            lookupAuthorization.clear();
            depositAuthorization.clear();
            report({
              state: 'signed_in_candidate',
              reason: 'identity_binding_unavailable',
              transferDisabled: true,
              detailsRedacted: true,
            });
            if (identityRetryTimer === undefined) {
              identityRetryTimer = setTimeout(() => {
                identityRetryTimer = undefined;
                if (terminal || stopping) return;
                void observePage(page).catch((retryError: unknown) =>
                  finish('failed', identityFailureReason(retryError)),
                );
              }, KEMERBET_ROUTINE_IDENTITY_RETRY_MS);
              identityRetryTimer.unref();
            }
            return;
          }
          throw error;
        }
      })();
      const trackedTask = task.finally(() => {
        if (identityVerificationPromise === trackedTask) identityVerificationPromise = undefined;
      });
      identityVerificationPromise = trackedTask;
      return trackedTask;
    };

    const markSignedInCandidate = async (): Promise<void> => {
      if (terminal || reviewPaused) return;
      if (!signedInCandidate) {
        signedInCandidate = true;
        disarmLoginDeadline();
        report({ state: 'signed_in_candidate', transferDisabled: true, detailsRedacted: true });
      }
      await beginIdentityVerification();
    };

    const identityFailureReason = (error: unknown): LocalKemerBetSessionEvent['reason'] => {
      const code = error instanceof Error && 'code' in error ? String(error.code) : undefined;
      if (code === 'FETANAGENT_IDENTITY_CONFIRMATION_REQUIRED') {
        return 'identity_confirmation_required';
      }
      if (code === 'FETANAGENT_IDENTITY_MISMATCH') return 'identity_mismatch';
      return 'identity_binding_unavailable';
    };

    const scheduleAutoSignin = (): void => {
      if (!getSigninCredentials || terminal || stopping || reviewPaused || autoSigninRetryTimer)
        return;
      autoSigninRetryTimer = setTimeout(() => {
        autoSigninRetryTimer = undefined;
        if (!terminal && !stopping && classifyPageUrl(page.url()) === 'login') {
          void attemptAutoSignin();
        }
      }, KEMERBET_AUTO_SIGNIN_RETRY_MS);
      autoSigninRetryTimer.unref();
    };

    const attemptAutoSignin = async (): Promise<void> => {
      if (
        !getSigninCredentials ||
        terminal ||
        stopping ||
        reviewPaused ||
        autoSigninInProgress ||
        classifyPageUrl(page.url()) !== 'login'
      )
        return;
      if (operationInProgress) {
        scheduleAutoSignin();
        return;
      }
      autoSigninInProgress = true;
      try {
        const credentials = await getSigninCredentials();
        if (!credentials || terminal || stopping || classifyPageUrl(page.url()) !== 'login') {
          reportDiagnostic('automatic_signin_unavailable');
          return;
        }
        if (credentials.revision !== autoSigninRevision) {
          autoSigninRevision = credentials.revision;
          autoSigninAttempts = 0;
        }
        // Limit retries for one saved password so a wrong password cannot lock the account.
        if (autoSigninAttempts >= 2) return;
        const form = page.locator(KEMERBET_LOCAL_SESSION_FAILURE_SIGN_IN_FORM_SELECTOR);
        await form.waitFor({ state: 'visible', timeout: 10_000 });
        if ((await page.locator(KEMERBET_LOCAL_SESSION_FAILURE_CAPTCHA_SELECTOR).count()) > 0) {
          reportDiagnostic('automatic_signin_challenge');
          return;
        }
        if (
          terminal ||
          stopping ||
          classifyPageUrl(page.url()) !== 'login' ||
          (await form.count()) !== 1
        )
          return;
        const button = form.locator('button[type="submit"]');
        if ((await button.count()) !== 1) throw new Error('Sign-in control unavailable.');
        reportDiagnostic('automatic_signin_started');
        await form.locator('input#userName').fill(credentials.username);
        await form.locator('input#password').fill(credentials.password);
        if (terminal || stopping || classifyPageUrl(page.url()) !== 'login') return;
        autoSigninAttempts += 1;
        await button.click({ timeout: 10_000 });
        reportDiagnostic('automatic_signin_submitted');
      } catch {
        reportDiagnostic('automatic_signin_failed');
      } finally {
        autoSigninInProgress = false;
        if (!terminal && !stopping && classifyPageUrl(page.url()) === 'login') scheduleAutoSignin();
      }
    };

    observePage = async (candidate: Page): Promise<void> => {
      const kind = classifyPageUrl(candidate.url());
      if (kind === 'unsupported' && candidate.url() !== 'about:blank' && !stopping) {
        void finish('failed', 'unexpected_page');
        return;
      }
      if (kind === 'authenticated_candidate') {
        disarmAutoSigninRetry();
        autoSigninAttempts = 0;
        phase = 'signed_in_read_only';
        // This route is only a candidate. The local identity verifier must still reject visible
        // signed-out state and match the exact reviewed header to its protected local binding.
        await markSignedInCandidate();
        return;
      }
      if (kind === 'login') {
        identityVerificationEpoch += 1;
        signedInCandidate = false;
        signedInVerified = false;
        lookupAuthorization.clear();
        depositAuthorization.clear();
        disarmCandidateDeadline();
        disarmSignedInReload();
        disarmIdentityRetry();
        phase = 'manual_login';
        settleGuardedReload();
        armLoginDeadline();
        report({ state: 'login_required', transferDisabled: true, detailsRedacted: true });
        void attemptAutoSignin();
      }
    };

    const armSignedInReload = (delayMs?: number): void => {
      disarmSignedInReload();
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        phase !== 'signed_in_read_only'
      )
        return;
      const now = Date.now();
      const scheduledDelay =
        delayMs ??
        Math.max(
          0,
          Math.min(
            (lastPlayerWorkCompletedAt ?? now) + KEMERBET_IDLE_RELOAD_MS,
            (signedInVerifiedAt ?? now) + KEMERBET_MAX_RELOAD_MS,
          ) - now,
        );
      signedInReloadTimer = setTimeout(() => {
        signedInReloadTimer = undefined;
        if (
          terminal ||
          stopping ||
          reviewPaused ||
          !signedInVerified ||
          phase !== 'signed_in_read_only'
        )
          return;
        if (operationInProgress) {
          armSignedInReload(KEMERBET_BUSY_RELOAD_RETRY_MS);
          return;
        }
        // Stop new Player work before changing the provider page. The same bound account must
        // become visible and pass identity verification again before the queue can resume.
        signedInVerified = false;
        identityVerificationEpoch += 1;
        lookupAuthorization.clear();
        depositAuthorization.clear();
        report({ state: 'verifying_identity', transferDisabled: true, detailsRedacted: true });
        reportDiagnostic('guarded_page_reload_started');
        let resolveReady!: () => void;
        const ready = new Promise<void>((resolvePromise) => {
          resolveReady = resolvePromise;
        });
        guardedReload = { page, committed: false, ready, resolveReady };
        void page
          .reload({ waitUntil: 'commit', timeout: 45_000 })
          .then(() => {
            reportDiagnostic('guarded_page_reload_committed');
            if (guardedReload?.page === page) guardedReload.committed = true;
            return observePage(page);
          })
          .then(() => settleGuardedReload())
          .catch(() => {
            reportDiagnostic('guarded_page_reload_failed');
            return finish('failed', 'provider_request_failed');
          });
      }, scheduledDelay);
      signedInReloadTimer.unref();
    };

    notePlayerWorkCompleted = (): void => {
      if (!signedInVerified || phase !== 'signed_in_read_only') return;
      const now = Date.now();
      lastPlayerWorkCompletedAt = now;
      // A busy operation can finish after the maximum refresh age. Keep the existing
      // short retry so a queued Player action can start without an immediate reload.
      if (signedInVerifiedAt !== undefined && now >= signedInVerifiedAt + KEMERBET_MAX_RELOAD_MS) {
        if (signedInReloadTimer === undefined) armSignedInReload(KEMERBET_BUSY_RELOAD_RETRY_MS);
        return;
      }
      armSignedInReload();
    };

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        void observePage(page).catch((error: unknown) =>
          finish('failed', identityFailureReason(error)),
        );
      }
    });
    context.on('page', (candidate) => {
      if (candidate !== page && !stopping) {
        void candidate
          .close()
          .catch(() => undefined)
          .finally(() => finish('failed', 'unexpected_page'));
      }
    });
    context.on('close', () => {
      if (!terminal) {
        terminal = true;
        settleGuardedReload();
        settleVerified(false);
        lookupAuthorization.clear();
        depositAuthorization.clear();
        disarmLoginDeadline();
        disarmCandidateDeadline();
        disarmSignedInReload();
        disarmIdentityRetry();
        disarmAutoSigninRetry();
        if (sessionTimer) clearTimeout(sessionTimer);
        void releaseSessionLock(lock)
          .then(() => {
            lock = undefined;
            report({
              state: 'stopped',
              transferDisabled: true,
              detailsRedacted: true,
              reason: 'browser_closed',
            });
            resolveDone();
          })
          .catch(() => {
            report({
              state: 'failed',
              transferDisabled: true,
              detailsRedacted: true,
              reason: 'shutdown_unconfirmed',
            });
            rejectDone(new Error('The local KemerBet session failed closed.'));
          });
      }
    });

    armLoginDeadline();
    // The one-use read-only and execution modes keep their hard process cap. A signed routine
    // launch instead keeps this same guarded window open while the Owner policy and server lease
    // remain valid; returning to login pauses work rather than silently logging in again.
    if (!config.routineDepositsEnabled) {
      sessionTimer = setTimeout(
        () => {
          void finish('stopped', 'session_lifetime_complete');
        },
        (KEMERBET_MAX_LOGIN_LIFETIME_SECONDS + KEMERBET_MAX_AUTHENTICATED_LIFETIME_SECONDS) * 1_000,
      );
      sessionTimer.unref();
    }

    await context.setOffline(false);

    // Try the authenticated surface first. A valid persisted KemerBet session stays there; an
    // expired or absent session follows KemerBet's normal redirect to its local sign-in page.
    await page.goto(KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL, {
      // Commit is enough to establish the guarded provider page. Waiting for every bootstrap
      // asset made a slow provider response look like a failed local launch.
      waitUntil: 'commit',
      timeout: 45_000,
    });
    await observePage(page);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : undefined;
    const reason =
      code === 'FETANAGENT_PROFILE_IN_USE'
        ? 'profile_in_use'
        : code === 'FETANAGENT_PROFILE_PATH_UNSAFE'
          ? 'profile_path_unsafe'
          : code === 'FETANAGENT_IDENTITY_CONFIRMATION_REQUIRED'
            ? 'identity_confirmation_required'
            : code === 'FETANAGENT_IDENTITY_MISMATCH'
              ? 'identity_mismatch'
              : code === 'FETANAGENT_IDENTITY_BINDING_UNAVAILABLE'
                ? 'identity_binding_unavailable'
                : 'startup_failed';
    await finish('failed', reason);
    await done.catch(() => undefined);
    throw new Error('The protected local KemerBet browser could not start.');
  }

  const resetVerifiedAgentPage = async (page: Page, deadline?: number): Promise<void> => {
    if (terminal || stopping || reviewPaused)
      throw new Error('The guarded session is unavailable.');
    // A failed read-only Find can leave a modal in an unknown state.
    // Reload through the same guarded context, then verify the bound account again
    // before doing any more UI work. This never requests a financial fence.
    signedInVerified = false;
    identityVerificationEpoch += 1;
    lookupAuthorization.clear();
    depositAuthorization.clear();
    disarmSignedInReload();
    report({ state: 'verifying_identity', transferDisabled: true, detailsRedacted: true });
    try {
      const timeout =
        deadline === undefined ? 15_000 : Math.min(15_000, Math.max(0, deadline - Date.now()));
      if (timeout <= 0) throw new Error('The guarded preflight deadline expired.');
      await page.goto(KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL, {
        waitUntil: 'commit',
        timeout,
      });
    } finally {
      await observePage(page);
    }
    if (
      !signedInVerified ||
      terminal ||
      stopping ||
      reviewPaused ||
      phase !== 'signed_in_read_only'
    ) {
      throw new Error('The guarded session could not be reverified.');
    }
    await ensureKemerBetAgentWindow(page);
  };

  return Object.freeze({
    done,
    verified,
    isSignedInVerified: () =>
      !terminal &&
      !stopping &&
      !reviewPaused &&
      signedInVerified &&
      phase === 'signed_in_read_only',
    async executeSingleLookup(playerId: string, observe?: LocalKemerBetLookupTiming) {
      const page = localPage;
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        operationInProgress ||
        !page
      ) {
        throw new LocalKemerBetSessionUnavailableError();
      }
      operationInProgress = true;
      try {
        await ensureKemerBetAgentWindow(page);
        const first = await executeSingleLocalKemerBetLookup(
          page,
          playerId,
          lookupAuthorization,
          observe,
        );
        if (first === 'found') return first;
        try {
          await resetVerifiedAgentPage(page);
          return await executeSingleLocalKemerBetLookup(
            page,
            playerId,
            lookupAuthorization,
            observe,
          );
        } catch {
          return 'review_required';
        }
      } finally {
        lookupAuthorization.clear();
        operationInProgress = false;
        notePlayerWorkCompleted();
      }
    },
    async executeExactFiveLookup(playerIds: ExactFivePlayerIds) {
      const page = localPage;
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        operationInProgress ||
        !page
      ) {
        throw new Error('The local KemerBet lookup session is unavailable.');
      }
      operationInProgress = true;
      try {
        await ensureKemerBetAgentWindow(page);
        return await executeExactFiveLocalKemerBetLookup(page, playerIds, lookupAuthorization);
      } finally {
        lookupAuthorization.clear();
        operationInProgress = false;
        notePlayerWorkCompleted();
      }
    },
    async executeExactOneUseDeposit(
      playerId: string,
      acquireFinalAction: () => Promise<LocalKemerBetFinalAction>,
    ) {
      const page = localPage;
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        operationInProgress ||
        !page
      ) {
        throw new Error('The local KemerBet execution session is unavailable.');
      }
      operationInProgress = true;
      try {
        await ensureKemerBetAgentWindow(page);
        return await executeExactOneUseLocalKemerBetDeposit(
          page,
          playerId,
          lookupAuthorization,
          depositAuthorization,
          acquireFinalAction,
        );
      } finally {
        lookupAuthorization.clear();
        depositAuthorization.clear();
        operationInProgress = false;
        notePlayerWorkCompleted();
      }
    },
    async executeRoutineOneUseDeposit(
      playerId: string,
      amountMinor: number,
      acquireFinalAction: () => Promise<LocalKemerBetRoutineFinalAction>,
    ) {
      const page = localPage;
      const refresh = guardedReload;
      const awaitingGuardedReload =
        page !== undefined && refresh?.page === page && phase === 'signed_in_read_only';
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        (!signedInVerified && !awaitingGuardedReload) ||
        operationInProgress ||
        !page
      ) {
        try {
          reportRoutinePreflight('session_unavailable');
        } catch {
          // A diagnostic callback cannot change the guarded execution result.
        }
        throw new Error('The local KemerBet execution session is unavailable.');
      }
      operationInProgress = true;
      try {
        const preflightDeadline = Date.now() + KEMERBET_ROUTINE_PREFLIGHT_BUDGET_MS;
        if (awaitingGuardedReload && refresh) {
          try {
            reportRoutinePreflight('guarded_reload_wait_started');
          } catch {
            // Diagnostics must not change a deposit outcome.
          }
          let timeout: NodeJS.Timeout | undefined;
          const verified = await Promise.race([
            refresh.ready.then(() => true),
            new Promise<false>((resolvePromise) => {
              timeout = setTimeout(
                () => resolvePromise(false),
                Math.min(KEMERBET_GUARDED_RELOAD_WAIT_MS, preflightDeadline - Date.now()),
              );
            }),
          ]).finally(() => {
            if (timeout) clearTimeout(timeout);
          });
          if (
            !verified ||
            terminal ||
            stopping ||
            reviewPaused ||
            !signedInVerified ||
            phase !== 'signed_in_read_only' ||
            Date.now() >= preflightDeadline ||
            classifyPageUrl(page.url()) !== 'authenticated_candidate'
          ) {
            try {
              reportRoutinePreflight('guarded_reload_wait_failed');
            } catch {
              // Diagnostics must not change a deposit outcome.
            }
            try {
              reportRoutinePreflight('session_unavailable');
            } catch {
              // Diagnostics must not change a deposit outcome.
            }
            throw new Error('The local KemerBet execution session is unavailable.');
          }
          try {
            reportRoutinePreflight('guarded_reload_reverified');
          } catch {
            // Diagnostics must not change a deposit outcome.
          }
        }
        await ensureKemerBetAgentWindow(page);
        let fenceRequested = false;
        const acquire = async () => {
          // An ambiguous fence request or later Transfer must never be replayed.
          // Check the visible Chrome window again immediately before fencing: the
          // Owner may have minimized it while the Player and amount were prepared.
          if (terminal || stopping || reviewPaused || !signedInVerified)
            throw new Error('The guarded session is unavailable.');
          await ensureKemerBetAgentWindow(page);
          if (Date.now() >= preflightDeadline)
            throw new Error('The guarded preflight deadline expired.');
          fenceRequested = true;
          return acquireFinalAction();
        };
        const prepareAndExecute = () =>
          executeRoutineOneUseLocalKemerBetDeposit(
            page,
            playerId,
            amountMinor,
            lookupAuthorization,
            depositAuthorization,
            acquire,
            reportRoutinePreflight,
            preflightDeadline,
          );
        let result: LocalKemerBetRoutineDepositDispatchOutcome;
        try {
          result = await prepareAndExecute();
        } catch (error) {
          if (
            isPreparedIntegrityMismatch(error) ||
            fenceRequested ||
            terminal ||
            stopping ||
            reviewPaused ||
            !signedInVerified ||
            phase !== 'signed_in_read_only' ||
            Date.now() >= preflightDeadline ||
            classifyPageUrl(page.url()) !== 'authenticated_candidate'
          )
            throw error;
          // A provider rerender can interrupt preparation without reaching the fence.
          // Retry only unfenced UI work in place first. If the same prepared page fails
          // again, reset and reverify the bound agent before one final preflight attempt.
          lookupAuthorization.clear();
          depositAuthorization.clear();
          try {
            reportRoutinePreflight('preflight_retry_in_place');
          } catch {
            // Diagnostics must not change a deposit outcome.
          }
          try {
            result = await prepareAndExecute();
          } catch (secondError) {
            if (
              isPreparedIntegrityMismatch(secondError) ||
              fenceRequested ||
              terminal ||
              stopping ||
              reviewPaused ||
              !signedInVerified ||
              phase !== 'signed_in_read_only' ||
              Date.now() >= preflightDeadline ||
              classifyPageUrl(page.url()) !== 'authenticated_candidate'
            )
              throw secondError;
            lookupAuthorization.clear();
            depositAuthorization.clear();
            await resetVerifiedAgentPage(page, preflightDeadline);
            try {
              reportRoutinePreflight('preflight_retry_after_reset');
            } catch {
              // Diagnostics must not change a deposit outcome.
            }
            result = await prepareAndExecute();
          }
        }
        if (result.outcome === 'submission_attempted') routineSuccessModalPending = true;
        return result;
      } finally {
        lookupAuthorization.clear();
        depositAuthorization.clear();
        // Hold the browser (including its idle refresh) until the durable result is known.
        if (!routineSuccessModalPending) {
          operationInProgress = false;
          notePlayerWorkCompleted();
        }
      }
    },
    async dismissSettledRoutineSuccess() {
      if (!routineSuccessModalPending) return;
      const page = localPage;
      if (terminal || stopping || reviewPaused || !page)
        throw new Error('The confirmed KemerBet result is unavailable.');
      try {
        if (classifyPageUrl(page.url()) === 'login') {
          await observePage(page);
          routineSuccessModalPending = false;
          return;
        }
        if (!signedInVerified) throw new Error('The confirmed KemerBet result is unavailable.');
        await ensureKemerBetAgentWindow(page);
        try {
          await dismissRoutineSuccessModal(page);
        } catch (error) {
          if (classifyPageUrl(page.url()) === 'login') {
            // The settled result is gone with the provider navigation. The queue
            // waits for a newly verified sign-in without claiming another credit.
            await observePage(page);
          } else {
            if (error instanceof LocalKemerBetDepositError) throw error;
            // A failed Close click is a UI failure after durable settlement. A
            // guarded page reset can recover without another Transfer or fence.
            await resetVerifiedAgentPage(page);
          }
        }
        routineSuccessModalPending = false;
      } finally {
        operationInProgress = false;
        notePlayerWorkCompleted();
      }
    },
    async resetAfterContainedRoutineDeposit() {
      const page = localPage;
      if (terminal || stopping || reviewPaused || operationInProgress || !page)
        throw new Error('The guarded KemerBet page cannot be reset.');
      if (classifyPageUrl(page.url()) === 'login') {
        await observePage(page);
        return;
      }
      if (!signedInVerified) throw new Error('The guarded KemerBet page is not verified.');
      // The broker has already isolated this one-use attempt. This navigation cannot
      // submit Transfer and removes a prepared form before the next Player is leased.
      await resetVerifiedAgentPage(page);
    },
    async scanRoutineDepositHistory(
      playerId: string,
      amountMinor: number,
      window: RoutineDepositHistoryWindow,
    ) {
      const page = localPage;
      if (
        !config.routineDepositsEnabled ||
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        operationInProgress ||
        !page
      )
        throw new Error('The local KemerBet history session is unavailable.');
      const authorization = routineHistoryReadAuthorization(playerId, window);
      operationInProgress = true;
      historyReadAuthorization = authorization;
      signedInVerified = false;
      identityVerificationEpoch += 1;
      disarmSignedInReload();
      report({ state: 'verifying_identity', transferDisabled: true, detailsRedacted: true });
      try {
        await ensureKemerBetAgentWindow(page);
        return await scanRoutineKemerBetHistory(page, playerId, amountMinor, window);
      } finally {
        historyReadAuthorization = undefined;
        try {
          if (!terminal && !stopping && !reviewPaused) {
            await page.goto(KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL, {
              waitUntil: 'commit',
              timeout: 15_000,
            });
            await observePage(page);
          }
        } finally {
          operationInProgress = false;
          notePlayerWorkCompleted();
        }
      }
    },
    async rehearseNoMoneyRoutinePreflight(playerId: string, amountMinor: number) {
      const page = localPage;
      if (
        terminal ||
        stopping ||
        reviewPaused ||
        !signedInVerified ||
        operationInProgress ||
        !page
      ) {
        try {
          reportRoutinePreflight('session_unavailable');
        } catch {
          // Diagnostics never determine whether a rehearsal can reach the provider.
        }
        throw new Error('The local KemerBet rehearsal session is unavailable.');
      }
      operationInProgress = true;
      try {
        await ensureKemerBetAgentWindow(page);
        await rehearseNoMoneyRoutineDepositPreflight(
          page,
          playerId,
          amountMinor,
          lookupAuthorization,
          reportRoutinePreflight,
        );
      } finally {
        lookupAuthorization.clear();
        depositAuthorization.clear();
        operationInProgress = false;
        notePlayerWorkCompleted();
      }
    },
    pauseForReview: () => {
      if (!config.routineDepositsEnabled || terminal || stopping || reviewPaused) return;
      // This launch cannot resume: even a later sign-in or provider refresh must not
      // re-arm a fenced attempt. The route guard remains attached to the visible page.
      reviewPaused = true;
      signedInVerified = false;
      settleGuardedReload();
      identityVerificationEpoch += 1;
      lookupAuthorization.clear();
      depositAuthorization.clear();
      disarmSignedInReload();
      disarmIdentityRetry();
      try {
        report({ state: 'review_paused', transferDisabled: true, detailsRedacted: true });
      } catch {
        // Reporting must not turn a disarmed review hold into another shutdown path.
      }
    },
    stop: () => finish('stopped'),
  });
}
