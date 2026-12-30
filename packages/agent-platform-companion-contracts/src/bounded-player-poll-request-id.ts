/**
 * Candidate v2 Player-poll ID shape. This is not an active request contract:
 * a future signed route and SQL admission must enforce the same issuance bind
 * before any replay key can expire. Legacy v1 keys stay permanent.
 */
const PREFIX = 'pv2_';
const ID_PATTERN = /^pv2_([0-9]{13})_([A-Za-z0-9_-]{22})$/u;
const ENTROPY_BYTES = 16;

function canonicalIssuedAt(value: string): number | undefined {
  try {
    const milliseconds = Date.parse(value);
    return Number.isSafeInteger(milliseconds) &&
      new Date(milliseconds).toISOString() === value &&
      milliseconds >= 0 &&
      milliseconds < 10_000_000_000_000
      ? milliseconds
      : undefined;
  } catch {
    return undefined;
  }
}

export function encodeBoundedPlayerPollRequestId(
  issuedAt: string,
  entropy: Uint8Array,
): string | undefined {
  const milliseconds = canonicalIssuedAt(issuedAt);
  if (
    milliseconds === undefined ||
    !(entropy instanceof Uint8Array) ||
    entropy.byteLength !== ENTROPY_BYTES
  )
    return undefined;
  try {
    return `${PREFIX}${String(milliseconds).padStart(13, '0')}_${Buffer.from(entropy).toString('base64url')}`;
  } catch {
    return undefined;
  }
}

export function boundedPlayerPollRequestIdMatchesIssuedAt(
  requestId: string,
  issuedAt: string,
): boolean {
  if (typeof requestId !== 'string') return false;
  const match = ID_PATTERN.exec(requestId);
  const milliseconds = canonicalIssuedAt(issuedAt);
  if (!match || milliseconds === undefined || match[1] !== String(milliseconds).padStart(13, '0'))
    return false;
  try {
    const decoded = Buffer.from(match[2]!, 'base64url');
    return decoded.byteLength === ENTROPY_BYTES && decoded.toString('base64url') === match[2];
  } catch {
    return false;
  }
}
