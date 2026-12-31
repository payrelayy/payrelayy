import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';

import {
  KEMERBET_AGENT_API_ORIGIN,
  KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL,
  KEMERBET_AGENT_PLAYER_LOOKUP_PATH,
  KEMERBET_LOCAL_SESSION_FAILURE_CAPTCHA_SELECTOR,
  KEMERBET_LOCAL_SESSION_FAILURE_SIGN_IN_FORM_SELECTOR,
  validateKemerBetReadOnlyPlayerLookupResponse,
} from '@fetanagent/agent-platform-kemerbet';
import type { Locator, Page, Response } from 'playwright-core';
import { DEPOSIT_MAXIMUM_MINOR, DEPOSIT_MINIMUM_MINOR, ETB_SCALE } from '@fetanagent/domain';

import type { MutableLocalKemerBetLookupAuthorization } from './local-kemerbet-lookup.js';
import { uniqueVisibleMenuItemWithText } from './local-kemerbet-menu.js';
import { KEMERBET_DEPOSIT_PATH } from './request-guard.js';
import type {
  ConsumedLocalKemerBetDepositAuthorization,
  LocalKemerBetDepositAuthorization,
  LocalKemerBetDepositDispatchOutcome,
} from './provider-route.js';

const PLAYER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const PILOT_AMOUNT_MINOR = 2500 as const;
const TIMEOUT_MS = 30_000;

function preflightTimeout(deadline?: number): number {
  if (deadline === undefined) return TIMEOUT_MS;
  const remaining = deadline - Date.now();
  if (remaining <= 0) unavailable();
  return Math.min(TIMEOUT_MS, remaining);
}
const DEPOSIT_URL = `${KEMERBET_AGENT_API_ORIGIN}${KEMERBET_DEPOSIT_PATH}`;
const verifiedRoutineSuccessResults = new WeakMap<Page, string>();

function successResultDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const selectors = Object.freeze({
  financialActionsTrigger: '.rt--header-right .rt--header-actions-content-icon:has(.icon-transfer)',
  financialActionsMenu: '.rt--transfer-dropdown',
  toPlayerTile: '.rt--transfer-item:has(.icon-player)',
  findBySelectedValue: '.ant-modal-content .ant-select-selection-item',
  playerIdInput: '.ant-modal-content [data-placeholder="Enter Player ID"] input',
  lookupRoot: '.ant-modal-content .rt--transfer-player-info',
  resolvedIdentity: '.rt--transfer-player-info-details > .rt--flex:nth-child(1) > b',
  currencyCode: '.rt--transfer-player-info-details > .rt--flex:nth-child(2) > b',
  amountInput: '.ant-modal-content [data-placeholder="Enter Amount"] input',
  notesInput: '.ant-modal-content [data-placeholder="Enter Notes"] textarea',
} as const);

interface PendingDeposit {
  readonly internalPlayerId: number;
  readonly amountMinor: number;
  readonly isFresh: () => boolean;
  readonly settle: (outcome: LocalKemerBetDepositDispatchOutcome) => void;
}

export interface MutableLocalKemerBetDepositAuthorization extends LocalKemerBetDepositAuthorization {
  begin(
    internalPlayerId: number,
    isFresh: () => boolean,
  ): Promise<LocalKemerBetDepositDispatchOutcome>;
  beginRoutine(
    internalPlayerId: number,
    amountMinor: number,
    isFresh: () => boolean,
  ): Promise<LocalKemerBetDepositDispatchOutcome>;
  clear(): void;
}

export interface LocalKemerBetFinalAction {
  isFresh(): boolean;
}

/** Only the routine worker may supply this binding, after its database fence is acquired. */
export interface LocalKemerBetRoutineFinalAction extends LocalKemerBetFinalAction {
  readonly playerId: string;
  readonly amountMinor: number;
}

export type LocalKemerBetRoutineDepositDispatchOutcome =
  | {
      readonly outcome: 'submission_attempted';
      readonly providerResponseDigest: string;
      readonly exactPlayerCreditMatch: true;
    }
  | {
      readonly outcome: 'local_uncertain';
      readonly providerResponseDigest: string | null;
    };

