import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { describe, expect, it } from 'vitest';

import {
  presentTelegramReferralNotification,
  processOneTelegramReferralNotification,
} from './telegram-referral-notifier.js';

const earned = {
  version: 1,
  outcome: 'referral_notification_delivery',
  notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
  leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
  privateChatId: '123456789',
  outcomeCode: 'earned',
  amountMinor: '1000',
  availableMinor: '2000',
  canRequestCredit: false,
} as const;

describe('Telegram referral notifications', () => {
  it('uses the current available balance and offers credit only when eligible', () => {
    expect(presentTelegramReferralNotification(earned)).toEqual({
      text: '🎁 You earned 10.00 ETB from an eligible invite.\n\nYour balance is 20.00 ETB',
      showCreditRequest: false,
    });
    expect(
      presentTelegramReferralNotification({
        ...earned,
        amountMinor: '1250',
        availableMinor: '3425',
        canRequestCredit: true,
      }),
    ).toEqual({
      text: '🎁 You earned 12.50 ETB from an eligible invite.\n\nYour balance is 34.25 ETB',
      showCreditRequest: true,
    });
    expect(
      presentTelegramReferralNotification({
        ...earned,
        availableMinor: '2500',
        canRequestCredit: true,
      }),
    ).toEqual({
      text: '🎁 You earned 10.00 ETB from an eligible invite.\n\nYour balance is 25.00 ETB',
      showCreditRequest: true,
    });
    expect(
      presentTelegramReferralNotification({
        ...earned,
        outcomeCode: 'credited',
        amountMinor: '3000',
        availableMinor: '0',
      }).text,
    ).toBe('✅ 30.00 ETB reward credited to your Player account.');
    expect(
      presentTelegramReferralNotification({
        ...earned,
        outcomeCode: 'declined',
        amountMinor: '3000',
        availableMinor: '3000',
      }).text,
    ).toBe('Your 30.00 ETB reward request was declined.');
  });

  it('acknowledges one earned message without exposing another user or Player ID', async () => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    const messages: { chatId: number; text: string; button: boolean }[] = [];
    const request = async (
      action: TelegramPrivateActionEnvelope,
    ): Promise<TelegramPrivateActionResult> => {
      actions.push(action);
      return action.kind === 'referral_notification_claim'
        ? { ...earned, availableMinor: '3000', canRequestCredit: true }
        : { version: 1, outcome: 'referral_notification_completed', accepted: true };
    };
    expect(
      await processOneTelegramReferralNotification({
        request,
        send: async (chatId, text, button) => {
          messages.push({ chatId, text, button });
          return { message_id: 77 };
        },
      }),
    ).toBe('processed');
    expect(messages).toEqual([
      {
        chatId: 123456789,
        text: '🎁 You earned 10.00 ETB from an eligible invite.\n\nYour balance is 30.00 ETB',
        button: true,
      },
    ]);
    expect(actions[1]).toEqual({
      version: 1,
      kind: 'referral_notification_complete',
      notificationId: earned.notificationId,
      leaseToken: earned.leaseToken,
      deliveryResult: 'sent',
      telegramMessageId: 77,
    });
  });

  it('retries transient send failures and gives up when the bot is blocked', async () => {
    for (const code of [500, 403]) {
      const actions: TelegramPrivateActionEnvelope[] = [];
      await processOneTelegramReferralNotification({
        request: async (action) => {
          actions.push(action);
          return action.kind === 'referral_notification_claim'
            ? earned
            : { version: 1, outcome: 'referral_notification_completed', accepted: true };
        },
        send: async () => {
          throw { error_code: code };
        },
      });
      expect(actions[1]).toMatchObject({
        kind: 'referral_notification_complete',
        deliveryResult: code === 403 ? 'unavailable' : 'retry',
        telegramMessageId: null,
      });
    }
  });
});
