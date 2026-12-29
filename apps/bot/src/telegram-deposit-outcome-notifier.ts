import { setTimeout as delay } from 'node:timers/promises';

import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import {
  TELEGRAM_CBE_BANK_PDF_ALTERNATE_TEXT,
  TELEGRAM_CBE_BANK_SUPPORT_UNAVAILABLE_TEXT,
  TELEGRAM_CBE_BANK_V2_ALTERNATE_TEXT,
  TELEGRAM_DEPOSIT_REVIEW_CORRECTION_TEXT,
  TELEGRAM_DEPOSIT_REVIEW_NEEDED_TEXT,
  TELEGRAM_PAYMENT_ALREADY_USED_TEXT,
} from './telegram-customer-copy.js';
import { processOneTelegramPaymentInstructionExpiry } from './telegram-payment-instruction-expiry.js';
import { processOneTelegramPlayerValidationOutcome } from './telegram-player-validation-notifier.js';
import { processOneTelegramReferralNotification } from './telegram-referral-notifier.js';

type Delivery = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'deposit_outcome_delivery' }
>;

// Check completed deposits promptly while keeping unrelated housekeeping at its
// existing rate. Neither interval changes delivery leases or financial authority.
const IDLE_DEPOSIT_OUTCOME_POLL_MS = 1_000;
const IDLE_HOUSEKEEPING_POLL_MS = 2_000;

export interface TelegramDepositOutcomeNotifierDependencies {
  readonly request: (action: TelegramPrivateActionEnvelope) => Promise<TelegramPrivateActionResult>;
  readonly send: (
    privateChatId: number,
    text: string,
    showDepositButton: boolean,
    showSupportButton?: boolean,
  ) => Promise<{ readonly message_id: number }>;
  readonly delete: (privateChatId: number, messageId: number) => Promise<boolean>;
  readonly sendReferral?: (
    privateChatId: number,
    text: string,
    showCreditRequest: boolean,
  ) => Promise<{ readonly message_id: number }>;
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

function formatMinorEtb(amountMinor: string): string {
  const amount = BigInt(amountMinor);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

/** Customer-safe copy: no full receipt reference, Player ID, or internal job state. */
export function presentTelegramDepositOutcome(delivery: Delivery): string | null {
  // These are interim review states, not an Owner decision. The submission
  // already received its intake acknowledgement; wait for a final outcome.
  if (['held_review', 'older_pending', 'manual_review'].includes(delivery.outcomeCode)) {
    return null;
  }
  if (delivery.outcomeCode === 'cbe_bank_pdf_alternate') {
    return TELEGRAM_CBE_BANK_PDF_ALTERNATE_TEXT;
  }
  if (delivery.outcomeCode === 'cbe_bank_v2_alternate') {
    return TELEGRAM_CBE_BANK_V2_ALTERNATE_TEXT;
  }
  if (delivery.outcomeCode === 'cbe_bank_support_unavailable') {
    return TELEGRAM_CBE_BANK_SUPPORT_UNAVAILABLE_TEXT;
  }
  if (delivery.outcomeCode === 'review_needed') {
    return TELEGRAM_DEPOSIT_REVIEW_NEEDED_TEXT;
  }
  if (delivery.outcomeCode === 'review_correction') {
    return TELEGRAM_DEPOSIT_REVIEW_CORRECTION_TEXT;
  }
  if (delivery.outcomeCode === 'checking') {
    return '⏳ Still checking your payment. We’ll update you here.';
  }
  if (delivery.outcomeCode === 'verified_waiting') {
    return '⏳ Payment verified. Crediting your Player account.';
  }
  if (delivery.outcomeCode === 'credited') {
    if (delivery.amountMinor === null) {
      return '⚠️ Deposit status is unavailable. Contact support.';
    }
    return [
      '✅ Deposit complete',
      `${formatMinorEtb(delivery.amountMinor)} ETB credited to your Player account.`,
    ].join('\n');
  }
  if (delivery.outcomeCode === 'already_used') {
    return TELEGRAM_PAYMENT_ALREADY_USED_TEXT;
  }
  if (delivery.outcomeCode === 'wrong_receiver') {
    return '❌ Deposit not credited. Payment went to a different receiver. Contact support.';
  }
  if (delivery.outcomeCode === 'invalid_reference') {
    return '❌ Deposit not credited. Check the reference or contact support.';
  }
  if (delivery.outcomeCode === 'unrelated_receipt') {
    return '❌ Deposit not credited. This receipt does not match. Contact support.';
  }
  if (delivery.outcomeCode === 'old_rejected') {
    return '❌ Deposit not credited. This payment is too old. Contact support.';
  }
  if (delivery.outcomeCode === 'rejected') {
    return '❌ Deposit not credited. Contact support if you need help.';
  }
  if (delivery.outcomeCode === 'not_credited') {
    return '⚠️ We couldn’t confirm your deposit. Contact support.';
  }
  if (delivery.outcomeCode === 'not_verified') {
    return '❌ Deposit not credited. Check the reference or contact support.';
  }
  return '⚠️ Deposit status is unavailable. Contact support.';
}

function telegramErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('error_code' in error)) return undefined;
  const code = error.error_code;
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
}

