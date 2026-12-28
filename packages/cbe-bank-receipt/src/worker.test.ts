import { describe, expect, it } from 'vitest';

import {
  protectCbeBankV2Token,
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

function v2Job(index: number, receivers = [receiver]): CbeBankLookupJob {
  const base = job(index);
  const token = protectCbeBankV2Token({
    token: 'v2-AbCdEfGhIjKlMnOpQrSt',
    referenceFingerprint: base.referenceFingerprint,
    secrets: referenceSecrets,
  });
  return {
    ...base,
    v2TokenCiphertext: token.ciphertext,
    v2TokenFingerprint: token.fingerprint,
    receivers,
  };
}

function bankFacts(reference: string, receiverSuffix4 = '6789', receiverName = 'Example Receiver') {
  return {
    reference,
    amountMinor: 20_000,
    occurredAt: '2026-12-27T15:04:00.000Z',
    receiverName,
    receiverSuffix4,
  };
}

describe('durable CBE Bank source worker', () => {
  it('honors an explicit source selector and fails closed on a missing v2 token', async () => {
    const results: CbeBankLookupCompletion[] = [];
    let pdfCalls = 0;
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => ({ ...job(1), sourceKind: 'pdf' }),
        complete: async (_candidateId, _leaseToken, result) => {
          results.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      lookup: async () => {
        pdfCalls++;
        return { kind: 'unavailable' };
      },
      v2Lookup: async () => {
        throw new Error('The PDF-selected job must not use v2');
      },
    });
    expect(pdfCalls).toBe(1);
    expect(results).toEqual([{ kind: 'unavailable' }]);

    results.length = 0;
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => ({ ...job(2), sourceKind: 'v2' }),
        complete: async (_candidateId, _leaseToken, result) => {
          results.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      lookup: async () => {
        throw new Error('A v2-selected job must not use PDF');
      },
      v2Lookup: async () => {
        throw new Error('A missing protected token must not be fetched');
      },
    });
    expect(results).toEqual([{ kind: 'review', reason: 'conflicting_facts' }]);
  });

  it('uses a protected v2 token and bank JSON facts without trying the PDF service', async () => {
    const completed: CbeBankLookupCompletion[] = [];
    let pdfCalls = 0;
    const reference = 'FT260000001A';
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => ({ ...v2Job(1), sourceKind: 'v2' }),
        complete: async (_candidateId, _leaseToken, result) => {
          completed.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      lookup: async () => {
        pdfCalls++;
        return { kind: 'unavailable' };
      },
      v2Lookup: async (url, options) => {
        expect(url).toBe('https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOpQrSt');
        expect(options.expectedReference).toBe(reference);
        return { kind: 'found', facts: bankFacts(reference), digest: 'a'.repeat(64) };
      },
    });
    expect(pdfCalls).toBe(0);
    expect(completed).toEqual([
      {
        kind: 'found',
        receiverId: receiver.id,
        receiverVersion: receiver.version,
        amountMinor: 20_000,
        occurredAt: '2026-12-27T15:04:00.000Z',
        pdfSha256: 'a'.repeat(64),
      },
    ]);
    expect(JSON.stringify(completed)).not.toMatch(/FT260000001A|v2-AbCdEf/u);
  });

  it('keeps a v2 receipt for a previous receiver out of automatic credit', async () => {
    const newAccount = protectReceiverAccountReference({
      provider: 'cbe_bank',
      reference: '1000123450000',
      secrets: receiverSecrets,
    });
    const current = {
      ...receiver,
      id: 'current',
      ciphertext: newAccount.ciphertext,
      fingerprint: newAccount.fingerprint,
      masked: newAccount.masked,
    };
    const completed: CbeBankLookupCompletion[] = [];
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => v2Job(2, [current, { ...receiver, active: false }]),
        complete: async (_candidateId, _leaseToken, result) => {
          completed.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      v2Lookup: async (_url, options) => ({
        kind: 'found',
        facts: bankFacts(options.expectedReference!),
        digest: 'b'.repeat(64),
      }),
      lookup: async () => {
        throw new Error('PDF fallback must not run');
      },
    });
    expect(completed[0]).toMatchObject({
      kind: 'old_receiver',
      receiverId: receiver.id,
      receiverVersion: receiver.version,
    });
  });

  it('holds ambiguous or mismatched v2 receivers', async () => {
    const collidingAccount = protectReceiverAccountReference({
      provider: 'cbe_bank',
      reference: '1000987656789',
      secrets: receiverSecrets,
    });
    const historical = {
      ...receiver,
      id: 'old',
      active: false,
      ciphertext: collidingAccount.ciphertext,
      fingerprint: collidingAccount.fingerprint,
      masked: collidingAccount.masked,
    };
    for (const [receivers, suffix, name, reason] of [
      [[receiver, historical], '6789', 'Example Receiver', 'ambiguous'],
      [[receiver], '0000', 'Example Receiver', 'confirmed_wrong_receiver'],
      [[receiver], '6789', 'Different Receiver', 'receiver_mismatch'],
    ] as const) {
      const completed: CbeBankLookupCompletion[] = [];
      await runCbeBankLookupBatch({
        queue: {
          claim: async () => v2Job(3, [...receivers]),
          complete: async (_candidateId, _leaseToken, result) => {
            completed.push(result);
          },
        },
        referenceSecrets,
        receiverSecrets,
        maxJobs: 1,
        v2Lookup: async (_url, options) => ({
          kind: 'found',
          facts: bankFacts(options.expectedReference!, suffix, name),
          digest: 'c'.repeat(64),
        }),
        lookup: async () => {
          throw new Error('PDF fallback must not run');
        },
      });
      expect(completed).toEqual([{ kind: 'review', reason }]);
    }
  });

  it('holds conflicting FTs, unavailable v2 source, and protected-token tampering without PDF fallback', async () => {
    const outcomes = [
      { kind: 'found' as const, facts: bankFacts('FT260000009A'), digest: 'd'.repeat(64) },
      { kind: 'review' as const, reason: 'conflicting_facts' as const },
      { kind: 'review' as const, reason: 'bank_status' as const },
      { kind: 'unavailable' as const },
      { kind: 'not_found_yet' as const },
    ];
    const expected = [
      { kind: 'review', reason: 'conflicting_facts' },
      { kind: 'review', reason: 'conflicting_facts' },
      { kind: 'review', reason: 'conflicting_facts' },
      { kind: 'unavailable' },
      { kind: 'not_found_yet' },
    ];
    for (const [index, outcome] of outcomes.entries()) {
      const completed: CbeBankLookupCompletion[] = [];
      await runCbeBankLookupBatch({
        queue: {
          claim: async () => v2Job(index + 4),
          complete: async (_candidateId, _leaseToken, result) => {
            completed.push(result);
          },
        },
        referenceSecrets,
        receiverSecrets,
        maxJobs: 1,
        v2Lookup: async () => outcome,
        lookup: async () => {
          throw new Error('PDF fallback must not run');
        },
      });
      expect(completed).toEqual([expected[index]]);
    }
    const original = v2Job(9);
    const completed: CbeBankLookupCompletion[] = [];
    await runCbeBankLookupBatch({
      queue: {
        claim: async () => ({ ...original, v2TokenFingerprint: 'a'.repeat(64) }),
        complete: async (_candidateId, _leaseToken, result) => {
          completed.push(result);
        },
      },
      referenceSecrets,
      receiverSecrets,
      maxJobs: 1,
      v2Lookup: async () => {
        throw new Error('Tampered token must not be used');
      },
      lookup: async () => {
        throw new Error('PDF fallback must not run');
      },
    });
    expect(completed[0]?.kind).toBe('review');
  });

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
