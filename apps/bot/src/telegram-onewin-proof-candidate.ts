import type { TelebirrCandidateSourceKind } from '@fetanagent/telebirr-verification-foundation/candidate-extraction';

import {
  isBoundedTelegramDepositProofText,
  reduceTelegramAutoDepositProofInput,
} from './telegram-deposit-proof-input.js';
import type { OnewinPaymentProviderCode } from './telegram-onewin-account.js';

/** A server-issued binding, captured before customer evidence is read or media is queued. */
export interface OnewinProofSessionBinding {
  readonly sessionToken: string;
  readonly providerCode: OnewinPaymentProviderCode;
}

/** A combined request freezes the displayed receivers before the payment method is known. */
export interface OnewinCombinedProofRequestBinding {
  readonly requestToken: string;
}

export interface OnewinSessionProofCandidateInput {
  readonly session: OnewinProofSessionBinding;
  readonly text: string;
  readonly sourceKind: TelebirrCandidateSourceKind;
  /** A caption is used only with OCR/PDF text; it cannot choose the payment provider. */
  readonly caption?: string;
}

export type OnewinSessionProofCandidate =
  | {
      readonly kind: 'reference_candidate';
      readonly sessionToken: string;
      readonly providerCode: OnewinPaymentProviderCode;
      readonly sourceKind: TelebirrCandidateSourceKind;
      readonly transactionReference: string;
    }
  | {
      readonly kind: 'cbe_bank_v2_candidate';
      readonly sessionToken: string;
      readonly providerCode: 'cbe_bank';
      readonly sourceKind: TelebirrCandidateSourceKind;
      readonly receiptUrl: string;
      readonly claimedReference?: string;
    }
  | {
      readonly kind:
        'invalid_binding' | 'invalid_input' | 'selection_required' | 'wrong_method' | 'ask_ft';
    };

export type OnewinCombinedProofCandidate =
  | {
      readonly kind: 'reference_candidate';
      readonly requestToken: string;
      readonly providerCode: OnewinPaymentProviderCode;
      readonly sourceKind: TelebirrCandidateSourceKind;
      readonly transactionReference: string;
    }
  | {
      readonly kind: 'cbe_bank_v2_candidate';
      readonly requestToken: string;
      readonly providerCode: 'cbe_bank';
      readonly sourceKind: TelebirrCandidateSourceKind;
      readonly receiptUrl: string;
      readonly claimedReference?: string;
    }
  | { readonly kind: 'invalid_binding' | 'invalid_input' | 'selection_required' | 'ask_ft' };

const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const PROVIDER_CODES: readonly OnewinPaymentProviderCode[] = ['telebirr', 'cbe_birr', 'cbe_bank'];
const BARE_REFERENCE_PATTERN = /^[A-Za-z0-9]{8,32}$/u;

function labelBareReference(value: string): string {
  const trimmed = value.trim();
  return BARE_REFERENCE_PATTERN.test(trimmed) ? `Transaction ID: ${trimmed}` : value;
}

function parseProof(text: string, sourceKind: TelebirrCandidateSourceKind, caption?: string) {
  if (
    (sourceKind !== 'sms' && sourceKind !== 'ocr_text' && sourceKind !== 'pdf_text') ||
    typeof text !== 'string' ||
    !isBoundedTelegramDepositProofText(text) ||
    (caption !== undefined &&
      (sourceKind === 'sms' ||
        typeof caption !== 'string' ||
        !isBoundedTelegramDepositProofText(caption)))
  )
    return { kind: 'invalid_input' } as const;
  const combined =
    caption === undefined ? text : `${labelBareReference(caption)}\n${labelBareReference(text)}`;
  return reduceTelegramAutoDepositProofInput(combined, sourceKind, true);
}

/** The reference shape nominates a method; the frozen request and source ledger verify it later. */
export function reduceOnewinCombinedProofCandidate(input: {
  readonly request: OnewinCombinedProofRequestBinding;
  readonly text: string;
  readonly sourceKind: TelebirrCandidateSourceKind;
  readonly caption?: string;
}): OnewinCombinedProofCandidate {
  if (!SESSION_TOKEN_PATTERN.test(input.request.requestToken)) return { kind: 'invalid_binding' };
  const candidate = parseProof(input.text, input.sourceKind, input.caption);
  if (candidate.kind === 'candidate')
    return {
      kind: 'reference_candidate',
      requestToken: input.request.requestToken,
      providerCode: candidate.providerCode,
      sourceKind: input.sourceKind,
      transactionReference: candidate.transactionReference,
    };
  if (candidate.kind === 'cbe_bank_v2')
    return {
      kind: 'cbe_bank_v2_candidate',
      requestToken: input.request.requestToken,
      providerCode: 'cbe_bank',
      sourceKind: input.sourceKind,
      receiptUrl: candidate.receiptUrl,
      ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
    };
  return candidate;
}

/**
 * Extract one customer-nominated proof candidate for an immutable 1win payment session. This
 * neither verifies an incoming payment nor requests a credit. A later signed API action must
 * rebind the session to this Telegram identity and enforce the shared one-use payment claim.
 */
export function reduceOnewinSessionProofCandidate(
  input: OnewinSessionProofCandidateInput,
): OnewinSessionProofCandidate {
  const { session, sourceKind, text, caption } = input;
  if (
    !SESSION_TOKEN_PATTERN.test(session.sessionToken) ||
    !PROVIDER_CODES.includes(session.providerCode)
  )
    return { kind: 'invalid_binding' };
  const candidate = parseProof(text, sourceKind, caption);
  if (candidate.kind === 'candidate') {
    if (candidate.providerCode !== session.providerCode) return { kind: 'wrong_method' };
    return {
      kind: 'reference_candidate',
      sessionToken: session.sessionToken,
      providerCode: session.providerCode,
      sourceKind,
      transactionReference: candidate.transactionReference,
    };
  }
  if (candidate.kind === 'cbe_bank_v2') {
    if (session.providerCode !== 'cbe_bank') return { kind: 'wrong_method' };
    return {
      kind: 'cbe_bank_v2_candidate',
      sessionToken: session.sessionToken,
      providerCode: 'cbe_bank',
      sourceKind,
      receiptUrl: candidate.receiptUrl,
      ...(candidate.claimedReference ? { claimedReference: candidate.claimedReference } : {}),
    };
  }
  if (candidate.kind === 'ask_ft' && session.providerCode !== 'cbe_bank')
    return { kind: 'wrong_method' };
  return candidate;
}

/** Guidance for a rejected customer candidate; every reply can carry the Support action. */
export function presentOnewinProofCandidateFailure(
  candidate: OnewinSessionProofCandidate | OnewinCombinedProofCandidate,
): string | undefined {
  switch (candidate.kind) {
    case 'reference_candidate':
    case 'cbe_bank_v2_candidate':
      return undefined;
    case 'selection_required':
      return 'I found more than one payment reference. Send just one reference, or contact /support if you already paid.';
    case 'wrong_method':
      return '⚠️ This proof appears to use a different payment method from your 1win request. Contact /support if you already paid.';
    case 'ask_ft':
      return 'Please send the CBE Bank transaction ID beginning FT, or contact /support if you already paid.';
    case 'invalid_binding':
      return '⚠️ I couldn’t check this 1win payment request. Contact /support if you already paid.';
    case 'invalid_input':
      return 'I couldn’t read one payment reference. Send the reference or full payment SMS, or contact /support if you already paid.';
  }
}
