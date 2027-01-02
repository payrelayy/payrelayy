import { createContext, runInContext } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

import {
  OWNER_CONTROL_GROUPS,
  OWNER_DASHBOARD_JAVASCRIPT,
  ownerDashboardHtml,
} from './owner-dashboard.js';

type BrowserEvent = Readonly<{ preventDefault(): void; isTrusted?: boolean }>;
type BrowserListener = (event: BrowserEvent) => Promise<void> | void;
type BrowserFetchInit = Readonly<{ signal?: AbortSignal }> & Record<string, unknown>;
type BrowserFetchOverride = (
  url: string,
  init: BrowserFetchInit,
) => Promise<unknown> | unknown | undefined;

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly children: unknown[] = [];
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, BrowserListener>();
  elements = Object.assign([] as FakeElement[], {}) as FakeElement[] & Record<string, FakeElement>;
  checked = false;
  className = '';
  disabled = false;
  focused = false;
  height = 720;
  hidden = false;
  href = '';
  maxLength = 0;
  minLength = 0;
  pattern = '';
  tabIndex = 0;
  textContent = '';
  type = '';
  value = '';
  width = 1280;

  addEventListener(type: string, listener: BrowserListener): void {
    this.listeners.set(type, listener);
  }

  append(...children: unknown[]): void {
    this.children.push(...children);
  }

  focus(): void {
    this.focused = true;
  }

  getBoundingClientRect(): Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }> {
    return { height: this.height, left: 0, top: 0, width: this.width };
  }

  getContext(): Readonly<{ clearRect(): void; drawImage(): void }> {
    return { clearRect() {}, drawImage() {} };
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'href') this.href = '';
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  replaceChildren(...children: unknown[]): void {
    this.children.splice(0, this.children.length, ...children);
  }

  reset(): void {
    for (const control of this.elements) {
      control.value = '';
      control.checked = false;
    }
  }
}

function paymentActionLabels(card: FakeElement): string[] {
  const actions = card.children.find(
    (child): child is FakeElement =>
      child instanceof FakeElement && child.className === 'request-actions',
  );
  return actions?.children.map((child) => (child as FakeElement).textContent) ?? [];
}

function response(status: number, body: unknown) {
  const value = {
    clone: () => value,
    json: async () => body,
    ok: status >= 200 && status < 300,
    status,
  };
  return value;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function pairingReceipt(expiresAt: string) {
  const pairingPackage =
    'fetanagent-pairing-v1.' +
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        pairingId: '22222222-2222-4222-8222-222222222222',
        pairingNonceDigest: `sha256:${'a'.repeat(64)}`,
        expiresAt,
      }),
      'utf8',
    ).toString('base64url');
  return {
    alreadyIssued: false,
    assignmentPollingAllowed: false,
    expiresAt,
    moneyMovementAllowed: false,
    pairingOnly: true,
    pairingPackage,
  } as const;
}

function companionPairingReceipt(expiresAt: string) {
  const expiresAtMilliseconds = Date.parse(expiresAt);
  const issuedAt = new Date(expiresAtMilliseconds - 12 * 60 * 60 * 1_000).toISOString();
  const pairingPackage =
    'fetanagent-companion-pairing-v1.' +
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        protocolMode: 'local_companion_no_transfer_v1',
        pairingId: '22222222-2222-4222-8222-222222222222',
        pairingNonceDigest: `sha256:${'a'.repeat(64)}`,
        issuedAt,
        expiresAt,
        endpoint: 'https://device.fetanagent.com/v1/companion/device/enrollments:pair',
        signerKeyId: 'companion-server-production-v1',
        serverSigningPublicKeySpki: 'A'.repeat(122),
        serverSigningPublicKeySpkiSha256: `sha256:${'b'.repeat(64)}`,
        minimumCompanionVersion: '0.1.10',
        oneUse: true,
        accountMutationAllowed: false,
        balanceMutationAllowed: false,
        providerMutationAllowed: false,
        paymentAllowed: false,
        depositAllowed: false,
        withdrawAllowed: false,
        transferAllowed: false,
        settlementAllowed: false,
        finalActionAllowed: false,
        financialActionAllowed: false,
        moneyMovementAllowed: false,
        transferDisabled: true,
        identifiersRedacted: true,
        moneyMoved: false,
      }),
      'utf8',
    ).toString('base64url');
  return {
    alreadyIssued: false,
    devicePlatform: 'windows',
    expiresAt,
    lookupAllowed: false,
    moneyMovementAllowed: false,
    pairingOnly: true,
    pairingPackage,
    transferDisabled: true,
  } as const;
}

function companionLookupReceipt(state: 'pending' | 'completed' | 'review_required' = 'pending') {
  const terminal = state === 'completed' || state === 'review_required';
  return {
    assignmentId: '33333333-3333-4333-8333-333333333333',
    state,
    issuedAt: '2099-09-04T12:00:00.000Z',
    expiresAt: '2099-09-05T00:00:00.000Z',
    ...(terminal
      ? {
          completedAt: '2099-09-04T12:04:00.000Z',
          foundCount: state === 'completed' ? 5 : 4,
          notFoundCount: 0,
          reviewRequiredCount: state === 'completed' ? 0 : 1,
        }
      : {}),
    playerCount: 5,
    platformCode: 'kemerbet',
    lookupMode: 'find_only',
    identifiersRedacted: true,
    transferDisabled: true,
    moneyMovementAllowed: false,
    moneyMoved: false,
    alreadyIssued: false,
  } as const;
}

function kemerbetAgentProfile() {
  return {
    configuredAt: '2026-09-10T08:00:00.000Z',
    configurationReason: 'initial_configuration',
    platformAgentAccountId: '77777777-7777-4777-8777-777777777777',
    platformCode: 'kemerbet',
    profileContractVersion: 1,
    profileLabel: 'Primary KemerBet agent revision 1',
    profileRevision: 1,
    profileStatus: 'active',
  } as const;
}

function ordinaryKemerbetSession() {
  return {
    active: false,
    loginRequired: false,
    phase: 'idle',
    signedIn: false,
    transferDisabled: true,
  } as const;
}

function recoveryRequiredKemerbetSession() {
  return {
    ...ordinaryKemerbetSession(),
    quarantine: {
      reasonCode: 'profile_integrity_unverified',
      recoveryRequired: true,
    },
  } as const;
}

function ownerBrowserHarness(
  dashboardStatus: 401 | 403 | 503,
  options: Readonly<{
    companionDevicePairingConfigured?: boolean;
    confirm?: boolean;
    devicePairingConfigured?: boolean;
    fetchOverride?: BrowserFetchOverride;
    browserSessionOverride?: BrowserFetchOverride;
    initialSessionStorage?: Readonly<Record<string, string>>;
    nowMs?: number;
    randomUUID?: () => string;
  }> = {},
) {
  let clockMs = options.nowMs ?? Date.now();
  const sessionStartedAt = clockMs;
  class BrowserDate extends Date {
    static override now(): number {
      return clockMs;
    }
  }
  const elements = new Map<string, FakeElement>();
  const element = (selector: string) => {
    const current = elements.get(selector);
    if (current) return current;
    const created = new FakeElement();
    elements.set(selector, created);
    return created;
  };
  const namedElements = (values: Record<string, FakeElement>) => {
    const list = Object.values(values) as FakeElement[] & Record<string, FakeElement>;
    Object.assign(list, values);
    return list;
  };

  const email = element('#email');
  const password = element('#password');
  element('#login-form').elements = namedElements({ email, password });
  element('#receiver-sms-inbox-provider-filter').value = 'all';
  element('#receiver-sms-inbox-status-filter').value = 'all';

  element('#support-contact-form').elements = namedElements({
    telegramUsername: element('#support-contact-username'),
    confirmation: element('#support-contact-confirmation'),
    save: element('#support-contact-save'),
    clear: element('#support-contact-clear'),
  });
  element('#withdrawal-contact-form').elements = namedElements({
    telegramUsername: element('#withdrawal-contact-username'),
    confirmation: element('#withdrawal-contact-confirmation'),
    save: element('#withdrawal-contact-save'),
    clear: element('#withdrawal-contact-clear'),
  });
  element('#receiver-form').elements = namedElements({
    accountHolderName: element('#receiver-holder-name'),
    accountReference: element('#receiver-account-reference'),
    providerCode: element('#receiver-provider'),
    rotationReason: element('#receiver-rotation-reason'),
  });
  element('#cbe-bank-manual-form').elements = namedElements({
    reference: element('#cbe-bank-manual-reference'),
  });
  element('#cbe-upgrade-form').elements = namedElements({
    accountReference: element('#cbe-upgrade-phone'),
    confirmation: element('#cbe-upgrade-confirmation'),
    submit: element('#cbe-upgrade-submit'),
  });
  const kemerbetAgentProfileReason = element('#kemerbet-agent-profile-reason');
  kemerbetAgentProfileReason.value = 'initial_configuration';
  element('#kemerbet-agent-profile-form').elements = namedElements({
    configurationReason: kemerbetAgentProfileReason,
    confirmation: element('#kemerbet-agent-profile-confirmation'),
    submit: element('#kemerbet-agent-profile-submit'),
  });
  element('#telebirr-device-pairing-form').elements = namedElements({
    confirmation: element('#telebirr-device-pairing-confirmation'),
    submit: element('#telebirr-device-pairing-button'),
  });
  element('#companion-device-pairing-form').elements = namedElements({
    confirmation: element('#companion-device-pairing-confirmation'),
    submit: element('#companion-device-pairing-button'),
  });
  element('#companion-lookup-form').elements = namedElements({
    confirmation: element('#companion-lookup-confirmation'),
    submit: element('#companion-lookup-button'),
  });
  element('#pilot-prepare-form').elements = namedElements({
    confirmation: element('#pilot-confirmation'),
    submit: element('#pilot-prepare-button'),
  });

  const stored = new Map<string, string>(Object.entries(options.initialSessionStorage ?? {}));
  const sessionStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => void stored.delete(key),
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  let nextTimer = 0;
  const timers = new Map<number, Readonly<{ callback: () => void; delay: number }>>();
  const window = {
    clearTimeout: (timer: number) => void timers.delete(timer),
    confirm: (_message: string) => options.confirm ?? false,
    sessionStorage,
    setTimeout: (callback: () => void, delay: number) => {
      nextTimer += 1;
      timers.set(nextTimer, { callback, delay });
      return nextTimer;
    },
  };
  const fetchCalls: Array<Readonly<{ init: BrowserFetchInit; url: string }>> = [];
  const copiedText: string[] = [];
  const fetchImplementation = async (input: unknown, init: BrowserFetchInit = {}) => {
    const url = String(input);
    fetchCalls.push({ init, url });
    if (url === '/v1/owner/browser-session') {
      return (
        options.browserSessionOverride?.(url, init) ??
        response(200, {
          session: {
            absoluteExpiresAt: new Date(sessionStartedAt + 7 * 24 * 60 * 60 * 1_000).toISOString(),
            idleExpiresAt: new Date(clockMs + 12 * 60 * 60 * 1_000).toISOString(),
          },
        })
      );
    }
    const overridden = options.fetchOverride?.(url, init);
    if (overridden !== undefined) return overridden;
    if (
      url.startsWith('/v1/owner/submitted-payments?') ||
      url.startsWith('/v1/owner/cbe-bank-submitted-payments?')
    )
      return response(200, { payments: [] });
    if (url === '/owner/config.json') {
      return response(200, {
        companionDevicePairingConfigured: options.companionDevicePairingConfigured ?? false,
        deploymentTarget: 'production',
        publishableKey: `sb_publishable_${'a'.repeat(32)}`,
        supabaseUrl: 'https://xzztugbgtulptnbpoelr.supabase.co',
        telebirrDevicePairingConfigured: options.devicePairingConfigured ?? false,
      });
    }
    if (url.endsWith('/auth/v1/token?grant_type=password')) {
      return response(200, {
        access_token: 'header.payload.signature-with-safe-characters',
        expires_in: 3600,
        refresh_token: 'abcdefghijkl',
      });
    }
    return response(dashboardStatus, { error: 'test_dashboard_failure' });
  };

  const context = createContext({
    AbortController,
    Date: options.nowMs === undefined ? Date : BrowserDate,
    URL,
    TextDecoder,
    Uint8Array,
    atob: (value: string) => Buffer.from(value, 'base64').toString('binary'),
    btoa: (value: string) => Buffer.from(value, 'binary').toString('base64'),
    createImageBitmap: async () => ({ close() {} }),
    crypto: {
      randomUUID: options.randomUUID ?? (() => '11111111-1111-4111-8111-111111111111'),
    },
    document: {
      addEventListener: (name: string, callback: BrowserListener) =>
        element('document').addEventListener(name, callback),
      hidden: false,
      createElement: (_name: string) => new FakeElement(),
      querySelector: element,
      querySelectorAll: (_selector: string) => [] as FakeElement[],
    },
    encodeURIComponent,
    fetch: fetchImplementation,
    navigator: {
      clipboard: {
        writeText: async (value: string) => {
          copiedText.push(value);
        },
      },
    },
    window,
  } as Record<string, unknown>);
  runInContext(OWNER_DASHBOARD_JAVASCRIPT, context);

  return {
    call<T>(name: string, ...args: unknown[]): Promise<T> {
      const value = context[name];
      if (typeof value !== 'function') throw new Error(`Missing browser function: ${name}`);
      return Promise.resolve((value as (...values: unknown[]) => T)(...args));
    },
    element,
    advanceTime(milliseconds: number) {
      clockMs += milliseconds;
    },
    evaluate(source: string) {
      return runInContext(source, context);
    },
    expireLatestTimer(delay: number) {
      const match = [...timers.entries()].filter(([, timer]) => timer.delay === delay).at(-1);
      if (!match) throw new Error(`No active ${delay}ms browser timer.`);
      timers.delete(match[0]);
      match[1].callback();
    },
    fetchCalls,
    copiedText,
    sessionStorage,
    async signIn() {
      email.value = 'owner@example.test';
      password.value = 'correct-private-password';
      const submit = element('#login-form').listeners.get('submit');
      if (!submit) throw new Error('Owner submit listener was not installed.');
      await submit({ preventDefault() {} });
    },
  };
}

describe('Owner full payment identifiers', () => {
  it.each(['pending', 'approved', 'rejected'] as const)(
    'renders the full receiving account and reference for a %s submitted payment',
    async (status) => {
      const browser = ownerBrowserHarness(503);
      const payment = {
        caseId: null,
        candidateId: '22222222-2222-4222-8222-222222222222',
        legacyCandidateId: null,
        paymentEventId: null,
        providerCode: 'cbe_birr',
        submittedAt: '2026-10-20T10:00:00Z',
        paymentAt: null,
        amountMinor: null,
        referenceMasked: '***QX7U',
        reference: 'DJR41T3QX7U',
        receiverAccountId: '55555555-5555-4555-8555-555555555555',
        receiverAccountMasked: '***3456',
        receiverAccount: '251000003456',
        playerId: '12345678',
        status,
        statusDetail: 'Test submission',
        ownerCaseStatus: null,
        canApprove: false,
        canReject: false,
        canRecordStoppedCredit: false,
        canRecordFencedOutsideCredit: false,

        pauseReview: false,
        rejectionReason: null,
        decidedAt: null,
        completedAt: null,
      };
      expect(await browser.call('validManualPaymentCase', payment)).toBe(true);
      const card = await browser.call('renderManualPaymentCase', payment);
      const rendered = JSON.stringify(card);
      expect(rendered).toContain('DJR41T3QX7U');
      expect(rendered).toContain('251000003456');
      expect(rendered).toContain('12345678');
    },
  );

  it('renders full SMS identifiers and labels a historical missing reference', async () => {
    const browser = ownerBrowserHarness(503);
    const payment = {
      paymentEventId: '44444444-4444-4444-8444-444444444444',
      providerCode: 'cbe_birr',
      paymentAt: '2026-10-23T09:00:00Z',
      receivedAt: '2026-10-23T09:00:10Z',
      amountMinor: '3300',
      receiverAccountMasked: '***3456',
      receiverAccount: '251000003456',
      receiverHolderName: 'Receiver',
      referenceMasked: '***QX7U',
      reference: 'DJR41T3QX7U',
      candidateId: '22222222-2222-4222-8222-222222222222',
      playerMasked: '***5678',
      playerId: '12345678',
      status: 'pending_review',
      caseId: null,
      canMarkManuallyCredited: false,
    };
    expect(await browser.call('validSmsInboxPayment', payment)).toBe(true);
    const rendered = JSON.stringify(await browser.call('renderSmsInboxPayment', payment));
    expect(rendered).toContain('DJR41T3QX7U');
    expect(rendered).toContain('251000003456');
    expect(rendered).toContain('12345678');
    const oldSms = {
      ...payment,
      reference: null,
      referenceMasked: null,
      candidateId: null,
      playerId: null,
      playerMasked: null,
      status: 'unmatched',
    };
    expect(await browser.call('validSmsInboxPayment', oldSms)).toBe(true);
    expect(JSON.stringify(await browser.call('renderSmsInboxPayment', oldSms))).toContain(
      'Reference not stored for older SMS',
    );
  });

  it('renders full payment methods and retired receiver accounts', async () => {
    const catalog = {
      version: 1,
      platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: true }],
      methods: [
        { code: 'cbe_birr', displayName: 'CBE Birr registry', accepting: true, implemented: true },
        { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
      ],
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/public/deposit-catalog' ? response(200, catalog) : undefined,
    });
    expect(await browser.call('loadPublicDepositCatalog')).toEqual(catalog);
    expect(await browser.call('validPublicDepositCatalog', catalog)).toEqual(catalog);
    const onewinOnlyCatalog = {
      ...catalog,
      platforms: [
        { code: 'kemerbet', displayName: 'KemerBet', available: false },
        { code: 'onewin', displayName: '1win', available: true },
      ],
    };
    expect(await browser.call('validPublicDepositCatalog', onewinOnlyCatalog)).toEqual(
      onewinOnlyCatalog,
    );
    expect(await browser.call('catalogMethodReady', onewinOnlyCatalog, 'cbe_birr')).toBe(true);
    expect(await browser.call('catalogMethodReady', catalog, 'cbe_birr')).toBe(true);
    expect(
      await browser.call('validPublicDepositCatalog', {
        ...onewinOnlyCatalog,
        platforms: onewinOnlyCatalog.platforms.map((platform) => ({
          ...platform,
          available: false,
        })),
      }),
    ).toBeUndefined();
    expect(
      await browser.call('validPublicDepositCatalog', {
        ...catalog,
        platforms: [
          ...catalog.platforms,
          { code: 'future', displayName: 'Future', available: true },
        ],
      }),
    ).toBeUndefined();
    expect(
      await browser.call('validPublicDepositCatalog', {
        ...catalog,
        methods: [
          ...catalog.methods,
          { code: 'future_bank', displayName: 'Future Bank', accepting: true, implemented: true },
        ],
      }),
    ).toBeUndefined();
    const method = {
      providerCode: 'cbe_birr',
      ownerEnabled: true,
      readiness: 'ready',
      receiverName: 'Receiver',
      receiverMasked: '***3456',
      receiverReference: '251000003456',
      pendingJobs: 0,
      fencedAttempts: 0,
      changedAt: '2026-10-23T09:00:00Z',
    };
    expect(await browser.call('validPaymentMethod', method)).toEqual(method);
    await browser.call('renderPaymentMethods', [method], catalog);
    expect(JSON.stringify(browser.element('#payment-methods-list'))).toContain('251000003456');
    expect(JSON.stringify(browser.element('#payment-methods-list'))).toContain('CBE Birr registry');

    await browser.call(
      'renderPaymentMethods',
      [{ ...method, ownerEnabled: false, readiness: 'new_receiver_sms_not_seen' }],
      catalog,
    );
    const reviewCard = browser.element('#payment-methods-list').children[0] as FakeElement;
    const reviewActions = reviewCard.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'request-actions',
    );
    expect((reviewActions?.children[0] as FakeElement).disabled).toBe(false);
    await browser.call(
      'renderPaymentMethods',
      [{ ...method, ownerEnabled: false, readiness: 'credit_worker_offline' }],
      catalog,
    );
    const offlineCard = browser.element('#payment-methods-list').children[0] as FakeElement;
    const offlineActions = offlineCard.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'request-actions',
    );
    expect((offlineActions?.children[0] as FakeElement).disabled).toBe(true);
    await browser.call(
      'renderPaymentMethods',
      [{ ...method, ownerEnabled: false, readiness: 'ready' }],
      onewinOnlyCatalog,
    );
    const onewinCard = browser.element('#payment-methods-list').children[0] as FakeElement;
    const onewinActions = onewinCard.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'request-actions',
    );
    expect((onewinActions?.children[0] as FakeElement).disabled).toBe(false);

    const retired = {
      accountHolderName: 'Former Receiver',
      accountReferenceMasked: '***9876',
      accountReference: '251000009876',
      activeFrom: '2026-10-18T15:00:00Z',
      protectedReference: true,
      providerCode: 'cbe_birr',
      providerDisplayName: 'CBE Birr',
      receiverRevisionId: '33333333-3333-4333-8333-333333333333',
      receiverStatus: 'inactive',
      retiredAt: '2026-10-19T15:00:00Z',
      revision: 1,
      rotationReason: 'account_rotation',
    };
    expect(await browser.call('validReceiver', retired)).toEqual(retired);
    const retiredLegacyPhone = {
      ...retired,
      accountReferenceMasked: '***3456',
      accountReference: '091123456',
      receiverRevisionId: '44444444-4444-4444-8444-444444444444',
    };
    expect(await browser.call('validReceiver', retiredLegacyPhone)).toEqual(retiredLegacyPhone);
    expect(
      await browser.call('validReceiver', {
        ...retiredLegacyPhone,
        receiverStatus: 'active',
        retiredAt: undefined,
      }),
    ).toBeUndefined();
    await browser.call('renderReceivers', [retired, retiredLegacyPhone]);
    expect(JSON.stringify(browser.element('#receiver-list'))).toContain('251000009876');
    expect(JSON.stringify(browser.element('#receiver-list'))).toContain('091123456');
  });
});

describe('Owner manual withdrawal contact', () => {
  const launch = {
    withdrawalContact: { telegramUsername: 'balem18', revision: 0, updatedAt: null },
  };
  const changed = {
    withdrawalContact: {
      telegramUsername: 'next_handler',
      revision: 1,
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  };

  it('loads the launch contact and saves an approved edit independently of Support', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/withdrawal-contact'
          ? response(200, init.method === 'POST' ? changed : launch)
          : undefined,
    });
    await browser.signIn();
    expect(browser.element('#withdrawal-contact-saved').textContent).toContain('@balem18');
    expect(browser.element('#withdrawal-contact-link').href).toBe('https://t.me/balem18');
    expect(browser.element('#withdrawal-contact-save').disabled).toBe(true);
    browser.element('#withdrawal-contact-username').value = '@Next_Handler';
    await browser.element('#withdrawal-contact-username').listeners.get('input')?.({
      preventDefault() {},
    });
    await browser.call('saveWithdrawalContact');
    expect(browser.element('#withdrawal-contact-feedback').textContent).toContain('confirm');
    browser.element('#withdrawal-contact-confirmation').checked = true;
    await browser.element('#withdrawal-contact-confirmation').listeners.get('change')?.({
      preventDefault() {},
    });
    await browser.element('#withdrawal-contact-form').listeners.get('submit')?.({
      preventDefault() {},
    });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/withdrawal-contact' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      telegramUsername: 'next_handler',
      expectedRevision: 0,
    });
    expect(
      browser.fetchCalls.some(
        ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
      ),
    ).toBe(false);
    expect(browser.element('#withdrawal-contact-saved').textContent).toContain('@next_handler');
    expect(browser.element('#withdrawal-contact-feedback').textContent).toContain(
      'Withdraw now opens',
    );
  });

  it('keeps disable as an unsaved draft until the Owner confirms and handles a stale edit', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/withdrawal-contact'
          ? response(init.method === 'POST' ? 409 : 200, launch)
          : undefined,
    });
    await browser.signIn();
    await browser.element('#withdrawal-contact-clear').listeners.get('click')?.({
      preventDefault() {},
    });
    expect(browser.element('#withdrawal-contact-saved').textContent).toContain('@balem18');
    expect(browser.element('#withdrawal-contact-save').disabled).toBe(true);
    browser.element('#withdrawal-contact-confirmation').checked = true;
    await browser.element('#withdrawal-contact-confirmation').listeners.get('change')?.({
      preventDefault() {},
    });
    await browser.element('#withdrawal-contact-form').listeners.get('submit')?.({
      preventDefault() {},
    });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/withdrawal-contact' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      telegramUsername: null,
      expectedRevision: 0,
    });
    expect(browser.element('#withdrawal-contact-feedback').textContent).toContain(
      'changed elsewhere',
    );
    expect(browser.element('#withdrawal-contact-save').disabled).toBe(true);
  });
});

describe('Owner platform Play destination', () => {
  const platformCatalog = {
    version: 1,
    platforms: [
      { code: 'kemerbet', displayName: 'KemerBet', available: true },
      { code: 'onewin', displayName: '1win', available: true },
    ],
    methods: [
      { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
      { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
    ],
  };
  const launch = {
    playDestination: {
      platformCode: 'kemerbet',
      destinationUrl: 'https://kemer.co/',
      revision: 0,
      updatedAt: null,
    },
  };
  const changed = {
    playDestination: {
      platformCode: 'kemerbet',
      destinationUrl: 'https://new.example/play',
      revision: 1,
      updatedAt: '2026-11-24T12:00:00.000Z',
    },
  };

  it('loads the saved link and requires an explicit confirmation before editing it', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/platforms/kemerbet/play'
          ? response(200, init.method === 'POST' ? changed : launch)
          : undefined,
    });
    await browser.signIn();
    expect(await browser.call('validPublicDepositCatalog', platformCatalog)).toEqual(
      platformCatalog,
    );
    expect(
      await browser.call('validPublicDepositCatalog', {
        ...platformCatalog,
        platforms: [...platformCatalog.platforms, platformCatalog.platforms[1]],
      }),
    ).toBeUndefined();
    expect(browser.element('#platform-play-saved').textContent).toContain('https://kemer.co/');
    expect(browser.element('#platform-play-link').href).toBe('https://kemer.co/');
    browser.element('#platform-play-url').value = 'https://owner.fetanagent.com/owner';
    await browser.element('#platform-play-url').listeners.get('input')?.({ preventDefault() {} });
    expect(browser.element('#platform-play-save').disabled).toBe(true);
    browser.element('#platform-play-url').value = 'https://new.example/play';
    await browser.element('#platform-play-url').listeners.get('input')?.({ preventDefault() {} });
    await browser.call('savePlatformPlay');
    expect(browser.element('#platform-play-feedback').textContent).toContain('confirm');
    browser.element('#platform-play-confirmation').checked = true;
    await browser.element('#platform-play-confirmation').listeners.get('change')?.({
      preventDefault() {},
    });
    await browser.element('#platform-play-form').listeners.get('submit')?.({ preventDefault() {} });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/platforms/kemerbet/play' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      destinationUrl: 'https://new.example/play',
      expectedRevision: 0,
    });
    expect(browser.element('#platform-play-saved').textContent).toContain(
      'https://new.example/play',
    );
  });

  it('preserves a cleared draft when another Owner edit wins the revision race', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/platforms/kemerbet/play'
          ? response(init.method === 'POST' ? 409 : 200, launch)
          : undefined,
    });
    await browser.signIn();
    await browser.element('#platform-play-clear').listeners.get('click')?.({ preventDefault() {} });
    expect(browser.element('#platform-play-saved').textContent).toContain('https://kemer.co/');
    browser.element('#platform-play-confirmation').checked = true;
    await browser.element('#platform-play-form').listeners.get('submit')?.({ preventDefault() {} });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/platforms/kemerbet/play' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      destinationUrl: null,
      expectedRevision: 0,
    });
    expect(browser.element('#platform-play-feedback').textContent).toContain('changed elsewhere');
    expect(browser.element('#platform-play-save').disabled).toBe(true);
  });

  it('keeps registered platforms on separate Play settings and preserves each unsaved draft', async () => {
    const oneWinLaunch = {
      playDestination: {
        platformCode: 'onewin',
        destinationUrl: null,
        revision: 0,
        updatedAt: null,
      },
    };
    const oneWinSaved = {
      playDestination: {
        platformCode: 'onewin',
        destinationUrl: 'https://one.example/play',
        revision: 1,
        updatedAt: '2026-11-24T12:00:00.000Z',
      },
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/public/deposit-catalog'
          ? response(200, platformCatalog)
          : url === '/v1/owner/platforms/kemerbet/play'
            ? response(200, launch)
            : url === '/v1/owner/platforms/onewin/play'
              ? response(200, init.method === 'POST' ? oneWinSaved : oneWinLaunch)
              : undefined,
    });
    await browser.signIn();
    expect(
      browser
        .element('#platform-play-platform')
        .children.map((option) => (option as FakeElement).value),
    ).toEqual(['kemerbet', 'onewin']);
    browser.element('#platform-play-url').value = 'https://kemer-draft.example/';
    await browser.element('#platform-play-url').listeners.get('input')?.({ preventDefault() {} });

    browser.element('#platform-play-platform').value = 'onewin';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-saved').textContent).toContain('1win');
    expect(browser.element('#platform-play-url').value).toBe('');
    browser.element('#platform-play-url').value = 'https://one.example/play';
    await browser.element('#platform-play-url').listeners.get('input')?.({ preventDefault() {} });

    browser.element('#platform-play-platform').value = 'kemerbet';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-url').value).toBe('https://kemer-draft.example/');
    expect(browser.element('#platform-play-saved').textContent).toContain('KemerBet');

    browser.element('#platform-play-platform').value = 'onewin';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-url').value).toBe('https://one.example/play');
    browser.element('#platform-play-confirmation').checked = true;
    await browser.element('#platform-play-form').listeners.get('submit')?.({ preventDefault() {} });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/platforms/onewin/play' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      destinationUrl: 'https://one.example/play',
      expectedRevision: 0,
    });
    expect(
      browser.fetchCalls.some(
        ({ url, init }) => url === '/v1/owner/platforms/kemerbet/play' && init.method === 'POST',
      ),
    ).toBe(false);
  });

  it('discards a delayed Play response after the selected platform changes', async () => {
    const delayed = deferred<unknown>();
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/public/deposit-catalog'
          ? response(200, platformCatalog)
          : url === '/v1/owner/platforms/kemerbet/play'
            ? response(200, launch)
            : url === '/v1/owner/platforms/onewin/play'
              ? delayed.promise
              : undefined,
    });
    await browser.signIn();
    browser.element('#platform-play-platform').value = 'onewin';
    const oneWinLoad = browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    browser.element('#platform-play-platform').value = 'kemerbet';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    delayed.resolve(
      response(200, {
        playDestination: {
          platformCode: 'onewin',
          destinationUrl: 'https://one.example/play',
          revision: 1,
          updatedAt: '2026-11-24T12:00:00.000Z',
        },
      }),
    );
    await oneWinLoad;
    expect(browser.element('#platform-play-platform').value).toBe('kemerbet');
    expect(browser.element('#platform-play-saved').textContent).toContain('KemerBet');
    expect(browser.element('#platform-play-url').value).toBe('https://kemer.co/');
  });

  it('rejects a Play response for a different platform', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/public/deposit-catalog'
          ? response(200, platformCatalog)
          : url === '/v1/owner/platforms/kemerbet/play' || url === '/v1/owner/platforms/onewin/play'
            ? response(200, launch)
            : undefined,
    });
    await browser.signIn();
    browser.element('#platform-play-platform').value = 'onewin';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-feedback').textContent).toContain('unavailable');
    expect(browser.element('#platform-play-save').disabled).toBe(true);
  });

  it('explains an unavailable second-platform Play setting without enabling Save', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/public/deposit-catalog'
          ? response(200, platformCatalog)
          : url === '/v1/owner/platforms/kemerbet/play'
            ? response(200, launch)
            : url === '/v1/owner/platforms/onewin/play'
              ? response(503, { error: 'play_destination_unavailable' })
              : undefined,
    });
    await browser.signIn();
    browser.element('#platform-play-platform').value = 'onewin';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-feedback').textContent).toContain('may be inactive');
    expect(browser.element('#platform-play-save').disabled).toBe(true);
    browser.element('#platform-play-platform').value = 'kemerbet';
    await browser.element('#platform-play-platform').listeners.get('change')?.({
      preventDefault() {},
    });
    expect(browser.element('#platform-play-saved').textContent).toContain('KemerBet');
  });
});