/** Fixed, identifier-free checkpoints for diagnosing a stopped routine deposit. */
export type LocalKemerBetRoutinePreflightStage =
  | 'session_unavailable'
  | 'guarded_reload_wait_started'
  | 'guarded_reload_reverified'
  | 'guarded_reload_wait_failed'
  | 'preflight_started'
  | 'preflight_retry_in_place'
  | 'preflight_retry_after_reset'
  | 'financial_actions_opened'
  | 'financial_actions_page_unavailable'
  | 'deposit_menu_unavailable'
  | 'deposit_menu_ready'
  | 'deposit_menu_click_failed'
  | 'deposit_menu_selected'
  | 'player_tile_selected'
  | 'search_surface_ready'
  | 'player_lookup_started'
  | 'player_lookup_verified'
  | 'amount_fields_filled'
  | 'prepared_surface_verified'
  | 'prepared_root_unavailable'
  | 'prepared_controls_unavailable'
  | 'prepared_identity_unavailable'
  | 'prepared_identity_mismatch'
  | 'prepared_currency_mismatch'
  | 'prepared_amount_mismatch'
  | 'prepared_notes_mismatch'
  | 'prepared_transfer_disabled'
  | 'prepared_surface_unavailable'
  | 'amount_prepared'
  | 'no_money_rehearsal_completed'
  | 'final_action_requested'
  | 'final_action_fenced'
  | 'post_fence_surface_verified'
  | 'final_action_expired'
  | 'route_authorization_unavailable'
  | 'transfer_click_requested'
  | 'transfer_click_completed'
  | 'transfer_click_uncertain'
  | 'provider_route_submission_attempted'
  | 'provider_route_uncertain'
  | 'success_modal_confirmed'
  | 'success_modal_unavailable';

export type LocalKemerBetRoutinePreflightReporter = (
  stage: LocalKemerBetRoutinePreflightStage,
) => void;

function reportPreflight(
  reporter: LocalKemerBetRoutinePreflightReporter | undefined,
  stage: LocalKemerBetRoutinePreflightStage,
): void {
  try {
    reporter?.(stage);
  } catch {
    // Diagnostics must never change authorization or provider behavior.
  }
}

export function isRoutineDepositAmountMinor(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= DEPOSIT_MINIMUM_MINOR &&
    value <= DEPOSIT_MAXIMUM_MINOR
  );
}

function isSupportedLocalDepositAmountMinor(value: unknown): value is number {
  return value === PILOT_AMOUNT_MINOR || isRoutineDepositAmountMinor(value);
}

function localDepositAmountText(amountMinor: number): string {
  if (!isSupportedLocalDepositAmountMinor(amountMinor)) unavailable();
  // Format from integer minor units; neither a Telegram amount nor a UI float is authoritative.
  return `${Math.floor(amountMinor / ETB_SCALE)}.${String(amountMinor % ETB_SCALE).padStart(2, '0')}`;
}

export function routineDepositAmountText(amountMinor: number): string {
  if (!isRoutineDepositAmountMinor(amountMinor)) unavailable();
  return localDepositAmountText(amountMinor);
}

/** Accept only exact, canonical renderings of the leased amount in KemerBet's input. */
function exactAmountRenderings(amountMinor: number): readonly string[] {
  const amount = localDepositAmountText(amountMinor);
  const integer = amount.slice(0, -3);
  const fraction = amount.slice(-3);
  // KemerBet submits a numeric amount and its success table can render a
  // trailing-zero fraction with one digit (for example 100.50 as 100.5).
  // Derive that spelling from minor units so the matched value stays exact.
  const exactFractions =
    amountMinor % ETB_SCALE !== 0 && amountMinor % 10 === 0
      ? [fraction, fraction.slice(0, -1)]
      : [fraction];
  // KemerBet's amount control uses different thousands separators across its
  // rendered variants. Keep every accepted string tied to the exact leased
  // integer amount; never parse a displayed float or discard arbitrary spaces.
  const groupedIntegers = [',', ' ', '\u00a0', '\u202f'].map((separator) =>
    integer.replace(/\B(?=(\d{3})+(?!\d))/gu, separator),
  );
  const renderings = [integer, ...groupedIntegers].flatMap((grouped) =>
    exactFractions.map((exactFraction) => `${grouped}${exactFraction}`),
  );
  if (amountMinor % ETB_SCALE === 0) renderings.push(integer, ...groupedIntegers);
  return [...new Set(renderings)];
}

export function exactKemerBetAmountInputMatches(observed: string, amountMinor: number): boolean {
  if (!isSupportedLocalDepositAmountMinor(amountMinor)) return false;
  const withoutDirectionMark = observed.startsWith('\u200e') ? observed.slice(1) : observed;
  return exactAmountRenderings(amountMinor).includes(withoutDirectionMark);
}

/** KemerBet's newer success modal renders one recipient, one agent debit, and one PLAT row. */
export function exactKemerBetSuccessTableMatches(
  dialogText: string,
  identities: readonly string[],
  amountMinor: number,
): boolean {
  if (!isSupportedLocalDepositAmountMinor(amountMinor) || identities.length < 1) return false;
  const cells = dialogText
    .replace(/\u00a0/gu, ' ')
    .split(/[\t\r\n]+/u)
    .map((cell) => cell.trim())
    .filter((cell) => cell.length > 0);
  if (
    cells.length !== 18 ||
    cells[0] !== 'Transfer Successful!' ||
    cells[1] !== 'Name' ||
    cells[2] !== 'Wallet Type' ||
    cells[3] !== 'Amount' ||
    cells[4] !== 'Message' ||
    cells[17] !== 'Close'
  ) {
    return false;
  }
  const amountRenderings = exactAmountRenderings(amountMinor);
  return (
    identities.includes(cells[5] ?? '') &&
    cells[6] === 'Balance' &&
    amountRenderings.includes(cells[7] ?? '') &&
    cells[8] === 'Success' &&
    typeof cells[9] === 'string' &&
    cells[9].length <= 256 &&
    !identities.includes(cells[9]) &&
    cells[9] !== 'PLAT' &&
    cells[10] === 'Balance' &&
    amountRenderings.some((amount) => cells[11] === `-${amount}`) &&
    cells[12] === 'Success' &&
    cells[13] === 'PLAT' &&
    cells[14] === 'Balance' &&
    amountRenderings.includes(cells[15] ?? '') &&
    cells[16] === 'Success'
  );
}

