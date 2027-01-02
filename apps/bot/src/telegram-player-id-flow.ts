import {
  formatTelegramDepositProofStatusCallback,
  formatTelegramDepositProofTrackingHandle,
  type CustomerDepositStatusProjection,
  type TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { DEFAULT_LOCALE, message } from '@fetanagent/i18n';

import {
  TELEGRAM_CBE_BANK_PDF_ALTERNATE_TEXT,
  TELEGRAM_CBE_BANK_ORIGINAL_PLAYER_PENDING_TEXT,
  TELEGRAM_CBE_BANK_SUPPORT_UNAVAILABLE_TEXT,
  TELEGRAM_CBE_BANK_V2_ALTERNATE_TEXT,
  TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT,
  TELEGRAM_PAYMENT_ALREADY_CLOSED_TEXT,
  TELEGRAM_PAYMENT_ALREADY_CREDITED_TEXT,
  TELEGRAM_PAYMENT_ALREADY_RECORDED_TEXT,
  TELEGRAM_PAYMENT_ALREADY_SUBMITTED_OTHER_TEXT,
  TELEGRAM_PAYMENT_ALREADY_SUBMITTED_WAIT_TEXT,
  TELEGRAM_PAYMENT_ALREADY_USED_TEXT,
  TELEGRAM_PAYMENT_RECEIVED_TEXT,
} from './telegram-customer-copy.js';
import {
  renderPlayerRegistrationMenu,
  renderTelegramOutcomeActions,
  type PrivateTelegramMenu,
} from './private-menu.js';
import {
  buildTelegramTelebirrPaymentPrompt,
  buildTelegramCbeSmsPaymentPrompt,
  buildTelegramCombinedPaymentPrompt,
  toTelegramLocalReceiverNumber,
  TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA,
  TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
} from './telegram-guided-deposit.js';

export type TelegramPlayerIdFlowPresentation =
  | { readonly kind: 'deferred' }
  | { readonly kind: 'menu'; readonly menu: PrivateTelegramMenu }
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'support'; readonly text: string }
  | {
      readonly kind: 'prompt';
      readonly text: string;
    };

export interface TelegramPlayerIdFlowContext {
  readonly selectedPlayerId?: string;
  readonly playerValidationEnabled?: boolean;
  readonly receiverSmsCandidateEnabled?: boolean;
  readonly unavailableProofProviderCode?: 'telebirr' | 'cbe_birr' | 'cbe_bank';
}

export const TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT =
  '⚠️ Deposit status is unavailable. Please try again shortly.';

function customerReceiverName(providerCode: string, officialName: string): string {
  return providerCode === 'cbe_bank' && officialName === 'Bizuayehu Alemayehu Asefa'
    ? 'Bizuayehu Alemayehu'
    : officialName;
}

function formatTelegramDepositStatus(status: CustomerDepositStatusProjection): string {
  const icon =
    status.tone === 'success'
      ? '✅'
      : status.label === 'Could not confirm' ||
          status.label === 'Expired' ||
          status.label === 'Cancelled'
        ? '❌'
        : status.tone === 'attention'
          ? '⚠️'
          : status.tone === 'working'
            ? '⏳'
            : 'ℹ️';
  return `${icon} ${status.label}`;
}

/** Attach the next deposit action to payment replies that use the menu. */
function depositReply(text: string): TelegramPlayerIdFlowPresentation {
  return { kind: 'menu', menu: { text, buttons: renderTelegramOutcomeActions() } };
}

/**
 * Maps the API's deliberately small, non-sensitive result union to English-only Telegram copy.
 * Only the compact tracking handle is shown for payment state. The customer's selected Player ID
 * may be echoed in their private chat; raw database UUIDs and credentials are excluded.
 */