describe('Owner workspace navigation', () => {
  it('shows a bounded live status snapshot with distinct TeleBirr lookup state', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/system-overview'
          ? response(200, {
              paymentVerificationMode: 'live',
              depositExecutionMode: 'live',
              telebirrReceiptLookupMode: 'disabled',
              paymentMethods: [
                { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
                { providerCode: 'telebirr', ownerEnabled: true, readiness: 'ready' },
              ],
              telebirrSmsLastReceivedAt: '2026-10-23T09:00:00Z',
              cbeSmsLastReceivedAt: null,
              routineCompanionLastSeenAt: '2026-10-23T09:04:59Z',
              openDepositJobs: 2,
              readyDepositJobs: 2,
              oldestReadyDepositJobAt: '2026-10-23T09:04:00Z',
              leasedDepositJobs: 0,
              overdueLeasedDepositJobs: 0,
              deadDepositJobs: 0,
              awaitingManualCredits: 1,
              pendingPlayerValidations: 0,
              oldestPendingPlayerValidationAt: null,
              checkedAt: '2026-10-23T09:05:00Z',
            })
          : undefined,
    });
    await browser.signIn();
    const facts = JSON.stringify(browser.element('#system-overview-facts'));
    expect(facts).toContain('Separate TeleBirr receipt lookup');
    expect(facts).toContain('Off');
    expect(facts).toContain('Open deposit jobs');
    expect(browser.element('#system-overview-companion').textContent).toBe(
      'Recent authenticated routine request',
    );
    expect(browser.element('#system-overview-attention').textContent).toContain('Owner attention');
    expect(JSON.stringify(browser.element('#system-overview-alerts'))).toContain(
      'Manual credit follow-up',
    );
    expect(browser.element('#system-overview-status').textContent).toContain('Ethiopia time');
    const checksBeforeRefresh = browser.fetchCalls.filter(
      ({ url }) => url === '/v1/owner/system-overview',
    ).length;
    browser.expireLatestTimer(30_000);
    await vi.waitFor(() =>
      expect(
        browser.fetchCalls.filter(({ url }) => url === '/v1/owner/system-overview'),
      ).toHaveLength(checksBeforeRefresh + 1),
    );
    await browser.element('#system-overview-open-system').listeners.get('click')?.({
      preventDefault() {},
    });
    expect(browser.element('#routine-processing-title').focused).toBe(true);
    await browser.call('signOut');
    expect(browser.element('#system-overview-attention').textContent).toBe(
      'Sign in to check work that needs attention.',
    );
  });

  it('shows evidenced work alerts and clears them after recovery', async () => {
    let overview: Record<string, unknown> = {
      paymentVerificationMode: 'live',
      depositExecutionMode: 'live',
      telebirrReceiptLookupMode: 'disabled',
      paymentMethods: [
        { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
        { providerCode: 'telebirr', ownerEnabled: true, readiness: 'ready' },
      ],
      telebirrSmsLastReceivedAt: null,
      cbeSmsLastReceivedAt: null,
      routineCompanionLastSeenAt: '2026-10-23T09:00:00Z',
      openDepositJobs: 2,
      readyDepositJobs: 1,
      oldestReadyDepositJobAt: '2026-10-23T09:00:00Z',
      leasedDepositJobs: 1,
      overdueLeasedDepositJobs: 1,
      deadDepositJobs: 1,
      awaitingManualCredits: 1,
      pendingPlayerValidations: 2,
      oldestPendingPlayerValidationAt: '2026-10-23T09:00:00Z',
      checkedAt: '2026-10-23T09:10:00Z',
    };
    const connection = {
      pairedDeviceCount: 1,
      validDeviceCount: 1,
      connectedDeviceCount: 0,
      lastSeenAt: '2026-10-23T09:00:00.000Z',
      checkedAt: '2026-10-23T09:10:00.000Z',
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/system-overview'
          ? response(200, overview)
          : url === '/v1/owner/companion-connection'
            ? response(200, { connection })
            : undefined,
    });
    await browser.signIn();
    const alerts = browser.element('#system-overview-alerts').children as FakeElement[];
    expect(alerts).toHaveLength(4);
    expect(JSON.stringify(alerts)).toContain('Deposit execution needs investigation');
    expect(JSON.stringify(alerts)).toContain('Stopped deposit jobs');
    expect(JSON.stringify(alerts)).toContain('Manual credit follow-up');
    expect(JSON.stringify(alerts)).toContain('Player ID checks are delayed');
    expect(JSON.stringify(alerts)).not.toContain('Automatic Companion check-in is missing');
    expect(alerts[0]?.dataset.severity).toBe('critical');
    const playerAlert = alerts.find((alert) =>
      JSON.stringify(alert).includes('Player ID checks are delayed'),
    );
    const playerAction = playerAlert?.children.at(-1) as FakeElement | undefined;
    await playerAction?.listeners.get('click')?.({ preventDefault() {} });
    expect(browser.element('#kemerbet-companion-title').focused).toBe(true);

    overview = {
      ...overview,
      openDepositJobs: 0,
      readyDepositJobs: 0,
      oldestReadyDepositJobAt: null,
      leasedDepositJobs: 0,
      overdueLeasedDepositJobs: 0,
      deadDepositJobs: 0,
      awaitingManualCredits: 0,
      pendingPlayerValidations: 0,
      oldestPendingPlayerValidationAt: null,
      routineCompanionLastSeenAt: '2026-10-23T09:09:50Z',
    };
    // The legacy read-only lookup channel can be stale while routine deposits
    // are checking in. It must not create a Home outage alert.
    await browser.call('loadSystemOverview');
    await browser.call('loadCompanionConnection');
    expect(browser.element('#system-overview-alerts').children).toHaveLength(0);
    expect(browser.element('#system-overview-companion').textContent).toBe(
      'Recent authenticated routine request',
    );
    expect(browser.element('#system-overview-attention').textContent).toContain(
      'No issues detected in monitored work',
    );
  });

  it('keeps intentional pauses quiet and reports a missing Companion check-in only after two minutes', async () => {
    let overview = {
      paymentVerificationMode: 'disabled',
      depositExecutionMode: 'disabled',
      telebirrReceiptLookupMode: 'disabled',
      paymentMethods: [
        { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'receiver_missing' },
        { providerCode: 'telebirr', ownerEnabled: false, readiness: 'payments_paused' },
      ],
      telebirrSmsLastReceivedAt: null,
      cbeSmsLastReceivedAt: null,
      routineCompanionLastSeenAt: '2026-10-23T09:00:00Z',
      openDepositJobs: 1,
      readyDepositJobs: 1,
      oldestReadyDepositJobAt: '2026-10-23T09:00:00Z',
      leasedDepositJobs: 0,
      overdueLeasedDepositJobs: 0,
      deadDepositJobs: 0,
      awaitingManualCredits: 0,
      pendingPlayerValidations: 0,
      oldestPendingPlayerValidationAt: null,
      checkedAt: '2026-10-23T09:10:00Z',
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/system-overview'
          ? response(200, overview)
          : url === '/v1/owner/companion-connection'
            ? response(200, {
                connection: {
                  pairedDeviceCount: 1,
                  validDeviceCount: 1,
                  connectedDeviceCount: 0,
                  lastSeenAt: '2026-10-23T09:00:00.000Z',
                  checkedAt: '2026-10-23T09:10:00.000Z',
                },
              })
            : undefined,
    });
    await browser.signIn();
    expect(browser.element('#system-overview-alerts').children).toHaveLength(0);
    expect(browser.element('#system-overview-pauses').textContent).toContain(
      'paused by the current settings',
    );
    expect(JSON.stringify(browser.element('#system-overview-facts'))).not.toContain(
      'Needs attention',
    );
    overview = {
      ...overview,
      paymentVerificationMode: 'live',
      depositExecutionMode: 'live',
      paymentMethods: [
        { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
        { providerCode: 'telebirr', ownerEnabled: true, readiness: 'ready' },
      ],
    };
    await browser.call('loadSystemOverview');
    const shown = JSON.stringify(browser.element('#system-overview-alerts'));
    expect(shown).toContain('Deposit queue is delayed');
    expect(shown).toContain('Automatic Companion check-in is missing');
    expect(browser.element('#system-overview-pauses').textContent).toBe('');
    overview = {
      ...overview,
      paymentMethods: [
        { providerCode: 'cbe_birr', ownerEnabled: true, readiness: 'ready' },
        { providerCode: 'telebirr', ownerEnabled: true, readiness: 'credit_worker_offline' },
      ],
    };
    await browser.call('loadSystemOverview');
    expect(JSON.stringify(browser.element('#system-overview-alerts'))).toContain(
      'Automatic credit worker is offline',
    );
  });

  it('keeps daily work first and every active control reachable', async () => {
    const browser = ownerBrowserHarness(503);
    const areas = {
      home: ['business-metrics-title', 'system-overview-title'],
      users: ['owner-users-title'],
      controls: ['owner-controls-title'],
      sms: ['receiver-sms-inbox-title', 'receiver-change-review-title'],
      submitted: ['receiver-sms-old-title', 'telebirr-fast-alert-title'],
      methods: ['payment-methods-title', 'receiver-title'],
      players: ['player-review-title', 'player-association-title', 'player-eligibility-title'],
      system: [
        'routine-processing-title',
        'support-contact-title',
        'withdrawal-contact-title',
        'platform-play-title',
      ],
      advanced: [
        'kemerbet-companion-title',
        'execution-readiness-title',
        'execution-approvals-title',
        'pilot-title',
        'kemerbet-readiness-cohort-title',
        'deposit-intake-title',
      ],
    } as const;
    const everySection = Object.values(areas).flat();

    for (const [area, visible] of Object.entries(areas)) {
      if (area !== 'home') {
        await browser.element(`#owner-nav-${area}`).listeners.get('click')?.({
          preventDefault() {},
        });
      }
      expect(
        everySection.filter(
          (label) => !browser.element(`section[aria-labelledby="${label}"]`).hidden,
        ),
      ).toEqual(visible);
      expect(browser.element(`#owner-nav-${area}`).dataset.active).toBe('true');
      expect(
        Object.keys(areas).filter(
          (name) => browser.element(`#owner-nav-${name}`).dataset.active === 'true',
        ),
      ).toEqual([area]);
    }
    expect(browser.element('#owner-view-title').textContent).toBe('Advanced tools');
    expect(browser.element('#owner-view-title').focused).toBe(true);
  });

  it('shows confirmed automatic totals by Ethiopia period and keeps manual records separate', async () => {
    const period = (newUsers: number, automaticCredits: number, automaticAmountMinor: string) => ({
      newUsers,
      automaticCredits,
      automaticAmountMinor,
      manualRecords: 1,
      manualRecordedAmountMinor: '60000',
    });
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/business-metrics'
          ? response(200, {
              checkedAt: '2026-11-27T09:00:00.000Z',
              timeZone: 'Africa/Addis_Ababa',
              registeredUsers: 340,
              today: period(1, 2, '12900'),
              week: period(28, 519, '16541600'),
              month: period(258, 2717, '100673358'),
            })
          : undefined,
    });
    await browser.signIn();
    const today = JSON.stringify(browser.element('#business-metrics-facts'));
    expect(today).toContain('340');
    expect(today).toContain('129.00 ETB');
    expect(browser.element('#business-metrics-manual').textContent).toContain('600.00 ETB');
    await browser.element('[data-business-period="month"]').listeners.get('click')?.({
      preventDefault() {},
    });
    expect(JSON.stringify(browser.element('#business-metrics-facts'))).toContain(
      '1,006,733.58 ETB',
    );
    expect(browser.element('[data-business-period="month"]').dataset.active).toBe('true');
    expect(browser.element('#business-metrics-status').textContent).toContain('Ethiopia time');
  });

  it('finds bot users by exact Telegram ID without displaying usernames or private chat IDs', async () => {
    const telegramId = '123456789';
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/users?')
          ? response(200, {
              users: [
                {
                  telegramId,
                  status: 'active',
                  joinedAt: '2026-11-20T10:00:00.000Z',
                  lastActiveAt: '2026-11-27T08:00:00.000Z',
                  playerCount: 1,
                  playerIds: ['32584710'],
                  automaticCredits: 2,
                  automaticAmountMinor: '12900',
                },
              ],
              hasMore: false,
            })
          : undefined,
    });
    await browser.signIn();
    browser.element('#owner-users-search').value = telegramId;
    await browser.call('loadOwnerUsers', true);
    expect(browser.fetchCalls.some(({ url }) => url.includes('telegramId=' + telegramId))).toBe(
      true,
    );
    const shown = JSON.stringify(browser.element('#owner-users-list'));
    expect(shown).toContain(telegramId);
    expect(shown).toContain('Saved Player ID');
    expect(shown).toContain('32584710');
    expect(shown).toContain('129.00 ETB');
    expect(shown).not.toContain('username');
    expect(shown).not.toContain('privateChatId');
    const requestsBeforeInvalid = browser.fetchCalls.length;
    browser.element('#owner-users-search').value = '123 wrong';
    await browser.call('loadOwnerUsers', true);
    expect(browser.fetchCalls).toHaveLength(requestsBeforeInvalid);
    expect(browser.element('#owner-users-status').textContent).toContain(
      'exact numeric Telegram ID',
    );
  });

  it('removes the duplicate masked transaction list from Submitted payments', async () => {
    const html = ownerDashboardHtml({
      deploymentTarget: 'production',
    } as Parameters<typeof ownerDashboardHtml>[0]);
    expect(html).not.toContain('id="transactions-title"');
    const browser = ownerBrowserHarness(503);
    await browser.signIn();
    expect(browser.fetchCalls.some(({ url }) => url.startsWith('/v1/owner/transactions?'))).toBe(
      false,
    );
    expect(html).not.toContain('id="cbe-bank-submitted-list"');
    expect(html).not.toContain('id="cbe-bank-review-list"');
    expect(html).toContain('id="receiver-sms-old-list"');
  });

  it('lists every existing Owner section and opens the exact control without executing it', async () => {
    const browser = ownerBrowserHarness(503);
    const views = browser.evaluate('ownerViews') as Record<string, { sections: string[] }>;
    const controls: Array<{ view: string; section: string }> = [];
    for (const group of OWNER_CONTROL_GROUPS) controls.push(...group.controls);
    const listedSections = new Set(controls.map((control) => control.section));
    const availableSections = Object.values(views)
      .flatMap((view) => view.sections)
      .filter(
        (section) =>
          !['owner-controls-title', 'business-metrics-title', 'system-overview-title'].includes(
            section,
          ),
      );
    expect(listedSections).toEqual(new Set(availableSections));
    const html = ownerDashboardHtml({
      deploymentTarget: 'production',
    } as Parameters<typeof ownerDashboardHtml>[0]);
    for (const control of controls) {
      expect(views[control.view]?.sections).toContain(control.section);
      expect(html).toContain(
        `data-owner-control-view="${control.view}" data-owner-control-section="${control.section}"`,
      );
    }
    for (const group of OWNER_CONTROL_GROUPS) {
      for (const control of group.controls) {
        if ('focus' in control) expect(html).toContain(`id="${control.focus}"`);
      }
    }

    const directoryClick = browser.element('#owner-control-directory').listeners.get('click');
    const requestsBeforeClick = browser.fetchCalls.length;
    await directoryClick?.({
      preventDefault() {},
      target: {
        closest: () => ({
          dataset: {
            ownerControlView: 'methods',
            ownerControlSection: 'receiver-title',
          },
        }),
      },
    } as unknown as BrowserEvent);
    expect(browser.element('#owner-nav-methods').dataset.active).toBe('true');
    expect(browser.element('#receiver-title').focused).toBe(true);
    expect(browser.fetchCalls.length).toBe(requestsBeforeClick);

    await browser.element('#owner-nav-controls').listeners.get('click')?.({ preventDefault() {} });
    expect(browser.element('#owner-nav-controls').dataset.active).toBe('true');
    expect(browser.element('section[aria-labelledby="owner-controls-title"]').hidden).toBe(false);
    expect(browser.element('#owner-view-title').textContent).toBe('All controls');

    await browser.call(
      'openOwnerControl',
      'advanced',
      'kemerbet-companion-title',
      'companion-connection-title',
    );
    expect(browser.element('#owner-nav-advanced').dataset.active).toBe('true');
    expect(browser.element('#companion-connection-title').focused).toBe(true);
    expect(browser.evaluate('advancedGroupBySection.get("kemerbet-companion-title").open')).toBe(
      true,
    );
    expect(browser.evaluate('advancedGroupBySection.get("pilot-title").open')).toBeFalsy();
  });

  it('puts already eligible Players behind a review disclosure and shows only applicable actions', () => {
    const browser = ownerBrowserHarness(503);
    browser.call('renderPlayerEligibility', [
      {
        playerId: '28379330',
        playerAccountId: '22222222-2222-4222-8222-222222222222',
        playerStatus: 'active',
        validationStatus: 'valid',
        decision: 'eligible',
        decisionVersion: 1,
      },
      {
        playerId: '33279923',
        playerAccountId: '33333333-3333-4333-8333-333333333333',
        playerStatus: 'active',
        validationStatus: 'valid',
        decision: 'revoked',
        decisionVersion: 2,
      },
    ]);
    const current = browser.element('#player-eligibility-current');
    expect(current.hidden).toBe(false);
    expect(browser.element('#player-eligibility-current-summary').textContent).toBe(
      'Already eligible (1)',
    );
    const eligibleCard = browser.element('#player-eligibility-current-list')
      .children[0] as FakeElement;
    const eligibleActions = eligibleCard.children[2] as FakeElement;
    expect(eligibleActions.children.map((child) => (child as FakeElement).textContent)).toEqual([
      'Revoke deposit eligibility',
    ]);
    const revokedCard = browser.element('#player-eligibility-list').children[0] as FakeElement;
    const revokedActions = revokedCard.children[2] as FakeElement;
    expect(revokedActions.children.map((child) => (child as FakeElement).textContent)).toEqual([
      'Approve deposit eligibility',
    ]);
  });
});

describe('read-only TeleBirr receiver-change review queue', () => {
  it('does not redraw a late case response after Owner sign-out', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    let queueCalls = 0;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (!url.startsWith('/v1/owner/routine-telebirr-receiver-change-reviews')) return undefined;
        queueCalls += 1;
        return queueCalls === 1 ? response(200, { reviews: [] }) : pending.promise;
      },
    });
    await browser.signIn();
    const loading = browser.call('loadReceiverChangeReviews');
    await vi.waitFor(() => expect(queueCalls).toBe(2));
    await browser.call('signOut');
    pending.resolve(
      response(200, {
        reviews: [
          {
            caseId: '11111111-1111-4111-8111-111111111111',
            playerId: '12345678',
            referenceMasked: '***AB12',
            instructedReceiverMasked: '***7494',
            candidateReceiverMasked: '***7002',
            submittedAt: '2026-10-15T00:00:00.000Z',
            recordedAt: '2026-10-15T00:01:00.000Z',
            reasonCode: 'receiver_changed_during_instruction',
          },
        ],
      }),
    );
    await loading;
    expect(browser.element('#receiver-change-review-list').children).toHaveLength(0);
  });
});