type UnknownRecord = Record<string, unknown>;

export class LocalKemerBetDepositError extends Error {
  readonly failureStage: PreparedSurfaceFailureStage | undefined;

  constructor(failureStage?: PreparedSurfaceFailureStage) {
    super('The local KemerBet exact deposit could not be safely completed.');
    this.name = 'LocalKemerBetDepositError';
    this.failureStage = failureStage;
  }
}

function unavailable(failureStage?: PreparedSurfaceFailureStage): never {
  throw new LocalKemerBetDepositError(failureStage);
}

function plainRecord(candidate: unknown): candidate is UnknownRecord {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    !Array.isArray(candidate) &&
    !isProxy(candidate) &&
    Object.getPrototypeOf(candidate) === Object.prototype
  );
}

function exactDataKeys(candidate: UnknownRecord, keys: readonly string[]): boolean {
  const actual = Reflect.ownKeys(candidate);
  return (
    actual.length === keys.length &&
    actual.every((key) => typeof key === 'string' && keys.includes(key)) &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

export function createLocalKemerBetDepositAuthorization(): MutableLocalKemerBetDepositAuthorization {
  let pending: PendingDeposit | undefined;
  let active: PendingDeposit | undefined;
  function begin(
    internalPlayerId: number,
    amountMinor: number,
    isFresh: () => boolean,
  ): Promise<LocalKemerBetDepositDispatchOutcome> {
    if (
      active !== undefined ||
      !Number.isSafeInteger(internalPlayerId) ||
      internalPlayerId <= 0 ||
      !isSupportedLocalDepositAmountMinor(amountMinor) ||
      typeof isFresh !== 'function'
    ) {
      return Promise.reject(new LocalKemerBetDepositError());
    }
    return new Promise<LocalKemerBetDepositDispatchOutcome>((resolve) => {
      let settled = false;
      const selected: PendingDeposit = Object.freeze({
        internalPlayerId,
        amountMinor,
        isFresh,
        settle(outcome: LocalKemerBetDepositDispatchOutcome) {
          if (settled) return;
          settled = true;
          if (active === selected) active = undefined;
          if (pending === selected) pending = undefined;
          resolve(outcome);
        },
      });
      pending = selected;
      active = selected;
    });
  }
  return Object.freeze({
    begin(internalPlayerId: number, isFresh: () => boolean) {
      // The v2 pilot capability remains exactly 25 ETB. Do not broaden its signed authority.
      return begin(internalPlayerId, PILOT_AMOUNT_MINOR, isFresh);
    },
    beginRoutine(internalPlayerId: number, amountMinor: number, isFresh: () => boolean) {
      if (!isRoutineDepositAmountMinor(amountMinor)) {
        return Promise.reject(new LocalKemerBetDepositError());
      }
      return begin(internalPlayerId, amountMinor, isFresh);
    },
    consumeExactRequest(method: string, rawUrl: string, postData: unknown) {
      // Consume before validation and before the route callback's first await. A malformed request
      // can burn an allowance, but no request can retain or reuse it.
      const selected = pending;
      pending = undefined;
      let fresh = false;
      try {
        fresh = selected?.isFresh() === true;
      } catch {
        fresh = false;
      }
      if (
        selected === undefined ||
        method !== 'POST' ||
        rawUrl !== DEPOSIT_URL ||
        !plainRecord(postData) ||
        !exactDataKeys(postData, ['playerId', 'amount', 'notes']) ||
        postData.playerId !== selected.internalPlayerId ||
        postData.amount !== selected.amountMinor / ETB_SCALE ||
        // The current KemerBet client normalizes an empty Notes field to JSON null.
        // Accept only the two representations of an empty note; non-empty notes stay blocked.
        (postData.notes !== '' && postData.notes !== null) ||
        !fresh
      ) {
        selected?.settle({ outcome: 'local_uncertain', providerResponseDigest: null });
        return undefined;
      }
      const consumed: ConsumedLocalKemerBetDepositAuthorization = Object.freeze({
        isFresh: selected.isFresh,
        settle: selected.settle,
      });
      return consumed;
    },
    clear() {
      const selected = active;
      pending = undefined;
      active = undefined;
      selected?.settle({ outcome: 'local_uncertain', providerResponseDigest: null });
    },
  });
}

async function exactlyOneVisible(locator: Locator): Promise<Locator | undefined> {
  const count = await locator.count();
  if (count > 20) unavailable();
  let selected: Locator | undefined;
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (!(await candidate.isVisible())) continue;
    if (selected !== undefined) unavailable();
    selected = candidate;
  }
  return selected;
}

async function requireEnabled(locator: Locator): Promise<Locator> {
  const selected = await exactlyOneVisible(locator);
  if (!selected || !(await selected.isEnabled())) unavailable();
  return selected;
}

async function waitForEnabledAuthenticatedControl(
  page: Page,
  locator: Locator,
  deadline?: number,
): Promise<Locator> {
  await waitUntil(async () => {
    await requireAuthenticatedAgentPage(page);
    const selected = await exactlyOneVisible(locator);
    return selected !== undefined && (await selected.isEnabled());
  }, deadline);
  await requireAuthenticatedAgentPage(page);
  return requireEnabled(locator);
}

async function anyVisible(page: Page, selector: string): Promise<boolean> {
  return (await exactlyOneVisible(page.locator(selector))) !== undefined;
}

async function requireAuthenticatedAgentPage(page: Page): Promise<void> {
  let current: URL;
  let expected: URL;
  try {
    current = new URL(page.url());
    expected = new URL(KEMERBET_AGENT_AUTHENTICATED_CANDIDATE_URL);
  } catch {
    return unavailable();
  }
  if (
    current.origin !== expected.origin ||
    (current.pathname !== expected.pathname && current.pathname !== `${expected.pathname}/`) ||
    current.search !== '' ||
    current.hash !== '' ||
    current.username !== '' ||
    current.password !== '' ||
    (await anyVisible(page, KEMERBET_LOCAL_SESSION_FAILURE_CAPTCHA_SELECTOR)) ||
    (await anyVisible(page, KEMERBET_LOCAL_SESSION_FAILURE_SIGN_IN_FORM_SELECTOR))
  ) {
    unavailable();
  }
}

async function waitUntil(check: () => Promise<boolean>, preflightDeadline?: number): Promise<void> {
  const deadline = Math.min(Date.now() + TIMEOUT_MS, preflightDeadline ?? Infinity);
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch {
      // Retry only DOM observation; no provider request occurs in this helper.
    }
    await new Promise((resolvePromise) =>
      setTimeout(resolvePromise, Math.min(100, Math.max(1, deadline - Date.now()))),
    );
  }
  unavailable();
}

