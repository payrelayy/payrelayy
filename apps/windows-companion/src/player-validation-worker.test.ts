import { generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
  AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
  AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_ASSIGNMENT_TRANSCRIPT_VERSION,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH,
  AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_TRANSCRIPT_VERSION,
  AGENT_PLATFORM_COMPANION_PLAYER_IDLE_HINT_TRANSCRIPT_VERSION,
  AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
  AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
  AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
  canonicalKemerBetPlayerValidationAssignmentSignatureBytes,
  canonicalKemerBetPlayerValidationResultSignatureBytes,
  canonicalCompanionPlayerIdleHintSignatureBytes,
  decodeSignedCompanionPlayerIdleHint,
  decodeSignedKemerBetPlayerValidationAssignment,
  digestCompanionPlayerId,
  digestKemerBetPlayerValidationAssignmentBody,
  digestKemerBetPlayerValidationResultBody,
  digestCompanionPlayerIdleHintBody,
  encodeBoundedPlayerPollRequestId,
  verifySignedCompanionPlayerIdleHint,
  verifySignedKemerBetPlayerValidationAssignment,
  type CompanionNoMoneySafety,
  type CompanionPlayerIdleHintBody,
  type KemerBetPlayerValidationAssignmentBody,
  type KemerBetPlayerValidationResultBody,
  type SignedCompanionEnrollmentCertificate,
  type SignedCompanionHttpRequest,
  type SignedKemerBetPlayerValidationAssignment,
  type SignedKemerBetPlayerValidationResult,
  type SignedCompanionPlayerIdleHint,
} from '@fetanagent/agent-platform-companion-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CompanionDeviceSigningRuntime } from './device-enrollment.js';
import {
  createCompanionPlayerValidationWorker,
  runCompanionPlayerValidationWorker,
  type CompanionPlayerValidationWorkerEvent,
  type CompanionPlayerValidationTimingEvent,
} from './lookup-worker.js';
import { LocalKemerBetSessionUnavailableError } from './local-kemerbet-session.js';
import { LocalKemerBetWindowUnavailableError } from './local-kemerbet-window.js';
import type { WindowsCurrentUserDataProtector } from './windows-data-protection.js';