describe('Owner manual payment review', () => {
  it('keeps CBE Bank manual-credit history closed until Owner asks to see it', async () => {
    const html = ownerDashboardHtml({
      deploymentTarget: 'production',
      enabled: true,
      cbeBirrReceiverV2RotationEnabled: false,
    } as Parameters<typeof ownerDashboardHtml>[0]);
    expect(html).toMatch(
      /id="cbe-bank-manual-history-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="cbe-bank-manual-history"/u,
    );
    expect(html).toContain('id="cbe-bank-manual-history" hidden');

    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/cbe-bank-manual-credits?')
          ? response(200, {
              credits: [
                {
                  creditId: '33333333-3333-4333-8333-333333333333',
                  referenceMasked: '***BCDE',
                  recordedAt: '2026-12-24T20:00:00Z',
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    const manualReads = () =>
      browser.fetchCalls.filter(({ url }) => url.startsWith('/v1/owner/cbe-bank-manual-credits?'));
    const history = browser.element('#cbe-bank-manual-history');
    const toggle = browser.element('#cbe-bank-manual-history-toggle');
    const click = toggle.listeners.get('click');
    expect(history.hidden).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(manualReads()).toHaveLength(0);

    click!({ preventDefault() {} });
    await vi.waitFor(() =>
      expect(browser.element('#cbe-bank-manual-list').children).toHaveLength(1),
    );
    expect(history.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(browser.element('#cbe-bank-manual-status').textContent).toContain('up to 25');
    expect(manualReads()).toHaveLength(1);

    click!({ preventDefault() {} });
    expect(history.hidden).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    browser.element('#cbe-bank-manual-refresh').listeners.get('click')!({ preventDefault() {} });
    expect(manualReads()).toHaveLength(1);
  });

  it('shows an FT-only CBE Bank form and sends no amount, receiver, or Player ID', async () => {
    const html = ownerDashboardHtml({
      deploymentTarget: 'production',
      enabled: true,
      cbeBirrReceiverV2RotationEnabled: false,
    } as Parameters<typeof ownerDashboardHtml>[0]);
    const form = html.match(/<form id="cbe-bank-manual-form"[^>]*>([\s\S]*?)<\/form>/u)?.[1];
    expect(form).toBeDefined();
    expect(form?.match(/<input\b/gu)).toHaveLength(1);
    expect(form).toContain('name="reference"');
    expect(form).not.toMatch(/<select\b|name="(?:amountEtb|receiverAccountId|playerId)"/u);

    const recorded: unknown[] = [];
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/cbe-bank-manual-credits?'))
          return response(200, { credits: [] });
        if (url === '/v1/owner/cbe-bank-manual-credits') {
          recorded.push(JSON.parse(String(init.body)));
          return response(200, {
            recorded: {
              creditId: '33333333-3333-4333-8333-333333333333',
              status: 'manually_credited',
              alreadyRecorded: false,
            },
          });
        }
        return undefined;
      },
    });
    await browser.signIn();
    browser.element('#cbe-bank-manual-reference').value = 'ft26001abcde';
    const submit = browser.element('#cbe-bank-manual-form').listeners.get('submit');
    expect(submit).toBeDefined();
    await submit!({ preventDefault() {} });
    await vi.waitFor(() =>
      expect(recorded).toEqual([
        {
          requestId: '11111111-1111-4111-8111-111111111111',
          reference: 'FT26001ABCDE',
          outsideCreditConfirmed: true,
        },
      ]),
    );
    await vi.waitFor(() => expect(browser.element('#cbe-bank-manual-reference').value).toBe(''));
  });

  it('ignores a CBE Bank manual-credit result after Owner sign-out', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) => {
        if (url.startsWith('/v1/owner/cbe-bank-manual-credits?'))
          return response(200, { credits: [] });
        if (url === '/v1/owner/cbe-bank-manual-credits') return pending.promise;
        return undefined;
      },
    });
    await browser.signIn();
    browser.element('#cbe-bank-manual-reference').value = 'FT26001ABCDE';
    await browser.element('#cbe-bank-manual-form').listeners.get('submit')!({
      preventDefault() {},
    });
    await vi.waitFor(() =>
      expect(
        browser.fetchCalls.filter(({ url }) => url === '/v1/owner/cbe-bank-manual-credits'),
      ).toHaveLength(1),
    );
    await browser.call('signOut');
    const signedOutNotice = browser.element('#notice').textContent;
    pending.resolve(
      response(200, {
        recorded: {
          creditId: '33333333-3333-4333-8333-333333333333',
          status: 'manually_credited',
          alreadyRecorded: false,
        },
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(browser.element('#notice').textContent).toBe(signedOutNotice);
    expect(browser.element('#cbe-bank-manual-list').children).toHaveLength(0);
    expect(browser.element('#cbe-bank-manual-submit').disabled).toBe(false);
  });

  it('shows a retired CBE Bank receiver in the unified Pending list', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/cbe-bank-submitted-payments?')
          ? response(200, {
              payments: [
                {
                  candidateId: '22222222-2222-4222-8222-222222222222',
                  referenceMasked: '***BCDE',
                  reference: 'FT26001ABCDE',
                  submittedAt: '2026-12-23T10:00:00Z',
                  playerId: '12345678',
                  status: 'pending',
                  statusDetail: 'Owner review: old receiver',
                  reviewReason: 'old_receiver',

                  pauseReview: false,
                  amountMinor: '23000',
                  paymentAt: '2026-12-23T09:59:00Z',
                  receiverAccountId: '55555555-5555-4555-8555-555555555555',
                  receiverAccountMasked: '***8468',
                  receiverAccount: '1000804108468',
                  completedAt: null,
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.call('loadSubmittedPaymentViews', true);
    const list = browser.element('#receiver-sms-old-list');
    expect(list.children).toHaveLength(1);
    expect(JSON.stringify(list)).toContain('FT26001ABCDE');
    expect(JSON.stringify(list)).toContain('old receiver');
    expect(JSON.stringify(list)).toContain('12345678');
    expect(JSON.stringify(list)).not.toContain('Approve');
  });

  it.each(['pending', 'approved', 'rejected'] as const)(
    'shows a %s CBE Bank payment in Submitted payments without wallet controls',
    async (status) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) =>
          url.startsWith('/v1/owner/cbe-bank-submitted-payments?')
            ? response(200, {
                payments: [
                  {
                    candidateId: '22222222-2222-4222-8222-222222222222',
                    referenceMasked: '***BCDE',
                    reference: 'FT26001ABCDE',
                    submittedAt: '2026-12-23T10:00:00Z',
                    playerId: '12345678',
                    paymentAt: '2026-12-23T09:59:00Z',
                    amountMinor: '23000',
                    receiverAccountId: '55555555-5555-4555-8555-555555555555',
                    receiverAccountMasked: '***8468',
                    receiverAccount: '1000804108468',
                    status,
                    statusDetail:
                      status === 'pending'
                        ? 'Receipt lookup retrying'
                        : status === 'approved'
                          ? 'Automatic credit confirmed'
                          : 'Payment not credited',
                    reviewReason: null,

                    pauseReview: false,
                    completedAt: status === 'pending' ? null : '2026-12-23T10:01:00Z',
                  },
                ],
              })
            : undefined,
      });
      await browser.signIn();
      browser.element('#manual-payment-status-filter').value = status;
      await browser.call('loadSubmittedPaymentViews', true);
      const list = browser.element('#receiver-sms-old-list');
      expect(list.children).toHaveLength(1);
      expect(JSON.stringify(list)).toContain('FT26001ABCDE');
      expect(JSON.stringify(list)).toContain('1000804108468');
      expect(JSON.stringify(list)).toContain('12345678');
      expect((list.children[0] as FakeElement).children).toHaveLength(status === 'pending' ? 4 : 3);
      if (status === 'pending')
        expect(JSON.stringify(list)).toContain(
          'Pending does not mean automatic credit has stopped',
        );
    },
  );

  it('pages all three methods by submission time with one status filter', async () => {
    const submittedAt = (seconds: number) =>
      new Date(Date.UTC(2026, 11, 25, 0, 0, seconds)).toISOString();
    const walletPayments = Array.from({ length: 26 }, (_, index) => {
      const reference = 'DL' + String(index).padStart(10, '0');
      return {
        caseId: null,
        candidateId: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
        legacyCandidateId: null,
        paymentEventId: null,
        providerCode: index % 2 === 0 ? 'telebirr' : 'cbe_birr',
        submittedAt: submittedAt(50 - index * 2),
        paymentAt: null,
        amountMinor: '2500',
        referenceMasked: '***' + reference.slice(-4),
        reference,
        receiverAccountId: null,
        receiverAccountMasked: null,
        playerId: '12345678',
        status: 'approved',
        statusDetail: 'Automatically credited',
        ownerCaseStatus: null,
        canApprove: false,
        canReject: false,
        canRecordStoppedCredit: false,
        canRecordFencedOutsideCredit: false,

        pauseReview: false,
        rejectionReason: null,
        decidedAt: null,
        completedAt: null,
      };
    });
    const bankPayments = Array.from({ length: 26 }, (_, index) => {
      const reference = 'FT' + String(index).padStart(10, '0');
      return {
        candidateId: `33333333-3333-4333-8333-${String(index).padStart(12, '0')}`,
        referenceMasked: '***' + reference.slice(-4),
        reference,
        submittedAt: submittedAt(51 - index * 2),
        playerId: '12345678',
        paymentAt: null,
        amountMinor: '2500',
        receiverAccountId: null,
        receiverAccountMasked: null,
        status: 'approved',
        statusDetail: 'Automatic credit confirmed',
        reviewReason: null,

        pauseReview: false,
        completedAt: null,
      };
    });
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (
          !url.startsWith('/v1/owner/submitted-payments?') &&
          !url.startsWith('/v1/owner/cbe-bank-submitted-payments?')
        )
          return undefined;
        const query = new URL(url, 'https://owner.fetanagent.com').searchParams;
        const offset = Number(query.get('offset'));
        const source = url.startsWith('/v1/owner/cbe-bank-') ? bankPayments : walletPayments;
        return response(200, {
          payments: query.get('status') === 'approved' ? source.slice(offset, offset + 25) : [],
        });
      },
    });
    await browser.signIn();
    browser.element('#manual-payment-status-filter').value = 'approved';
    const list = browser.element('#receiver-sms-old-list');
    const titles = () =>
      list.children.map((card) => ((card as FakeElement).children[0] as FakeElement).textContent);
    const expected = Array.from({ length: 26 }, (_, index) => [
      'CBE Bank · ' + bankPayments[index]!.reference,
      (walletPayments[index]!.providerCode === 'telebirr' ? 'TeleBirr' : 'CBE Birr') +
        ' · ' +
        walletPayments[index]!.reference,
    ]).flat();
    await browser.call('loadSubmittedPaymentViews', true);
    expect(titles()).toEqual(expected.slice(0, 25));
    expect(browser.element('#manual-payment-more').hidden).toBe(false);
    await browser.call('loadSubmittedPaymentViews', false);
    expect(titles()).toEqual(expected.slice(0, 50));
    await browser.call('loadSubmittedPaymentViews', false);
    expect(titles()).toEqual(expected);
    expect(browser.element('#manual-payment-more').hidden).toBe(true);
    expect(browser.element('#receiver-sms-old-status').textContent).toContain('52 submitted');
    browser.element('#manual-payment-status-filter').value = 'rejected';
    await browser.call('loadSubmittedPaymentViews', true);
    expect(titles()).toEqual([]);
    expect(
      browser.fetchCalls.some(({ url }) =>
        url.startsWith('/v1/owner/cbe-bank-submitted-payments?status=rejected'),
      ),
    ).toBe(true);
    expect(
      browser.fetchCalls.some(({ url }) =>
        url.startsWith('/v1/owner/submitted-payments?status=rejected'),
      ),
    ).toBe(true);
  });

  it('keeps wallet payments visible when the CBE Bank list is unavailable', async () => {
    const payment = {
      caseId: null,
      candidateId: '22222222-2222-4222-8222-222222222222',
      legacyCandidateId: null,
      paymentEventId: null,
      providerCode: 'telebirr',
      submittedAt: '2026-12-25T00:00:00Z',
      paymentAt: null,
      amountMinor: '2500',
      referenceMasked: '***0001',
      reference: 'DL0000000001',
      receiverAccountId: null,
      receiverAccountMasked: null,
      playerId: '12345678',
      status: 'approved',
      statusDetail: 'Automatically credited',
      ownerCaseStatus: null,
      canApprove: false,
      canReject: false,
      canRecordStoppedCredit: false,
      canRecordFencedOutsideCredit: false,

      pauseReview: false,
      rejectionReason: null,
      decidedAt: null,
      completedAt: null,
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: [payment] });
        if (url.startsWith('/v1/owner/cbe-bank-submitted-payments?'))
          return response(503, { error: 'unavailable' });
        return undefined;
      },
    });
    await browser.signIn();
    browser.element('#manual-payment-status-filter').value = 'approved';
    await browser.call('loadSubmittedPaymentViews', true);
    expect(JSON.stringify(browser.element('#receiver-sms-old-list'))).toContain('DL0000000001');
    expect(browser.element('#receiver-sms-old-status').textContent).toContain('incomplete');
    expect(browser.element('#manual-payment-more').hidden).toBe(true);
  });

  it('shows only Approve and Reject for a stopped CBE Bank payment', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const payment = {
      candidateId,
      referenceMasked: '***BCDE',
      reference: 'FT26001ABCDE',
      submittedAt: '2026-12-23T10:00:00Z',
      playerId: '12345678',
      paymentAt: '2026-12-23T09:59:00Z',
      amountMinor: '23000',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***8468',
      receiverAccount: '1000804108468',
      status: 'pending',
      statusDetail: 'Automatic credit stopped before action; Owner review needed',
      reviewReason: 'credit_stopped_before_action',

      pauseReview: false,
      completedAt: null,
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url === `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve`) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          expect(body).toMatchObject({ decision: 'approve', confirmed: true });
          expect(init.headers).toMatchObject({ 'x-idempotency-key': body.requestId });
          return response(200, {
            resolution: {
              resolutionId: candidateId,
              status: 'approve',
            },
          });
        }
        if (url.startsWith('/v1/owner/cbe-bank-submitted-payments?'))
          return response(200, { payments: [] });
        return undefined;
      },
    });
    await browser.signIn();
    expect(await browser.call('validCbeBankSubmittedPayment', payment)).toBe(true);
    const card = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', payment);
    expect(paymentActionLabels(card)).toEqual(['Approve', 'Reject']);
    await browser.call('resolveCbeBankStoppedPayment', payment, 'approve', new FakeElement());
    expect(
      browser.fetchCalls.some(
        ({ url }) => url === `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve`,
      ),
    ).toBe(true);
    expect(browser.element('#manual-payment-status-filter').value).toBe('approved');
  });

  it('shows Owner decisions for a verified stale bank receipt but not an unverified hold', async () => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();
    const stale = {
      candidateId: '22222222-2222-4222-8222-222222222222',
      referenceMasked: '***BCDE',
      reference: 'FT26001ABCDE',
      submittedAt: '2026-12-26T09:50:00Z',
      playerId: '12345678',
      paymentAt: '2026-12-26T08:49:00Z',
      amountMinor: '1000000',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***8468',
      receiverAccount: '1000804108468',
      status: 'pending',
      statusDetail: 'Owner review: payment stale',
      reviewReason: 'payment_stale',

      pauseReview: false,
      completedAt: null,
    };
    expect(await browser.call('validCbeBankSubmittedPayment', stale)).toBe(true);
    const staleCard = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', stale);
    expect(paymentActionLabels(staleCard)).toEqual(['Approve', 'Reject']);
    const previouslyNotified = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', {
      ...stale,
      status: 'rejected',
      completedAt: '2026-12-26T11:00:00Z',
    });
    expect(paymentActionLabels(previouslyNotified)).toEqual(['Approve', 'Reject']);
    const unverifiedCard = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', {
      ...stale,
      paymentAt: null,
      amountMinor: null,
      reviewReason: 'payment_not_found',

      pauseReview: false,
    });
    expect(paymentActionLabels(unverifiedCard)).toEqual([]);
  });

  it('offers verified settlement failure approval before the Owner credits KemerBet', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const payment = {
      candidateId,
      referenceMasked: '***BCDE',
      reference: 'FT26001ABCDE',
      submittedAt: '2026-12-30T10:00:00Z',
      playerId: '12345678',
      paymentAt: '2026-12-30T09:59:00Z',
      amountMinor: '23000',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***8468',
      receiverAccount: '1000804108468',
      status: 'pending',
      statusDetail: 'Verified receipt held for Owner review',
      reviewReason: 'settlement_failed',
      canResolveSettlementFailed: true,
      pauseReview: false,
      completedAt: null,
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url === `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve`) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          expect(body).toMatchObject({
            decision: 'approve',
            confirmed: true,
          });
          expect(body).not.toHaveProperty('playerAlreadyCredited');
          expect(init.headers).toMatchObject({ 'x-idempotency-key': body.requestId });
          return response(200, {
            resolution: { resolutionId: candidateId, status: 'approve' },
          });
        }
        if (url.startsWith('/v1/owner/cbe-bank-submitted-payments?'))
          return response(200, { payments: [] });
        return undefined;
      },
    });
    await browser.signIn();
    expect(await browser.call('validCbeBankSubmittedPayment', payment)).toBe(true);
    const card = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', payment);
    const form = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(form).toBeDefined();
    const actions = form!.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'request-actions',
    );
    expect(actions?.children.map((child) => (child as FakeElement).textContent)).toEqual([
      'Approve',
      'Reject',
    ]);
    expect(JSON.stringify(card)).toContain('credit this exact Player in KemerBet immediately');
    await browser.call(
      'resolveCbeBankSettlementFailedPayment',
      payment,
      'approve',
      new FakeElement(),
    );
    expect(browser.fetchCalls.some(({ url }) => url.endsWith(`/${candidateId}/resolve`))).toBe(
      true,
    );
    expect(browser.element('#manual-payment-status-filter').value).toBe('approved');
    for (const unsafe of [
      { canResolveSettlementFailed: false },
      { canResolveSettlementFailed: undefined },
      { reviewReason: 'settlement_failed_blocked' },
      { pauseReview: true },
      { paymentAt: null },
      { amountMinor: null },
      { status: 'rejected' },
    ]) {
      const blocked = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', {
        ...payment,
        ...unsafe,
      });
      expect(
        blocked.children.some(
          (child) => child instanceof FakeElement && child.className === 'manual-completion-form',
        ),
      ).toBe(false);
    }
  });

  it('explains manual credit after an uncertain failed-settlement approval response', async () => {
    const payment = {
      candidateId: '22222222-2222-4222-8222-222222222222',
      referenceMasked: '***BCDE',
      reference: 'FT26001ABCDE',
      submittedAt: '2026-12-30T10:00:00Z',
      playerId: '12345678',
      paymentAt: '2026-12-30T09:59:00Z',
      amountMinor: '23000',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***8468',
      receiverAccount: '1000804108468',
      status: 'pending',
      statusDetail: 'Verified receipt held for Owner review',
      reviewReason: 'settlement_failed',
      canResolveSettlementFailed: true,
      pauseReview: false,
      completedAt: null,
    };
    const browser = ownerBrowserHarness(503, { confirm: true });
    await browser.signIn();
    await browser.call(
      'resolveCbeBankSettlementFailedPayment',
      payment,
      'approve',
      new FakeElement(),
    );
    expect(browser.element('#notice').textContent).toContain(
      'If Approved, credit Player ID 12345678 with 230.00 ETB in KemerBet now.',
    );
    expect(browser.element('#notice').textContent).toContain(
      'If Pending, do not credit until the decision is confirmed.',
    );
  });

  it('shows Approve and Reject only after a bank lookup reaches source-unavailable review', async () => {
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const payment = {
      candidateId,
      referenceMasked: '***BCDE',
      reference: 'FT26001ABCDE',
      submittedAt: '2026-12-27T10:00:00Z',
      playerId: '12345678',
      paymentAt: null,
      amountMinor: null,
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***8468',
      receiverAccount: '1000804108468',
      status: 'pending',
      statusDetail: 'Owner review: source unavailable',
      reviewReason: 'source_unavailable',

      pauseReview: false,
      completedAt: null,
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url === `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve-unavailable`) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          expect(body).toMatchObject({
            decision: 'approve',
            amountMinor: '30000',
            receiverAccountId: payment.receiverAccountId,
            bankHistoryConfirmed: true,
            confirmed: true,
          });
          return response(200, { resolution: { resolutionId: candidateId, status: 'approve' } });
        }
        if (url.startsWith('/v1/owner/cbe-bank-submitted-payments?'))
          return response(200, { payments: [] });
        return undefined;
      },
    });
    await browser.signIn();
    const card = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', payment);
    const form = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(form).toBeDefined();
    const actions = form!.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'request-actions',
    );
    expect(actions?.children.map((child) => (child as FakeElement).textContent)).toEqual([
      'Approve',
      'Reject',
    ]);
    const notReady = await browser.call<FakeElement>('renderCbeBankSubmittedPayment', {
      ...payment,
      reviewReason: null,

      pauseReview: false,
      statusDetail: 'Receipt lookup retrying',
    });
    expect(
      notReady.children.some(
        (child) => child instanceof FakeElement && child.className === 'manual-completion-form',
      ),
    ).toBe(false);
    const inputs = new FakeElement();
    inputs.elements.amountEtb = new FakeElement();
    inputs.elements.amountEtb.value = '300.00';
    inputs.elements.bankHistoryConfirmed = new FakeElement();
    inputs.elements.bankHistoryConfirmed.checked = true;
    await browser.call(
      'resolveCbeBankUnavailablePayment',
      payment,
      'approve',
      inputs,
      new FakeElement(),
    );
    expect(
      browser.fetchCalls.some(
        ({ url }) =>
          url === `/v1/owner/cbe-bank-submitted-payments/${candidateId}/resolve-unavailable`,
      ),
    ).toBe(true);
  });

  const pending = {
    caseId: null,
    candidateId: '22222222-2222-4222-8222-222222222222',
    legacyCandidateId: null,
    paymentEventId: null,
    providerCode: 'cbe_birr',
    submittedAt: '2026-10-20T10:00:00Z',
    paymentAt: null,
    amountMinor: null,
    referenceMasked: '***AB12',
    receiverAccountId: null,
    receiverAccountMasked: null,
    playerId: '12345678',
    status: 'pending',
    statusDetail: 'Waiting for incoming SMS; verify bank record before manual credit',
    ownerCaseStatus: null,
    canApprove: true,
    canReject: true,
    canRecordStoppedCredit: false,
    canRecordFencedOutsideCredit: false,

    pauseReview: false,
    rejectionReason: null,
    decidedAt: null,
    completedAt: null,
  };

  it('shows the full Player ID, then instructs the Owner to credit it after approval', async () => {
    let approved = false;
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: approved ? [] : [pending] });
        if (url.endsWith('/submitted-payments/' + pending.candidateId + '/approve')) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          expect(body).toMatchObject({
            amountMinor: '3300',
            receiverAccountId: '55555555-5555-4555-8555-555555555555',
            bankPaymentConfirmed: true,
            confirmed: true,
          });
          approved = true;
          return response(200, {
            approved: {
              caseId: '33333333-3333-4333-8333-333333333333',
              status: 'manually_credited',
            },
          });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    expect(await browser.call('validManualPaymentCase', pending)).toBe(true);
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const list = browser.element('#receiver-sms-old-list');
    expect(browser.element('#receiver-sms-old-status').textContent).not.toContain('unavailable');
    expect(list.children).toHaveLength(1);
    expect(browser.element('#receiver-sms-old-badge').textContent).toBe('1 shown');
    expect(JSON.stringify(list)).toContain('CBE Birr');
    expect(JSON.stringify(list)).toContain('12345678');
    expect(JSON.stringify(list)).toContain('Copy Player ID');
    expect(JSON.stringify(list)).toContain('Approve');
    expect(JSON.stringify(list)).toContain('Reject');
    expect(JSON.stringify(list)).not.toContain('FULL_REFERENCE');
    const copyButton = (list.children[0] as FakeElement).children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.textContent === 'Copy Player ID',
    );
    await copyButton?.listeners.get('click')?.({ preventDefault() {} });
    expect(browser.copiedText).toEqual(['12345678']);
    await browser.call('approveSubmittedPayment', pending, {
      elements: {
        amountEtb: { value: '33.00' },
        receiverAccountId: { value: '55555555-5555-4555-8555-555555555555' },
        bankPaymentConfirmed: { checked: true },
      },
    });
    expect(approved).toBe(true);
    expect(browser.element('#manual-payment-status-filter').value).toBe('approved');
    expect(browser.element('#receiver-sms-old-status').textContent).toContain(
      'Credit Player ID 12345678 with 33.00 ETB in KemerBet now',
    );
    expect(browser.element('#receiver-sms-old-status').textContent).toContain(
      'Customer approval message queued',
    );
    expect(browser.element('#receiver-sms-old-badge').hidden).toBe(true);
    expect(list.children).toHaveLength(0);
    expect(
      browser.fetchCalls.some(
        (call) => call.url.includes('/receiver-sms-old-payments/') && call.init.method === 'POST',
      ),
    ).toBe(false);
  });

  it('requires bank details when approving a submission without matching SMS', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/submitted-payments?')
          ? response(200, { payments: [pending] })
          : url === '/v1/owner/receiver-accounts'
            ? response(200, { receivers: [] })
            : undefined,
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    expect(JSON.stringify(card)).toContain('No matching phone SMS');
    expect(JSON.stringify(card)).toContain('Amount confirmed in bank record');
    await browser.call('approveSubmittedPayment', pending, {
      elements: {
        amountEtb: { value: '' },
        receiverAccountId: { value: '' },
        bankPaymentConfirmed: { checked: false },
      },
    });
    expect(browser.fetchCalls.some((call) => call.url.endsWith('/approve'))).toBe(false);
  });

  it('approves a matched-SMS submission with one click and no extra fields', async () => {
    const matched = {
      ...pending,
      paymentEventId: '44444444-4444-4444-8444-444444444444',
      paymentAt: '2026-10-20T09:59:00Z',
      amountMinor: '3300',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***1234',
    };
    let approved = false;
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: approved ? [] : [matched] });
        if (url.endsWith('/submitted-payments/' + matched.candidateId + '/approve')) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            amountMinor: null,
            receiverAccountId: null,
            bankPaymentConfirmed: false,
            confirmed: true,
          });
          approved = true;
          return response(200, {
            approved: {
              caseId: '33333333-3333-4333-8333-333333333333',
              status: 'manually_credited',
            },
          });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    const actions = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'submitted-payment-actions',
    );
    const form = actions?.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(form).toBeDefined();
    expect(form?.children).toHaveLength(1);
    await form?.listeners.get('submit')?.({ preventDefault() {} });
    await vi.waitFor(() => expect(approved).toBe(true));
  });

  it('records an outside credit for a proven stopped attempt without a second transfer', async () => {
    const stopped = {
      ...pending,
      paymentEventId: '44444444-4444-4444-8444-444444444444',
      paymentAt: '2026-10-20T09:59:00Z',
      amountMinor: '34000',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***1234',
      statusDetail: 'Automatic processing or reconciliation; check before manual credit',
      canApprove: false,
      canReject: false,
      canRecordStoppedCredit: true,
    };
    let recorded = false;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: recorded ? [] : [stopped] });
        if (url.endsWith('/stopped-credits/' + stopped.candidateId + '/record')) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            playerCreditedConfirmed: true,
          });
          recorded = true;
          return response(200, {
            completed: {
              caseId: '33333333-3333-4333-8333-333333333333',
              status: 'manually_credited',
            },
          });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    expect(JSON.stringify(card)).toContain('will not credit the Player again');
    expect(JSON.stringify(card)).not.toContain('Immediately credit this Player ID');
    const record = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.textContent === 'Record outside credit',
    );
    expect(record).toBeDefined();
    await record?.listeners.get('click')?.({ preventDefault() {} });
    await vi.waitFor(() => expect(recorded).toBe(true));
    expect(
      browser.fetchCalls.filter(
        (call) => call.init.method === 'POST' && call.url.endsWith('/record'),
      ),
    ).toHaveLength(1);
  });

  it('offers a reviewed outside-credit action only after both confirmations', async () => {
    const fenced = {
      ...pending,
      paymentEventId: '44444444-4444-4444-8444-444444444444',
      paymentAt: '2026-12-21T13:29:05Z',
      amountMinor: '2500',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***1234',
      statusDetail: 'Automatic processing or reconciliation; check before manual credit',
      canApprove: false,
      canReject: false,
      canRecordFencedOutsideCredit: true,

      pauseReview: false,
    };
    let recorded = false;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: recorded ? [] : [fenced] });
        if (url.endsWith('/fenced-outside-credits/' + fenced.candidateId + '/record')) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            playerCreditedConfirmed: true,
            originalAttemptReviewed: true,
          });
          recorded = true;
          return response(200, { completed: { status: 'manually_credited' } });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    const form = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(form).toBeDefined();
    expect(JSON.stringify(card)).toContain('earlier automatic KemerBet action is unconfirmed');
    await form?.listeners.get('submit')?.({ preventDefault() {} });
    expect(recorded).toBe(false);
    const credited = (form?.children[0] as FakeElement).children[0] as FakeElement;
    const reviewed = (form?.children[1] as FakeElement).children[0] as FakeElement;
    credited.checked = true;
    reviewed.checked = true;
    await form?.listeners.get('submit')?.({ preventDefault() {} });
    await vi.waitFor(() => expect(recorded).toBe(true));
    expect(
      browser.fetchCalls.filter(
        (call) => call.init.method === 'POST' && call.url.endsWith('/record'),
      ),
    ).toHaveLength(1);
  });

  it('shows Owner decisions and outside-credit recording after an unattempted automatic window expires', async () => {
    const expired = {
      ...pending,
      paymentEventId: '44444444-4444-4444-8444-444444444444',
      paymentAt: '2026-10-20T09:59:00Z',
      amountMinor: '10300',
      receiverAccountId: '55555555-5555-4555-8555-555555555555',
      receiverAccountMasked: '***1234',
      statusDetail: 'Automatic window expired; Owner decision needed',
      canApprove: true,
      canReject: true,
      canRecordStoppedCredit: true,
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: [expired] });
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    const rendered = JSON.stringify(card);
    expect(rendered).toContain('Automatic credit expired.');
    expect(rendered).toContain('expired-payment-actions');
    expect(rendered).not.toContain('Automatic credit stopped before the final action');
    expect(rendered).toContain('Record outside credit');
    expect(rendered).toContain('Approve');
    expect(rendered).toContain('Reject');
  });

  it('rejects a submitted payment with one click and a fixed Owner reason', async () => {
    let rejected = false;
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: rejected ? [] : [pending] });
        if (url.endsWith('/manual-payment-cases/' + pending.candidateId + '/decision')) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            decision: 'reject',
            reason: 'Owner rejected this submitted payment after review.',
            confirmed: true,
          });
          rejected = true;
          return response(200, { decision: { status: 'rejected' } });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    const card = browser.element('#receiver-sms-old-list').children[0] as FakeElement;
    const actions = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'submitted-payment-actions',
    );
    const reject = actions?.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.textContent === 'Reject',
    );
    expect(reject).toBeDefined();
    await reject?.listeners.get('click')?.({ preventDefault() {} });
    await vi.waitFor(() => expect(rejected).toBe(true));
  });

  it('routes older signed TeleBirr receipts through the manual approval action', async () => {
    const older = {
      ...pending,
      candidateId: null,
      legacyCandidateId: '44444444-4444-4444-8444-444444444444',
      providerCode: 'telebirr',
      amountMinor: '2500',
      paymentAt: '2026-10-20T08:59:00Z',
    };
    let approved = false;
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/submitted-payments?'))
          return response(200, { payments: approved ? [] : [older] });
        if (url.endsWith('/submitted-payments/' + older.legacyCandidateId + '/approve')) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            amountMinor: '2500',
            bankPaymentConfirmed: true,
            confirmed: true,
          });
          approved = true;
          return response(200, {
            approved: {
              caseId: '33333333-3333-4333-8333-333333333333',
              status: 'manually_credited',
            },
          });
        }
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: [] });
        return undefined;
      },
    });
    browser.element('#manual-payment-status-filter').value = 'pending';
    await browser.signIn();
    await browser.call('loadSubmittedPaymentViews', true);
    expect(JSON.stringify(browser.element('#receiver-sms-old-list'))).toContain(
      'Older signed TeleBirr receipt',
    );
    await browser.call('approveSubmittedPayment', older, {
      elements: {
        amountEtb: { value: '25.00' },
        receiverAccountId: { value: '55555555-5555-4555-8555-555555555555' },
        bankPaymentConfirmed: { checked: true },
      },
    });
    expect(approved).toBe(true);
    expect(
      browser.fetchCalls.some(
        (call) => call.url.includes('/telebirr-old-payments/') && call.init.method === 'POST',
      ),
    ).toBe(false);
  });

  it('shows the manual completion action for a stopped automatic credit with a linked Player', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/receiver-sms-inbox?')
          ? response(200, {
              payments: [
                {
                  paymentEventId: '44444444-4444-4444-8444-444444444444',
                  providerCode: 'cbe_birr',
                  paymentAt: '2026-10-23T09:00:00Z',
                  receivedAt: '2026-10-23T09:00:10Z',
                  amountMinor: '3300',
                  receiverAccountMasked: '***1234',
                  receiverHolderName: 'Receiver',
                  referenceMasked: '***AB12',
                  candidateId: '22222222-2222-4222-8222-222222222222',
                  playerMasked: '***5678',
                  status: 'auto_not_credited',
                  caseId: null,
                  canMarkManuallyCredited: true,
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadReceiverSmsInbox', true);
    const inbox = JSON.stringify(browser.element('#receiver-sms-inbox-list'));
    expect(inbox).toContain('Click only after you have credited this Player in KemerBet');
    expect(inbox).not.toContain('I manually credited the selected Player');
    expect(inbox).toContain('Mark manually credited');
  });

  it('records a linked SMS manual credit on one click and ignores a second click in flight', async () => {
    const paymentEventId = '44444444-4444-4444-8444-444444444444';
    const candidateId = '22222222-2222-4222-8222-222222222222';
    const completion = deferred<unknown>();
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/receiver-sms-inbox?'))
          return response(200, {
            payments: [
              {
                paymentEventId,
                providerCode: 'cbe_birr',
                paymentAt: '2026-10-23T09:00:00Z',
                receivedAt: '2026-10-23T09:00:10Z',
                amountMinor: '3300',
                receiverAccountMasked: '***1234',
                receiverHolderName: 'Receiver',
                referenceMasked: '***AB12',
                candidateId,
                playerMasked: '***5678',
                status: 'auto_not_credited',
                caseId: null,
                canMarkManuallyCredited: true,
              },
            ],
          });
        if (url === '/v1/owner/manual-payments/complete') {
          expect(JSON.parse(String(init.body))).toMatchObject({
            caseId: null,
            paymentEventId,
            amountMinor: null,
            receiverAccountId: null,
            bankPaymentConfirmed: false,
            playerCreditedConfirmed: true,
          });
          return completion.promise;
        }
        return undefined;
      },
    });
    await browser.signIn();
    await browser.call('loadReceiverSmsInbox', true);
    const card = browser.element('#receiver-sms-inbox-list').children[0] as FakeElement;
    const form = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(form).toBeDefined();
    const submit = form?.listeners.get('submit');
    const button = form?.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.textContent === 'Mark manually credited',
    );
    expect(submit).toBeDefined();
    await submit?.({ preventDefault() {} });
    expect(button?.disabled).toBe(true);
    expect(button?.textContent).toBe('Recording…');
    await submit?.({ preventDefault() {} });
    await vi.waitFor(() =>
      expect(
        browser.fetchCalls.filter(({ url }) => url === '/v1/owner/manual-payments/complete'),
      ).toHaveLength(1),
    );
    completion.resolve(response(200, { completed: { status: 'manually_credited' } }));
    await vi.waitFor(() =>
      expect(browser.element('#notice').textContent).toContain('Manual credit recorded'),
    );
    expect(button?.disabled).toBe(false);
  });

  it('reserves an unlinked SMS reference on one click without a confirmation dialog', async () => {
    const paymentEventId = '44444444-4444-4444-8444-444444444444';
    let recorded = false;
    const browser = ownerBrowserHarness(503, {
      confirm: false,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/receiver-sms-inbox?'))
          return response(200, {
            payments: recorded
              ? []
              : [
                  {
                    paymentEventId,
                    providerCode: 'telebirr',
                    paymentAt: '2026-10-23T09:00:00Z',
                    receivedAt: '2026-10-23T09:00:10Z',
                    amountMinor: '3300',
                    receiverAccountMasked: '***1234',
                    receiverHolderName: 'Receiver',
                    referenceMasked: '***AB12',
                    candidateId: null,
                    playerMasked: null,
                    status: 'unmatched',
                    caseId: null,
                    canMarkManuallyCredited: true,
                  },
                ],
          });
        if (url === '/v1/owner/manual-payments/complete') {
          expect(JSON.parse(String(init.body))).toMatchObject({
            caseId: null,
            paymentEventId,
            playerCreditedConfirmed: true,
          });
          recorded = true;
          return response(200, { completed: { status: 'manually_credited' } });
        }
        return undefined;
      },
    });
    await browser.signIn();
    await browser.call('loadReceiverSmsInbox', true);
    const card = browser.element('#receiver-sms-inbox-list').children[0] as FakeElement;
    const form = card.children.find(
      (child): child is FakeElement =>
        child instanceof FakeElement && child.className === 'manual-completion-form',
    );
    expect(JSON.stringify(form)).toContain('No Player is linked or notified');
    expect(JSON.stringify(form)).not.toContain('creditConfirmed');
    await form?.listeners.get('submit')?.({ preventDefault() {} });
    await vi.waitFor(() => expect(recorded).toBe(true));
    await vi.waitFor(() =>
      expect(browser.element('#notice').textContent).toContain('Its reference cannot be reused'),
    );
  });

  it('loads the latest 50 SMS on opening and applies the simple filters automatically', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/receiver-sms-inbox?')
          ? response(200, { payments: [] })
          : undefined,
    });
    await browser.signIn();
    const requests = () =>
      browser.fetchCalls.filter(({ url }) => url.startsWith('/v1/owner/receiver-sms-inbox?'));
    expect(requests()).toHaveLength(0);
    await browser.call('showOwnerView', 'sms');
    await vi.waitFor(() =>
      expect(requests().at(-1)?.url).toBe('/v1/owner/receiver-sms-inbox?limit=50&offset=0'),
    );
    browser.element('#receiver-sms-inbox-provider-filter').value = 'cbe_birr';
    browser.element('#receiver-sms-inbox-status-filter').value = 'unmatched';
    await browser.element('#receiver-sms-inbox-status-filter').listeners.get('change')?.({
      preventDefault() {},
    });
    await vi.waitFor(() =>
      expect(requests().at(-1)?.url).toBe(
        '/v1/owner/receiver-sms-inbox?limit=50&offset=0&provider=cbe_birr&status=unmatched',
      ),
    );
    browser.element('#receiver-sms-inbox-provider-filter').value = 'telebirr';
    await browser.call('loadReceiverSmsInbox', false);
    expect(requests().at(-1)?.url).toContain('provider=cbe_birr&status=unmatched');
    await browser.element('#receiver-sms-inbox-clear').listeners.get('click')?.({
      preventDefault() {},
    });
    await vi.waitFor(() =>
      expect(requests().at(-1)?.url).toBe('/v1/owner/receiver-sms-inbox?limit=50&offset=0'),
    );
    expect(browser.element('#receiver-sms-inbox-provider-filter').value).toBe('all');
    expect(browser.element('#receiver-sms-inbox-status-filter').value).toBe('all');
  });

  it('shows 50 SMS before offering the next page', async () => {
    const messages = Array.from({ length: 50 }, (_, index) => ({
      paymentEventId: `44444444-4444-4444-8444-${String(index + 1).padStart(12, '0')}`,
      providerCode: 'telebirr',
      paymentAt: '2026-10-23T09:00:00Z',
      receivedAt: '2026-10-23T09:00:10Z',
      amountMinor: '3300',
      receiverAccountMasked: '***1234',
      receiverHolderName: 'Receiver',
      referenceMasked: null,
      candidateId: null,
      playerMasked: null,
      status: 'unmatched',
      caseId: null,
      canMarkManuallyCredited: false,
    }));
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/receiver-sms-inbox?')
          ? response(200, { payments: url.includes('offset=50') ? [] : messages })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadReceiverSmsInbox', true);
    expect(browser.element('#receiver-sms-inbox-list').children).toHaveLength(50);
    expect(browser.element('#receiver-sms-inbox-more').hidden).toBe(false);
    await browser.call('loadReceiverSmsInbox', false);
    expect(browser.fetchCalls.at(-1)?.url).toBe('/v1/owner/receiver-sms-inbox?limit=50&offset=50');
    expect(browser.element('#receiver-sms-inbox-more').hidden).toBe(true);
  });
});

