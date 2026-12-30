import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  PRODUCTION_COMPANION_EXECUTION_SIGNER_KEY_ID,
  PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI,
  PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI_SHA256,
  loadWindowsCompanionConfig,
  redactedWindowsCompanionConfig,
} from './config.js';
import {
  ensureCompanionDeviceEnrollment,
  loadCompanionDeviceSigningRuntime,
  type CompanionDeviceEnrollmentResult,
} from './device-enrollment.js';
import { loadWindowsCompanionExecutionHandoff } from './execution-activation-handoff.js';
import { selectGuardedExecutionDeadline } from './execution-deadline.js';
import {
  deliverCompanionExecutionLaunchProofAndAwaitPermit,
  deliverCompanionLaunchProof,
  deliverCompanionRoutineLaunchProofAndAwaitPermit,
  takeCompanionLaunchProofRequest,
} from './launch-proof-channel.js';
import { verifyWindowsCompanionInstallationTree } from './installation-tree.js';
import { readKemerBetSigninCredentials } from './kemerbet-signin-client.js';
import {
  startLocalKemerBetSession,
  type LocalKemerBetSessionEvent,
} from './local-kemerbet-session.js';
import type { LocalKemerBetRoutinePreflightStage } from './local-kemerbet-deposit.js';
import type { ProviderSessionDiagnosticEvent } from './provider-session-diagnostic.js';
import { createSessionDiagnosticJournal } from './session-diagnostic-journal.js';
import {
  runCompanionExecutionWorker,
  type CompanionExecutionWorkerEvent,
} from './execution-worker.js';
import {
  installGuardedPrePermitShutdown,
  type GuardedPrePermitShutdown,
} from './guarded-pre-permit-shutdown.js';
import {
  createCompanionPlayerValidationWorker,
  runCompanionLookupWorker,
  runCompanionPlayerValidationWorker,
  type CompanionLookupWorkerEvent,
  type CompanionPlayerValidationWorkerEvent,
  type CompanionPlayerValidationTimingEvent,
} from './lookup-worker.js';
import {
  createRoutineDepositHttpStore,
  type RoutineDepositHttpStoreDiagnostic,
} from './routine-deposit-http-store.js';
import { startRoutineDepositQueue } from './routine-deposit-runner.js';
import { runCompanionSessionStatusReporter } from './session-status-reporter.js';
import type { RoutineDepositWorkerResult } from './routine-deposit-worker.js';
import { shouldRunExactFiveLookup, shouldRunPlayerValidation } from './worker-mode.js';

function report(event: LocalKemerBetSessionEvent): void {
  const messages: Record<LocalKemerBetSessionEvent['state'], string> = {
    starting: 'Opening the protected local KemerBet browser…',
    login_required:
      'KemerBet sign-in is in progress. If it needs your help, use the Chrome window.',
    signed_in_candidate:
      'KemerBet agent page detected; account and session identity have not been verified. Financial requests remain blocked.',
    verifying_identity:
      'KemerBet agent page detected. Verifying the exact locally bound identity without uploading it…',
    signed_in_verified:
      'The exact locally bound KemerBet identity is verified. Financial actions remain disabled.',
    review_paused:
      'Automatic Deposits is paused for review. This Chrome window stays open, but no Player lookup or credit can run from this launch.',
    stopping: 'Stopping the local KemerBet browser…',
    stopped: 'The local KemerBet browser stopped.',
    failed: 'The local KemerBet browser could not continue. Financial requests remain blocked.',
  };
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'session_state_changed',
      state: event.state,
      reason: event.reason,
      detailsRedacted: true,
      transferDisabled: true,
    }),
  );
  console.info(messages[event.state]);
  if (event.reason === 'mutation_attempt_blocked' || event.reason === 'provider_request_failed') {
    console.info(
      'An unapproved or failed provider request was stopped. The local browser remains available.',
    );
  }
  if (
    event.reason === 'identity_confirmation_required' ||
    event.reason === 'identity_binding_unavailable' ||
    event.reason === 'identity_mismatch'
  ) {
    console.info(
      event.state === 'signed_in_candidate' && event.reason === 'identity_binding_unavailable'
        ? 'KemerBet account identity is unavailable. Automatic Deposits is paused while this Chrome window stays open and retries the bound account check.'
        : 'Local KemerBet identity verification failed closed. Reopen the reviewed companion and confirm the exact agent header locally.',
    );
  }
}

