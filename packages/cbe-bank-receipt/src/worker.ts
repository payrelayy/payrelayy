import {
  unprotectCbeBankV2Token,
  unprotectDepositProofReference,
  unprotectReceiverAccountReference,
  type DepositReferenceProtectionSecrets,
} from '@fetanagent/deposit-reference-protection';

import {
  lookupCbeBankReceipt,
  type CbeBankLookup,
  type CbeBankReceiverRevision,
} from './lookup.js';
import { lookupCbeBankV2Receipt, type CbeBankV2Lookup } from './v2.js';

export interface CbeBankLookupJob {
  readonly candidateId: string;
  readonly leaseToken: string;
  readonly referenceCiphertext: string;
  readonly referenceFingerprint: string;
  readonly referenceMasked: string;
  readonly v2TokenCiphertext?: string | null;
  readonly v2TokenFingerprint?: string | null;
  /** The v3 claim selects the source even when a prior v2 token remains immutable. */
  readonly sourceKind?: 'pdf' | 'v2';
  readonly receivers: readonly {
    readonly id: string;
    readonly version: number;
    readonly ciphertext: string;
    readonly fingerprint: string;
    readonly masked: string;
    readonly holderName: string;
    readonly active: boolean;
  }[];
}

export type CbeBankLookupCompletion =
  | {
      readonly kind: 'found' | 'old_receiver';
      readonly receiverId: string;
      readonly receiverVersion: number;
      readonly amountMinor: number;
      readonly occurredAt: string;
      readonly pdfSha256: string;
    }
  | { readonly kind: 'not_found_yet' | 'unavailable' }
  | {
      readonly kind: 'review';
      readonly reason:
        | 'ambiguous'
        | 'conflicting_facts'
        | 'receiver_mismatch'
        | 'confirmed_wrong_receiver'
        | 'parse';
    };

export interface CbeBankLookupQueue {
  claim(): Promise<CbeBankLookupJob | undefined>;
  complete(
    candidateId: string,
    leaseToken: string,
    completion: CbeBankLookupCompletion,
  ): Promise<void>;
}

function completionFromLookup(result: CbeBankLookup): CbeBankLookupCompletion {
  if (result.kind === 'found' || result.kind === 'old_receiver')
    return {
      kind: result.kind,
      receiverId: result.receiverId,
      receiverVersion: result.receiverVersion,
      amountMinor: result.facts.amountMinor,
      occurredAt: result.facts.occurredAt,
      pdfSha256: result.digest,
    };
  return result;
}