async function complete(
  dependencies: TelegramDepositOutcomeNotifierDependencies,
  delivery: Delivery,
  result: 'sent' | 'retry' | 'unavailable',
  messageId: number | null,
): Promise<void> {
  const action: TelegramPrivateActionEnvelope = {
    version: 1,
    kind: 'deposit_outcome_complete',
    notificationId: delivery.notificationId,
    leaseToken: delivery.leaseToken,
    deliveryResult: result,
    telegramMessageId: messageId,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await dependencies.request(action);
      if (response.outcome !== 'deposit_outcome_completed' || !response.accepted) {
        throw new Error('The Telegram deposit outcome acknowledgement was not accepted.');
      }
      return;
    } catch {
      if (attempt === 1) throw new Error('The Telegram deposit outcome acknowledgement failed.');
    }
  }
}

/** A single claim can produce at most one Telegram send; an ambiguous ACK may later repeat it. */
export async function processOneTelegramDepositOutcome(
  dependencies: TelegramDepositOutcomeNotifierDependencies,
): Promise<'none' | 'processed'> {
  const claimStartedAt = performance.now();
  const claimed = await dependencies.request({ version: 1, kind: 'deposit_outcome_claim' });
  if (claimed.outcome === 'deposit_outcome_none') return 'none';
  if (claimed.outcome !== 'deposit_outcome_delivery') {
    throw new Error('Unexpected Telegram deposit outcome response.');
  }
  const claimMs = Math.round(performance.now() - claimStartedAt);
  const message = presentTelegramDepositOutcome(claimed);
  if (message === null) {
    await complete(dependencies, claimed, 'unavailable', null);
    return 'processed';
  }
  let result: 'sent' | 'retry' | 'unavailable' = 'retry';
  let messageId: number | null = null;
  const sendStartedAt = performance.now();
  try {
    const sent = await dependencies.send(
      Number(claimed.privateChatId),
      message,
      ![
        'checking',
        'verified_waiting',
        'cbe_bank_pdf_alternate',
        'cbe_bank_v2_alternate',
        'cbe_bank_support_unavailable',
        'review_needed',
        'review_correction',
      ].includes(claimed.outcomeCode),
      ['cbe_bank_support_unavailable', 'review_needed', 'review_correction'].includes(
        claimed.outcomeCode,
      ),
    );
    if (!Number.isSafeInteger(sent.message_id) || sent.message_id <= 0) {
      throw new Error('Telegram returned no valid message ID.');
    }
    result = 'sent';
    messageId = sent.message_id;
  } catch (error) {
    // A customer blocking the bot cannot be retried; transient Telegram/network failures can.
    result = telegramErrorCode(error) === 403 ? 'unavailable' : 'retry';
  }
  const sendMs = Math.round(performance.now() - sendStartedAt);
  const acknowledgeStartedAt = performance.now();
  await complete(dependencies, claimed, result, messageId);
  console.info(
    JSON.stringify({
      component: 'fetanagent_bot',
      event: 'deposit_outcome_delivery_timing',
      claimMs,
      sendMs,
      acknowledgeMs: Math.round(performance.now() - acknowledgeStartedAt),
      result,
    }),
  );
  return 'processed';
}