function reportProviderSessionDiagnostic(state: ProviderSessionDiagnosticEvent): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'provider_session_diagnostic',
      state,
      detailsRedacted: true,
      credentialsRedacted: true,
      moneyMoved: false,
    }),
  );
}

function reportRoutinePreflightDiagnostic(stage: LocalKemerBetRoutinePreflightStage): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'routine_deposit_preflight_diagnostic',
      stage,
      detailsRedacted: true,
      identifiersRedacted: true,
    }),
  );
}

function reportNoMoneyPreflightResult(status: 'completed' | 'failed'): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'routine_no_money_preflight_result',
      status,
      detailsRedacted: true,
      identifiersRedacted: true,
      moneyMoved: false,
    }),
  );
}

function reportEnrollment(result: CompanionDeviceEnrollmentResult | undefined): void {
  const state = result?.devicePaired
    ? 'paired'
    : result?.pairingRequired
      ? 'pairing_required'
      : 'failed';
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'device_pairing_state_changed',
      state,
      detailsRedacted: true,
      transferDisabled: true,
      moneyMoved: false,
    }),
  );
  if (state === 'paired') {
    console.info(
      result?.alreadyPaired
        ? 'The local companion device certificate is verified. Signed read-only lookup is ready.'
        : 'The local companion device is paired with a signed no-money certificate. Signed read-only lookup is ready.',
    );
  } else if (state === 'pairing_required') {
    console.info(
      'Device pairing is required. Create a one-use Windows companion package on the authenticated Owner page, then restart this companion and paste it into the local launcher.',
    );
  } else {
    console.info(
      'Device pairing failed closed. The KemerBet browser remains local and every financial request remains blocked.',
    );
  }
}

function reportLookup(event: CompanionLookupWorkerEvent): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'exact_five_lookup_state_changed',
      state: event.state,
      ...(event.foundCount === undefined ? {} : { foundCount: event.foundCount }),
      ...(event.reviewRequiredCount === undefined
        ? {}
        : { reviewRequiredCount: event.reviewRequiredCount }),
      detailsRedacted: true,
      identifiersRedacted: true,
      transferDisabled: true,
      moneyMoved: false,
    }),
  );
}

let lastPlayerValidationState: CompanionPlayerValidationWorkerEvent['state'] | undefined;
function reportPlayerValidation(event: CompanionPlayerValidationWorkerEvent): void {
  if (event.state === 'waiting_for_assignment' && lastPlayerValidationState === event.state) return;
  lastPlayerValidationState = event.state;
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'single_player_validation_state_changed',
      state: event.state,
      ...(event.outcome === undefined ? {} : { outcome: event.outcome }),
      detailsRedacted: true,
      identifiersRedacted: true,
      transferDisabled: true,
      moneyMoved: false,
    }),
  );
}

function reportPlayerValidationTiming(event: CompanionPlayerValidationTimingEvent): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'single_player_validation_stage_timing',
      stage: event.stage,
      elapsedMs: event.elapsedMs,
      detailsRedacted: true,
      identifiersRedacted: true,
      transferDisabled: true,
      moneyMoved: false,
    }),
  );
}

function reportExecution(event: CompanionExecutionWorkerEvent): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'one_use_execution_state_changed',
      state: event.state,
      amountMinorUnits: event.amountMinorUnits,
      currencyCode: event.currencyCode,
      moneyMovedLocally: event.moneyMovedLocally,
      detailsRedacted: true,
      identifiersRedacted: true,
    }),
  );
}

