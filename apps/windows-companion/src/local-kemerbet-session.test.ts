import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WindowsCompanionConfig } from './config.js';
import {
  LocalKemerBetDepositError,
  type LocalKemerBetRoutinePreflightStage,
} from './local-kemerbet-deposit.js';
import type { ProviderSessionDiagnosticEvent } from './provider-session-diagnostic.js';
import {
  startLocalKemerBetSession,
  type LocalKemerBetSession,
  type LocalKemerBetSessionEvent,
} from './local-kemerbet-session.js';

const dependencies = vi.hoisted(() => ({
  acquireSessionLock: vi.fn(),
  launchPersistentContext: vi.fn(),
  mkdir: vi.fn(),
  realpath: vi.fn(),
  releaseSessionLock: vi.fn(),
  ensureKemerBetAgentWindow: vi.fn(),
  verifyLocalKemerBetIdentity: vi.fn(),
  executeSingleLocalKemerBetLookup: vi.fn(),
  executeRoutineOneUseLocalKemerBetDeposit: vi.fn(),
  dismissRoutineSuccessModal: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  mkdir: dependencies.mkdir,
  realpath: dependencies.realpath,
}));
vi.mock('playwright-core', () => ({
  chromium: { launchPersistentContext: dependencies.launchPersistentContext },
}));
vi.mock('./session-lock.js', () => ({
  acquireSessionLock: dependencies.acquireSessionLock,
  releaseSessionLock: dependencies.releaseSessionLock,
}));
vi.mock('./local-kemerbet-identity.js', () => ({
  verifyLocalKemerBetIdentity: dependencies.verifyLocalKemerBetIdentity,
}));
vi.mock('./local-kemerbet-window.js', () => ({
  ensureKemerBetAgentWindow: dependencies.ensureKemerBetAgentWindow,
}));
vi.mock('./local-kemerbet-lookup.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./local-kemerbet-lookup.js')>()),
  executeSingleLocalKemerBetLookup: dependencies.executeSingleLocalKemerBetLookup,
}));
vi.mock('./local-kemerbet-deposit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./local-kemerbet-deposit.js')>()),
  executeRoutineOneUseLocalKemerBetDeposit: dependencies.executeRoutineOneUseLocalKemerBetDeposit,
  dismissRoutineSuccessModal: dependencies.dismissRoutineSuccessModal,
}));

const AGENTS_URL = 'https://agentsystem.admindigi.com/agents';
const LOGIN_URL = 'https://agentsystem.admindigi.com/login';
const LOGIN_RETRY_URL = 'https://agentsystem.admindigi.com/login?et=1';
const ACCOUNT_INFO_URL = 'https://admin-api.agt-digi.com/Account/Info';
const DEPOSIT_URL = 'https://admin-api.agt-digi.com/Wallet/PlayerEPOSDeposit';
const TEN_MINUTES = 10 * 60 * 1_000;
const SEVEN_MINUTES = 7 * 60 * 1_000;
const EIGHT_MINUTES = 8 * 60 * 1_000;
const TWELVE_HOURS = 12 * 60 * 60 * 1_000;
const config: WindowsCompanionConfig = {
  dataRoot: resolve('test-fixtures', 'local-companion'),
  executionV2Enabled: false,
  routineDepositsEnabled: false,
  playerValidationEnabled: false,
  routinePlayerValidationEnabled: false,
  playerValidationIdleProbeV2Enabled: false,
  expectedAgentIdentityProvided: false,
  pairingPackageProvided: false,
  profileRoot: resolve('test-fixtures', 'local-companion', 'profile'),
  releaseSha: 'local-development',
  takeExpectedAgentIdentity: () => undefined,
  takePairingPackage: () => undefined,
};

type Listener = (...args: unknown[]) => unknown;
type RouteMatcher = string | RegExp | ((url: URL) => boolean);

class FakeEvents {
  private readonly listeners = new Map<string, Listener[]>();

  on(event: string, listener: Listener): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

class FakePage extends FakeEvents {
  private currentUrl = 'about:blank';
  private readonly frame = {};
  readonly close = vi.fn(async () => undefined);
  readonly goto = vi.fn(async (url: string) => {
    this.order.push('page:goto');
    this.navigate(url);
    return null;
  });
  readonly reload = vi.fn(async () => {
    this.order.push('page:reload');
    this.navigate(this.currentUrl);
    return null;
  });
  readonly locator = vi.fn((_selector: string): unknown => undefined);

  constructor(private readonly order: string[]) {
    super();
  }

  url(): string {
    return this.currentUrl;
  }

  mainFrame(): object {
    return this.frame;
  }

  navigate(url: string): void {
    this.currentUrl = url;
    this.emit('framenavigated', this.frame);
  }
}

function matchesRoute(matcher: RouteMatcher, rawUrl: string): boolean {
  if (typeof matcher === 'function') return matcher(new URL(rawUrl));
  if (matcher instanceof RegExp) return matcher.test(rawUrl);
  const escaped = matcher.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*');
  return new RegExp(`^${escaped}$`, 'u').test(rawUrl);
}

interface FakeRouteOptions {
  readonly responseStatus?: number;
  readonly responseHeaders?: Record<string, string>;
  readonly navigation?: boolean;
}

function fakeRoute(url: string, method: string, options: FakeRouteOptions = {}) {
  const request = {
    url: () => url,
    method: () => method,
    headerValue: vi.fn(async () => null),
    isNavigationRequest: () => options.navigation ?? false,
  };
  const response = {
    status: () => options.responseStatus ?? 200,
    headers: () => options.responseHeaders ?? {},
    url: () => url,
    dispose: vi.fn(async () => undefined),
    body: vi.fn(() => {
      throw new Error('The session must not read response bodies.');
    }),
  };
  return {
    request: () => request,
    response,
    abort: vi.fn(async () => undefined),
    continue: vi.fn(async () => undefined),
    fetch: vi.fn(async () => response),
    fulfill: vi.fn(async () => undefined),
  };
}

type FakeRoute = ReturnType<typeof fakeRoute>;
type RouteHandler = (route: FakeRoute, request: ReturnType<FakeRoute['request']>) => unknown;

class FakeContext extends FakeEvents {
  readonly registrations: { matcher: RouteMatcher; handler: RouteHandler }[] = [];
  readonly socketRegistrations: { matcher: RouteMatcher; handler: Listener }[] = [];
  readonly page: FakePage;
  readonly route = vi.fn(async (matcher: RouteMatcher, handler: RouteHandler) => {
    this.order.push('context:route');
    this.registrations.push({ matcher, handler });
  });
  readonly routeWebSocket = vi.fn(async (matcher: RouteMatcher, handler: Listener) => {
    this.order.push('context:websocket');
    this.socketRegistrations.push({ matcher, handler });
  });
  readonly setOffline = vi.fn(async (offline: boolean) => {
    this.order.push(`context:offline:${String(offline)}`);
  });
  readonly pages = vi.fn(() => [this.page]);
  readonly newPage = vi.fn(async () => this.page);
  readonly unroute = vi.fn(async () => undefined);
  readonly unrouteAll = vi.fn(async () => undefined);
  readonly close = vi.fn(async () => {
    this.order.push('context:close');
    this.emit('close');
  });

