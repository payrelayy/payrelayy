import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { decodeRoutineDepositCommand } from './routine-deposit.js';
import {
  ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
  ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
  ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
  canonicalRoutineDepositIdleProbeResponseSignatureBytes,
  decodeRoutineDepositIdleProbe,
  digestRoutineDepositIdleProbe,
  digestRoutineDepositIdleProbeResponseBody,
  encodeRoutineDepositIdleProbeId,
  routineDepositIdleProbeIdMatchesIssuedAt,
  verifySignedRoutineDepositIdleProbeResponse,
} from './routine-idle-probe.js';

const issuedAt = '2026-12-30T11:30:00.123Z';
const accountId = randomUUID();
const requestId = encodeRoutineDepositIdleProbeId(issuedAt, randomBytes(16))!;
const probe = Object.freeze({
  contractVersion: 2,
  protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
  capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
  requestId,
  workerInstanceId: randomUUID(),
  expectedPlatformAgentAccountId: accountId,
});

function signedResponse(result: 'idle' | 'work_possible' = 'idle') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const body = {
    contractVersion: 2,
    protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
    capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
    requestId,
    requestContentDigest: digestRoutineDepositIdleProbe(probe, issuedAt)!,
    serverIssuedAt: issuedAt,
    result,
  } as const;
  const transcript = canonicalRoutineDepositIdleProbeResponseSignatureBytes(body)!;
  const signed = {
    contractVersion: 2,
    protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
    transcriptVersion: ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
    bodyDigest: digestRoutineDepositIdleProbeResponseBody(body)!,
    signatureAlgorithm: 'ecdsa-p256-sha256',
    signatureEncoding: 'ieee-p1363-base64url',
    signerKeyId: 'routine-execution-signer-v2',
    body,
    signature: sign('sha256', transcript, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    ),
  } as const;
  return { signed, publicKeySpki: publicKey.export({ format: 'der', type: 'spki' }) };
}

describe('dormant signed routine idle probe', () => {
  it('uses an issuance-bound ID outside the v1 command namespace', () => {
    expect(routineDepositIdleProbeIdMatchesIssuedAt(requestId, issuedAt)).toBe(true);
    expect(decodeRoutineDepositIdleProbe(probe, issuedAt)).toEqual(probe);
    expect(decodeRoutineDepositCommand({ ...probe, operation: 'lease' })).toBeUndefined();
    expect(routineDepositIdleProbeIdMatchesIssuedAt(requestId, '2026-12-30T11:30:01.123Z')).toBe(
      false,
    );
    expect(
      decodeRoutineDepositIdleProbe(
        { ...probe, requestId: `${requestId.slice(0, -1)}B` },
        issuedAt,
      ),
    ).toBeUndefined();
    expect(decodeRoutineDepositIdleProbe({ ...probe, extra: true }, issuedAt)).toBeUndefined();
  });

  it('accepts only an execution-signed response bound to this probe', () => {
    const { signed, publicKeySpki } = signedResponse();
    const verified = verifySignedRoutineDepositIdleProbeResponse(
      signed,
      signed.signerKeyId,
      publicKeySpki,
      probe,
      issuedAt,
      new Date(issuedAt),
    );
    expect(verified?.body.result).toBe('idle');
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        signed,
        signed.signerKeyId,
        publicKeySpki,
        probe,
        issuedAt,
        new Date('2026-12-30T11:30:11.123Z'),
      ),
    ).toBeUndefined();
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        signed,
        signed.signerKeyId,
        publicKeySpki,
        { ...probe, workerInstanceId: randomUUID() },
        issuedAt,
        new Date(issuedAt),
      ),
    ).toBeUndefined();
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        signed,
        signed.signerKeyId,
        publicKeySpki,
        probe,
        issuedAt,
        new Date('2026-12-30T11:32:00.123Z'),
      ),
    ).toBeUndefined();
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        { ...signed, body: { ...signed.body, result: 'work_possible' } },
        signed.signerKeyId,
        publicKeySpki,
        probe,
        issuedAt,
        new Date(issuedAt),
      ),
    ).toBeUndefined();
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        signed,
        'different-signer-key',
        publicKeySpki,
        probe,
        issuedAt,
        new Date(issuedAt),
      ),
    ).toBeUndefined();
  });

  it('also signs work-possible, which requires the unchanged v1 lease', () => {
    const { signed, publicKeySpki } = signedResponse('work_possible');
    expect(
      verifySignedRoutineDepositIdleProbeResponse(
        signed,
        signed.signerKeyId,
        publicKeySpki,
        probe,
        issuedAt,
        new Date(issuedAt),
      )?.body.result,
    ).toBe('work_possible');
  });
});
