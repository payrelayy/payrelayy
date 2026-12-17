import type { TelegramPrivateActionResult } from '@fetanagent/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  processOneTelegramDepositMedia,
  runTelegramDepositMediaWorker,
} from './telegram-deposit-media-worker.js';

function delivery(
  updateId: string,
): Extract<TelegramPrivateActionResult, { outcome: 'deposit_media_delivery' }> {
  return {
    version: 1,
    outcome: 'deposit_media_delivery',
    updateId,
    leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
    privateChatId: updateId,
    fileId: 'AgAC_file',
    fileKind: 'photo',
    fileSize: 1024,
    caption: null,
    selectedPlayerId: 'player-1',
  };
}

describe('durable Telegram media worker', () => {
  it('acknowledges a processed job with its lease token', async () => {
    const requests: unknown[] = [];
    const process = vi.fn(async () => {});
    const result = await processOneTelegramDepositMedia({
      request: async (action) => {
        requests.push(action);
        return action.kind === 'deposit_media_claim'
          ? delivery('101')
          : { version: 1, outcome: 'deposit_media_completed', accepted: true };
      },
      process,
    });
    expect(result).toBe('processed');
    expect(process).toHaveBeenCalledExactlyOnceWith(delivery('101'));
    expect(requests[1]).toEqual({
      version: 1,
      kind: 'deposit_media_complete',
      updateId: '101',
      leaseToken: delivery('101').leaseToken,
      processingResult: 'complete',
    });
  });

  it('requeues a failed job without turning media into a payment claim', async () => {
    const requests: unknown[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await processOneTelegramDepositMedia({
      request: async (action) => {
        requests.push(action);
        return action.kind === 'deposit_media_claim'
          ? delivery('102')
          : { version: 1, outcome: 'deposit_media_completed', accepted: true };
      },
      process: async () => {
        throw new Error('private receipt content');
      },
    });
    expect(requests[1]).toMatchObject({
      kind: 'deposit_media_complete',
      processingResult: 'retry',
    });
    expect(console.warn).toHaveBeenCalledWith('Telegram media job processing will retry.');
    vi.restoreAllMocks();
  });

  it('runs two independent media claims concurrently and drains them on shutdown', async () => {
    const jobs = [delivery('201'), delivery('202')];
    const active = new Set<string>();
    const release: Array<() => void> = [];
    const abort = new AbortController();
    const worker = runTelegramDepositMediaWorker(
      {
        request: async (action) => {
          if (action.kind === 'deposit_media_claim')
            return jobs.shift() ?? { version: 1, outcome: 'deposit_media_none' };
          return { version: 1, outcome: 'deposit_media_completed', accepted: true };
        },
        process: async (job) => {
          active.add(job.updateId);
          await new Promise<void>((resolve) => release.push(resolve));
        },
        sleep: async () => {},
      },
      abort.signal,
    );
    await vi.waitFor(() => expect(active.size).toBe(2));
    abort.abort();
    for (const resolve of release) resolve();
    await worker;
    expect(active).toEqual(new Set(['201', '202']));
  });
});