  constructor(readonly order: string[]) {
    super();
    this.page = new FakePage(order);
  }

  async dispatch(url: string, method: string, options: FakeRouteOptions = {}): Promise<FakeRoute> {
    const registration = this.registrations.find((entry) => matchesRoute(entry.matcher, url));
    if (!registration) throw new Error('The provider request has no context guard.');
    const route = fakeRoute(url, method, options);
    await registration.handler(route, route.request());
    return route;
  }
}

function fakeAccountInfoResponse({
  url = ACCOUNT_INFO_URL,
  method = 'GET',
  status = 200,
}: { url?: string; method?: string; status?: number } = {}) {
  const forbiddenRead = () => {
    throw new Error('The session must not inspect provider response content.');
  };
  return {
    url: () => url,
    request: () => ({ method: () => method }),
    status: () => status,
    body: vi.fn(forbiddenRead),
    json: vi.fn(forbiddenRead),
    text: vi.fn(forbiddenRead),
    headers: vi.fn(forbiddenRead),
    allHeaders: vi.fn(forbiddenRead),
  };
}

const sessions: LocalKemerBetSession[] = [];

async function start(
  landingUrl = AGENTS_URL,
  sessionConfig = config,
  getSigninCredentials?: () => Promise<
    { username: string; password: string; revision: number } | undefined
  >,
) {
  const order: string[] = [];
  const context = new FakeContext(order);
  const events: LocalKemerBetSessionEvent[] = [];
  const diagnostics: ProviderSessionDiagnosticEvent[] = [];
  const preflight: LocalKemerBetRoutinePreflightStage[] = [];
  context.page.goto.mockImplementationOnce(async () => {
    order.push('page:goto');
    context.page.navigate(landingUrl);
    return null;
  });
  dependencies.launchPersistentContext.mockImplementation(async () => {
    order.push('context:launch');
    return context;
  });
  const session = await startLocalKemerBetSession(
    sessionConfig,
    (event) => events.push(event),
    (event) => diagnostics.push(event),
    (stage) => preflight.push(stage),
    getSigninCredentials,
  );
  // Expected deadline failures are consumed before timers run, avoiding unhandled test promises.
  void session.done.catch(() => undefined);
  sessions.push(session);
  return { context, diagnostics, events, order, page: context.page, preflight, session };
}

async function settleIdentityVerification(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-02T00:00:00.000Z'));
  vi.resetAllMocks();
  dependencies.mkdir.mockResolvedValue(undefined);
  dependencies.realpath.mockImplementation(async (path: string) => path);
  dependencies.acquireSessionLock.mockResolvedValue({
    path: resolve(config.dataRoot, 'companion.lock'),
    handle: { close: vi.fn(async () => undefined) },
  });
  dependencies.releaseSessionLock.mockResolvedValue(undefined);
  dependencies.ensureKemerBetAgentWindow.mockResolvedValue(undefined);
  dependencies.executeSingleLocalKemerBetLookup.mockResolvedValue('found');
  dependencies.dismissRoutineSuccessModal.mockResolvedValue(undefined);
  dependencies.verifyLocalKemerBetIdentity.mockResolvedValue({
    bindingCreated: false,
    identityVerified: true,
    identifiersRedacted: true,
    transferDisabled: true,
  });
});

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await session.stop();
    await session.done.catch(() => undefined);
  }
  vi.useRealTimers();
});

