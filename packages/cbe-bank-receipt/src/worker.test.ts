import { describe, expect, it } from 'vitest';

import {
  protectDepositProofReference,
  protectReceiverAccountReference,
} from '@fetanagent/deposit-reference-protection';

import {
  runCbeBankLookupBatch,
  type CbeBankLookupCompletion,
  type CbeBankLookupJob,
} from '../dist/index.js';

const referenceSecrets = { encryptionSecret: '11'.repeat(32), fingerprintSecret: '22'.repeat(32) };
const receiverSecrets = { encryptionSecret: '33'.repeat(32), fingerprintSecret: '44'.repeat(32) };
const protectedReceiver = protectReceiverAccountReference({
  provider: 'cbe_bank',
  reference: '1000123456789',
  secrets: receiverSecrets,
});
const receiver = {
  id: 'receiver',
  version: 1,
  ciphertext: protectedReceiver.ciphertext,
  fingerprint: protectedReceiver.fingerprint,
  masked: protectedReceiver.masked,
  holderName: 'Example Receiver',
  active: true,
};

function job(index: number): CbeBankLookupJob {
  const reference = protectDepositProofReference({
    provider: 'cbe_bank',
    reference: `FT26${String(index).padStart(7, '0')}A`,
    secrets: referenceSecrets,
  });
  return {
    candidateId: `candidate-${index}`,
    leaseToken: `lease-${index}`,
    referenceCiphertext: reference.ciphertext,
    referenceFingerprint: reference.fingerprint,
    referenceMasked: reference.masked,
    receivers: [receiver],
  };
}

describe('durable CBE Bank source worker', () => {
  it('bounds 100 local claims to four concurrent reads and never returns raw identifiers', async () => {
    const jobs = Array.from({ length: 100 }, (_, index) => job(index));
    const completed: CbeBankLookupCompletion[] = [];
    const observed: Array<{ referenceMasked: string; kind: string; elapsedMs: number }> = [];
    let active = 0;
    let peak = 0;
    const count = await runCbeBankLookupBatch({
      queue: {
        claim: async () => jobs.shift(),
        complete: async (_candidateId, _leaseToken, result) => {
          completed.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 100,
      concurrency: 4,
      onResult: (result) => observed.push(result),
      lookup: async (reference, receivers) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
        expect(receivers[0]?.accountNumber).toBe('1000123456789');
        return {
          kind: 'found',
          receiverId: receivers[0]!.id,
          receiverVersion: 1,
          facts: {
            reference,
            amountMinor: 2500,
            occurredAt: '2026-12-23T11:59:00.000Z',
            receiverName: 'Example Receiver',
            receiverSuffix4: '6789',
          },
          digest: 'a'.repeat(64),
        };
      },
    });
    expect(count).toBe(100);
    expect(peak).toBe(4);
    expect(completed).toHaveLength(100);
    expect(observed).toHaveLength(100);
    expect(observed.every((result) => result.kind === 'found' && result.elapsedMs >= 0)).toBe(true);
    expect(completed.every((result) => result.kind === 'found')).toBe(true);
    expect(JSON.stringify(completed)).not.toMatch(/FT26|1000123456789/u);
    expect(JSON.stringify(observed)).not.toMatch(/FT26|1000123456789/u);
  });

  it('fails closed on a tampered protected receiver before contacting the bank', async () => {
    const original = job(1);
    const results: CbeBankLookupCompletion[] = [];
    let called = false;
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => original,
        complete: async (_candidateId, _leaseToken, result) => {
          results.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      onResult: () => {
        throw new Error('telemetry unavailable');
      },
      lookup: async () => {
        called = true;
        return { kind: 'unavailable' };
      },
    });
    expect(results).toHaveLength(1);
    expect(called).toBe(true);

    results.length = 0;
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => ({ ...original, receivers: [{ ...receiver, masked: '***0000' }] }),
        complete: async (_candidateId, _leaseToken, result) => {
          results.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      lookup: async () => {
        throw new Error('should not read');
      },
    });
    expect(results).toEqual([{ kind: 'review', reason: 'receiver_mismatch' }]);
  });
});
