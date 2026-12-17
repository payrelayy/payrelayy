import { run, type RunnerHandle } from '@grammyjs/runner';
import type { Bot, PollingOptions } from 'grammy';

type PollingPhase = 'initializing' | 'starting' | 'polling' | 'shutdown';
const MAX_CONCURRENT_UPDATES = 64;

function reportFailure(phase: PollingPhase, error: unknown): void {
  const code =
    typeof error === 'object' && error !== null && 'error_code' in error
      ? error.error_code
      : undefined;
  process.exitCode = 1;
  console.error(
    {
      phase,
      reason:
        code === 401
          ? 'telegram_unauthorized'
          : code === 409
            ? 'telegram_conflict'
            : 'unexpected_error',
    },
    'Telegram bot lifecycle failed.',
  );
}

function isCancellation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.message === 'Aborted delay' ||
    ('error' in error && error.error instanceof Error && error.error.name === 'AbortError')
  );
}

/** Bounded concurrent polling. A shutdown drains all in-flight middleware. */
export async function runTelegramPolling(
  bot: Bot,
  options: PollingOptions,
  lifecycle: { readonly onShutdown?: () => void } = {},
): Promise<void> {
  const initialization = new AbortController();
  let phase: PollingPhase = 'initializing';
  let shutdownRequested = false;
  let runner: RunnerHandle | undefined;
  let shutdown: Promise<void> | undefined;

  function requestShutdown(): void {
    if (shutdownRequested) return;
    shutdownRequested = true;
    lifecycle.onShutdown?.();
    console.info('Telegram bot shutdown requested.');
    initialization.abort();
    if (runner) {
      shutdown = runner.stop().catch((error: unknown) => reportFailure('shutdown', error));
    }
  }

  process.on('SIGINT', requestShutdown);
  process.on('SIGTERM', requestShutdown);
  try {
    await bot.init(initialization.signal as unknown as Parameters<Bot['init']>[0]);
    if (shutdownRequested) return;
    phase = 'starting';
    await options.onStart?.(bot.botInfo);
    if (shutdownRequested) return;
    runner = run(bot, {
      sink: { concurrency: MAX_CONCURRENT_UPDATES },
      runner: {
        silent: true,
        fetch: {
          ...(options.allowed_updates ? { allowed_updates: options.allowed_updates } : {}),
          ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
        },
      },
    });
    phase = 'polling';
    await runner.task();
  } catch (error) {
    if (!shutdownRequested || !isCancellation(error)) reportFailure(phase, error);
  } finally {
    lifecycle.onShutdown?.();
    await shutdown;
    process.removeListener('SIGINT', requestShutdown);
    process.removeListener('SIGTERM', requestShutdown);
  }
}