describe('persistent routine TeleBirr policy controls', () => {
  const unconfigured = {
    configurationState: 'not_configured',
    executionEnabled: false,
    authorizationId: null,
    revision: null,
    platformAgentAccountId: null,
    authorizedAt: null,
    changedAt: null,
    policy: null,
  } as const;
  const saved = {
    configurationState: 'authorized',
    executionEnabled: false,
    authorizationId: '22222222-2222-4222-8222-222222222222',
    revision: '1',
    platformAgentAccountId: kemerbetAgentProfile().platformAgentAccountId,
    authorizedAt: '2026-10-04T21:00:00.000Z',
    changedAt: '2026-10-04T21:00:00.001Z',
    policy: {
      mode: 'routine_production',
      version: 1,
      provider: 'telebirr',
      platformCode: 'kemerbet',
      currencyCode: 'ETB',
      minimumAmountMinor: 2500,
      maximumAmountMinor: 2500000,
      freshnessWindowSeconds: 3600,
      playerScope: 'all_active_deposit_eligible',
      playerOwnershipRequired: false,
      dailyQuotaMinor: null,
      successfulDepositQuota: null,
      maxConcurrentDeposits: 1,
      amountSource: 'official_receipt_settled_amount',
    },
  } as const;
  const profiles = (url: string) =>
    url === '/v1/owner/kemerbet-agent-profiles'
      ? response(200, { profiles: [kemerbetAgentProfile()] })
      : undefined;
  const routinePosts = (browser: ReturnType<typeof ownerBrowserHarness>) =>
    browser.fetchCalls.filter(
      ({ url, init }) =>
        url.startsWith('/v1/owner/routine-telebirr-processing/') && init.method === 'POST',
    );

  it('loads read-only and saves only the persistent policy, never a deposit or activation', async () => {
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/routine-telebirr-processing')
          return response(200, { configuration: unconfigured });
        if (url === '/v1/owner/routine-telebirr-processing/save')
          return response(200, { configuration: saved });
        return profiles(url);
      },
    });
    expect(browser.fetchCalls).toHaveLength(0);
    await browser.signIn();
    expect(routinePosts(browser)).toHaveLength(0);
    expect(browser.element('#routine-processing-save').disabled).toBe(false);
    expect(browser.element('#routine-processing-stop').disabled).toBe(true);
    await browser.element('#routine-processing-save').listeners.get('click')?.({
      preventDefault() {},
    });
    expect(routinePosts(browser)).toHaveLength(1);
    const post = routinePosts(browser)[0]!;
    expect(JSON.parse(String(post.init.body))).toEqual({
      requestId: '11111111-1111-4111-8111-111111111111',
      platformAgentAccountId: kemerbetAgentProfile().platformAgentAccountId,
    });
    expect(post.init.headers).toMatchObject({
      'x-fetanagent-owner-csrf': 'owner-routine-telebirr-processing-v1',
      'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
    });
    expect(browser.element('#routine-processing-status').textContent).toContain('no expiry');
    expect(browser.element('#routine-processing-status').textContent).toContain(
      'Routine operator transport inactive',
    );
    expect(browser.element('#routine-processing-status').textContent).toContain(
      'Payment switches are separate',
    );
    expect(
      browser.fetchCalls.filter(({ init }) => init.method === 'POST').map(({ url }) => url),
    ).toEqual([
      'https://xzztugbgtulptnbpoelr.supabase.co/auth/v1/token?grant_type=password',
      '/v1/owner/browser-session',
      '/v1/owner/routine-telebirr-processing/save',
    ]);
  });

  it('requires an active agent profile and an explicit policy confirmation before saving', async () => {
    for (const withProfile of [false, true]) {
      const browser = ownerBrowserHarness(503, {
        confirm: !withProfile,
        fetchOverride: (url) =>
          url === '/v1/owner/routine-telebirr-processing'
            ? response(200, { configuration: unconfigured })
            : withProfile
              ? profiles(url)
              : undefined,
      });
      await browser.signIn();
      await browser.call('mutateRoutineProcessing', 'save');
      await browser.call('mutateRoutineProcessing', 'activate');
      await browser.call('mutateRoutineProcessing', 'stop');
      expect(routinePosts(browser)).toHaveLength(0);
    }
  });

  it('stops the policy once and preserves payment/queue records without an execution request', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (url === '/v1/owner/routine-telebirr-processing')
          return response(200, { configuration: saved });
        if (url === '/v1/owner/routine-telebirr-processing/stop')
          return response(200, {
            configuration: { ...saved, configurationState: 'stopped' },
          });
        return profiles(url);
      },
    });
    await browser.signIn();
    expect(browser.element('#routine-processing-stop').disabled).toBe(false);
    await browser.call('mutateRoutineProcessing', 'stop');
    await browser.call('mutateRoutineProcessing', 'stop');
    expect(routinePosts(browser)).toHaveLength(1);
    expect(JSON.parse(String(routinePosts(browser)[0]!.init.body))).toEqual({
      requestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(browser.element('#routine-processing-status').textContent).toContain(
      'queued jobs are preserved',
    );
    expect(browser.element('#routine-processing-stop').disabled).toBe(true);
  });

  it('shows an active routine transport without claiming that payment switches are live', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-processing'
          ? response(200, { configuration: { ...saved, executionEnabled: true } })
          : profiles(url),
    });
    await browser.signIn();
    expect(browser.element('#routine-processing-status').textContent).toContain(
      'Routine operator transport active',
    );
    expect(browser.element('#routine-processing-status').textContent).toContain(
      'Payment switches are separate',
    );
    expect(browser.element('#routine-processing-save').disabled).toBe(false);
    expect(browser.element('#routine-processing-stop').disabled).toBe(false);
    expect(routinePosts(browser)).toHaveLength(0);
  });

  it.each([
    { ...saved, executionEnabled: 'live' },
    { ...saved, configurationState: 'stopped', executionEnabled: true },
    { ...saved, expiresAt: '2026-10-05T09:00:00.000Z' },
    { ...saved, policy: { ...saved.policy, successfulDepositQuota: 5 } },
    { ...saved, policy: { ...saved.policy, maxConcurrentDeposits: 2 } },
    { ...saved, policy: { ...saved.policy, amountSource: 'total_paid' } },
  ])('hides incompatible policy responses without sending a mutation', async (configuration) => {
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-processing'
          ? response(200, { configuration })
          : profiles(url),
    });
    await browser.signIn();
    expect(browser.element('#routine-processing-status').textContent).toContain('not available');
    expect(browser.element('#routine-processing-save').disabled).toBe(true);
    expect(browser.element('#routine-processing-stop').disabled).toBe(true);
    await browser.call('mutateRoutineProcessing', 'save');
    expect(routinePosts(browser)).toHaveLength(0);
  });

  it('does not retry ambiguous mutations, and disables both mutation controls until refresh', async () => {
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/routine-telebirr-processing')
          return response(200, { configuration: unconfigured });
        if (url === '/v1/owner/routine-telebirr-processing/save') return response(503, {});
        return profiles(url);
      },
    });
    await browser.signIn();
    await browser.call('mutateRoutineProcessing', 'save');
    await browser.call('mutateRoutineProcessing', 'save');
    expect(routinePosts(browser)).toHaveLength(1);
    expect(browser.element('#routine-processing-status').textContent).toContain('Refresh policy');
    expect(browser.element('#routine-processing-save').disabled).toBe(true);
    expect(browser.element('#routine-processing-stop').disabled).toBe(true);
  });

  it('ignores delayed mutation responses after sign-out, even when the next login returns the same token', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/routine-telebirr-processing')
          return response(200, { configuration: unconfigured });
        if (url === '/v1/owner/routine-telebirr-processing/save') return pending.promise;
        return profiles(url);
      },
    });
    await browser.signIn();
    const mutation = browser.call('mutateRoutineProcessing', 'save');
    await vi.waitFor(() => expect(routinePosts(browser)).toHaveLength(1));
    await browser.call('mutateRoutineProcessing', 'save');
    expect(routinePosts(browser)).toHaveLength(1);
    await browser.call('signOut');
    await browser.signIn();
    pending.resolve(response(200, { configuration: saved }));
    await mutation;
    expect(browser.element('#routine-processing-status').textContent).not.toContain(
      'Persistent policy saved',
    );
    expect(browser.element('#routine-processing-save').disabled).toBe(true);
    expect(browser.element('#routine-processing-stop').disabled).toBe(true);
  });
});

describe('receiver SMS one-code pairing', () => {
  it('sends the JSON content type required by the Owner pairing endpoint', async () => {
    const browser = ownerBrowserHarness(503, {
      randomUUID: () => '11111111-1111-4111-8111-111111111111',
      fetchOverride: (url) =>
        url === '/v1/owner/receiver-sms-pairing-code'
          ? response(201, { code: 'ABCDEFGHJKLM' })
          : undefined,
    });
    await browser.signIn();
    await browser.element('#receiver-sms-code-button').listeners.get('click')?.({
      preventDefault() {},
    });

    const request = browser.fetchCalls.find(
      ({ url }) => url === '/v1/owner/receiver-sms-pairing-code',
    );
    expect(request?.init.headers).toMatchObject({
      'content-type': 'application/json',
      'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1',
      'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
    });
    expect(browser.element('#receiver-sms-code-value').textContent).toBe('ABCDEFGHJKLM');
    expect(browser.element('#receiver-sms-code-wrap').hidden).toBe(false);
  });
});

describe('routine phone proof handoff', () => {
  const pairingId = '22222222-2222-4222-8222-222222222222';
  const enrollmentId = '33333333-3333-4333-8333-333333333333';
  const expiresAt = new Date(Date.now() + 43_200_000).toISOString();
  const issuedAt = new Date(Date.parse(expiresAt) - 43_200_000).toISOString();
  const challengePackage =
    'fetanagent-routine-pairing-v1.' +
    Buffer.from(
      JSON.stringify({
        contractVersion: 1,
        providerCode: 'telebirr',
        protocolMode: 'routine_device_pairing_v1',
        pairingId,
        pairingNonceDigest: `sha256:${'a'.repeat(64)}`,
        receiverRevisionId: '44444444-4444-4444-8444-444444444444',
        receiverVersion: 1,
        receiverProfileDigest: `sha256:${'b'.repeat(64)}`,
        expectedReceiverNameDigest: `sha256:${'c'.repeat(64)}`,
        issuedAt,
        expiresAt,
      }),
      'utf8',
    ).toString('base64url');
  const challengeReceipt = {
    alreadyIssued: false,
    assignmentPollingAllowed: false,
    challengePackage,
    enrollmentAllowed: false,
    expiresAt,
    moneyMovementAllowed: false,
    pairingOnly: true,
  } as const;
  const enrollmentReceipt = {
    alreadyEnrolled: false,
    assignmentPollingAllowed: false,
    enrollmentId,
    moneyMovementAllowed: false,
    pairingOnly: true,
    validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  } as const;

  it('exchanges the exact challenge and phone proof without any financial request', async () => {
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-pairing-challenge'
          ? response(201, challengeReceipt)
          : url === '/v1/owner/routine-telebirr-pairing-proof'
            ? response(201, enrollmentReceipt)
            : undefined,
    });
    await browser.signIn();
    browser.element('#routine-phone-challenge-confirmation').checked = true;
    await browser.call('issueRoutinePhoneChallenge');
    expect(browser.element('#routine-phone-challenge-package').textContent).toBe(challengePackage);
    expect(browser.element('#routine-phone-challenge-receipt').hidden).toBe(false);
    const proof = { body: { pairingId }, signature: 'synthetic-signed-proof' };
    browser.element('#routine-phone-proof-input').value = JSON.stringify(proof);
    browser.element('#routine-phone-proof-confirmation').checked = true;
    await browser.call('submitRoutinePhoneProof');
    const posts = browser.fetchCalls.filter(({ url }) =>
      url.startsWith('/v1/owner/routine-telebirr-pairing-'),
    );
    expect(posts.map(({ url }) => url)).toEqual([
      '/v1/owner/routine-telebirr-pairing-challenge',
      '/v1/owner/routine-telebirr-pairing-proof',
    ]);
    expect(posts[0]!.init.headers).toMatchObject({
      'x-fetanagent-owner-csrf': 'owner-routine-telebirr-pairing-v1',
      'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
    });
    expect(JSON.parse(String(posts[1]!.init.body))).toEqual({
      confirmation: 'owner_confirmed_routine_pairing_proof_only_no_money',
      proof,
      requestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(browser.element('#routine-phone-proof-input').value).toBe('');
    expect(browser.element('#routine-phone-enrollment-status').textContent).toContain(enrollmentId);
    expect(browser.element('#routine-phone-enrollment-status').textContent).toContain(
      'Deposit switches were not changed',
    );
  });

  it('rejects mismatched proof locally and retries an uncertain response with the same proof', async () => {
    let proofAttempts = 0;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-pairing-challenge'
          ? response(201, challengeReceipt)
          : url === '/v1/owner/routine-telebirr-pairing-proof'
            ? ++proofAttempts === 1
              ? response(503, {})
              : response(200, {
                  ...enrollmentReceipt,
                  alreadyEnrolled: true,
                })
            : undefined,
    });
    await browser.signIn();
    browser.element('#routine-phone-challenge-confirmation').checked = true;
    await browser.call('issueRoutinePhoneChallenge');
    const input = browser.element('#routine-phone-proof-input');
    browser.element('#routine-phone-proof-confirmation').checked = true;
    input.value = JSON.stringify({ body: { pairingId: enrollmentId } });
    await browser.call('submitRoutinePhoneProof');
    expect(proofAttempts).toBe(0);
    const original = JSON.stringify({ body: { pairingId }, signature: 'same-proof' });
    input.value = original;
    await browser.call('submitRoutinePhoneProof');
    expect(proofAttempts).toBe(1);
    expect(input.value).toBe(original);
    await browser.call('submitRoutinePhoneProof');
    expect(proofAttempts).toBe(2);
    expect(browser.element('#routine-phone-enrollment-status').textContent).toContain(enrollmentId);
    expect(browser.element('#routine-phone-challenge-receipt').hidden).toBe(true);
  });

  it('clears phone proof on sign-out and ignores a late enrollment response', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-pairing-challenge'
          ? response(201, challengeReceipt)
          : url === '/v1/owner/routine-telebirr-pairing-proof'
            ? pending.promise
            : undefined,
    });
    await browser.signIn();
    browser.element('#routine-phone-challenge-confirmation').checked = true;
    await browser.call('issueRoutinePhoneChallenge');
    browser.element('#routine-phone-proof-input').value = JSON.stringify({
      body: { pairingId },
      signature: 'synthetic',
    });
    browser.element('#routine-phone-proof-confirmation').checked = true;
    const mutation = browser.call('submitRoutinePhoneProof');
    await vi.waitFor(() =>
      expect(
        browser.fetchCalls.some(({ url }) => url === '/v1/owner/routine-telebirr-pairing-proof'),
      ).toBe(true),
    );
    await browser.call('signOut');
    expect(browser.element('#routine-phone-proof-input').value).toBe('');
    expect(browser.element('#routine-phone-challenge-package').textContent).toBe('');
    pending.resolve(response(201, enrollmentReceipt));
    await mutation;
    expect(browser.element('#routine-phone-enrollment-status').textContent).not.toContain(
      enrollmentId,
    );
  });

  it('revokes only the enrollment from a current no-money receipt and clears that receipt', async () => {
    const validUntil = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const receiptPackage =
      'fetanagent-routine-enrollment-receipt-v1.' +
      Buffer.from(
        JSON.stringify({
          protocolMode: 'routine_enrollment_receipt_v1',
          body: {
            protocolMode: 'routine_enrollment_receipt_v1',
            enrollmentId,
            validUntil,
            assignmentPollingAllowed: false,
            financialActionAllowed: false,
            moneyMovementAllowed: false,
          },
        }),
        'utf8',
      ).toString('base64url');
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-phones'
          ? response(200, {
              assignmentPollingAllowed: false,
              moneyMovementAllowed: false,
              phones: [
                {
                  deviceId: 'routine-device-01',
                  deviceKeyId: 'routine-key-01',
                  enrollmentId,
                  validUntil,
                },
              ],
            })
          : url === '/v1/owner/routine-telebirr-enrollment-receipt'
            ? response(200, {
                assignmentPollingAllowed: false,
                financialActionAllowed: false,
                moneyMovementAllowed: false,
                receiptPackage,
                validUntil,
              })
            : url === '/v1/owner/routine-telebirr-phone:revoke'
              ? response(200, {
                  alreadyRevoked: false,
                  assignmentPollingAllowed: false,
                  enrollmentId,
                  moneyMovementAllowed: false,
                  revokedAt: '2026-10-06T20:00:00.000Z',
                })
              : undefined,
    });
    await browser.signIn();
    expect(browser.element('#routine-revoke-button').disabled).toBe(true);
    browser.element('#routine-receipt-confirmation').checked = true;
    await browser.call('loadRoutinePhones');
    expect(browser.element('#routine-receipt-button').disabled).toBe(true);
    browser.element('#routine-phones-select').value = enrollmentId;
    await browser.call('updateRoutineReceiptAvailability');
    expect(browser.element('#routine-receipt-button').disabled).toBe(false);
    await browser.call('retrieveRoutineReceipt');
    expect(browser.element('#routine-receipt-package').textContent).toBe(receiptPackage);
    browser.element('#routine-revoke-confirmation').checked = true;
    await browser.call('updateRoutineReceiptAvailability');
    expect(browser.element('#routine-revoke-button').disabled).toBe(false);
    await browser.call('revokeRoutinePhoneEnrollment');
    const calls = browser.fetchCalls.filter(
      ({ url }) =>
        url === '/v1/owner/routine-telebirr-enrollment-receipt' ||
        url === '/v1/owner/routine-telebirr-phone:revoke',
    );
    expect(calls.map(({ url }) => url)).toEqual([
      '/v1/owner/routine-telebirr-enrollment-receipt',
      '/v1/owner/routine-telebirr-phone:revoke',
    ]);
    expect(JSON.parse(String(calls[0]!.init.body)).enrollmentId).toBe(enrollmentId);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({
      confirmation: 'owner_confirmed_exact_routine_phone_revocation',
      enrollmentId,
      requestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(browser.element('#routine-receipt-package').textContent).toBe('');
    expect(browser.element('#routine-revoke-button').disabled).toBe(true);
    expect(browser.element('#routine-revoke-status').textContent).toContain('revoked');
  });

  it('selects an exact active phone for revocation without retrieving a signed receipt', async () => {
    const firstId = '55555555-5555-4555-8555-555555555555';
    const secondId = '66666666-6666-4666-8666-666666666666';
    const validUntil = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) =>
        url === '/v1/owner/routine-telebirr-phones'
          ? response(200, {
              assignmentPollingAllowed: false,
              moneyMovementAllowed: false,
              phones: [
                {
                  deviceId: 'routine-device-a',
                  deviceKeyId: 'routine-key-a',
                  enrollmentId: firstId,
                  validUntil,
                },
                {
                  deviceId: 'routine-device-b',
                  deviceKeyId: 'routine-key-b',
                  enrollmentId: secondId,
                  validUntil,
                },
              ],
            })
          : url === '/v1/owner/routine-telebirr-phone:revoke'
            ? response(200, {
                alreadyRevoked: false,
                assignmentPollingAllowed: false,
                enrollmentId: secondId,
                moneyMovementAllowed: false,
                revokedAt: new Date().toISOString(),
              })
            : undefined,
    });
    await browser.signIn();
    expect(browser.element('#routine-revoke-button').disabled).toBe(true);
    await browser.call('loadRoutinePhones');
    expect(browser.element('#routine-phones-status').textContent).toContain('2 active');
    expect(browser.element('#routine-phones-select').children).toHaveLength(2);
    expect(browser.element('#routine-phones-select-label').hidden).toBe(false);
    browser.element('#routine-phones-select').value = secondId;
    browser.element('#routine-revoke-confirmation').checked = true;
    await browser.call('updateRoutineReceiptAvailability');
    expect(browser.element('#routine-revoke-button').disabled).toBe(false);
    await browser.call('revokeRoutinePhoneEnrollment');
    const calls = browser.fetchCalls.filter(
      ({ url }) =>
        url === '/v1/owner/routine-telebirr-phones' ||
        url === '/v1/owner/routine-telebirr-phone:revoke',
    );
    expect(calls.map(({ url }) => url)).toEqual([
      '/v1/owner/routine-telebirr-phones',
      '/v1/owner/routine-telebirr-phone:revoke',
    ]);
    expect(JSON.parse(String(calls[1]!.init.body)).enrollmentId).toBe(secondId);
    expect(browser.element('#routine-phones-select-label').hidden).toBe(true);
    expect(browser.element('#routine-revoke-status').textContent).toContain('revoked');
  });
});

describe('Owner execution readiness preview', () => {
  const readiness = {
    activationAvailable: false,
    cancelledUntouchedJobs: 1,
    companionExecutionDisabled: true,
    customerResolutionPending: true,
    effectiveTrustedEpochAvailable: false,
    executionCapabilityDormant: true,
    financialSwitchesDisabled: true,
    identifiersRedacted: true,
    nextAction: 'customer_resolution_pending',
    openExecutionReviews: 1,
    openJobs: 0,
    pilotState: 'stopped',
    readOnly: true,
    untouchedQueuedJobs: 0,
  } as const;

  it('shows customer resolution and disabled execution, with no mutation request', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/companion-execution/readiness'
          ? response(200, { readiness })
          : undefined,
    });
    await browser.signIn();
    expect(browser.element('#execution-readiness-status').textContent).toContain(
      'customer resolution',
    );
    const facts = browser.element('#execution-readiness-facts').children as FakeElement[];
    expect(facts.map((fact) => fact.textContent)).toContain('Disabled');
    expect(facts.map((fact) => fact.textContent)).toContain('Unavailable');
    expect(
      browser.fetchCalls.filter(({ url }) => url === '/v1/owner/companion-execution/readiness'),
    ).toMatchObject([{ init: { method: 'GET' } }]);
  });

  it('hides inconsistent or identifier-bearing responses', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/companion-execution/readiness'
          ? response(200, { readiness: { ...readiness, activationAvailable: true } })
          : undefined,
    });
    await browser.signIn();
    expect(browser.element('#execution-readiness-facts').children).toHaveLength(0);
    expect(browser.element('#execution-readiness-status').textContent).toContain('unavailable');
  });
});

