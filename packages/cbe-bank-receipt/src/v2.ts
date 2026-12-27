import { createHash } from 'node:crypto';

import { isCbeBankReference } from './candidate.js';
import type { CbeBankReceiptFacts } from './receipt-text.js';

const V2_URL = /^https:\/\/mbreciept\.cbe\.com\.et\/(v2-[A-Za-z0-9_-]{16,64})$/u;
const TEXT_LINK = /https?:\/\/[^\s<>"'()[\]]+/giu;
const MAX_BYTES = 131_072;
const FETCH_TIMEOUT_MS = 10_000;
const MONTHS = new Map([
  ['Jan', 1],
  ['Feb', 2],
  ['Mar', 3],
  ['Apr', 4],
  ['May', 5],
  ['Jun', 6],
  ['Jul', 7],
  ['Aug', 8],
  ['Sep', 9],
  ['Oct', 10],
  ['Nov', 11],
  ['Dec', 12],
]);

export type CbeBankV2Lookup =
  | { readonly kind: 'found'; readonly facts: CbeBankReceiptFacts; readonly digest: string }
  | { readonly kind: 'not_found_yet' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'invalid' }
  | {
      readonly kind: 'review';
      readonly reason: 'layout' | 'conflicting_facts' | 'bank_status';
    };

export type CbeBankV2Links =
  | { readonly kind: 'none' }
  | { readonly kind: 'one'; readonly receiptUrl: string }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'invalid' };

type ParsedFacts =
  | { readonly kind: 'parsed'; readonly facts: CbeBankReceiptFacts }
  | Extract<CbeBankV2Lookup, { readonly kind: 'review' }>;

/** A customer URL supplies only a token, never an arbitrary fetch destination. */
export function parseCbeBankV2Url(raw: string): string | undefined {
  return typeof raw === 'string' && raw.length <= 128 ? V2_URL.exec(raw)?.[1] : undefined;
}

/** Finds one exact CBE receipt URL in bounded pasted SMS; unrelated feedback links are ignored. */
export function extractCbeBankV2Urls(text: string): CbeBankV2Links {
  if (
    typeof text !== 'string' ||
    text.length > 8_192 ||
    Buffer.byteLength(text, 'utf8') > 8_192 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)
  )
    return { kind: 'invalid' };
  const urls = new Set<string>();
  for (const match of text.matchAll(TEXT_LINK)) {
    const raw = match[0]!.replace(/[.,;:!?]+$/u, '');
    if (!raw.toLowerCase().includes('mbreciept.cbe.com.et')) continue;
    const token = parseCbeBankV2Url(raw);
    if (!token) return { kind: 'invalid' };
    urls.add(`https://mbreciept.cbe.com.et/${token}`);
    if (urls.size > 1) return { kind: 'ambiguous' };
  }
  return urls.size === 1 ? { kind: 'one', receiptUrl: [...urls][0]! } : { kind: 'none' };
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseAmount(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = /^(0|[1-9][0-9]{0,2}(?:,[0-9]{3})*|[1-9][0-9]{0,9})\.([0-9]{2}) ETB$/u.exec(raw);
  if (!match) return undefined;
  const minor = Number(match[1]!.replaceAll(',', '')) * 100 + Number(match[2]);
  return Number.isSafeInteger(minor) && minor >= 1 && minor <= 1_000_000_000_000
    ? minor
    : undefined;
}

function parseAddisTime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match =
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([1-9]|[12][0-9]|3[01]), (20[0-9]{2}), (1[0-2]|[1-9]):([0-5][0-9]) (AM|PM)$/u.exec(
      raw,
    );
  if (!match) return undefined;
  const month = MONTHS.get(match[1]!);
  if (!month) return undefined;
  const hour = (Number(match[4]) % 12) + (match[6] === 'PM' ? 12 : 0);
  const local = `${match[3]}-${String(month).padStart(2, '0')}-${match[2]!.padStart(2, '0')}T${String(hour).padStart(2, '0')}:${match[5]}:00`;
  const date = new Date(`${local}+03:00`);
  if (!Number.isFinite(date.getTime())) return undefined;
  // Round-trip at Ethiopia's fixed UTC+03:00 offset rejects impossible dates.
  const reconstructed = new Date(date.getTime() + 3 * 3_600_000).toISOString().slice(0, 19);
  return reconstructed === local ? date.toISOString() : undefined;
}