/** Cleanup runs only after the database observes a sent status or a cancelled intake. */
export async function processOneTelegramDepositTemporaryCleanup(
  dependencies: TelegramDepositOutcomeNotifierDependencies,
): Promise<'none' | 'processed'> {
  const claimed = await dependencies.request({
    version: 1,
    kind: 'deposit_temporary_cleanup_claim',
  });
  if (claimed.outcome === 'deposit_temporary_cleanup_none') return 'none';
  if (claimed.outcome !== 'deposit_temporary_cleanup_delivery') {
    throw new Error('Unexpected Telegram temporary cleanup response.');
  }
  let deletionResult: 'deleted' | 'retry' | 'unavailable' = 'retry';
  try {
    if (await dependencies.delete(Number(claimed.privateChatId), claimed.telegramMessageId)) {
      deletionResult = 'deleted';
    }
  } catch (error) {
    deletionResult = [400, 403].includes(telegramErrorCode(error) ?? 0) ? 'unavailable' : 'retry';
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const completed = await dependencies.request({
        version: 1,
        kind: 'deposit_temporary_cleanup_complete',
        updateId: claimed.updateId,
        leaseToken: claimed.leaseToken,
        deletionResult,
      });
      if (completed.outcome !== 'deposit_temporary_cleanup_completed' || !completed.accepted) {
        throw new Error('Telegram temporary cleanup completion was not accepted.');
      }
      return 'processed';
    } catch {
      if (attempt === 1) throw new Error('Telegram temporary cleanup completion failed.');
    }
  }
  return 'processed';
}

export async function runTelegramDepositOutcomeNotifier(
  dependencies: TelegramDepositOutcomeNotifierDependencies,
  signal: AbortSignal,
): Promise<void> {
  const sleep =
    dependencies.sleep ??
    (async (milliseconds, waitSignal) => {
      await delay(milliseconds, undefined, { signal: waitSignal });
    });
  const pauseUnlessStopped = async (milliseconds: number): Promise<void> => {
    if (milliseconds <= 0 || signal.aborted) return;
    try {
      await sleep(milliseconds, signal);
    } catch {
      /* shutdown */
    }
  };
  const deliverOutcomes = async (): Promise<void> => {
    while (!signal.aborted) {
      let pause = 0;
      try {
        pause =
          (await processOneTelegramDepositOutcome(dependencies)) === 'none'
            ? IDLE_DEPOSIT_OUTCOME_POLL_MS
            : 0;
      } catch {
        console.warn('Telegram deposit outcome delivery is temporarily unavailable.');
        pause = 5_000;
      }
      await pauseUnlessStopped(pause);
    }
  };
  const processHousekeeping = async (): Promise<void> => {
    while (!signal.aborted) {
      let pause = 0;
      try {
        const playerValidation = await processOneTelegramPlayerValidationOutcome(dependencies);
        const referral = dependencies.sendReferral
          ? await processOneTelegramReferralNotification({
              request: dependencies.request,
              send: dependencies.sendReferral,
            })
          : 'none';
        const cleanup = await processOneTelegramDepositTemporaryCleanup(dependencies);
        const instruction = await processOneTelegramPaymentInstructionExpiry({
          request: dependencies.request,
          delete: dependencies.delete,
        });
        pause =
          playerValidation === 'none' &&
          referral === 'none' &&
          cleanup === 'none' &&
          instruction === 'none'
            ? IDLE_HOUSEKEEPING_POLL_MS
            : 0;
      } catch {
        console.warn('Telegram notification housekeeping is temporarily unavailable.');
        pause = 5_000;
      }
      await pauseUnlessStopped(pause);
    }
  };
  await Promise.all([deliverOutcomes(), processHousekeeping()]);
}
