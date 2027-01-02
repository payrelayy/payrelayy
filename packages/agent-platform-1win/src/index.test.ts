import { describe, expect, it, vi } from 'vitest';

import {
  ONE_WIN_DEPOSIT_URL,
  OneWinDepositInputError,
  postOneWinDepositOnce,
  type OneWinDepositRequest,
} from './index.js';

const request: OneWinDepositRequest = {
  userId: '123456789',
  amountMinor: 10_025,
  idempotencyKey: 'd41d8cd9-8f00-4a11-aeff-123456789abc',
};
const apiKey = 'server-only-test-key';

function jsonResponse(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

describe('one-use 1win deposit HTTP transport', () => {
  it('is off by default and makes no request without a protected key', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 201));
    expect(
      await postOneWinDepositOnce(request, { fetch: fetchMock as unknown as typeof fetch }),
    ).toEqual({ kind: 'disabled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts once to the fixed endpoint with a persisted idempotency key and accepts matching 201', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ id: 531, cashId: 74, amount: 100.25, userId: 123456789 }, 201),
    );
    const result = await postOneWinDepositOnce(request, {
      enabled: true,
      apiKey,
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(result).toMatchObject({
      kind: 'confirmed',
      providerDepositId: '531',
      cashId: '74',
      userId: request.userId,
      amountMinor: request.amountMinor,
      evidenceDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(ONE_WIN_DEPOSIT_URL);
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'idempotency-key': request.idempotencyKey,
      },
      body: '{"userId":123456789,"amount":100.25}',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('preserves varied-length 1win IDs in the numeric request and matching response', async () => {
    for (const userId of ['1', '123456', '1234567890', '123456789012345']) {
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        expect(JSON.parse(String(init.body))).toEqual({
          userId: Number(userId),
          amount: 100.25,
        });
        return jsonResponse(
          {
            id: 531,
            cashId: 74,
            amount: 100.25,
            userId: Number(userId),
          },
          201,
        );
      });
      expect(
        await postOneWinDepositOnce(
          { ...request, userId },
          {
            enabled: true,
            apiKey,
            fetch: fetchMock as unknown as typeof fetch,
          },
        ),
      ).toMatchObject({ kind: 'confirmed', userId });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('recognizes only the exact observed 400 invalid-ID response as a proven no-credit result', async () => {
    const exact = vi.fn(async () =>
      jsonResponse(
        { errorCode: 'CASH01', errorMessage: 'Wrong user id, user not found', timestamp: '1' },
        400,
      ),
    );
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: exact as unknown as typeof fetch,
      }),
    ).toMatchObject({
      kind: 'invalid_user_id',
      httpStatus: 400,
      errorCode: 'CASH01',
      errorMessage: 'Wrong user id, user not found',
      evidenceDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
    });
    expect(exact).toHaveBeenCalledTimes(1);
    for (const body of [
      { errorCode: 'CASH01', errorMessage: 'Bad Request' },
      { errorCode: 'CASH01', errorMessage: 'Wrong user id, user not found ' },
      { errorCode: 'CASH03', errorMessage: 'Wrong user id, user not found' },
      { errorCode: 'CASH01', errorMessage: 'Wrong user id, user not found', id: 531 },
    ]) {
      const fetchMock = vi.fn(async () => jsonResponse(body, 400));
      expect(
        await postOneWinDepositOnce(request, {
          enabled: true,
          apiKey,
          fetch: fetchMock as unknown as typeof fetch,
        }),
      ).toEqual({ kind: 'uncertain', reason: 'unrecognized_rejection', httpStatus: 400 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('holds mismatched or malformed success responses instead of crediting or retrying', async () => {
    for (const body of [
      { id: 531, cashId: 74, amount: 100.25, userId: 123456788 },
      { id: 531, cashId: 74, amount: 100.26, userId: 123456789 },
      { id: null, cashId: 74, amount: 100.25, userId: 123456789 },
      { id: 531, cashId: 0, amount: 100.25, userId: 123456789 },
      {
        id: 531,
        cashId: 74,
        amount: 100.25,
        userId: 123456789,
        errorCode: 'CASH01',
      },
    ]) {
      const fetchMock = vi.fn(async () => jsonResponse(body, 201));
      expect(
        await postOneWinDepositOnce(request, {
          enabled: true,
          apiKey,
          fetch: fetchMock as unknown as typeof fetch,
        }),
      ).toEqual({ kind: 'uncertain', reason: 'unmatched_success_response', httpStatus: 201 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    const malformed = vi.fn(
      async () =>
        new Response('{', { status: 201, headers: { 'content-type': 'application/json' } }),
    );
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: malformed as unknown as typeof fetch,
      }),
    ).toEqual({ kind: 'uncertain', reason: 'invalid_response', httpStatus: 201 });
  });

  it('holds 403, 5xx, redirects, bad content types, and oversized bodies', async () => {
    for (const status of [301, 403, 500, 503]) {
      const fetchMock = vi.fn(async () => new Response(null, { status }));
      expect(
        await postOneWinDepositOnce(request, {
          enabled: true,
          apiKey,
          fetch: fetchMock as unknown as typeof fetch,
        }),
      ).toEqual({ kind: 'uncertain', reason: 'unexpected_status', httpStatus: status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    const badType = vi.fn(
      async () =>
        new Response('{"id":531}', { status: 201, headers: { 'content-type': 'text/html' } }),
    );
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: badType as unknown as typeof fetch,
      }),
    ).toEqual({ kind: 'uncertain', reason: 'invalid_response', httpStatus: 201 });
    const tooLarge = vi.fn(async () => jsonResponse({ data: 'x'.repeat(8_193) }, 201));
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: tooLarge as unknown as typeof fetch,
      }),
    ).toEqual({ kind: 'uncertain', reason: 'invalid_response', httpStatus: 201 });
  });

  it('holds a thrown transport error or timeout and never makes a blind second POST', async () => {
    const failed = vi.fn(async () => {
      throw new Error(`provider failed for ${request.userId} ${apiKey}`);
    });
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: failed as unknown as typeof fetch,
      }),
    ).toEqual({ kind: 'uncertain', reason: 'transport_failure' });
    expect(failed).toHaveBeenCalledTimes(1);

    const hanging = vi.fn(
      async (_url: unknown, init?: RequestInit): Promise<Response> =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    expect(
      await postOneWinDepositOnce(request, {
        enabled: true,
        apiKey,
        fetch: hanging as unknown as typeof fetch,
        timeoutMs: 100,
      }),
    ).toEqual({ kind: 'uncertain', reason: 'timeout' });
    expect(hanging).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid local inputs before any network action without exposing them in errors', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 201));
    for (const [candidate, dependencies, code] of [
      [{ ...request, userId: '023456789' }, { apiKey }, 'invalid_user_id'],
      [{ ...request, userId: '0' }, { apiKey }, 'invalid_user_id'],
      [{ ...request, userId: '1234567890123456' }, { apiKey }, 'invalid_user_id'],
      [{ ...request, userId: '١٢٣٤٥٦' }, { apiKey }, 'invalid_user_id'],
      [{ ...request, amountMinor: 9_999 }, { apiKey }, 'invalid_amount'],
      [{ ...request, amountMinor: 2_500_001 }, { apiKey }, 'invalid_amount'],
      [{ ...request, idempotencyKey: 'bad\nheader' }, { apiKey }, 'invalid_idempotency_key'],
      [request, { apiKey: 'secret\nheader' }, 'invalid_api_key'],
      [request, { apiKey, timeoutMs: 15_001 }, 'invalid_timeout'],
    ] as const) {
      await expect(
        postOneWinDepositOnce(candidate, {
          enabled: true,
          ...dependencies,
          fetch: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    const error = new OneWinDepositInputError('invalid_api_key');
    expect(error.message).not.toContain(apiKey);
  });
});
