import { describe, expect, it } from 'vitest';

import { protectCbeBankV2Token, unprotectCbeBankV2Token } from './cbe-bank-v2-token.js';

const secrets = { encryptionSecret: 'a'.repeat(64), fingerprintSecret: 'b'.repeat(64) };
const referenceFingerprint = 'c'.repeat(64);

describe('protected CBE Bank v2 source token', () => {
  it('preserves the case-sensitive bank token and binds it to the FT fingerprint', () => {
    const token = 'v2-AbCdEfGhIjKlMnOp';
    const first = protectCbeBankV2Token({ token, referenceFingerprint, secrets });
    const second = protectCbeBankV2Token({ token, referenceFingerprint, secrets });
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(unprotectCbeBankV2Token({ ...first, referenceFingerprint, secrets })).toBe(token);
    expect(() =>
      unprotectCbeBankV2Token({ ...first, referenceFingerprint: 'd'.repeat(64), secrets }),
    ).toThrow('CBE Bank v2 token protection is unavailable.');
  });

  it('rejects malformed and tampered tokens', () => {
    expect(() =>
      protectCbeBankV2Token({ token: 'https://example.com/x', referenceFingerprint, secrets }),
    ).toThrow();
    const protectedToken = protectCbeBankV2Token({
      token: 'v2-AbCdEfGhIjKlMnOp',
      referenceFingerprint,
      secrets,
    });
    expect(() =>
      unprotectCbeBankV2Token({
        ...protectedToken,
        fingerprint: '0'.repeat(64),
        referenceFingerprint,
        secrets,
      }),
    ).toThrow();
  });
});
