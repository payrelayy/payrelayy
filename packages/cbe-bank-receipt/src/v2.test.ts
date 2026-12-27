import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { extractCbeBankV2Urls, lookupCbeBankV2Receipt, parseCbeBankV2Url } from './v2.js';

const LINK = 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOpQrSt';
const REFERENCE = 'FT26361ABCDE';

function receipt(payment: Record<string, unknown> = {}): unknown {
  return {
    company: { vatReceiptNo: 'FT26361ZZZZZ' },
    customer: { name: 'Sender Not Used' },
    payment: {
      referenceNo: REFERENCE,
      receiver: 'Example Receiver',
      receiverAccount: '1****8468',
      dateTime: 'Dec 27, 2026, 6:04 PM',
      amount: '200.00 ETB',
      status: 'COMPLETED',
      ...payment,
    },
    amountInWords: 'Two Hundred ETB',
    qrCodeBase64: 'not-a-source-of-facts',
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

describe('CBE Bank v2 receipt reader', () => {
  it('extracts one receipt from a full incoming SMS and ignores its feedback link', () => {
    const sms = `Dear Example Receiver You have received ETB 200.00 to your account 1****8468. Thanks for Banking with CBE. ${LINK} for feedback: https://forms.gle/ExampleFeedback`;
    expect(extractCbeBankV2Urls(sms)).toEqual({ kind: 'one', receiptUrl: LINK });
    expect(extractCbeBankV2Urls(`[${LINK}](${LINK})`)).toEqual({
      kind: 'one',
      receiptUrl: LINK,
    });
    expect(extractCbeBankV2Urls('https://forms.gle/ExampleFeedback')).toEqual({ kind: 'none' });
  });

  it('holds multiple or malformed CBE-looking SMS links instead of choosing one', () => {
    expect(extractCbeBankV2Urls(`${LINK} ${LINK.replace('QrSt', 'ZzYy')}`)).toEqual({
      kind: 'ambiguous',
    });
    expect(extractCbeBankV2Urls(`${LINK}?next=other`)).toEqual({ kind: 'invalid' });
    expect(extractCbeBankV2Urls(LINK.replace('https:', 'http:'))).toEqual({ kind: 'invalid' });
    expect(extractCbeBankV2Urls(`https://evil.test/${LINK}`)).toEqual({ kind: 'invalid' });
  });

  it('uses only the bank payment reference, even when the company VAT FT differs', async () => {
    const bytes = JSON.stringify(receipt());
    const fetchReceipt = vi.fn(async () => jsonResponse(receipt()));
    const result = await lookupCbeBankV2Receipt(LINK, { fetch: fetchReceipt });

    expect(result).toEqual({
      kind: 'found',
      facts: {
        reference: REFERENCE,
        amountMinor: 20_000,
        occurredAt: '2026-12-27T15:04:00.000Z',
        receiverName: 'Example Receiver',
        receiverSuffix4: '8468',
      },
      digest: createHash('sha256').update(bytes).digest('hex'),
    });
    expect(fetchReceipt).toHaveBeenCalledOnce();
    expect(fetchReceipt.mock.calls[0]?.[0]).toBe(
      'https://mbreciept.cbe.com.et/api/receipt/v2-AbCdEfGhIjKlMnOpQrSt',
    );
    expect(fetchReceipt.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { accept: 'application/json' },
    });
  });

  it('never opens a customer-selected host, port, path, query, or fragment', async () => {
    const fetchReceipt = vi.fn(async () => jsonResponse(receipt()));
    for (const raw of [
      LINK.replace('https:', 'http:'),
      LINK.replace('mbreciept.cbe.com.et', 'mbreciept.cbe.com.et.evil.test'),
      LINK.replace('mbreciept.cbe.com.et', 'user@mbreciept.cbe.com.et'),
      LINK.replace('mbreciept.cbe.com.et', 'mbreciept.cbe.com.et:443'),
      `${LINK}/other`,
      `${LINK}?next=https://evil.test`,
      `${LINK}#fragment`,
      LINK.replace('/v2-', '/v2-%2f'),
      'https://mbreciept.cbe.com.et/v2-short',
    ]) {
      expect(parseCbeBankV2Url(raw)).toBeUndefined();
      expect(await lookupCbeBankV2Receipt(raw, { fetch: fetchReceipt })).toEqual({
        kind: 'invalid',
      });
    }
    expect(fetchReceipt).not.toHaveBeenCalled();
  });

  it('holds a mismatch between a supplied FT and the bank payment FT', async () => {
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        expectedReference: 'FT26361XXXXX',
        fetch: async () => jsonResponse(receipt()),
      }),
    ).toEqual({ kind: 'review', reason: 'conflicting_facts' });
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        expectedReference: REFERENCE.toLowerCase(),
        fetch: async () => jsonResponse(receipt()),
      }),
    ).toEqual({ kind: 'invalid' });
  });

  it('holds a non-completed bank status without deciding the payment outcome', async () => {
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        fetch: async () => jsonResponse(receipt({ status: 'FAILED' })),
      }),
    ).toEqual({ kind: 'review', reason: 'bank_status' });
  });

  it('parses valid amounts outside the deposit range as bank facts for policy review', async () => {
    for (const [amount, minor] of [
      ['20.00 ETB', 2_000],
      ['30,000.00 ETB', 3_000_000],
    ] as const) {
      const result = await lookupCbeBankV2Receipt(LINK, {
        fetch: async () => jsonResponse(receipt({ amount })),
      });
      expect(result.kind).toBe('found');
      if (result.kind === 'found') expect(result.facts.amountMinor).toBe(minor);
    }
  });

  it('rejects impossible dates, wrong amount formats, and missing receiver facts as unreadable', async () => {
    for (const payment of [
      { dateTime: 'Feb 30, 2026, 6:04 PM' },
      { amount: '200.00 ETB + fee' },
      { receiverAccount: '1000804108468' },
      { receiver: '' },
      { referenceNo: 'FT26361ZZZZ' },
    ]) {
      expect(
        await lookupCbeBankV2Receipt(LINK, {
          fetch: async () => jsonResponse(receipt(payment)),
        }),
      ).toEqual({ kind: 'review', reason: 'layout' });
    }
  });

  it('keeps definite missing receipts separate from service failures', async () => {
    for (const status of [404, 410]) {
      expect(
        await lookupCbeBankV2Receipt(LINK, { fetch: async () => new Response(null, { status }) }),
      ).toEqual({ kind: 'not_found_yet' });
    }
    for (const status of [403, 500, 502, 503, 504]) {
      expect(
        await lookupCbeBankV2Receipt(LINK, { fetch: async () => new Response(null, { status }) }),
      ).toEqual({ kind: 'unavailable' });
    }
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        fetch: async () => {
          throw new Error('network timeout');
        },
      }),
    ).toEqual({ kind: 'unavailable' });
  });

  it('supports a short API lookup deadline and rejects an unbounded deadline', async () => {
    const fetchReceipt = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
    });
    expect(await lookupCbeBankV2Receipt(LINK, { fetch: fetchReceipt, timeoutMs: 100 })).toEqual({
      kind: 'unavailable',
    });
    expect(fetchReceipt).toHaveBeenCalledOnce();
    expect(await lookupCbeBankV2Receipt(LINK, { fetch: fetchReceipt, timeoutMs: 10_001 })).toEqual({
      kind: 'invalid',
    });
    expect(fetchReceipt).toHaveBeenCalledOnce();
  });

  it('bounds source bytes and does not accept HTML or malformed JSON as bank facts', async () => {
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        fetch: async () =>
          new Response('{}', { status: 200, headers: { 'content-type': 'text/html' } }),
      }),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        fetch: async () =>
          new Response('{broken', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }),
    ).toEqual({ kind: 'review', reason: 'layout' });
    expect(
      await lookupCbeBankV2Receipt(LINK, {
        fetch: async () =>
          new Response('x'.repeat(131_073), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }),
    ).toEqual({ kind: 'unavailable' });
  });
});