function sameName(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value
      .normalize('NFKC')
      .toLocaleLowerCase('en-US')
      .replace(/[.'-]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();
  return normalize(left) === normalize(right);
}

function validReceivers(receivers: readonly CbeBankReceiverRevision[]): boolean {
  return (
    receivers.length >= 1 &&
    receivers.length <= 8 &&
    receivers.filter((receiver) => receiver.active).length === 1 &&
    new Set(receivers.map((receiver) => receiver.accountNumber.slice(-8))).size ===
      receivers.length &&
    receivers.every(
      (receiver) =>
        /^1000[0-9]{9}$/u.test(receiver.accountNumber) &&
        receiver.id.length > 0 &&
        Number.isSafeInteger(receiver.version) &&
        receiver.version >= 1 &&
        receiver.holderName.trim().length >= 3,
    )
  );
}

function completionFromV2(
  result: CbeBankV2Lookup,
  reference: string,
  receivers: readonly CbeBankReceiverRevision[],
): CbeBankLookupCompletion {
  if (result.kind === 'found') {
    if (result.facts.reference !== reference)
      return { kind: 'review', reason: 'conflicting_facts' };
    if (!validReceivers(receivers)) return { kind: 'review', reason: 'receiver_mismatch' };
    const matches = receivers.filter(
      (receiver) =>
        receiver.accountNumber.slice(-4) === result.facts.receiverSuffix4 &&
        sameName(receiver.holderName, result.facts.receiverName),
    );
    if (matches.length > 1) return { kind: 'review', reason: 'ambiguous' };
    const receiver = matches[0];
    if (!receiver)
      return {
        kind: 'review',
        reason: receivers.some(
          (known) => known.accountNumber.slice(-4) === result.facts.receiverSuffix4,
        )
          ? 'receiver_mismatch'
          : 'confirmed_wrong_receiver',
      };
    return {
      kind: receiver.active ? 'found' : 'old_receiver',
      receiverId: receiver.id,
      receiverVersion: receiver.version,
      amountMinor: result.facts.amountMinor,
      occurredAt: result.facts.occurredAt,
      // The live SQL column retains this name; for v2 it stores the bank JSON digest.
      pdfSha256: result.digest,
    };
  }
  if (result.kind === 'review')
    return {
      kind: 'review',
      reason:
        result.reason === 'conflicting_facts' || result.reason === 'bank_status'
          ? 'conflicting_facts'
          : 'parse',
    };
  return result.kind === 'invalid' ? { kind: 'review', reason: 'parse' } : result;
}

/** Claims may run concurrently; the database owns leases and all settlement decisions. */
export async function runCbeBankLookupBatch(input: {
  readonly queue: CbeBankLookupQueue;
  readonly referenceSecrets: DepositReferenceProtectionSecrets;
  readonly receiverSecrets: DepositReferenceProtectionSecrets;
  readonly maxJobs: number;
  readonly concurrency?: number;
  readonly fetch?: typeof fetch;
  readonly lookup?: typeof lookupCbeBankReceipt;
  readonly v2Lookup?: typeof lookupCbeBankV2Receipt;
  readonly onResult?: (result: {
    readonly referenceMasked: string;
    readonly kind: CbeBankLookupCompletion['kind'];
    readonly elapsedMs: number;
  }) => void;
}): Promise<number> {
  const concurrency = input.concurrency ?? 4;
  if (
    !Number.isSafeInteger(input.maxJobs) ||
    input.maxJobs < 1 ||
    input.maxJobs > 100 ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4
  ) {
    throw new Error('CBE Bank lookup batch configuration is unavailable.');
  }
  let issued = 0;
  let claimed = 0;
  const runLane = async () => {
    for (;;) {
      if (issued >= input.maxJobs) return;
      issued++;
      const job = await input.queue.claim();
      if (!job) return;
      claimed++;
      const startedAt = performance.now();
      let completion: CbeBankLookupCompletion;
      try {
        const reference = unprotectDepositProofReference({
          provider: 'cbe_bank',
          ciphertext: job.referenceCiphertext,
          fingerprint: job.referenceFingerprint,
          masked: job.referenceMasked,
          secrets: input.referenceSecrets,
        });
        const receivers = job.receivers.map((receiver) => ({
          id: receiver.id,
          version: receiver.version,
          accountNumber: unprotectReceiverAccountReference({
            provider: 'cbe_bank',
            ciphertext: receiver.ciphertext,
            fingerprint: receiver.fingerprint,
            masked: receiver.masked,
            secrets: input.receiverSecrets,
          }),
          holderName: receiver.holderName,
          active: receiver.active,
        }));
        const hasV2Token = job.v2TokenCiphertext != null || job.v2TokenFingerprint != null;
        if (job.sourceKind === 'pdf' && hasV2Token) {
          completion = { kind: 'review', reason: 'conflicting_facts' };
        } else if (job.sourceKind === 'v2' || (job.sourceKind === undefined && hasV2Token)) {
          if (
            typeof job.v2TokenCiphertext !== 'string' ||
            typeof job.v2TokenFingerprint !== 'string'
          ) {
            completion = { kind: 'review', reason: 'conflicting_facts' };
          } else {
            const token = unprotectCbeBankV2Token({
              ciphertext: job.v2TokenCiphertext,
              fingerprint: job.v2TokenFingerprint,
              referenceFingerprint: job.referenceFingerprint,
              secrets: input.referenceSecrets,
            });
            const result = await (input.v2Lookup ?? lookupCbeBankV2Receipt)(
              `https://mbreciept.cbe.com.et/${token}`,
              { expectedReference: reference, ...(input.fetch ? { fetch: input.fetch } : {}) },
            );
            completion = completionFromV2(result, reference, receivers);
          }
        } else {
          const result = await (input.lookup ?? lookupCbeBankReceipt)(
            reference,
            receivers,
            input.fetch ? { fetch: input.fetch } : {},
          );
          completion = completionFromLookup(result);
        }
      } catch {
        completion = { kind: 'review', reason: 'receiver_mismatch' };
      }
      await input.queue.complete(job.candidateId, job.leaseToken, completion);
      try {
        input.onResult?.({
          referenceMasked: job.referenceMasked,
          kind: completion.kind,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
      } catch {
        // Telemetry must not change a completed source lookup.
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => runLane()));
  return claimed;
}
