import type { TelegramPrivateActionResult } from '@fetanagent/contracts';

import type { PrivateTelegramMenu } from './private-menu.js';
import {
  ONEWIN_ACCOUNT_INPUT_POLICY,
  parseStandalonePlatformAccountId,
} from './platform-account-input.js';
import { loadTelegramPlatformPlayLink } from './telegram-play-link.js';
import { loadTelegramWithdrawalContact } from './telegram-withdrawal-contact.js';

export const ONEWIN_PLATFORM_CODE = 'onewin';
export const ONEWIN_CBE_BANK_V2_RETRY_TEXT =
  '⚠️ I couldn’t confirm this CBE Bank receipt yet. Send the receipt link or full bank SMS. If you already paid, contact /support. We’ll update you here.';
export const ONEWIN_USER_ID_INPUT_TEXT = '🎮 Send your 1win User ID.';
/** Deliberately distinct from the existing KemerBet callback and gated off by default. */
export const TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA = 'onewin.deposit.v1';
/** A signed begin action handles this only when the 1win customer flow is enabled. */
export const TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA = 'onewin.user_id.begin.v1';
export const TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA = 'onewin.user_id.change.v1';
export const TELEGRAM_ONEWIN_MENU_CALLBACK_DATA = 'onewin.menu.v1';
export const TELEGRAM_KEMERBET_MENU_CALLBACK_DATA = 'platform.kemerbet.v1';
export const KEMERBET_SWITCH_BUTTON_TEXT = '🔄 Switch to KemerBet';
export const TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA = Object.freeze({
  telebirr: 'onewin.method.telebirr.v1',
  cbe_birr: 'onewin.method.cbe_birr.v1',
  cbe_bank: 'onewin.method.cbe_bank.v1',
});

export type OnewinPaymentProviderCode = keyof typeof TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA;
export function onewinPaymentProviderFromCallback(
  value: unknown,
): OnewinPaymentProviderCode | undefined {
  if (typeof value !== 'string') return undefined;
  return (Object.keys(TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA) as OnewinPaymentProviderCode[]).find(
    (code) => TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA[code] === value,
  );
}
const ONEWIN_METHOD_ORDER: readonly OnewinPaymentProviderCode[] = [
  'telebirr',
  'cbe_birr',
  'cbe_bank',
];
const ONEWIN_METHOD_LABELS: Readonly<Record<OnewinPaymentProviderCode, string>> = Object.freeze({
  telebirr: 'TeleBirr',
  cbe_birr: 'CBE Birr',
  cbe_bank: 'CBE Bank',
});

const ONEWIN_NUMERIC_USER_ID = /^[1-9][0-9]{0,14}$/u;

/** Includes mistyped numeric IDs so active capture can give guidance before KemerBet routing. */
export function isPotentialOnewinUserIdText(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    text.length <= 128 &&
    (parseStandalonePlatformAccountId(text, ONEWIN_PLATFORM_CODE, ONEWIN_ACCOUNT_INPUT_POLICY) !==
      undefined ||
      /^(?:(?:my[ \t]+)?user[ \t]+id[ \t]*(?::[ \t]*|[ \t]+))?`?[0-9]{1,20}`?$/iu.test(text.trim()))
  );
}

/** Guard every remaining private text or media update before legacy KemerBet proof intake. */
export function isPotentialOnewinPaymentMaterial(input: {
  readonly text: unknown;
  readonly hasMedia: boolean;
  readonly isReply: boolean;
}): boolean {
  if (input.hasMedia || input.isReply) return true;
  // A payment reference can be all letters. Keyword and digit heuristics would allow it to
  // fall through to the live KemerBet parser while a 1win payment session is active.
  return typeof input.text === 'string' && input.text.trim().length > 0;
}

export type OnewinUserIdPurpose = 'selection' | 'correction';
export type OnewinUserIdInputState =
  | { readonly kind: 'awaiting_user_id'; readonly purpose: OnewinUserIdPurpose }
  | {
      readonly kind: 'awaiting_confirmation';
      readonly purpose: OnewinUserIdPurpose;
      readonly candidateUserId: string;
    };

export type OnewinUserIdInputResult =
  | {
      readonly kind: 'invalid_input';
      readonly state: OnewinUserIdInputState;
      readonly text: string;
    }
  | {
      readonly kind: 'confirmation_needed';
      readonly state: OnewinUserIdInputState;
      readonly text: string;
    }
  | { readonly kind: 'mismatch'; readonly state: OnewinUserIdInputState; readonly text: string }
  | {
      readonly kind: 'customer_confirmed';
      readonly purpose: OnewinUserIdPurpose;
      readonly userId: string;
      readonly text: string;
    };

