import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import type { DepositReferenceProtectionSecrets } from './index.js';

const TOKEN = /^v2-[A-Za-z0-9_-]{16,64}$/u;
const FINGERPRINT = /^[0-9a-f]{64}$/u;
const SECRET = /^[0-9a-f]{64}$/u;
const CIPHERTEXT =
  /^cbe-bank-v2-token-v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{26,90})$/u;
const AAD = 'fetanagent:cbe-bank-v2-token:v1';

function keys(secrets: DepositReferenceProtectionSecrets): {
  readonly encryption: Buffer;
  readonly fingerprint: Buffer;
} {
  if (
    !SECRET.test(secrets.encryptionSecret) ||
    !SECRET.test(secrets.fingerprintSecret) ||
    secrets.encryptionSecret === secrets.fingerprintSecret
  )
    throw new Error('CBE Bank v2 token protection is unavailable.');
  return {
    encryption: createHmac('sha256', Buffer.from(secrets.encryptionSecret, 'hex'))
      .update('fetanagent:cbe-bank-v2-token:encryption-key:v1')
      .digest(),
    fingerprint: createHmac('sha256', Buffer.from(secrets.fingerprintSecret, 'hex'))
      .update('fetanagent:cbe-bank-v2-token:fingerprint-key:v1')
      .digest(),
  };
}

function tokenFingerprint(token: string, referenceFingerprint: string, key: Buffer): string {
  return createHmac('sha256', key)
    .update('fetanagent:cbe-bank-v2-token:fingerprint-input:v1\n')
    .update(referenceFingerprint)
    .update('\n')
    .update(token)
    .digest('hex');
}

/** Encrypts a case-sensitive bank token, bound to the canonical FT fingerprint. */
export function protectCbeBankV2Token(input: {
  readonly token: string;
  readonly referenceFingerprint: string;
  readonly secrets: DepositReferenceProtectionSecrets;
}): { readonly ciphertext: string; readonly fingerprint: string } {
  if (!TOKEN.test(input.token) || !FINGERPRINT.test(input.referenceFingerprint))
    throw new Error('CBE Bank v2 token protection is unavailable.');
  const derived = keys(input.secrets);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derived.encryption, nonce);
    cipher.setAAD(Buffer.from(`${AAD}\n${input.referenceFingerprint}`));
    const encrypted = Buffer.concat([cipher.update(input.token, 'utf8'), cipher.final()]);
    return {
      ciphertext: `cbe-bank-v2-token-v1.${nonce.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`,
      fingerprint: tokenFingerprint(input.token, input.referenceFingerprint, derived.fingerprint),
    };
  } catch {
    throw new Error('CBE Bank v2 token protection is unavailable.');
  } finally {
    derived.encryption.fill(0);
    derived.fingerprint.fill(0);
  }
}

/** Opens only a token recorded for the same canonical FT. */
export function unprotectCbeBankV2Token(input: {
  readonly ciphertext: string;
  readonly fingerprint: string;
  readonly referenceFingerprint: string;
  readonly secrets: DepositReferenceProtectionSecrets;
}): string {
  const match = CIPHERTEXT.exec(input.ciphertext);
  if (
    !match ||
    !FINGERPRINT.test(input.fingerprint) ||
    !FINGERPRINT.test(input.referenceFingerprint)
  )
    throw new Error('CBE Bank v2 token protection is unavailable.');
  const derived = keys(input.secrets);
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      derived.encryption,
      Buffer.from(match[1]!, 'base64url'),
    );
    decipher.setAAD(Buffer.from(`${AAD}\n${input.referenceFingerprint}`));
    decipher.setAuthTag(Buffer.from(match[2]!, 'base64url'));
    const token = Buffer.concat([
      decipher.update(Buffer.from(match[3]!, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const expected = tokenFingerprint(token, input.referenceFingerprint, derived.fingerprint);
    if (
      !TOKEN.test(token) ||
      !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(input.fingerprint, 'hex'))
    )
      throw new Error();
    return token;
  } catch {
    throw new Error('CBE Bank v2 token protection is unavailable.');
  } finally {
    derived.encryption.fill(0);
    derived.fingerprint.fill(0);
  }
}
