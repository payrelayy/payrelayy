import {
  unprotectDepositProofReference,
  unprotectReceiverAccountReference,
  type DepositReferenceProtectionSecrets,
} from '@fetanagent/deposit-reference-protection';

import { lookupCbeBankReceipt, type CbeBankLookup } from './lookup.js';

export interface CbeBankLookupJob {
  readonly candidateId: string;
  readonly leaseToken: string;
  readonly referenceCiphertext: string;
  readonly referenceFingerprint: string;
  readonly referenceMasked: string;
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

/** Claims may run concurrently; the database owns leases and all settlement decisions. */
export async function runCbeBankLookupBatch(input: {
  readonly queue: CbeBankLookupQueue;
  readonly referenceSecrets: DepositReferenceProtectionSecrets;
  readonly receiverSecrets: DepositReferenceProtectionSecrets;
  readonly maxJobs: number;
  readonly concurrency?: number;
  readonly fetch?: typeof fetch;
  readonly lookup?: typeof lookupCbeBankReceipt;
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
        const result = await (input.lookup ?? lookupCbeBankReceipt)(
          reference,
          receivers,
          input.fetch ? { fetch: input.fetch } : {},
        );
        completion = completionFromLookup(result);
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