describe('Owner customer support contact', () => {
  const contact = (telegramUsername: string | null = null, revision = 0) => ({
    supportContact: {
      telegramUsername,
      revision,
      updatedAt: revision === 0 ? null : '2026-09-09T12:00:00.000Z',
    },
  });
  const edit = async (browser: ReturnType<typeof ownerBrowserHarness>, value: string) => {
    browser.element('#support-contact-username').value = value;
    await browser.element('#support-contact-username').listeners.get('input')?.({
      preventDefault() {},
    });
  };
  const confirm = async (browser: ReturnType<typeof ownerBrowserHarness>) => {
    browser.element('#support-contact-confirmation').checked = true;
    await browser.element('#support-contact-confirmation').listeners.get('change')?.({
      preventDefault() {},
    });
  };

  it('loads only after sign-in, normalizes an approved username, and confirms the acknowledged link', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/support-contact'
          ? response(200, init.method === 'POST' ? contact('help_team', 1) : contact())
          : undefined,
    });
    expect(browser.fetchCalls).toHaveLength(0);
    await browser.signIn();
    expect(browser.element('#support-contact-saved').textContent).toContain('not configured');
    await edit(browser, '  @Help_Team  ');
    expect(browser.element('#support-contact-link').href).toBe('https://t.me/help_team');
    expect(browser.element('#support-contact-save').disabled).toBe(true);
    await browser.call('saveSupportContact');
    expect(browser.element('#support-contact-feedback').textContent).toContain('confirm');
    expect(
      browser.fetchCalls.filter(
        ({ init }) => init.method === 'POST' && String(init.body).includes('expectedRevision'),
      ),
    ).toHaveLength(0);
    await confirm(browser);
    await browser.element('#support-contact-form').listeners.get('submit')?.({
      preventDefault() {},
    });
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      telegramUsername: 'help_team',
      expectedRevision: 0,
    });
    expect(save?.init).toMatchObject({
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    expect(browser.element('#support-contact-feedback').textContent).toBe(
      'Saved. The public support link is https://t.me/help_team.',
    );
    expect(browser.element('#support-contact-saved').textContent).toContain(
      '@help_team. Revision 1',
    );
    expect(browser.element('#support-contact-confirmation').checked).toBe(false);
  });

  it.each([
    '@',
    'abcd',
    'a'.repeat(33),
    'https://t.me/helper',
    '@@helper',
    '<script>',
    'a bcd',
    'help\nteam',
    'Kelvin',
    'équipe',
  ])('rejects invalid input %j without a request or link', async (value) => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/support-contact' ? response(200, contact()) : undefined,
    });
    await browser.signIn();
    await edit(browser, value);
    await confirm(browser);
    await browser.call('saveSupportContact');
    expect(browser.element('#support-contact-link').href).toBe('');
    expect(browser.element('#support-contact-link').hidden).toBe(true);
    expect(browser.element('#support-contact-feedback').textContent).toContain('Invalid username');
    expect(
      browser.fetchCalls.filter(
        ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
      ),
    ).toHaveLength(0);
  });

  it('clears only the draft until explicitly approved and acknowledged as null', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/support-contact'
          ? response(200, init.method === 'POST' ? contact(null, 4) : contact('existing_team', 3))
          : undefined,
    });
    await browser.signIn();
    await browser.element('#support-contact-clear').listeners.get('click')?.({
      preventDefault() {},
    });
    expect(browser.element('#support-contact-saved').textContent).toContain('@existing_team');
    expect(browser.element('#support-contact-feedback').textContent).toContain(
      'Nothing has been saved yet',
    );
    expect(browser.element('#support-contact-save').disabled).toBe(true);
    await confirm(browser);
    await browser.call('saveSupportContact');
    const save = browser.fetchCalls.find(
      ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
    );
    expect(JSON.parse(String(save?.init.body))).toEqual({
      telegramUsername: null,
      expectedRevision: 3,
    });
    expect(browser.element('#support-contact-feedback').textContent).toBe(
      'Saved. The public support contact is disabled.',
    );
    expect(browser.element('#support-contact-link').href).toBe('');
  });

  it.each([true, false])(
    'accepts a same-revision acknowledgement only for an unchanged saved value (%s)',
    async (unchanged) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url, init) =>
          url === '/v1/owner/support-contact'
            ? response(
                200,
                init.method === 'POST'
                  ? contact('help_team', 2)
                  : contact(unchanged ? 'help_team' : 'old_team', 2),
              )
            : undefined,
      });
      await browser.signIn();
      await edit(browser, 'help_team');
      await confirm(browser);
      await browser.call('saveSupportContact');
      expect(browser.element('#support-contact-feedback').textContent).toContain(
        unchanged ? 'Saved. The public support link' : 'could not be confirmed',
      );
    },
  );

  it('keeps edits made while loading and requires a fresh confirmation after refresh', async () => {
    let release: ((value: ReturnType<typeof response>) => void) | undefined;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/support-contact'
          ? new Promise((resolve) => {
              release = resolve;
            })
          : undefined,
    });
    const login = browser.signIn();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await edit(browser, '@unsaved_draft');
    release?.(response(200, contact('saved_team', 2)));
    await login;
    await vi.waitFor(() =>
      expect(browser.element('#support-contact-saved').textContent).toContain('@saved_team'),
    );
    expect(browser.element('#support-contact-username').value).toBe('@unsaved_draft');
    expect(browser.element('#support-contact-saved').textContent).toContain('@saved_team');
    expect(browser.element('#support-contact-feedback').textContent).toContain(
      'unsaved draft has been kept',
    );
    await confirm(browser);
    const previousRelease = release;
    const refresh = browser.call('loadSupportContact');
    await vi.waitFor(() => expect(release).not.toBe(previousRelease));
    expect(browser.element('#support-contact-confirmation').checked).toBe(false);
    release?.(response(200, contact('other_team', 3)));
    await refresh;
    expect(browser.element('#support-contact-username').value).toBe('@unsaved_draft');
    expect(browser.element('#support-contact-save').disabled).toBe(true);
  });

  it.each([400, 409, 503])(
    'reports save status %s beside the form without false success or server details',
    async (status) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url, init) =>
          url === '/v1/owner/support-contact'
            ? init.method === 'POST'
              ? {
                  ...response(status, { error: 'private-server-detail' }),
                  json: () => new Promise(() => {}),
                }
              : response(200, contact())
            : undefined,
      });
      await browser.signIn();
      await edit(browser, 'help_team');
      await confirm(browser);
      await browser.call('saveSupportContact');
      const message = browser.element('#support-contact-feedback').textContent;
      expect(message).toContain(
        status === 400
          ? 'not accepted'
          : status === 409
            ? 'changed elsewhere'
            : 'could not be confirmed',
      );
      expect(message).not.toMatch(/Saved\.|private-server-detail/);
      expect(browser.element('#support-contact-username').value).toBe('help_team');
      expect(browser.element('#support-contact-saved').textContent).toContain('not configured');
      const save = browser.fetchCalls.find(
        ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
      );
      expect(save?.init.signal?.aborted).toBe(true);
      if (status !== 400) {
        await confirm(browser);
        await browser.call('saveSupportContact');
        expect(
          browser.fetchCalls.filter(
            ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
          ),
        ).toHaveLength(1);
      }
    },
  );

  it.each(['headers', 'body'] as const)(
    'times out stalled save %s, blocks duplicate submission, and preserves the draft',
    async (stage) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url, init) =>
          url === '/v1/owner/support-contact'
            ? init.method === 'POST'
              ? stage === 'headers'
                ? new Promise(() => {})
                : { ...response(200, {}), json: () => new Promise(() => {}) }
              : response(200, contact())
            : undefined,
      });
      await browser.signIn();
      await edit(browser, 'help_team');
      await confirm(browser);
      const save = browser.call('saveSupportContact');
      await vi.waitFor(() =>
        expect(
          browser.fetchCalls.some(
            ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
          ),
        ).toBe(true),
      );
      await browser.call('saveSupportContact');
      expect(browser.element('#support-contact-form').dataset.ownerBusy).toBe('true');
      browser.expireLatestTimer(25_000);
      await save;
      expect(
        browser.fetchCalls.filter(
          ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
        ),
      ).toHaveLength(1);
      expect(browser.element('#support-contact-feedback').textContent).toContain(
        'could not be confirmed',
      );
      expect(browser.element('#support-contact-form').dataset.ownerBusy).toBe('false');
      expect(browser.element('#support-contact-username').value).toBe('help_team');
      expect(browser.element('#support-contact-save').disabled).toBe(true);
    },
  );

  it.each([
    contact('wrong_team', 1),
    contact('https://evil.example', 1),
    contact('help_team', -1),
    { supportContact: { ...contact('help_team', 1).supportContact, extra: 'private' } },
    { supportContact: { ...contact('help_team', 1).supportContact, updatedAt: 'invalid' } },
  ])('rejects a malformed or mismatching success acknowledgement %#', async (payload) => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) =>
        url === '/v1/owner/support-contact'
          ? response(200, init.method === 'POST' ? payload : contact())
          : undefined,
    });
    await browser.signIn();
    await edit(browser, 'help_team');
    await confirm(browser);
    await browser.call('saveSupportContact');
    expect(browser.element('#support-contact-feedback').textContent).toContain(
      'could not be confirmed',
    );
    expect(browser.element('#support-contact-saved').textContent).toContain('not configured');
  });

  it.each([200, 403])(
    'ignores old-session save status %s after sign-out and a new sign-in',
    async (status) => {
      let release: ((value: ReturnType<typeof response>) => void) | undefined;
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url, init) =>
          url === '/v1/owner/support-contact'
            ? init.method === 'POST'
              ? new Promise((resolve) => {
                  release = resolve;
                })
              : response(200, contact())
            : undefined,
      });
      await browser.signIn();
      await edit(browser, 'help_team');
      await confirm(browser);
      const save = browser.call('saveSupportContact');
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      await browser.call('signOut');
      expect(browser.element('#support-contact-username').value).toBe('');
      expect(browser.element('#support-contact-link').href).toBe('');
      await browser.signIn();
      release?.(response(status, contact('help_team', 1)));
      await save;
      expect(browser.element('#owner-panel').hidden).toBe(false);
      expect(browser.element('#support-contact-saved').textContent).toContain('not configured');
      expect(browser.element('#support-contact-feedback').textContent).toBe(
        'Saved support contact loaded.',
      );
    },
  );

  it('fails closed on a current-session forbidden response', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => (url === '/v1/owner/support-contact' ? response(403, {}) : undefined),
    });
    await browser.signIn();
    expect(browser.evaluate('accessToken')).toBeUndefined();
    expect(browser.element('#owner-panel').hidden).toBe(true);
    expect(browser.element('#support-contact-saved').textContent).toBe(
      'Sign in to load the saved contact.',
    );
  });

  it.each([
    response(503, {}),
    response(200, { supportContact: { telegramUsername: 'bad://url' } }),
  ])(
    'does not enable saving when the initial saved contact cannot be verified %#',
    async (result) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) => (url === '/v1/owner/support-contact' ? result : undefined),
      });
      await browser.signIn();
      await edit(browser, 'help_team');
      await confirm(browser);
      await browser.call('saveSupportContact');
      expect(browser.element('#support-contact-save').disabled).toBe(true);
      expect(browser.element('#support-contact-refresh').disabled).toBe(false);
      expect(browser.element('#support-contact-feedback').textContent).toBe(
        'Refresh saved contact before saving.',
      );
      expect(
        browser.fetchCalls.filter(
          ({ url, init }) => url === '/v1/owner/support-contact' && init.method === 'POST',
        ),
      ).toHaveLength(0);
    },
  );

  it('uses the refreshed revision after a conflict, retains the draft, and requires renewed approval', async () => {
    let revision = 3;
    let saves = 0;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (url !== '/v1/owner/support-contact') return undefined;
        if (init.method === 'POST') {
          saves += 1;
          if (saves === 1) {
            revision = 4;
            return response(409, {});
          }
          expect(JSON.parse(String(init.body))).toEqual({
            telegramUsername: 'my_draft',
            expectedRevision: 4,
          });
          return response(200, contact('my_draft', 5));
        }
        return response(200, contact('saved_team', revision));
      },
    });
    await browser.signIn();
    await edit(browser, 'my_draft');
    await confirm(browser);
    await browser.call('saveSupportContact');
    await browser.call('loadSupportContact');
    expect(browser.element('#support-contact-username').value).toBe('my_draft');
    expect(browser.element('#support-contact-confirmation').checked).toBe(false);
    await browser.call('saveSupportContact');
    expect(saves).toBe(1);
    await confirm(browser);
    await browser.call('saveSupportContact');
    expect(saves).toBe(2);
    expect(browser.element('#support-contact-saved').textContent).toContain('Revision 5');
  });

  it('ignores an old load after sign-out without restoring private controls', async () => {
    let release: ((value: ReturnType<typeof response>) => void) | undefined;
    let pending = false;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/support-contact'
          ? pending
            ? new Promise((resolve) => {
                release = resolve;
              })
            : response(200, contact())
          : undefined,
    });
    await browser.signIn();
    pending = true;
    const load = browser.call('loadSupportContact');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await browser.call('signOut');
    release?.(response(200, contact('old_team', 2)));
    await load;
    expect(browser.element('#support-contact-username').value).toBe('');
    expect(browser.element('#support-contact-saved').textContent).toBe(
      'Sign in to load the saved contact.',
    );
    expect(browser.element('#support-contact-save').disabled).toBe(true);
    expect(browser.element('#support-contact-feedback').textContent).toBe('');
  });
});

