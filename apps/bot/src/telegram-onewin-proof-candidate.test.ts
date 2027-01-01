import { describe, expect, it } from 'vitest';

import { TELEGRAM_DEPOSIT_PROOF_COMMAND_MAX_BYTES } from './telegram-deposit-proof-input.js';
import {
  presentOnewinProofCandidateFailure,
  reduceOnewinSessionProofCandidate,
  type OnewinProofSessionBinding,
} from './telegram-onewin-proof-candidate.js';

const sessionToken = 'abcdefghijklmnopqrstuv';
const session = (providerCode: OnewinProofSessionBinding['providerCode']) => ({
  sessionToken,
  providerCode,
});
const v2ReceiptUrl = 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst';

describe('1win session-bound proof candidate extraction', () => {
  it('nominates TeleBirr and CBE Birr references only for the selected method', () => {
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'AB12CD3456',
        sourceKind: 'sms',
      }),
    ).toEqual({
      kind: 'reference_candidate',
      sessionToken,
      providerCode: 'telebirr',
      sourceKind: 'sms',
      transactionReference: 'AB12CD3456',
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_birr'),
        text: 'AB12CD34567',
        sourceKind: 'sms',
      }),
    ).toEqual({
      kind: 'reference_candidate',
      sessionToken,
      providerCode: 'cbe_birr',
      sourceKind: 'sms',
      transactionReference: 'AB12CD34567',
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'AB12CD34567',
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'wrong_method' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_birr'),
        text: 'AB12CD3456',
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'wrong_method' });
  });

  it('nominates a bank FT from text, OCR and PDF only for a bank session', () => {
    for (const [text, sourceKind] of [
      ['FT26001ABCDE', 'sms'],
      ['Reference No. (VAT Invoice No) FT26001ABCDE', 'ocr_text'],
      ['Commercial Bank of Ethiopia\nReference No. (VAT Invoice No) FT26001ABCDE', 'pdf_text'],
    ] as const) {
      expect(
        reduceOnewinSessionProofCandidate({ session: session('cbe_bank'), text, sourceKind }),
      ).toEqual({
        kind: 'reference_candidate',
        sessionToken,
        providerCode: 'cbe_bank',
        sourceKind,
        transactionReference: 'FT26001ABCDE',
      });
    }
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'FT26001ABCDE',
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'wrong_method' });
  });

  it('keeps the official bank v2 URL and separately supplied FT as unverified claims', () => {
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_bank'),
        text: `FT26001ABCDE ${v2ReceiptUrl}`,
        sourceKind: 'sms',
      }),
    ).toEqual({
      kind: 'cbe_bank_v2_candidate',
      sessionToken,
      providerCode: 'cbe_bank',
      sourceKind: 'sms',
      receiptUrl: v2ReceiptUrl,
      claimedReference: 'FT26001ABCDE',
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_bank'),
        text: `Dear customer, payment completed. ${v2ReceiptUrl} for feedback: https://forms.gle/example`,
        sourceKind: 'sms',
      }),
    ).toEqual({
      kind: 'cbe_bank_v2_candidate',
      sessionToken,
      providerCode: 'cbe_bank',
      sourceKind: 'sms',
      receiptUrl: v2ReceiptUrl,
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_birr'),
        text: v2ReceiptUrl,
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'wrong_method' });
  });

  it('combines a caption and OCR without allowing either to override a conflicting reference', () => {
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'Transaction ID: AB12CD3456',
        caption: 'AB12CD3456',
        sourceKind: 'ocr_text',
      }),
    ).toEqual({
      kind: 'reference_candidate',
      sessionToken,
      providerCode: 'telebirr',
      sourceKind: 'ocr_text',
      transactionReference: 'AB12CD3456',
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'Transaction ID: CD34EF7890',
        caption: 'AB12CD3456',
        sourceKind: 'ocr_text',
      }),
    ).toEqual({ kind: 'selection_required' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_bank'),
        text: '',
        caption: v2ReceiptUrl,
        sourceKind: 'pdf_text',
      }),
    ).toMatchObject({
      kind: 'cbe_bank_v2_candidate',
      receiptUrl: v2ReceiptUrl,
    });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_birr'),
        text: 'Transaction ID: AB12CD34567',
        caption: '',
        sourceKind: 'ocr_text',
      }),
    ).toMatchObject({
      kind: 'reference_candidate',
      providerCode: 'cbe_birr',
      transactionReference: 'AB12CD34567',
    });
  });

  it('fails closed on invalid binding, ambiguous or malformed customer evidence', () => {
    expect(
      reduceOnewinSessionProofCandidate({
        session: { sessionToken: 'bad', providerCode: 'telebirr' },
        text: 'AB12CD3456',
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'invalid_binding' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'AB12CD3456',
        caption: 'AB12CD3456',
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'invalid_input' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('telebirr'),
        text: 'A'.repeat(TELEGRAM_DEPOSIT_PROOF_COMMAND_MAX_BYTES + 1),
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'invalid_input' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_bank'),
        text: `${v2ReceiptUrl}?next=evil`,
        sourceKind: 'sms',
      }),
    ).toEqual({ kind: 'invalid_input' });
    expect(
      reduceOnewinSessionProofCandidate({
        session: session('cbe_bank'),
        text: 'This looks like a bank receipt, but has no transaction reference.',
        sourceKind: 'ocr_text',
      }).kind,
    ).not.toBe('reference_candidate');
  });

  it('gives bounded guidance for each rejected candidate and never calls it verified', () => {
    for (const kind of [
      'invalid_binding',
      'invalid_input',
      'selection_required',
      'wrong_method',
      'ask_ft',
    ] as const) {
      const text = presentOnewinProofCandidateFailure({ kind });
      expect(text).toContain('/support');
      expect(text).not.toMatch(/verified|credited/iu);
    }
    expect(
      presentOnewinProofCandidateFailure({
        kind: 'reference_candidate',
        sessionToken,
        providerCode: 'telebirr',
        sourceKind: 'sms',
        transactionReference: 'AB12CD3456',
      }),
    ).toBeUndefined();
  });
});
