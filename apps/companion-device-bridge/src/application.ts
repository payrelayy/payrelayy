import { createHash } from 'node:crypto';
import type { Server } from 'node:http';

import {
  AGENT_PLATFORM_COMPANION_LOOKUP_POLL_PATH,
  AGENT_PLATFORM_COMPANION_KEMERBET_SIGNIN_PATH,
  AGENT_PLATFORM_COMPANION_SESSION_STATUS_PATH,
  AGENT_PLATFORM_COMPANION_LOOKUP_RESULT_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH,
} from '@fetanagent/agent-platform-companion-contracts';
import {
  COMPANION_EXECUTION_AUTHORITY_PATH,
  COMPANION_EXECUTION_POLL_PATH,
  COMPANION_EXECUTION_RESULT_PATH,
  COMPANION_EXECUTION_STATUS_PATH,
  ROUTINE_DEPOSIT_COMMAND_PATH,
  ROUTINE_DEPOSIT_IDLE_PROBE_PATH,
} from '@fetanagent/agent-platform-companion-execution-contracts';

import type { CompanionDeviceBridgeConfig } from './config.js';
import {
  createCompanionExecutionHandler,
  createDormantCompanionExecutionHandler,
} from './execution-handler.js';
import { createCompanionLookupHandler } from './lookup-handler.js';
import { createKemerBetSigninHandler } from './kemerbet-signin-handler.js';
import { createCompanionSessionStatusHandler } from './session-status-handler.js';
import { createCompanionPairingHandler } from './pairing-handler.js';
import { createCompanionPlayerValidationHandler } from './player-validation-handler.js';
import {
  createDormantRoutineDepositHandler,
  createRoutineDepositHandler,
} from './routine-deposit-handler.js';
import {
  createDormantRoutineIdleProbeHandler,
  createRoutineIdleProbeHandler,
} from './routine-idle-probe-handler.js';
import {
  createCompanionDeviceBridgePostgresRuntime,
  createCompanionExecutionPostgresRuntime,
  type CompanionDeviceBridgePostgresRuntime,
} from './postgres-runtime.js';
import {
  createRoutineDepositPostgresRuntime,
  type RoutineDepositPostgresRuntime,
} from './routine-postgres-runtime.js';
import {
  COMPANION_DEVICE_BRIDGE_LISTEN_HOST,
  COMPANION_DEVICE_BRIDGE_LISTEN_PORT,
  createCompanionDeviceBridgeHttpServer,
  type CompanionDeviceBridgeHandler,
} from './server.js';

type EnabledConfig = Extract<CompanionDeviceBridgeConfig, { readonly enabled: true }>;

export interface CompanionDeviceBridgeServerRuntime {
  readonly server: Pick<Server, 'listening'>;
  listen(): Promise<void>;
  ready(): boolean;
  close(): Promise<void>;
}

export interface CompanionDeviceBridgeApplicationDependencies {
  readonly createPostgresRuntime?: (
    config: EnabledConfig['connection'],
    signerKeyId: string,
  ) => Promise<CompanionDeviceBridgePostgresRuntime>;
  readonly createExecutionPostgresRuntime?: (
    config: Extract<EnabledConfig['execution'], { readonly enabled: true }>['connection'],
    signerKeyId: string,
    executionSignerKeyId: string,
  ) => Promise<CompanionDeviceBridgePostgresRuntime>;
  readonly createRoutinePostgresRuntime?: (
    config: Extract<EnabledConfig['routine'], { readonly enabled: true }>['connection'],
    signerKeyId: string,
    executionSignerKeyId: string,
  ) => Promise<RoutineDepositPostgresRuntime>;
  readonly createServer?: (
    handler: CompanionDeviceBridgeHandler,
  ) => CompanionDeviceBridgeServerRuntime;
  readonly now?: () => string;
}

export interface CompanionDeviceBridgeApplication {
  ready(): Promise<boolean>;
  close(): Promise<void>;
}

export class CompanionDeviceBridgeApplicationError extends Error {
  constructor() {
    super('The companion device bridge application is unavailable.');
    this.name = 'CompanionDeviceBridgeApplicationError';
  }
}