let lastRoutineDepositStatus: RoutineDepositWorkerResult['status'] | undefined;
function reportRoutineDeposit(result: RoutineDepositWorkerResult): void {
  if (result.status === 'idle' && lastRoutineDepositStatus === result.status) return;
  lastRoutineDepositStatus = result.status;
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'routine_deposit_state_changed',
      state: result.status,
      ...(result.status === 'paused' || result.status === 'contained'
        ? { reason: result.reason }
        : {}),
      detailsRedacted: true,
      identifiersRedacted: true,
    }),
  );
}

function reportRoutineDepositBrokerDiagnostic(event: RoutineDepositHttpStoreDiagnostic): void {
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'routine_deposit_broker_diagnostic',
      operation: event.operation,
      stage: event.stage,
      ...(event.httpStatus === undefined ? {} : { httpStatus: event.httpStatus }),
      ...(event.probeCount === undefined ? {} : { probeCount: event.probeCount }),
      ...(event.workPossibleCount === undefined
        ? {}
        : { workPossibleCount: event.workPossibleCount }),
      ...(event.fallbackCount === undefined ? {} : { fallbackCount: event.fallbackCount }),
      detailsRedacted: true,
      identifiersRedacted: true,
      credentialsRedacted: true,
    }),
  );
}

export async function runWindowsCompanion(): Promise<void> {
  const config = loadWindowsCompanionConfig();
  const sessionJournal = createSessionDiagnosticJournal({
    dataRoot: config.dataRoot,
    releaseSha: config.releaseSha,
  });
  sessionJournal.record({ category: 'process', state: 'started' });
  let latestLocalSessionState: LocalKemerBetSessionEvent['state'] = 'starting';
  const reportSession = (event: LocalKemerBetSessionEvent): void => {
    latestLocalSessionState = event.state;
    sessionJournal.record({ category: 'session', state: event.state, reason: event.reason });
    report(event);
  };
  const reportProvider = (state: ProviderSessionDiagnosticEvent): void => {
    sessionJournal.record({ category: 'provider', state });
    reportProviderSessionDiagnostic(state);
  };
  const reportPreflight = (stage: LocalKemerBetRoutinePreflightStage): void => {
    sessionJournal.record({ category: 'preflight', state: stage });
    reportRoutinePreflightDiagnostic(stage);
  };
  const launchProofRequest = takeCompanionLaunchProofRequest(
    process.env,
    config.executionV2Enabled || config.routineDepositsEnabled,
  );
  if (
    (config.executionV2Enabled || config.routineDepositsEnabled) &&
    (!process.connected || typeof process.send !== 'function')
  ) {
    throw new Error('A protected parent stop channel is required for guarded execution.');
  }
  console.info(
    JSON.stringify({
      component: 'fetanagent_windows_companion',
      event: 'starting',
      config: redactedWindowsCompanionConfig(config),
    }),
  );
  const pairingPackage = config.takePairingPackage();
  let session: Awaited<ReturnType<typeof startLocalKemerBetSession>>;
  try {
    session = await startLocalKemerBetSession(
      config,
      reportSession,
      reportProvider,
      reportPreflight,
      async () => {
        const accountId =
          config.routineExpectedPlatformAgentAccountId ??
          config.executionV2ExpectedPlatformAgentAccountId;
        if (!accountId) return undefined;
        try {
          const device = await loadCompanionDeviceSigningRuntime({ dataRoot: config.dataRoot });
          return await readKemerBetSigninCredentials(device, accountId);
        } catch {
          return undefined;
        }
      },
    );
  } catch (error) {
    sessionJournal.record({ category: 'process', state: 'exited' });
    await sessionJournal.flush();
    throw error;
  }
  const lookupAbort = new AbortController();
  void session.done.finally(() => lookupAbort.abort()).catch(() => undefined);
  const sessionStatusSource = {
    isSignedInVerified: () => session.isSignedInVerified(),
    state: () =>
      latestLocalSessionState === 'login_required' ||
      latestLocalSessionState === 'failed' ||
      latestLocalSessionState === 'stopped'
        ? ('sign_in_needed' as const)
        : latestLocalSessionState === 'review_paused'
          ? ('review_paused' as const)
          : ('checking' as const),
  };
  const sessionStatusAccountId =
    config.routineExpectedPlatformAgentAccountId ??
    config.executionV2ExpectedPlatformAgentAccountId;
  let sessionStatusReporterStarted = false;
  const startSessionStatusReporter = (
    device: Awaited<ReturnType<typeof loadCompanionDeviceSigningRuntime>>,
  ) => {
    if (sessionStatusReporterStarted || lookupAbort.signal.aborted || !sessionStatusAccountId)
      return;
    sessionStatusReporterStarted = true;
    void runCompanionSessionStatusReporter({
      device,
      source: sessionStatusSource,
      platformAgentAccountId: sessionStatusAccountId,
      signal: lookupAbort.signal,
    }).catch(() => undefined);
  };
  // An already paired Companion can report "sign-in needed" before its first
  // successful KemerBet login. This has no lookup or financial capability.
  void loadCompanionDeviceSigningRuntime({ dataRoot: config.dataRoot })
    .then(startSessionStatusReporter)
    .catch(() => undefined);
  let guardedShutdown: GuardedPrePermitShutdown | undefined;
  const enrollmentPromise = session.verified.then(async (verified) => {
    if (!verified) return;
    let stage: 'pairing' | 'device_runtime' | 'execution_handoff' | 'launch_proof' | 'workers' =
      'pairing';
    try {
      const enrollment = await ensureCompanionDeviceEnrollment({
        dataRoot: config.dataRoot,
        releaseSha: config.releaseSha,
        ...(pairingPackage === undefined ? {} : { pairingPackage }),
      });
      reportEnrollment(enrollment);
      if (!enrollment.devicePaired) return;
      stage = 'device_runtime';
      const baseDevice = await loadCompanionDeviceSigningRuntime({ dataRoot: config.dataRoot });
      startSessionStatusReporter(baseDevice);
      if (config.executionV2Enabled) stage = 'execution_handoff';
      const handoff = config.executionV2Enabled
        ? await loadWindowsCompanionExecutionHandoff(
            config.dataRoot,
            {
              certificateBodyDigest: baseDevice.certificate.bodyDigest,
              expectedAccountId: config.executionV2ExpectedPlatformAgentAccountId!,
              releaseSha: config.releaseSha,
            },
            resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
          )
        : undefined;
      let guardedDatabaseDeadlineMs: number | undefined;
      if (launchProofRequest) {
        stage = 'launch_proof';
        const installationRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
        const installationTreeSha256 = await readFile(
          resolve(installationRoot, 'INSTALLATION_TREE_SHA256'),
          'utf8',
        );
        await verifyWindowsCompanionInstallationTree(
          installationRoot,
          config.releaseSha,
          installationTreeSha256,
        );
        const processContext = {
          challenge: launchProofRequest.challenge,
          releaseSha: config.releaseSha,
          installationTreeSha256,
          processId: process.pid,
          startedAt: new Date(performance.timeOrigin).toISOString(),
          observedAt: new Date().toISOString(),
        };
        if (handoff) {
          const proof = baseDevice.createSignedExecutionLaunchProof({
            ...processContext,
            requestKey: handoff.requestKey,
            activationEpoch: handoff.activationEpoch,
            platformAgentAccountId: handoff.accountId,
            executionHandoffSha256: handoff.handoffSha256,
          });
          guardedDatabaseDeadlineMs = await deliverCompanionExecutionLaunchProofAndAwaitPermit(
            launchProofRequest,
            proof,
            lookupAbort.signal,
          );
          if (guardedShutdown?.requested()) throw new Error();
          guardedShutdown?.markPermitReceived();
        } else if (config.routineDepositsEnabled) {
          const proof = baseDevice.createSignedLaunchProof(processContext);
          await deliverCompanionRoutineLaunchProofAndAwaitPermit(
            launchProofRequest,
            proof,
            lookupAbort.signal,
          );
        } else {
          const proof = baseDevice.createSignedLaunchProof(processContext);
          await deliverCompanionLaunchProof(launchProofRequest, proof);
        }
      }
      const device = handoff
        ? await loadCompanionDeviceSigningRuntime({
            dataRoot: config.dataRoot,
            execution: {
              expectedPlatformAgentAccountId: handoff.accountId,
              trustedExecutionSignerKeyId: PRODUCTION_COMPANION_EXECUTION_SIGNER_KEY_ID,
              trustedExecutionSignerPublicKeySpki:
                PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI,
              trustedExecutionSignerPublicKeySpkiSha256:
                PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI_SHA256,
            },
          })
        : baseDevice;
      const executionDeadlineMs = handoff
        ? selectGuardedExecutionDeadline(handoff.expiresAtMs, guardedDatabaseDeadlineMs)
        : undefined;
      const remainingExecutionMs =
        executionDeadlineMs === undefined ? undefined : executionDeadlineMs - Date.now();
      if (handoff && (remainingExecutionMs === undefined || remainingExecutionMs <= 0)) {
        throw new Error('The guarded Windows companion execution deadline is unavailable.');
      }
      if (config.routineNoMoneyPreflight) {
        // This one-use mode starts no lookup or deposit queue. The session method only
        // prepares the UI and never requests a fence or clicks the transfer action.
        try {
          await session.rehearseNoMoneyRoutinePreflight(
            config.routineNoMoneyPreflight.playerId,
            config.routineNoMoneyPreflight.amountMinor,
          );
          reportNoMoneyPreflightResult('completed');
        } catch {
          reportNoMoneyPreflightResult('failed');
        }
        return;
      }
      const handoffExpiryTimer =
        remainingExecutionMs === undefined
          ? undefined
          : setTimeout(() => {
              lookupAbort.abort();
              void session.stop();
            }, remainingExecutionMs);
      stage = 'workers';
      let routineReviewHeld = false;
      try {
        const workers: Promise<void>[] = [];
        if (
          shouldRunExactFiveLookup(config.routineDepositsEnabled, config.playerValidationEnabled)
        ) {
          workers.push(
            runCompanionLookupWorker({
              dataRoot: config.dataRoot,
              device,
              session,
              signal: lookupAbort.signal,
              report: reportLookup,
            }),
          );
        }
        if (
          shouldRunPlayerValidation(
            config.routineDepositsEnabled,
            config.executionV2Enabled,
            config.playerValidationEnabled,
          )
        ) {
          workers.push(
            runCompanionPlayerValidationWorker({
              dataRoot: config.dataRoot,
              device,
              session,
              signal: lookupAbort.signal,
              report: reportPlayerValidation,
              reportTiming: reportPlayerValidationTiming,
              boundedIdleProbe: config.playerValidationIdleProbeV2Enabled,
            }),
          );
        }
        if (handoff) {
          workers.push(
            runCompanionExecutionWorker({
              dataRoot: config.dataRoot,
              device,
              expectedActivationEpoch: handoff.activationEpoch,
              handoffExpiresAtMs: executionDeadlineMs!,
              session,
              signal: lookupAbort.signal,
              report: reportExecution,
            }),
          );
        }
        if (config.routineDepositsEnabled) {
          const routinePlayerValidation = config.routinePlayerValidationEnabled
            ? await createCompanionPlayerValidationWorker({
                dataRoot: config.dataRoot,
                device,
                session,
                signal: lookupAbort.signal,
                report: reportPlayerValidation,
                reportTiming: reportPlayerValidationTiming,
                boundedIdleProbe: config.playerValidationIdleProbeV2Enabled,
              })
            : undefined;
          const queue = startRoutineDepositQueue({
            store: createRoutineDepositHttpStore({
              device,
              expectedPlatformAgentAccountId: config.routineExpectedPlatformAgentAccountId!,
              trustedExecutionSignerKeyId: PRODUCTION_COMPANION_EXECUTION_SIGNER_KEY_ID,
              trustedExecutionSignerPublicKeySpki:
                PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI,
              trustedExecutionSignerPublicKeySpkiSha256:
                PRODUCTION_COMPANION_EXECUTION_SIGNER_PUBLIC_KEY_SPKI_SHA256,
              signal: lookupAbort.signal,
              idleProbeEnabled: config.routineIdleProbeEnabled === true,
              reportDiagnostic: reportRoutineDepositBrokerDiagnostic,
            }),
            session,
            signal: lookupAbort.signal,
            report: reportRoutineDeposit,
            ...(routinePlayerValidation === undefined
              ? {}
              : { runReadOnlyIdleWorkOnce: () => routinePlayerValidation.runOnce() }),
          });
          workers.push(
            queue.done.then((result) => {
              if (result.status === 'paused') {
                routineReviewHeld = result.reason !== 'operator_stopped';
                lookupAbort.abort();
              }
            }),
          );
        }
        await Promise.all(workers);
      } finally {
        if (handoffExpiryTimer) clearTimeout(handoffExpiryTimer);
        if (handoff || config.routineDepositsEnabled) {
          lookupAbort.abort();
          // An integrity pause must not restart or disappear behind an automatic
          // browser close. A durably isolated credit uncertainty never reaches here.
          if (handoff) await session.stop();
          else if (routineReviewHeld) await session.done;
          else await session.stop();
        }
      }
    } catch {
      if (stage === 'pairing' || stage === 'device_runtime') {
        reportEnrollment(undefined);
      } else {
        console.info(
          JSON.stringify({
            component: 'fetanagent_windows_companion',
            event:
              stage === 'execution_handoff'
                ? 'execution_startup_failed_closed'
                : stage === 'launch_proof'
                  ? 'launch_proof_failed_closed'
                  : 'companion_worker_failed_closed',
            reason:
              stage === 'execution_handoff'
                ? 'signed_handoff_or_installation_unavailable'
                : stage === 'launch_proof'
                  ? 'local_launch_proof_unavailable'
                  : 'companion_worker_unavailable',
            detailsRedacted: true,
            ...(stage === 'execution_handoff' || stage === 'launch_proof'
              ? { moneyMoved: false }
              : {}),
          }),
        );
        if (config.executionV2Enabled || config.routineDepositsEnabled) await session.stop();
      }
    }
  });
  if (config.executionV2Enabled && launchProofRequest) {
    guardedShutdown = installGuardedPrePermitShutdown(
      process,
      launchProofRequest.challenge,
      () => lookupAbort.abort(),
      async () => {
        await session.stop();
        await session.done;
        await enrollmentPromise;
      },
    );
  }
  const onParentDisconnect = () => {
    if (!config.routineDepositsEnabled) return;
    sessionJournal.record({ category: 'process', state: 'parent_disconnected' });
    lookupAbort.abort();
    void session.stop();
  };
  process.once('disconnect', onParentDisconnect);
  if (config.routineDepositsEnabled && !process.connected) onParentDisconnect();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    sessionJournal.record({ category: 'process', state: 'stop_requested' });
    reportSession({ state: 'stopping', transferDisabled: true, detailsRedacted: true });
    void session.stop();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await session.done;
    lookupAbort.abort();
    await enrollmentPromise;
  } finally {
    lookupAbort.abort();
    guardedShutdown?.disarm();
    if (guardedShutdown && !guardedShutdown.requested() && process.connected) {
      try {
        process.disconnect();
      } catch {
        // The IPC parent may already have disconnected during natural shutdown.
      }
    }
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.off('disconnect', onParentDisconnect);
    sessionJournal.record({ category: 'process', state: 'exited' });
    await sessionJournal.flush();
  }
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  await runWindowsCompanion();
}
