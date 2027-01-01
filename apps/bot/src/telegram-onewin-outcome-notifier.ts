import { setTimeout as delay } from 'node:timers/promises';

import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';

import { TELEGRAM_DEPOSIT_REVIEW_NEEDED_TEXT } from './telegram-customer-copy.js';

type Delivery = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'onewin_outcome_delivery' }
>;

const IDLE_POLL_MS = 1_000;
const ERROR_POLL_MS = 5_000;
const ONEWIN_CORRECTION_NEEDED_TEXT =
  '⚠️ We confirmed your payment, but 1win could not find that User ID. Please enter the correct 1win User ID twice here. Do not pay again. Contact /support if you need help.';

export interface TelegramOnewinOutcomeNotifierDependencies {
  readonly request: (action: TelegramPrivateActionEnvelope) => Promise<TelegramPrivateActionResult>;
  /** A review notice must have a working Support button before it is sent. */
  readonly send: (
    privateChatId: number,
    text: string,
    showSupportButton: boolean,
  ) => Promise<{ readonly message_id: number }>;
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

function formatMinorEtb(amountMinor: string): string {
  const amount = BigInt(amountMinor);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

/** Only the separate, durable 1win outbox can request these final customer messages. */
export function presentTelegramOnewinOutcome(delivery: Delivery): string {
  if (delivery.platformCode !== 'onewin') throw new Error('Wrong platform outcome delivery.');
  if (
    delivery.outcomeCode === 'source_unavailable' ||
    delivery.outcomeCode === 'sms_source_unavailable' ||
    delivery.outcomeCode === 'bank_settlement_unavailable'
  ) {
    if (delivery.amountMinor !== null || delivery.showSupportButton !== true)
      throw new Error('Invalid 1win source outcome delivery.');
    return '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.';
  }
  if (delivery.outcomeCode === 'duplicate_payment') {
    if (delivery.amountMinor !== null || delivery.showSupportButton !== true)
      throw new Error('Invalid 1win duplicate outcome delivery.');
    return '⚠️ This reference is already used or being reviewed. Do not pay again. Contact /support.';
  }
  if (delivery.outcomeCode === 'review_needed') {
    if (delivery.amountMinor !== null || delivery.showSupportButton !== true)
      throw new Error('Invalid 1win review outcome delivery.');
    return TELEGRAM_DEPOSIT_REVIEW_NEEDED_TEXT;
  }
  if (delivery.outcomeCode === 'correction_needed') {
    if (delivery.amountMinor !== null || delivery.showSupportButton !== true)
      throw new Error('Invalid 1win correction outcome delivery.');
    return ONEWIN_CORRECTION_NEEDED_TEXT;
  }
  if (delivery.outcomeCode === 'rejected') {
    if (delivery.amountMinor !== null || delivery.showSupportButton !== true)
      throw new Error('Invalid 1win rejected outcome delivery.');
    return '❌ Deposit not credited after review. Please contact support.';
  }
  if (
    delivery.outcomeCode !== 'credited' ||
    delivery.showSupportButton !== false ||
    delivery.amountMinor === null ||
    !/^[1-9][0-9]*$/u.test(delivery.amountMinor)
  )
    throw new Error('Invalid 1win credited outcome delivery.');
  return [
    '✅ Deposit complete',
    `${formatMinorEtb(delivery.amountMinor)} ETB credited to your 1win account.`,
  ].join('\n');
}

function telegramErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('error_code' in error)) return undefined;
  const code = error.error_code;
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
}

async function complete(
  dependencies: TelegramOnewinOutcomeNotifierDependencies,
  delivery: Delivery,
  result: 'sent' | 'retry' | 'unavailable',
  messageId: number | null,
): Promise<void> {
  const action: TelegramPrivateActionEnvelope = {
    version: 1,
    kind: 'onewin_outcome_complete',
    notificationId: delivery.notificationId,
    leaseToken: delivery.leaseToken,
    deliveryResult: result,
    telegramMessageId: messageId,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await dependencies.request(action);
      if (response.outcome !== 'onewin_outcome_completed' || !response.accepted)
        throw new Error('The 1win outcome acknowledgement was not accepted.');
      return;
    } catch {
      if (attempt === 1) throw new Error('The 1win outcome acknowledgement failed.');
    }
  }
}

/** A leased claim causes no more than one Telegram send in this process. */
export async function processOneTelegramOnewinOutcome(
  dependencies: TelegramOnewinOutcomeNotifierDependencies,
): Promise<'none' | 'processed'> {
  const claimed = await dependencies.request({ version: 1, kind: 'onewin_outcome_claim' });
  if (claimed.outcome === 'onewin_outcome_none') return 'none';
  if (claimed.outcome !== 'onewin_outcome_delivery')
    throw new Error('Unexpected 1win outcome claim response.');

  const message = presentTelegramOnewinOutcome(claimed);
  let result: 'sent' | 'retry' | 'unavailable' = 'retry';
  let messageId: number | null = null;
  try {
    const sent = await dependencies.send(
      Number(claimed.privateChatId),
      message,
      claimed.showSupportButton,
    );
    if (!Number.isSafeInteger(sent.message_id) || sent.message_id <= 0)
      throw new Error('Telegram returned no valid message ID.');
    result = 'sent';
    messageId = sent.message_id;
  } catch (error) {
    // Blocked chats cannot be reached; transient transport or Support-link failures can retry.
    result = telegramErrorCode(error) === 403 ? 'unavailable' : 'retry';
  }
  await complete(dependencies, claimed, result, messageId);
  return 'processed';
}

export async function runTelegramOnewinOutcomeNotifier(
  dependencies: TelegramOnewinOutcomeNotifierDependencies,
  signal: AbortSignal,
): Promise<void> {
  const sleep =
    dependencies.sleep ??
    (async (milliseconds, waitSignal) => {
      await delay(milliseconds, undefined, { signal: waitSignal });
    });
  while (!signal.aborted) {
    let pause = 0;
    try {
      pause = (await processOneTelegramOnewinOutcome(dependencies)) === 'none' ? IDLE_POLL_MS : 0;
    } catch {
      console.warn('Telegram 1win outcome delivery is temporarily unavailable.');
      pause = ERROR_POLL_MS;
    }
    if (pause > 0 && !signal.aborted) {
      try {
        await sleep(pause, signal);
      } catch {
        /* shutdown */
      }
    }
  }
}
