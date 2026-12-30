import { createHash, generateKeyPairSync, sign } from 'node:crypto';

import { AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE } from '@fetanagent/agent-platform-companion-contracts';
import {
  ROUTINE_DEPOSIT_CONTRACT_VERSION,
  ROUTINE_DEPOSIT_DIGEST_ALGORITHM,
  ROUTINE_DEPOSIT_PROTOCOL_MODE,
  ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
  ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
  ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
  ROUTINE_DEPOSIT_RESPONSE_TRANSCRIPT,
  canonicalRoutineDepositIdleProbeResponseSignatureBytes,
  ROUTINE_DEPOSIT_SIGNATURE_ALGORITHM,
  ROUTINE_DEPOSIT_SIGNATURE_ENCODING,
  canonicalRoutineDepositResponseSignatureBytes,
  decodeRoutineDepositResponseBody,
  digestRoutineDepositCommand,
  digestRoutineDepositIdleProbe,
  digestRoutineDepositIdleProbeResponseBody,
  digestRoutineDepositResponseBody,
  type RoutineDepositCommand,
  type RoutineDepositResponseResult,
} from '@fetanagent/agent-platform-companion-execution-contracts';
import { describe, expect, it, vi } from 'vitest';

import type { CompanionDeviceSigningRuntime } from './device-enrollment.js';
import {
  RoutineDepositHttpStoreUnavailableError,
  createRoutineDepositHttpStore,
  type RoutineDepositHttpStoreDiagnostic,
} from './routine-deposit-http-store.js';
import type { RoutineDepositLease } from './routine-deposit-worker.js';

const accountId = 'b7cf4f59-4d2f-4e1a-9148-0d07d2d04810';
const workerInstanceId = 'a2870310-8f08-487c-b1c0-e7dd467ad1dd';
const signerKeyId = 'routine-execution-key-0001';
const serverIssuedAt = '2026-10-05T12:00:10.000Z';
const historyWindow = {
  from: '2026-10-05T12:00:00.000000Z',
  until: '2026-10-05T12:00:01.000000Z',
} as const;
const leaseBinding = {
  jobId: '11111111-1111-4111-8111-111111111111',
  intentId: '22222222-2222-4222-8222-222222222222',
  attemptId: '33333333-3333-4333-8333-333333333333',
  paymentClaimId: '44444444-4444-4444-8444-444444444444',
  platformAgentAccountId: accountId,
  playerId: '12345678',
  amountMinor: 10000,
  currencyCode: 'ETB',
} as unknown as RoutineDepositLease;

const fullLease: RoutineDepositLease = {
  ...leaseBinding,
  policy: {
    mode: 'routine_production',
    status: 'active',
    version: 1,
    provider: 'telebirr',
    platformCode: 'kemerbet',
    currencyCode: 'ETB',
    minimumAmountMinor: 10000,
    maximumAmountMinor: 2500000,
    playerScope: 'all_active_deposit_eligible',
    playerOwnershipRequired: false,
    dailyQuotaMinor: null,
    successfulDepositQuota: null,
    maxConcurrentDeposits: 1,
    amountSource: 'official_receipt_settled_amount',
  },
  phase: 'execute',
  paymentVerified: true,
  playerActive: true,
  playerDepositEligible: true,
  attemptNumber: 1,
  finalActionFenced: false,
};

