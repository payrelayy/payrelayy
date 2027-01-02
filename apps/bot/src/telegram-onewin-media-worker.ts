import { setTimeout as delay } from 'node:timers/promises';

import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';

type Delivery = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'onewin_media_delivery' | 'onewin_combined_media_delivery' }
>;

export interface TelegramOnewinMediaWorkerDependencies {
  readonly request: (action: TelegramPrivateActionEnvelope) => Promise<TelegramPrivateActionResult>;
  /** The delivery includes the immutable SQL-bound 1win session for this exact media lease. */
  readonly process: (delivery: Delivery) => Promise<void>;
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export async function processOneTelegramOnewinMedia(
  dependencies: TelegramOnewinMediaWorkerDependencies,
): Promise<'none' | 'processed'> {
  const claimed = await dependencies.request({ version: 1, kind: 'onewin_media_claim' });
  if (claimed.outcome === 'onewin_media_none') return 'none';
  if (
    claimed.outcome !== 'onewin_media_delivery' &&
    claimed.outcome !== 'onewin_combined_media_delivery'
  )
    throw new Error('Unexpected 1win media claim result.');
  let processingResult: 'complete' | 'retry' = 'complete';
  try {
    await dependencies.process(claimed);
  } catch {
    processingResult = 'retry';
    console.warn('Telegram 1win media job processing will retry.');
  }
  const completed = await dependencies.request({
    version: 1,
    kind: 'deposit_media_complete',
    updateId: claimed.updateId,
    leaseToken: claimed.leaseToken,
    processingResult,
  });
  if (completed.outcome !== 'deposit_media_completed' || !completed.accepted)
    throw new Error('The Telegram 1win media job completion was not accepted.');
  return 'processed';
}

/** Separate bounded OCR lanes: legacy KemerBet claim never receives a 1win-bound job. */
export async function runTelegramOnewinMediaWorker(
  dependencies: TelegramOnewinMediaWorkerDependencies,
  signal: AbortSignal,
): Promise<void> {
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number, abort: AbortSignal) =>
      delay(milliseconds, undefined, { signal: abort }).then(() => {}));
  async function lane(): Promise<void> {
    while (!signal.aborted) {
      try {
        const result = await processOneTelegramOnewinMedia(dependencies);
        if (result === 'processed') continue;
      } catch {
        console.warn('Telegram 1win media queue polling is unavailable; retrying.');
      }
      try {
        await sleep(1_000, signal);
      } catch {
        if (!signal.aborted) throw new Error('Telegram 1win media queue sleep failed.');
      }
    }
  }
  await Promise.all([lane(), lane()]);
}
