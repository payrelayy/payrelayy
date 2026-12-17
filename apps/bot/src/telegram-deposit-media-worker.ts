import { setTimeout as delay } from 'node:timers/promises';

import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';

type Delivery = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'deposit_media_delivery' }
>;

export interface TelegramDepositMediaWorkerDependencies {
  readonly request: (action: TelegramPrivateActionEnvelope) => Promise<TelegramPrivateActionResult>;
  /** May send existing customer copy or submit an existing proof action; throw to retry. */
  readonly process: (delivery: Delivery) => Promise<void>;
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export async function processOneTelegramDepositMedia(
  dependencies: TelegramDepositMediaWorkerDependencies,
): Promise<'none' | 'processed'> {
  const claimed = await dependencies.request({ version: 1, kind: 'deposit_media_claim' });
  if (claimed.outcome === 'deposit_media_none') return 'none';
  if (claimed.outcome !== 'deposit_media_delivery')
    throw new Error('Unexpected media claim result.');
  let processingResult: 'complete' | 'retry' = 'complete';
  try {
    await dependencies.process(claimed);
  } catch {
    processingResult = 'retry';
    console.warn('Telegram media job processing will retry.');
  }
  const completed = await dependencies.request({
    version: 1,
    kind: 'deposit_media_complete',
    updateId: claimed.updateId,
    leaseToken: claimed.leaseToken,
    processingResult,
  });
  if (completed.outcome !== 'deposit_media_completed' || !completed.accepted)
    throw new Error('Telegram media job completion was not accepted.');
  return 'processed';
}

/** Two bounded OCR lanes; each claim and completion is durable across bot restarts. */
export async function runTelegramDepositMediaWorker(
  dependencies: TelegramDepositMediaWorkerDependencies,
  signal: AbortSignal,
): Promise<void> {
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number, abort: AbortSignal) =>
      delay(milliseconds, undefined, { signal: abort }).then(() => {}));
  async function lane(): Promise<void> {
    while (!signal.aborted) {
      try {
        const result = await processOneTelegramDepositMedia(dependencies);
        if (result === 'processed') continue;
      } catch {
        console.warn('Telegram media queue polling is unavailable; retrying.');
      }
      try {
        await sleep(1_000, signal);
      } catch {
        if (!signal.aborted) throw new Error('Telegram media queue sleep failed.');
      }
    }
  }
  await Promise.all([lane(), lane()]);
}