function fixture(
  tamperSignature = false,
  returnLease = false,
  probeMode: 'off' | 'idle' | 'stale' | 'work_possible' | 'lost' | 'invalid' | 'revoked' = 'off',
) {
  const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signerSpki = Buffer.from(signer.publicKey.export({ format: 'der', type: 'spki' }));
  const operations: string[] = [];
  const diagnostics: RoutineDepositHttpStoreDiagnostic[] = [];
  let currentProbeMode = probeMode;
  let leaseAvailable = returnLease;
  const createSignedHttpRequest = vi.fn((path: string, contentDigest: string, issuedAt?: Date) => ({
    synthetic: true,
    body: { issuedAt: issuedAt?.toISOString(), canonicalPath: path, contentDigest },
  }));
  const device = {
    certificate: { synthetic: true },
    createSignedHttpRequest,
  } as unknown as CompanionDeviceSigningRuntime;
  const fetchImplementation = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body)) as {
      command?: RoutineDepositCommand;
      probe?: {
        requestId: string;
        workerInstanceId: string;
        expectedPlatformAgentAccountId: string;
      };
      httpRequest?: { body?: { issuedAt?: string } };
    };
    if (parsed.probe) {
      operations.push('idle_probe');
      if (currentProbeMode === 'lost') throw new Error('lost probe response');
      if (currentProbeMode === 'revoked') return new Response('{}', { status: 401 });
      const issuedAt = parsed.httpRequest?.body?.issuedAt;
      if (!issuedAt) throw new Error('Missing test issuance time.');
      const probe = {
        contractVersion: 2,
        protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
        capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
        ...parsed.probe,
      } as const;
      const body = {
        contractVersion: 2,
        protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
        capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
        requestId: probe.requestId,
        requestContentDigest: digestRoutineDepositIdleProbe(probe, issuedAt)!,
        serverIssuedAt: new Date(
          Date.now() - (currentProbeMode === 'stale' ? 11_000 : 0),
        ).toISOString(),
        result:
          currentProbeMode === 'idle' || currentProbeMode === 'stale' ? 'idle' : 'work_possible',
      } as const;
      const transcript = canonicalRoutineDepositIdleProbeResponseSignatureBytes(body)!;
      const signature = sign('sha256', transcript, {
        key: signer.privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      if (currentProbeMode === 'invalid') signature[0] = signature[0]! ^ 1;
      const response = {
        contractVersion: 2,
        protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
        transcriptVersion: ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
        bodyDigest: digestRoutineDepositIdleProbeResponseBody(body),
        signatureAlgorithm: 'ecdsa-p256-sha256',
        signatureEncoding: 'ieee-p1363-base64url',
        signerKeyId,
        body,
        signature: signature.toString('base64url'),
      };
      return new Response(JSON.stringify({ response }), {
        status: 200,
        headers: {
          'content-type': AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
          date: new Date(Date.now() - (currentProbeMode === 'stale' ? 11_000 : 0)).toUTCString(),
        },
      });
    }
    if (!parsed.command) throw new Error('Missing test command.');
    const command = parsed.command;
    operations.push(command.operation);
    const result: RoutineDepositResponseResult =
      command.operation === 'lease' && leaseAvailable
        ? fullLease
        : command.operation === 'fence'
          ? {
              ...command.binding,
              firstFenceAcquired: true,
              issuedAtMs: Date.parse(serverIssuedAt),
              validUntilMs: Date.parse(serverIssuedAt) + 5_000,
            }
          : command.operation === 'record_dispatch' ||
              command.operation === 'confirm_modal' ||
              command.operation === 'complete'
            ? command.binding
            : command.operation === 'reconcile'
              ? { outcome: 'pending', historyWindow }
              : null;
    const body = decodeRoutineDepositResponseBody({
      contractVersion: ROUTINE_DEPOSIT_CONTRACT_VERSION,
      protocolMode: ROUTINE_DEPOSIT_PROTOCOL_MODE,
      capability: command.capability,
      requestId: command.requestId,
      operation: command.operation,
      requestContentDigest: digestRoutineDepositCommand(command),
      serverIssuedAt,
      result,
    });
    if (!body) throw new Error('Invalid test response body.');
    const transcript = canonicalRoutineDepositResponseSignatureBytes(body)!;
    const signature = sign('sha256', transcript, {
      key: signer.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    if (tamperSignature) signature[0] = signature[0]! ^ 1;
    const response = {
      contractVersion: ROUTINE_DEPOSIT_CONTRACT_VERSION,
      protocolMode: ROUTINE_DEPOSIT_PROTOCOL_MODE,
      transcriptVersion: ROUTINE_DEPOSIT_RESPONSE_TRANSCRIPT,
      bodyDigestAlgorithm: ROUTINE_DEPOSIT_DIGEST_ALGORITHM,
      bodyDigest: digestRoutineDepositResponseBody(body),
      signatureAlgorithm: ROUTINE_DEPOSIT_SIGNATURE_ALGORITHM,
      signatureEncoding: ROUTINE_DEPOSIT_SIGNATURE_ENCODING,
      signerKeyId,
      body,
      signature: signature.toString('base64url'),
    };
    return new Response(JSON.stringify({ response }), {
      status: 200,
      headers: {
        'content-type': AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
        date: 'Mon, 05 Oct 2026 12:00:10 GMT',
      },
    });
  });
  const abort = new AbortController();
  const store = createRoutineDepositHttpStore({
    device,
    expectedPlatformAgentAccountId: accountId,
    trustedExecutionSignerKeyId: signerKeyId,
    trustedExecutionSignerPublicKeySpki: signerSpki.toString('base64url'),
    trustedExecutionSignerPublicKeySpkiSha256: `sha256:${createHash('sha256')
      .update(signerSpki)
      .digest('hex')}`,
    signal: abort.signal,
    idleProbeEnabled: probeMode !== 'off',
    workerInstanceId,
    fetch: fetchImplementation as unknown as typeof fetch,
    reportDiagnostic: (event) => diagnostics.push(event),
  });
  return {
    abort,
    createSignedHttpRequest,
    diagnostics,
    fetchImplementation,
    operations,
    store,
    setLeaseAvailable(value: boolean) {
      leaseAvailable = value;
    },
    setProbeMode(value: typeof probeMode) {
      currentProbeMode = value;
    },
  };
}

describe('routine deposit HTTP store', () => {
  it('enters verified idle probing only after a signed empty v1 lease', async () => {
    const selected = fixture(false, false, 'idle');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    expect(selected.operations).toEqual(['lease', 'idle_probe', 'idle_probe']);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledTimes(3);
    expect(selected.createSignedHttpRequest.mock.calls[1]?.[0]).toBe(
      '/v3/companion/device/routine-deposits:idle-probe',
    );
  });

  it('keeps v1 through brief empty gaps between credits and probes after sustained idle', async () => {
    const selected = fixture(false, true, 'idle');
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    selected.setLeaseAvailable(false);
    // Eight empty polls at the default 500 ms interval model roughly four
    // seconds between jobs, close to an evenly spaced 20k-per-day stream.
    for (let index = 0; index < 8; index += 1) {
      await expect(selected.store.leaseNext()).resolves.toBeNull();
    }
    selected.setLeaseAvailable(true);
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    expect(selected.operations).toEqual(Array(10).fill('lease'));
    selected.setLeaseAvailable(false);
    for (let index = 0; index < 10; index += 1) {
      await expect(selected.store.leaseNext()).resolves.toBeNull();
    }
    expect(selected.operations).toEqual(Array(20).fill('lease'));
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    expect(selected.operations.at(-1)).toBe('idle_probe');
    selected.setProbeMode('work_possible');
    selected.setLeaseAvailable(true);
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    expect(selected.operations.slice(-3)).toEqual(['idle_probe', 'lease', 'lease']);
  });

  it('does not arm idle probing after an unverified v1 result', async () => {
    const selected = fixture(true, false, 'idle');
    await expect(selected.store.leaseNext()).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    await expect(selected.store.leaseNext()).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.operations).toEqual(['lease', 'lease']);
  });

  it('does not accept a delayed idle hint after a concurrent v1 lease found work', async () => {
    const selected = fixture(false, false, 'idle');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    const server = selected.fetchImplementation.getMockImplementation();
    if (!server) throw new Error('The synthetic server is unavailable.');
    let releaseFirstProbe: (() => void) | undefined;
    const firstProbeHeld = new Promise<void>((resolve) => {
      releaseFirstProbe = resolve;
    });
    let firstProbeStarted: (() => void) | undefined;
    const firstProbeEntered = new Promise<void>((resolve) => {
      firstProbeStarted = resolve;
    });
    selected.fetchImplementation.mockImplementationOnce(async (...args) => {
      const response = await server(...args);
      firstProbeStarted?.();
      await firstProbeHeld;
      return response;
    });
    const delayedIdle = selected.store.leaseNext();
    await firstProbeEntered;
    selected.setProbeMode('work_possible');
    selected.setLeaseAvailable(true);
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    releaseFirstProbe?.();
    await expect(delayedIdle).resolves.toMatchObject({ jobId: fullLease.jobId });
    expect(selected.operations).toEqual(['lease', 'idle_probe', 'idle_probe', 'lease', 'lease']);
  });

  it.each(['work_possible', 'lost', 'invalid', 'revoked', 'stale'] as const)(
    'falls back to a fresh signed v1 lease after %s',
    async (mode) => {
      const selected = fixture(false, true, mode);
      selected.setLeaseAvailable(false);
      await expect(selected.store.leaseNext()).resolves.toBeNull();
      selected.setLeaseAvailable(true);
      await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
      expect(selected.operations).toEqual(['lease', 'idle_probe', 'lease']);
      expect(selected.createSignedHttpRequest).toHaveBeenCalledTimes(3);
      const first = JSON.parse(String(selected.fetchImplementation.mock.calls[1]?.[1]?.body)) as {
        probe: { requestId: string };
      };
      const second = JSON.parse(String(selected.fetchImplementation.mock.calls[2]?.[1]?.body)) as {
        command: { requestId: string };
      };
      expect(first.probe.requestId).toMatch(/^bk2_/u);
      expect(second.command.requestId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(second.command.requestId).not.toBe(first.probe.requestId);
    },
  );

  it.each(['work_possible', 'lost'] as const)(
    'keeps v1 fast after a %s probe falls back to an empty lease',
    async (mode) => {
      const selected = fixture(false, false, mode);
      await expect(selected.store.leaseNext()).resolves.toBeNull();
      await expect(selected.store.leaseNext()).resolves.toBeNull();
      expect(selected.operations).toEqual(['lease', 'idle_probe', 'lease']);
      for (let index = 0; index < 4; index += 1) {
        await expect(selected.store.leaseNext()).resolves.toBeNull();
      }
      selected.setLeaseAvailable(true);
      await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
      expect(selected.operations).toEqual([
        'lease',
        'idle_probe',
        'lease',
        'lease',
        'lease',
        'lease',
        'lease',
        'lease',
      ]);
    },
  );

  it('resumes bounded idle probing after ten verified empty v1 fallbacks', async () => {
    const selected = fixture(false, false, 'lost');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    for (let index = 0; index < 9; index += 1) {
      await expect(selected.store.leaseNext()).resolves.toBeNull();
    }
    expect(selected.operations.filter((operation) => operation === 'idle_probe')).toHaveLength(1);
    selected.setProbeMode('idle');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    expect(selected.operations.filter((operation) => operation === 'idle_probe')).toHaveLength(2);
  });

  it('uses independent fresh v1 commands for concurrent work-possible probes', async () => {
    const selected = fixture(false, false, 'work_possible');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    selected.setLeaseAvailable(true);
    const leases = await Promise.all([selected.store.leaseNext(), selected.store.leaseNext()]);
    expect(leases).toHaveLength(2);
    expect(selected.operations.filter((operation) => operation === 'idle_probe')).toHaveLength(2);
    expect(selected.operations.filter((operation) => operation === 'lease')).toHaveLength(3);
    const leaseIds = selected.fetchImplementation.mock.calls
      .map(
        ([, init]) =>
          JSON.parse(String(init?.body)) as { command?: { requestId: string; operation: string } },
      )
      .flatMap(({ command }) => (command?.operation === 'lease' ? [command.requestId] : []));
    expect(new Set(leaseIds).size).toBe(3);
  });

  it('falls back to v1 if a signed idle reply arrives after the probe deadline', async () => {
    const selected = fixture(false, false, 'idle');
    await expect(selected.store.leaseNext()).resolves.toBeNull();
    selected.setLeaseAvailable(true);
    const server = selected.fetchImplementation.getMockImplementation();
    if (!server) throw new Error('The synthetic server is unavailable.');
    selected.fetchImplementation.mockImplementationOnce(async (...args) => {
      const response = await server(...args);
      const signal = args[1]?.signal;
      if (!signal) throw new Error('The probe deadline is missing.');
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return response;
    });
    await expect(selected.store.leaseNext()).resolves.toMatchObject({ jobId: fullLease.jobId });
    expect(selected.operations).toEqual(['lease', 'idle_probe', 'lease']);
  }, 8_000);

  it('projects the exact binding from a full signed lease for every bound command', async () => {
    const selected = fixture(false, true);
    const lease = await selected.store.leaseNext();
    expect(lease).toMatchObject({ phase: 'execute', policy: fullLease.policy });
    if (!lease) throw new Error('The signed test lease is missing.');

    await expect(selected.store.fenceFinalAction(lease)).resolves.toMatchObject({
      firstFenceAcquired: true,
      attemptId: lease.attemptId,
    });
    await expect(
      selected.store.recordDispatch(lease, {
        outcome: 'submission_attempted',
        providerResponseDigest: `sha256:${'a'.repeat(64)}`,
        exactPlayerCreditMatch: true,
      }),
    ).resolves.toBeUndefined();
    await expect(selected.store.confirmModal(lease)).resolves.toMatchObject({
      attemptId: lease.attemptId,
    });
    await expect(selected.store.reconcile(lease)).resolves.toEqual({
      outcome: 'pending',
      historyWindow,
    });
    await expect(
      selected.store.completeConfirmed(lease, '55555555-5555-4555-8555-555555555555'),
    ).resolves.toMatchObject({ attemptId: lease.attemptId });
    await expect(selected.store.pause(lease, 'operator_stopped')).resolves.toBeUndefined();

    expect(selected.operations).toEqual([
      'lease',
      'fence',
      'record_dispatch',
      'confirm_modal',
      'reconcile',
      'complete',
      'pause',
    ]);
    for (const [, init] of selected.fetchImplementation.mock.calls.slice(1)) {
      const parsed = JSON.parse(String(init?.body)) as {
        command: { binding: Record<string, unknown> };
      };
      expect(Object.keys(parsed.command.binding).sort()).toEqual(Object.keys(leaseBinding).sort());
    }
    expect(selected.diagnostics).toEqual([
      { operation: 'fence', stage: 'signed_response_verified' },
    ]);
  });

  it('accepts authenticated null results for an idle lease and pause acknowledgement', async () => {
    const selected = fixture();

    await expect(selected.store.leaseNext()).resolves.toBeNull();
    await expect(selected.store.pause(null, 'operator_stopped')).resolves.toBeUndefined();
    expect(selected.operations).toEqual(['lease', 'pause']);
    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest.mock.calls[0]?.[0]).toBe(
      '/v3/companion/device/routine-deposits:command',
    );
    expect(selected.createSignedHttpRequest.mock.calls[0]?.[1]).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });

  it('recovers a committed lease whose first HTTP response was lost', async () => {
    const selected = fixture(false, true);
    selected.fetchImplementation.mockRejectedValueOnce(
      new Error('private-payment-reference-and-token'),
    );

    await expect(selected.store.leaseNext()).resolves.toMatchObject({
      phase: 'execute',
      jobId: fullLease.jobId,
    });
    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledOnce();
    expect(selected.fetchImplementation.mock.calls[0]?.[1]?.body).toBe(
      selected.fetchImplementation.mock.calls[1]?.[1]?.body,
    );
    expect(selected.diagnostics).toEqual([
      { operation: 'lease', stage: 'transport_failed' },
      { operation: 'lease', stage: 'same_signed_request_retry' },
      { operation: 'lease', stage: 'signed_response_verified' },
    ]);
    expect(JSON.stringify(selected.diagnostics)).not.toContain(
      'private-payment-reference-and-token',
    );
  });

  it('replays the identical signed review report after a lost acknowledgement', async () => {
    const selected = fixture();
    selected.fetchImplementation.mockRejectedValueOnce(new Error('lost review acknowledgement'));

    await expect(
      selected.store.pause(leaseBinding, 'reconciliation_uncertain'),
    ).resolves.toBeUndefined();
    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledOnce();
    expect(selected.fetchImplementation.mock.calls[0]?.[1]?.body).toBe(
      selected.fetchImplementation.mock.calls[1]?.[1]?.body,
    );
    expect(selected.operations).toEqual(['pause']);
  });

  it('fails closed without retrying when the execution signature is invalid', async () => {
    const selected = fixture(true);

    await expect(selected.store.leaseNext()).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.fetchImplementation).toHaveBeenCalledOnce();
    expect(selected.operations).toEqual(['lease']);
    expect(selected.diagnostics).toEqual([
      { operation: 'lease', stage: 'response_signature_invalid' },
    ]);
  });

  it('reports a redacted fence transport failure without retrying or exposing the error', async () => {
    const selected = fixture();
    selected.fetchImplementation.mockRejectedValueOnce(new Error('private-token-and-player-id'));

    await expect(selected.store.fenceFinalAction(leaseBinding)).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.fetchImplementation).toHaveBeenCalledOnce();
    expect(selected.diagnostics).toEqual([{ operation: 'fence', stage: 'transport_failed' }]);
    expect(JSON.stringify(selected.diagnostics)).not.toContain('private-token-and-player-id');
  });

  it('never sends an already-aborted fence request', async () => {
    const selected = fixture();
    selected.abort.abort();

    await expect(selected.store.fenceFinalAction(leaseBinding)).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.fetchImplementation).not.toHaveBeenCalled();
    expect(selected.diagnostics).toEqual([{ operation: 'fence', stage: 'request_aborted' }]);
  });

  it('reports only the status of a rejected fence response, never its body', async () => {
    const selected = fixture();
    selected.fetchImplementation.mockResolvedValueOnce(
      new Response('private-payment-reference', { status: 503 }),
    );

    await expect(selected.store.fenceFinalAction(leaseBinding)).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.fetchImplementation).toHaveBeenCalledOnce();
    expect(selected.diagnostics).toEqual([
      { operation: 'fence', stage: 'http_rejected', httpStatus: 503 },
    ]);
    expect(JSON.stringify(selected.diagnostics)).not.toContain('private-payment-reference');
  });

  it('distinguishes an invalid signed fence response from a transport failure', async () => {
    const selected = fixture(true);

    await expect(selected.store.fenceFinalAction(leaseBinding)).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(selected.fetchImplementation).toHaveBeenCalledOnce();
    expect(selected.diagnostics).toEqual([
      { operation: 'fence', stage: 'response_signature_invalid' },
    ]);
  });

  it('recovers a lost post-dispatch acknowledgement with the identical signed request', async () => {
    const selected = fixture();
    const server = selected.fetchImplementation.getMockImplementation();
    if (!server) throw new Error('The synthetic server is unavailable.');
    selected.fetchImplementation.mockImplementationOnce(async (...args) => {
      // Simulate a durable broker commit followed by a lost HTTP response.
      await server(...args);
      throw new Error('private-payment-reference-and-token');
    });

    await expect(
      selected.store.recordDispatch(leaseBinding, {
        outcome: 'submission_attempted',
        providerResponseDigest: `sha256:${'a'.repeat(64)}`,
        exactPlayerCreditMatch: true,
      }),
    ).resolves.toBeUndefined();

    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledOnce();
    expect(selected.fetchImplementation.mock.calls[0]?.[1]?.body).toBe(
      selected.fetchImplementation.mock.calls[1]?.[1]?.body,
    );
    expect(selected.operations).toEqual(['record_dispatch', 'record_dispatch']);
    expect(selected.diagnostics).toEqual([
      { operation: 'record_dispatch', stage: 'transport_failed' },
      { operation: 'record_dispatch', stage: 'same_signed_request_retry' },
      { operation: 'record_dispatch', stage: 'signed_response_verified' },
    ]);
    expect(JSON.stringify(selected.diagnostics)).not.toContain(
      'private-payment-reference-and-token',
    );
  });

  it('replays a transient reconciliation failure without a new signed command', async () => {
    const selected = fixture();
    selected.fetchImplementation.mockResolvedValueOnce(
      new Response('private-provider-response', { status: 503 }),
    );

    await expect(selected.store.reconcile(leaseBinding)).resolves.toEqual({
      outcome: 'pending',
      historyWindow,
    });
    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledOnce();
    expect(selected.fetchImplementation.mock.calls[0]?.[1]?.body).toBe(
      selected.fetchImplementation.mock.calls[1]?.[1]?.body,
    );
    expect(selected.diagnostics).toEqual([
      { operation: 'reconcile', stage: 'http_rejected', httpStatus: 503 },
      { operation: 'reconcile', stage: 'same_signed_request_retry' },
      { operation: 'reconcile', stage: 'signed_response_verified' },
    ]);
    expect(JSON.stringify(selected.diagnostics)).not.toContain('private-provider-response');
  });

  it('never replays an invalid post-dispatch signature or an aborted request', async () => {
    const invalid = fixture(true);
    await expect(
      invalid.store.recordDispatch(leaseBinding, {
        outcome: 'submission_attempted',
        providerResponseDigest: `sha256:${'a'.repeat(64)}`,
        exactPlayerCreditMatch: true,
      }),
    ).rejects.toBeInstanceOf(RoutineDepositHttpStoreUnavailableError);
    expect(invalid.fetchImplementation).toHaveBeenCalledOnce();
    expect(invalid.diagnostics).toEqual([
      { operation: 'record_dispatch', stage: 'response_signature_invalid' },
    ]);

    const aborted = fixture();
    aborted.abort.abort();
    await expect(aborted.store.reconcile(leaseBinding)).rejects.toBeInstanceOf(
      RoutineDepositHttpStoreUnavailableError,
    );
    expect(aborted.fetchImplementation).not.toHaveBeenCalled();
    expect(aborted.diagnostics).toEqual([{ operation: 'reconcile', stage: 'request_aborted' }]);
  });

  it('limits post-dispatch recovery to one identical replay', async () => {
    const selected = fixture();
    selected.fetchImplementation.mockRejectedValue(new Error('private-token'));

    await expect(
      selected.store.recordDispatch(leaseBinding, {
        outcome: 'submission_attempted',
        providerResponseDigest: `sha256:${'a'.repeat(64)}`,
        exactPlayerCreditMatch: true,
      }),
    ).rejects.toBeInstanceOf(RoutineDepositHttpStoreUnavailableError);
    expect(selected.fetchImplementation).toHaveBeenCalledTimes(2);
    expect(selected.createSignedHttpRequest).toHaveBeenCalledOnce();
    expect(selected.diagnostics).toEqual([
      { operation: 'record_dispatch', stage: 'transport_failed' },
      { operation: 'record_dispatch', stage: 'same_signed_request_retry' },
      { operation: 'record_dispatch', stage: 'transport_failed' },
    ]);
  });
});