describe('Owner dashboard browser authentication boundary', () => {
  it.each([
    [400, 'Sign-in was not accepted.'],
    [401, 'Sign-in was not accepted.'],
    [422, 'Sign-in was not accepted.'],
    [429, 'Too many sign-in attempts.'],
    [500, 'Sign-in is temporarily unavailable.'],
    [503, 'Sign-in is temporarily unavailable.'],
  ])(
    'explains a %s sign-in failure without exposing provider details or leaving a deadline',
    async (status, message) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) =>
          url.endsWith('/auth/v1/token?grant_type=password')
            ? {
                ...response(status, {
                  error: 'private-provider-detail',
                  email: 'private@example.test',
                }),
                json: () => new Promise(() => {}),
              }
            : undefined,
      });
      await browser.signIn();
      expect(browser.element('#notice').textContent).toContain(message);
      expect(browser.element('#notice').textContent).not.toMatch(
        /staging|private-provider-detail|private@example/,
      );
      expect(browser.element('#password').value).toBe('');
      expect(browser.element('#login-form').dataset.ownerBusy).toBe('false');
      expect(browser.element('#email').disabled).toBe(false);
      expect(browser.element('#login-panel').hidden).toBe(false);
      expect(browser.fetchCalls.some(({ url }) => url.startsWith('/v1/owner/'))).toBe(false);
      expect(
        browser.fetchCalls.find(({ url }) => url.endsWith('grant_type=password'))?.init.signal
          ?.aborted,
      ).toBe(true);
      expect(() => browser.expireLatestTimer(10_000)).toThrow('No active');
    },
  );

  it('reports a sign-in network failure without blaming or changing the password', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.endsWith('/auth/v1/token?grant_type=password')
          ? Promise.reject(new Error('private-network-detail'))
          : undefined,
    });
    await browser.signIn();
    expect(browser.element('#notice').textContent).toContain('Check your internet connection');
    expect(browser.element('#notice').textContent).toContain('Your password was not changed.');
    expect(browser.element('#notice').textContent).not.toContain('private-network-detail');
    expect(browser.element('#password').value).toBe('');
    expect(browser.element('#login-form').dataset.ownerBusy).toBe('false');
    expect(() => browser.expireLatestTimer(10_000)).toThrow('No active');
  });

  it.each(['headers', 'body'] as const)(
    'bounds sign-in %s waiting and ignores a duplicate submission',
    async (stage) => {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) => {
          if (!url.endsWith('/auth/v1/token?grant_type=password')) return undefined;
          return stage === 'headers'
            ? new Promise(() => {})
            : { ...response(200, {}), json: () => new Promise(() => {}) };
        },
      });
      const attempt = browser.signIn();
      await vi.waitFor(() =>
        expect(browser.fetchCalls.some(({ url }) => url.endsWith('grant_type=password'))).toBe(
          true,
        ),
      );
      await browser.element('#login-form').listeners.get('submit')?.({ preventDefault() {} });
      expect(
        browser.fetchCalls.filter(({ url }) => url.endsWith('grant_type=password')),
      ).toHaveLength(1);
      browser.expireLatestTimer(10_000);
      await attempt;
      expect(browser.element('#notice').textContent).toContain('interrupted or took too long');
      expect(browser.element('#password').value).toBe('');
      expect(browser.element('#login-form').dataset.ownerBusy).toBe('false');
      expect(browser.evaluate('accessToken')).toBeUndefined();
      expect(() => browser.expireLatestTimer(10_000)).toThrow('No active');
    },
  );

  it.each([
    [0, 0, 0, null, 'No paired companion'],
    [1, 1, 0, null, 'Paired — awaiting first check-in'],
    [1, 1, 0, '2026-09-08T10:00:00.000Z', 'Paired — no recent check-in'],
    [1, 0, 0, '2026-09-08T10:00:00.000Z', 'Pairing needs attention'],
    [
      2,
      2,
      1,
      '2026-09-08T11:00:00.000Z',
      'Connected — 1 of 2 valid paired devices checked in recently',
    ],
  ])(
    'shows accurate companion state %# and clears it on failures',
    async (pairedDeviceCount, validDeviceCount, connectedDeviceCount, lastSeenAt, label) => {
      let fail = false;
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) => {
          if (url !== '/v1/owner/companion-connection') return undefined;
          return response(fail ? 503 : 200, {
            connection: {
              pairedDeviceCount,
              validDeviceCount,
              connectedDeviceCount,
              lastSeenAt,
              checkedAt: '2026-09-08T11:00:10.000Z',
            },
          });
        },
      });
      await browser.signIn();
      expect(browser.element('#companion-connection-status').textContent).toBe(label);
      expect(browser.element('#system-overview-companion').textContent).toBe('Status unavailable');
      expect(browser.element('#companion-connection-refresh').disabled).toBe(false);
      fail = true;
      await browser.call('loadCompanionConnection');
      expect(browser.element('#companion-connection-status').textContent).toBe(
        'Connection status unavailable',
      );
      expect(browser.element('#system-overview-companion').textContent).toBe('Status unavailable');
      expect(browser.element('#companion-connection-detail').textContent).toBe('');
    },
  );

  it('polls read-only, refreshes manually, discards stale results after sign-out, and clears hidden-tab status', async () => {
    let release: ((value: ReturnType<typeof response>) => void) | undefined;
    let pending = false;
    const connection = {
      pairedDeviceCount: 1,
      validDeviceCount: 1,
      connectedDeviceCount: 1,
      lastSeenAt: '2026-09-08T11:00:00.000Z',
      checkedAt: '2026-09-08T11:00:10.000Z',
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (url !== '/v1/owner/companion-connection') return undefined;
        expect(init.method).toBe('GET');
        if (pending)
          return new Promise((resolve) => {
            release = resolve;
          });
        return response(200, { connection });
      },
    });
    await browser.signIn();
    browser.expireLatestTimer(20_000);
    await vi.waitFor(() =>
      expect(browser.element('#companion-connection-status').textContent).toContain('Connected'),
    );
    browser.evaluate('document.hidden = true');
    await browser.element('document').listeners.get('visibilitychange')?.({ preventDefault() {} });
    expect(browser.element('#companion-connection-status').textContent).toBe(
      'Connection status needs refresh',
    );
    expect(browser.element('#system-overview-companion').textContent).toBe('Status unavailable');
    browser.evaluate('document.hidden = false');
    await browser.element('#companion-connection-refresh').listeners.get('click')?.({
      preventDefault() {},
    });
    await vi.waitFor(() =>
      expect(browser.element('#companion-connection-status').textContent).toContain('Connected'),
    );
    pending = true;
    const request = browser.call('loadCompanionConnection');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await browser.call('signOut', 'Signed out');
    release!(response(200, { connection }));
    await request;
    expect(browser.element('#companion-connection-status').textContent).toBe(
      'Sign in to check the companion connection.',
    );
    expect(browser.element('#companion-connection-refresh').disabled).toBe(true);
  });

  it('shows the provider-specific receiver format and clears a number when switching providers', async () => {
    const browser = ownerBrowserHarness(503);
    const provider = browser.element('#receiver-provider');
    const number = browser.element('#receiver-account-reference');
    const label = browser.element('#receiver-account-reference-label');
    expect(number.pattern).toBe('[0-9]{9,24}');
    expect(label.textContent).toContain('TeleBirr');

    number.value = '0000003456';
    browser.element('#receiver-confirmation').checked = true;
    provider.value = 'cbe_birr';
    await provider.listeners.get('change')?.({ preventDefault() {} });
    expect(number.value).toBe('');
    expect(browser.element('#receiver-confirmation').checked).toBe(false);
    expect(number.pattern).toBe('251[0-9]{9}');
    expect(number.minLength).toBe(12);
    expect(number.maxLength).toBe(12);
    expect(label.textContent).toContain('251 + nine digits');

    provider.value = 'telebirr';
    await provider.listeners.get('change')?.({ preventDefault() {} });
    expect(number.pattern).toBe('[0-9]{9,24}');
    expect(number.minLength).toBe(9);
    expect(number.maxLength).toBe(24);
  });

  it('shows full receiver details and applies a bot-name edit to the active revision', async () => {
    const receiver = {
      accountHolderName: 'Official Bank Receiver',
      accountReference: '1000000006789',
      accountReferenceMasked: '***6789',
      activeFrom: '2026-12-26T12:00:00.000Z',
      protectedReference: true,
      providerCode: 'cbe_bank',
      providerDisplayName: 'CBE Bank',
      receiverRevisionId: '33333333-3333-4333-8333-333333333333',
      receiverStatus: 'active',
      revision: 1,
      rotationReason: 'initial_configuration',
    };
    let history: Array<typeof receiver & { customerDisplayName?: string }> = [receiver];
    let activeTest = false;
    let submitted: Record<string, unknown> | undefined;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (!activeTest) return undefined;
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: history });
        if (url === '/v1/owner/receiver-accounts/display-name') {
          submitted = JSON.parse(String(init.body)) as Record<string, unknown>;
          history = [{ ...receiver, customerDisplayName: String(submitted.customerDisplayName) }];
          return response(200, { customerDisplayName: submitted.customerDisplayName });
        }
        return undefined;
      },
    });
    await browser.signIn();
    browser.evaluate("kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true;");
    activeTest = true;
    browser.element('#receiver-provider').value = 'cbe_bank';
    await browser.call('loadReceivers');
    expect(browser.element('#receiver-account-reference').value).toBe('1000000006789');
    expect(browser.element('#receiver-holder-name').value).toBe('Official Bank Receiver');
    expect(browser.element('#receiver-display-name-form').hidden).toBe(false);
    browser.element('#receiver-customer-name').value = 'Short Customer Name';
    await browser.call('saveReceiverCustomerDisplayName');
    expect(submitted).toMatchObject({
      confirmation: 'owner_confirmed_receiver_display_name',
      customerDisplayName: 'Short Customer Name',
      receiverRevisionId: receiver.receiverRevisionId,
    });
    expect(browser.element('#receiver-customer-name').value).toBe('Short Customer Name');
    expect(browser.element('#receiver-holder-name').value).toBe('Official Bank Receiver');
  });

  it('keeps the bot-name field visible during a receiver read failure and enables it after Refresh', async () => {
    const receiver = {
      accountHolderName: 'Official Bank Receiver',
      accountReference: '1000000006789',
      accountReferenceMasked: '***6789',
      activeFrom: '2026-12-26T12:00:00.000Z',
      protectedReference: true,
      providerCode: 'cbe_bank',
      providerDisplayName: 'CBE Bank',
      receiverRevisionId: '33333333-3333-4333-8333-333333333333',
      receiverStatus: 'active',
      revision: 1,
      rotationReason: 'initial_configuration',
    };
    let available = false;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/receiver-accounts'
          ? available
            ? response(200, { receivers: [receiver] })
            : response(503, { error: 'owner_control_unavailable' })
          : undefined,
    });
    await browser.signIn();
    browser.element('#receiver-provider').value = 'cbe_bank';
    await browser.call('loadReceivers');
    expect(browser.element('#receiver-display-name-form').hidden).toBe(false);
    expect(browser.element('#receiver-customer-name').disabled).toBe(true);
    expect(browser.element('#receiver-display-name-submit').disabled).toBe(true);
    expect(browser.element('#receiver-display-name-status').textContent).toContain(
      'Select Refresh',
    );

    available = true;
    await browser.call('loadReceivers');
    expect(browser.element('#receiver-customer-name').disabled).toBe(false);
    expect(browser.element('#receiver-customer-name').value).toBe('Official Bank Receiver');
    expect(browser.element('#receiver-display-name-submit').disabled).toBe(false);
  });

  it('upgrades only the same active CBE Birr phone and accepts protected history', async () => {
    const initial = {
      accountHolderName: 'Synthetic Receiver',
      accountReferenceMasked: '***3456',
      activeFrom: '2026-10-18T15:00:00.000Z',
      protectedReference: true,
      providerCode: 'cbe_birr',
      providerDisplayName: 'CBE Birr',
      receiverRevisionId: '33333333-3333-4333-8333-333333333333',
      receiverStatus: 'active',
      revision: 1,
      rotationReason: 'initial_configuration',
    };
    const upgraded = {
      ...initial,
      activeFrom: '2026-10-18T16:00:00.000Z',
      receiverRevisionId: '11111111-1111-4111-8111-111111111111',
      revision: 2,
      rotationReason: 'protection_upgrade',
    };
    let history: Array<typeof initial & { retiredAt?: string }> = [initial];
    let requests = 0;
    let savedRequest: Record<string, unknown> | undefined;
    let activeTest = false;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (!activeTest) return undefined;
        if (url === '/v1/owner/receiver-accounts') return response(200, { receivers: history });
        if (url === '/v1/owner/cbe-birr-receiver-v2/protection-upgrade') {
          requests += 1;
          savedRequest = JSON.parse(String(init.body)) as Record<string, unknown>;
          history = [
            { ...initial, receiverStatus: 'inactive', retiredAt: upgraded.activeFrom },
            upgraded,
          ];
          return response(201, {
            receiver: {
              accountReferenceMasked: upgraded.accountReferenceMasked,
              activeFrom: upgraded.activeFrom,
              lookupProtected: true,
              receiverRevisionId: upgraded.receiverRevisionId,
              receiverStatus: upgraded.receiverStatus,
              revision: upgraded.revision,
              rotationReason: upgraded.rotationReason,
            },
          });
        }
        return undefined;
      },
    });
    await browser.signIn();
    browser.evaluate("kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true;");
    activeTest = true;
    await browser.call('loadReceivers');
    expect(browser.element('#cbe-upgrade-submit').disabled).toBe(false);

    browser.evaluate('kemerbetSecurityRecoveryRequired = true;');
    await browser.call('applyKemerbetQuarantineMutationBoundary');
    expect(browser.element('#cbe-upgrade-submit').disabled).toBe(true);
    browser.element('#cbe-upgrade-phone').value = '251000003456';
    browser.element('#cbe-upgrade-confirmation').checked = true;
    await browser.call('upgradeCbeBirrReceiverProtection');
    expect(requests).toBe(0);
    browser.evaluate('kemerbetSecurityRecoveryRequired = false;');
    await browser.call('applyKemerbetQuarantineMutationBoundary');
    expect(browser.element('#cbe-upgrade-submit').disabled).toBe(false);

    browser.element('#cbe-upgrade-phone').value = '251000007777';
    browser.element('#cbe-upgrade-confirmation').checked = true;
    await browser.call('upgradeCbeBirrReceiverProtection');
    expect(requests).toBe(0);

    browser.element('#cbe-upgrade-phone').value = '251000003456';
    await browser.call('upgradeCbeBirrReceiverProtection');
    expect(requests).toBe(1);
    expect(savedRequest).toMatchObject({
      accountHolderName: 'Synthetic Receiver',
      accountReference: '251000003456',
      confirmation: 'owner_confirmed_cbe_birr_same_receiver_protection_upgrade',
      expectedVersion: 2,
      requestId: upgraded.receiverRevisionId,
    });
    expect(browser.element('#cbe-upgrade-phone').value).toBe('');
    expect(browser.element('#cbe-upgrade-submit').disabled).toBe(true);
    expect(browser.element('#receiver-list').children).toHaveLength(2);
    expect(browser.element('#cbe-upgrade-status').textContent).toContain('revision 2 was saved');
    expect(browser.element('#cbe-upgrade-status').textContent).not.toContain('251000003456');
  });

  it.each([201, 503])(
    'keeps receiver save feedback beside the form after a %s response and refreshes without a second mutation',
    async (saveStatus) => {
      const receiver = {
        accountHolderName: 'FetanAgent Receiver',
        accountReferenceMasked: '***3456',
        activeFrom: '2026-09-08T00:00:00.000Z',
        protectedReference: true,
        providerCode: 'telebirr',
        providerDisplayName: 'TeleBirr',
        receiverRevisionId: '33333333-3333-4333-8333-333333333333',
        receiverStatus: 'active',
        revision: 1,
        rotationReason: 'initial_configuration',
      };
      let activeTest = false;
      let mutations = 0;
      let reads = 0;
      const browser = ownerBrowserHarness(503, {
        confirm: true,
        fetchOverride: (url) => {
          if (!activeTest) return undefined;
          if (url === '/v1/owner/receiver-accounts/rotate') {
            mutations += 1;
            return response(
              saveStatus,
              saveStatus === 201 ? { receiver } : { error: 'unavailable' },
            );
          }
          if (url === '/v1/owner/receiver-accounts') {
            reads += 1;
            return response(200, { receivers: reads === 1 ? [] : [receiver] });
          }
          return undefined;
        },
      });
      await browser.signIn();
      browser.evaluate(
        "kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true;",
      );
      activeTest = true;
      await browser.call('loadReceivers');
      browser.element('#receiver-holder-name').value = 'FetanAgent Receiver';
      browser.element('#receiver-account-reference').value = '0000003456';
      browser.element('#receiver-provider').value = 'telebirr';
      browser.element('#receiver-rotation-reason').value = 'initial_configuration';
      browser.element('#receiver-confirmation').checked = true;
      await browser.call('rotateReceiver');
      const feedback = browser.element('#receiver-feedback');
      expect(feedback.hidden).toBe(false);
      expect(feedback.textContent).toContain(
        saveStatus === 201
          ? 'TeleBirr receiver revision 1 is active.'
          : 'It may already have been applied.',
      );
      expect(feedback.textContent).not.toContain('0000003456');
      expect(feedback.textContent).not.toContain('FetanAgent Receiver');
      expect(browser.element('#receiver-account-reference').value).toBe('');
      expect(browser.element('#receiver-list').children).toHaveLength(1);
      expect(mutations).toBe(1);
      expect(reads).toBe(2);
      const savedFeedback = feedback.textContent;
      await browser.call('setNotice', 'A different section updated its status.');
      expect(feedback.textContent).toBe(savedFeedback);
      await browser.call('clearReceivers');
      expect(feedback.textContent).toBe('');
      expect(feedback.hidden).toBe(true);
    },
  );

  it('requires a fresh receiver-history load before saving a change', async () => {
    let mutations = 0;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/receiver-accounts/rotate') mutations += 1;
        return undefined;
      },
    });
    await browser.signIn();
    browser.evaluate("kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true;");
    browser.element('#receiver-provider').value = 'telebirr';
    browser.element('#receiver-holder-name').value = 'FetanAgent Receiver';
    browser.element('#receiver-account-reference').value = '0000003456';
    browser.element('#receiver-confirmation').checked = true;
    await browser.call('rotateReceiver');
    expect(mutations).toBe(0);
    expect(browser.element('#receiver-feedback').textContent).toContain(
      'Refresh receiving-account history before saving a change.',
    );
  });

  it('accepts only the two retired, unprotected legacy receiver masks in browser history', async () => {
    const browser = ownerBrowserHarness(503);
    const retiredLegacyReceiver = {
      accountHolderName: 'FetanAgent Receiver',
      accountReferenceMasked: '****4567',
      activeFrom: '2026-08-19T00:00:00.000Z',
      protectedReference: false,
      providerCode: 'cbe_birr',
      providerDisplayName: 'CBE Birr',
      receiverRevisionId: '33333333-3333-4333-8333-333333333333',
      receiverStatus: 'inactive',
      retiredAt: '2026-08-22T00:00:00.000Z',
      revision: 1,
    };

    await expect(browser.call('validReceiver', retiredLegacyReceiver)).resolves.toMatchObject({
      accountReferenceMasked: '****4567',
      protectedReference: false,
      receiverStatus: 'inactive',
    });
    await expect(
      browser.call('validReceiver', {
        ...retiredLegacyReceiver,
        accountReferenceMasked: '****TEST',
      }),
    ).resolves.toMatchObject({ accountReferenceMasked: '****TEST' });

    for (const invalid of [
      { ...retiredLegacyReceiver, receiverStatus: 'active', retiredAt: undefined },
      {
        ...retiredLegacyReceiver,
        protectedReference: true,
        rotationReason: 'initial_configuration',
      },
      { ...retiredLegacyReceiver, accountReferenceMasked: '****DEMO' },
    ]) {
      await expect(browser.call('validReceiver', invalid)).resolves.toBeUndefined();
    }
  });

  it('shows one canonical Windows package while persisting only its idempotency key', async () => {
    const expiresAt = '2099-09-04T12:10:00.000Z';
    const receipt = companionPairingReceipt(expiresAt);
    let pairingPosts = 0;
    let activeTest = false;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      fetchOverride: (url, init) => {
        if (!activeTest || url !== '/v1/owner/companion-device-pairing') return undefined;
        pairingPosts += 1;
        expect(init.method).toBe('POST');
        expect(init.headers).toMatchObject({
          'x-fetanagent-owner-csrf': 'owner-companion-device-pairing-v1',
          'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
        });
        expect(String(init.body)).not.toContain('amount');
        expect(String(init.body)).not.toContain('player');
        return response(201, receipt);
      },
    });
    await browser.signIn();
    activeTest = true;
    const confirmation = browser.element('#companion-device-pairing-confirmation');
    confirmation.checked = true;
    await confirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#companion-device-pairing-button').disabled).toBe(false);

    const submit = browser.element('#companion-device-pairing-form').listeners.get('submit');
    if (!submit) throw new Error('Companion-pairing submit listener was not installed.');
    await submit({ preventDefault() {} });

    expect(pairingPosts).toBe(1);
    expect(browser.element('#companion-device-pairing-receipt').hidden).toBe(false);
    expect(browser.element('#companion-device-pairing-package').textContent).toBe(
      receipt.pairingPackage,
    );
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.companion-device-pairing-request.v1'),
    ).toBe('11111111-1111-4111-8111-111111111111');
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toContain(
      receipt.pairingPackage,
    );
  });

  it('requires no-money profile setup before showing exact-five lookup readiness', async () => {
    const profile = kemerbetAgentProfile();
    let profilePrepared = false;
    let profileRetired = false;
    let profilePosts = 0;
    let lookupPosts = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      fetchOverride: (url, init) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, {
            profiles: profilePrepared
              ? [
                  profileRetired
                    ? {
                        ...profile,
                        profileStatus: 'inactive',
                        retiredAt: '2026-09-10T09:00:00.000Z',
                      }
                    : profile,
                ]
              : [],
          });
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') {
          profilePosts += 1;
          profilePrepared = true;
          expect(init.method).toBe('POST');
          expect(init.headers).toMatchObject({
            'x-fetanagent-owner-csrf': 'owner-kemerbet-agent-profile-v1',
            'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
          });
          expect(JSON.parse(String(init.body))).toEqual({
            configurationReason: 'initial_configuration',
            confirmation: 'owner_confirmed_kemerbet_agent_profile',
            requestId: '11111111-1111-4111-8111-111111111111',
          });
          expect(String(init.body)).not.toMatch(/password|cookie|otp|session|player|amount/iu);
          return response(201, { profile });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-session') {
          return response(200, { session: ordinaryKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup') {
          lookupPosts += 1;
          return response(503, { error: 'unexpected_test_lookup' });
        }
        return undefined;
      },
    });
    await browser.signIn();

    expect(browser.element('#kemerbet-agent-profile-status').textContent).toBe(
      'Profile setup is required before any signed exact-five lookup can be issued.',
    );
    expect(browser.element('#companion-lookup-status').textContent).toBe(
      'Profile setup is required. Prepare the no-money KemerBet lookup profile before issuing an exact-five assignment.',
    );
    const lookupConfirmation = browser.element('#companion-lookup-confirmation');
    lookupConfirmation.checked = true;
    await lookupConfirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#companion-lookup-button').disabled).toBe(true);
    await browser.call('issueCompanionLookup');
    expect(lookupPosts).toBe(0);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.companion-exact-five-lookup-request.v1'),
    ).toBeNull();

    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    const profileSubmit = browser.element('#kemerbet-agent-profile-form').listeners.get('submit');
    if (!profileSubmit) throw new Error('KemerBet profile submit listener was not installed.');
    await profileSubmit({ preventDefault() {} });

    expect(profilePosts).toBe(1);
    expect(browser.element('#kemerbet-agent-profile-status').textContent).toBe(
      'One active no-money lookup profile is prepared. Exact-five readiness can now be checked.',
    );
    expect(browser.element('#companion-lookup-status').textContent).toBe(
      'Profile and signer prerequisites are present; the server will recheck all no-money readiness gates when you confirm.',
    );
    expect(lookupConfirmation.checked).toBe(false);
    expect(browser.element('#companion-lookup-button').disabled).toBe(true);
    lookupConfirmation.checked = true;
    await lookupConfirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#companion-lookup-button').disabled).toBe(false);

    profileRetired = true;
    await browser.call('loadKemerbetAgentProfiles');
    expect(browser.element('#companion-lookup-status').textContent).toContain(
      'Profile setup is required',
    );
    expect(browser.element('#companion-lookup-button').disabled).toBe(true);
  });

  it('reconciles an uncertain profile response with the exact original request and reason', async () => {
    const requestId = '88888888-8888-4888-8888-888888888888';
    const profile = kemerbetAgentProfile();
    const postedRequests: Array<
      Readonly<{ configurationReason: string; confirmation: string; requestId: string }>
    > = [];
    let profileActive = false;
    let profilePosts = 0;
    let randomUUIDCalls = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      randomUUID: () => {
        randomUUIDCalls += 1;
        return requestId;
      },
      fetchOverride: (url, init) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: profileActive ? [profile] : [] });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-session') {
          return response(200, {
            session: {
              active: false,
              loginRequired: false,
              phase: 'idle',
              signedIn: false,
              transferDisabled: true,
            },
          });
        }
        if (url !== '/v1/owner/kemerbet-agent-profiles/prepare') return undefined;
        profilePosts += 1;
        const posted = JSON.parse(String(init.body)) as {
          configurationReason: string;
          confirmation: string;
          requestId: string;
        };
        postedRequests.push(posted);
        expect(init.headers).toMatchObject({ 'x-idempotency-key': requestId });
        profileActive = true;
        return profilePosts === 1
          ? response(503, { error: 'owner_control_unavailable' })
          : response(201, { profile });
      },
    });
    await browser.signIn();

    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profilePosts).toBe(1);
    expect(randomUUIDCalls).toBe(1);
    expect(browser.element('#notice').textContent).toContain(
      'exact request ID and original reason are retained',
    );
    expect(
      JSON.parse(
        browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
      ),
    ).toEqual({ configurationReason: 'initial_configuration', requestId });

    await browser.call('loadKemerbetAgentProfiles');
    browser.element('#kemerbet-agent-profile-form').elements.configurationReason!.value =
      'agent_rotation';
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profilePosts).toBe(2);
    expect(randomUUIDCalls).toBe(1);
    expect(postedRequests).toEqual([
      {
        configurationReason: 'initial_configuration',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId,
      },
      {
        configurationReason: 'initial_configuration',
        confirmation: 'owner_confirmed_kemerbet_agent_profile',
        requestId,
      },
    ]);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1'),
    ).toBeNull();
  });

  it('clears a pending ordinary profile request when security recovery becomes authoritative', async () => {
    const requestId = '88888888-8888-4888-8888-888888888888';
    let profilePosts = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          return response(200, {
            session: {
              active: false,
              loginRequired: false,
              phase: 'idle',
              signedIn: false,
              transferDisabled: true,
            },
          });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') profilePosts += 1;
        return undefined;
      },
    });
    await browser.signIn();
    browser.sessionStorage.setItem(
      'fetanagent.owner.kemerbet-agent-profile-request.v1',
      JSON.stringify({ configurationReason: 'agent_rotation', requestId }),
    );
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;

    await browser.call('renderKemerbetSession', {
      active: false,
      loginRequired: false,
      phase: 'idle',
      quarantine: {
        reasonCode: 'profile_integrity_unverified',
        recoveryRequired: true,
      },
      signedIn: false,
      transferDisabled: true,
    });

    expect(profilePosts).toBe(0);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1'),
    ).toBeNull();
    expect(browser.element('#kemerbet-agent-profile-confirmation').checked).toBe(false);
    expect(
      browser.element('#kemerbet-agent-profile-form').elements.configurationReason!.value,
    ).toBe('security_recovery');
    expect(browser.element('#notice').textContent).toContain(
      'no longer matches the authoritative security-recovery lane',
    );
    expect(browser.element('#notice').textContent).toContain(
      'No request was sent and no money moved.',
    );
  });

  it.each([
    {
      expectedNotice: 'no longer matches the authoritative ordinary profile lane',
      label: 'ordinary lifecycle',
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        signedIn: false,
        transferDisabled: true,
      },
    },
    {
      expectedNotice: 'no longer matches the advanced recovery lifecycle',
      label: 'advanced recovery lifecycle',
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'security_recovery_cohort_required',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    },
  ])(
    'clears a pending security-recovery profile request in the $label',
    async ({ expectedNotice, session }) => {
      const requestId = '88888888-8888-4888-8888-888888888888';
      let profilePosts = 0;
      const browser = ownerBrowserHarness(503, {
        companionDevicePairingConfigured: true,
        fetchOverride: (url) => {
          if (url === '/v1/owner/kemerbet-agent-profiles') {
            return response(200, { profiles: [kemerbetAgentProfile()] });
          }
          if (url === '/v1/owner/kemerbet-session') {
            return response(200, {
              session: {
                active: false,
                loginRequired: false,
                phase: 'idle',
                signedIn: false,
                transferDisabled: true,
              },
            });
          }
          if (url === '/v1/owner/companion-exact-five-lookup/status') {
            return response(200, { lookup: null });
          }
          if (url === '/v1/owner/kemerbet-agent-profiles/prepare') profilePosts += 1;
          return undefined;
        },
      });
      await browser.signIn();
      browser.sessionStorage.setItem(
        'fetanagent.owner.kemerbet-agent-profile-request.v1',
        JSON.stringify({ configurationReason: 'security_recovery', requestId }),
      );
      browser.element('#kemerbet-agent-profile-confirmation').checked = true;

      await browser.call('renderKemerbetSession', session);

      expect(profilePosts).toBe(0);
      expect(
        browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1'),
      ).toBeNull();
      expect(browser.element('#kemerbet-agent-profile-confirmation').checked).toBe(false);
      expect(browser.element('#notice').textContent).toContain(expectedNotice);
      expect(browser.element('#notice').textContent).toContain(
        'No request was sent and no money moved.',
      );
    },
  );

  it.each([
    {
      currentSession: ordinaryKemerbetSession(),
      expectedReason: 'agent_rotation',
      label: 'late recovery after newer ordinary',
      staleSession: recoveryRequiredKemerbetSession(),
    },
    {
      currentSession: recoveryRequiredKemerbetSession(),
      expectedReason: 'security_recovery',
      label: 'late ordinary after newer recovery',
      staleSession: ordinaryKemerbetSession(),
    },
  ])(
    'keeps the exact compatible pending profile request across $label lifecycle responses',
    async ({ currentSession, expectedReason, staleSession }) => {
      const originalRequestId = '88888888-8888-4888-8888-888888888888';
      const generatedRequestId = '99999999-9999-4999-8999-999999999999';
      const staleLifecycle = deferred<ReturnType<typeof response>>();
      const postedRequests: Array<
        Readonly<{
          configurationReason: string;
          idempotencyKey: unknown;
          requestId: string;
        }>
      > = [];
      let profilePosts = 0;
      let raceLifecycleGets = 0;
      let raceStarted = false;
      let randomUUIDCalls = 0;
      const browser = ownerBrowserHarness(503, {
        companionDevicePairingConfigured: true,
        confirm: true,
        randomUUID: () => {
          randomUUIDCalls += 1;
          return generatedRequestId;
        },
        fetchOverride: (url, init) => {
          if (url === '/v1/owner/kemerbet-agent-profiles') {
            return response(200, { profiles: [kemerbetAgentProfile()] });
          }
          if (url === '/v1/owner/companion-exact-five-lookup/status') {
            return response(200, { lookup: null });
          }
          if (url === '/v1/owner/kemerbet-session') {
            if (!raceStarted) return response(200, { session: ordinaryKemerbetSession() });
            raceLifecycleGets += 1;
            return raceLifecycleGets === 1
              ? staleLifecycle.promise
              : response(200, { session: currentSession });
          }
          if (url === '/v1/owner/kemerbet-agent-profiles/prepare') {
            profilePosts += 1;
            const body = JSON.parse(String(init.body)) as {
              configurationReason: string;
              requestId: string;
            };
            postedRequests.push({
              configurationReason: body.configurationReason,
              idempotencyKey: (init.headers as Record<string, unknown>)['x-idempotency-key'],
              requestId: body.requestId,
            });
            return response(503, { error: 'owner_control_unavailable' });
          }
          return undefined;
        },
      });
      await browser.signIn();
      browser.sessionStorage.setItem(
        'fetanagent.owner.kemerbet-agent-profile-request.v1',
        JSON.stringify({ configurationReason: expectedReason, requestId: originalRequestId }),
      );

      raceStarted = true;
      const staleLoad = browser.call('loadKemerbetSession');
      await vi.waitFor(() => expect(raceLifecycleGets).toBe(1));
      await browser.call('loadKemerbetSession');
      staleLifecycle.resolve(response(200, { session: staleSession }));
      await staleLoad;

      expect(
        JSON.parse(
          browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
        ),
      ).toEqual({ configurationReason: expectedReason, requestId: originalRequestId });
      expect(
        browser.element('#kemerbet-agent-profile-form').elements.configurationReason!.value,
      ).toBe(expectedReason);
      expect(browser.element('#notice').textContent).not.toContain('was cleared from this tab');
      expect(profilePosts).toBe(0);
      expect(randomUUIDCalls).toBe(0);

      browser.element('#kemerbet-agent-profile-confirmation').checked = true;
      await browser.call('prepareKemerbetAgentProfile');

      expect(profilePosts).toBe(1);
      expect(randomUUIDCalls).toBe(0);
      expect(postedRequests).toEqual([
        {
          configurationReason: expectedReason,
          idempotencyKey: originalRequestId,
          requestId: originalRequestId,
        },
      ]);
      expect(
        JSON.parse(
          browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
        ),
      ).toEqual({ configurationReason: expectedReason, requestId: originalRequestId });
    },
  );

  it('ignores a stale lifecycle failure after a newer successful observation', async () => {
    const staleLifecycle = deferred<ReturnType<typeof response>>();
    let raceLifecycleGets = 0;
    let raceStarted = false;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-session') {
          if (!raceStarted) return response(200, { session: ordinaryKemerbetSession() });
          raceLifecycleGets += 1;
          return raceLifecycleGets === 1
            ? staleLifecycle.promise
            : response(200, { session: ordinaryKemerbetSession() });
        }
        return undefined;
      },
    });
    await browser.signIn();

    raceStarted = true;
    const staleLoad = browser.call('loadKemerbetSession');
    await vi.waitFor(() => expect(raceLifecycleGets).toBe(1));
    await browser.call('loadKemerbetSession');
    const currentStatus = browser.element('#kemerbet-session-status').textContent;
    const currentNotice = browser.element('#notice').textContent;
    staleLifecycle.resolve(response(503, { error: 'owner_control_unavailable' }));
    await staleLoad;

    expect(browser.element('#kemerbet-session-status').textContent).toBe(currentStatus);
    expect(browser.element('#notice').textContent).toBe(currentNotice);
    expect(
      browser.evaluate(
        '({ failures: kemerbetSessionPollFailures, laneKnown: kemerbetRecoveryLaneKnown, ' +
          'reconnect: kemerbetSessionReconnectNeeded })',
      ),
    ).toEqual({ failures: 0, laneKnown: true, reconnect: false });
  });

  it('retains an ordinary pending profile request across a late generic recovery conflict until a guarded snapshot', async () => {
    const originalRequestId = '88888888-8888-4888-8888-888888888888';
    const generatedRequestId = '99999999-9999-4999-8999-999999999999';
    const staleConflict = deferred<ReturnType<typeof response>>();
    const postedRequests: Array<
      Readonly<{ configurationReason: string; idempotencyKey: unknown; requestId: string }>
    > = [];
    let conflictRequests = 0;
    let profilePosts = 0;
    let randomUUIDCalls = 0;
    let sessionGets = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      randomUUID: () => {
        randomUUIDCalls += 1;
        return generatedRequestId;
      },
      fetchOverride: (url, init) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          sessionGets += 1;
          return response(200, { session: ordinaryKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/test-stale-recovery-conflict') {
          conflictRequests += 1;
          return staleConflict.promise;
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') {
          profilePosts += 1;
          const body = JSON.parse(String(init.body)) as {
            configurationReason: string;
            requestId: string;
          };
          postedRequests.push({
            configurationReason: body.configurationReason,
            idempotencyKey: (init.headers as Record<string, unknown>)['x-idempotency-key'],
            requestId: body.requestId,
          });
          return response(503, { error: 'owner_control_unavailable' });
        }
        return undefined;
      },
    });
    await browser.signIn();

    const lateConflict = browser.call<Readonly<{ status: number }>>(
      'ownerRequest',
      '/v1/owner/test-stale-recovery-conflict',
      { method: 'POST', headers: {} },
    );
    await vi.waitFor(() => expect(conflictRequests).toBe(1));
    await browser.call('loadKemerbetSession');
    browser.sessionStorage.setItem(
      'fetanagent.owner.kemerbet-agent-profile-request.v1',
      JSON.stringify({ configurationReason: 'agent_rotation', requestId: originalRequestId }),
    );
    browser.evaluate(
      'kemerbetSecurityRecoveryCohortRequired = true; ' +
        'kemerbetSecurityRecoveryInProgress = true; ' +
        'kemerbetSecurityRecoverySessionAllowed = true;',
    );

    staleConflict.resolve(response(409, { error: 'kemerbet_security_recovery_required' }));
    await expect(lateConflict).resolves.toMatchObject({ status: 409 });

    expect(
      JSON.parse(
        browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
      ),
    ).toEqual({ configurationReason: 'agent_rotation', requestId: originalRequestId });
    expect(browser.element('#kemerbet-agent-profile-submit').disabled).toBe(true);
    expect(browser.element('#kemerbet-agent-profile-status').textContent).toBe(
      'The authoritative KemerBet recovery lifecycle is being refreshed. Profile actions remain disabled until reconciliation completes.',
    );
    expect(browser.element('#notice').textContent).not.toContain('was cleared from this tab');
    expect(
      browser.evaluate(
        '({ cohortRequired: kemerbetSecurityRecoveryCohortRequired, ' +
          'inProgress: kemerbetSecurityRecoveryInProgress, ' +
          'laneKnown: kemerbetRecoveryLaneKnown, reconnect: kemerbetSessionReconnectNeeded, ' +
          'recoveryRequired: kemerbetSecurityRecoveryRequired, ' +
          'sessionAllowed: kemerbetSecurityRecoverySessionAllowed })',
      ),
    ).toEqual({
      cohortRequired: false,
      inProgress: false,
      laneKnown: false,
      reconnect: true,
      recoveryRequired: true,
      sessionAllowed: false,
    });
    expect(browser.element('#kemerbet-readiness-cohort-button').disabled).toBe(true);
    expect(browser.element('#kemerbet-session-start-button').disabled).toBe(true);
    expect(profilePosts).toBe(0);
    expect(randomUUIDCalls).toBe(0);

    expect(sessionGets).toBe(2);
    browser.expireLatestTimer(15_000);
    await vi.waitFor(() => expect(sessionGets).toBe(3));
    await vi.waitFor(() => expect(browser.evaluate('kemerbetRecoveryLaneKnown')).toBe(true));
    expect(
      browser.element('#kemerbet-agent-profile-form').elements.configurationReason!.value,
    ).toBe('agent_rotation');
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profilePosts).toBe(1);
    expect(randomUUIDCalls).toBe(0);
    expect(postedRequests).toEqual([
      {
        configurationReason: 'agent_rotation',
        idempotencyKey: originalRequestId,
        requestId: originalRequestId,
      },
    ]);
  });

  it('keeps profile preparation and exact-five issuance fail-closed when profile history is unavailable', async () => {
    let profilePosts = 0;
    let lookupPosts = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') {
          profilePosts += 1;
        }
        if (url === '/v1/owner/companion-exact-five-lookup') lookupPosts += 1;
        return undefined;
      },
    });
    await browser.signIn();

    expect(browser.element('#kemerbet-agent-profile-status').textContent).toContain(
      'readiness is unavailable',
    );
    expect(browser.element('#companion-lookup-status').textContent).toContain(
      'readiness is unavailable',
    );
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    browser.element('#companion-lookup-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');
    await browser.call('issueCompanionLookup');

    expect(profilePosts).toBe(0);
    expect(lookupPosts).toBe(0);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.companion-exact-five-lookup-request.v1'),
    ).toBeNull();
    expect(browser.element('#kemerbet-agent-profile-submit').disabled).toBe(true);
    expect(browser.element('#companion-lookup-button').disabled).toBe(true);
  });

  it('keeps profile mutation fail-closed while the active-profile recovery lifecycle is unavailable', async () => {
    let profilePosts = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') profilePosts += 1;
        return undefined;
      },
    });
    await browser.signIn();

    expect(browser.element('#kemerbet-session-status').textContent).toBe(
      'Private sign-in status is temporarily unavailable. Reconnecting…',
    );
    expect(browser.element('#kemerbet-agent-profile-submit').disabled).toBe(true);
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profilePosts).toBe(0);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1'),
    ).toBeNull();
  });

  it('does not let a signed-out profile refresh poison the next authenticated profile load', async () => {
    let profileGets = 0;
    let sessionGets = 0;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          profileGets += 1;
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          sessionGets += 1;
          return response(200, { session: ordinaryKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        return undefined;
      },
    });
    await browser.call('signOut', 'Signed out for the profile-refresh test.');

    expect(browser.element('#kemerbet-agent-refresh-button').disabled).toBe(true);
    await browser.call('loadKemerbetAgentProfiles');
    expect(profileGets).toBe(0);
    expect(browser.evaluate('activeKemerbetAgentProfileLoadId')).toBeUndefined();

    await browser.signIn();

    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);
    expect(browser.evaluate('activeKemerbetAgentProfileLoadId')).toBeUndefined();
    expect(browser.evaluate('kemerbetRecoveryLaneKnown')).toBe(true);
    expect(browser.element('#kemerbet-agent-refresh-button').disabled).toBe(false);
  });

  it.each([
    ['unavailable', response(503, { error: 'owner_control_unavailable' })],
    ['malformed', response(200, { lookup: {} })],
  ])(
    'keeps exact-five issuance fail-closed when assignment status is %s',
    async (_label, lookupStatusResponse) => {
      let lookupPosts = 0;
      const browser = ownerBrowserHarness(503, {
        companionDevicePairingConfigured: true,
        confirm: true,
        fetchOverride: (url) => {
          if (url === '/v1/owner/kemerbet-agent-profiles') {
            return response(200, { profiles: [kemerbetAgentProfile()] });
          }
          if (url === '/v1/owner/kemerbet-session') {
            return response(200, {
              session: {
                active: false,
                loginRequired: false,
                phase: 'idle',
                signedIn: false,
                transferDisabled: true,
              },
            });
          }
          if (url === '/v1/owner/companion-exact-five-lookup/status') {
            return lookupStatusResponse;
          }
          if (url === '/v1/owner/companion-exact-five-lookup') lookupPosts += 1;
          return undefined;
        },
      });
      await browser.signIn();

      expect(browser.element('#companion-lookup-status').textContent).toBe(
        'Signed lookup status is unavailable. Refresh before issuing an exact-five assignment.',
      );
      const confirmation = browser.element('#companion-lookup-confirmation');
      confirmation.checked = true;
      await confirmation.listeners.get('change')?.({ preventDefault() {} });
      expect(browser.element('#companion-lookup-button').disabled).toBe(true);
      await browser.call('issueCompanionLookup');

      expect(lookupPosts).toBe(0);
      expect(
        browser.sessionStorage.getItem('fetanagent.owner.companion-exact-five-lookup-request.v1'),
      ).toBeNull();
    },
  );

  it('issues one exact-five read-only command and renders only redacted terminal counts', async () => {
    const pending = companionLookupReceipt();
    const { alreadyIssued: _alreadyIssued, ...terminal } =
      companionLookupReceipt('review_required');
    let activeTest = false;
    let lookupPosts = 0;
    const browser = ownerBrowserHarness(503, {
      companionDevicePairingConfigured: true,
      confirm: true,
      fetchOverride: (url, init) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status' && !activeTest) {
          return response(200, { lookup: null });
        }
        if (!activeTest) return undefined;
        if (url === '/v1/owner/companion-exact-five-lookup') {
          lookupPosts += 1;
          expect(init.method).toBe('POST');
          expect(init.headers).toMatchObject({
            'x-fetanagent-owner-csrf': 'owner-companion-exact-five-lookup-v1',
            'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
          });
          expect(JSON.parse(String(init.body))).toEqual({
            confirmation: 'owner_confirmed_exact_five_find_only_no_money',
            requestId: '11111111-1111-4111-8111-111111111111',
          });
          expect(String(init.body)).not.toMatch(/playerIds|amount|notes|transfer/i);
          return response(201, pending);
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: terminal });
        }
        return undefined;
      },
    });
    await browser.signIn();
    expect(browser.element('#companion-lookup-status').textContent).toBe(
      'Profile and signer prerequisites are present; the server will recheck all no-money readiness gates when you confirm.',
    );
    activeTest = true;
    const confirmation = browser.element('#companion-lookup-confirmation');
    confirmation.checked = true;
    await confirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#companion-lookup-button').disabled).toBe(false);

    const submit = browser.element('#companion-lookup-form').listeners.get('submit');
    if (!submit) throw new Error('Companion lookup submit listener was not installed.');
    await submit({ preventDefault() {} });
    expect(lookupPosts).toBe(1);
    expect(browser.element('#companion-lookup-status').textContent).toBe(
      'Signed assignment is waiting for the paired companion.',
    );
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.companion-exact-five-lookup-request.v1'),
    ).toBeNull();

    await browser.call('loadCompanionLookupStatus');
    expect(browser.element('#companion-lookup-status').textContent).toBe(
      'The signed lookup finished and requires review.',
    );
    expect(browser.element('#companion-lookup-result').hidden).toBe(false);
    expect(JSON.stringify(terminal)).not.toContain('playerIds');
  });

  it('enables the quarantined dry-run pilot only for a fresh completed five-for-five lookup', async () => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();
    browser.evaluate(
      'kemerbetRecoveryLaneKnown = true; kemerbetSecurityRecoveryRequired = true; ' +
        'currentPilot = undefined;',
    );
    const players = Array.from({ length: 5 }, (_, index) => ({
      decision: 'eligible',
      playerId: `PLAYER-${index + 1}`,
      playerStatus: 'active',
      validationStatus: 'valid',
    }));

    await browser.call('renderPilotCandidates', players);
    let labels = browser.element('#pilot-candidate-list').children as FakeElement[];
    expect(labels).toHaveLength(5);
    expect(labels.every((label) => (label.children[0] as FakeElement).disabled)).toBe(true);
    expect(browser.element('#pilot-prepare-button').disabled).toBe(true);

    await browser.call('renderCompanionLookup', {
      ...companionLookupReceipt('completed'),
      completedAt: new Date().toISOString(),
    });
    labels = browser.element('#pilot-candidate-list').children as FakeElement[];
    const checkboxes = labels.map((label) => label.children[0] as FakeElement);
    expect(checkboxes.every((checkbox) => !checkbox.disabled)).toBe(true);
    for (const checkbox of checkboxes) {
      checkbox.checked = true;
      await checkbox.listeners.get('change')?.({ preventDefault() {} });
    }
    browser.element('#pilot-confirmation').checked = true;
    await browser.element('#pilot-confirmation').listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#pilot-prepare-button').disabled).toBe(false);

    await browser.call('renderCompanionLookup', {
      ...companionLookupReceipt('completed'),
      completedAt: new Date(Date.now() - 15 * 60 * 1_000 - 1).toISOString(),
    });
    labels = browser.element('#pilot-candidate-list').children as FakeElement[];
    expect(labels.every((label) => (label.children[0] as FakeElement).disabled)).toBe(true);
    expect(browser.element('#pilot-prepare-button').disabled).toBe(true);
  });

  it('shows one canonical Android package while persisting only its idempotency key', async () => {
    const expiresAt = '2099-09-04T12:10:00.000Z';
    const receipt = pairingReceipt(expiresAt);
    let pairingPosts = 0;
    let activeTest = false;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      devicePairingConfigured: true,
      fetchOverride: (url, init) => {
        if (!activeTest || url !== '/v1/owner/telebirr-device-pairing') return undefined;
        pairingPosts += 1;
        expect(init.method).toBe('POST');
        expect(init.headers).toMatchObject({
          'x-fetanagent-owner-csrf': 'owner-telebirr-device-pairing-v1',
          'x-idempotency-key': '11111111-1111-4111-8111-111111111111',
        });
        return response(201, receipt);
      },
    });
    await browser.signIn();
    activeTest = true;
    await browser.call('renderPilotStatus', {
      expiresAt: '2099-09-04T14:00:00.000Z',
      financiallyActive: false,
      pilotRevisionId: '33333333-3333-4333-8333-333333333333',
      pilotStatus: 'armed',
      reservedAmountMinor: '0',
      reservedDepositCount: 0,
      switchMode: 'dry_run',
      withinActiveWindow: true,
    });
    const confirmation = browser.element('#telebirr-device-pairing-confirmation');
    confirmation.checked = true;
    await confirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(browser.element('#telebirr-device-pairing-button').disabled).toBe(false);

    const submit = browser.element('#telebirr-device-pairing-form').listeners.get('submit');
    if (!submit) throw new Error('Device-pairing submit listener was not installed.');
    await submit({ preventDefault() {} });

    expect(pairingPosts).toBe(1);
    expect(browser.element('#telebirr-device-pairing-receipt').hidden).toBe(false);
    expect(browser.element('#telebirr-device-pairing-package').textContent).toBe(
      receipt.pairingPackage,
    );
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.telebirr-device-pairing-request.v1'),
    ).toBe('11111111-1111-4111-8111-111111111111');
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toContain(
      receipt.pairingPackage,
    );
  });

  it('keeps the valid session when post-authentication dashboard hydration fails', async () => {
    const browser = ownerBrowserHarness(503);

    await browser.signIn();

    expect(browser.element('#login-panel').hidden).toBe(true);
    expect(browser.element('#owner-panel').hidden).toBe(false);
    expect(browser.element('#notice').textContent).toBe(
      'Owner authentication succeeded, but dashboard data is temporarily unavailable. ' +
        'Your session remains active; select Refresh to retry.',
    );
    expect(browser.element('#notice').textContent).not.toContain('Sign-in failed');
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toBeNull();
  });

  it.each([401, 403] as const)(
    'still clears the session when an authenticated Owner request returns %s',
    async (status) => {
      const browser = ownerBrowserHarness(status);

      await browser.signIn();

      expect(browser.element('#login-panel').hidden).toBe(false);
      expect(browser.element('#owner-panel').hidden).toBe(true);
      expect(browser.element('#notice').textContent).toBe(
        'Your session is unavailable or is not an active Owner.',
      );
      expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).toBeNull();
    },
  );

  it('keeps the valid Owner session when a KemerBet operation returns a domain conflict', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/test-kemerbet-domain-conflict'
          ? response(409, { error: 'kemerbet_session_rejected' })
          : undefined,
    });
    await browser.signIn();

    const result = await browser.call<Readonly<{ status: number }>>(
      'ownerRequest',
      '/v1/owner/test-kemerbet-domain-conflict',
      { method: 'POST', headers: {} },
    );

    expect(result.status).toBe(409);
    expect(browser.element('#login-panel').hidden).toBe(true);
    expect(browser.element('#owner-panel').hidden).toBe(false);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toBeNull();
  });

  it('bounds token refresh and preserves the valid idle session on timeout', async () => {
    let refreshSignal: AbortSignal | undefined;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (!url.endsWith('/auth/v1/token?grant_type=refresh_token')) return undefined;
        refreshSignal = init.signal;
        return new Promise(() => undefined);
      },
    });
    await browser.signIn();

    const refresh = browser.call('refreshOwnerSession');
    await Promise.resolve();
    await Promise.resolve();
    browser.expireLatestTimer(10_000);

    await expect(refresh).rejects.toThrow('owner_transport_timeout');
    expect(refreshSignal?.aborted).toBe(true);
    expect(browser.element('#login-panel').hidden).toBe(true);
    expect(browser.element('#owner-panel').hidden).toBe(false);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toBeNull();
  });

  it('preserves the valid idle session on a transient refresh network failure', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (!url.endsWith('/auth/v1/token?grant_type=refresh_token')) return undefined;
        throw new TypeError('simulated network disconnect');
      },
    });
    await browser.signIn();

    await expect(browser.call('refreshOwnerSession')).rejects.toThrow('owner_transport_network');
    expect(browser.element('#login-panel').hidden).toBe(true);
    expect(browser.element('#owner-panel').hidden).toBe(false);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toBeNull();
  });

  it('bounds Owner response-body parsing without signing out a valid session', async () => {
    let ownerSignal: AbortSignal | undefined;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (url !== '/v1/owner/test-hanging-body') return undefined;
        ownerSignal = init.signal;
        const value = {
          clone: () => value,
          headers: { get: (_name: string) => 'application/json' },
          json: () => new Promise(() => undefined),
          ok: true,
          status: 200,
        };
        return value;
      },
    });
    await browser.signIn();

    const result = await browser.call<Readonly<{ json(): Promise<unknown> }>>(
      'ownerRequest',
      '/v1/owner/test-hanging-body',
      { method: 'GET', headers: {} },
    );
    const parsing = result.json();
    await Promise.resolve();
    browser.expireLatestTimer(25_000);

    await expect(parsing).rejects.toThrow('owner_transport_timeout');
    expect(ownerSignal?.aborted).toBe(true);
    expect(browser.element('#login-panel').hidden).toBe(true);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).not.toBeNull();
  });

  it('signs out only after a confirmed refresh-token rejection', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.endsWith('/auth/v1/token?grant_type=refresh_token')
          ? response(400, { error: 'confirmed_test_rejection' })
          : undefined,
    });
    await browser.signIn();

    await expect(browser.call('refreshOwnerSession')).rejects.toThrow('signed_out');
    expect(browser.element('#login-panel').hidden).toBe(false);
    expect(browser.element('#owner-panel').hidden).toBe(true);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).toBeNull();
  });
});