describe('local KemerBet enrollment session', () => {
  it('reverifies the bound agent and retries an inconclusive read-only Find once', async () => {
    const { page, session } = await start();
    dependencies.executeSingleLocalKemerBetLookup
      .mockResolvedValueOnce('review_required')
      .mockResolvedValueOnce('found');

    await expect(session.executeSingleLookup('PLAYER-ALPHA')).resolves.toBe('found');
    expect(dependencies.executeSingleLocalKemerBetLookup).toHaveBeenCalledTimes(2);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(page.goto).toHaveBeenCalledWith(AGENTS_URL, {
      waitUntil: 'commit',
      timeout: 15_000,
    });
  });

  it('bounds repeated inconclusive Player lookups to two read-only Find cycles', async () => {
    const { session } = await start();
    dependencies.executeSingleLocalKemerBetLookup.mockResolvedValue('review_required');

    await expect(session.executeSingleLookup('PLAYER-ALPHA')).resolves.toBe('review_required');
    expect(dependencies.executeSingleLocalKemerBetLookup).toHaveBeenCalledTimes(2);
  });

  it('retries one deposit preparation only before requesting a fence', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    dependencies.executeRoutineOneUseLocalKemerBetDeposit
      .mockRejectedValueOnce(new LocalKemerBetDepositError('prepared_surface_unavailable'))
      .mockImplementationOnce(
        async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
          await acquire();
          return {
            outcome: 'submission_attempted',
            providerResponseDigest: `sha256:${'a'.repeat(64)}`,
            exactPlayerCreditMatch: true,
          };
        },
      );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(2);
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(preflight).toContain('preflight_retry_in_place');
    expect(acquireFinalAction).toHaveBeenCalledOnce();
  });

  it.each([
    'prepared_identity_mismatch',
    'prepared_currency_mismatch',
    'prepared_amount_mismatch',
    'prepared_notes_mismatch',
  ] as const)('does not retry a prepared %s before the fence', async (failureStage) => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockRejectedValueOnce(
      new LocalKemerBetDepositError(failureStage),
    );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toMatchObject({ failureStage });
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(preflight).not.toContain('preflight_retry_in_place');
    expect(preflight).not.toContain('preflight_retry_after_reset');
  });

  it('stops a transient retry if its second preparation finds an integrity mismatch', async () => {
    const { preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit
      .mockRejectedValueOnce(new LocalKemerBetDepositError('prepared_surface_unavailable'))
      .mockRejectedValueOnce(new LocalKemerBetDepositError('prepared_amount_mismatch'));

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toMatchObject({ failureStage: 'prepared_amount_mismatch' });
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(2);
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(preflight).toContain('preflight_retry_in_place');
    expect(preflight).not.toContain('preflight_retry_after_reset');
  });

  it('recovers a second unfenced preparation failure after a verified page reset', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    dependencies.executeRoutineOneUseLocalKemerBetDeposit
      .mockRejectedValueOnce(new Error('Search surface unavailable'))
      .mockRejectedValueOnce(new Error('Search surface unavailable'))
      .mockImplementationOnce(
        async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
          await acquire();
          return {
            outcome: 'submission_attempted',
            providerResponseDigest: `sha256:${'a'.repeat(64)}`,
            exactPlayerCreditMatch: true,
          };
        },
      );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(3);
    expect(page.goto).toHaveBeenCalledTimes(2);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(preflight).toContain('preflight_retry_after_reset');
    expect(acquireFinalAction).toHaveBeenCalledOnce();
  });

  it('holds the browser through settlement and releases it after dismissing the result', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockResolvedValue({
      outcome: 'submission_attempted',
      providerResponseDigest: `sha256:${'a'.repeat(64)}`,
      exactPlayerCreditMatch: true,
    });
    await session.executeRoutineOneUseDeposit('12345678', 10000, async () => ({
      playerId: '12345678',
      amountMinor: 10000,
      isFresh: () => true,
    }));
    await vi.advanceTimersByTimeAsync(EIGHT_MINUTES + 1_000);
    expect(page.reload).not.toHaveBeenCalled();
    await session.dismissSettledRoutineSuccess();
    expect(dependencies.dismissRoutineSuccessModal).toHaveBeenCalledOnce();
    await session.executeRoutineOneUseDeposit('12345678', 10001, async () => ({
      playerId: '12345678',
      amountMinor: 10001,
      isFresh: () => true,
    }));
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(2);
  });

  it('recovers a failed Close click by reloading only after settlement', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockResolvedValue({
      outcome: 'submission_attempted',
      providerResponseDigest: `sha256:${'a'.repeat(64)}`,
      exactPlayerCreditMatch: true,
    });
    dependencies.dismissRoutineSuccessModal.mockRejectedValueOnce(new Error('Close timed out'));
    await session.executeRoutineOneUseDeposit('12345678', 10000, async () => ({
      playerId: '12345678',
      amountMinor: 10000,
      isFresh: () => true,
    }));
    await expect(session.dismissSettledRoutineSuccess()).resolves.toBeUndefined();
    expect(page.goto).toHaveBeenCalledWith(AGENTS_URL, {
      waitUntil: 'commit',
      timeout: 15_000,
    });
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('holds a changed success result without resetting or leasing another credit', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockResolvedValue({
      outcome: 'submission_attempted',
      providerResponseDigest: `sha256:${'a'.repeat(64)}`,
      exactPlayerCreditMatch: true,
    });
    dependencies.dismissRoutineSuccessModal.mockRejectedValueOnce(new LocalKemerBetDepositError());
    await session.executeRoutineOneUseDeposit('12345678', 10000, async () => ({
      playerId: '12345678',
      amountMinor: 10000,
      isFresh: () => true,
    }));
    await expect(session.dismissSettledRoutineSuccess()).rejects.toThrow(LocalKemerBetDepositError);
    expect(page.goto).toHaveBeenCalledTimes(1);
  });

  it('waits for sign-in if KemerBet navigates to login after the settled result', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockResolvedValue({
      outcome: 'submission_attempted',
      providerResponseDigest: `sha256:${'a'.repeat(64)}`,
      exactPlayerCreditMatch: true,
    });
    await session.executeRoutineOneUseDeposit('12345678', 10000, async () => ({
      playerId: '12345678',
      amountMinor: 10000,
      isFresh: () => true,
    }));
    page.navigate(LOGIN_URL);
    await expect(session.dismissSettledRoutineSuccess()).resolves.toBeUndefined();
    expect(session.isSignedInVerified()).toBe(false);
    expect(dependencies.dismissRoutineSuccessModal).not.toHaveBeenCalled();
  });

  it('never retries after a deposit has requested the final fence', async () => {
    const { page, session } = await start(AGENTS_URL, { ...config, routineDepositsEnabled: true });
    const acquireFinalAction = vi.fn(async () => {
      throw new Error('Ambiguous fence response');
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => acquire(),
    );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('Ambiguous fence response');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).toHaveBeenCalledOnce();
    expect(page.goto).not.toHaveBeenCalledWith(AGENTS_URL, {
      waitUntil: 'commit',
      timeout: 15_000,
    });
  });

  it('bounds repeated pre-fence preparation failures without requesting a fence', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockRejectedValue(
      new Error('Search surface unavailable'),
    );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('Search surface unavailable');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(3);
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(page.goto).toHaveBeenCalledTimes(2);
    expect(preflight.filter((stage) => stage === 'preflight_retry_in_place')).toHaveLength(1);
    expect(preflight.filter((stage) => stage === 'preflight_retry_after_reset')).toHaveLength(1);
  });

  it('releases a slow pre-fence preparation without another browser attempt', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(Date.now() + 61_000));
      throw new Error('Slow search surface');
    });

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('Slow search surface');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(page.goto).toHaveBeenCalledTimes(1);
  });

  it('does not request the final fence when preparation passes its deadline', async () => {
    const { session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
        vi.setSystemTime(new Date(Date.now() + 61_000));
        return acquire();
      },
    );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('preflight deadline expired');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).not.toHaveBeenCalled();
  });

  it('does not reset or retry when the second preparation requests a fence', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn(async () => {
      throw new Error('Ambiguous fence response');
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit
      .mockRejectedValueOnce(new Error('Search surface unavailable'))
      .mockImplementationOnce(async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) =>
        acquire(),
      );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('Ambiguous fence response');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(2);
    expect(acquireFinalAction).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(preflight).not.toContain('preflight_retry_after_reset');
  });

  it('does not retry preparation after KemerBet returns to sign-in', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    const acquireFinalAction = vi.fn();
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(async () => {
      page.navigate(LOGIN_URL);
      throw new Error('KemerBet session ended');
    });

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('KemerBet session ended');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(preflight).not.toContain('preflight_retry_in_place');
    expect(session.isSignedInVerified()).toBe(false);
  });

  it('restores Chrome before fencing when it was minimized during preparation', async () => {
    const { session } = await start(AGENTS_URL, { ...config, routineDepositsEnabled: true });
    dependencies.ensureKemerBetAgentWindow
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Window minimized'));
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementation(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
        await acquire();
        return {
          outcome: 'submission_attempted',
          providerResponseDigest: `sha256:${'a'.repeat(64)}`,
          exactPlayerCreditMatch: true,
        };
      },
    );

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledTimes(2);
    expect(acquireFinalAction).toHaveBeenCalledOnce();
  });

  it('refuses Player lookup work when its Chrome window cannot be restored', async () => {
    const { page, session } = await start();
    dependencies.ensureKemerBetAgentWindow.mockRejectedValue(
      new Error('The guarded Chrome window is too small.'),
    );

    await expect(session.executeSingleLookup('PLAYER-ALPHA')).rejects.toThrow('too small');
    await expect(
      session.executeExactFiveLookup([
        'PLAYER-ALPHA',
        'PLAYER-BRAVO',
        'PLAYER-CHARLIE',
        'PLAYER-DELTA',
        'PLAYER-ECHO',
      ]),
    ).rejects.toThrow('too small');

    expect(dependencies.ensureKemerBetAgentWindow).toHaveBeenCalledTimes(2);
    expect(dependencies.ensureKemerBetAgentWindow).toHaveBeenCalledWith(page);
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('cannot acquire a deposit final action or rehearse when the Chrome window is unavailable', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { page, session } = await start(AGENTS_URL, routineConfig);
    dependencies.ensureKemerBetAgentWindow.mockRejectedValue(
      new Error('The guarded Chrome window is unavailable.'),
    );
    const acquireFinalAction = vi.fn(async () => {
      throw new Error('A failed window guard must not request a deposit fence.');
    });

    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('window is unavailable');
    await expect(session.rehearseNoMoneyRoutinePreflight('12345678', 2500)).rejects.toThrow(
      'window is unavailable',
    );

    expect(dependencies.ensureKemerBetAgentWindow).toHaveBeenCalledTimes(2);
    expect(dependencies.ensureKemerBetAgentWindow).toHaveBeenCalledWith(page);
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('starts Chrome offline and guards HTTP and WebSockets before enabling its network', async () => {
    const { context, order, page } = await start();

    expect(dependencies.launchPersistentContext).toHaveBeenCalledWith(
      config.profileRoot,
      expect.objectContaining({
        chromiumSandbox: true,
        headless: false,
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      }),
    );
    expect(order.indexOf('context:route')).toBeGreaterThan(order.indexOf('context:launch'));
    expect(order.indexOf('context:route')).toBeLessThan(order.indexOf('context:offline:false'));
    expect(order.indexOf('context:websocket')).toBeLessThan(order.indexOf('context:offline:false'));
    expect(order.indexOf('context:offline:false')).toBeLessThan(order.indexOf('page:goto'));
    expect(context.setOffline).toHaveBeenCalledExactlyOnceWith(false);
    expect(page.goto).toHaveBeenCalledWith(
      AGENTS_URL,
      expect.objectContaining({ waitUntil: 'commit', timeout: 45_000 }),
    );
    for (const url of [ACCOUNT_INFO_URL, LOGIN_URL]) {
      expect(context.registrations.some((entry) => matchesRoute(entry.matcher, url))).toBe(true);
    }
    for (const url of [
      'wss://admin-api.agt-digi.com/socket',
      'wss://agentsystem.admindigi.com/socket',
    ]) {
      const registration = context.socketRegistrations.find((entry) =>
        matchesRoute(entry.matcher, url),
      );
      expect(registration).toBeDefined();
      const close = vi.fn(async () => undefined);
      await registration!.handler({ close, url: () => url });
      expect(close).toHaveBeenCalledWith(expect.objectContaining({ code: 1008 }));
    }
  });

  it('retains a restored agent-page candidate beyond ten minutes without any Account/Info response', async () => {
    const { context, events } = await start();

    expect(events.at(-1)).toEqual({
      state: 'signed_in_verified',
      transferDisabled: true,
      detailsRedacted: true,
    });
    expect(events.map((event) => event.state)).not.toContain('authenticated');
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1);
    expect(context.close).not.toHaveBeenCalled();
    expect(events.filter((event) => event.state === 'signed_in_candidate')).toHaveLength(1);
  });

  it('pauses Player work during an early idle reload and re-verifies the bound account', async () => {
    const { context, diagnostics, page, session } = await start();
    let completeReload: (() => void) | undefined;
    page.reload.mockImplementationOnce(
      () =>
        new Promise<null>((resolvePromise) => {
          completeReload = () => {
            page.navigate(AGENTS_URL);
            resolvePromise(null);
          };
        }),
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES - 1);
    expect(page.reload).not.toHaveBeenCalled();
    expect(session.isSignedInVerified()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.reload).toHaveBeenCalledWith({ waitUntil: 'commit', timeout: 45_000 });
    expect(diagnostics).toContain('guarded_page_reload_started');
    expect(session.isSignedInVerified()).toBe(false);
    expect(completeReload).toBeDefined();

    completeReload!();
    await settleIdentityVerification();
    expect(diagnostics).toContain('guarded_page_reload_committed');
    expect(session.isSignedInVerified()).toBe(true);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(context.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(page.reload).toHaveBeenCalledTimes(2);
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('waits on the same leased deposit for a guarded reload and exact identity verification', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    let completeReload!: () => void;
    page.reload.mockImplementationOnce(
      () =>
        new Promise<null>((resolvePromise) => {
          completeReload = () => {
            page.navigate(AGENTS_URL);
            resolvePromise(null);
          };
        }),
    );
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
        await acquire();
        return {
          outcome: 'submission_attempted',
          providerResponseDigest: `sha256:${'a'.repeat(64)}`,
          exactPlayerCreditMatch: true,
        };
      },
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(session.isSignedInVerified()).toBe(false);
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    expect(preflight).toContain('guarded_reload_wait_started');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction),
    ).rejects.toThrow('execution session is unavailable');

    completeReload();
    await expect(pending).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(preflight).toContain('guarded_reload_reverified');
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).toHaveBeenCalledOnce();
  });

  it('does not prepare on a reverified frame until its guarded reload commits', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    let commitReload!: () => void;
    page.reload.mockImplementationOnce(
      () =>
        new Promise<null>((resolvePromise) => {
          page.navigate(AGENTS_URL);
          commitReload = () => resolvePromise(null);
        }),
    );
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
        await acquire();
        return {
          outcome: 'submission_attempted',
          providerResponseDigest: `sha256:${'a'.repeat(64)}`,
          exactPlayerCreditMatch: true,
        };
      },
    );
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(session.isSignedInVerified()).toBe(true);
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    expect(preflight).toContain('guarded_reload_wait_started');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    commitReload();
    await expect(pending).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(preflight).toContain('guarded_reload_reverified');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    expect(acquireFinalAction).toHaveBeenCalledOnce();
  });

  it('bounds a stalled guarded reload without preparing or requesting a fence', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    page.reload.mockImplementationOnce(() => new Promise<null>(() => undefined));
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    const acquireFinalAction = vi.fn();
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    const rejected = expect(pending).rejects.toThrow('execution session is unavailable');
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    expect(preflight).toContain('guarded_reload_wait_started');
    expect(preflight).toContain('guarded_reload_wait_failed');
    expect(preflight).toContain('session_unavailable');
    expect(preflight).not.toContain('guarded_reload_reverified');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
  });

  it('does not prepare a leased deposit when the guarded reload reaches login', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    let completeReload!: () => void;
    page.reload.mockImplementationOnce(
      () =>
        new Promise<null>((resolvePromise) => {
          completeReload = () => {
            page.navigate(LOGIN_URL);
            resolvePromise(null);
          };
        }),
    );
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    const acquireFinalAction = vi.fn();
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    completeReload();
    await expect(pending).rejects.toThrow('execution session is unavailable');
    expect(preflight).toContain('guarded_reload_wait_failed');
    expect(preflight).toContain('session_unavailable');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
  });

  it('does not prepare a leased deposit after a refreshed identity mismatch', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    let completeReload!: () => void;
    page.reload.mockImplementationOnce(
      () =>
        new Promise<null>((resolvePromise) => {
          completeReload = () => {
            page.navigate(AGENTS_URL);
            resolvePromise(null);
          };
        }),
    );
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      Object.assign(new Error('redacted identity mismatch'), {
        code: 'FETANAGENT_IDENTITY_MISMATCH',
      }),
    );
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    const acquireFinalAction = vi.fn();
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    completeReload();
    await expect(pending).rejects.toThrow('execution session is unavailable');
    expect(preflight).toContain('guarded_reload_wait_failed');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(session.isSignedInVerified()).toBe(false);
  });

  it('releases a waiting lease on session stop without preparing or fencing', async () => {
    const { page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    page.reload.mockImplementationOnce(() => new Promise<null>(() => undefined));
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    const acquireFinalAction = vi.fn();
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    await session.stop();
    await expect(pending).rejects.toThrow('execution session is unavailable');
    expect(preflight).toContain('guarded_reload_wait_failed');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
  });

  it('releases a waiting lease if the guarded browser closes', async () => {
    const { context, page, preflight, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    page.reload.mockImplementationOnce(() => new Promise<null>(() => undefined));
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    const acquireFinalAction = vi.fn();
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    await context.close();
    await expect(pending).rejects.toThrow('execution session is unavailable');
    expect(preflight).toContain('guarded_reload_wait_failed');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
  });

  it('restarts the idle clock after a Player lookup without passing the session-age cap', async () => {
    const { page, session } = await start();

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(session.executeSingleLookup('PLAYER-ALPHA')).resolves.toBe('found');
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES - 30_000);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('caps the idle preference at eight minutes after verified sign-in', async () => {
    const { page, session } = await start();

    await vi.advanceTimersByTimeAsync(6 * 60 * 1_000);
    await expect(session.executeSingleLookup('PLAYER-ALPHA')).resolves.toBe('found');
    await vi.advanceTimersByTimeAsync(2 * 60 * 1_000 - 1);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads during a routine deposit, even after the safety cap becomes due', async () => {
    const { page, session } = await start(AGENTS_URL, {
      ...config,
      routineDepositsEnabled: true,
    });
    let finishDeposit!: () => void;
    const depositWork = new Promise<void>((resolvePromise) => {
      finishDeposit = resolvePromise;
    });
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(async () => {
      await depositWork;
      return {
        outcome: 'submission_attempted',
        providerResponseDigest: `sha256:${'a'.repeat(64)}`,
        exactPlayerCreditMatch: true,
      };
    });

    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, async () => {
      throw new Error('The timer test must not request a transfer fence.');
    });
    await settleIdentityVerification();
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(EIGHT_MINUTES);
    expect(page.reload).not.toHaveBeenCalled();
    finishDeposit();
    await expect(pending).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000 - 1);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.reload).not.toHaveBeenCalled();
    await session.dismissSettledRoutineSuccess();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('returns to manual login without resuming Player work if the reload loses provider auth', async () => {
    const { context, events, page, session } = await start();
    page.reload.mockImplementationOnce(async () => {
      page.navigate(LOGIN_URL);
      return null;
    });

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)?.state).toBe('login_required');
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(1);
    expect(context.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.reason).toBe('login_lifetime_expired');
  });

  it('fails closed if the guarded same-page reload itself fails', async () => {
    const { diagnostics, events, page, session } = await start();
    page.reload.mockRejectedValueOnce(new Error('redacted navigation failure'));

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    await expect(session.done).rejects.toThrow('failed closed');
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)?.reason).toBe('provider_request_failed');
    expect(diagnostics).toContain('guarded_page_reload_failed');
    expect(JSON.stringify(events)).not.toContain('redacted navigation failure');
  });

  it('keeps signed routine Chrome open beyond 24 hours while re-verifying each guarded refresh', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, page, session } = await start(AGENTS_URL, routineConfig);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);

    expect(context.close).not.toHaveBeenCalled();
    expect(page.reload.mock.calls.length).toBeGreaterThan(100);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(
      page.reload.mock.calls.length + 1,
    );
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('keeps an uncertain routine window visible but permanently disarms Player work', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, page, session } = await start(AGENTS_URL, routineConfig);
    expect(session.isSignedInVerified()).toBe(true);

    session.pauseForReview();
    expect(events.at(-1)?.state).toBe('review_paused');
    expect(session.isSignedInVerified()).toBe(false);
    expect(context.close).not.toHaveBeenCalled();
    await expect(
      session.executeRoutineOneUseDeposit('12345678', 2500, async () => {
        throw new Error('A paused launch must not request another fence.');
      }),
    ).rejects.toThrow('unavailable');
    const transfer = await context.dispatch(DEPOSIT_URL, 'POST');
    expect(transfer.abort).toHaveBeenCalledTimes(1);
    expect(transfer.fetch).not.toHaveBeenCalled();

    page.navigate(LOGIN_URL);
    page.navigate(AGENTS_URL);
    await settleIdentityVerification();
    const blockedAfterSignIn = await context.dispatch(DEPOSIT_URL, 'POST');
    expect(blockedAfterSignIn.abort).toHaveBeenCalledTimes(1);
    expect(blockedAfterSignIn.fetch).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({
      state: 'review_paused',
      reason: 'mutation_attempt_blocked',
    });
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(context.close).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
    expect(session.isSignedInVerified()).toBe(false);

    await session.stop();
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('pauses routine Player work after an unavailable refresh identity and retries without closing Chrome', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, preflight, session } = await start(AGENTS_URL, routineConfig);
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      Object.assign(new Error('redacted unavailable header'), {
        code: 'FETANAGENT_IDENTITY_BINDING_UNAVAILABLE',
      }),
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(session.isSignedInVerified()).toBe(false);
    expect(context.close).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({
      state: 'signed_in_candidate',
      reason: 'identity_binding_unavailable',
      transferDisabled: true,
      detailsRedacted: true,
    });
    const acquireFinalAction = vi.fn(async () => ({
      playerId: '12345678',
      amountMinor: 2500,
      isFresh: () => true,
    }));
    dependencies.executeRoutineOneUseLocalKemerBetDeposit.mockImplementationOnce(
      async (_page, _playerId, _amountMinor, _lookup, _deposit, acquire) => {
        await acquire();
        return {
          outcome: 'submission_attempted',
          providerResponseDigest: `sha256:${'a'.repeat(64)}`,
          exactPlayerCreditMatch: true,
        };
      },
    );
    const pending = session.executeRoutineOneUseDeposit('12345678', 2500, acquireFinalAction);
    expect(preflight).toContain('guarded_reload_wait_started');
    expect(dependencies.executeRoutineOneUseLocalKemerBetDeposit).not.toHaveBeenCalled();
    expect(acquireFinalAction).not.toHaveBeenCalled();
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await expect(pending).resolves.toMatchObject({ outcome: 'submission_attempted' });
    expect(preflight).toContain('guarded_reload_reverified');
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(3);
    expect(session.isSignedInVerified()).toBe(true);
    expect(acquireFinalAction).toHaveBeenCalledOnce();
    expect(context.close).not.toHaveBeenCalled();
  });

  it('treats an unclassified frame error during a routine refresh as unavailable, never as a verified identity', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, session } = await start(AGENTS_URL, routineConfig);
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      new Error('redacted frame navigation error'),
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(session.isSignedInVerified()).toBe(false);
    expect(context.close).not.toHaveBeenCalled();
    expect(events.at(-1)?.reason).toBe('identity_binding_unavailable');
    expect(JSON.stringify(events)).not.toContain('redacted frame navigation error');

    await vi.advanceTimersByTimeAsync(15_000);
    expect(session.isSignedInVerified()).toBe(true);
  });

  it('cancels an unavailable routine identity retry when KemerBet returns to login', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, page, session } = await start(AGENTS_URL, routineConfig);
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      Object.assign(new Error('redacted unavailable header'), {
        code: 'FETANAGENT_IDENTITY_BINDING_UNAVAILABLE',
      }),
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    page.navigate(LOGIN_URL);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)?.state).toBe('login_required');
    expect(context.close).not.toHaveBeenCalled();
  });

  it('still closes a routine window if the refreshed KemerBet identity differs from its binding', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, session } = await start(AGENTS_URL, routineConfig);
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      Object.assign(new Error('redacted identity mismatch'), {
        code: 'FETANAGENT_IDENTITY_MISMATCH',
      }),
    );

    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.reason).toBe('identity_mismatch');
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('keeps routine Chrome open but pauses work after provider logout until manual reauthentication', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, page, session } = await start(AGENTS_URL, routineConfig);
    page.navigate(LOGIN_URL);
    expect(session.isSignedInVerified()).toBe(false);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    expect(context.close).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
    expect(events.at(-1)?.state).toBe('login_required');

    page.navigate(AGENTS_URL);
    await settleIdentityVerification();
    expect(session.isSignedInVerified()).toBe(true);
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SEVEN_MINUTES);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('signs in after a routine logout and resumes only after the bound account is verified', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const getSigninCredentials = vi.fn(async () => ({
      username: 'reviewed-agent',
      password: 'saved-password',
      revision: 1,
    }));
    const { context, diagnostics, page, session } = await start(
      AGENTS_URL,
      routineConfig,
      getSigninCredentials,
    );
    const usernameFill = vi.fn(async () => undefined);
    const passwordFill = vi.fn(async () => undefined);
    const submit = vi.fn(async () => {
      page.navigate(AGENTS_URL);
    });
    const form = {
      waitFor: vi.fn(async () => undefined),
      count: vi.fn(async () => 1),
      locator: vi.fn((selector: string) =>
        selector === 'input#userName'
          ? { fill: usernameFill }
          : selector === 'input#password'
            ? { fill: passwordFill }
            : { count: vi.fn(async () => 1), click: submit },
      ),
    };
    page.locator.mockImplementation((selector: string) =>
      selector.includes('iframe') ? { count: vi.fn(async () => 0) } : form,
    );

    page.navigate(LOGIN_URL);
    expect(session.isSignedInVerified()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(usernameFill).toHaveBeenCalledWith('reviewed-agent');
    expect(passwordFill).toHaveBeenCalledWith('saved-password');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(diagnostics).toContain('automatic_signin_submitted');
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(session.isSignedInVerified()).toBe(true);
    expect(context.close).not.toHaveBeenCalled();
  });

  it('keeps an initially signed-out routine window ready for a later Owner credential update', async () => {
    const routineConfig = { ...config, routineDepositsEnabled: true };
    const { context, events, session } = await start(LOGIN_URL, routineConfig);

    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(context.close).not.toHaveBeenCalled();
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)?.state).toBe('login_required');
    await session.stop();
  });

  it('reports a newly created local identity binding without exposing identity material', async () => {
    dependencies.verifyLocalKemerBetIdentity.mockResolvedValueOnce({
      bindingCreated: true,
      identityVerified: true,
      identifiersRedacted: true,
      transferDisabled: true,
    });
    const { events } = await start();
    expect(events.at(-1)).toEqual({
      state: 'signed_in_verified',
      reason: 'identity_binding_created',
      transferDisabled: true,
      detailsRedacted: true,
    });
    expect(JSON.stringify(events)).not.toContain('@');
  });

  it('fails closed when the local identity does not match the bound KemerBet account', async () => {
    dependencies.verifyLocalKemerBetIdentity.mockRejectedValueOnce(
      Object.assign(new Error('redacted identity mismatch'), {
        code: 'FETANAGENT_IDENTITY_MISMATCH',
      }),
    );
    await expect(start()).rejects.toThrow('could not start');
  });

  it('starts a fresh identity check after a login-page interruption invalidates an active check', async () => {
    let resolveFirstVerification:
      | ((result: {
          bindingCreated: boolean;
          identityVerified: true;
          identifiersRedacted: true;
          transferDisabled: true;
        }) => void)
      | undefined;
    dependencies.verifyLocalKemerBetIdentity.mockImplementationOnce(
      async () =>
        await new Promise((resolvePromise) => {
          resolveFirstVerification = resolvePromise;
        }),
    );
    const { events, page } = await start(LOGIN_URL);

    page.navigate(AGENTS_URL);
    await settleIdentityVerification();
    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(1);
    page.navigate(LOGIN_URL);
    page.navigate(AGENTS_URL);
    await settleIdentityVerification();

    resolveFirstVerification?.({
      bindingCreated: false,
      identityVerified: true,
      identifiersRedacted: true,
      transferDisabled: true,
    });
    await settleIdentityVerification();
    await settleIdentityVerification();

    expect(dependencies.verifyLocalKemerBetIdentity).toHaveBeenCalledTimes(2);
    expect(events.at(-1)?.state).toBe('signed_in_verified');
  });

  it.each([AGENTS_URL, `${AGENTS_URL}/`])(
    'recognizes only a page candidate on the reviewed main-frame URL %s, without API evidence',
    async (url) => {
      const { events, page } = await start(LOGIN_URL);
      page.navigate(url);
      await settleIdentityVerification();
      expect(events.at(-1)).toEqual({
        state: 'signed_in_verified',
        transferDisabled: true,
        detailsRedacted: true,
      });
      expect(events.map((event) => event.state)).not.toContain('authenticated');
    },
  );

  it.each([
    `${AGENTS_URL}?unexpected=1`,
    `${AGENTS_URL}#unexpected`,
    `${AGENTS_URL}-other`,
    'https://agentsystem.admindigi.com/Agents',
    'https://example.invalid/agents',
  ])('does not classify a non-reviewed agent URL as a candidate: %s', async (url) => {
    const { events, page } = await start(LOGIN_URL);
    page.navigate(url);
    expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);
  });

  it('ignores child-frame navigation when determining the main agent-page candidate', async () => {
    const { events, page } = await start(LOGIN_URL);
    const eventsBeforeChildFrame = events.length;
    page.emit('framenavigated', { url: () => AGENTS_URL });
    expect(events).toHaveLength(eventsBeforeChildFrame);
    expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);

    page.navigate(AGENTS_URL);
    await settleIdentityVerification();
    expect(events.at(-1)?.state).toBe('signed_in_verified');
  });

  it.each([
    '',
    '?languageCode=en',
    '?languageCode=am',
    '?languageCode=en-US',
    '?languageCode=EN',
    '?languageCode=ENG',
    '?languageCode=am_ET',
  ])(
    'does not depend on Account/Info ordering or locale %s and never reads its content',
    async (query) => {
      const { events, page } = await start(LOGIN_URL);
      expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);
      const response = fakeAccountInfoResponse({ url: `${ACCOUNT_INFO_URL}${query}` });

      page.emit('response', response);
      expect(events.at(-1)?.state).toBe('login_required');
      expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);
      page.navigate(AGENTS_URL);
      await settleIdentityVerification();
      page.emit('response', response);

      expect(events.at(-1)).toEqual({
        state: 'signed_in_verified',
        transferDisabled: true,
        detailsRedacted: true,
      });
      expect(events.filter((event) => event.state === 'signed_in_candidate')).toHaveLength(1);
      expect(events.map((event) => event.state)).not.toContain('authenticated');
      for (const read of [
        response.body,
        response.json,
        response.text,
        response.headers,
        response.allHeaders,
      ]) {
        expect(read).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    { status: 201 },
    { status: 204 },
    { status: 400 },
    { status: 401 },
    { status: 403 },
    { status: 500 },
    { method: 'POST' },
    { method: 'HEAD' },
    { url: `${ACCOUNT_INFO_URL}?unexpected=1` },
    { url: `${ACCOUNT_INFO_URL}?languageCode=` },
    { url: `${ACCOUNT_INFO_URL}?languageCode=english` },
    { url: `${ACCOUNT_INFO_URL}?languageCode=en&languageCode=am` },
    { url: `${ACCOUNT_INFO_URL}?languageCode=en&extra=1` },
    { url: `${ACCOUNT_INFO_URL}#unexpected` },
    { url: `${ACCOUNT_INFO_URL}/` },
    { url: 'https://example.invalid/Account/Info' },
  ])('does not promote rejected or non-exact Account/Info evidence: %j', async (options) => {
    const { events, page } = await start(LOGIN_URL);
    page.emit('response', fakeAccountInfoResponse(options));
    expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);
  });

  it('ignores Account/Info evidence on the login page', async () => {
    const { events, page } = await start(LOGIN_URL);
    page.emit('response', fakeAccountInfoResponse());
    expect(events.at(-1)?.state).toBe('login_required');
    expect(events.some((event) => event.state === 'signed_in_candidate')).toBe(false);
  });

  it('does not extend the twelve-hour candidate deadline on repeated agent navigation or response events', async () => {
    const { context, events, page, session } = await start();
    page.emit('response', fakeAccountInfoResponse());
    await vi.advanceTimersByTimeAsync(TWELVE_HOURS - 60 * 60 * 1_000);
    page.navigate(AGENTS_URL);
    page.navigate(`${AGENTS_URL}/`);
    page.emit('response', fakeAccountInfoResponse());
    await vi.advanceTimersByTimeAsync(60 * 60 * 1_000 - 1);
    expect(context.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    await expect(session.done).resolves.toBeUndefined();
    expect(page.reload).toHaveBeenCalled();
    expect(events.filter((event) => event.state === 'signed_in_candidate')).toHaveLength(1);
    expect(events.at(-1)).toEqual({
      state: 'stopped',
      reason: 'candidate_lifetime_complete',
      transferDisabled: true,
      detailsRedacted: true,
    });
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('resets a returned candidate to a fresh ten-minute login window without sliding on reload', async () => {
    const { context, events, page, session } = await start();
    expect(session.isSignedInVerified()).toBe(true);
    await vi.advanceTimersByTimeAsync(8 * 60 * 1_000);
    page.emit('response', fakeAccountInfoResponse());
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1_000);
    page.navigate(LOGIN_URL);
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)?.state).toBe('login_required');
    // A delayed account response cannot restore candidate state after returning to login.
    page.emit('response', fakeAccountInfoResponse());
    expect(events.filter((event) => event.state === 'signed_in_candidate')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(9 * 60 * 1_000);
    page.navigate(LOGIN_RETRY_URL);
    await vi.advanceTimersByTimeAsync(60 * 1_000 - 1);
    expect(context.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(session.done).rejects.toThrow('failed closed');
    expect(session.isSignedInVerified()).toBe(false);
    expect(events.at(-1)).toEqual({
      state: 'failed',
      reason: 'login_lifetime_expired',
      transferDisabled: true,
      detailsRedacted: true,
    });
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('ignores an already-queued login deadline after the same browser becomes verified', async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let queuedLoginDeadline: (() => void) | undefined;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: (...arguments_: unknown[]) => void,
      delay?: number,
      ...arguments_: unknown[]
    ): ReturnType<typeof setTimeout> => {
      if (delay === TEN_MINUTES && queuedLoginDeadline === undefined) {
        queuedLoginDeadline = () => Reflect.apply(callback, undefined, arguments_);
        return Reflect.apply(originalSetTimeout, globalThis, [() => undefined, delay]);
      }
      return Reflect.apply(originalSetTimeout, globalThis, [callback, delay, ...arguments_]);
    }) as typeof setTimeout);
    const { context, events, page } = await start(LOGIN_URL);
    expect(queuedLoginDeadline).toBeDefined();

    page.navigate(AGENTS_URL);
    await settleIdentityVerification();
    expect(events.at(-1)?.state).toBe('signed_in_verified');
    queuedLoginDeadline!();
    await Promise.resolve();

    expect(context.close).not.toHaveBeenCalled();
    expect(events.at(-1)?.state).toBe('signed_in_verified');
  });

  it('ignores an already-queued candidate deadline after returning to login', async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let queuedCandidateDeadline: (() => void) | undefined;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: (...arguments_: unknown[]) => void,
      delay?: number,
      ...arguments_: unknown[]
    ): ReturnType<typeof setTimeout> => {
      if (delay === TWELVE_HOURS && queuedCandidateDeadline === undefined) {
        queuedCandidateDeadline = () => Reflect.apply(callback, undefined, arguments_);
        return Reflect.apply(originalSetTimeout, globalThis, [() => undefined, delay]);
      }
      return Reflect.apply(originalSetTimeout, globalThis, [callback, delay, ...arguments_]);
    }) as typeof setTimeout);
    const { context, events, page } = await start();
    expect(queuedCandidateDeadline).toBeDefined();

    page.navigate(LOGIN_URL);
    expect(events.at(-1)?.state).toBe('login_required');
    queuedCandidateDeadline!();
    await Promise.resolve();

    expect(context.close).not.toHaveBeenCalled();
    expect(events.at(-1)?.state).toBe('login_required');
  });

  it('does not extend the initial ten-minute login deadline on repeated login navigation', async () => {
    const { context, events, page, session } = await start(LOGIN_URL);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1);
    page.navigate(LOGIN_RETRY_URL);
    expect(context.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.reason).toBe('login_lifetime_expired');
  });

  it('keeps the twelve-hour-ten-minute process cap when login and candidate states repeat', async () => {
    const { context, events, page, session } = await start();
    await vi.advanceTimersByTimeAsync(TWELVE_HOURS - TEN_MINUTES);
    page.navigate(LOGIN_URL);
    await vi.advanceTimersByTimeAsync(60 * 1_000);
    page.navigate(AGENTS_URL);
    await vi.advanceTimersByTimeAsync(19 * 60 * 1_000 - 1);
    expect(context.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    await expect(session.done).resolves.toBeUndefined();
    expect(events.at(-1)?.reason).toBe('session_lifetime_complete');
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it.each([LOGIN_URL, AGENTS_URL])(
    'aborts a denied provider mutation without sending it or destroying the browser at %s',
    async (landingUrl) => {
      const { context, events } = await start(landingUrl);

      const route = await context.dispatch(DEPOSIT_URL, 'POST');

      expect(route.abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
      expect(route.continue).not.toHaveBeenCalled();
      expect(route.fetch).not.toHaveBeenCalled();
      expect(route.fulfill).not.toHaveBeenCalled();
      expect(context.close).not.toHaveBeenCalled();
      expect(context.unroute).not.toHaveBeenCalled();
      expect(context.unrouteAll).not.toHaveBeenCalled();
      expect(events.at(-1)).toEqual({
        state: landingUrl === AGENTS_URL ? 'signed_in_verified' : 'login_required',
        reason: 'mutation_attempt_blocked',
        transferDisabled: true,
        detailsRedacted: true,
      });
      const second = await context.dispatch(DEPOSIT_URL, 'GET');
      expect(second.abort).toHaveBeenCalledTimes(1);
      expect(second.fetch).not.toHaveBeenCalled();
    },
  );

  it('forwards an approved provider read with redirects and retries disabled, without reading its body', async () => {
    const { context } = await start();

    const route = await context.dispatch(ACCOUNT_INFO_URL, 'GET');

    expect(route.fetch).toHaveBeenCalledExactlyOnceWith({
      url: ACCOUNT_INFO_URL,
      maxRedirects: 0,
      maxRetries: 0,
      timeout: 30_000,
    });
    expect(route.fulfill).toHaveBeenCalledExactlyOnceWith({ response: route.response });
    expect(route.response.dispose).toHaveBeenCalledTimes(1);
    expect(route.response.body).not.toHaveBeenCalled();
    expect(route.abort).not.toHaveBeenCalled();
    expect(route.continue).not.toHaveBeenCalled();
  });

  it.each([307, 308])(
    'does not follow a permitted login POST redirected with HTTP %i to a deposit',
    async (responseStatus) => {
      const { context, events, page } = await start();
      page.navigate(LOGIN_URL);
      const loginUrl = 'https://admin-api.agt-digi.com/Account/Login';

      const route = await context.dispatch(loginUrl, 'POST', {
        responseStatus,
        responseHeaders: { location: DEPOSIT_URL },
      });

      expect(route.fetch).toHaveBeenCalledExactlyOnceWith({
        url: loginUrl,
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 30_000,
      });
      expect(route.abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
      expect(route.continue).not.toHaveBeenCalled();
      expect(route.fulfill).not.toHaveBeenCalled();
      expect(route.response.body).not.toHaveBeenCalled();
      expect(route.response.dispose).toHaveBeenCalledTimes(1);
      expect(context.close).not.toHaveBeenCalled();
      expect(events.at(-1)?.reason).toBe('mutation_attempt_blocked');
    },
  );

  it('turns a safe navigation redirect into a new guarded navigation rather than fetching its target', async () => {
    const { context } = await start();

    const route = await context.dispatch(AGENTS_URL, 'GET', {
      navigation: true,
      responseStatus: 302,
      responseHeaders: { location: '/login?et=1' },
    });

    expect(route.fetch).toHaveBeenCalledExactlyOnceWith({
      url: AGENTS_URL,
      maxRedirects: 0,
      maxRetries: 0,
      timeout: 30_000,
    });
    expect(route.fulfill).toHaveBeenCalledExactlyOnceWith({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      body: expect.stringContaining(`url=${LOGIN_RETRY_URL}`),
    });
    expect(route.response.body).not.toHaveBeenCalled();
    expect(route.response.dispose).toHaveBeenCalledTimes(1);
    expect(route.continue).not.toHaveBeenCalled();
    expect(route.abort).not.toHaveBeenCalled();
  });

  it('keeps the context request guard installed until browser shutdown is confirmed', async () => {
    const { context, session } = await start();
    let resolveClose!: () => void;
    context.close.mockImplementationOnce(
      () => new Promise<void>((resolvePromise) => (resolveClose = resolvePromise)),
    );

    const stopping = session.stop();
    try {
      expect(context.close).toHaveBeenCalledTimes(1);
      expect(dependencies.releaseSessionLock).not.toHaveBeenCalled();
      const route = await context.dispatch(DEPOSIT_URL, 'POST');
      expect(route.abort).toHaveBeenCalledTimes(1);
      expect(route.continue).not.toHaveBeenCalled();
      expect(route.fetch).not.toHaveBeenCalled();
      expect(context.unroute).not.toHaveBeenCalled();
      expect(context.unrouteAll).not.toHaveBeenCalled();
    } finally {
      resolveClose();
      await stopping;
    }
    await expect(session.done).resolves.toBeUndefined();
    expect(dependencies.releaseSessionLock).toHaveBeenCalledTimes(1);
    expect(context.unroute).not.toHaveBeenCalled();
    expect(context.unrouteAll).not.toHaveBeenCalled();
  });

  it('retains the request guard and profile lock when browser closure fails', async () => {
    const { context, events, session } = await start();
    context.close.mockRejectedValueOnce(new Error('Synthetic close failure'));

    await session.stop();

    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.reason).toBe('shutdown_unconfirmed');
    expect(dependencies.releaseSessionLock).not.toHaveBeenCalled();
    expect(context.unroute).not.toHaveBeenCalled();
    expect(context.unrouteAll).not.toHaveBeenCalled();
    const route = await context.dispatch(DEPOSIT_URL, 'POST');
    expect(route.abort).toHaveBeenCalledTimes(1);
    expect(route.fetch).not.toHaveBeenCalled();
  });

  it('does not confirm clean stop when the profile lock cannot be released', async () => {
    const { events, session } = await start();
    dependencies.releaseSessionLock.mockRejectedValueOnce(new Error('Synthetic lock failure'));

    await session.stop();

    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.state).toBe('failed');
    expect(events.at(-1)?.reason).toBe('shutdown_unconfirmed');
  });

  it('fails closed when spontaneous browser closure cannot release its profile lock', async () => {
    const { context, events, session } = await start();
    dependencies.releaseSessionLock.mockRejectedValueOnce(new Error('Synthetic lock failure'));

    context.emit('close');

    await expect(session.done).rejects.toThrow('failed closed');
    expect(events.at(-1)?.state).toBe('failed');
    expect(events.at(-1)?.reason).toBe('shutdown_unconfirmed');
  });
});
