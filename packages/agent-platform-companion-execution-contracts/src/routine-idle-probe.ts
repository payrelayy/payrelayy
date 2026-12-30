import { createHash, createPublicKey, verify } from 'node:crypto';
import { isProxy } from 'node:util/types';

/** Inert v2 read-only hint. A possible job must still use the existing v1 lease. */
export const ROUTINE_DEPOSIT_IDLE_PROBE_PATH =
  '/v3/companion/device/routine-deposits:idle-probe' as const;
export const ROUTINE_DEPOSIT_IDLE_PROBE_VERSION = 2 as const;
export const ROUTINE_DEPOSIT_IDLE_PROBE_MODE =
  'windows_companion_routine_deposit_idle_probe_v2' as const;
export const ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY =
  'kemerbet.deposit.routine.read_only_idle_probe.v2' as const;
export const ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT =
  'agent-platform-companion-routine-idle-probe-response-transcript-v2' as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const ID = /^bk2_([0-9]{13})_([A-Za-z0-9_-]{21}[AQgw])$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/u;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/u;

export interface RoutineDepositIdleProbe {
  readonly contractVersion: typeof ROUTINE_DEPOSIT_IDLE_PROBE_VERSION;
  readonly protocolMode: typeof ROUTINE_DEPOSIT_IDLE_PROBE_MODE;
  readonly capability: typeof ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY;
  readonly requestId: string;
  readonly workerInstanceId: string;
  readonly expectedPlatformAgentAccountId: string;
}

export interface RoutineDepositIdleProbeResponseBody {
  readonly contractVersion: typeof ROUTINE_DEPOSIT_IDLE_PROBE_VERSION;
  readonly protocolMode: typeof ROUTINE_DEPOSIT_IDLE_PROBE_MODE;
  readonly capability: typeof ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY;
  readonly requestId: string;
  readonly requestContentDigest: string;
  readonly serverIssuedAt: string;
  readonly result: 'idle' | 'work_possible';
}

export interface SignedRoutineDepositIdleProbeResponse {
  readonly contractVersion: typeof ROUTINE_DEPOSIT_IDLE_PROBE_VERSION;
  readonly protocolMode: typeof ROUTINE_DEPOSIT_IDLE_PROBE_MODE;
  readonly transcriptVersion: typeof ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT;
  readonly bodyDigest: string;
  readonly signatureAlgorithm: 'ecdsa-p256-sha256';
  readonly signatureEncoding: 'ieee-p1363-base64url';
  readonly signerKeyId: string;
  readonly body: RoutineDepositIdleProbeResponseBody;
  readonly signature: string;
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isProxy(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === names.length &&
    keys.every((key) => typeof key === 'string' && names.includes(key)) &&
    names.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

function canonicalTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value))
    return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/** The request ID is outside the v1 command UUID namespace and binds issuance time. */
export function encodeRoutineDepositIdleProbeId(
  issuedAt: string,
  entropy: Uint8Array,
): string | undefined {
  if (!canonicalTime(issuedAt) || !(entropy instanceof Uint8Array) || entropy.byteLength !== 16)
    return undefined;
  const milliseconds = Date.parse(issuedAt);
  if (milliseconds < 1_000_000_000_000 || milliseconds >= 10_000_000_000_000) return undefined;
  return `bk2_${String(milliseconds)}_${Buffer.from(entropy).toString('base64url')}`;
}

export function routineDepositIdleProbeIdMatchesIssuedAt(
  requestId: string,
  issuedAt: string,
): boolean {
  if (typeof requestId !== 'string' || !canonicalTime(issuedAt)) return false;
  const match = ID.exec(requestId);
  if (!match || match[1] !== String(Date.parse(issuedAt))) return false;
  const entropy = Buffer.from(match[2]!, 'base64url');
  return entropy.byteLength === 16 && entropy.toString('base64url') === match[2];
}

export function decodeRoutineDepositIdleProbe(
  value: unknown,
  issuedAt: string,
): RoutineDepositIdleProbe | undefined {
  if (
    !plainRecord(value) ||
    !exactKeys(value, [
      'contractVersion',
      'protocolMode',
      'capability',
      'requestId',
      'workerInstanceId',
      'expectedPlatformAgentAccountId',
    ]) ||
    value.contractVersion !== ROUTINE_DEPOSIT_IDLE_PROBE_VERSION ||
    value.protocolMode !== ROUTINE_DEPOSIT_IDLE_PROBE_MODE ||
    value.capability !== ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY ||
    typeof value.requestId !== 'string' ||
    !routineDepositIdleProbeIdMatchesIssuedAt(value.requestId, issuedAt) ||
    typeof value.workerInstanceId !== 'string' ||
    !UUID.test(value.workerInstanceId) ||
    typeof value.expectedPlatformAgentAccountId !== 'string' ||
    !UUID.test(value.expectedPlatformAgentAccountId)
  )
    return undefined;
  return Object.freeze({
    contractVersion: ROUTINE_DEPOSIT_IDLE_PROBE_VERSION,
    protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
    capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
    requestId: value.requestId,
    workerInstanceId: value.workerInstanceId,
    expectedPlatformAgentAccountId: value.expectedPlatformAgentAccountId,
  });
}

export function digestRoutineDepositIdleProbe(
  value: unknown,
  issuedAt: string,
): string | undefined {
  const probe = decodeRoutineDepositIdleProbe(value, issuedAt);
  return probe
    ? `sha256:${createHash('sha256')
        .update('fetanagent\0routine-idle-probe\0v2\0', 'utf8')
        .update(JSON.stringify(probe), 'utf8')
        .digest('hex')}`
    : undefined;
}

