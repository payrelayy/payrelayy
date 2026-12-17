import type { Bot } from 'grammy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { runMock } = vi.hoisted(() => ({ runMock: vi.fn() }));
vi.mock('@grammyjs/runner', () => ({ run: runMock }));

import { runTelegramPolling } from './telegram-polling-lifecycle.js';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const botInfo = { id: 123456, username: 'local_test_bot' } as Bot['botInfo'];
function bot() {
  const init = vi.fn(async () => {});
  return { init, botInfo } as unknown as Bot;
}
function newRunner() {
  const running = deferred();
  const stopped = deferred();
  const stop = vi.fn(() => stopped.promise);
  runMock.mockReturnValue({ task: () => running.promise, stop });
  return { running, stopped, stop };
}

const signals = ['SIGINT', 'SIGTERM'] as const;
let originalListeners = signals.map((signal) => process.rawListeners(signal));
let originalExitCode: typeof process.exitCode;
function lifecycleListener(signal: (typeof signals)[number]) {
  return process
    .rawListeners(signal)
    .find((listener) => !originalListeners[signals.indexOf(signal)]?.includes(listener));
}
beforeEach(() => {
  originalListeners = signals.map((signal) => process.rawListeners(signal));
  originalExitCode = process.exitCode;
  process.exitCode = undefined;
  runMock.mockReset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const signal of signals) {
    const listener = lifecycleListener(signal);
    if (listener) process.removeListener(signal, listener as () => void);
  }
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe('bounded Telegram polling', () => {
  it('initializes, starts the existing startup hook, and bounds concurrency', async () => {
    const runner = newRunner();
    const instance = bot();
    const onStart = vi.fn(async () => {});
    const pending = runTelegramPolling(instance, {
      allowed_updates: ['message', 'callback_query'],
      timeout: 15,
      onStart,
    });
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledOnce());
    expect(instance.init).toHaveBeenCalledOnce();
    expect(onStart).toHaveBeenCalledExactlyOnceWith(botInfo);
    expect(runMock).toHaveBeenCalledWith(instance, {
      sink: { concurrency: 64 },
      runner: {
        silent: true,
        fetch: { allowed_updates: ['message', 'callback_query'], timeout: 15 },
      },
    });
    runner.running.resolve();
    await pending;
    expect(process.exitCode).toBeUndefined();
  });

  it('drains the runner and invalidates readiness on shutdown', async () => {
    const runner = newRunner();
    const onShutdown = vi.fn();
    const pending = runTelegramPolling(bot(), {}, { onShutdown });
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledOnce());
    (lifecycleListener('SIGTERM') as () => void)();
    expect(onShutdown).toHaveBeenCalledOnce();
    expect(runner.stop).toHaveBeenCalledOnce();
    runner.running.resolve();
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    runner.stopped.resolve();
    await pending;
    expect(onShutdown).toHaveBeenCalledTimes(2);
  });

  it('does not begin polling when initialization is cancelled', async () => {
    const pendingInit = deferred();
    const instance = bot();
    vi.mocked(instance.init).mockReturnValue(pendingInit.promise);
    const pending = runTelegramPolling(instance, {});
    (lifecycleListener('SIGINT') as () => void)();
    pendingInit.reject(new DOMException('cancelled', 'AbortError'));
    await pending;
    expect(runMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('reports a polling conflict without logging Telegram details', async () => {
    const runner = newRunner();
    const pending = runTelegramPolling(bot(), {});
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledOnce());
    runner.running.reject({ error_code: 409, description: 'private response detail' });
    await pending;
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      { phase: 'polling', reason: 'telegram_conflict' },
      'Telegram bot lifecycle failed.',
    );
    expect(process.exitCode).toBe(1);
  });
});
