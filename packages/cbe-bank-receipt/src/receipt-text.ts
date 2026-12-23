import { isCbeBankReference } from './candidate.js';

export interface CbeBankReceiptFacts {
  readonly reference: string;
  readonly amountMinor: number;
  readonly occurredAt: string;
  readonly receiverName: string;
  readonly receiverSuffix4: string;
}

type Parsed =
  | { readonly kind: 'parsed'; readonly facts: CbeBankReceiptFacts }
  | { readonly kind: 'review'; readonly reason: 'layout' | 'conflicting_facts' };

const MONEY = '(?:[1-9][0-9]{0,2}(?:,[0-9]{3})*|[1-9][0-9]{0,8})\\.[0-9]{2}';
const DATE = '[0-9]{1,2}/[0-9]{1,2}/20[0-9]{2},?\\s+[0-9]{1,2}:[0-9]{2}:[0-9]{2}\\s*[AP]M';

function oneCapture(text: string, expression: RegExp): string | undefined | 'conflict' {
  const values = [...text.matchAll(expression)].map((match) => match[1]?.trim()).filter(Boolean);
  if (values.length === 0) return undefined;
  const unique = new Set(values.map((value) => value!.replace(/\s+/gu, ' ')));
  return unique.size === 1 ? [...unique][0] : 'conflict';
}

function parseAmount(raw: string): number | undefined {
  const match = /^([1-9][0-9]{0,2}(?:,[0-9]{3})*|[1-9][0-9]{0,8})\.([0-9]{2})$/u.exec(raw);
  if (!match?.[1] || !match[2]) return undefined;
  const minor = Number(match[1].replaceAll(',', '')) * 100 + Number(match[2]);
  return Number.isSafeInteger(minor) && minor >= 2_500 && minor <= 2_500_000 ? minor : undefined;
}

function parseAddisTime(raw: string): string | undefined {
  const match = /^(\d{1,2})\/(\d{1,2})\/(20\d{2}),?\s+(\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)$/u.exec(
    raw,
  );
  if (!match) return undefined;
  const [, monthRaw, dayRaw, yearRaw, hourRaw, minuteRaw, secondRaw, meridiem] = match;
  const month = Number(monthRaw),
    day = Number(dayRaw),
    year = Number(yearRaw);
  const hour12 = Number(hourRaw),
    minute = Number(minuteRaw),
    second = Number(secondRaw);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour12 < 1 ||
    hour12 > 12 ||
    minute > 59 ||
    second > 59
  )
    return undefined;
  const hour = (hour12 % 12) + (meridiem === 'PM' ? 12 : 0);
  const local = `${yearRaw}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${minuteRaw}:${secondRaw}+03:00`;
  const date = new Date(local);
  // Round-trip at the fixed Ethiopia offset rejects dates such as February 30.
  const reconstructed = new Date(date.getTime() + 3 * 3_600_000).toISOString().slice(0, 19);
  return Number.isFinite(date.getTime()) && reconstructed === local.slice(0, 19)
    ? date.toISOString()
    : undefined;
}

function normalizeName(raw: string): string | undefined {
  const name = raw.replace(/\s+/gu, ' ').trim();
  return name.length >= 3 && name.length <= 160 && /^[\p{L}\p{M}.' -]+$/u.test(name)
    ? name
    : undefined;
}

function receiverFromLines(
  text: string,
): { readonly name: string; readonly suffix4: string } | 'conflict' | undefined {
  const pairs = [
    ...text.matchAll(
      /^Receiver\s+(?:Mr\.?|Mrs\.?|Ms\.?)\s+([^\r\n]{3,160})\r?\nAccount\s+1\*{4,}([0-9]{4})\b/gimu,
    ),
    ...text.matchAll(
      /^Receiver Name\s*:\s*([^\r\n]{3,160})\r?\nReceiver Account\s*:\s*1\*{4,}([0-9]{4})\b/gimu,
    ),
  ].map((match) => ({ name: match[1]!.trim(), suffix4: match[2]! }));
  if (pairs.length === 0) return undefined;
  return new Set(pairs.map((pair) => `${pair.name}\n${pair.suffix4}`)).size === 1
    ? pairs[0]
    : 'conflict';
}

/** Parses only the observed CBE VAT/customer receipt layout; any new layout needs review. */
export function parseCbeBankReceiptText(text: string): Parsed {
  if (
    text.length > 32_768 ||
    !/Commercial Bank of Ethiopia/iu.test(text) ||
    !/VAT Invoice\s*\/\s*Customer Receipt/iu.test(text)
  )
    return { kind: 'review', reason: 'layout' };
  const reference = oneCapture(
    text,
    /Reference\s+No\.?\s*\(VAT\s+Invoice\s+No\.?\)\s*:?\s*(FT[A-Z0-9]{10})\b/giu,
  );
  const principal = oneCapture(
    text,
    new RegExp(`Transferred\\s+Amount\\s*:?\\s*(?:ETB\\s*)?(${MONEY})(?:\\s*ETB)?`, 'giu'),
  );
  const time = oneCapture(
    text,
    new RegExp(`Payment\\s+Date\\s*(?:&|and)\\s*Time\\s*:?\\s*(${DATE})`, 'giu'),
  );
  const receiver = receiverFromLines(text);
  if (
    reference === 'conflict' ||
    principal === 'conflict' ||
    time === 'conflict' ||
    receiver === 'conflict'
  )
    return { kind: 'review', reason: 'conflicting_facts' };
  if (!reference || !isCbeBankReference(reference) || !principal || !time || !receiver)
    return { kind: 'review', reason: 'layout' };
  const amountMinor = parseAmount(principal);
  const occurredAt = parseAddisTime(time);
  const receiverName = normalizeName(receiver.name);
  if (!amountMinor || !occurredAt || !receiverName) return { kind: 'review', reason: 'layout' };
  return {
    kind: 'parsed',
    facts: { reference, amountMinor, occurredAt, receiverName, receiverSuffix4: receiver.suffix4 },
  };
}