/**
 * Pure presentation reducer. The caller must load and persist the state through an authenticated,
 * versioned server action; bot process memory is not a durable account selection. Confirmation
 * attests only what the customer typed, never that 1win has validated the account.
 */
export function reduceOnewinUserIdInput(
  state: OnewinUserIdInputState,
  text: unknown,
): OnewinUserIdInputResult {
  if (state.kind === 'awaiting_user_id') {
    const userId = parseStandalonePlatformAccountId(
      text,
      ONEWIN_PLATFORM_CODE,
      ONEWIN_ACCOUNT_INPUT_POLICY,
    );
    if (!userId || !ONEWIN_NUMERIC_USER_ID.test(userId))
      return {
        kind: 'invalid_input',
        state,
        text: 'That User ID doesn’t look right. Send 1–15 digits, starting with 1–9.',
      };
    return {
      kind: 'confirmation_needed',
      state: { kind: 'awaiting_confirmation', purpose: state.purpose, candidateUserId: userId },
      text: 'Send the same 1win User ID once more.',
    };
  }

  if (
    state.kind !== 'awaiting_confirmation' ||
    !ONEWIN_NUMERIC_USER_ID.test(state.candidateUserId)
  ) {
    throw new Error('The 1win User ID confirmation state is invalid.');
  }
  // The second entry must be a deliberate standalone ID, not an ID embedded in proof text.
  const confirmation = typeof text === 'string' ? text.trim() : '';
  if (!ONEWIN_NUMERIC_USER_ID.test(confirmation))
    return {
      kind: 'invalid_input',
      state,
      text: 'Send the same 1win User ID once more. You can send your receipt after this step.',
    };
  if (confirmation !== state.candidateUserId)
    return {
      kind: 'mismatch',
      state: { kind: 'awaiting_user_id', purpose: state.purpose },
      text: 'Those User IDs don’t match. Please send your 1win User ID again.',
    };
  return {
    kind: 'customer_confirmed',
    purpose: state.purpose,
    userId: confirmation,
    text:
      state.purpose === 'selection'
        ? '✅ User ID received.'
        : '✅ Corrected User ID received. We’ll update you here.',
  };
}

export interface OnewinMenuOptions {
  /** True only after the authenticated server returns a durable, customer-confirmed 1win ID. */
  readonly customerConfirmedUserId: string;
  /** An explicit route admission check must opt in before the Deposit button can appear. */
  readonly depositRouteReady?: boolean;
  /** Current server-checked source readiness and Owner method switches. */
  readonly availableProviderCodes?: readonly OnewinPaymentProviderCode[];
  readonly supportContactUrl: string | undefined;
  readonly fetchDestination?: typeof fetch;
  readonly fetchContact?: typeof fetch;
}

function checkedAvailableMethods(
  value: readonly OnewinPaymentProviderCode[] | undefined,
): readonly OnewinPaymentProviderCode[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > ONEWIN_METHOD_ORDER.length ||
    value.some((code) => !ONEWIN_METHOD_ORDER.includes(code)) ||
    new Set(value).size !== value.length
  )
    throw new Error('Invalid 1win payment method availability.');
  return ONEWIN_METHOD_ORDER.filter((code) => value.includes(code));
}