function modalButton(page: Page, name: string): Locator {
  return page.locator('.ant-modal-content').getByRole('button', { name, exact: true });
}

async function searchSurfaceReady(page: Page): Promise<boolean> {
  const [findBy, input, find] = await Promise.all([
    exactlyOneVisible(page.locator(selectors.findBySelectedValue)),
    exactlyOneVisible(page.locator(selectors.playerIdInput)),
    exactlyOneVisible(modalButton(page, 'Find')),
  ]);
  if (!findBy && !input && !find) return false;
  if (!findBy || !input || !find) unavailable();
  if ((await findBy.innerText()).replace(/\s+/gu, ' ').trim() !== 'Player ID') unavailable();
  return true;
}

async function requireSearchOnlySurface(page: Page): Promise<void> {
  await requireAuthenticatedAgentPage(page);
  if (!(await searchSurfaceReady(page))) unavailable();
  const counts = await Promise.all([
    page.locator(selectors.lookupRoot).count(),
    page.locator(selectors.amountInput).count(),
    page.locator(selectors.notesInput).count(),
    modalButton(page, 'Transfer').count(),
  ]);
  if (counts.some((count) => count !== 0)) unavailable();
}

async function openSearchSurface(
  page: Page,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
  deadline?: number,
): Promise<void> {
  preflightTimeout(deadline);
  await requireAuthenticatedAgentPage(page);
  if (await searchSurfaceReady(page)) {
    await requireSearchOnlySurface(page);
    return;
  }
  let enabledDepositItem: Locator;
  try {
    let openAttempts = 0;
    let nextOpenAt = 0;
    let searchOpenedDuringRecovery = false;
    await waitUntil(async () => {
      await requireAuthenticatedAgentPage(page);
      if (await searchSurfaceReady(page)) {
        await requireSearchOnlySurface(page);
        searchOpenedDuringRecovery = true;
        return true;
      }
      const item = await uniqueVisibleMenuItemWithText(
        page,
        selectors.financialActionsMenu,
        'Deposit',
      );
      if (item !== undefined && (await item.isEnabled())) return true;
      // Identity rechecks or a provider rerender can close the dropdown after
      // a successful click. Reopen only while it is actually closed, with a
      // short settling interval so an opening animation cannot be toggled off.
      if (
        openAttempts < 3 &&
        Date.now() >= nextOpenAt &&
        (await page.locator(`${selectors.financialActionsMenu}:visible`).count()) === 0
      ) {
        const trigger = await exactlyOneVisible(page.locator(selectors.financialActionsTrigger));
        if (trigger && (await trigger.isEnabled())) {
          openAttempts += 1;
          nextOpenAt = Date.now() + 2_000;
          await trigger.click({ timeout: Math.min(3_000, preflightTimeout(deadline)) });
          reportPreflight(diagnostic, 'financial_actions_opened');
        }
      }
      return false;
    }, deadline);
    if (searchOpenedDuringRecovery) return;
    await requireAuthenticatedAgentPage(page);
    const item = await uniqueVisibleMenuItemWithText(
      page,
      selectors.financialActionsMenu,
      'Deposit',
    );
    if (!item || !(await item.isEnabled())) unavailable();
    enabledDepositItem = item;
  } catch {
    reportPreflight(diagnostic, 'deposit_menu_unavailable');
    throw new LocalKemerBetDepositError();
  }
  reportPreflight(diagnostic, 'deposit_menu_ready');
  try {
    await enabledDepositItem.click({ timeout: preflightTimeout(deadline) });
  } catch {
    reportPreflight(diagnostic, 'deposit_menu_click_failed');
    throw new LocalKemerBetDepositError();
  }
  reportPreflight(diagnostic, 'deposit_menu_selected');
  await requireAuthenticatedAgentPage(page);
  await (
    await waitForEnabledAuthenticatedControl(page, page.locator(selectors.toPlayerTile), deadline)
  ).click({ timeout: preflightTimeout(deadline) });
  reportPreflight(diagnostic, 'player_tile_selected');
  await waitUntil(async () => {
    await requireAuthenticatedAgentPage(page);
    return searchSurfaceReady(page);
  }, deadline);
  await requireSearchOnlySurface(page);
}