function parseName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const name = raw.replace(/\s+/gu, ' ').trim();
  return name.length >= 3 && name.length <= 160 && /^[\p{L}\p{M}.' -]+$/u.test(name)
    ? name
    : undefined;
}

function parseFacts(json: unknown, expectedReference?: string): ParsedFacts {
  const payment = object(object(json)?.payment);
  if (!payment) return { kind: 'review', reason: 'layout' };
  // The company's VAT receipt number can differ from this transaction's FT.
  // Only the payment's reference is the canonical one-use payment identity.
  const reference = payment.referenceNo;
  const amountMinor = parseAmount(payment.amount);
  const occurredAt = parseAddisTime(payment.dateTime);
  const receiverName = parseName(payment.receiver);
  const account = payment.receiverAccount;
  const receiverSuffix4 =
    typeof account === 'string' ? /^1\*{4,}([0-9]{4})$/u.exec(account)?.[1] : undefined;
  if (
    typeof reference !== 'string' ||
    !isCbeBankReference(reference) ||
    reference !== reference.toUpperCase() ||
    !amountMinor ||
    !occurredAt ||
    !receiverName ||
    !receiverSuffix4 ||
    typeof payment.status !== 'string'
  )
    return { kind: 'review', reason: 'layout' };
  if (expectedReference && reference !== expectedReference)
    return { kind: 'review', reason: 'conflicting_facts' };
  if (payment.status !== 'COMPLETED') return { kind: 'review', reason: 'bank_status' };
  return {
    kind: 'parsed',
    facts: { reference, amountMinor, occurredAt, receiverName, receiverSuffix4 },
  };
}

async function boundedJson(response: Response): Promise<Uint8Array | undefined> {
  if (
    response.status !== 200 ||
    response.redirected ||
    !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length') ?? '0') > MAX_BYTES ||
    !response.body
  )
    return undefined;
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > MAX_BYTES) {
      // Do not let a stalled cancel extend the bounded source read.
      void reader.cancel().catch(() => undefined);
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

/** Reads only CBE's fixed JSON endpoint; it does not bind a full receiver or authorize credit. */
export async function lookupCbeBankV2Receipt(
  rawUrl: string,
  dependencies: {
    readonly fetch?: typeof fetch;
    readonly expectedReference?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<CbeBankV2Lookup> {
  const token = parseCbeBankV2Url(rawUrl);
  const timeoutMs = dependencies.timeoutMs ?? FETCH_TIMEOUT_MS;
  if (
    !token ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > FETCH_TIMEOUT_MS ||
    (dependencies.expectedReference !== undefined &&
      (!isCbeBankReference(dependencies.expectedReference) ||
        dependencies.expectedReference !== dependencies.expectedReference.toUpperCase()))
  )
    return { kind: 'invalid' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (dependencies.fetch ?? fetch)(
      `https://mbreciept.cbe.com.et/api/receipt/${token}`,
      {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      },
    );
    if (response.status === 404 || response.status === 410) return { kind: 'not_found_yet' };
    const bytes = await boundedJson(response);
    if (!bytes) return { kind: 'unavailable' };
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return { kind: 'review', reason: 'layout' };
    }
    const result = parseFacts(json, dependencies.expectedReference);
    return result.kind === 'parsed'
      ? {
          kind: 'found',
          facts: result.facts,
          digest: createHash('sha256').update(bytes).digest('hex'),
        }
      : result;
  } catch {
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