async function closeRuntimes(
  server: CompanionDeviceBridgeServerRuntime | undefined,
  postgres: CompanionDeviceBridgePostgresRuntime | undefined,
  executionPostgres: CompanionDeviceBridgePostgresRuntime | undefined,
  routinePostgres: RoutineDepositPostgresRuntime | undefined,
): Promise<void> {
  let failed = false;
  try {
    await server?.close();
  } catch {
    failed = true;
  }
  try {
    await routinePostgres?.close();
  } catch {
    failed = true;
  }
  try {
    await executionPostgres?.close();
  } catch {
    failed = true;
  }
  try {
    await postgres?.close();
  } catch {
    failed = true;
  }
  if (failed) throw new CompanionDeviceBridgeApplicationError();
}

export async function startCompanionDeviceBridgeApplication(
  config: CompanionDeviceBridgeConfig,
  dependencies: CompanionDeviceBridgeApplicationDependencies = {},
): Promise<CompanionDeviceBridgeApplication> {
  if (!config.enabled) throw new CompanionDeviceBridgeApplicationError();
  const createPostgresRuntime =
    dependencies.createPostgresRuntime ?? createCompanionDeviceBridgePostgresRuntime;
  const createExecutionPostgresRuntime =
    dependencies.createExecutionPostgresRuntime ?? createCompanionExecutionPostgresRuntime;
  const createRoutinePostgresRuntime =
    dependencies.createRoutinePostgresRuntime ?? createRoutineDepositPostgresRuntime;
  const createServer =
    dependencies.createServer ??
    ((handler: CompanionDeviceBridgeHandler) =>
      createCompanionDeviceBridgeHttpServer(handler, {
        host: COMPANION_DEVICE_BRIDGE_LISTEN_HOST,
        port: COMPANION_DEVICE_BRIDGE_LISTEN_PORT,
      }));
  let postgres: CompanionDeviceBridgePostgresRuntime | undefined;
  let executionPostgres: CompanionDeviceBridgePostgresRuntime | undefined;
  let routinePostgres: RoutineDepositPostgresRuntime | undefined;
  let server: CompanionDeviceBridgeServerRuntime | undefined;
  try {
    postgres = await createPostgresRuntime(config.connection, config.signer.keyId);
    if (!(await postgres.ready())) throw new Error();
    if (config.execution.enabled) {
      executionPostgres = await createExecutionPostgresRuntime(
        config.execution.connection,
        config.signer.keyId,
        config.execution.signer.keyId,
      );
      if (!(await executionPostgres.ready())) throw new Error();
    }
    if (config.routine.enabled) {
      routinePostgres = await createRoutinePostgresRuntime(
        config.routine.connection,
        config.signer.keyId,
        config.routine.signer.keyId,
      );
      if (!(await routinePostgres.ready())) throw new Error();
    }
    const state = postgres.state;
    const pairingHandler = createCompanionPairingHandler({
      signer: config.signer,
      now: dependencies.now ?? (() => new Date().toISOString()),
      claimPairing: (request, assessedAt) => state.claimPairing(request, assessedAt),
      completePairing: (bodyDigest, certificate) => state.completePairing(bodyDigest, certificate),
      releasePairing: (bodyDigest) => state.releasePairing(bodyDigest),
    });
    const lookupHandler = createCompanionLookupHandler({
      signer: config.signer,
      now: dependencies.now ?? (() => new Date().toISOString()),
      claimAssignment: (certificate, request, replayIdentity, assessedAt) =>
        state.claimLookupAssignment(certificate, request, replayIdentity, assessedAt),
      completeAssignment: (bodyDigest, assignment) =>
        state.completeLookupAssignment(bodyDigest, assignment),
      releaseAssignment: (assignmentId) => state.releaseLookupAssignment(assignmentId),
      acceptResult: (
        certificate,
        request,
        httpReplayIdentity,
        assignment,
        result,
        resultReplayIdentity,
        assessedAt,
      ) =>
        state.acceptLookupResult(
          certificate,
          request,
          httpReplayIdentity,
          assignment,
          result,
          resultReplayIdentity,
          assessedAt,
        ),
    });
    const signinHandler = createKemerBetSigninHandler({
      signer: config.signer,
      now: dependencies.now ?? (() => new Date().toISOString()),
      database: postgres.database,
    });
    const sessionStatusHandler = createCompanionSessionStatusHandler({
      signer: config.signer,
      now: dependencies.now ?? (() => new Date().toISOString()),
      database: postgres.database,
    });
    // A signed Find result commits with its one-use Player selection/review
    // decision. The protected Companion scheduler remains default-off, and this
    // route has no Transfer or other financial authority.
    const playerValidationHandler = createCompanionPlayerValidationHandler({
      signer: config.signer,
      now: dependencies.now ?? (() => new Date().toISOString()),
      claimAssignment: (certificate, request, replayIdentity, assessedAt) =>
        state.claimPlayerValidationAssignment(certificate, request, replayIdentity, assessedAt),
      probeIdle: (certificate, request, replayIdentity, assessedAt) =>
        state.probePlayerValidationIdle(certificate, request, replayIdentity, assessedAt),
      completeAssignment: (bodyDigest, assignment) =>
        state.completePlayerValidationAssignment(bodyDigest, assignment),
      releaseAssignment: (assignmentId) => state.releasePlayerValidationAssignment(assignmentId),
      acceptResult: (
        certificate,
        request,
        httpReplayIdentity,
        assignment,
        result,
        resultReplayIdentity,
        assessedAt,
      ) =>
        state.acceptPlayerValidationResult(
          certificate,
          request,
          httpReplayIdentity,
          assignment,
          result,
          resultReplayIdentity,
          assessedAt,
        ),
    });
    const executionConfig = config.execution;
    const executionState = executionPostgres?.state;
    if (executionConfig.enabled && executionState === undefined) throw new Error();
    const executionHandler =
      executionConfig.enabled && executionState !== undefined
        ? createCompanionExecutionHandler({
            noMoneySigner: config.signer,
            executionSigner: executionConfig.signer,
            now: dependencies.now ?? (() => new Date().toISOString()),
            claimAssignment: (certificate, request, httpReplayIdentity, assessedAt) =>
              executionState.claimExecutionAssignment(
                certificate,
                request,
                httpReplayIdentity,
                assessedAt,
                Buffer.from(executionConfig.signer.publicKeySpkiDer).toString('base64url'),
                `sha256:${createHash('sha256')
                  .update(executionConfig.signer.publicKeySpkiDer)
                  .digest('hex')}`,
              ),
            completeAssignment: (
              enrollmentBodyDigest,
              enrollment,
              assignmentBodyDigest,
              assignment,
            ) =>
              executionState.completeExecutionAssignment(
                enrollmentBodyDigest,
                enrollment,
                assignmentBodyDigest,
                assignment,
              ),
            claimAuthority: (
              certificate,
              request,
              httpReplayIdentity,
              enrollment,
              assignment,
              requestNonceDigest,
              assessedAt,
            ) =>
              executionState.claimExecutionAuthority(
                certificate,
                request,
                httpReplayIdentity,
                enrollment,
                assignment,
                requestNonceDigest,
                assessedAt,
              ),
            completeAuthority: (authorityBodyDigest, authority) =>
              executionState.completeExecutionAuthority(authorityBodyDigest, authority),
            acceptResult: (
              certificate,
              request,
              httpReplayIdentity,
              enrollment,
              assignment,
              authority,
              result,
              assessedAt,
            ) =>
              executionState.acceptExecutionResult(
                certificate,
                request,
                httpReplayIdentity,
                enrollment,
                assignment,
                authority,
                result,
                assessedAt,
              ),
            claimStatus: (
              certificate,
              request,
              httpReplayIdentity,
              enrollment,
              assignment,
              authority,
              result,
              queryNonceDigest,
              assessedAt,
            ) =>
              executionState.claimExecutionStatus(
                certificate,
                request,
                httpReplayIdentity,
                enrollment,
                assignment,
                authority,
                result,
                queryNonceDigest,
                assessedAt,
              ),
            completeStatus: (statusBodyDigest, status) =>
              executionState.completeExecutionStatus(statusBodyDigest, status),
          })
        : createDormantCompanionExecutionHandler();
    const routineConfig = config.routine;
    const routineState = routinePostgres?.state;
    if (routineConfig.enabled && routineState === undefined) throw new Error();
    const routineHandler =
      routineConfig.enabled && routineState !== undefined
        ? createRoutineDepositHandler({
            noMoneySigner: config.signer,
            executionSigner: routineConfig.signer,
            now: () => new Date((dependencies.now ?? (() => new Date().toISOString()))()),
            executeCommand: (certificate, request, replayIdentity, command, assessedAt) =>
              routineState.executeRoutineDepositCommand(
                certificate,
                request,
                replayIdentity,
                command,
                assessedAt,
              ),
          })
        : createDormantRoutineDepositHandler();
    const idleProbeHandler =
      routineConfig.enabled && routineConfig.idleProbeEnabled === true && routineState !== undefined
        ? createRoutineIdleProbeHandler({
            noMoneySigner: config.signer,
            executionSigner: routineConfig.signer,
            now: () => new Date((dependencies.now ?? (() => new Date().toISOString()))()),
            probe: (certificate, request, replayIdentity, probe, assessedAt) =>
              routineState.probeRoutineDepositIdle(
                certificate,
                request,
                replayIdentity,
                probe,
                assessedAt,
              ),
          })
        : createDormantRoutineIdleProbeHandler();
    const handler: CompanionDeviceBridgeHandler = (request) =>
      request.path === AGENT_PLATFORM_COMPANION_SESSION_STATUS_PATH
        ? sessionStatusHandler(request)
        : request.path === AGENT_PLATFORM_COMPANION_KEMERBET_SIGNIN_PATH
          ? signinHandler(request)
          : request.path === AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH ||
              request.path === AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH ||
              request.path === AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH
            ? playerValidationHandler(request)
            : request.path === AGENT_PLATFORM_COMPANION_LOOKUP_POLL_PATH ||
                request.path === AGENT_PLATFORM_COMPANION_LOOKUP_RESULT_PATH
              ? lookupHandler(request)
              : request.path === COMPANION_EXECUTION_POLL_PATH ||
                  request.path === COMPANION_EXECUTION_AUTHORITY_PATH ||
                  request.path === COMPANION_EXECUTION_RESULT_PATH ||
                  request.path === COMPANION_EXECUTION_STATUS_PATH
                ? executionHandler(request)
                : request.path === ROUTINE_DEPOSIT_COMMAND_PATH
                  ? routineHandler(request)
                  : request.path === ROUTINE_DEPOSIT_IDLE_PROBE_PATH
                    ? idleProbeHandler(request)
                    : pairingHandler(request);
    server = createServer(handler);
    await server.listen();
    if (
      !server.ready() ||
      !server.server.listening ||
      !(await postgres.ready()) ||
      (executionPostgres !== undefined && !(await executionPostgres.ready())) ||
      (routinePostgres !== undefined && !(await routinePostgres.ready()))
    ) {
      throw new Error();
    }
  } catch {
    await closeRuntimes(server, postgres, executionPostgres, routinePostgres).catch(
      () => undefined,
    );
    throw new CompanionDeviceBridgeApplicationError();
  }

  const activeServer = server;
  const activePostgres = postgres;
  const activeExecutionPostgres = executionPostgres;
  const activeRoutinePostgres = routinePostgres;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    async ready() {
      if (closed || !activeServer.ready() || !activeServer.server.listening) return false;
      try {
        return (
          (await activePostgres.ready()) &&
          (activeExecutionPostgres === undefined || (await activeExecutionPostgres.ready())) &&
          (activeRoutinePostgres === undefined || (await activeRoutinePostgres.ready()))
        );
      } catch {
        return false;
      }
    },
    close() {
      closePromise ??= (async () => {
        closed = true;
        await closeRuntimes(
          activeServer,
          activePostgres,
          activeExecutionPostgres,
          activeRoutinePostgres,
        );
      })();
      return closePromise;
    },
  });
}
