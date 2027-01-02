import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { describe, expect, it, vi } from 'vitest';

import { processOneTelegramOnewinMedia } from './telegram-onewin-media-worker.js';

const delivery = {
  version: 1,
  outcome: 'onewin_media_delivery',
  updateId: '123',
  leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
  privateChatId: '456',
  fileId: 'AgAC_safe=',
  fileKind: 'photo',
  fileSize: 1024,
  caption: null,
  providerCode: 'telebirr',
  sessionToken: 'A'.repeat(22),
} as const;

describe('separate 1win media worker', () => {
  it('polls only the 1win queue and completes the exact immutable lease', async () => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    const process = vi.fn(async () => {});
    const request = async (
      action: TelegramPrivateActionEnvelope,
    ): Promise<TelegramPrivateActionResult> => {
      actions.push(action);
      return action.kind === 'onewin_media_claim'
        ? delivery
        : { version: 1, outcome: 'deposit_media_completed', accepted: true };
    };
    await expect(processOneTelegramOnewinMedia({ request, process })).resolves.toBe('processed');
    expect(process).toHaveBeenCalledWith(delivery);
    expect(actions).toEqual([
      { version: 1, kind: 'onewin_media_claim' },
      {
        version: 1,
        kind: 'deposit_media_complete',
        updateId: delivery.updateId,
        leaseToken: delivery.leaseToken,
        processingResult: 'complete',
      },
    ]);
  });

  it('keeps a combined request bound to the leased media update', async () => {
    const combined = {
      ...delivery,
      outcome: 'onewin_combined_media_delivery' as const,
      requestToken: 'B'.repeat(22),
    };
    const {
      providerCode: _providerCode,
      sessionToken: _sessionToken,
      ...combinedDelivery
    } = combined;
    const actions: TelegramPrivateActionEnvelope[] = [];
    const process = vi.fn(async () => {});
    await expect(
      processOneTelegramOnewinMedia({
        request: async (action) => {
          actions.push(action);
          return action.kind === 'onewin_media_claim'
            ? combinedDelivery
            : { version: 1, outcome: 'deposit_media_completed', accepted: true };
        },
        process,
      }),
    ).resolves.toBe('processed');
    expect(process).toHaveBeenCalledWith(combinedDelivery);
    expect(actions.at(-1)).toMatchObject({
      kind: 'deposit_media_complete',
      updateId: delivery.updateId,
      leaseToken: delivery.leaseToken,
      processingResult: 'complete',
    });
  });

  it('retries the leased 1win job when OCR or protected capture fails', async () => {
    const actions: TelegramPrivateActionEnvelope[] = [];
    const request = async (
      action: TelegramPrivateActionEnvelope,
    ): Promise<TelegramPrivateActionResult> => {
      actions.push(action);
      return action.kind === 'onewin_media_claim'
        ? delivery
        : { version: 1, outcome: 'deposit_media_completed', accepted: true };
    };
    await expect(
      processOneTelegramOnewinMedia({
        request,
        process: async () => {
          throw new Error('OCR unavailable');
        },
      }),
    ).resolves.toBe('processed');
    expect(actions.at(-1)).toMatchObject({
      kind: 'deposit_media_complete',
      processingResult: 'retry',
      updateId: delivery.updateId,
    });
  });

  it('does not touch a KemerBet claim when no 1win job is ready', async () => {
    const process = vi.fn(async () => {});
    const actions: TelegramPrivateActionEnvelope[] = [];
    await expect(
      processOneTelegramOnewinMedia({
        request: async (action) => {
          actions.push(action);
          return { version: 1, outcome: 'onewin_media_none' };
        },
        process,
      }),
    ).resolves.toBe('none');
    expect(actions).toEqual([{ version: 1, kind: 'onewin_media_claim' }]);
    expect(process).not.toHaveBeenCalled();
  });
});
