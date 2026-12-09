import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';

type Delivery = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'referral_notification_delivery' }
>;

export interface TelegramReferralNotifierDependencies {
  readonly request: (action: TelegramPrivateActionEnvelope) => Promise<TelegramPrivateActionResult>;
  readonly send: (
    privateChatId: number,
    text: string,
    showCreditRequest: boolean,
  ) => Promise<{ readonly message_id: number }>;
}

function etb(minor: string): string {
  const amount = BigInt(minor);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

/** A private customer message contains no invited user, Player ID, or payment reference. */
export function presentTelegramReferralNotification(delivery: Delivery): {
  readonly text: string;
  readonly showCreditRequest: boolean;
} {
  if (delivery.outcomeCode === 'earned')
    return {
      text: `🎁 You earned ${etb(delivery.amountMinor)} ETB from an eligible invite.\n\nYour balance is ${etb(delivery.availableMinor)} ETB`,
      showCreditRequest: delivery.canRequestCredit,
    };
  if (delivery.outcomeCode === 'credited')
    return {
      text: `✅ ${etb(delivery.amountMinor)} ETB reward credited to your Player account.`,
      showCreditRequest: false,
    };
  return {
    text: `Your ${etb(delivery.amountMinor)} ETB reward request was declined.`,
    showCreditRequest: false,
  };
}

function telegramErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('error_code' in error)) return undefined;
  const code = error.error_code;
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
}

export async function processOneTelegramReferralNotification(
  dependencies: TelegramReferralNotifierDependencies,
): Promise<'none' | 'processed'> {
  const claimed = await dependencies.request({ version: 1, kind: 'referral_notification_claim' });
  if (claimed.outcome === 'referral_notification_none') return 'none';
  if (claimed.outcome !== 'referral_notification_delivery')
    throw new Error('Unexpected Telegram referral notification response.');

  const message = presentTelegramReferralNotification(claimed);
  let result: 'sent' | 'retry' | 'unavailable' = 'retry';
  let messageId: number | null = null;
  try {
    const sent = await dependencies.send(
      Number(claimed.privateChatId),
      message.text,
      message.showCreditRequest,
    );
    if (!Number.isSafeInteger(sent.message_id) || sent.message_id <= 0)
      throw new Error('Telegram returned no valid message ID.');
    result = 'sent';
    messageId = sent.message_id;
  } catch (error) {
    result = telegramErrorCode(error) === 403 ? 'unavailable' : 'retry';
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const completed = await dependencies.request({
        version: 1,
        kind: 'referral_notification_complete',
        notificationId: claimed.notificationId,
        leaseToken: claimed.leaseToken,
        deliveryResult: result,
        telegramMessageId: messageId,
      });
      if (completed.outcome !== 'referral_notification_completed' || !completed.accepted)
        throw new Error('Telegram referral notification acknowledgement was not accepted.');
      return 'processed';
    } catch {
      if (attempt === 1) throw new Error('Telegram referral notification acknowledgement failed.');
    }
  }
  return 'processed';
}