/** The active method list must come from server-side route admission, never from a receipt. */
export function buildOnewinPaymentMethodMenu(
  availableProviderCodes: readonly OnewinPaymentProviderCode[],
): PrivateTelegramMenu {
  const methods = checkedAvailableMethods(availableProviderCodes);
  return {
    text:
      methods.length === 0
        ? '⚠️ 1win deposits are unavailable right now. Please contact /support if you already paid.'
        : 'Choose a payment method for your 1win deposit (100–25,000 ETB).',
    buttons: [
      ...methods.map((code) => ({
        text: ONEWIN_METHOD_LABELS[code],
        callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA[code],
      })),
      { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
    ],
  };
}

/** A fresh signed menu read controls which methods can be shown; this does not start a payment. */
export function presentOnewinDepositChoices(
  result: Extract<
    TelegramPrivateActionResult,
    { readonly outcome: 'onewin_menu' | 'onewin_unavailable' }
  >,
): Exclude<OnewinActionPresentation, { readonly kind: 'deferred' }> {
  if (result.outcome === 'onewin_unavailable')
    return {
      kind: 'support',
      text: '⚠️ 1win deposits are unavailable right now. If you already paid, contact /support.',
    };
  if (result.selectedUserId === null)
    return {
      kind: 'menu',
      menu: {
        text: '🎮 Send your 1win User ID to continue.',
        buttons: [
          { text: '➕ Add User ID', callbackData: TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA },
          { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
        ],
      },
    };
  return { kind: 'menu', menu: buildOnewinPaymentMethodMenu(result.availableProviderCodes) };
}

/** Read-only menu construction. Play and Withdraw use existing Owner-managed destinations. */
export async function buildOnewinAccountMenu(
  options: OnewinMenuOptions,
): Promise<PrivateTelegramMenu> {
  if (!ONEWIN_NUMERIC_USER_ID.test(options.customerConfirmedUserId))
    throw new Error('A confirmed 1win User ID is required.');
  const availableMethods = checkedAvailableMethods(options.availableProviderCodes);
  const [playUrl, withdrawalUrl] = await Promise.all([
    loadTelegramPlatformPlayLink(
      ONEWIN_PLATFORM_CODE,
      options.supportContactUrl,
      options.fetchDestination,
    ),
    loadTelegramWithdrawalContact(options.supportContactUrl, options.fetchContact),
  ]);
  return {
    text: `🎮 1win User ID: ${options.customerConfirmedUserId}`,
    buttons: [
      ...(options.depositRouteReady === true && availableMethods.length > 0
        ? [{ text: '💰 Deposit', callbackData: TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA }]
        : []),
      {
        text: '✏️ Change User ID',
        callbackData: TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
      },
      ...(playUrl ? [{ text: '▶️ Play', url: playUrl }] : []),
      ...(withdrawalUrl ? [{ text: '💸 Withdraw', url: withdrawalUrl }] : []),
      { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
    ],
  };
}

type OnewinPrivateActionResult = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: `onewin_${string}` }
>;

type PresentableOnewinPrivateActionResult = Exclude<
  OnewinPrivateActionResult,
  {
    readonly outcome:
      | 'onewin_capture_probe'
      | 'onewin_payment_session_probe'
      | 'onewin_payment_session_descriptor'
      | 'onewin_media_enqueued'
      | 'onewin_combined_media_enqueued'
      | 'onewin_media_binding'
      | 'onewin_media_none'
      | 'onewin_media_delivery'
      | 'onewin_combined_media_delivery'
      | 'onewin_outcome_none'
      | 'onewin_outcome_delivery'
      | 'onewin_outcome_completed';
  }
>;

export function isOnewinPrivateActionResult(
  result: TelegramPrivateActionResult,
): result is PresentableOnewinPrivateActionResult {
  return (
    result.outcome.startsWith('onewin_') &&
    result.outcome !== 'onewin_capture_probe' &&
    result.outcome !== 'onewin_payment_session_probe' &&
    result.outcome !== 'onewin_payment_session_descriptor' &&
    result.outcome !== 'onewin_media_enqueued' &&
    result.outcome !== 'onewin_media_binding' &&
    result.outcome !== 'onewin_media_none' &&
    result.outcome !== 'onewin_media_delivery' &&
    result.outcome !== 'onewin_combined_media_enqueued' &&
    result.outcome !== 'onewin_combined_media_delivery' &&
    result.outcome !== 'onewin_outcome_none' &&
    result.outcome !== 'onewin_outcome_delivery' &&
    result.outcome !== 'onewin_outcome_completed'
  );
}

export type OnewinActionPresentation =
  | { readonly kind: 'menu'; readonly menu: PrivateTelegramMenu }
  | { readonly kind: 'deferred' }
  | { readonly kind: 'message' | 'support'; readonly text: string };

/** Render only API-validated, server-owned 1win state; no bot-local selection is trusted. */
export async function presentOnewinPrivateActionResult(
  result: PresentableOnewinPrivateActionResult,
  options: Pick<OnewinMenuOptions, 'supportContactUrl' | 'fetchDestination' | 'fetchContact'> & {
    readonly now?: Date;
  },
): Promise<OnewinActionPresentation> {
  switch (result.outcome) {
    case 'onewin_menu':
      if (result.selectedUserId === null)
        return {
          kind: 'menu',
          menu: {
            text: '🎮 Send your 1win User ID to continue.',
            buttons: [
              { text: '➕ Add User ID', callbackData: TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA },
              {
                text: KEMERBET_SWITCH_BUTTON_TEXT,
                callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA,
              },
            ],
          },
        };
      return {
        kind: 'menu',
        menu: await buildOnewinAccountMenu({
          ...options,
          customerConfirmedUserId: result.selectedUserId,
          depositRouteReady: true,
          availableProviderCodes: result.availableProviderCodes,
        }),
      };
    case 'onewin_user_id_prompt':
      return {
        kind: 'message',
        text:
          result.purpose === 'correction'
            ? '🎮 Send your correct 1win User ID.'
            : ONEWIN_USER_ID_INPUT_TEXT,
      };
    case 'onewin_user_id_confirmation_needed':
      return { kind: 'message', text: 'Send the same 1win User ID once more.' };
    case 'onewin_user_id_mismatch':
      return {
        kind: 'message',
        text: 'Those User IDs don’t match. Please send your 1win User ID again.',
      };
    case 'onewin_user_id_received':
      if (result.purpose === 'correction')
        return { kind: 'message', text: '✅ Corrected User ID received. We’ll update you here.' };
      return {
        kind: 'menu',
        menu: await buildOnewinAccountMenu({
          ...options,
          customerConfirmedUserId: result.userId,
          depositRouteReady: true,
          availableProviderCodes: result.availableProviderCodes,
        }),
      };
    case 'onewin_payment_destination': {
      if (Date.parse(result.paymentDeadline) <= (options.now ?? new Date()).getTime())
        return {
          kind: 'support',
          text: '⚠️ This 1win payment request expired. Please contact /support if you already paid.',
        };
      return {
        kind: 'message',
        text: [
          '💰 1win deposit',
          'Send 100–25,000 ETB to:',
          result.providerName,
          `👤 Name: ${result.receiverAccountHolderName}`,
          `📱 Number: ${result.receiverAccountReference}`,
          `🎮 1win User ID: ${result.selectedUserId}`,
          `Pay before ${new Intl.DateTimeFormat('en-US', {
            timeZone: 'Africa/Addis_Ababa',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
          }).format(new Date(result.paymentDeadline))} (Ethiopia time).`,
          'Check the receiver name before paying.',
          'After paying, send your receipt or reference here.',
          ...(result.providerCode === 'cbe_bank'
            ? ['For CBE Bank, send the receipt link or full bank SMS.']
            : []),
        ].join('\n'),
      };
    }
    case 'onewin_combined_destination': {
      if (Date.parse(result.paymentDeadline) <= (options.now ?? new Date()).getTime())
        return {
          kind: 'support',
          text: '⚠️ This 1win payment request expired. Please contact /support if you already paid.',
        };
      const deadline = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Addis_Ababa',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(new Date(result.paymentDeadline));
      return {
        kind: 'message',
        text: [
          '💰 1win deposit',
          'Send 100–25,000 ETB using one method.',
          ...result.receivers.flatMap((receiver) => [
            '',
            receiver.providerName,
            `Name: ${receiver.receiverAccountHolderName}`,
            `Number: ${receiver.receiverAccountReference}`,
          ]),
          '',
          `🎮 1win User ID: ${result.selectedUserId}`,
          `Pay before ${deadline} (Ethiopia time).`,
          'Check the receiver name before paying.',
          'After paying, send your receipt or reference here.',
          ...(result.receivers.some((receiver) => receiver.providerCode === 'cbe_bank')
            ? ['For CBE Bank, send the receipt link or full bank SMS.']
            : []),
        ].join('\n'),
      };
    }
    case 'onewin_payment_candidate_received':
      // Candidate intake is not authoritative payment verification or a final Owner decision.
      if (result.status === 'source_unavailable')
        return {
          kind: 'support',
          text: '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
        };
      if (
        result.status === 'duplicate_review' ||
        result.status === 'duplicate_payment' ||
        result.duplicateState !== 'none'
      ) {
        if (result.requestReplayed === false) return { kind: 'deferred' };
        return {
          kind: 'support',
          text: '⚠️ This reference is already used or being reviewed. Do not pay again. Contact /support.',
        };
      }
      return { kind: 'message', text: '⏳ Payment details received. We’ll update you here.' };
    case 'onewin_cbe_bank_v2_reference_needed':
      return {
        kind: 'support',
        text: ONEWIN_CBE_BANK_V2_RETRY_TEXT,
      };
    case 'onewin_payment_proof_invalid':
      return {
        kind: 'support',
        text: '⚠️ I couldn’t use that payment proof. If you already paid, keep your receipt and contact /support.',
      };
    case 'onewin_unavailable':
      return {
        kind: 'support',
        text: '⚠️ 1win is unavailable right now. If you already paid, contact /support.',
      };
  }
}
