import { describe, expect, it, vi } from 'vitest';

import { postOneWinDepositOnce, type OneWinDepositResult } from './index.js';
import {
  runOneWinCreditCycle,
  type OneWinCreditDurableStore,
  type OneWinPreparedCreditAttempt,
} from './worker.js';

const prepared: OneWinPreparedCreditAttempt = {
  depositIntentId: '11111111-1111-4111-8111-111111111111',
  paymentClaimId: '22222222-2222-4222-8222-222222222222',
  targetId: '33333333-3333-4333-8333-333333333333',
  attemptId: '44444444-4444-4444-8444-444444444444',
  leaseToken: '55555555-5555-4555-8555-555555555555',
  finalActionFenced: false,
  request: {
    userId: '123456789',
    amountMinor: 10_025,
    idempotencyKey: 'd41d8cd9-8f00-4a11-aeff-123456789abc',
  },
};
const fenced = { ...prepared, finalActionFenced: true as const };
const confirmed: OneWinDepositResult = {
  kind: 'confirmed',
  httpStatus: 201,
  providerDepositId: '531',
  cashId: '74',
  userId: prepared.request.userId,
  amountMinor: prepared.request.amountMinor,
  evidenceDigest: 'a'.repeat(64),
};

function store() {
  return {
    claimPrepared: vi.fn(async () => prepared),
    holdPreFenceAttempt: vi.fn(async () => undefined),
    fenceFinalAction: vi.fn(async () => fenced),
    recordResult: vi.fn(async () => undefined),
  } satisfies OneWinCreditDurableStore;
}

