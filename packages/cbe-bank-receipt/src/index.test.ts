import { describe, expect, it, vi } from 'vitest';

import {
  createCbeBankEvidenceReader,
  extractCbeBankCandidate,
  extractCbeBankPdfText,
  lookupCbeBankReceipt,
  parseCbeBankReceiptText,
  type CbeBankReceiverRevision,
} from '../dist/index.js';

const REFERENCE = 'FT26001ABCDE';
const RECEIVER = {
  id: 'receiver-current',
  version: 2,
  accountNumber: '1000123456789',
  holderName: 'Example Receiver',
  active: true,
} satisfies CbeBankReceiverRevision;
const OLD = {
  id: 'receiver-old',
  version: 1,
  accountNumber: '1000987654321',
  holderName: 'Example Receiver',
  active: false,
} satisfies CbeBankReceiverRevision;

function receipt(reference = REFERENCE, suffix = '6789', principal = '230.00'): string {
  return [
    'Commercial Bank of Ethiopia',
    'VAT Invoice / Customer Receipt',
    `Reference No. (VAT Invoice No): ${reference}`,
    'Receiver Name: Example Receiver',
    `Receiver Account: 1********${suffix}`,
    'Payment Date & Time: 12/23/2026, 2:49:00 PM',
    `Transferred Amount: ${principal} ETB`,
    'Commission or Service Charge: 0.53 ETB',
    '15% VAT on Commission: 0.08 ETB',
    'Total amount debited from customer account: 230.61 ETB',
  ].join('\n');
}

