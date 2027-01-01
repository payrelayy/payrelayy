import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  presentTelegramOnewinOutcome,
  processOneTelegramOnewinOutcome,
  runTelegramOnewinOutcomeNotifier,
  type TelegramOnewinOutcomeNotifierDependencies,
} from './telegram-onewin-outcome-notifier.js';

const credited = {
  version: 1,
  outcome: 'onewin_outcome_delivery',
  notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
  leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
  privateChatId: '123456789',
  platformCode: 'onewin',
  outcomeCode: 'credited',
  amountMinor: '10000',
  showSupportButton: false,
} as const;
const review = {
  ...credited,
  outcomeCode: 'review_needed',
  amountMinor: null,
  showSupportButton: true,
} as const;
const correction = { ...review, outcomeCode: 'correction_needed' } as const;

function dependencies(
  claimed: TelegramPrivateActionResult,
  send: TelegramOnewinOutcomeNotifierDependencies['send'],
  actions: TelegramPrivateActionEnvelope[],
): TelegramOnewinOutcomeNotifierDependencies {
  return {
    request: async (action) => {
      actions.push(action);
      return action.kind === 'onewin_outcome_claim'
        ? claimed
        : { version: 1, outcome: 'onewin_outcome_completed', accepted: true };
    },
    send,
  };
}