function exactLookupResponse(response: Response, playerId: string): boolean {
  try {
    const url = new URL(response.url());
    const request = response.request();
    const query = [...url.searchParams.entries()];
    return (
      url.origin === KEMERBET_AGENT_API_ORIGIN &&
      url.pathname === KEMERBET_AGENT_PLAYER_LOOKUP_PATH &&
      url.port === '' &&
      url.hash === '' &&
      query.length === 1 &&
      query[0]?.[0] === 'externalId' &&
      query[0]?.[1] === playerId &&
      request.method() === 'GET' &&
      request.redirectedFrom() === null &&
      request.redirectedTo() === null
    );
  } catch {
    return false;
  }
}

function privateInternalPlayer(
  body: Buffer,
  requestedPlayerId: string,
): {
  readonly internalPlayerId: number;
  readonly identities: readonly string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
  } catch {
    return unavailable();
  }
  if (!plainRecord(parsed) || !plainRecord(parsed.value)) unavailable();
  const value = parsed.value;
  if (
    !Number.isSafeInteger(value.id) ||
    (value.id as number) <= 0 ||
    value.externalId !== requestedPlayerId ||
    value.currencyCode !== 'ETB'
  ) {
    unavailable();
  }
  const identities = [...new Set([value.userName, value.email])].filter(
    (candidate): candidate is string =>
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      candidate === candidate.trim() &&
      Buffer.byteLength(candidate, 'utf8') <= 256 &&
      !/[\u0000-\u001f\u007f]/u.test(candidate),
  );
  if (identities.length < 1 || identities.length > 2) unavailable();
  return Object.freeze({ internalPlayerId: value.id as number, identities });
}

type PreparedSurfaceFailureStage = Extract<
  LocalKemerBetRoutinePreflightStage,
  | 'prepared_root_unavailable'
  | 'prepared_controls_unavailable'
  | 'prepared_identity_unavailable'
  | 'prepared_identity_mismatch'
  | 'prepared_currency_mismatch'
  | 'prepared_amount_mismatch'
  | 'prepared_notes_mismatch'
  | 'prepared_transfer_disabled'
  | 'prepared_surface_unavailable'
>;

async function inspectPreparedSurface(
  page: Page,
  identities: readonly string[],
  amountMinor: number,
): Promise<{ readonly transfer: Locator } | { readonly failure: PreparedSurfaceFailureStage }> {
  await requireAuthenticatedAgentPage(page);
  const root = await exactlyOneVisible(page.locator(selectors.lookupRoot));
  if (!root) return { failure: 'prepared_root_unavailable' };
  const amount = await exactlyOneVisible(page.locator(selectors.amountInput));
  const notes = await exactlyOneVisible(page.locator(selectors.notesInput));
  const transfer = await exactlyOneVisible(modalButton(page, 'Transfer'));
  if (!amount || !notes || !transfer || !(await amount.isEnabled()) || !(await notes.isEnabled())) {
    return { failure: 'prepared_controls_unavailable' };
  }
  const identity = await exactlyOneVisible(root.locator(selectors.resolvedIdentity));
  const currency = await exactlyOneVisible(root.locator(selectors.currencyCode));
  if (!identity || !currency) return { failure: 'prepared_identity_unavailable' };
  if (!identities.includes((await identity.innerText()).trim())) {
    return { failure: 'prepared_identity_mismatch' };
  }
  if ((await currency.innerText()).trim() !== 'ETB') {
    return { failure: 'prepared_currency_mismatch' };
  }
  // The input may insert canonical thousands separators or omit a zero fraction.
  // Its displayed numeric value must still equal the immutable leased amount exactly.
  if (!exactKemerBetAmountInputMatches(await amount.inputValue(), amountMinor)) {
    return { failure: 'prepared_amount_mismatch' };
  }
  if ((await notes.inputValue()) !== '') return { failure: 'prepared_notes_mismatch' };
  if (!(await transfer.isEnabled())) return { failure: 'prepared_transfer_disabled' };
  return { transfer };
}