function syntheticPdf(lines: readonly string[]): Uint8Array {
  const escape = (value: string) =>
    value.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const content = lines
    .map((line, index) => `BT /F1 10 Tf 50 ${750 - index * 18} Td (${escape(line)}) Tj ET`)
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

describe('CBE Bank proof candidate', () => {
  it('accepts one FT and asks for FT when SMS or v2 link lacks it', () => {
    expect(extractCbeBankCandidate(REFERENCE)).toEqual({ kind: 'reference', reference: REFERENCE });
    expect(extractCbeBankCandidate('https://mbreciept.cbe.com.et/v2-example')).toEqual({
      kind: 'ask_ft',
    });
    expect(
      extractCbeBankCandidate('You have received ETB 230.00. Thanks for Banking with CBE.'),
    ).toEqual({ kind: 'ask_ft' });
  });

  it('extracts FT from the bank legacy receipt URL as a candidate only', () => {
    expect(extractCbeBankCandidate(`https://apps.cbe.com.et:100/?id=${REFERENCE}12345678`)).toEqual(
      { kind: 'reference', reference: REFERENCE },
    );
    expect(
      extractCbeBankCandidate(`https://apps.cbe.com.et:100/?id=${REFERENCE}12345678 ${REFERENCE}`),
    ).toEqual({ kind: 'reference', reference: REFERENCE });
    expect(
      extractCbeBankCandidate(`https://apps.cbe.com.et:100/?id=${REFERENCE}12345678 FT26001ZZZZZ`),
    ).toEqual({ kind: 'ambiguous' });
    for (const url of [
      `http://apps.cbe.com.et:100/?id=${REFERENCE}12345678`,
      `https://apps.cbe.com.et:100/?id=${REFERENCE}12345678&id=${REFERENCE}12345678`,
      `https://apps.cbe.com.et:100/?id=${REFERENCE}12345678&other=1`,
      `https://apps.cbe.com.et:100/?id=${REFERENCE}123456789`,
    ])
      expect(extractCbeBankCandidate(url)).toEqual({ kind: 'invalid' });
  });

  it('does not silently choose between conflicting references', () => {
    expect(extractCbeBankCandidate(`${REFERENCE}\nFT26001ZZZZZ`)).toEqual({ kind: 'ambiguous' });
  });
});

describe('CBE Bank PDF facts', () => {
  it('reads the transferred principal, not the fee-inclusive debit', () => {
    expect(parseCbeBankReceiptText(receipt())).toEqual({
      kind: 'parsed',
      facts: {
        reference: REFERENCE,
        amountMinor: 23_000,
        occurredAt: '2026-12-23T11:49:00.000Z',
        receiverName: 'Example Receiver',
        receiverSuffix4: '6789',
      },
    });
  });

  it('reads the bank-issued layout observed locally with a receiver line and following account', () => {
    const observedShape = [
      'Commercial Bank of Ethiopia',
      'VAT Invoice / Customer Receipt',
      'Payment / Transaction Information',
      'Payer Mr Example Sender',
      'Account 1********4321',
      'Receiver Mr Example Receiver',
      'Account 1********6789',
      'Payment Date & Time 12/23/2026, 2:49:00 PM',
      `Reference No. (VAT Invoice No) ${REFERENCE}`,
      'Transferred Amount 230.00 ETB',
      'Commission or Service Charge 0.53 ETB',
      '15% VAT on Commission 0.08 ETB',
      'Total amount debited from customers account 230.61 ETB',
    ].join('\n');
    const result = parseCbeBankReceiptText(observedShape);
    expect(result.kind).toBe('parsed');
    if (result.kind === 'parsed') {
      expect(result.facts.amountMinor).toBe(23_000);
      expect(result.facts.receiverSuffix4).toBe('6789');
      expect(result.facts.receiverName).toBe('Example Receiver');
    }
  });

  it('holds a changed layout, duplicate amount, malformed date, or missing principal', () => {
    expect(
      parseCbeBankReceiptText(receipt().replace('Transferred Amount', 'Total Amount')).kind,
    ).toBe('review');
    expect(parseCbeBankReceiptText(`${receipt()}\nTransferred Amount: 25.00 ETB`)).toEqual({
      kind: 'review',
      reason: 'conflicting_facts',
    });
    expect(parseCbeBankReceiptText(receipt().replace('12/23/2026', '02/30/2026')).kind).toBe(
      'review',
    );
    expect(parseCbeBankReceiptText(receipt().replace('230.00 ETB', '0.00 ETB')).kind).toBe(
      'review',
    );
  });

  it('extracts a one-page PDF in a bounded worker', async () => {
    const bytes = syntheticPdf(receipt().split('\n'));
    const extracted = await extractCbeBankPdfText(bytes);
    expect(parseCbeBankReceiptText(extracted ?? '').kind).toBe('parsed');
  });
});

describe('CBE Bank source lookup', () => {
  const source = (suffix = '6789', reference = REFERENCE) => ({
    fetch: async () =>
      new Response(syntheticPdf(receipt(reference, suffix).split('\n')), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
  });

  it('binds the bank PDF to the queried revision and produces a source digest', async () => {
    const result = await lookupCbeBankReceipt(REFERENCE, [RECEIVER], source());
    expect(result.kind).toBe('found');
    if (result.kind === 'found') {
      expect(result.facts.amountMinor).toBe(23_000);
      expect(result.receiverVersion).toBe(2);
      expect(result.digest).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  it('accepts a valid PDF that takes nine seconds and still bounds a stalled read', async () => {
    vi.useFakeTimers();
    try {
      const slow = lookupCbeBankReceipt(REFERENCE, [RECEIVER], {
        fetch: (_url, init) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(
              () =>
                resolve(
                  new Response(syntheticPdf(receipt().split('\n')), {
                    status: 200,
                    headers: { 'content-type': 'application/pdf' },
                  }),
                ),
              9_000,
            );
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(new Error('Bank read timed out.'));
              },
              { once: true },
            );
          }),
        extractText: async () => receipt(),
      });
      await vi.advanceTimersByTimeAsync(9_000);
      expect((await slow).kind).toBe('found');

      const stalled = lookupCbeBankReceipt(REFERENCE, [RECEIVER], {
        fetch: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                reject(new Error('Bank read timed out.'));
              },
              { once: true },
            );
          }),
      });
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await stalled).toEqual({ kind: 'unavailable' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('projects source evidence through the shared reader port without making a claim', async () => {
    const reader = createCbeBankEvidenceReader(
      [RECEIVER],
      source(),
      () => new Date('2026-12-23T12:00:00.000Z'),
    );
    const result = await reader.findEvidence({
      paymentMethodCode: 'cbe_bank',
      referenceCandidates: [REFERENCE],
      receiverAccountId: RECEIVER.id,
      receiverAccountVersion: RECEIVER.version,
    });
    expect(result.outcome).toBe('found');
    if (result.outcome === 'found') {
      expect(result.evidence.evidenceSource).toBe('provider_receipt_lookup');
      expect(result.evidence.amount.minor).toBe(23_000);
      expect(result.evidence.matchedReceiverAccountVersion).toBe(2);
      expect(result.evidence.retrievedAt.toISOString()).toBe('2026-12-23T12:00:00.000Z');
    }
    expect(
      await reader.findEvidence({
        paymentMethodCode: 'cbe_birr',
        referenceCandidates: [REFERENCE],
        receiverAccountId: RECEIVER.id,
        receiverAccountVersion: RECEIVER.version,
      }),
    ).toEqual({ outcome: 'ambiguous', reason: 'conflicting_facts' });
  });

  it('classifies only a bank PDF for an unconfigured receiver as confirmed wrong', async () => {
    expect(await lookupCbeBankReceipt(REFERENCE, [RECEIVER], source('7102'))).toEqual({
      kind: 'review',
      reason: 'confirmed_wrong_receiver',
    });
    expect(
      await lookupCbeBankReceipt(REFERENCE, [RECEIVER], source('6789', 'FT26001ZZZZZ')),
    ).toEqual({ kind: 'review', reason: 'receiver_mismatch' });
    const wrongName = {
      fetch: async () =>
        new Response(
          syntheticPdf(receipt().replace('Example Receiver', 'Another Receiver').split('\n')),
          { status: 200, headers: { 'content-type': 'application/pdf' } },
        ),
    };
    expect(await lookupCbeBankReceipt(REFERENCE, [RECEIVER], wrongName)).toEqual({
      kind: 'review',
      reason: 'receiver_mismatch',
    });
  });

  it('holds a payment to the previous receiver even if its PDF appears on the current URL', async () => {
    const oldSource = {
      fetch: async (url: string | URL | Request) =>
        new Response(
          String(url).endsWith(OLD.accountNumber.slice(-8))
            ? syntheticPdf(receipt(REFERENCE, '4321').split('\n'))
            : null,
          String(url).endsWith(OLD.accountNumber.slice(-8))
            ? { status: 200, headers: { 'content-type': 'application/pdf' } }
            : { status: 404 },
        ),
    };
    expect((await lookupCbeBankReceipt(REFERENCE, [RECEIVER, OLD], oldSource)).kind).toBe(
      'old_receiver',
    );
    const previousOnCurrentUrl = {
      fetch: async (url: string | URL | Request) =>
        new Response(
          String(url).endsWith(RECEIVER.accountNumber.slice(-8))
            ? syntheticPdf(receipt(REFERENCE, '4321').split('\n'))
            : null,
          String(url).endsWith(RECEIVER.accountNumber.slice(-8))
            ? { status: 200, headers: { 'content-type': 'application/pdf' } }
            : { status: 404 },
        ),
    };
    expect(await lookupCbeBankReceipt(REFERENCE, [RECEIVER, OLD], previousOnCurrentUrl)).toEqual({
      kind: 'review',
      reason: 'receiver_mismatch',
    });
  });

  it('creates no bank evidence when an altered FT or receiver suffix returns no PDF', async () => {
    const requested: string[] = [];
    const noReceipt = {
      fetch: async (url: string | URL | Request) => {
        requested.push(String(url));
        return new Response(null, { status: 404 });
      },
    };
    expect(await lookupCbeBankReceipt('FT26001ZZZZZ', [RECEIVER], noReceipt)).toEqual({
      kind: 'not_found_yet',
    });
    expect(
      await lookupCbeBankReceipt(
        REFERENCE,
        [{ ...RECEIVER, accountNumber: '1000123456790' }],
        noReceipt,
      ),
    ).toEqual({ kind: 'not_found_yet' });
    expect(requested).toEqual([
      'https://apps.cbe.com.et:100/?id=FT26001ZZZZZ23456789',
      'https://apps.cbe.com.et:100/?id=FT26001ABCDE23456790',
    ]);
  });

  it('holds network failure, malformed responses, and ambiguous bank matches', async () => {
    expect(
      (
        await lookupCbeBankReceipt(REFERENCE, [RECEIVER], {
          fetch: async () => {
            throw new Error();
          },
        })
      ).kind,
    ).toBe('unavailable');
    expect(
      (
        await lookupCbeBankReceipt(REFERENCE, [RECEIVER], {
          fetch: async () =>
            new Response('not a pdf', { status: 200, headers: { 'content-type': 'text/html' } }),
        })
      ).kind,
    ).toBe('unavailable');
    const two = {
      fetch: async (url: string | URL | Request) =>
        new Response(
          syntheticPdf(
            receipt(
              REFERENCE,
              String(url).endsWith(OLD.accountNumber.slice(-8)) ? '4321' : '6789',
            ).split('\n'),
          ),
          { status: 200, headers: { 'content-type': 'application/pdf' } },
        ),
    };
    expect((await lookupCbeBankReceipt(REFERENCE, [RECEIVER, OLD], two)).kind).toBe('review');
  });
});