describe('Owner browser idle session', () => {
  const loginAt = Date.parse('2026-11-01T00:00:00.000Z');

  it('keeps the page signed out when server session registration is unavailable', async () => {
    const browser = ownerBrowserHarness(503, {
      nowMs: loginAt,
      browserSessionOverride: () => response(503, { error: 'owner_control_unavailable' }),
    });
    await browser.signIn();
    expect(browser.element('#login-panel').hidden).toBe(false);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).toBeNull();
    expect(browser.element('#notice').textContent).toContain(
      'secure Owner session setup is temporarily unavailable',
    );
  });

  it('registers once, then renews only for a trusted Owner interaction', async () => {
    const browser = ownerBrowserHarness(503, { nowMs: loginAt });
    await browser.signIn();
    expect(
      browser.fetchCalls.filter(({ url }) => url === '/v1/owner/browser-session'),
    ).toHaveLength(1);
    const original = JSON.parse(
      browser.sessionStorage.getItem('fetanagent.owner.session.v2') ?? '{}',
    );
    browser.advanceTime(10 * 60 * 1_000);
    const pointerDown = browser.element('document').listeners.get('pointerdown');
    await pointerDown?.({ preventDefault() {}, isTrusted: false });
    expect(
      browser.fetchCalls.filter(({ url }) => url === '/v1/owner/browser-session'),
    ).toHaveLength(1);
    await pointerDown?.({ preventDefault() {}, isTrusted: true });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const activity = browser.fetchCalls.filter(({ url }) => url === '/v1/owner/browser-session');
    expect(activity).toHaveLength(2);
    expect(JSON.parse(String(activity[1]?.init.body))).toEqual({ action: 'touch' });
    const renewed = JSON.parse(
      browser.sessionStorage.getItem('fetanagent.owner.session.v2') ?? '{}',
    );
    expect(renewed.idleExpiresAt - original.idleExpiresAt).toBe(10 * 60 * 1_000);
    expect(renewed.absoluteExpiresAt).toBe(original.absoluteExpiresAt);
    await browser.call('loadSystemOverview');
    expect(
      browser.fetchCalls.filter(({ url }) => url === '/v1/owner/browser-session'),
    ).toHaveLength(2);
  });

  it('checks the existing server session after a same-tab reload without restarting it', async () => {
    const first = ownerBrowserHarness(503, { nowMs: loginAt });
    await first.signIn();
    const saved = first.sessionStorage.getItem('fetanagent.owner.session.v2');
    expect(saved).not.toBeNull();
    const deadlines = JSON.parse(saved!);
    const restored = ownerBrowserHarness(503, {
      nowMs: loginAt + 60_000,
      initialSessionStorage: { 'fetanagent.owner.session.v2': saved! },
      browserSessionOverride: () =>
        response(200, {
          session: {
            absoluteExpiresAt: new Date(deadlines.absoluteExpiresAt).toISOString(),
            idleExpiresAt: new Date(deadlines.idleExpiresAt).toISOString(),
          },
        }),
      fetchOverride: (url) =>
        url.endsWith('/auth/v1/token?grant_type=refresh_token')
          ? response(200, {
              access_token: 'header.payload.rotated-signature-with-safe-characters',
              expires_in: 3600,
              refresh_token: 'abcdefghijkl',
            })
          : undefined,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(restored.element('#owner-panel').hidden).toBe(false);
    const requests = restored.fetchCalls.filter(({ url }) => url === '/v1/owner/browser-session');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.init.method).toBe('GET');
    expect(
      JSON.parse(restored.sessionStorage.getItem('fetanagent.owner.session.v2') ?? '{}')
        .absoluteExpiresAt,
    ).toBe(deadlines.absoluteExpiresAt);
  });

  it('retries a temporarily unavailable reload check without repeatedly rotating the Auth token', async () => {
    const first = ownerBrowserHarness(503, { nowMs: loginAt });
    await first.signIn();
    const saved = first.sessionStorage.getItem('fetanagent.owner.session.v2')!;
    const deadlines = JSON.parse(saved);
    let checks = 0;
    const restored = ownerBrowserHarness(503, {
      nowMs: loginAt + 60_000,
      initialSessionStorage: { 'fetanagent.owner.session.v2': saved },
      fetchOverride: (url) =>
        url.endsWith('/auth/v1/token?grant_type=refresh_token')
          ? response(200, {
              access_token: 'header.payload.rotated-signature-with-safe-characters',
              expires_in: 3600,
              refresh_token: 'abcdefghijkl',
            })
          : undefined,
      browserSessionOverride: () => {
        checks += 1;
        return checks === 1
          ? response(503, { error: 'owner_control_unavailable' })
          : response(200, {
              session: {
                absoluteExpiresAt: new Date(deadlines.absoluteExpiresAt).toISOString(),
                idleExpiresAt: new Date(deadlines.idleExpiresAt).toISOString(),
              },
            });
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(restored.element('#login-panel').hidden).toBe(false);
    restored.expireLatestTimer(5 * 1_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(restored.element('#owner-panel').hidden).toBe(false);
    expect(checks).toBe(2);
    expect(
      restored.fetchCalls.filter(({ url }) =>
        url.endsWith('/auth/v1/token?grant_type=refresh_token'),
      ),
    ).toHaveLength(1);
  });

  it('warns five minutes before inactivity logout, then clears the tab session', async () => {
    const browser = ownerBrowserHarness(503, { nowMs: loginAt });
    await browser.signIn();
    browser.advanceTime(12 * 60 * 60 * 1_000 - 5 * 60 * 1_000);
    browser.expireLatestTimer(12 * 60 * 60 * 1_000 - 5 * 60 * 1_000);
    expect(browser.element('#owner-session-warning').hidden).toBe(false);
    browser.advanceTime(5 * 60 * 1_000);
    browser.expireLatestTimer(12 * 60 * 60 * 1_000);
    expect(browser.element('#login-panel').hidden).toBe(false);
    expect(browser.sessionStorage.getItem('fetanagent.owner.session.v2')).toBeNull();
    expect(browser.element('#notice').textContent).toContain('inactive for twelve hours');
  });

  it('enforces the absolute deadline even while the idle deadline is later', async () => {
    const browser = ownerBrowserHarness(503, {
      nowMs: loginAt,
      browserSessionOverride: () =>
        response(200, {
          session: {
            absoluteExpiresAt: new Date(loginAt + 10 * 60 * 1_000).toISOString(),
            idleExpiresAt: new Date(loginAt + 12 * 60 * 60 * 1_000).toISOString(),
          },
        }),
    });
    await browser.signIn();
    browser.advanceTime(5 * 60 * 1_000);
    browser.expireLatestTimer(5 * 60 * 1_000);
    expect(browser.element('#owner-session-warning').hidden).toBe(false);
    expect(browser.element('#owner-stay-signed-in').hidden).toBe(true);
    browser.advanceTime(5 * 60 * 1_000);
    browser.expireLatestTimer(10 * 60 * 1_000);
    expect(browser.element('#notice').textContent).toContain('seven-day Owner sign-in limit ended');
  });
});

describe('Owner dashboard readiness mutation transport boundary', () => {
  it('enables only the exact recovery private-session controls while ordinary mutations stay disabled', async () => {
    let activeTest = false;
    let startPosts = 0;
    const inactiveSession = {
      active: false,
      loginRequired: false,
      phase: 'idle',
      signedIn: false,
      transferDisabled: true,
    };
    const startingSession = {
      active: true,
      expiresAt: '2026-08-30T22:00:00.000Z',
      frameSequence: 0,
      generation: '11111111-1111-4111-8111-111111111111',
      loginRequired: false,
      phase: 'starting',
      signedIn: false,
      transferDisabled: true,
    };
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url, init) => {
        if (!activeTest || url !== '/v1/owner/kemerbet-session/start') return undefined;
        startPosts += 1;
        expect(init.method).toBe('POST');
        return response(202, {
          securityRecoverySessionAllowed: true,
          session: startingSession,
        });
      },
    });
    await browser.signIn();
    activeTest = true;
    browser.evaluate(
      "activeKemerbetAgentProfileId = '77777777-7777-4777-8777-777777777777'; " +
        "kemerbetAgentProfileLoadState = 'loaded';",
    );

    await browser.call('renderKemerbetSession', inactiveSession, true);

    const confirmation = browser.element('#kemerbet-session-confirmation');
    const start = browser.element('#kemerbet-session-start-button');
    const stop = browser.element('#kemerbet-session-stop-button');
    expect(confirmation.disabled).toBe(false);
    expect(start.disabled).toBe(false);
    expect(stop.disabled).toBe(true);
    expect(browser.element('#receiver-form').elements.accountReference!.disabled).toBe(true);
    expect(
      browser.element('#kemerbet-agent-profile-form').elements.configurationReason!.disabled,
    ).toBe(true);

    await browser.call('startKemerbetSession');
    expect(startPosts).toBe(0);
    expect(confirmation.focused).toBe(true);
    expect(browser.element('#kemerbet-session-status').textContent).toBe(
      'Check the approval box first. No private browser was started. Transfer remains disabled and no money moved.',
    );

    confirmation.checked = true;
    await confirmation.listeners.get('change')?.({ preventDefault() {} });
    expect(start.disabled).toBe(false);

    await browser.call('startKemerbetSession');

    expect(startPosts).toBe(1);
    expect(confirmation.disabled).toBe(true);
    expect(start.disabled).toBe(true);
    expect(stop.disabled).toBe(false);
    expect(browser.element('#receiver-form').elements.accountReference!.disabled).toBe(true);
  });

  it('blocks profile refresh while a session mutation is unresolved and resumes it after the mutation', async () => {
    const startAcknowledgement = deferred<ReturnType<typeof response>>();
    let profileGets = 0;
    let sessionGets = 0;
    let startPosts = 0;
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          profileGets += 1;
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          sessionGets += 1;
          return response(200, { session: ordinaryKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-session/start') {
          startPosts += 1;
          return startAcknowledgement.promise;
        }
        return undefined;
      },
    });
    await browser.signIn();
    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);

    browser.element('#kemerbet-session-confirmation').checked = true;
    const start = browser.call('startKemerbetSession');
    await vi.waitFor(() => expect(startPosts).toBe(1));
    expect(browser.element('#kemerbet-agent-refresh-button').disabled).toBe(true);

    await browser.call('loadKemerbetAgentProfiles');
    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);

    startAcknowledgement.resolve(
      response(202, {
        session: {
          active: true,
          expiresAt: '2099-09-10T12:00:00.000Z',
          frameSequence: 0,
          generation: '11111111-1111-4111-8111-111111111111',
          loginRequired: false,
          phase: 'starting',
          signedIn: false,
          transferDisabled: true,
        },
      }),
    );
    await start;
    expect(browser.element('#kemerbet-agent-refresh-button').disabled).toBe(false);

    await browser.call('loadKemerbetAgentProfiles');
    expect(profileGets).toBe(2);
    expect(sessionGets).toBe(2);
  });

  it('fences profile and lifecycle reads while profile preparation is unresolved and replays its exact request', async () => {
    const requestId = '88888888-8888-4888-8888-888888888888';
    const firstAcknowledgement = deferred<ReturnType<typeof response>>();
    const postedRequests: Array<
      Readonly<{ configurationReason: string; idempotencyKey: unknown; requestId: string }>
    > = [];
    let profileGets = 0;
    let profilePosts = 0;
    let randomUUIDCalls = 0;
    let sessionGets = 0;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      randomUUID: () => {
        randomUUIDCalls += 1;
        return requestId;
      },
      fetchOverride: (url, init) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          profileGets += 1;
          return response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          sessionGets += 1;
          return response(200, { session: recoveryRequiredKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-agent-profiles/prepare') {
          profilePosts += 1;
          const body = JSON.parse(String(init.body)) as {
            configurationReason: string;
            requestId: string;
          };
          postedRequests.push({
            configurationReason: body.configurationReason,
            idempotencyKey: (init.headers as Record<string, unknown>)['x-idempotency-key'],
            requestId: body.requestId,
          });
          return profilePosts === 1
            ? firstAcknowledgement.promise
            : response(503, { error: 'owner_control_unavailable' });
        }
        return undefined;
      },
    });
    await browser.signIn();
    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);

    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    const firstPreparation = browser.call('prepareKemerbetAgentProfile');
    await vi.waitFor(() => expect(profilePosts).toBe(1));

    expect(browser.element('#kemerbet-agent-profile-form').dataset.ownerBusy).toBe('true');
    expect(browser.element('#kemerbet-agent-refresh-button').disabled).toBe(true);
    expect(
      JSON.parse(
        browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
      ),
    ).toEqual({ configurationReason: 'security_recovery', requestId });

    await expect(browser.call('loadKemerbetSession')).resolves.toBe('stale');
    await browser.call('loadKemerbetAgentProfiles');
    await expect(browser.call('reconcilePendingKemerbetReadinessCohort')).resolves.toBe('stale');
    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);
    expect(profilePosts).toBe(1);
    expect(randomUUIDCalls).toBe(1);

    firstAcknowledgement.resolve(response(503, { error: 'owner_control_unavailable' }));
    await firstPreparation;

    expect(profileGets).toBe(2);
    expect(sessionGets).toBe(2);
    expect(browser.element('#notice').textContent).toContain(
      'exact request ID and original reason are retained',
    );
    expect(
      JSON.parse(
        browser.sessionStorage.getItem('fetanagent.owner.kemerbet-agent-profile-request.v1')!,
      ),
    ).toEqual({ configurationReason: 'security_recovery', requestId });

    browser.element('#kemerbet-agent-profile-confirmation').checked = true;
    await browser.call('prepareKemerbetAgentProfile');

    expect(profilePosts).toBe(2);
    expect(randomUUIDCalls).toBe(1);
    expect(postedRequests).toEqual([
      {
        configurationReason: 'security_recovery',
        idempotencyKey: requestId,
        requestId,
      },
      {
        configurationReason: 'security_recovery',
        idempotencyKey: requestId,
        requestId,
      },
    ]);
  });

  it('blocks session mutation and duplicate profile loads until a profile refresh establishes its lifecycle', async () => {
    const profileRefresh = deferred<ReturnType<typeof response>>();
    let profileGets = 0;
    let profileRefreshStarted = false;
    let randomUUIDCalls = 0;
    let sessionGets = 0;
    let startPosts = 0;
    const browser = ownerBrowserHarness(503, {
      randomUUID: () => {
        randomUUIDCalls += 1;
        return '11111111-1111-4111-8111-111111111111';
      },
      fetchOverride: (url) => {
        if (url === '/v1/owner/kemerbet-agent-profiles') {
          profileGets += 1;
          return profileRefreshStarted
            ? profileRefresh.promise
            : response(200, { profiles: [kemerbetAgentProfile()] });
        }
        if (url === '/v1/owner/kemerbet-session') {
          sessionGets += 1;
          return response(200, { session: ordinaryKemerbetSession() });
        }
        if (url === '/v1/owner/companion-exact-five-lookup/status') {
          return response(200, { lookup: null });
        }
        if (url === '/v1/owner/kemerbet-session/start') {
          startPosts += 1;
          return response(202, {
            session: {
              active: true,
              expiresAt: '2099-09-10T12:00:00.000Z',
              frameSequence: 0,
              generation: '11111111-1111-4111-8111-111111111111',
              loginRequired: false,
              phase: 'starting',
              signedIn: false,
              transferDisabled: true,
            },
          });
        }
        return undefined;
      },
    });
    await browser.signIn();
    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);

    browser.evaluate("kemerbetReadinessCohortForm.dataset.ownerBusy = 'true';");
    await browser.call('loadKemerbetAgentProfiles');
    expect(profileGets).toBe(1);
    expect(sessionGets).toBe(1);
    browser.evaluate("kemerbetReadinessCohortForm.dataset.ownerBusy = 'false';");

    profileRefreshStarted = true;
    const refresh = browser.call('loadKemerbetAgentProfiles');
    await vi.waitFor(() => expect(profileGets).toBe(2));
    expect(browser.element('#kemerbet-session-start-button').disabled).toBe(true);

    await browser.call('loadKemerbetAgentProfiles');
    expect(profileGets).toBe(2);
    await expect(browser.call('reconcilePendingKemerbetReadinessCohort')).resolves.toBe('stale');
    expect(sessionGets).toBe(1);
    browser.element('#kemerbet-session-confirmation').checked = true;
    await browser.call('startKemerbetSession');
    expect(startPosts).toBe(0);
    expect(randomUUIDCalls).toBe(0);

    profileRefresh.resolve(response(200, { profiles: [kemerbetAgentProfile()] }));
    await refresh;
    expect(sessionGets).toBe(2);
    expect(browser.element('#kemerbet-session-start-button').disabled).toBe(false);

    browser.element('#kemerbet-session-confirmation').checked = true;
    await browser.call('startKemerbetSession');
    expect(startPosts).toBe(1);
    expect(randomUUIDCalls).toBe(1);
  });

  it('renders only a fixed redacted startup failure after clean coordinator shutdown', async () => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();
    const failedSession = {
      active: false,
      loginRequired: false,
      phase: 'idle',
      signedIn: false,
      startup: {
        detailsRedacted: true,
        failureCode: 'contract_mismatch',
        schemaVersion: 1,
        stage: 'recaptcha_asset',
        status: 'failed',
      },
      transferDisabled: true,
    };

    expect(await browser.call('validKemerbetSession', failedSession)).toEqual(failedSession);
    await browser.call('renderKemerbetSession', failedSession, true);

    const status = browser.element('#kemerbet-session-status').textContent;
    expect(status).toBe(
      'Private KemerBet sign-in stopped during the reviewed reCAPTCHA assets because ' +
        'the reviewed public-resource contract changed. Transfer, final action, and money movement remain disabled. ' +
        'Check the approval box again before retrying.',
    );
    expect(status).not.toMatch(/https?:|password|token|stack|player/iu);
  });

  it.each([
    [
      'credential_released',
      'Credential input was released after submission. Waiting for the bounded post-login reload…',
    ],
    [
      'post_login_reload',
      'KemerBet completed the post-login reload. Verifying the reviewed root transition…',
    ],
    [
      'post_login_root',
      'KemerBet reached the reviewed post-login root. Verifying the bounded read-only bootstrap…',
    ],
    [
      'post_login_ready',
      'KemerBet completed the reviewed post-login bootstrap. Waiting for the Agents page…',
    ],
    [
      'agents_candidate',
      'KemerBet opened the signed-in Agents candidate page. Verifying the sealed agent identity…',
    ],
    [
      'session_guard',
      'KemerBet signed-in session guard passed. Verifying the sealed agent identity marker…',
    ],
    [
      'identity_marker',
      'KemerBet agent identity marker was found. Verifying the sealed identity value…',
    ],
    [
      'identity_value',
      'KemerBet sealed agent identity value matched. Confirming identity stability…',
    ],
    [
      'identity_stability',
      'KemerBet sealed agent identity is stable. Finalizing the retained session…',
    ],
  ])('renders fixed redacted authentication progress for %s', async (stage, expectedMessage) => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();
    const verifyingSession = {
      active: true,
      authentication: {
        detailsRedacted: true,
        schemaVersion: 1,
        stage,
        status: 'verifying',
      },
      expiresAt: '2026-08-30T22:00:00.000Z',
      frameSequence: 0,
      generation: '11111111-1111-4111-8111-111111111111',
      loginRequired: false,
      phase: 'authenticating',
      signedIn: false,
      transferDisabled: true,
    };

    expect(await browser.call('validKemerbetSession', verifyingSession)).toEqual(verifyingSession);
    await browser.call('renderKemerbetSession', verifyingSession, true);

    const status = browser.element('#kemerbet-session-status').textContent;
    expect(status).toBe(expectedMessage);
    expect(status).not.toMatch(/https?:|password|token|stack|player/iu);
  });

  it.each([
    {
      active: false,
      expectedSuffix: ' Check the approval box again before retrying.',
      failureCode: 'identity_unavailable',
      failureMessage: 'the sealed agent identity could not be verified',
      phase: 'idle',
      stage: 'identity_value',
      stageMessage: 'sealed identity-value verification',
    },
    {
      active: true,
      expectedSuffix: '',
      failureCode: 'transition_deadline_exceeded',
      failureMessage: 'the bounded signed-in transition deadline expired',
      phase: 'faulted',
      stage: 'post_login_reload',
      stageMessage: 'the post-login reload',
    },
    {
      active: true,
      expectedSuffix: '',
      failureCode: 'identity_deadline_exceeded',
      failureMessage: 'the bounded sealed-identity deadline expired',
      phase: 'stopping',
      stage: 'identity_stability',
      stageMessage: 'sealed identity-stability verification',
    },
  ])(
    'renders a fixed redacted $phase authentication failure',
    async ({ active, expectedSuffix, failureCode, failureMessage, phase, stage, stageMessage }) => {
      const browser = ownerBrowserHarness(503);
      await browser.signIn();
      const failedSession = {
        active,
        authentication: {
          detailsRedacted: true,
          failureCode,
          schemaVersion: 1,
          stage,
          status: 'failed',
        },
        ...(active
          ? {
              expiresAt: '2026-08-30T22:00:00.000Z',
              frameSequence: 0,
              generation: '11111111-1111-4111-8111-111111111111',
            }
          : {}),
        loginRequired: false,
        phase,
        signedIn: false,
        transferDisabled: true,
      };

      expect(await browser.call('validKemerbetSession', failedSession)).toEqual(failedSession);
      await browser.call('renderKemerbetSession', failedSession, true);

      const status = browser.element('#kemerbet-session-status').textContent;
      expect(status).toBe(
        'Private KemerBet sign-in stopped during ' +
          stageMessage +
          ' because ' +
          failureMessage +
          '. No credential was retained. Transfer remains disabled and no money moved.' +
          expectedSuffix,
      );
      expect(status).not.toMatch(/https?:|password|token|stack|player/iu);
    },
  );

  it.each([
    {
      detailsRedacted: true,
      failureCode: 'identity_unavailable',
      schemaVersion: 1,
      stage: 'identity_value',
      status: 'verifying',
    },
    {
      detailsRedacted: true,
      schemaVersion: 1,
      stage: 'identity_value',
      status: 'failed',
    },
    {
      detailsRedacted: true,
      failureCode: 'identity_unavailable',
      providerDetail: 'forbidden',
      schemaVersion: 1,
      stage: 'identity_value',
      status: 'failed',
    },
  ])('rejects malformed browser authentication status objects', async (authentication) => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();

    await expect(
      browser.call('validKemerbetSession', {
        active: true,
        authentication,
        expiresAt: '2026-08-30T22:00:00.000Z',
        frameSequence: 0,
        generation: '11111111-1111-4111-8111-111111111111',
        loginRequired: false,
        phase: authentication.status === 'verifying' ? 'authenticating' : 'faulted',
        signedIn: false,
        transferDisabled: true,
      }),
    ).resolves.toBeUndefined();
  });

  it.each([
    {
      failureCode: 'dependency_unavailable',
      expectedMessage:
        'Private KemerBet sign-in stopped during KemerBet login navigation because ' +
        'a required dependency was unavailable. Transfer, final action, and money movement remain disabled.',
      phase: 'faulted',
      stage: 'provider_navigation',
      stopDisabled: false,
    },
    {
      failureCode: 'cleanup_unverified',
      expectedMessage:
        'Private KemerBet sign-in stopped during isolated browser cleanup because ' +
        'clean browser shutdown could not be verified. Transfer, final action, and money movement remain disabled.',
      phase: 'stopping',
      stage: 'cleanup',
      stopDisabled: true,
    },
  ])(
    'renders a fixed redacted $phase startup failure while retaining cleanup controls',
    async ({ expectedMessage, failureCode, phase, stage, stopDisabled }) => {
      const browser = ownerBrowserHarness(503);
      await browser.signIn();
      browser.evaluate("activeKemerbetAgentProfileId = '77777777-7777-4777-8777-777777777777';");
      const failedSession = {
        active: true,
        expiresAt: '2026-08-30T22:00:00.000Z',
        frameSequence: 0,
        generation: '11111111-1111-4111-8111-111111111111',
        loginRequired: false,
        phase,
        signedIn: false,
        startup: {
          detailsRedacted: true,
          failureCode,
          schemaVersion: 1,
          stage,
          status: 'failed',
        },
        transferDisabled: true,
      };

      expect(await browser.call('validKemerbetSession', failedSession)).toEqual(failedSession);
      await browser.call('renderKemerbetSession', failedSession, true);

      const status = browser.element('#kemerbet-session-status').textContent;
      expect(status).toBe(expectedMessage);
      expect(status).not.toMatch(/https?:|password|token|stack|player/iu);
      expect(browser.element('#kemerbet-session-confirmation').disabled).toBe(true);
      expect(browser.element('#kemerbet-session-start-button').disabled).toBe(true);
      expect(browser.element('#kemerbet-session-stop-button').disabled).toBe(stopDisabled);
      expect(browser.element('#kemerbet-session-canvas').hidden).toBe(true);
    },
  );

  it.each([
    ['cleanup', 'contract_mismatch'],
    ['recaptcha_asset', 'cleanup_unverified'],
    ['preview_ready', 'contract_mismatch'],
  ])('rejects the incoherent browser startup failure pair %s/%s', async (stage, failureCode) => {
    const browser = ownerBrowserHarness(503);
    await browser.signIn();

    await expect(
      browser.call('validKemerbetSession', {
        active: false,
        loginRequired: false,
        phase: 'idle',
        signedIn: false,
        startup: {
          detailsRedacted: true,
          failureCode,
          schemaVersion: 1,
          stage,
          status: 'failed',
        },
        transferDisabled: true,
      }),
    ).resolves.toBeUndefined();
  });

  it('does not run a pilot refresh for a non-open-pilot failure', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    let activeTest = false;
    let pilotRefreshes = 0;
    let statusReconciliations = 0;
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      randomUUID: () => requestId,
      fetchOverride: (url) => {
        if (!activeTest) return undefined;
        if (url === '/v1/owner/private-live-deposit-pilots/current') {
          pilotRefreshes += 1;
          return response(200, { pilot: null });
        }
        if (url === '/v1/owner/kemerbet-session') {
          statusReconciliations += 1;
          return response(200, {
            session: {
              active: false,
              loginRequired: false,
              phase: 'idle',
              quarantine: {
                reasonCode: 'security_recovery_cohort_required',
                recoveryRequired: true,
              },
              signedIn: false,
              transferDisabled: true,
            },
          });
        }
        if (url === '/v1/owner/kemerbet-readiness-cohort/prepare') {
          return response(503, { error: 'owner_control_unavailable' });
        }
        return undefined;
      },
    });
    await browser.signIn();
    activeTest = true;
    browser.evaluate(
      'currentPilotLoaded = true; eligibleReadinessCohortPlayerCount = 5; ' +
        "activeKemerbetAgentProfileId = '77777777-7777-4777-8777-777777777777'; " +
        "kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true; " +
        'kemerbetSecurityRecoveryRequired = true; ' +
        'kemerbetSecurityRecoveryCohortRequired = true;',
    );
    browser.element('#kemerbet-readiness-cohort-confirmation').checked = true;

    await browser.call('prepareKemerbetReadinessCohort');

    expect(pilotRefreshes).toBe(0);
    expect(statusReconciliations).toBe(1);
    expect(browser.sessionStorage.getItem('fetanagent.owner.kemerbet-readiness-request.v1')).toBe(
      requestId,
    );
  });

  it('reconciles an uncertain request and retries only the same one-use request ID', async () => {
    const requestIds = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ];
    let randomUUIDCalls = 0;
    let readinessPosts = 0;
    let activeTest = false;
    const orderedRequests: string[] = [];
    const postedRequestIds: string[] = [];
    const cohortRequiredSession = {
      session: {
        active: false,
        loginRequired: false,
        phase: 'idle',
        quarantine: {
          reasonCode: 'security_recovery_cohort_required',
          recoveryRequired: true,
        },
        signedIn: false,
        transferDisabled: true,
      },
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      randomUUID: () => requestIds[randomUUIDCalls++] ?? requestIds.at(-1)!,
      fetchOverride: (url, init) => {
        if (!activeTest) return undefined;
        if (url === '/v1/owner/kemerbet-session') {
          orderedRequests.push('GET status');
          return response(200, cohortRequiredSession);
        }
        if (url === '/v1/owner/private-live-deposit-pilots/current') {
          return response(200, { pilot: null });
        }
        if (url !== '/v1/owner/kemerbet-readiness-cohort/prepare') return undefined;
        readinessPosts += 1;
        orderedRequests.push(`POST ${readinessPosts}`);
        const parsed = JSON.parse(String(init.body)) as { requestId: string };
        postedRequestIds.push(parsed.requestId);
        if (readinessPosts === 1) return new Promise(() => undefined);
        return response(200, {
          alreadyPrepared: true,
          identifiersRedacted: true,
          moneyMoved: false,
          playersPrepared: 5,
          transferDisabled: true,
        });
      },
    });
    await browser.signIn();
    activeTest = true;
    browser.evaluate(
      'currentPilotLoaded = true; eligibleReadinessCohortPlayerCount = 5; ' +
        "activeKemerbetAgentProfileId = '77777777-7777-4777-8777-777777777777'; " +
        "kemerbetAgentProfileLoadState = 'loaded'; kemerbetRecoveryLaneKnown = true; " +
        'kemerbetSecurityRecoveryRequired = true; ' +
        'kemerbetSecurityRecoveryCohortRequired = true;',
    );
    // Top-level lexical state remains in the dashboard realm; its exported preparation function
    // is invoked after setting the same UI gates a signed-in recovery page would expose.
    browser.element('#kemerbet-readiness-cohort-confirmation').checked = true;
    const firstAttempt = browser.call('prepareKemerbetReadinessCohort');
    await Promise.resolve();
    await Promise.resolve();
    browser.expireLatestTimer(25_000);
    await firstAttempt;

    expect(browser.sessionStorage.getItem('fetanagent.owner.kemerbet-readiness-request.v1')).toBe(
      requestIds[0],
    );

    browser.element('#kemerbet-readiness-cohort-confirmation').checked = true;
    await browser.call('prepareKemerbetReadinessCohort');

    expect(orderedRequests).toEqual(['POST 1', 'GET status', 'GET status', 'POST 2']);
    expect(postedRequestIds).toEqual([requestIds[0], requestIds[0]]);
    expect(randomUUIDCalls).toBe(1);
    expect(
      browser.sessionStorage.getItem('fetanagent.owner.kemerbet-readiness-request.v1'),
    ).toBeNull();
    expect(browser.element('#notice').textContent).toContain(
      'Transfer is disabled, and no money moved.',
    );
  });
});

