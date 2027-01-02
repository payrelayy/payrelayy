import { describe, expect, it, vi } from 'vitest';

import { createOneWinPostgresStore } from './postgres-store.js';
import { runOneWinCreditCycle } from './worker.js';

const workerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const claimRow = {
  deposit_intent_id: '11111111-1111-4111-8111-111111111111',
  payment_claim_id: '22222222-2222-4222-8222-222222222222',
  target_id: '33333333-3333-4333-8333-333333333333',
  attempt_id: '44444444-4444-4444-8444-444444444444',
  lease_token: '55555555-5555-4555-8555-555555555555',
  user_id: '123456789',
  amount_minor: '10025',
  idempotency_key: 'd41d8cd9-8f00-4a11-aeff-123456789abc',
  final_action_fenced: false,
};

function sqlClient() {
  return {
    query: vi.fn(async (_sql: string, _values: readonly unknown[]) => ({
      rows: [] as Record<string, unknown>[],
    })),
  };
}

describe('private 1win SQL store adapter', () => {
  it('claims one prepared binding from a fixed private function with bound worker ID', async () => {
    const client = sqlClient();
    client.query.mockResolvedValueOnce({ rows: [claimRow] });
    const store = createOneWinPostgresStore(client, workerId);
    expect(await store.claimPrepared()).toEqual({
      depositIntentId: claimRow.deposit_intent_id,
      paymentClaimId: claimRow.payment_claim_id,
      targetId: claimRow.target_id,
      attemptId: claimRow.attempt_id,
      leaseToken: claimRow.lease_token,
      finalActionFenced: false,
      request: {
        userId: claimRow.user_id,
        amountMinor: 10_025,
        idempotencyKey: claimRow.idempotency_key,
      },
    });
    expect(client.query).toHaveBeenCalledExactlyOnceWith(
      'select * from app.claim_next_onewin_credit_work($1::text)',
      [workerId],
    );
  });

  it('does not convert an absent, fenced, or multiple claim into credit authority', async () => {
    const client = sqlClient();
    const store = createOneWinPostgresStore(client, workerId);
    expect(await store.claimPrepared()).toBeNull();
    client.query.mockResolvedValueOnce({ rows: [{ ...claimRow, final_action_fenced: true }] });
    await expect(store.claimPrepared()).rejects.toThrow('claim is unavailable');
    client.query.mockResolvedValueOnce({ rows: [claimRow, claimRow] });
    await expect(store.claimPrepared()).rejects.toThrow('result is unavailable');
  });

  it('holds a malformed pre-fence request and fences only the exact leased attempt', async () => {
    const client = sqlClient();
    client.query.mockResolvedValueOnce({ rows: [claimRow] });
    client.query.mockResolvedValueOnce({ rows: [{ status: 'review_required' }] });
    client.query.mockResolvedValueOnce({ rows: [{ ...claimRow, final_action_fenced: true }] });
    const store = createOneWinPostgresStore(client, workerId);
    const prepared = await store.claimPrepared();
    expect(prepared).not.toBeNull();
    await store.holdPreFenceAttempt(prepared!, 'invalid_request');
    expect(client.query).toHaveBeenNthCalledWith(
      2,
      'select app.hold_onewin_pre_fence_attempt($1::uuid,$2::uuid,$3::text) as status',
      [claimRow.attempt_id, claimRow.lease_token, 'invalid_request'],
    );
    expect(await store.fenceFinalAction(prepared!)).toMatchObject({
      attemptId: claimRow.attempt_id,
      finalActionFenced: true,
    });
    expect(client.query).toHaveBeenNthCalledWith(
      3,
      'select * from app.fence_onewin_credit_attempt($1::uuid,$2::uuid)',
      [claimRow.attempt_id, claimRow.lease_token],
    );
  });

  it('records exact 201, exact no-credit 400, and uncertainty through one private function', async () => {
    const client = sqlClient();
    client.query.mockResolvedValueOnce({ rows: [claimRow] });
    client.query.mockResolvedValueOnce({ rows: [{ ...claimRow, final_action_fenced: true }] });
    const store = createOneWinPostgresStore(client, workerId);
    const prepared = (await store.claimPrepared())!;
    const fenced = (await store.fenceFinalAction(prepared))!;
    const digest = 'a'.repeat(64);
    client.query.mockResolvedValueOnce({ rows: [{ status: 'confirmed' }] });
    await store.recordResult(fenced, {
      kind: 'confirmed',
      httpStatus: 201,
      providerDepositId: '531',
      cashId: '74',
      userId: '123456789',
      amountMinor: 10_025,
      evidenceDigest: digest,
    });
    expect(client.query.mock.calls.at(-1)?.[1]).toEqual([
      claimRow.attempt_id,
      claimRow.lease_token,
      'confirmed',
      201,
      '531',
      '74',
      '123456789',
      10_025,
      null,
      null,
      digest,
      null,
    ]);
    client.query.mockResolvedValueOnce({ rows: [{ status: 'invalid_user_id' }] });
    await store.recordResult(fenced, {
      kind: 'invalid_user_id',
      httpStatus: 400,
      errorCode: 'CASH01',
      errorMessage: 'Wrong user id, user not found',
      evidenceDigest: digest,
    });
    expect(client.query.mock.calls.at(-1)?.[1]).toEqual([
      claimRow.attempt_id,
      claimRow.lease_token,
      'invalid_user_id',
      400,
      null,
      null,
      null,
      null,
      'CASH01',
      'Wrong user id, user not found',
      digest,
      null,
    ]);
    client.query.mockResolvedValueOnce({ rows: [{ status: 'uncertain' }] });
    await store.recordResult(fenced, {
      kind: 'uncertain',
      reason: 'timeout',
    });
    expect(client.query.mock.calls.at(-1)?.[1]).toEqual([
      claimRow.attempt_id,
      claimRow.lease_token,
      'uncertain',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      'timeout',
    ]);
  });

  it('fails closed on noncommittal result acknowledgements', async () => {
    const client = sqlClient();
    client.query.mockResolvedValueOnce({ rows: [claimRow] });
    client.query.mockResolvedValueOnce({ rows: [{ ...claimRow, final_action_fenced: true }] });
    const store = createOneWinPostgresStore(client, workerId);
    const prepared = (await store.claimPrepared())!;
    const fenced = (await store.fenceFinalAction(prepared))!;
    client.query.mockResolvedValueOnce({ rows: [{ status: 'uncertain' }] });
    await expect(
      store.recordResult(fenced, {
        kind: 'confirmed',
        httpStatus: 201,
        providerDepositId: '531',
        cashId: '74',
        userId: '123456789',
        amountMinor: 10_025,
        evidenceDigest: 'a'.repeat(64),
      }),
    ).rejects.toThrow('recording is unavailable');
  });

  it('does not re-post an uncertain fenced attempt after a worker restart', async () => {
    let state: 'prepared' | 'fenced' | 'uncertain' = 'prepared';
    const client = {
      query: vi.fn(async (sql: string, _values: readonly unknown[]) => {
        if (sql.includes('claim_next_onewin_credit_work'))
          return { rows: state === 'prepared' ? [claimRow] : [] };
        if (sql.includes('fence_onewin_credit_attempt')) {
          if (state !== 'prepared') return { rows: [] };
          state = 'fenced';
          return { rows: [{ ...claimRow, final_action_fenced: true }] };
        }
        if (sql.includes('record_onewin_credit_result')) {
          if (state !== 'fenced') throw new Error('not fenced');
          state = 'uncertain';
          return { rows: [{ status: 'uncertain' }] };
        }
        throw new Error('unexpected SQL');
      }),
    };
    const transport = vi.fn(async () => ({
      kind: 'uncertain' as const,
      reason: 'timeout' as const,
    }));
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        apiKey: 'server-only-test-key',
        store: createOneWinPostgresStore(client, workerId),
        transport,
      }),
    ).toEqual({ kind: 'recorded', resultKind: 'uncertain' });
    expect(state).toBe('uncertain');
    expect(
      await runOneWinCreditCycle({
        enabled: true,
        apiKey: 'server-only-test-key',
        store: createOneWinPostgresStore(client, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
        transport,
      }),
    ).toEqual({ kind: 'idle' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