describe('inert 1win credit worker shell', () => {
  it('does not claim or submit while off, including when the transport is absent', async () => {
    const durable = store();
    const transport = vi.fn(async () => confirmed);
    expect(await runOneWinCreditCycle({ store: durable, transport })).toEqual({ kind: 'disabled' });
    expect(await runOneWinCreditCycle({ enabled: true, store: durable })).toEqual({
      kind: 'disabled',
    });
    expect(await runOneWinCreditCycle({ enabled: true, store: durable, transport })).toEqual({
      kind: 'preflight_rejected',
    });
    expect(durable.claimPrepared).not.toHaveBeenCalled();
    expect(durable.fenceFinalAction).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('requires an already claimed prepared attempt, fences it, posts once, then records success', async () => {
    const durable = store();
    const transport = vi.fn(async () => confirmed);
    const result = await runOneWinCreditCycle({
      enabled: true,
      store: durable,
      transport,
      apiKey: 'server-only-test-key',
    });
    expect(result).toEqual({ kind: 'recorded', resultKind: 'confirmed' });
    expect(durable.claimPrepared).toHaveBeenCalledTimes(1);
    expect(durable.fenceFinalAction).toHaveBeenCalledExactlyOnceWith(prepared);
    expect(transport).toHaveBeenCalledExactlyOnceWith(prepared.request, {
      enabled: true,
      apiKey: 'server-only-test-key',
    });
    expect(durable.recordResult).toHaveBeenCalledExactlyOnceWith(fenced, confirmed);
    expect(durable.fenceFinalAction.mock.invocationCallOrder[0]).toBeLessThan(
      transport.mock.invocationCallOrder[0]!,
    );
    expect(transport.mock.invocationCallOrder[0]).toBeLessThan(
      durable.recordResult.mock.invocationCallOrder[0]!,
    );
  });

  it('composes with the fixed-endpoint client using a mocked provider response', async () => {
    const durable = store();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 531, cashId: 74, userId: 123456789, amount: 100.25 }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        apiKey: 'server-only-test-key',
        transport: (request, dependencies) =>
          postOneWinDepositOnce(request, {
            ...dependencies,
            fetch: fetchMock as unknown as typeof fetch,
          }),
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'confirmed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(durable.recordResult).toHaveBeenCalledWith(
      fenced,
      expect.objectContaining({
        kind: 'confirmed',
        providerDepositId: '531',
        cashId: '74',
        evidenceDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
      }),
    );
  });

  it('does not fence or post when there is no work or the protected preflight fails', async () => {
    const durable = store();
    durable.claimPrepared.mockResolvedValueOnce(null as never);
    const transport = vi.fn(async () => confirmed);
    expect(
      await runOneWinCreditCycle({ enabled: true, store: durable, transport, apiKey: 'key' }),
    ).toEqual({ kind: 'idle' });
    expect(await runOneWinCreditCycle({ enabled: true, store: durable, transport })).toEqual({
      kind: 'preflight_rejected',
    });
    expect(durable.fenceFinalAction).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('does not post if the durable claim fails or contains an invalid binding', async () => {
    const transport = vi.fn(async () => confirmed);
    const unavailable = store();
    unavailable.claimPrepared.mockRejectedValueOnce(new Error('database unavailable'));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: unavailable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'claim_unavailable' });
    const malformed = store();
    malformed.claimPrepared.mockResolvedValueOnce({
      ...prepared,
      paymentClaimId: 'not-a-claim',
    });
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: malformed,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'preflight_rejected' });
    expect(unavailable.fenceFinalAction).not.toHaveBeenCalled();
    expect(malformed.fenceFinalAction).not.toHaveBeenCalled();
    expect(malformed.holdPreFenceAttempt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ paymentClaimId: 'not-a-claim' }),
      'invalid_binding',
    );
    expect(transport).not.toHaveBeenCalled();
  });

  it('holds an invalid claimed request before the final action and never posts it', async () => {
    const durable = store();
    durable.claimPrepared.mockResolvedValueOnce({
      ...prepared,
      request: { ...prepared.request, userId: '1234567890123456' },
    });
    const transport = vi.fn(async () => confirmed);
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'preflight_rejected' });
    expect(durable.holdPreFenceAttempt).toHaveBeenCalledWith(expect.anything(), 'invalid_request');
    expect(durable.fenceFinalAction).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('stops if a malformed claim cannot be durably held', async () => {
    const durable = store();
    durable.claimPrepared.mockResolvedValueOnce({
      ...prepared,
      request: { ...prepared.request, amountMinor: 9_999 },
    });
    durable.holdPreFenceAttempt.mockRejectedValueOnce(new Error('hold commit unavailable'));
    const transport = vi.fn(async () => confirmed);
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'preflight_hold_unavailable' });
    expect(durable.fenceFinalAction).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('does not post when fence attestation fails, differs, or throws', async () => {
    const transport = vi.fn(async () => confirmed);
    const denied = store();
    denied.fenceFinalAction.mockResolvedValueOnce(null as never);
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: denied,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'fence_denied' });
    const mismatch = store();
    mismatch.fenceFinalAction.mockResolvedValueOnce({
      ...fenced,
      request: { ...fenced.request, userId: '123456788' },
    });
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: mismatch,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'fence_denied' });
    const failed = store();
    failed.fenceFinalAction.mockRejectedValueOnce(new Error('database response lost'));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: failed,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'fence_unavailable' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('records exact invalid ID once but does not perform a correction attempt itself', async () => {
    const durable = store();
    const transport = vi.fn(async () => ({
      kind: 'invalid_user_id' as const,
      httpStatus: 400 as const,
      errorCode: 'CASH01' as const,
      errorMessage: 'Wrong user id, user not found' as const,
      evidenceDigest: 'b'.repeat(64),
    }));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'invalid_user_id' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(durable.recordResult).toHaveBeenCalledWith(
      fenced,
      expect.objectContaining({ kind: 'invalid_user_id' }),
    );
  });

  it('holds a thrown or mismatched post result as uncertain and never retries it', async () => {
    const durable = store();
    durable.claimPrepared.mockResolvedValueOnce(prepared).mockResolvedValueOnce(null as never);
    const transport = vi.fn(async () => {
      throw new Error('lost response after provider action');
    });
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'uncertain' });
    expect(durable.recordResult).toHaveBeenCalledWith(fenced, {
      kind: 'uncertain',
      reason: 'transport_failure',
    });
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'idle' });
    expect(transport).toHaveBeenCalledTimes(1);

    const mismatch = store();
    const mismatchedSuccess = vi.fn(async () => ({ ...confirmed, userId: '123456788' }));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: mismatch,
        transport: mismatchedSuccess,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'uncertain' });
    expect(mismatch.recordResult).toHaveBeenCalledWith(fenced, {
      kind: 'uncertain',
      reason: 'invalid_response',
    });
  });

  it('records only whitelisted result fields and rejects malformed success IDs', async () => {
    const durable = store();
    const transport = vi.fn(async () => ({
      ...confirmed,
      internalSecret: 'must-not-persist',
    }));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'confirmed' });
    expect(durable.recordResult).toHaveBeenCalledExactlyOnceWith(fenced, confirmed);

    const unsafe = store();
    const unsafeTransport = vi.fn(async () => ({
      ...confirmed,
      providerDepositId: '9007199254740992',
    }));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: unsafe,
        transport: unsafeTransport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'uncertain' });
    expect(unsafe.recordResult).toHaveBeenCalledExactlyOnceWith(fenced, {
      kind: 'uncertain',
      reason: 'invalid_response',
    });
  });

  it('stops after a result persistence failure without a second provider call', async () => {
    const durable = store();
    durable.recordResult.mockRejectedValueOnce(new Error('commit acknowledgement lost'));
    const transport = vi.fn(async () => confirmed);
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        store: durable,
        transport,
        apiKey: 'server-only-test-key',
      }),
    ).toEqual({ kind: 'record_unavailable' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(durable.recordResult).toHaveBeenCalledTimes(1);
  });
});