const roots: string[] = [];
const now = new Date('2026-10-16T12:00:30.000Z');
const playerId = '28379330';
const sha = (character: string): string => `sha256:${character.repeat(64)}`;
const safe: CompanionNoMoneySafety = Object.freeze({
  accountMutationAllowed: false,
  balanceMutationAllowed: false,
  providerMutationAllowed: false,
  paymentAllowed: false,
  depositAllowed: false,
  withdrawAllowed: false,
  transferAllowed: false,
  settlementAllowed: false,
  finalActionAllowed: false,
  financialActionAllowed: false,
  moneyMovementAllowed: false,
  transferDisabled: true,
  identifiersRedacted: true,
  moneyMoved: false,
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fetanagent-player-validation-worker-'));
  roots.push(root);
  return root;
}

function protector(): WindowsCurrentUserDataProtector {
  const prefix = Buffer.from('test-dpapi-player-validation:', 'utf8');
  return Object.freeze({
    protect: async (cleartext: Buffer) => Buffer.concat([prefix, cleartext]),
    unprotect: async (ciphertext: Buffer) => {
      if (!ciphertext.subarray(0, prefix.length).equals(prefix)) throw new Error();
      return Buffer.from(ciphertext.subarray(prefix.length));
    },
  });
}

function signature(privateKey: KeyObject, transcript: Uint8Array): string {
  return sign('sha256', transcript, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString(
    'base64url',
  );
}

function assignmentFixture(
  serverPrivateKey: KeyObject,
  assignmentId = 'player-validation-assignment-0001',
  selectedPlayerId = playerId,
): SignedKemerBetPlayerValidationAssignment {
  const body: KemerBetPlayerValidationAssignmentBody = Object.freeze({
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    assignmentId,
    validationRequestId: 'telegram-player-validation-request-0001',
    certificateId: 'device-certificate-0001',
    deviceId: 'windows-device-0001',
    deviceKeyId: 'windows-device-key-0001',
    platformCode: 'kemerbet',
    assignmentKind: 'single_telegram_player_validation',
    lookupMode: 'find_only',
    playerId: selectedPlayerId,
    currencyCode: 'ETB',
    leaseNonceDigest: sha('1'),
    oneUse: true,
    issuedAt: '2026-10-16T12:00:00.000Z',
    expiresAt: '2026-10-16T12:05:00.000Z',
    ...safe,
  });
  const bodyDigest = digestKemerBetPlayerValidationAssignmentBody(body);
  const transcript = canonicalKemerBetPlayerValidationAssignmentSignatureBytes(
    body,
    'server-signing-key-0001',
  );
  if (!bodyDigest || !transcript) throw new Error('invalid assignment fixture');
  return Object.freeze({
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    transcriptVersion: AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_ASSIGNMENT_TRANSCRIPT_VERSION,
    bodyDigestAlgorithm: AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
    bodyDigest,
    signatureAlgorithm: AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
    signatureEncoding: AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
    signerKeyId: 'server-signing-key-0001',
    body,
    signature: signature(serverPrivateKey, transcript),
  });
}

function resultFixture(
  assignment: SignedKemerBetPlayerValidationAssignment,
  devicePrivateKey: KeyObject,
  outcome: 'found' | 'review_required',
): SignedKemerBetPlayerValidationResult {
  const body: KemerBetPlayerValidationResultBody = Object.freeze({
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    resultId: 'player-validation-result-0001',
    assignmentId: assignment.body.assignmentId,
    assignmentBodyDigest: assignment.bodyDigest,
    validationRequestId: assignment.body.validationRequestId,
    certificateId: assignment.body.certificateId,
    deviceId: assignment.body.deviceId,
    deviceKeyId: assignment.body.deviceKeyId,
    platformCode: 'kemerbet',
    assignmentKind: 'single_telegram_player_validation',
    lookupMode: 'find_only',
    currencyCode: 'ETB',
    playerIdDigest: digestCompanionPlayerId(assignment.body.playerId)!,
    outcome,
    evidenceKind: outcome === 'found' ? 'exact_id_empty_etb_form' : 'inconclusive',
    observedAt: now.toISOString(),
    ...safe,
  });
  const bodyDigest = digestKemerBetPlayerValidationResultBody(body);
  const transcript = canonicalKemerBetPlayerValidationResultSignatureBytes(body);
  if (!bodyDigest || !transcript) throw new Error('invalid result fixture');
  return Object.freeze({
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    transcriptVersion: AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_TRANSCRIPT_VERSION,
    bodyDigestAlgorithm: AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
    bodyDigest,
    signatureAlgorithm: AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
    signatureEncoding: AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
    deviceKeyId: body.deviceKeyId,
    body,
    signature: signature(devicePrivateKey, transcript),
  });
}

function hintFixture(
  request: SignedCompanionHttpRequest,
  serverPrivateKey: KeyObject,
  state: 'idle' | 'work_possible',
  expiresAt = new Date(now.getTime() + 5_000).toISOString(),
  issuedAt = now.toISOString(),
): SignedCompanionPlayerIdleHint {
  const body: CompanionPlayerIdleHintBody = {
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    requestId: request.body.requestId,
    requestBodyDigest: request.bodyDigest,
    certificateId: request.body.certificateId,
    deviceId: request.body.deviceId,
    deviceKeyId: request.body.deviceKeyId,
    platformCode: 'kemerbet',
    state,
    issuedAt,
    expiresAt,
    ...safe,
  };
  const bodyDigest = digestCompanionPlayerIdleHintBody(body);
  const transcript = canonicalCompanionPlayerIdleHintSignatureBytes(
    body,
    'server-signing-key-0001',
  );
  if (!bodyDigest || !transcript) throw new Error('invalid idle hint fixture');
  return {
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    transcriptVersion: AGENT_PLATFORM_COMPANION_PLAYER_IDLE_HINT_TRANSCRIPT_VERSION,
    bodyDigestAlgorithm: AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
    bodyDigest,
    signatureAlgorithm: AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
    signatureEncoding: AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
    signerKeyId: 'server-signing-key-0001',
    body,
    signature: signature(serverPrivateKey, transcript),
  };
}

function runtimeFixture() {
  const server = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const assignment = assignmentFixture(server.privateKey);
  let requestCounter = 0;
  const verifyPlayerValidationExchange = vi.fn(
    (
      selected: SignedKemerBetPlayerValidationAssignment,
      result: SignedKemerBetPlayerValidationResult,
      assessedAt = now,
    ) => {
      const transcript = canonicalKemerBetPlayerValidationResultSignatureBytes(result.body);
      return Boolean(
        transcript &&
        assessedAt.getTime() >= Date.parse(selected.body.issuedAt) &&
        assessedAt.getTime() < Date.parse(selected.body.expiresAt) &&
        result.body.assignmentId === selected.body.assignmentId &&
        result.body.assignmentBodyDigest === selected.bodyDigest &&
        result.body.validationRequestId === selected.body.validationRequestId &&
        result.body.playerIdDigest === digestCompanionPlayerId(selected.body.playerId) &&
        verify(
          'sha256',
          transcript,
          { key: deviceKeys.publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(result.signature, 'base64url'),
        ),
      );
    },
  );
  const runtime: CompanionDeviceSigningRuntime = {
    sessionStatusEndpoint:
      'https://device.fetanagent.com/v1/companion/device/kemerbet-session:report',
    certificate: { bodyDigest: sha('c') } as SignedCompanionEnrollmentCertificate,
    pollEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH}`,
    resultEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH}`,
    playerValidationPollEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH}`,
    playerValidationResultEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH}`,
    createSignedLaunchProof: () => {
      throw new Error();
    },
    createSignedExecutionLaunchProof: () => {
      throw new Error();
    },
    createSignedHttpRequest: (path, contentDigest) =>
      ({
        body: {
          requestId:
            path === AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH
              ? encodeBoundedPlayerPollRequestId(
                  now.toISOString(),
                  Buffer.alloc(16, ++requestCounter),
                )
              : `v1-request-${++requestCounter}`,
          certificateId: 'device-certificate-0001',
          deviceId: 'windows-device-0001',
          deviceKeyId: 'windows-device-key-0001',
          canonicalPath: path,
          contentDigest,
        },
        bodyDigest: sha('d'),
      }) as SignedCompanionHttpRequest,
    decodeAndVerifyAssignment: () => undefined,
    verifyLookupExchange: () => false,
    createSignedLookupResult: () => {
      throw new Error();
    },
    decodeAndVerifyPlayerValidationAssignment: (candidate, assessedAt = now) => {
      const decoded = decodeSignedKemerBetPlayerValidationAssignment(candidate);
      return decoded &&
        assessedAt.getTime() >= Date.parse(decoded.body.issuedAt) &&
        assessedAt.getTime() < Date.parse(decoded.body.expiresAt) &&
        verifySignedKemerBetPlayerValidationAssignment(
          decoded,
          Buffer.from(server.publicKey.export({ format: 'der', type: 'spki' })),
        )
        ? decoded
        : undefined;
    },
    verifyPlayerIdleHint: (candidate, request, assessedAt = now) => {
      const hint = decodeSignedCompanionPlayerIdleHint(candidate);
      return hint &&
        hint.signerKeyId === 'server-signing-key-0001' &&
        hint.body.requestId === request.body.requestId &&
        hint.body.requestBodyDigest === request.bodyDigest &&
        hint.body.certificateId === request.body.certificateId &&
        hint.body.deviceId === request.body.deviceId &&
        hint.body.deviceKeyId === request.body.deviceKeyId &&
        assessedAt.getTime() < Date.parse(hint.body.expiresAt) &&
        verifySignedCompanionPlayerIdleHint(
          hint,
          Buffer.from(server.publicKey.export({ format: 'der', type: 'spki' })),
        )
        ? hint
        : undefined;
    },
    createSignedPlayerValidationResult: (selected, outcome) =>
      resultFixture(selected, deviceKeys.privateKey, outcome),
    verifyPlayerValidationExchange,
  };
  return { assignment, runtime, server, deviceKeys, verifyPlayerValidationExchange };
}

function jsonResponse(value: unknown, status = 200): Response {
  const encoded = JSON.stringify(value);
  return new Response(encoded, {
    status,
    headers: {
      'content-length': String(Buffer.byteLength(encoded)),
      'content-type': AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
    },
  });
}

function reporter(controller: AbortController) {
  const events: CompanionPlayerValidationWorkerEvent[] = [];
  return {
    events,
    report: (event: CompanionPlayerValidationWorkerEvent) => {
      events.push(event);
      if (
        event.state === 'result_accepted' ||
        event.state === 'waiting_for_assignment' ||
        event.state === 'temporarily_unavailable'
      )
        controller.abort();
    },
  };
}

async function seedProtected(
  root: string,
  fileName: string,
  kind: 'assignment' | 'result',
  value: unknown,
  selectedProtector: WindowsCurrentUserDataProtector,
): Promise<void> {
  const clear = Buffer.from(JSON.stringify({ ledgerVersion: 1, kind, value }), 'utf8');
  const protectedBytes = await selectedProtector.protect(clear);
  await mkdir(join(root, 'device'), { recursive: true });
  await writeFile(
    join(root, 'device', fileName),
    `${JSON.stringify({
      ledgerVersion: 1,
      protection: 'windows-dpapi-current-user',
      protectedPayloadBase64: protectedBytes.toString('base64'),
    })}\n`,
  );
  clear.fill(0);
  protectedBytes.fill(0);
}

describe('dormant Windows companion single-Player validation worker', () => {
  it('runs exactly one idle poll without using Find or starting a second loop', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const executeSingleLookup = vi.fn();
    const fetchImplementation = vi.fn(
      async (_input: string | URL | Request) => new Response(null, { status: 204 }),
    );
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: protector(),
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(executeSingleLookup).not.toHaveBeenCalled();
    expect(reports.events.map(({ state }) => state)).toEqual(['waiting_for_assignment']);
  });

  it('uses the fresh v1 poll when the v2 flag is set but its endpoint is absent', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const fetchImplementation = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(null, { status: 204 }),
    );
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup: vi.fn() },
      signal: controller.signal,
      report: reports.report,
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation).toHaveBeenCalledOnce();
    expect(fetchImplementation.mock.calls[0]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    const v1Request = JSON.parse(String(fetchImplementation.mock.calls[0]![1]?.body)) as {
      httpRequest: SignedCompanionHttpRequest;
    };
    expect(v1Request.httpRequest.body.requestId).not.toMatch(/^pv2_/u);
    expect(reports.events.map(({ state }) => state)).toEqual(['waiting_for_assignment']);
  });

  it('accepts only a signed, request-bound idle hint when explicitly enabled', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
        return new Response(null, { status: 204 });
      }
      const request = (
        JSON.parse(String(init?.body)) as { httpRequest: SignedCompanionHttpRequest }
      ).httpRequest;
      return jsonResponse({ hint: hintFixture(request, value.server.privateKey, 'idle') });
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: {
        ...value.runtime,
        playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      },
      session: { executeSingleLookup: vi.fn() },
      signal: controller.signal,
      report: (event) => reports.events.push(event),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation.mock.calls[0]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(fetchImplementation.mock.calls[1]![0]).toBe(
      `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
    );
  });

  it('keeps v1 direct through a brief empty poll between assignments', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const second = assignmentFixture(
      value.server.privateKey,
      'player-validation-assignment-0002',
      'NEW-PLAYER-2',
    );
    const controller = new AbortController();
    const endpoints: string[] = [];
    let polls = 0;
    const fetchImplementation = vi.fn(async (input: string | URL | Request) => {
      const endpoint = String(input);
      endpoints.push(endpoint);
      if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
        polls += 1;
        return polls === 2
          ? new Response(null, { status: 204 })
          : jsonResponse({ assignment: polls === 1 ? value.assignment : second });
      }
      if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH)) {
        return jsonResponse({ accepted: true, replayed: false }, 201);
      }
      throw new Error('unexpected idle probe during active assignments');
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: {
        ...value.runtime,
        playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      },
      session: { executeSingleLookup: vi.fn(async () => 'found' as const) },
      signal: controller.signal,
      report: vi.fn(),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('accepted');
    await expect(worker.runOnce()).resolves.toBe('idle');
    await expect(worker.runOnce()).resolves.toBe('accepted');
    expect(endpoints).toEqual([
      value.runtime.playerValidationPollEndpoint,
      value.runtime.playerValidationResultEndpoint,
      value.runtime.playerValidationPollEndpoint,
      value.runtime.playerValidationPollEndpoint,
      value.runtime.playerValidationResultEndpoint,
    ]);
  });

  it('uses a fresh v1 poll when the signed v2 hint reports possible work', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH)) {
        const request = (
          JSON.parse(String(init?.body)) as { httpRequest: SignedCompanionHttpRequest }
        ).httpRequest;
        return jsonResponse({
          hint: hintFixture(request, value.server.privateKey, 'work_possible'),
        });
      }
      return new Response(null, { status: 204 });
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: {
        ...value.runtime,
        playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      },
      session: { executeSingleLookup: vi.fn() },
      signal: controller.signal,
      report: (event) => reports.events.push(event),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation.mock.calls[0]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation).toHaveBeenCalledTimes(3);
    expect(fetchImplementation.mock.calls[2]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    const probeRequest = JSON.parse(String(fetchImplementation.mock.calls[1]![1]?.body)) as {
      httpRequest: SignedCompanionHttpRequest;
    };
    const v1Request = JSON.parse(String(fetchImplementation.mock.calls[2]![1]?.body)) as {
      httpRequest: SignedCompanionHttpRequest;
    };
    expect(v1Request.httpRequest.body.requestId).not.toBe(probeRequest.httpRequest.body.requestId);
  });

  it.each(['response_loss', 'work_possible'] as const)(
    'stays on v1 briefly after %s, then accepts new work without another probe',
    async (probeOutcome) => {
      const root = await temporaryRoot();
      const value = runtimeFixture();
      const controller = new AbortController();
      const endpoints: string[] = [];
      let polls = 0;
      const fetchImplementation = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = String(input);
          endpoints.push(endpoint);
          if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH)) {
            if (probeOutcome === 'response_loss') throw new Error('probe response lost');
            const request = (
              JSON.parse(String(init?.body)) as { httpRequest: SignedCompanionHttpRequest }
            ).httpRequest;
            return jsonResponse({
              hint: hintFixture(request, value.server.privateKey, 'work_possible'),
            });
          }
          if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
            polls += 1;
            return polls === 4
              ? jsonResponse({ assignment: value.assignment })
              : new Response(null, { status: 204 });
          }
          return jsonResponse({ accepted: true, replayed: false }, 201);
        },
      );
      const worker = await createCompanionPlayerValidationWorker({
        dataRoot: root,
        device: {
          ...value.runtime,
          playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
        },
        session: { executeSingleLookup: vi.fn(async () => 'found' as const) },
        signal: controller.signal,
        report: vi.fn(),
        fetch: fetchImplementation as unknown as typeof fetch,
        now: () => new Date(now),
        protector: protector(),
        boundedIdleProbe: true,
      });
      await expect(worker.runOnce()).resolves.toBe('idle');
      await expect(worker.runOnce()).resolves.toBe('idle');
      await expect(worker.runOnce()).resolves.toBe('idle');
      await expect(worker.runOnce()).resolves.toBe('accepted');
      expect(endpoints).toEqual([
        value.runtime.playerValidationPollEndpoint,
        `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
        value.runtime.playerValidationPollEndpoint,
        value.runtime.playerValidationPollEndpoint,
        value.runtime.playerValidationPollEndpoint,
        value.runtime.playerValidationResultEndpoint,
      ]);
    },
  );

  it('resumes signed idle probes after both quiet and fallback windows expire', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const endpoints: string[] = [];
    let monotonicMs = 1_000;
    let polls = 0;
    let probes = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => monotonicMs);
    try {
      const fetchImplementation = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = String(input);
          endpoints.push(endpoint);
          if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH)) {
            probes += 1;
            const request = (
              JSON.parse(String(init?.body)) as { httpRequest: SignedCompanionHttpRequest }
            ).httpRequest;
            return jsonResponse({
              hint: hintFixture(
                request,
                value.server.privateKey,
                probes === 1 ? 'work_possible' : 'idle',
              ),
            });
          }
          if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
            polls += 1;
            return polls === 1
              ? jsonResponse({ assignment: value.assignment })
              : new Response(null, { status: 204 });
          }
          return jsonResponse({ accepted: true, replayed: false }, 201);
        },
      );
      const worker = await createCompanionPlayerValidationWorker({
        dataRoot: root,
        device: {
          ...value.runtime,
          playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
        },
        session: { executeSingleLookup: vi.fn(async () => 'found' as const) },
        signal: controller.signal,
        report: vi.fn(),
        fetch: fetchImplementation as unknown as typeof fetch,
        now: () => new Date(now),
        protector: protector(),
        boundedIdleProbe: true,
      });
      await expect(worker.runOnce()).resolves.toBe('accepted');
      await expect(worker.runOnce()).resolves.toBe('idle');
      monotonicMs = 11_001;
      await expect(worker.runOnce()).resolves.toBe('idle');
      await expect(worker.runOnce()).resolves.toBe('idle');
      monotonicMs = 21_002;
      await expect(worker.runOnce()).resolves.toBe('idle');
      expect(probes).toBe(2);
      expect(endpoints).toEqual([
        value.runtime.playerValidationPollEndpoint,
        value.runtime.playerValidationResultEndpoint,
        value.runtime.playerValidationPollEndpoint,
        `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
        value.runtime.playerValidationPollEndpoint,
        value.runtime.playerValidationPollEndpoint,
        `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it('bounds a stalled idle probe before falling back to a fresh v1 poll', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const endpoints: string[] = [];
    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const endpoint = String(input);
      endpoints.push(endpoint);
      if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
        return new Response(null, { status: 204 });
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('idle probe timed out')), {
          once: true,
        });
      });
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: {
        ...value.runtime,
        playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      },
      session: { executeSingleLookup: vi.fn() },
      signal: controller.signal,
      report: vi.fn(),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    const started = performance.now();
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(performance.now() - started).toBeLessThan(5_000);
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(endpoints).toEqual([
      value.runtime.playerValidationPollEndpoint,
      `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      value.runtime.playerValidationPollEndpoint,
      value.runtime.playerValidationPollEndpoint,
    ]);
  }, 8_000);

  it.each([
    'unsigned_idle',
    'malformed_idle',
    'tampered_signature',
    'wrong_request',
    'expired_hint',
    'response_loss',
  ] as const)('falls back to v1 after %s', async (failure) => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const executeSingleLookup = vi.fn();
    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH)) {
        return new Response(null, { status: 204 });
      }
      if (failure === 'response_loss') throw new Error('probe response lost');
      if (failure === 'unsigned_idle') return new Response(null, { status: 204 });
      if (failure === 'malformed_idle') return jsonResponse({ state: 'idle' });
      const request = (
        JSON.parse(String(init?.body)) as {
          httpRequest: SignedCompanionHttpRequest;
        }
      ).httpRequest;
      const boundRequest =
        failure === 'wrong_request'
          ? ({
              ...request,
              body: {
                ...request.body,
                requestId: encodeBoundedPlayerPollRequestId(
                  now.toISOString(),
                  Buffer.alloc(16, 99),
                )!,
              },
            } as SignedCompanionHttpRequest)
          : request;
      const stale = new Date(now.getTime() - 6_000).toISOString();
      const hint = hintFixture(
        boundRequest,
        value.server.privateKey,
        'idle',
        failure === 'expired_hint' ? new Date(now.getTime() - 1_000).toISOString() : undefined,
        failure === 'expired_hint' ? stale : undefined,
      );
      return jsonResponse({
        hint:
          failure === 'tampered_signature'
            ? { ...hint, signature: Buffer.alloc(64).toString('base64url') }
            : hint,
      });
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: {
        ...value.runtime,
        playerValidationIdleProbeEndpoint: `https://device.fetanagent.com${AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_PATH}`,
      },
      session: { executeSingleLookup },
      signal: controller.signal,
      report: (event) => reports.events.push(event),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
      boundedIdleProbe: true,
    });
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation.mock.calls[0]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(fetchImplementation).toHaveBeenCalledTimes(3);
    expect(fetchImplementation.mock.calls[2]![0]).toBe(value.runtime.playerValidationPollEndpoint);
    const probeRequest = JSON.parse(String(fetchImplementation.mock.calls[1]![1]?.body)) as {
      httpRequest: SignedCompanionHttpRequest;
    };
    const v1Request = JSON.parse(String(fetchImplementation.mock.calls[2]![1]?.body)) as {
      httpRequest: SignedCompanionHttpRequest;
    };
    expect(v1Request.httpRequest.body.requestId).not.toBe(probeRequest.httpRequest.body.requestId);
    expect(executeSingleLookup).not.toHaveBeenCalled();
  });

  it('refuses a concurrent Find cycle even while its first poll is pending', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    let finishPoll!: (response: Response) => void;
    const fetchImplementation = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finishPoll = resolve;
        }),
    );
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup: vi.fn() },
      signal: controller.signal,
      report: vi.fn(),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
    });
    const first = worker.runOnce();
    await expect(worker.runOnce()).rejects.toThrow('failed closed');
    await vi.waitFor(() => expect(fetchImplementation).toHaveBeenCalledOnce());
    finishPoll(new Response(null, { status: 204 }));
    await expect(first).resolves.toBe('idle');
  });
  it('finds one exact Player, submits a bound signed result, and clears its ledger', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const timings: CompanionPlayerValidationTimingEvent[] = [];
    const executeSingleLookup = vi.fn(
      async (_id: string, observe?: (stage: 'provider_response', elapsedMs: number) => void) => {
        observe?.('provider_response', 12);
        return 'found' as const;
      },
    );
    const fetchImplementation = vi.fn(async (input: string | URL | Request) => {
      const endpoint = String(input);
      if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
        return jsonResponse({ assignment: value.assignment });
      }
      if (endpoint.endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH)) {
        return jsonResponse({ accepted: true, replayed: false }, 201);
      }
      throw new Error('unexpected endpoint');
    });
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      reportTiming: (event) => timings.push(event),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: protector(),
    });
    expect(executeSingleLookup).toHaveBeenCalledOnce();
    expect(executeSingleLookup).toHaveBeenCalledWith(playerId, expect.any(Function));
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(reports.events.map(({ state }) => state)).toEqual([
      'assignment_verified',
      'lookup_completed',
      'result_accepted',
    ]);
    expect(reports.events[1]?.outcome).toBe('found');
    expect(JSON.stringify(reports.events)).not.toContain(playerId);
    expect(timings.map((event) => event.stage)).toEqual([
      'assignment_poll',
      'provider_response',
      'result_submit',
    ]);
    expect(JSON.stringify(timings)).not.toContain(playerId);
    expect(await readdir(join(root, 'device'))).toEqual([]);
  });

  it('discards a superseded result and checks the replacement on the next cycle', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const replacement = assignmentFixture(
      value.server.privateKey,
      'player-validation-assignment-0002',
      'NEW-PLAYER-2',
    );
    const controller = new AbortController();
    const events: CompanionPlayerValidationWorkerEvent[] = [];
    const executeSingleLookup = vi.fn(async (_id: string) => 'review_required' as const);
    let polls = 0;
    let submissions = 0;
    const fetchImplementation = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)) {
        polls += 1;
        return jsonResponse({ assignment: polls === 1 ? value.assignment : replacement });
      }
      submissions += 1;
      return submissions === 1
        ? jsonResponse(
            {
              code: 'assignment_superseded',
              assignmentId: value.assignment.body.assignmentId,
              assignmentBodyDigest: value.assignment.bodyDigest,
            },
            409,
          )
        : jsonResponse({ accepted: true, replayed: false }, 201);
    });
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: (event) => events.push(event),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
    });
    await expect(worker.runOnce()).resolves.toBe('superseded');
    expect(await readdir(join(root, 'device'))).toEqual([]);
    await expect(worker.runOnce()).resolves.toBe('accepted');
    expect(executeSingleLookup.mock.calls.map(([id]) => id)).toEqual([playerId, 'NEW-PLAYER-2']);
    expect(events.map((event) => event.state)).toContain('assignment_superseded');
    expect(polls).toBe(2);
    expect(submissions).toBe(2);
    expect(await readdir(join(root, 'device'))).toEqual([]);
  });

  it('retains an old result when a cancellation response is not bound to it', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const executeSingleLookup = vi.fn(async () => 'review_required' as const);
    const fetchImplementation = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)
        ? jsonResponse({ assignment: value.assignment })
        : jsonResponse(
            {
              code: 'assignment_superseded',
              assignmentId: 'other-assignment',
              assignmentBodyDigest: value.assignment.bodyDigest,
            },
            409,
          ),
    );
    const worker = await createCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: vi.fn(),
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      protector: protector(),
    });
    await expect(worker.runOnce()).resolves.toBe('temporarily_unavailable');
    expect(await readdir(join(root, 'device'))).toEqual([
      'player-validation.assignment.secure.json',
      'player-validation.result.secure.json',
      'player-validation.started.json',
    ]);
    await expect(worker.runOnce()).resolves.toBe('temporarily_unavailable');
    expect(executeSingleLookup).toHaveBeenCalledOnce();
  });

  it('treats an empty poll as no work and never opens the local Find UI', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const executeSingleLookup = vi.fn();
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      fetch: vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: protector(),
    });
    expect(executeSingleLookup).not.toHaveBeenCalled();
    expect(reports.events.map(({ state }) => state)).toEqual(['waiting_for_assignment']);
  });

  it('does not repeat Find after an interrupted attempt and submits review_required', async () => {
    const root = await temporaryRoot();
    const selectedProtector = protector();
    const value = runtimeFixture();
    await seedProtected(
      root,
      'player-validation.assignment.secure.json',
      'assignment',
      value.assignment,
      selectedProtector,
    );
    await writeFile(
      join(root, 'device', 'player-validation.started.json'),
      `${JSON.stringify({ ledgerVersion: 1, assignmentBodyDigest: value.assignment.bodyDigest })}\n`,
    );
    const controller = new AbortController();
    const reports = reporter(controller);
    const executeSingleLookup = vi.fn();
    const fetchImplementation = vi.fn(async () =>
      jsonResponse({ accepted: true, replayed: false }, 201),
    );
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: selectedProtector,
    });
    expect(executeSingleLookup).not.toHaveBeenCalled();
    expect(reports.events.map(({ outcome }) => outcome)).toEqual([
      'review_required',
      'review_required',
    ]);
    expect(await readdir(join(root, 'device'))).toEqual([]);
  });

  it('treats a failed or busy local session as inconclusive, never found', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const controller = new AbortController();
    const reports = reporter(controller);
    const executeSingleLookup = vi.fn(async () => {
      throw new Error('busy');
    });
    const fetchImplementation = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)
        ? jsonResponse({ assignment: value.assignment })
        : jsonResponse({ accepted: true, replayed: false }, 201),
    );
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: protector(),
    });
    expect(reports.events[1]?.outcome).toBe('review_required');
    expect(reports.events[2]?.outcome).toBe('review_required');
  });

  it.each([new LocalKemerBetSessionUnavailableError(), new LocalKemerBetWindowUnavailableError()])(
    'keeps the signed assignment pending when Find could not start: %s',
    async (error) => {
      const root = await temporaryRoot();
      const value = runtimeFixture();
      const controller = new AbortController();
      const selectedProtector = protector();
      const executeSingleLookup = vi
        .fn()
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce('found');
      const fetchImplementation = vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)
          ? jsonResponse({ assignment: value.assignment })
          : jsonResponse({ accepted: true, replayed: false }, 201),
      );
      const events: CompanionPlayerValidationWorkerEvent[] = [];
      const worker = await createCompanionPlayerValidationWorker({
        dataRoot: root,
        device: value.runtime,
        session: { executeSingleLookup },
        signal: controller.signal,
        report: (event) => events.push(event),
        fetch: fetchImplementation as unknown as typeof fetch,
        now: () => new Date(now),
        protector: selectedProtector,
      });

      await expect(worker.runOnce()).resolves.toBe('temporarily_unavailable');
      expect(await readdir(join(root, 'device'))).toEqual([
        'player-validation.assignment.secure.json',
      ]);
      expect(fetchImplementation).toHaveBeenCalledOnce();
      await expect(worker.runOnce()).resolves.toBe('accepted');
      expect(executeSingleLookup).toHaveBeenCalledTimes(2);
      expect(events.at(-2)?.outcome).toBe('found');
      expect(await readdir(join(root, 'device'))).toEqual([]);
    },
  );

  it('replays a protected signed result after a transport failure without repeating Find', async () => {
    const root = await temporaryRoot();
    const value = runtimeFixture();
    const selectedProtector = protector();
    const executeSingleLookup = vi.fn(async () => 'found' as const);
    const firstController = new AbortController();
    const firstReports = reporter(firstController);
    const firstFetch = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith(AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_POLL_PATH)
        ? jsonResponse({ assignment: value.assignment })
        : jsonResponse({ code: 'temporarily_unavailable' }, 503),
    );
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: firstController.signal,
      report: firstReports.report,
      fetch: firstFetch as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: selectedProtector,
    });
    expect(executeSingleLookup).toHaveBeenCalledOnce();
    expect(firstReports.events.at(-1)?.state).toBe('temporarily_unavailable');

    const secondController = new AbortController();
    const secondReports = reporter(secondController);
    const retryFetch = vi.fn(async (_input: string | URL | Request) =>
      jsonResponse({ accepted: true, replayed: false }, 201),
    );
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: secondController.signal,
      report: secondReports.report,
      fetch: retryFetch as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: selectedProtector,
    });
    expect(executeSingleLookup).toHaveBeenCalledOnce();
    expect(retryFetch).toHaveBeenCalledOnce();
    expect(String(retryFetch.mock.calls[0]?.[0])).toContain(
      AGENT_PLATFORM_COMPANION_PLAYER_VALIDATION_RESULT_PATH,
    );
    expect(secondReports.events.map(({ state }) => state)).toEqual(['result_accepted']);
    expect(await readdir(join(root, 'device'))).toEqual([]);
  });

  it('refuses a protected result for another assignment before a network retry', async () => {
    const root = await temporaryRoot();
    const selectedProtector = protector();
    const value = runtimeFixture();
    const otherAssignment = assignmentFixture(
      value.server.privateKey,
      'player-validation-assignment-0002',
    );
    const mismatchedResult = resultFixture(otherAssignment, value.deviceKeys.privateKey, 'found');
    await seedProtected(
      root,
      'player-validation.assignment.secure.json',
      'assignment',
      value.assignment,
      selectedProtector,
    );
    await seedProtected(
      root,
      'player-validation.result.secure.json',
      'result',
      mismatchedResult,
      selectedProtector,
    );
    const controller = new AbortController();
    const reports = reporter(controller);
    const fetchImplementation = vi.fn();
    const executeSingleLookup = vi.fn();
    await runCompanionPlayerValidationWorker({
      dataRoot: root,
      device: value.runtime,
      session: { executeSingleLookup },
      signal: controller.signal,
      report: reports.report,
      fetch: fetchImplementation as unknown as typeof fetch,
      now: () => new Date(now),
      pollIntervalMs: 100,
      protector: selectedProtector,
    });
    expect(value.verifyPlayerValidationExchange).toHaveBeenCalledWith(
      value.assignment,
      mismatchedResult,
      now,
    );
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(executeSingleLookup).not.toHaveBeenCalled();
    expect(reports.events.map(({ state }) => state)).toEqual(['temporarily_unavailable']);
  });
});