describe('Telegram 1win outcome notifier', () => {
  it('uses only the separate 1win outbox, credits 1win in copy, and completes its exact lease', async () => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    const send = vi.fn(async () => ({ message_id: 42 }));
    expect(await processOneTelegramOnewinOutcome(dependencies(credited, send, actions))).toBe(
      'processed',
    );
    expect(send).toHaveBeenCalledExactlyOnceWith(
      123456789,
      '✅ Deposit complete\n100.00 ETB credited to your 1win account.',
      false,
    );
    expect(actions).toEqual([
      { version: 1, kind: 'onewin_outcome_claim' },
      {
        version: 1,
        kind: 'onewin_outcome_complete',
        notificationId: credited.notificationId,
        leaseToken: credited.leaseToken,
        deliveryResult: 'sent',
        telegramMessageId: 42,
      },
    ]);
  });

  it('sends the agreed review notice with Support and no deposit menu', async () => {
    const send = vi.fn(async () => ({ message_id: 43 }));
    const actions: TelegramPrivateActionEnvelope[] = [];
    await processOneTelegramOnewinOutcome(dependencies(review, send, actions));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      123456789,
      '⚠️ Your deposit needs review. Please contact support. We’ll update you here.',
      true,
    );
    expect(actions[1]).toMatchObject({
      kind: 'onewin_outcome_complete',
      deliveryResult: 'sent',
      telegramMessageId: 43,
    });
  });

  it('asks for a corrected 1win User ID twice after an exact no-credit result', async () => {
    const send = vi.fn(async () => ({ message_id: 48 }));
    const actions: TelegramPrivateActionEnvelope[] = [];
    await processOneTelegramOnewinOutcome(dependencies(correction, send, actions));
    expect(send).toHaveBeenCalledExactlyOnceWith(
      123456789,
      '⚠️ We confirmed your payment, but 1win could not find that User ID. Please enter the correct 1win User ID twice here. Do not pay again. Contact /support if you need help.',
      true,
    );
    expect(actions[1]).toMatchObject({
      kind: 'onewin_outcome_complete',
      deliveryResult: 'sent',
      telegramMessageId: 48,
    });
  });

  it.each([
    [
      'source_unavailable',
      '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
    ],
    [
      'sms_source_unavailable',
      '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
    ],
    [
      'bank_settlement_unavailable',
      '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
    ],
    [
      'duplicate_payment',
      '⚠️ This reference is already used or being reviewed. Do not pay again. Contact /support.',
    ],
    ['rejected', '❌ Deposit not credited after review. Please contact support.'],
  ] as const)('sends %s with Support and no Deposit button', async (outcomeCode, message) => {
    const send = vi.fn(async () => ({ message_id: 49 }));
    await processOneTelegramOnewinOutcome(dependencies({ ...review, outcomeCode }, send, []));
    expect(send).toHaveBeenCalledExactlyOnceWith(123456789, message, true);
  });

  it('can notify an Owner-approved manual exception outside the automatic 1win amount range', () => {
    expect(presentTelegramOnewinOutcome({ ...credited, amountMinor: '9999' })).toContain(
      '99.99 ETB credited to your 1win account.',
    );
    expect(presentTelegramOnewinOutcome({ ...credited, amountMinor: '2500001' })).toContain(
      '25000.01 ETB credited to your 1win account.',
    );
  });

  it('does not send when there is no claimed outcome', async () => {
    const send = vi.fn(async () => ({ message_id: 44 }));
    const actions: TelegramPrivateActionEnvelope[] = [];
    expect(
      await processOneTelegramOnewinOutcome(
        dependencies({ version: 1, outcome: 'onewin_outcome_none' }, send, actions),
      ),
    ).toBe('none');
    expect(send).not.toHaveBeenCalled();
    expect(actions).toEqual([{ version: 1, kind: 'onewin_outcome_claim' }]);
  });

  it.each([
    [{ error_code: 403 }, 'unavailable'],
    [new Error('Support contact unavailable'), 'retry'],
  ] as const)('records failed delivery as %s', async (error, expected) => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    await processOneTelegramOnewinOutcome(
      dependencies(
        review,
        async () => {
          throw error;
        },
        actions,
      ),
    );
    expect(actions[1]).toMatchObject({
      kind: 'onewin_outcome_complete',
      deliveryResult: expected,
      telegramMessageId: null,
    });
  });

  it('rejects malformed or wrong-platform deliveries before any Telegram send', async () => {
    const send = vi.fn(async () => ({ message_id: 46 }));
    const actions: TelegramPrivateActionEnvelope[] = [];
    await expect(
      processOneTelegramOnewinOutcome(
        dependencies({ ...review, platformCode: 'kemerbet' } as never, send, actions),
      ),
    ).rejects.toThrow('Wrong platform');
    expect(send).not.toHaveBeenCalled();
    expect(actions).toEqual([{ version: 1, kind: 'onewin_outcome_claim' }]);
    expect(() => presentTelegramOnewinOutcome({ ...credited, amountMinor: null })).toThrow();
    expect(() => presentTelegramOnewinOutcome({ ...review, showSupportButton: false })).toThrow();
    expect(() => presentTelegramOnewinOutcome({ ...correction, amountMinor: '10000' })).toThrow();
    expect(() =>
      presentTelegramOnewinOutcome({ ...correction, showSupportButton: false }),
    ).toThrow();
    expect(() =>
      presentTelegramOnewinOutcome({
        ...review,
        outcomeCode: 'source_unavailable',
        amountMinor: '1',
      }),
    ).toThrow();
  });

  it('retries the completion acknowledgment without sending twice', async () => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    const send = vi.fn(async () => ({ message_id: 47 }));
    let ackCount = 0;
    await processOneTelegramOnewinOutcome({
      request: async (action) => {
        actions.push(action);
        if (action.kind === 'onewin_outcome_claim') return credited;
        ackCount += 1;
        if (ackCount === 1) throw new Error('Transport interrupted.');
        return { version: 1, outcome: 'onewin_outcome_completed', accepted: true };
      },
      send,
    });
    expect(send).toHaveBeenCalledOnce();
    expect(actions[1]).toEqual(actions[2]);
  });

  it('polls only while enabled by the caller and stops with its abort signal', async () => {
    const controller = new AbortController();
    const waits: number[] = [];
    await runTelegramOnewinOutcomeNotifier(
      {
        request: async () => ({ version: 1, outcome: 'onewin_outcome_none' }),
        send: async () => {
          throw new Error('No delivery should be sent.');
        },
        sleep: async (milliseconds) => {
          waits.push(milliseconds);
          controller.abort();
        },
      },
      controller.signal,
    );
    expect(waits).toEqual([1_000]);
  });
});