export function decodeRoutineDepositIdleProbeResponseBody(
  value: unknown,
): RoutineDepositIdleProbeResponseBody | undefined {
  if (
    !plainRecord(value) ||
    !exactKeys(value, [
      'contractVersion',
      'protocolMode',
      'capability',
      'requestId',
      'requestContentDigest',
      'serverIssuedAt',
      'result',
    ]) ||
    value.contractVersion !== ROUTINE_DEPOSIT_IDLE_PROBE_VERSION ||
    value.protocolMode !== ROUTINE_DEPOSIT_IDLE_PROBE_MODE ||
    value.capability !== ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY ||
    typeof value.requestId !== 'string' ||
    !ID.test(value.requestId) ||
    typeof value.requestContentDigest !== 'string' ||
    !DIGEST.test(value.requestContentDigest) ||
    !canonicalTime(value.serverIssuedAt) ||
    (value.result !== 'idle' && value.result !== 'work_possible')
  )
    return undefined;
  return Object.freeze({
    contractVersion: ROUTINE_DEPOSIT_IDLE_PROBE_VERSION,
    protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
    capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
    requestId: value.requestId,
    requestContentDigest: value.requestContentDigest,
    serverIssuedAt: value.serverIssuedAt,
    result: value.result,
  });
}

export function digestRoutineDepositIdleProbeResponseBody(value: unknown): string | undefined {
  const body = decodeRoutineDepositIdleProbeResponseBody(value);
  return body
    ? `sha256:${createHash('sha256')
        .update('fetanagent\0routine-idle-probe-response\0v2\0', 'utf8')
        .update(JSON.stringify(body), 'utf8')
        .digest('hex')}`
    : undefined;
}

export function canonicalRoutineDepositIdleProbeResponseSignatureBytes(
  value: unknown,
): Buffer | undefined {
  const body = decodeRoutineDepositIdleProbeResponseBody(value);
  return body
    ? Buffer.from(
        `fetanagent\0${ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT}\0${JSON.stringify(body)}`,
        'utf8',
      )
    : undefined;
}

export function decodeSignedRoutineDepositIdleProbeResponse(
  value: unknown,
): SignedRoutineDepositIdleProbeResponse | undefined {
  if (
    !plainRecord(value) ||
    !exactKeys(value, [
      'contractVersion',
      'protocolMode',
      'transcriptVersion',
      'bodyDigest',
      'signatureAlgorithm',
      'signatureEncoding',
      'signerKeyId',
      'body',
      'signature',
    ]) ||
    value.contractVersion !== ROUTINE_DEPOSIT_IDLE_PROBE_VERSION ||
    value.protocolMode !== ROUTINE_DEPOSIT_IDLE_PROBE_MODE ||
    value.transcriptVersion !== ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT ||
    typeof value.bodyDigest !== 'string' ||
    !DIGEST.test(value.bodyDigest) ||
    value.signatureAlgorithm !== 'ecdsa-p256-sha256' ||
    value.signatureEncoding !== 'ieee-p1363-base64url' ||
    typeof value.signerKeyId !== 'string' ||
    !KEY_ID.test(value.signerKeyId) ||
    typeof value.signature !== 'string' ||
    !SIGNATURE.test(value.signature)
  )
    return undefined;
  const body = decodeRoutineDepositIdleProbeResponseBody(value.body);
  if (!body || digestRoutineDepositIdleProbeResponseBody(body) !== value.bodyDigest)
    return undefined;
  return Object.freeze({
    contractVersion: ROUTINE_DEPOSIT_IDLE_PROBE_VERSION,
    protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
    transcriptVersion: ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
    bodyDigest: value.bodyDigest,
    signatureAlgorithm: 'ecdsa-p256-sha256',
    signatureEncoding: 'ieee-p1363-base64url',
    signerKeyId: value.signerKeyId,
    body,
    signature: value.signature,
  });
}

export function verifySignedRoutineDepositIdleProbeResponse(
  value: unknown,
  trustedSignerKeyId: string,
  trustedSignerPublicKeySpkiDer: Uint8Array,
  probeValue: unknown,
  probeIssuedAt: string,
  trustedNow: Date,
): SignedRoutineDepositIdleProbeResponse | undefined {
  const probe = decodeRoutineDepositIdleProbe(probeValue, probeIssuedAt);
  const response = decodeSignedRoutineDepositIdleProbeResponse(value);
  const digest = digestRoutineDepositIdleProbe(probe, probeIssuedAt);
  if (
    !probe ||
    !response ||
    !digest ||
    response.signerKeyId !== trustedSignerKeyId ||
    response.body.requestId !== probe.requestId ||
    response.body.requestContentDigest !== digest ||
    !Number.isFinite(trustedNow.getTime()) ||
    // A delayed idle hint must not suppress a newer poll. Clock skew beyond
    // this short window is safe: the caller falls back to the v1 lease.
    Math.abs(trustedNow.getTime() - Date.parse(response.body.serverIssuedAt)) > 10_000
  )
    return undefined;
  const transcript = canonicalRoutineDepositIdleProbeResponseSignatureBytes(response.body);
  if (!transcript) return undefined;
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(trustedSignerPublicKeySpkiDer),
      format: 'der',
      type: 'spki',
    });
    const signature = Buffer.from(response.signature, 'base64url');
    return signature.byteLength === 64 &&
      verify('sha256', transcript, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
      ? response
      : undefined;
  } catch {
    return undefined;
  }
}