describe('read-only 1win Owner reviews', () => {
  it('labels an exact invalid-ID payment as uncredited and hides unsafe manual actions', async () => {
    const at = '2027-01-01T12:00:00.000Z';
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/onewin-payment-reviews?')
          ? response(200, {
              cases: [
                {
                  caseId: '11111111-1111-4111-8111-111111111111',
                  candidateId: '22222222-2222-4222-8222-222222222222',
                  paymentSessionId: '33333333-3333-4333-8333-333333333333',
                  userId: '1234567890',
                  providerCode: 'cbe_bank',
                  referenceMasked: '***V39R',
                  submittedAt: at,
                  paymentOccurredAt: at,
                  paymentAmountMinor: '10000',
                  receiverAccountId: null,
                  receiverAccountVersion: null,
                  paymentClaimId: '44444444-4444-4444-8444-444444444444',
                  depositIntentId: '55555555-5555-4555-8555-555555555555',
                  creditAttemptId: '66666666-6666-4666-8666-666666666666',
                  attemptStatus: 'invalid_user_id',
                  finalActionFencedAt: at,
                  reasonCode: 'correction_unresolved',
                  status: 'open',
                  createdAt: at,
                  canApprove: true,
                  canReject: true,
                  canComplete: false,
                  canRecordFencedOutsideCredit: false,
                  reviewNoticeStatus: 'sent',
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadOnewinPaymentReviews', true);
    const card = browser.element('#onewin-payment-reviews-list').children[0] as FakeElement;
    const rendered = JSON.stringify(card);
    expect(rendered).toContain('Rejected 1win User ID');
    expect(rendered).toContain('made no credit for this exact attempt');
    expect(rendered).toContain('Do not credit the rejected ID');
    expect(paymentActionLabels(card)).toEqual([]);
  });

  it('shows a verified paid case without KemerBet actions or manual-credit instructions', async () => {
    const at = '2027-01-01T12:00:00.000Z';
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/onewin-payment-reviews?')
          ? response(200, {
              cases: [
                {
                  caseId: '11111111-1111-4111-8111-111111111111',
                  candidateId: '22222222-2222-4222-8222-222222222222',
                  paymentSessionId: '33333333-3333-4333-8333-333333333333',
                  userId: '1234567890',
                  providerCode: 'cbe_bank',
                  referenceMasked: '***V39R',
                  submittedAt: at,
                  paymentOccurredAt: at,
                  paymentAmountMinor: '10000',
                  receiverAccountId: null,
                  receiverAccountVersion: null,
                  paymentClaimId: null,
                  depositIntentId: null,
                  creditAttemptId: null,
                  attemptStatus: null,
                  finalActionFencedAt: null,
                  reasonCode: 'payment_too_old',
                  status: 'open',
                  createdAt: at,
                  canApprove: false,
                  canReject: false,
                  canComplete: false,
                  canRecordFencedOutsideCredit: false,
                  reviewNoticeStatus: null,
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadOnewinPaymentReviews', true);
    const panel = browser.element('#onewin-payment-reviews');
    const cards = browser.element('#onewin-payment-reviews-list').children;
    expect(panel.hidden).toBe(false);
    expect(cards).toHaveLength(1);
    const card = cards[0] as FakeElement;
    expect((card.children[0] as FakeElement).textContent).toContain('1win');
    expect(JSON.stringify(card)).toContain('1234567890');
    expect(paymentActionLabels(card)).toEqual([]);
    expect(JSON.stringify(card)).not.toContain('KemerBet');
  });

  it('shows approval as awaiting manual 1win credit, not as completed', async () => {
    const at = '2027-01-01T12:00:00.000Z';
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url.startsWith('/v1/owner/onewin-payment-reviews?')
          ? response(200, {
              cases: [
                {
                  caseId: '11111111-1111-4111-8111-111111111111',
                  candidateId: '22222222-2222-4222-8222-222222222222',
                  paymentSessionId: '33333333-3333-4333-8333-333333333333',
                  userId: '123456789',
                  providerCode: 'telebirr',
                  referenceMasked: '***V39R',
                  submittedAt: at,
                  paymentOccurredAt: at,
                  paymentAmountMinor: '10000',
                  receiverAccountId: null,
                  receiverAccountVersion: null,
                  paymentClaimId: null,
                  depositIntentId: null,
                  creditAttemptId: null,
                  attemptStatus: null,
                  finalActionFencedAt: null,
                  reasonCode: 'payment_too_old',
                  status: 'awaiting_manual_credit',
                  createdAt: at,
                  canApprove: false,
                  canReject: false,
                  canComplete: false,
                  canRecordFencedOutsideCredit: false,
                  reviewNoticeStatus: 'unavailable',
                },
              ],
            })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadOnewinPaymentReviews', true);
    const card = browser.element('#onewin-payment-reviews-list').children[0] as FakeElement;
    const rendered = JSON.stringify(card);
    expect(rendered).toContain('Awaiting manual 1win credit');
    expect(rendered).toContain('deposit is not complete');
    expect(rendered).toContain('review notice could not be delivered');
    expect(paymentActionLabels(card)).toEqual([]);
  });

  it('records a fenced credit after history review with one action and two attestations', async () => {
    const at = '2027-01-01T12:00:00.000Z';
    const caseId = '11111111-1111-4111-8111-111111111111';
    let review: Record<string, unknown> | null = {
      caseId,
      candidateId: '22222222-2222-4222-8222-222222222222',
      paymentSessionId: '33333333-3333-4333-8333-333333333333',
      userId: '1234567890',
      providerCode: 'telebirr',
      referenceMasked: '***V39R',
      submittedAt: at,
      paymentOccurredAt: at,
      paymentAmountMinor: '10000',
      receiverAccountId: null,
      receiverAccountVersion: null,
      paymentClaimId: '44444444-4444-4444-8444-444444444444',
      depositIntentId: '55555555-5555-4555-8555-555555555555',
      creditAttemptId: '66666666-6666-4666-8666-666666666666',
      attemptStatus: 'review_required',
      finalActionFencedAt: at,
      reasonCode: 'credit_uncertain',
      status: 'open',
      createdAt: at,
      canApprove: false,
      canReject: false,
      canComplete: false,
      canRecordFencedOutsideCredit: true,
      reviewNoticeStatus: 'sent',
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/onewin-payment-reviews?'))
          return response(200, { cases: review ? [review] : [] });
        if (url === `/v1/owner/onewin-payment-reviews/${caseId}/record-fenced-outside-credit`) {
          expect(init.method).toBe('POST');
          expect(JSON.parse(String(init.body))).toMatchObject({
            playerCreditedConfirmed: true,
            originalAttemptReviewed: true,
          });
          review = null;
          return response(200, { recorded: { caseId, status: 'resolved' } });
        }
        return undefined;
      },
    });
    await browser.signIn();
    await browser.call('loadOnewinPaymentReviews', true);
    const card = browser.element('#onewin-payment-reviews-list').children[0] as FakeElement;
    const rendered = JSON.stringify(card);
    expect(rendered).toContain('Record credit after review');
    expect(rendered).toContain('either by the original attempt or one manual credit');
    expect(rendered).toContain('I checked the earlier 1win attempt and history');
    expect(rendered).not.toContain('Approve');
    expect(rendered).not.toContain('Mark manually credited');
    await browser.call(
      'recordOnewinFencedOutsideCredit',
      review,
      { checked: true },
      { checked: false },
    );
    expect(
      browser.fetchCalls.some(({ url }) => url.endsWith('/record-fenced-outside-credit')),
    ).toBe(false);
    await browser.call(
      'recordOnewinFencedOutsideCredit',
      review,
      { checked: true },
      { checked: true },
    );
    expect(
      browser.fetchCalls.filter(({ url }) => url.endsWith('/record-fenced-outside-credit')),
    ).toHaveLength(1);
    expect(browser.element('#notice').textContent).toContain(
      'original API outcome remains in the audit record',
    );
  });

  it('keeps approval and confirmed manual completion as two separate 1win actions', async () => {
    const at = '2027-01-01T12:00:00.000Z';
    const caseId = '11111111-1111-4111-8111-111111111111';
    let review: Record<string, unknown> | null = {
      caseId,
      candidateId: '22222222-2222-4222-8222-222222222222',
      paymentSessionId: '33333333-3333-4333-8333-333333333333',
      userId: '123456789',
      providerCode: 'cbe_birr',
      referenceMasked: '***V39R',
      submittedAt: at,
      paymentOccurredAt: at,
      paymentAmountMinor: '10000',
      receiverAccountId: null,
      receiverAccountVersion: null,
      paymentClaimId: null,
      depositIntentId: null,
      creditAttemptId: null,
      attemptStatus: null,
      finalActionFencedAt: null,
      reasonCode: 'payment_too_old',
      status: 'open',
      createdAt: at,
      canApprove: true,
      canReject: true,
      canComplete: false,
      canRecordFencedOutsideCredit: false,
      reviewNoticeStatus: 'sent',
    };
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url.startsWith('/v1/owner/onewin-payment-reviews?'))
          return response(200, { cases: review ? [review] : [] });
        if (url === `/v1/owner/onewin-payment-reviews/${caseId}/decision`) {
          expect(init.method).toBe('POST');
          expect(JSON.parse(String(init.body))).toMatchObject({
            decision: 'approve',
            reason: null,
            confirmed: true,
          });
          review = {
            ...review,
            status: 'awaiting_manual_credit',
            canApprove: false,
            canReject: false,
            canComplete: true,
          };
          return response(200, { decision: { caseId, status: 'awaiting_manual_credit' } });
        }
        if (url === `/v1/owner/onewin-payment-reviews/${caseId}/complete`) {
          expect(JSON.parse(String(init.body))).toMatchObject({
            playerCreditedConfirmed: true,
          });
          review = null;
          return response(200, { completed: { caseId, status: 'resolved' } });
        }
        return undefined;
      },
    });
    await browser.signIn();
    await browser.call('loadOnewinPaymentReviews', true);
    const openCard = browser.element('#onewin-payment-reviews-list').children[0] as FakeElement;
    expect(paymentActionLabels(openCard)).toEqual(['Approve', 'Reject']);
    await browser.call('decideOnewinReviewCase', review, 'approve');
    const pendingCard = browser.element('#onewin-payment-reviews-list').children[0] as FakeElement;
    expect(JSON.stringify(pendingCard)).toContain('Mark manually credited');
    expect(browser.element('#notice').textContent).toContain(
      'has not received a deposit-complete notice',
    );
    await browser.call('completeOnewinManualCredit', review, { checked: false });
    expect(
      browser.fetchCalls.filter(({ url }) => url.endsWith(`/${caseId}/complete`)),
    ).toHaveLength(0);
    await browser.call('completeOnewinManualCredit', review, { checked: true });
    expect(browser.element('#onewin-payment-reviews-list').children).toHaveLength(0);
    expect(browser.element('#notice').textContent).toContain('deposit-complete notice is queued');
    expect(
      browser.fetchCalls.filter(({ url }) => url.endsWith(`/${caseId}/decision`)),
    ).toHaveLength(1);
    expect(
      browser.fetchCalls.filter(({ url }) => url.endsWith(`/${caseId}/complete`)),
    ).toHaveLength(1);
  });
});

describe('separate 1win platform control', () => {
  it('stays disabled without a grant and never changes shared payment switches', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/onewin-route-control'
          ? response(503, { error: 'owner_control_unavailable' })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadOnewinRouteControl');
    expect(browser.element('#onewin-route-card').hidden).toBe(false);
    expect(browser.element('#onewin-route-status').textContent).toContain('unavailable');
    expect(browser.element('#onewin-route-toggle').disabled).toBe(true);
    expect(
      browser.fetchCalls.some(
        ({ url, init }) => url === '/v1/owner/payment-methods' && init.method === 'POST',
      ),
    ).toBe(false);
  });

  it('shows the two post-deploy readiness blockers without permitting activation', async () => {
    for (const [readinessCode, explanation] of [
      ['catalog_unavailable', '1win deposit catalog unavailable'],
      ['owner_unavailable', '1win Owner review unavailable'],
    ]) {
      const browser = ownerBrowserHarness(503, {
        fetchOverride: (url) =>
          url === '/v1/owner/onewin-route-control'
            ? response(200, {
                control: {
                  enabled: false,
                  changedAt: '2027-01-01T12:00:00.000Z',
                  readinessCode,
                },
              })
            : undefined,
      });
      await browser.signIn();
      await browser.call('loadOnewinRouteControl');
      expect(browser.element('#onewin-route-card').hidden).toBe(false);
      expect(browser.element('#onewin-route-status').textContent).toContain(explanation);
      expect(browser.element('#onewin-route-toggle').disabled).toBe(true);
      expect(
        browser.fetchCalls.some(
          ({ url, init }) => url === '/v1/owner/onewin-route-control' && init.method === 'POST',
        ),
      ).toBe(false);
    }
  });

  it('uses the fresh 1win revision for On and Off without editing payment methods', async () => {
    let enabled = false;
    let changedAt = '2027-01-01T12:00:00.000Z';
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url !== '/v1/owner/onewin-route-control') return undefined;
        if (init.method === 'GET')
          return response(200, {
            control: {
              enabled,
              changedAt,
              readinessCode: 'ready',
            },
          });
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(body).toMatchObject({
          confirmation: 'owner_confirmed_onewin_route_control',
          enabled: !enabled,
          expectedChangedAt: changedAt,
        });
        enabled = !enabled;
        changedAt = enabled ? '2027-01-01T12:01:00.000Z' : '2027-01-01T12:02:00.000Z';
        return response(200, { enabled });
      },
    });
    await browser.signIn();
    await browser.call('loadOnewinRouteControl');
    expect(browser.element('#onewin-route-card').hidden).toBe(false);
    expect(browser.element('#onewin-route-toggle').textContent).toBe('Turn on 1win');
    await browser.call('setOnewinRouteControl');
    expect(browser.element('#onewin-route-toggle').textContent).toBe('Turn off 1win');
    await browser.call('setOnewinRouteControl');
    expect(browser.element('#onewin-route-toggle').textContent).toBe('Turn on 1win');
    expect(
      browser.fetchCalls.filter(
        ({ url, init }) => url === '/v1/owner/onewin-route-control' && init.method === 'POST',
      ),
    ).toHaveLength(2);
    expect(
      browser.fetchCalls.some(
        ({ url, init }) => url === '/v1/owner/payment-methods' && init.method === 'POST',
      ),
    ).toBe(false);
  });
});

describe('separate KemerBet platform control', () => {
  it('shows a disabled card when the database grant is unavailable', async () => {
    const browser = ownerBrowserHarness(503, {
      fetchOverride: (url) =>
        url === '/v1/owner/kemerbet-route-control'
          ? response(503, { error: 'owner_control_unavailable' })
          : undefined,
    });
    await browser.signIn();
    await browser.call('loadKemerbetRouteControl');
    expect(browser.element('#kemerbet-route-card').hidden).toBe(false);
    expect(browser.element('#kemerbet-route-status').textContent).toContain('unavailable');
    expect(browser.element('#kemerbet-route-toggle').disabled).toBe(true);
  });

  it('uses a fresh revision to turn KemerBet Off and On without changing payment switches', async () => {
    let enabled = true;
    let changedAt = '2027-01-01T12:00:00.000Z';
    const browser = ownerBrowserHarness(503, {
      confirm: true,
      fetchOverride: (url, init) => {
        if (url !== '/v1/owner/kemerbet-route-control') return undefined;
        if (init.method === 'GET')
          return response(200, { control: { enabled, changedAt, readinessCode: 'ready' } });
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(body).toMatchObject({
          confirmation: 'owner_confirmed_kemerbet_route_control',
          enabled: !enabled,
          expectedChangedAt: changedAt,
        });
        enabled = !enabled;
        changedAt = enabled ? '2027-01-01T12:02:00.000Z' : '2027-01-01T12:01:00.000Z';
        return response(200, { enabled });
      },
    });
    await browser.signIn();
    await browser.call('loadKemerbetRouteControl');
    expect(browser.element('#kemerbet-route-toggle').textContent).toBe('Turn off KemerBet');
    await browser.call('setKemerbetRouteControl');
    expect(browser.element('#kemerbet-route-toggle').textContent).toBe('Turn on KemerBet');
    await browser.call('setKemerbetRouteControl');
    expect(browser.element('#kemerbet-route-toggle').textContent).toBe('Turn off KemerBet');
    expect(
      browser.fetchCalls.filter(
        ({ url, init }) => url === '/v1/owner/kemerbet-route-control' && init.method === 'POST',
      ),
    ).toHaveLength(2);
    expect(
      browser.fetchCalls.some(
        ({ url, init }) => url === '/v1/owner/payment-methods' && init.method === 'POST',
      ),
    ).toBe(false);
  });
});