async function verifyPreparedSurface(
  page: Page,
  identities: readonly string[],
  amountMinor: number,
  waitForReady = false,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
  deadline?: number,
): Promise<Locator> {
  if (!waitForReady) {
    const observed = await inspectPreparedSurface(page, identities, amountMinor);
    if ('failure' in observed) {
      reportPreflight(diagnostic, observed.failure);
      unavailable(observed.failure);
    }
    return observed.transfer;
  }
  let failure: PreparedSurfaceFailureStage = 'prepared_surface_unavailable';
  let transfer: Locator | undefined;
  try {
    await waitUntil(async () => {
      const observed = await inspectPreparedSurface(page, identities, amountMinor);
      if ('failure' in observed) {
        failure = observed.failure;
        return false;
      }
      transfer = observed.transfer;
      return true;
    }, deadline);
  } catch {
    reportPreflight(diagnostic, failure);
    unavailable(failure);
  }
  if (!transfer) unavailable();
  return transfer;
}

/**
 * Prepares the exact Player and amount before requesting final authority, then performs at most
 * one guarded click. The internal numeric Player key remains in this closure and is never logged.
 */
export async function executeExactOneUseLocalKemerBetDeposit(
  page: Page,
  playerId: string,
  lookupAuthorization: MutableLocalKemerBetLookupAuthorization,
  depositAuthorization: MutableLocalKemerBetDepositAuthorization,
  acquireFinalAction: () => Promise<LocalKemerBetFinalAction>,
): Promise<LocalKemerBetDepositDispatchOutcome> {
  return executeLocalDepositForAmount(
    page,
    playerId,
    PILOT_AMOUNT_MINOR,
    lookupAuthorization,
    depositAuthorization,
    acquireFinalAction,
  );
}

/** Separate from the fixed-25-ETB v2 entry point; requires an exact routine fence binding. */
export async function executeRoutineOneUseLocalKemerBetDeposit(
  page: Page,
  playerId: string,
  amountMinor: number,
  lookupAuthorization: MutableLocalKemerBetLookupAuthorization,
  depositAuthorization: MutableLocalKemerBetDepositAuthorization,
  acquireFinalAction: () => Promise<LocalKemerBetRoutineFinalAction>,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
  preflightDeadline?: number,
): Promise<LocalKemerBetRoutineDepositDispatchOutcome> {
  if (!isRoutineDepositAmountMinor(amountMinor)) unavailable();
  let privatePlayerIdentities: readonly string[] = [];
  const outcome = await executeLocalDepositForAmount(
    page,
    playerId,
    amountMinor,
    lookupAuthorization,
    depositAuthorization,
    async () => {
      const authority = await acquireFinalAction();
      if (authority.playerId !== playerId || authority.amountMinor !== amountMinor) unavailable();
      return authority;
    },
    diagnostic,
    (identities) => {
      privatePlayerIdentities = identities;
    },
    async () => {
      const dialogs = page.locator('.ant-modal-content');
      const count = await dialogs.count();
      if (count > 20) unavailable();
      for (let index = 0; index < count; index += 1) {
        const dialog = dialogs.nth(index);
        if (
          (await dialog.isVisible()) &&
          (await exactlyOneVisible(dialog.getByText('Transfer Successful!', { exact: true })))
        )
          unavailable();
      }
    },
    preflightDeadline,
  );
  if (outcome.outcome !== 'submission_attempted') return outcome;
  if (privatePlayerIdentities.length < 1) unavailable();
  const expectedCredits = exactAmountRenderings(amountMinor).map(
    (amount) => `Player Balance +${amount} ETB Success`,
  );
  let verifiedResultText: string | undefined;
  try {
    await waitUntil(async () => {
      await requireAuthenticatedAgentPage(page);
      const dialogs = page.locator('.ant-modal-content');
      const count = await dialogs.count();
      if (count > 20) unavailable();
      let matched = false;
      let successDialogs = 0;
      for (let index = 0; index < count; index += 1) {
        const dialog = dialogs.nth(index);
        if (!(await dialog.isVisible())) continue;
        const title = await exactlyOneVisible(
          dialog.getByText('Transfer Successful!', { exact: true }),
        );
        if (!title) continue;
        successDialogs += 1;
        if (successDialogs > 1) unavailable();
        let creditFound = false;
        for (const expectedCredit of expectedCredits) {
          const credit = await exactlyOneVisible(dialog.getByText(expectedCredit, { exact: true }));
          if (credit !== undefined) {
            if (creditFound) unavailable();
            creditFound = true;
          }
        }
        const dialogText = await dialog.innerText();
        matched =
          creditFound ||
          exactKemerBetSuccessTableMatches(dialogText, privatePlayerIdentities, amountMinor);
        if (matched) verifiedResultText = dialogText;
      }
      return matched;
    });
  } catch {
    reportPreflight(diagnostic, 'success_modal_unavailable');
    return Object.freeze({
      outcome: 'local_uncertain',
      providerResponseDigest: outcome.providerResponseDigest,
    });
  }
  if (verifiedResultText === undefined) unavailable();
  verifiedRoutineSuccessResults.set(page, successResultDigest(verifiedResultText));
  reportPreflight(diagnostic, 'success_modal_confirmed');
  return Object.freeze({ ...outcome, exactPlayerCreditMatch: true });
}

