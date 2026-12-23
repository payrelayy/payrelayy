import type {
  PaymentEvidenceReader,
  PaymentEvidenceLookup,
  PaymentEvidenceQuery,
} from '@fetanagent/contracts';
import { EtbAmount } from '@fetanagent/domain';

import { lookupCbeBankReceipt, type CbeBankReceiverRevision } from './lookup.js';

/** Bank-issued receipt lookup is the source; customer proof supplies only its FT candidate. */
export function createCbeBankEvidenceReader(
  receiverRevisions: readonly CbeBankReceiverRevision[],
  dependencies: Parameters<typeof lookupCbeBankReceipt>[2] = {},
  now: () => Date = () => new Date(),
): PaymentEvidenceReader {
  return Object.freeze({
    paymentMethodCode: 'cbe_bank',
    async findEvidence(query: PaymentEvidenceQuery): Promise<PaymentEvidenceLookup> {
      if (
        query.paymentMethodCode !== 'cbe_bank' ||
        query.referenceCandidates.length !== 1 ||
        !receiverRevisions.some(
          (receiver) =>
            receiver.active &&
            receiver.id === query.receiverAccountId &&
            receiver.version === query.receiverAccountVersion,
        )
      )
        return { outcome: 'ambiguous', reason: 'conflicting_facts' };
      const result = await lookupCbeBankReceipt(
        query.referenceCandidates[0]!,
        receiverRevisions,
        dependencies,
      );
      if (result.kind === 'not_found_yet') return { outcome: 'not_found_yet' };
      if (result.kind === 'unavailable') return { outcome: 'unavailable', reason: 'network' };
      if (result.kind === 'old_receiver')
        return { outcome: 'ambiguous', reason: 'conflicting_facts' };
      if (result.kind === 'review')
        return result.reason === 'parse'
          ? { outcome: 'unavailable', reason: 'parse' }
          : { outcome: 'ambiguous', reason: 'conflicting_facts' };
      if (
        result.receiverId !== query.receiverAccountId ||
        result.receiverVersion !== query.receiverAccountVersion
      )
        return { outcome: 'ambiguous', reason: 'conflicting_facts' };
      const retrievedAt = now();
      if (!Number.isFinite(retrievedAt.getTime()))
        return { outcome: 'unavailable', reason: 'source' };
      return {
        outcome: 'found',
        evidence: {
          canonicalReference: result.facts.reference,
          amount: EtbAmount.fromMinor(result.facts.amountMinor),
          matchedReceiverAccountId: result.receiverId,
          matchedReceiverAccountVersion: result.receiverVersion,
          occurredAt: new Date(result.facts.occurredAt),
          retrievedAt,
          evidenceSource: 'provider_receipt_lookup',
          // A fetched bank-issued VAT/customer transfer receipt is the final source artifact.
          // This represents receipt semantics, not a fabricated printed "Completed" field.
          providerFinalStatus: 'completed',
          adapterVersion: 'cbe-bank-vat-receipt-v1',
          normalizationVersion: 'cbe-bank-ft-v1',
          evidenceDigest: result.digest,
        },
      };
    },
  });
}
