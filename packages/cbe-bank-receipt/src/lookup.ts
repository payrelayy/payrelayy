import { createHash } from 'node:crypto';

import { isCbeBankReference } from './candidate.js';
import { extractCbeBankPdfText } from './pdf.js';
import { parseCbeBankReceiptText, type CbeBankReceiptFacts } from './receipt-text.js';

export interface CbeBankReceiverRevision {
  readonly id: string;
  readonly version: number;
  readonly accountNumber: string;
  readonly holderName: string;
  readonly active: boolean;
}

export type CbeBankLookup =
  | {
      readonly kind: 'found';
      readonly facts: CbeBankReceiptFacts;
      readonly receiverId: string;
      readonly receiverVersion: number;
      readonly digest: string;
    }
  | {
      readonly kind: 'old_receiver';
      readonly facts: CbeBankReceiptFacts;
      readonly receiverId: string;
      readonly receiverVersion: number;
      readonly digest: string;
    }
  | { readonly kind: 'not_found_yet' }
  | {
      readonly kind: 'review';
      readonly reason:
        | 'ambiguous'
        | 'conflicting_facts'
        | 'receiver_mismatch'
        | 'confirmed_wrong_receiver'
        | 'parse';
    }
  | { readonly kind: 'unavailable' };

const MAX_BYTES = 1_048_576;
// The public PDF endpoint sometimes takes longer than the previous eight-second
// deadline. Keep each source read bounded while allowing a slow valid receipt
// to complete before the database schedules another lookup.
const RECEIPT_FETCH_TIMEOUT_MS = 12_000;

function sameName(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .replace(/[.'-]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();
  return normalize(left) === normalize(right);
}

async function boundedPdf(response: Response): Promise<Uint8Array | undefined> {
  if (
    response.status !== 200 ||
    response.redirected ||
    !/^application\/pdf(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length') ?? '0') > MAX_BYTES ||
    !response.body
  )
    return undefined;
  const parts: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > MAX_BYTES) {
      await reader.cancel();
      return undefined;
    }
    parts.push(part.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/** Fixed bank origin. Customer-supplied URLs are never opened or forwarded. */
export async function lookupCbeBankReceipt(
  reference: string,
  receivers: readonly CbeBankReceiverRevision[],
  dependencies: {
    readonly fetch?: typeof fetch;
    readonly extractText?: typeof extractCbeBankPdfText;
  } = {},
): Promise<CbeBankLookup> {
  if (
    !isCbeBankReference(reference) ||
    reference !== reference.toUpperCase() ||
    receivers.length < 1 ||
    receivers.length > 8 ||
    receivers.filter((receiver) => receiver.active).length !== 1 ||
    new Set(receivers.map((receiver) => receiver.accountNumber.slice(-8))).size !==
      receivers.length ||
    receivers.some(
      (receiver) =>
        !/^1000[0-9]{9}$/u.test(receiver.accountNumber) ||
        !receiver.id ||
        !Number.isSafeInteger(receiver.version) ||
        receiver.version < 1 ||
        receiver.holderName.trim().length < 3,
    )
  )
    return { kind: 'review', reason: 'receiver_mismatch' };
  const fetchReceipt = dependencies.fetch ?? fetch;
  const extractText = dependencies.extractText ?? extractCbeBankPdfText;
  const found: Array<CbeBankLookup & { kind: 'found' | 'old_receiver' }> = [];
  const unrelatedReceipts: string[] = [];
  let knownReceiverMismatch = false;
  for (const receiver of receivers) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), RECEIPT_FETCH_TIMEOUT_MS);
    try {
      const url = `https://apps.cbe.com.et:100/?id=${reference}${receiver.accountNumber.slice(-8)}`;
      const response = await fetchReceipt(url, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { accept: 'application/pdf' },
        signal: controller.signal,
      });
      if (response.status === 404 || response.status === 410) continue;
      const bytes = await boundedPdf(response);
      if (!bytes) return { kind: 'unavailable' };
      const text = await extractText(bytes);
      if (!text) return { kind: 'review', reason: 'parse' };
      const parsed = parseCbeBankReceiptText(text);
      if (parsed.kind !== 'parsed')
        return {
          kind: 'review',
          reason: parsed.reason === 'conflicting_facts' ? 'conflicting_facts' : 'parse',
        };
      const facts = parsed.facts;
      if (facts.reference !== reference) return { kind: 'review', reason: 'receiver_mismatch' };
      if (
        facts.receiverSuffix4 !== receiver.accountNumber.slice(-4) ||
        !sameName(facts.receiverName, receiver.holderName)
      ) {
        // A previous configured account, or a name conflict on a known account,
        // needs review. Only a receipt for no configured account is conclusive.
        if (receivers.some((known) => known.accountNumber.slice(-4) === facts.receiverSuffix4))
          knownReceiverMismatch = true;
        else unrelatedReceipts.push(JSON.stringify(facts));
        continue;
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      found.push(
        receiver.active
          ? {
              kind: 'found',
              facts,
              receiverId: receiver.id,
              receiverVersion: receiver.version,
              digest,
            }
          : {
              kind: 'old_receiver',
              facts,
              receiverId: receiver.id,
              receiverVersion: receiver.version,
              digest,
            },
      );
    } catch {
      return { kind: 'unavailable' };
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  if (knownReceiverMismatch) return { kind: 'review', reason: 'receiver_mismatch' };
  if (found.length > 1 || (found.length > 0 && unrelatedReceipts.length > 0))
    return { kind: 'review', reason: 'ambiguous' };
  if (new Set(unrelatedReceipts).size > 1) return { kind: 'review', reason: 'conflicting_facts' };
  if (unrelatedReceipts.length > 0) return { kind: 'review', reason: 'confirmed_wrong_receiver' };
  return found[0] ?? { kind: 'not_found_yet' };
}
