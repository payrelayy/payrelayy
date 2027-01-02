import { TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS } from '@fetanagent/contracts';

export interface PlatformAccountInputPolicy {
  readonly platformCode: string;
  readonly accountLabel: 'player' | 'user' | 'account';
  readonly minimumDigits: number;
  readonly maximumDigits: number;
  readonly firstDigitNonzero?: boolean;
}

export const KEMERBET_ACCOUNT_INPUT_POLICY: PlatformAccountInputPolicy = Object.freeze({
  platformCode: 'kemerbet',
  accountLabel: 'player',
  minimumDigits: 8,
  maximumDigits: 8,
});

/** 1win's numeric API field accepts one to fifteen digits without a leading zero. */
export const ONEWIN_ACCOUNT_INPUT_POLICY: PlatformAccountInputPolicy = Object.freeze({
  platformCode: 'onewin',
  accountLabel: 'user',
  minimumDigits: 1,
  maximumDigits: 15,
  firstDigitNonzero: true,
});

const UNSAFE_ACCOUNT_MESSAGE_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const PAYMENT_PROOF_CONTEXT_PATTERN =
  /\b(?:transaction|txn|receipt|reference)\b|https?:\/\/|www\./iu;

/** A selected platform must supply its own bounded policy; no message text selects a platform. */
export function parseStandalonePlatformAccountId(
  text: unknown,
  selectedPlatformCode: string,
  policy: PlatformAccountInputPolicy,
): string | undefined {
  if (
    !policy ||
    typeof policy !== 'object' ||
    typeof selectedPlatformCode !== 'string' ||
    selectedPlatformCode.length === 0 ||
    typeof policy.platformCode !== 'string' ||
    selectedPlatformCode !== policy.platformCode ||
    !Number.isSafeInteger(policy.minimumDigits) ||
    !Number.isSafeInteger(policy.maximumDigits) ||
    policy.minimumDigits < 1 ||
    policy.maximumDigits < policy.minimumDigits ||
    policy.maximumDigits > TELEGRAM_PRIVATE_ACTION_PLAYER_ID_MAX_CODE_POINTS ||
    (policy.firstDigitNonzero !== undefined && typeof policy.firstDigitNonzero !== 'boolean') ||
    !['player', 'user', 'account'].includes(policy.accountLabel) ||
    typeof text !== 'string' ||
    text.length > 1024 ||
    UNSAFE_ACCOUNT_MESSAGE_PATTERN.test(text)
  )
    return undefined;

  const digits = policy.firstDigitNonzero
    ? policy.minimumDigits === policy.maximumDigits
      ? `[1-9][0-9]{${policy.minimumDigits - 1}}`
      : `[1-9][0-9]{${policy.minimumDigits - 1},${policy.maximumDigits - 1}}`
    : policy.minimumDigits === policy.maximumDigits
      ? `[0-9]{${policy.minimumDigits}}`
      : `[0-9]{${policy.minimumDigits},${policy.maximumDigits}}`;
  const account = '(?:`(' + digits + ')`|(' + digits + '))';
  const short = new RegExp(
    '^(?:(?:my[ \\t]+)?(?:' +
      policy.accountLabel +
      '[ \\t]+)?id(?:[ \\t]*:[ \\t]*|[ \\t]+))?' +
      account +
      '$',
    'iu',
  );
  const labelledLine = new RegExp(
    '^(?:my[ \\t]+)?' + policy.accountLabel + '[ \\t]+id[ \\t]*:[ \\t]*' + account + '$',
    'iu',
  );
  const containsCandidateDigits = new RegExp(`[0-9]{${policy.minimumDigits}}`, 'u');

  const trimmed = text.trim();
  const shortMatch = short.exec(trimmed);
  if (shortMatch) return shortMatch[1] ?? shortMatch[2];

  const lines = trimmed
    .split(/\r\n|\r|\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2 || lines.length > 6) return undefined;
  let accountId: string | undefined;
  for (const line of lines) {
    const match = labelledLine.exec(line);
    if (match) {
      if (accountId) return undefined;
      accountId = match[1] ?? match[2];
    } else if (containsCandidateDigits.test(line) || PAYMENT_PROOF_CONTEXT_PATTERN.test(line)) {
      return undefined;
    }
  }
  return accountId;
}
