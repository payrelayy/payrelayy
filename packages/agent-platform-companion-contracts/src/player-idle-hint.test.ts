import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
  AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
  AGENT_PLATFORM_COMPANION_NO_MONEY_SAFETY,
  AGENT_PLATFORM_COMPANION_PLAYER_IDLE_HINT_TRANSCRIPT_VERSION,
  AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
  AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
  AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
  canonicalCompanionPlayerIdleHintSignatureBytes,
  decodeCompanionPlayerIdleHintBody,
  decodeSignedCompanionPlayerIdleHint,
  digestCompanionPlayerIdleHintBody,
  verifySignedCompanionPlayerIdleHint,
  type CompanionPlayerIdleHintBody,
} from './index.js';

const issuedAt = '2026-12-30T12:00:00.000Z';
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicKey = Buffer.from(keys.publicKey.export({ format: 'der', type: 'spki' }));
const body: CompanionPlayerIdleHintBody = {
  contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
  protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
  requestId: 'pv2_1798632000000_AQEBAQEBAQEBAQEBAQEBAQ',
  requestBodyDigest: `sha256:${'a'.repeat(64)}`,
  certificateId: 'certificate-0001',
  deviceId: 'device-0001',
  deviceKeyId: 'device-key-0001',
  platformCode: 'kemerbet',
  state: 'idle',
  issuedAt,
  expiresAt: '2026-12-30T12:00:05.000Z',
  ...AGENT_PLATFORM_COMPANION_NO_MONEY_SAFETY,
};

function signedHint(selectedBody: CompanionPlayerIdleHintBody = body) {
  const bodyDigest = digestCompanionPlayerIdleHintBody(selectedBody)!;
  const transcript = canonicalCompanionPlayerIdleHintSignatureBytes(
    selectedBody,
    'server-signing-key-0001',
  )!;
  return {
    contractVersion: AGENT_PLATFORM_COMPANION_CONTRACT_VERSION,
    protocolMode: AGENT_PLATFORM_COMPANION_PROTOCOL_MODE,
    transcriptVersion: AGENT_PLATFORM_COMPANION_PLAYER_IDLE_HINT_TRANSCRIPT_VERSION,
    bodyDigestAlgorithm: AGENT_PLATFORM_COMPANION_DIGEST_ALGORITHM,
    bodyDigest,
    signatureAlgorithm: AGENT_PLATFORM_COMPANION_SIGNATURE_ALGORITHM,
    signatureEncoding: AGENT_PLATFORM_COMPANION_SIGNATURE_ENCODING,
    signerKeyId: 'server-signing-key-0001',
    body: selectedBody,
    signature: sign('sha256', transcript, {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
  };
}

describe('signed stateless Player idle hint', () => {
  it('verifies a bounded, request-bound idle hint with the pinned server key', () => {
    const hint = signedHint();
    expect(decodeSignedCompanionPlayerIdleHint(hint)?.body).toEqual(body);
    expect(verifySignedCompanionPlayerIdleHint(hint, publicKey)).toBe(true);
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(
      verifySignedCompanionPlayerIdleHint(
        hint,
        Buffer.from(other.publicKey.export({ format: 'der', type: 'spki' })),
      ),
    ).toBe(false);
  });

  it('rejects altered state, request binding, signature, and extended lifetime', () => {
    const hint = signedHint();
    expect(
      verifySignedCompanionPlayerIdleHint(
        { ...hint, body: { ...hint.body, state: 'work_possible' } },
        publicKey,
      ),
    ).toBe(false);
    expect(
      verifySignedCompanionPlayerIdleHint(
        { ...hint, body: { ...hint.body, requestBodyDigest: `sha256:${'b'.repeat(64)}` } },
        publicKey,
      ),
    ).toBe(false);
    expect(
      verifySignedCompanionPlayerIdleHint(
        { ...hint, signature: Buffer.alloc(64).toString('base64url') },
        publicKey,
      ),
    ).toBe(false);
    expect(
      decodeCompanionPlayerIdleHintBody({
        ...body,
        expiresAt: '2026-12-30T12:00:11.000Z',
      }),
    ).toBeUndefined();
  });
});