/** Dismiss only the result that was already verified and durably settled by the worker. */
export async function dismissRoutineSuccessModal(page: Page): Promise<void> {
  await requireAuthenticatedAgentPage(page);
  const expectedDigest = verifiedRoutineSuccessResults.get(page);
  if (!expectedDigest) unavailable();
  const dialogs = page.locator('.ant-modal-content');
  const count = await dialogs.count();
  if (count > 20) unavailable();
  let successDialog: Locator | undefined;
  for (let index = 0; index < count; index += 1) {
    const dialog = dialogs.nth(index);
    if (!(await dialog.isVisible())) continue;
    if (await exactlyOneVisible(dialog.getByText('Transfer Successful!', { exact: true }))) {
      if (successDialog) unavailable();
      successDialog = dialog;
    }
  }
  if (!successDialog) unavailable();
  if (successResultDigest(await successDialog.innerText()) !== expectedDigest) unavailable();
  const close = await requireEnabled(
    successDialog.getByRole('button', { name: 'Close', exact: true }),
  );
  await close.click({ timeout: 3_000 });
  await successDialog
    .getByText('Transfer Successful!', { exact: true })
    .waitFor({ state: 'hidden', timeout: 3_000 });
  verifiedRoutineSuccessResults.delete(page);
}

async function executeLocalDepositForAmount(
  page: Page,
  playerId: string,
  amountMinor: number,
  lookupAuthorization: MutableLocalKemerBetLookupAuthorization,
  depositAuthorization: MutableLocalKemerBetDepositAuthorization,
  acquireFinalAction: () => Promise<LocalKemerBetFinalAction>,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
  onPlayerPrepared?: (identities: readonly string[]) => void,
  beforeFinalAction?: () => Promise<void>,
  preflightDeadline?: number,
): Promise<LocalKemerBetDepositDispatchOutcome> {
  const { privatePlayer } = await prepareLocalDepositForAmount(
    page,
    playerId,
    amountMinor,
    lookupAuthorization,
    diagnostic,
    preflightDeadline,
  );
  onPlayerPrepared?.(privatePlayer.identities);
  await beforeFinalAction?.();
  preflightTimeout(preflightDeadline);
  // The server/database fence is intentionally requested only after the page is fully prepared.
  reportPreflight(diagnostic, 'final_action_requested');
  const finalAction = await acquireFinalAction();
  reportPreflight(diagnostic, 'final_action_fenced');
  const transfer = await verifyPreparedSurface(
    page,
    privatePlayer.identities,
    amountMinor,
    false,
    diagnostic,
  );
  reportPreflight(diagnostic, 'post_fence_surface_verified');
  if (finalAction.isFresh() !== true) {
    reportPreflight(diagnostic, 'final_action_expired');
    unavailable();
  }
  let routeOutcome: Promise<LocalKemerBetDepositDispatchOutcome>;
  try {
    routeOutcome =
      amountMinor === PILOT_AMOUNT_MINOR
        ? depositAuthorization.begin(privatePlayer.internalPlayerId, finalAction.isFresh)
        : depositAuthorization.beginRoutine(
            privatePlayer.internalPlayerId,
            amountMinor,
            finalAction.isFresh,
          );
  } catch {
    reportPreflight(diagnostic, 'route_authorization_unavailable');
    unavailable();
  }
  let routeTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    reportPreflight(diagnostic, 'transfer_click_requested');
    await transfer.click({ timeout: TIMEOUT_MS });
    reportPreflight(diagnostic, 'transfer_click_completed');
    const outcome = await Promise.race([
      routeOutcome,
      new Promise<LocalKemerBetDepositDispatchOutcome>((resolve) => {
        routeTimeout = setTimeout(() => {
          depositAuthorization.clear();
          resolve({ outcome: 'local_uncertain', providerResponseDigest: null });
        }, TIMEOUT_MS);
        routeTimeout.unref();
      }),
    ]);
    reportPreflight(
      diagnostic,
      outcome.outcome === 'submission_attempted'
        ? 'provider_route_submission_attempted'
        : 'provider_route_uncertain',
    );
    return outcome;
  } catch {
    reportPreflight(diagnostic, 'transfer_click_uncertain');
    depositAuthorization.clear();
    await routeOutcome.catch(() => undefined);
    return Object.freeze({ outcome: 'local_uncertain', providerResponseDigest: null });
  } finally {
    if (routeTimeout !== undefined) clearTimeout(routeTimeout);
  }
}