export function presentTelegramPlayerIdFlowResult(
  result: TelegramPrivateActionResult,
  context: TelegramPlayerIdFlowContext = {},
): TelegramPlayerIdFlowPresentation {
  switch (result.outcome) {
    case 'referral_overview':
    case 'referral_payout_preview':
    case 'referral_payout_request':
      throw new Error('Referral results use the dedicated private referral screen.');
    case 'deposit_outcome_none':
    case 'deposit_outcome_delivery':
    case 'deposit_outcome_completed':
    case 'receiver_sms_screenshot_reference_probe':
    case 'player_validation_outcome_none':
    case 'player_validation_outcome_delivery':
    case 'player_validation_outcome_completed':
    case 'referral_notification_none':
    case 'referral_notification_delivery':
    case 'referral_notification_completed':
    case 'deposit_temporary_recorded':
    case 'deposit_temporary_cancelled':
    case 'deposit_temporary_cleanup_none':
    case 'deposit_temporary_cleanup_delivery':
    case 'deposit_temporary_cleanup_completed':
    case 'deposit_media_enqueued':
    case 'deposit_media_none':
    case 'deposit_media_delivery':
    case 'deposit_media_completed':
    case 'payment_instruction_recorded':
    case 'payment_instruction_expiry_none':
    case 'payment_instruction_expiry_delivery':
    case 'payment_instruction_expiry_completed':
      throw new Error('A bot-only operation cannot be presented as a customer action.');
    case 'player_validation_queued':
      return {
        kind: 'message',
        text: '🔎 Checking your Player ID. We’ll update you here.',
      };
    case 'onewin_menu':
    case 'onewin_capture_probe':
    case 'onewin_payment_session_probe':
    case 'onewin_payment_session_descriptor':
    case 'onewin_media_enqueued':
    case 'onewin_media_binding':
    case 'onewin_media_none':
    case 'onewin_media_delivery':
    case 'onewin_combined_media_enqueued':
    case 'onewin_combined_media_delivery':
    case 'onewin_outcome_none':
    case 'onewin_outcome_delivery':
    case 'onewin_outcome_completed':
    case 'deposit_platform_mode':
    case 'kemerbet_platform_selected':
    case 'onewin_user_id_prompt':
    case 'onewin_user_id_confirmation_needed':
    case 'onewin_user_id_mismatch':
    case 'onewin_user_id_received':
    case 'onewin_payment_destination':
    case 'onewin_combined_destination':
    case 'onewin_payment_candidate_received':
    case 'onewin_cbe_bank_v2_reference_needed':
    case 'onewin_payment_proof_invalid':
    case 'onewin_unavailable':
      throw new Error('1win results use the dedicated provisional User ID screen.');
    case 'menu':
      return {
        kind: 'menu',
        menu: renderPlayerRegistrationMenu(result.callbackData, result.selectedPlayerId),
      };
    case 'player_selection_missing':
      return {
        kind: 'prompt',
        text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
      };
    case 'player_selection_saved':
      return {
        kind: 'menu',
        menu: {
          text: '✅ Player ID verified. You can deposit now.',
          buttons: [{ text: '💰 Deposit', callbackData: TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA }],
        },
      };
    case 'awaiting_player_id':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'enterKemerBetPlayerId') };
    case 'player_id_pending':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'playerIdPending') };
    case 'player_id_exists':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'playerIdExists') };
    case 'telebirr_deposit_preview':
      return {
        kind: 'message',
        text: [
          'TeleBirr deposits are unavailable right now.',
          'Do not send money to this receiver yet.',
        ].join('\n'),
      };
    case 'combined_deposit_destination':
      return {
        kind: 'prompt',
        text: buildTelegramCombinedPaymentPrompt({
          playerId: result.selectedPlayerId,
          receivers: result.receivers.map((receiver) => ({
            ...receiver,
            receiverAccountHolderName: customerReceiverName(
              receiver.providerCode,
              receiver.receiverAccountHolderName,
            ),
          })),
        }),
      };
    case 'telebirr_deposit_destination_review': {
      const selectedPlayerId = context.selectedPlayerId ?? result.selectedPlayerId;
      if (!selectedPlayerId) throw new Error('The selected Player ID is unavailable.');
      return {
        kind: 'message',
        text: [
          'TeleBirr receiver preview',
          `Name: ${result.receiverAccountHolderName}`,
          `Number: ${toTelegramLocalReceiverNumber(result.receiverAccountReference)}`,
          `Player ID: ${selectedPlayerId}`,
          'Do not send money yet. Deposits are unavailable from this screen.',
        ].join('\n'),
      };
    }
    case 'telebirr_deposit_destination': {
      const selectedPlayerId = context.selectedPlayerId ?? result.selectedPlayerId;
      if (!selectedPlayerId) throw new Error('The selected Player ID is unavailable.');
      return {
        kind: 'prompt',
        text: buildTelegramTelebirrPaymentPrompt({
          playerId: selectedPlayerId,
          receiverAccountHolderName: result.receiverAccountHolderName,
          receiverAccountReference: result.receiverAccountReference,
        }),
      };
    }
    case 'cbe_sms_deposit_destination':
      return {
        kind: 'prompt',
        text: buildTelegramCbeSmsPaymentPrompt({
          playerId: result.selectedPlayerId,
          receiverAccountHolderName: result.receiverAccountHolderName,
          receiverAccountReference: result.receiverAccountReference,
        }),
      };
    case 'cbe_bank_deposit_destination':
      return {
        kind: 'prompt',
        text: buildTelegramCombinedPaymentPrompt({
          playerId: result.selectedPlayerId,
          receivers: [
            {
              ...result,
              receiverAccountHolderName: customerReceiverName(
                result.providerCode,
                result.receiverAccountHolderName,
              ),
            },
          ],
        }),
      };
    case 'deposit_instructions':
      return {
        kind: 'message',
        text:
          result.financialMode === 'live'
            ? [
                '💳 CBE Birr deposit',
                `Amount: ${formatMinorEtb(result.amountMinor)} ETB`,
                `Receiver: ${result.receiverAccountHolderName} (${result.receiverAccountMasked})`,
                result.customerInstruction,
                `Pay by: ${result.paymentDeadline}`,
                `After paying: /reference ${result.depositToken} YOUR_REFERENCE`,
                `Status: /deposit_status ${result.depositToken}`,
              ].join('\n')
            : [
                '🧪 Test only — do not send money.',
                `Amount: ${formatMinorEtb(result.amountMinor)} ETB`,
                `Test reference: /reference ${result.depositToken} TEST_REFERENCE`,
                'No payment or Player credit will be made.',
              ].join('\n'),
      };
    case 'cbe_birr_dry_run_instruction_preview': {
      const playerId = context.selectedPlayerId;
      if (!playerId) throw new Error('The staging Player ID is unavailable.');
      return {
        kind: 'message',
        text: [
          '🧪 CBE Birr test only — do not send money.',
          `To test: /cbe_test_proof ${result.instructionToken} ${playerId} SYNTHCBE0001`,
          'No Player credit will be made.',
        ].join('\n'),
      };
    }
    case 'deposit_reference_received':
      return result.financialMode === 'live'
        ? { kind: 'message', text: TELEGRAM_PAYMENT_RECEIVED_TEXT }
        : depositReply('🧪 Test reference received. No Player credit will be made.');
    case 'deposit_proof_received':
    case 'deposit_proof_status':
      return {
        kind: 'menu',
        menu: {
          text: [
            '🧪 Test reference received. No Player credit will be made.',
            `Status: /deposit_status ${formatTelegramDepositProofTrackingHandle(result.proofToken)}`,
          ].join('\n'),
          buttons: [
            {
              text: 'Check status',
              callbackData: formatTelegramDepositProofStatusCallback(result.proofToken),
            },
            ...renderTelegramOutcomeActions(),
          ],
        },
      };
    case 'telebirr_shadow_verification_queued':
      return depositReply('🧪 Test reference received. No Player credit will be made.');
    case 'telebirr_routine_candidate_recorded_no_money':
      return depositReply(
        '🧪 Test reference received. No payment was verified or credited. Do not send money.',
      );
    case 'telebirr_routine_candidate_recorded_paid_pending':
      // The signed phone result normally arrives quickly. A permanent acknowledgment
      // here would give an invalid reference two bot messages before its final result.
      // The outcome notifier sends one definitive message, or a delayed checking notice
      // if the phone/provider remains unavailable.
      return { kind: 'deferred' };
    case 'receiver_sms_candidate_received':
      if (result.duplicateState === 'credited') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_CREDITED_TEXT);
      }
      if (result.duplicateState === 'same_account_pending') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_SUBMITTED_WAIT_TEXT);
      }
      if (result.duplicateState === 'other_account_pending') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_SUBMITTED_OTHER_TEXT);
      }
      if (result.duplicateState === 'closed') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_CLOSED_TEXT);
      }
      if (result.duplicateState === 'recorded_elsewhere') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_RECORDED_TEXT);
      }
      if (result.matchStatus === 'already_used') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_USED_TEXT);
      }
      // Interim Owner-review notices are silent. Acknowledge intake once so
      // these submissions are not left with no bot reply.
      return { kind: 'message', text: TELEGRAM_PAYMENT_RECEIVED_TEXT };
    case 'cbe_bank_candidate_received':
      if (result.duplicateState === 'credited') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_CREDITED_TEXT);
      }
      if (result.duplicateState === 'same_account_pending') {
        return { kind: 'message', text: TELEGRAM_CBE_BANK_ORIGINAL_PLAYER_PENDING_TEXT };
      }
      if (result.duplicateState === 'other_account_pending') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_SUBMITTED_OTHER_TEXT);
      }
      if (result.duplicateState === 'closed') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_CLOSED_TEXT);
      }
      if (result.duplicateState === 'recorded_elsewhere') {
        return depositReply(TELEGRAM_PAYMENT_ALREADY_RECORDED_TEXT);
      }
      if (result.duplicateState === 'pdf_alternate_needed') {
        return { kind: 'message', text: TELEGRAM_CBE_BANK_PDF_ALTERNATE_TEXT };
      }
      if (result.duplicateState === 'v2_alternate_needed') {
        return { kind: 'message', text: TELEGRAM_CBE_BANK_V2_ALTERNATE_TEXT };
      }
      if (result.duplicateState === 'both_sources_unavailable') {
        return { kind: 'support', text: TELEGRAM_CBE_BANK_SUPPORT_UNAVAILABLE_TEXT };
      }
      if (result.duplicateState === 'owner_review') {
        return depositReply(
          'This CBE Bank payment is still being checked. Please wait for an update here.',
        );
      }
      return result.matchStatus === 'already_used'
        ? depositReply(TELEGRAM_PAYMENT_ALREADY_USED_TEXT)
        : { kind: 'message', text: TELEGRAM_PAYMENT_RECEIVED_TEXT };
    case 'cbe_bank_v2_reference_needed':
      return {
        kind: 'message',
        text: 'I couldn’t read the CBE Bank receipt right now. Please send its 12-character transaction ID beginning FT.',
      };
    case 'cbe_bank_v2_support_queued':
      // The durable notifier sends the one support notice for this matched FT.
      return { kind: 'deferred' };
    case 'cbe_bank_v2_invalid_receipt':
      return depositReply('❌ Deposit not credited. Check the receipt link or contact support.');
    case 'cbe_bank_v2_reference_conflict':
      return {
        kind: 'message',
        text: 'The FT you sent does not match this CBE Bank receipt. Resend the receipt link without that FT, or send the matching FT.',
      };
    case 'cbe_bank_v2_not_completed':
      return depositReply(
        'This CBE Bank receipt is not marked completed yet. Check again later or contact support if CBE shows it completed.',
      );
    case 'telebirr_routine_candidate_already_used':
      return depositReply(TELEGRAM_PAYMENT_ALREADY_USED_TEXT);
    case 'telebirr_live_verification_queued':
      return {
        kind: 'menu',
        menu: {
          text: TELEGRAM_PAYMENT_RECEIVED_TEXT,
          buttons: [
            {
              text: 'Check status',
              callbackData: formatTelegramDepositProofStatusCallback(result.proofToken),
            },
          ],
        },
      };
    case 'telebirr_live_deposit_status':
      return {
        kind: 'menu',
        menu: {
          text: [
            '💰 Deposit',
            `Status: ${formatTelegramDepositStatus(result.depositStatus)}`,
            ...(result.amountMinor === null
              ? []
              : [`Amount: ${formatMinorEtb(result.amountMinor)} ETB`]),
          ].join('\n'),
          buttons: [
            {
              text: 'Refresh status',
              callbackData: formatTelegramDepositProofStatusCallback(result.proofToken),
            },
            { text: '💰 Deposit', callbackData: TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA },
          ],
        },
      };
    case 'deposit_status':
      return depositReply(
        `Deposit ${formatMinorEtb(result.amountMinor)} ETB — ${formatTelegramDepositStatus(result.depositStatus)}.`,
      );
    case 'deposit_input_invalid':
      return depositReply(telegramDepositHelpText(context.receiverSmsCandidateEnabled));
    case 'deposit_status_unavailable':
      return depositReply(TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT);
    case 'deposit_unavailable':
      if (context.unavailableProofProviderCode) {
        const methodName = {
          telebirr: 'TeleBirr',
          cbe_birr: 'CBE Birr',
          cbe_bank: 'CBE Bank',
        }[context.unavailableProofProviderCode];
        return {
          kind: 'support',
          text: `⚠️ ${methodName} payment submissions are unavailable right now. If you already paid, contact /support.`,
        };
      }
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'depositUnavailable') };
    case 'invalid_player_id':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'invalidPlayerId') };
    case 'restart_required':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'playerActionRestart') };
    case 'menu_required':
      return { kind: 'message', text: message(DEFAULT_LOCALE, 'playerActionMenuRequired') };
  }
}

export function telegramDepositHelpText(receiverSmsCandidateEnabled = false): string {
  if (receiverSmsCandidateEnabled) {
    return [
      '💰 Deposits',
      'Tap Deposit for payment details.',
      'After paying, send your receipt or reference here.',
      'Help: /support.',
    ].join('\n');
  }
  return [
    '💰 TeleBirr deposits',
    'Tap Deposit for payment details.',
    'After paying, send your receipt or reference here.',
    'Help: /support.',
  ].join('\n');
}

export function telegramDepositReferenceSelectionText(
  _receiverSmsCandidateEnabled = false,
): string {
  return TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT;
}

function formatMinorEtb(value: string): string {
  if (!/^[1-9][0-9]*$/u.test(value)) return 'invalid';
  const minor = BigInt(value);
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, '0')}`;
}