async function prepareLocalDepositForAmount(
  page: Page,
  playerId: string,
  amountMinor: number,
  lookupAuthorization: MutableLocalKemerBetLookupAuthorization,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
  deadline?: number,
): Promise<{
  readonly privatePlayer: {
    readonly internalPlayerId: number;
    readonly identities: readonly string[];
  };
}> {
  if (!PLAYER_ID_PATTERN.test(playerId)) unavailable();
  const amountText = localDepositAmountText(amountMinor);
  reportPreflight(diagnostic, 'preflight_started');
  await openSearchSurface(page, diagnostic, deadline);
  reportPreflight(diagnostic, 'search_surface_ready');
  const input = await requireEnabled(page.locator(selectors.playerIdInput));
  await input.fill('', { timeout: preflightTimeout(deadline) });
  await input.pressSequentially(playerId, { delay: 10, timeout: preflightTimeout(deadline) });
  if ((await input.inputValue()) !== playerId) unavailable();
  await input.blur({ timeout: preflightTimeout(deadline) });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  await requireSearchOnlySurface(page);
  const find = await requireEnabled(modalButton(page, 'Find'));
  await find.click({ trial: true, timeout: preflightTimeout(deadline) });

  await requireSearchOnlySurface(page);
  const finalInput = await requireEnabled(page.locator(selectors.playerIdInput));
  if ((await finalInput.inputValue()) !== playerId) unavailable();
  const exactFind = await requireEnabled(modalButton(page, 'Find'));

  let responsePromise: Promise<Response> | undefined;
  let body: Buffer | undefined;
  let privatePlayer:
    { readonly internalPlayerId: number; readonly identities: readonly string[] } | undefined;
  reportPreflight(diagnostic, 'player_lookup_started');
  lookupAuthorization.begin(playerId);
  try {
    responsePromise = page.waitForResponse((response) => exactLookupResponse(response, playerId), {
      timeout: preflightTimeout(deadline),
    });
    await exactFind.click({ timeout: preflightTimeout(deadline) });
    const response = await responsePromise;
    body = await response.body();
    if (
      !validateKemerBetReadOnlyPlayerLookupResponse({
        body,
        requestedPlayerId: playerId,
        statusCode: response.status(),
      })
    ) {
      unavailable();
    }
    privatePlayer = privateInternalPlayer(body, playerId);
  } catch {
    void responsePromise?.catch(() => undefined);
    unavailable();
  } finally {
    body?.fill(0);
    lookupAuthorization.clear();
  }
  if (!privatePlayer) unavailable();
  reportPreflight(diagnostic, 'player_lookup_verified');

  const amount = await waitForEnabledAuthenticatedControl(
    page,
    page.locator(selectors.amountInput),
    deadline,
  );
  const notes = await waitForEnabledAuthenticatedControl(
    page,
    page.locator(selectors.notesInput),
    deadline,
  );
  if ((await amount.inputValue()) !== '' || (await notes.inputValue()) !== '') unavailable();
  await amount.fill(amountText, { timeout: preflightTimeout(deadline) });
  await notes.fill('', { timeout: preflightTimeout(deadline) });
  reportPreflight(diagnostic, 'amount_fields_filled');
  const trialTransfer = await verifyPreparedSurface(
    page,
    privatePlayer.identities,
    amountMinor,
    true,
    diagnostic,
    deadline,
  );
  reportPreflight(diagnostic, 'prepared_surface_verified');
  await trialTransfer.click({ trial: true, timeout: preflightTimeout(deadline) });
  reportPreflight(diagnostic, 'amount_prepared');
  return Object.freeze({ privatePlayer });
}

/** Read-only Player lookup and local amount preparation. No fence or transfer is reachable here. */
export async function rehearseNoMoneyRoutineDepositPreflight(
  page: Page,
  playerId: string,
  amountMinor: number,
  lookupAuthorization: MutableLocalKemerBetLookupAuthorization,
  diagnostic?: LocalKemerBetRoutinePreflightReporter,
): Promise<void> {
  await prepareLocalDepositForAmount(page, playerId, amountMinor, lookupAuthorization, diagnostic);
  reportPreflight(diagnostic, 'no_money_rehearsal_completed');
}
