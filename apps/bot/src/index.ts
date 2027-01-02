import { loadBotConfig, redactedBotConfigForLog } from '@fetanagent/config/bot';
import type {
  TelegramPrivateActionEnvelope,
  TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import { message } from '@fetanagent/i18n';
import { Bot, InlineKeyboard } from 'grammy';
import { sequentialize } from '@grammyjs/runner';

import {
  extractTelegramProofMediaText,
  recognizeTelegramProofMedia,
  selectTelegramProofMedia,
  type TelegramProofMedia,
} from './telegram-deposit-media.js';
import { runTelegramDepositMediaWorker } from './telegram-deposit-media-worker.js';
import { runTelegramOnewinMediaWorker } from './telegram-onewin-media-worker.js';
import {
  DIGITALOCEAN_BACKUP_SCREENSHOT_MODEL,
  DIGITALOCEAN_SCREENSHOT_MODEL,
  readDigitalOceanScreenshotReference,
} from './digitalocean-screenshot-reference.js';
import { recognizeScreenshotReferenceWithFallback } from './telegram-screenshot-reference.js';
import { createScreenshotVisionCircuit } from './screenshot-vision-circuit.js';
import { correctScreenshotReferenceFromSms } from './telegram-screenshot-sms-correction.js';
import { reduceTelegramAutoReceiverSmsProofInput } from './telegram-deposit-proof-input.js';
import { runTelegramDepositOutcomeNotifier } from './telegram-deposit-outcome-notifier.js';
import { runTelegramOnewinOutcomeNotifier } from './telegram-onewin-outcome-notifier.js';
import { recordTelegramPaymentInstruction } from './telegram-payment-instruction-expiry.js';
import {
  cancelTelegramTemporaryMessage,
  startTelegramTemporaryMessage,
  TELEGRAM_TEMPORARY_MEDIA_TEXT,
  TELEGRAM_TEMPORARY_PAYMENT_TEXT,
  type TelegramTemporaryMessageHandle,
} from './telegram-deposit-temporary-message.js';
import { runTelegramPolling } from './telegram-polling-lifecycle.js';
import { createTelegramPollingReadiness } from './telegram-polling-readiness.js';
import {
  createTelegramSupportContactResolver,
  handleTelegramSupportMessage,
} from './telegram-support.js';
import {
  FETANAGENT_UPDATES_CHANNEL_URL,
  isTelegramPrivateChannelCommand,
} from './telegram-channel.js';
import {
  TELEGRAM_INVALID_PAYMENT_REFERENCE_TEXT,
  TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT,
  TELEGRAM_PAYMENT_SUBMISSION_UNCONFIRMED_TEXT,
} from './telegram-customer-copy.js';
import {
  loadTelegramKemerbetAvailability,
  loadTelegramOnewinAvailability,
  loadTelegramPaymentMethods,
} from './telegram-payment-methods.js';
import { loadTelegramWithdrawalContact } from './telegram-withdrawal-contact.js';
import { loadTelegramPlatformPlayLink } from './telegram-play-link.js';
import {
  isPotentialOnewinPaymentMaterial,
  isPotentialOnewinUserIdText,
  isOnewinPrivateActionResult,
  ONEWIN_CBE_BANK_V2_RETRY_TEXT,
  ONEWIN_USER_ID_INPUT_TEXT,
  presentOnewinDepositChoices,
  presentOnewinPrivateActionResult,
  TELEGRAM_KEMERBET_MENU_CALLBACK_DATA,
  TELEGRAM_ONEWIN_MENU_CALLBACK_DATA,
} from './telegram-onewin-account.js';
import {
  presentOnewinProofCandidateFailure,
  reduceOnewinCombinedProofCandidate,
  reduceOnewinSessionProofCandidate,
} from './telegram-onewin-proof-candidate.js';
import { presentTelegramReferral, type ReferralMessageEntity } from './telegram-referrals.js';
import {
  inlineMenu,
  isDepositMenuButton,
  PLAY_BUTTON_TEXT,
  WITHDRAW_BUTTON_TEXT,
} from './telegram-action-menu.js';
import {
  isRecognizedTelegramDepositProofStatusCallback,
  isRecognizedTelegramDepositStatusCommand,
  isTelegramGuidedDepositStartCallback,
  isTelegramCbeSmsDepositStartCommand,
  isTelegramGuidedDepositStartCommand,
  isTelegramSavedPlayerChangeCallback,
  isTelegramSavedPlayerChangeCommand,
  isCbeBirrReceiptText,
  isTelegramPrivateHelpCommand,
  reduceTelegramAutoReceiverSmsMediaSubmission,
  reduceTelegramAutoReceiverSmsTextSubmission,
  reduceTelegramGuidedDepositDestinationSubmission,
  reduceTelegramGuidedDepositMediaSubmission,
  reduceTelegramGuidedDepositProofSubmission,
  reduceTelegramSavedCbeSmsDestinationAction,
  reduceTelegramSavedCombinedDestinationAction,
  reduceTelegramSavedTelebirrDestinationAction,
  reduceTelegramSavedCbeSmsProofSubmission,
  reduceTelegramSavedTelebirrMediaSubmission,
  reduceTelegramSavedTelebirrProofSubmission,
  reduceTelegramDepositProofSubmission,
  reduceTelegramCbeBirrDryRunCommand,
  reduceTelegramDepositProofStatusCallbackAction,
  reduceTelegramDepositStatusCommand,
  reduceTelegramPlayerIdTextAction,
  reduceOnewinCaptureProbeAction,
  reduceDepositPlatformModeProbeAction,
  reduceKemerbetPlatformSelectAction,
  reduceKemerbetMenuCallbackAction,
  reduceOnewinDepositMenuCallbackAction,
  reduceOnewinCombinedDepositCallbackAction,
  reduceOnewinCombinedStartAction,
  reduceOnewinCombinedMediaEnqueueAction,
  reduceOnewinCombinedTextProofAction,
  reduceOnewinCombinedLeasedMediaProofAction,
  reduceOnewinMenuCallbackAction,
  reduceOnewinMenuCommandAction,
  reduceOnewinMediaEnqueueAction,
  reduceOnewinLeasedMediaProofAction,
  reduceOnewinPaymentMethodCallbackAction,
  reduceOnewinPaymentSessionDescriptorAction,
  reduceOnewinPaymentSessionProbeAction,
  reduceOnewinTextProofAction,
  reduceOnewinUserIdBeginCallbackAction,
  reduceOnewinSavedUserIdChangeCallbackAction,
  reduceOnewinUserIdTextAction,
  reduceTelegramStandalonePlayerIdSubmission,
  reduceTelegramPlayerRegistrationCallbackAction,
  reduceTelegramRootMenuAction,
  reduceTelegramReferralCommandAction,
  reduceTelegramReferralCallbackAction,
} from './telegram-private-action.js';
import {
  TELEGRAM_GUIDED_DEPOSIT_INVALID_TEXT,
  TELEGRAM_GUIDED_DEPOSIT_PLAYER_INVALID_TEXT,
  TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
  TELEGRAM_GUIDED_DEPOSIT_SELECTION_TEXT,
  TELEGRAM_GUIDED_TELEBIRR_CALLBACK_DATA,
  TELEGRAM_GUIDED_CBE_CALLBACK_DATA,
  TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA,
  TELEGRAM_CHANGE_PLAYER_CALLBACK_DATA,
  parseTelegramTelebirrPaymentPromptReply,
  telegramDepositInstructionEntities,
} from './telegram-guided-deposit.js';
import {
  deliverTelegramPrivateAction,
  deliverTelegramPrivateActionWithRetry,
} from './telegram-private-action-client.js';
import {
  renderTelegramOutcomeActions,
  type PrivateTelegramMenu,
  type PrivateTelegramMenuButton,
} from './private-menu.js';
import {
  TELEGRAM_PRIVATE_HOME_COMMANDS,
  TELEGRAM_PRIVATE_SAVED_PLAYER_COMMANDS,
} from './telegram-command-menu.js';
import {
  TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT,
  presentTelegramPlayerIdFlowResult,
  telegramDepositHelpText,
  telegramDepositReferenceSelectionText,
} from './telegram-player-id-flow.js';
import {
  deliverTelegramPrivateInboundWithRetry,
  toTelegramPrivateInboundEvent,
} from './telegram-ingress.js';

const config = loadBotConfig();

if (!config.telegram.enabled) {
  console.info(
    { config: redactedBotConfigForLog(config) },
    'Telegram bot is disabled; no polling will start in Stage 0.',
  );
  process.exit(0);
}

const bot = new Bot(config.telegram.token);
// Preserve ordering within a customer chat while other customers run concurrently.
bot.use(
  sequentialize((context) =>
    context.chat ? `chat:${context.chat.id}` : context.from ? `user:${context.from.id}` : undefined,
  ),
);
const telegramToken = config.telegram.token;
const pollingReadiness = createTelegramPollingReadiness();
bot.api.config.use(pollingReadiness.transformer);
const playerActions = config.telegramActionChannel;
const apiIngress = config.apiIngress;
const outcomeActions = renderTelegramOutcomeActions();
let lastSupportFailureLogAt = 0;
let lastSupportFailureReason = '';
const supportContact = createTelegramSupportContactResolver(config.supportContactUrl, {
  reportFailure: (reason, cachedContactUsed) => {
    const now = Date.now();
    if (reason === lastSupportFailureReason && now - lastSupportFailureLogAt < 60_000) return;
    lastSupportFailureReason = reason;
    lastSupportFailureLogAt = now;
    console.warn({ reason, cachedContactUsed }, 'Telegram support contact lookup failed.');
  },
});
let supportRefreshTimer: ReturnType<typeof setInterval> | undefined;

async function supportKeyboard(): Promise<InlineKeyboard | undefined> {
  const contact = await supportContact.resolve();
  return contact ? new InlineKeyboard().url('💬 Support', contact) : undefined;
}

async function depositUnavailableOptions(): Promise<{ reply_markup: InlineKeyboard } | undefined> {
  const keyboard = await supportKeyboard();
  return keyboard ? { reply_markup: keyboard } : undefined;
}
async function syncPrivateCommands(chatId: number, hasSavedPlayer: boolean): Promise<void> {
  try {
    const scope = { type: 'chat' as const, chat_id: chatId };
    if (hasSavedPlayer) {
      await bot.api.setMyCommands([...TELEGRAM_PRIVATE_SAVED_PLAYER_COMMANDS], { scope });
    } else {
      await bot.api.deleteMyCommands({ scope });
    }
  } catch {
    console.warn('Telegram private command menu could not be updated.');
  }
}
async function availableMenuButtons(
  buttons: readonly PrivateTelegramMenuButton[],
): Promise<readonly PrivateTelegramMenuButton[]> {
  const methods = await loadTelegramPaymentMethods(
    config.supportContactUrl,
    config.receiverSmsCandidateEnabled,
    fetch,
    Boolean(config.cbeBankCandidateEnabled),
  );
  return buttons.filter(
    (button) =>
      (button.callbackData !== TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA ||
        methods.telebirr ||
        methods.cbe_birr ||
        methods.cbe_bank) &&
      (button.callbackData !== TELEGRAM_GUIDED_TELEBIRR_CALLBACK_DATA || methods.telebirr) &&
      (button.callbackData !== TELEGRAM_GUIDED_CBE_CALLBACK_DATA || methods.cbe_birr),
  );
}
async function availableButtonsWithPlayAndWithdrawal(
  platformCode: string,
  buttons: readonly PrivateTelegramMenuButton[],
  hasSavedPlayer: boolean,
  playEligible: boolean,
): Promise<PrivateTelegramMenuButton[]> {
  const [platformAvailable, availableButtons, playUrl, withdrawalUrl] = await Promise.all([
    platformCode === 'kemerbet' ? kemerbetDiscoveryEnabled() : Promise.resolve(true),
    availableMenuButtons(buttons),
    playEligible
      ? loadTelegramPlatformPlayLink(platformCode, config.supportContactUrl)
      : Promise.resolve(null),
    hasSavedPlayer
      ? loadTelegramWithdrawalContact(config.supportContactUrl)
      : Promise.resolve(null),
  ]);
  if (!platformAvailable) return [];
  return [
    ...availableButtons,
    ...(playUrl ? [{ text: PLAY_BUTTON_TEXT, url: playUrl }] : []),
    ...(withdrawalUrl ? [{ text: WITHDRAW_BUTTON_TEXT, url: withdrawalUrl }] : []),
  ];
}
async function kemerbetMenuKeyboard(
  menu: PrivateTelegramMenu,
  hasSavedPlayer: boolean,
  playEligible: boolean,
  showPlatformSwitch: boolean,
): Promise<InlineKeyboard | undefined> {
  const menuButtons = await availableButtonsWithPlayAndWithdrawal(
    'kemerbet',
    menu.buttons,
    hasSavedPlayer,
    playEligible,
  );
  let keyboard = menuButtons.length > 0 ? inlineMenu(menuButtons) : undefined;
  if (menu.buttons.some(isDepositMenuButton) && !menuButtons.some(isDepositMenuButton)) {
    const contact = await supportContact.resolve();
    if (contact) {
      keyboard ??= new InlineKeyboard();
      if (menuButtons.length > 0) keyboard.row();
      keyboard.url('💬 Support', contact);
    }
  }
  if (showPlatformSwitch && (await onewinDiscoveryEnabled())) {
    if (keyboard) keyboard.row().text('🔄 Switch to 1win', TELEGRAM_ONEWIN_MENU_CALLBACK_DATA);
    else
      keyboard = new InlineKeyboard().text('🔄 Switch to 1win', TELEGRAM_ONEWIN_MENU_CALLBACK_DATA);
  }
  return keyboard;
}
function hasVerifiedPlayerForPlay(
  action: TelegramPrivateActionEnvelope,
  result: TelegramPrivateActionResult,
): boolean {
  return (
    (result.outcome === 'menu' && result.selectedPlayerId !== null) ||
    result.outcome === 'player_selection_saved' ||
    action.kind.startsWith('saved_')
  );
}
function hasSavedPlayerForResult(
  action: TelegramPrivateActionEnvelope,
  result: TelegramPrivateActionResult,
): boolean {
  return (
    (result.outcome === 'menu' && result.selectedPlayerId !== null) ||
    result.outcome === 'player_selection_saved' ||
    action.kind.startsWith('saved_') ||
    result.outcome === 'deposit_status' ||
    result.outcome === 'deposit_proof_status' ||
    result.outcome === 'telebirr_live_deposit_status'
  );
}
const screenshotModelAccessKey = config.screenshotReferenceReader.enabled
  ? config.screenshotReferenceReader.modelAccessKey
  : undefined;
function screenshotModelReader(
  model: typeof DIGITALOCEAN_SCREENSHOT_MODEL | typeof DIGITALOCEAN_BACKUP_SCREENSHOT_MODEL,
  modelAccessKey: string,
) {
  return createScreenshotVisionCircuit(async (image, mimeType) => {
    const startedAt = Date.now();
    const result = await readDigitalOceanScreenshotReference(image, mimeType, {
      model,
      modelAccessKey,
    });
    console.info(
      {
        model,
        outcome: result.kind,
        inputTokens: result.kind === 'unavailable' ? null : result.inputTokens,
        outputTokens: result.kind === 'unavailable' ? null : result.outputTokens,
        durationMs: Date.now() - startedAt,
      },
      'Screenshot reference reader completed.',
    );
    return result;
  });
}
const primaryScreenshotVision = screenshotModelAccessKey
  ? screenshotModelReader(DIGITALOCEAN_SCREENSHOT_MODEL, screenshotModelAccessKey)
  : undefined;
const backupScreenshotVision =
  screenshotModelAccessKey && config.screenshotReferenceReader.backupModelEnabled
    ? screenshotModelReader(DIGITALOCEAN_BACKUP_SCREENSHOT_MODEL, screenshotModelAccessKey)
    : undefined;
const screenshotRecognition = primaryScreenshotVision
  ? (bytes: Buffer, kind: 'photo' | 'image' | 'pdf') =>
      recognizeScreenshotReferenceWithFallback(bytes, kind, {
        local: recognizeTelegramProofMedia,
        vision: primaryScreenshotVision,
        ...(backupScreenshotVision ? { backupVision: backupScreenshotVision } : {}),
      })
  : undefined;

async function extractSelectedProofMedia(media: TelegramProofMedia, hasCaption: boolean) {
  return extractTelegramProofMediaText(media, {
    token: telegramToken,
    getFile: (fileId) => bot.api.getFile(fileId),
    ...(screenshotRecognition ? { recognize: screenshotRecognition } : {}),
    ...(config.screenshotReferenceSmsCorrectionEnabled && screenshotRecognition && !hasCaption
      ? {
          review: async (
            bytes: Buffer,
            kind: 'photo' | 'image' | 'pdf',
            recognizedText: string,
          ) => {
            if (kind === 'pdf') return recognizedText;
            const proof = reduceTelegramAutoReceiverSmsProofInput(recognizedText, 'ocr_text');
            if (proof.kind !== 'candidate') return recognizedText;
            const corrected = await correctScreenshotReferenceFromSms(
              proof,
              (probe) => {
                if (!playerActions.enabled) throw new Error('Telegram action channel is disabled.');
                return deliverTelegramPrivateAction(probe, playerActions);
              },
              async () => {
                const localText = await recognizeTelegramProofMedia(bytes, kind);
                const local = reduceTelegramAutoReceiverSmsProofInput(localText, 'ocr_text');
                return local.kind === 'candidate' ? local : null;
              },
            );
            return corrected === proof.transactionReference ? recognizedText : corrected;
          },
        }
      : {}),
  });
}
const unreadableReferenceText =
  'I couldn’t read the reference. Send a clearer receipt or type the reference.';
const cbeBankFtRequiredText = 'Please send the 12-character CBE Bank transaction ID beginning FT.';
const onewinProofIntakeUnavailableText =
  '⚠️ I can’t accept your 1win payment proof right now. If you already paid, contact /support and keep your receipt.';
const depositRouteCheckUnavailableText =
  '⚠️ I can’t check which deposit this belongs to right now. Please try again shortly. If you already paid, contact /support.';
const onewinSelectionGuidanceText =
  '⚠️ No 1win deposit is open yet. Open /menu to start. Already paid? Keep your receipt and contact /support.';
// Discovery requires both the explicit customer-flow gate and current public route readiness.
// A missing or malformed catalog keeps 1win hidden without affecting KemerBet menus.
async function onewinDiscoveryEnabled(): Promise<boolean> {
  return (
    config.onewinDiscoveryEnabled === true &&
    config.onewinCustomerFlowEnabled &&
    (await loadTelegramOnewinAvailability(config.supportContactUrl, fetch))
  );
}
async function kemerbetDiscoveryEnabled(): Promise<boolean> {
  return loadTelegramKemerbetAvailability(config.supportContactUrl, fetch);
}
const kemerbetHiddenText =
  'KemerBet is unavailable right now. If you already paid, keep your receipt and contact /support.';
const onewinHiddenText =
  '1win is unavailable right now. If you already paid, keep your receipt and contact /support.';
const onewinReturnGuidanceText =
  '1win is unavailable right now. If you already paid, keep your receipt and contact /support.';
const onewinOpenSessionSupportText =
  '⚠️ This chat has an earlier 1win request. Keep its receipt and contact /support if you already paid.';
const KEMERBET_OPEN_MENU_CALLBACK_DATA = 'platform.kemerbet.open.v1';

type OnewinSessionDescriptor = Extract<
  TelegramPrivateActionResult,
  { readonly outcome: 'onewin_payment_session_descriptor' }
>;

async function describeOnewinSession(
  metadata: Parameters<typeof reduceOnewinPaymentSessionDescriptorAction>[0],
): Promise<OnewinSessionDescriptor | undefined> {
  const action = reduceOnewinPaymentSessionDescriptorAction(metadata);
  if (!action || !playerActions.enabled) return undefined;
  try {
    const result = await deliverTelegramPrivateAction(action, playerActions);
    return result.outcome === 'onewin_payment_session_descriptor' ? result : undefined;
  } catch {
    return undefined;
  }
}

async function replyOnewinRouteSupport(
  reply: (text: string, options?: { reply_markup: InlineKeyboard }) => Promise<unknown>,
  text: string,
): Promise<void> {
  const keyboard = await supportKeyboard();
  await reply(text, keyboard ? { reply_markup: keyboard } : undefined);
}

async function hiddenOnewinKeyboard(): Promise<InlineKeyboard> {
  const keyboard = new InlineKeyboard();
  const showKemerbet = await kemerbetDiscoveryEnabled();
  if (showKemerbet) keyboard.text('🔄 Switch to KemerBet', TELEGRAM_KEMERBET_MENU_CALLBACK_DATA);
  const contact = await supportContact.resolve();
  if (contact) {
    if (showKemerbet) keyboard.row();
    keyboard.url('💬 Support', contact);
  }
  return keyboard;
}

async function hiddenKemerbetKeyboard(): Promise<InlineKeyboard | undefined> {
  const keyboard = new InlineKeyboard();
  const showOnewin = await onewinDiscoveryEnabled();
  if (showOnewin) keyboard.text('🔄 Switch to 1win', TELEGRAM_ONEWIN_MENU_CALLBACK_DATA);
  const contact = await supportContact.resolve();
  if (contact) {
    if (showOnewin) keyboard.row();
    keyboard.url('💬 Support', contact);
  }
  return showOnewin || contact ? keyboard : undefined;
}

async function replyKemerbetUnavailable(
  reply: (text: string, options?: { reply_markup: InlineKeyboard }) => Promise<unknown>,
): Promise<void> {
  const keyboard = await hiddenKemerbetKeyboard();
  await reply(kemerbetHiddenText, keyboard ? { reply_markup: keyboard } : undefined);
}

async function replyDepositMediaEnqueueFailure(
  metadata: Parameters<typeof reduceOnewinPaymentSessionDescriptorAction>[0],
  reply: (text: string, options?: { reply_markup: InlineKeyboard }) => Promise<unknown>,
): Promise<void> {
  // The durable media guard can reject an update whose submission-time route
  // differs from the latest menu choice. Never describe that as OCR capacity.
  const descriptor = await describeOnewinSession(metadata);
  if (!descriptor) {
    await replyOnewinRouteSupport(reply, depositRouteCheckUnavailableText);
    return;
  }
  if (descriptor.platformCode !== 'kemerbet') {
    await replyOnewinRouteSupport(
      reply,
      descriptor.status !== 'none' ? onewinOpenSessionSupportText : onewinReturnGuidanceText,
    );
    return;
  }
  await replyOnewinRouteSupport(
    reply,
    '⚠️ I couldn’t receive this receipt right now. Try again or type the reference. If you already paid, contact /support.',
  );
}

async function selectKemerbetForExplicitChoice(
  metadata: Parameters<typeof reduceKemerbetPlatformSelectAction>[0],
  reply: (text: string, options?: { reply_markup: InlineKeyboard }) => Promise<unknown>,
  checkedDescriptor?: OnewinSessionDescriptor,
  onSelected?: (
    result: Extract<
      TelegramPrivateActionResult,
      { readonly outcome: 'kemerbet_platform_selected' }
    >,
  ) => void,
): Promise<boolean> {
  if (!(await kemerbetDiscoveryEnabled())) {
    await replyKemerbetUnavailable(reply);
    return false;
  }
  let descriptor = checkedDescriptor;
  if (config.onewinCustomerFlowEnabled) {
    const modeAction = reduceDepositPlatformModeProbeAction(metadata);
    let mode: TelegramPrivateActionResult | undefined;
    try {
      if (!playerActions.enabled) throw new Error('Telegram private actions are disabled.');
      if (modeAction) mode = await deliverTelegramPrivateAction(modeAction, playerActions);
    } catch {
      // A failed current-mode read cannot authorize a KemerBet receiver or transition.
    }
    if (mode?.outcome !== 'deposit_platform_mode') {
      await replyOnewinRouteSupport(reply, depositRouteCheckUnavailableText);
      return false;
    }
    if (mode.platformCode === 'kemerbet') return true;
  } else {
    descriptor ??= await describeOnewinSession(metadata);
    if (!descriptor) {
      await replyOnewinRouteSupport(reply, depositRouteCheckUnavailableText);
      return false;
    }
    if (descriptor.status === 'none' && descriptor.platformCode === 'kemerbet') {
      return true;
    }
  }
  const action = reduceKemerbetPlatformSelectAction(metadata);
  try {
    if (!playerActions.enabled) throw new Error('Telegram private actions are disabled.');
    if (!action) throw new Error('Invalid KemerBet platform choice.');
    const result = await deliverTelegramPrivateActionWithRetry(action, playerActions);
    if (result.outcome !== 'kemerbet_platform_selected')
      throw new Error('Unexpected KemerBet platform selection result.');
    if (
      result.state === 'none' ||
      result.state === 'cancelled' ||
      String(result.state) === 'selected_with_pending_onewin'
    ) {
      onSelected?.(result);
      return true;
    }
  } catch {
    // A failed transition must never expose the KemerBet receiver for this update.
  }
  await replyOnewinRouteSupport(
    reply,
    descriptor && descriptor.status !== 'none'
      ? onewinOpenSessionSupportText
      : depositRouteCheckUnavailableText,
  );
  return false;
}

async function replyKemerbetMenuAfterSelection(
  reply: (text: string, keyboard?: InlineKeyboard) => Promise<unknown>,
  previousOnewinPaymentPending = false,
): Promise<void> {
  const pendingNote = previousOnewinPaymentPending
    ? '\n\n⚠️ Your earlier 1win request stays with 1win; it was not moved. If you already paid, contact /support.'
    : '';
  // These fixed buttons start separate guarded actions on the customer's next update.
  // The selection update cannot also issue root_menu: its inbound HMAC is already bound.
  const fixedButtons: readonly PrivateTelegramMenuButton[] = [
    { text: '💰 Deposit', callbackData: TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA },
    { text: '🏠 Open KemerBet menu', callbackData: KEMERBET_OPEN_MENU_CALLBACK_DATA },
  ];
  const [availableButtons, showOnewinSwitch] = await Promise.all([
    availableMenuButtons(fixedButtons),
    onewinDiscoveryEnabled(),
  ]);
  const keyboard = inlineMenu(availableButtons);
  if (showOnewinSwitch)
    keyboard.row().text('🔄 Switch to 1win', TELEGRAM_ONEWIN_MENU_CALLBACK_DATA);
  if (
    previousOnewinPaymentPending ||
    !availableButtons.some(
      (button) => button.callbackData === TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA,
    )
  ) {
    const contact = await supportContact.resolve();
    if (contact) keyboard.row().url('💬 Support', contact);
  }
  await reply(`✅ KemerBet selected. Choose an option:${pendingNote}`, keyboard);
}

function replyOptions(keyboard?: InlineKeyboard, text?: string) {
  if (keyboard) return { reply_markup: keyboard };
  const entities = text ? telegramDepositInstructionEntities(text) : [];
  return entities.length > 0 ? { entities } : undefined;
}

async function depositActionOptions(): Promise<{ reply_markup: InlineKeyboard } | undefined> {
  try {
    const buttons = await availableMenuButtons(outcomeActions);
    return buttons.length > 0 ? { reply_markup: inlineMenu(buttons) } : undefined;
  } catch {
    // A payment-method lookup failure must not hide the input guidance itself.
    return undefined;
  }
}

const temporaryMessageDependencies = {
  request: (action: TelegramPrivateActionEnvelope) => {
    if (!playerActions.enabled) throw new Error('Telegram player actions are disabled.');
    return deliverTelegramPrivateActionWithRetry(action, playerActions);
  },
  send: (chatId: number, text: string) => bot.api.sendMessage(chatId, text),
  delete: (chatId: number, messageId: number) => bot.api.deleteMessage(chatId, messageId),
};

class QueuedTelegramPlayerActionDeliveryUnavailableError extends Error {}

function isPaymentProofAction(action: TelegramPrivateActionEnvelope): boolean {
  return (
    action.kind === 'deposit_proof_command' ||
    action.kind === 'cbe_bank_v2_proof_command' ||
    action.kind === 'saved_telebirr_proof_command' ||
    action.kind === 'saved_receiver_sms_proof_command' ||
    action.kind === 'saved_cbe_bank_proof_command' ||
    action.kind === 'cbe_birr_bound_dry_run_proof_command' ||
    action.kind === 'onewin_payment_reference_command' ||
    action.kind === 'onewin_cbe_bank_v2_command'
  );
}

function paymentProofProviderCode(
  action: TelegramPrivateActionEnvelope,
): 'telebirr' | 'cbe_birr' | 'cbe_bank' | undefined {
  switch (action.kind) {
    case 'deposit_proof_command':
    case 'saved_receiver_sms_proof_command':
      return action.providerCode;
    case 'saved_telebirr_proof_command':
      return 'telebirr';
    case 'saved_cbe_bank_proof_command':
    case 'cbe_bank_v2_proof_command':
      return 'cbe_bank';
    default:
      return undefined;
  }
}

async function deliverPlayerAction(
  action: TelegramPrivateActionEnvelope,
  reply: (text: string, keyboard?: InlineKeyboard) => Promise<unknown>,
  temporaryAttempt?: {
    readonly handle: TelegramTemporaryMessageHandle | undefined;
    /** A queued job must stay pending when its protected proof action is unavailable. */
    readonly retryOnFailure?: boolean;
  },
): Promise<void> {
  if (!playerActions.enabled) return;
  const temporary =
    temporaryAttempt?.handle ??
    (temporaryAttempt === undefined &&
    !config.receiverSmsCandidateEnabled &&
    (action.kind === 'saved_telebirr_proof_command' ||
      (action.kind === 'deposit_proof_command' && action.providerCode === 'telebirr'))
      ? await startTelegramTemporaryMessage(
          temporaryMessageDependencies,
          action.updateId,
          action.privateChatId,
          TELEGRAM_TEMPORARY_PAYMENT_TEXT,
        )
      : undefined);
  let result: TelegramPrivateActionResult;
  try {
    result = await deliverTelegramPrivateActionWithRetry(action, playerActions);
  } catch {
    if (temporaryAttempt?.retryOnFailure) {
      console.warn(
        { playerActionKind: action.kind },
        'Queued Telegram Player-ID action delivery will retry.',
      );
      throw new QueuedTelegramPlayerActionDeliveryUnavailableError(
        'Queued Telegram Player-ID action delivery is unavailable.',
      );
    }
    await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
    console.warn(
      { playerActionKind: action.kind },
      'Telegram Player-ID action delivery was unavailable.',
    );
    if (
      action.kind === 'onewin_menu_command' ||
      action.kind === 'onewin_platform_select_command' ||
      action.kind === 'onewin_user_id_begin_command' ||
      action.kind === 'onewin_saved_user_id_change_begin_command' ||
      action.kind === 'onewin_user_id_text_command' ||
      action.kind === 'onewin_payment_method_command' ||
      action.kind === 'onewin_payment_reference_command' ||
      action.kind === 'onewin_cbe_bank_v2_command' ||
      action.kind === 'onewin_combined_start_command' ||
      action.kind === 'onewin_combined_reference_command' ||
      action.kind === 'onewin_combined_cbe_bank_v2_command'
    ) {
      await reply(
        action.kind === 'onewin_payment_reference_command' ||
          action.kind === 'onewin_cbe_bank_v2_command' ||
          action.kind === 'onewin_combined_reference_command' ||
          action.kind === 'onewin_combined_cbe_bank_v2_command'
          ? '⚠️ I couldn’t confirm your 1win proof submission. Keep your receipt and contact /support if you already paid.'
          : '⚠️ 1win is unavailable right now. If you already paid, contact /support.',
        await supportKeyboard(),
      );
      return;
    }
    const unavailableText =
      action.kind === 'deposit_proof_status_command' || action.kind === 'deposit_status_command'
        ? TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT
        : isPaymentProofAction(action)
          ? TELEGRAM_PAYMENT_SUBMISSION_UNCONFIRMED_TEXT
          : action.kind === 'saved_telebirr_destination_command' ||
              action.kind === 'saved_cbe_sms_destination_command' ||
              action.kind === 'saved_combined_destination_command' ||
              action.kind === 'telebirr_deposit_destination_command' ||
              action.kind === 'cbe_birr_dry_run_instruction_command'
            ? message('en', 'depositUnavailable')
            : message('en', 'playerActionUnavailable');
    await reply(
      unavailableText,
      unavailableText === message('en', 'depositUnavailable') ||
        unavailableText === TELEGRAM_PAYMENT_SUBMISSION_UNCONFIRMED_TEXT
        ? (await depositUnavailableOptions())?.reply_markup
        : undefined,
    );
    return;
  }
  try {
    if (isOnewinPrivateActionResult(result)) {
      await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
      const presentation = await presentOnewinPrivateActionResult(result, {
        supportContactUrl: config.supportContactUrl,
      });
      if (presentation.kind === 'deferred') return;
      if (presentation.kind === 'menu') {
        await reply(
          presentation.menu.text,
          presentation.menu.buttons.length ? inlineMenu(presentation.menu.buttons) : undefined,
        );
      } else {
        await reply(
          presentation.text,
          presentation.kind === 'support' ? await supportKeyboard() : undefined,
        );
      }
      return;
    }
    const unavailableProofProviderCode = paymentProofProviderCode(action);
    const presentation = presentTelegramPlayerIdFlowResult(
      result,
      action.kind === 'telebirr_deposit_destination_command' ||
        action.kind === 'cbe_birr_dry_run_instruction_command'
        ? {
            selectedPlayerId: action.playerId,
            playerValidationEnabled: config.playerValidationIntakeEnabled,
            receiverSmsCandidateEnabled: config.receiverSmsCandidateEnabled,
            ...(unavailableProofProviderCode ? { unavailableProofProviderCode } : {}),
          }
        : {
            playerValidationEnabled: config.playerValidationIntakeEnabled,
            receiverSmsCandidateEnabled: config.receiverSmsCandidateEnabled,
            ...(unavailableProofProviderCode ? { unavailableProofProviderCode } : {}),
          },
    );
    if (presentation.kind === 'deferred') {
      // SMS review results are delivered through the durable outcome queue.
      // Remove the media-reading notice once that result has been queued.
      if (config.receiverSmsCandidateEnabled) {
        await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
      }
      return;
    }
    await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
    if (presentation.kind === 'message') {
      await reply(
        presentation.text,
        presentation.text === message('en', 'depositUnavailable')
          ? (await depositUnavailableOptions())?.reply_markup
          : undefined,
      );
      return;
    }
    if (presentation.kind === 'support') {
      await reply(presentation.text, await supportKeyboard());
      return;
    }
    if (presentation.kind === 'prompt') {
      const sent = await reply(presentation.text);
      if (
        (result.outcome === 'telebirr_deposit_destination' &&
          (action.kind === 'saved_telebirr_destination_command' ||
            action.kind === 'telebirr_deposit_destination_command')) ||
        (result.outcome === 'combined_deposit_destination' &&
          action.kind === 'saved_combined_destination_command' &&
          result.receivers.some((receiver) => receiver.providerCode === 'telebirr'))
      ) {
        const messageId =
          typeof sent === 'object' && sent !== null && 'message_id' in sent
            ? sent.message_id
            : undefined;
        const recorded =
          typeof messageId === 'number' &&
          (await recordTelegramPaymentInstruction(
            temporaryMessageDependencies,
            action.updateId,
            action.privateChatId,
            messageId,
          ));
        if (!recorded) {
          console.warn('Telegram payment instruction could not be tracked for expiry.');
          await reply(
            message('en', 'depositUnavailable'),
            (await depositUnavailableOptions())?.reply_markup,
          );
        }
      }
      return;
    }
    const keyboard = await kemerbetMenuKeyboard(
      presentation.menu,
      hasSavedPlayerForResult(action, result),
      hasVerifiedPlayerForPlay(action, result),
      action.kind === 'root_menu' && result.outcome === 'menu',
    );
    await reply(presentation.menu.text, keyboard);
    if (
      'privateChatId' in action &&
      (result.outcome === 'menu' || result.outcome === 'player_selection_saved')
    ) {
      void syncPrivateCommands(
        Number(action.privateChatId),
        result.outcome === 'player_selection_saved' || result.selectedPlayerId !== null,
      );
    }
  } catch (error) {
    console.warn(
      { playerActionKind: action.kind },
      'Telegram Player-ID action reply failed after the protected action returned.',
    );
    // Proof acceptance is already decided by the API. A failed Telegram reply
    // must not re-run that action or claim that deposits were unavailable.
    if (isPaymentProofAction(action)) return;
    throw error;
  }
}

async function deliverReferralAction(
  action: TelegramPrivateActionEnvelope,
  botUsername: string,
  reply: (
    text: string,
    keyboard?: InlineKeyboard,
    entities?: readonly ReferralMessageEntity[],
  ) => Promise<unknown>,
): Promise<void> {
  try {
    if (!playerActions.enabled) throw new Error('Telegram player actions are disabled.');
    const result = await deliverTelegramPrivateActionWithRetry(action, playerActions);
    if (
      result.outcome !== 'referral_overview' &&
      result.outcome !== 'referral_payout_preview' &&
      result.outcome !== 'referral_payout_request'
    )
      throw new Error('Unexpected referral result.');
    const presentation = presentTelegramReferral(result, botUsername);
    await reply(
      presentation.text,
      presentation.buttons.length ? inlineMenu(presentation.buttons) : undefined,
      presentation.entities,
    );
  } catch {
    console.warn({ actionKind: action.kind }, 'Referral action is unavailable.');
    await reply('Invite & Earn is unavailable right now. Please try again shortly.');
  }
}

function referralReplyOptions(
  keyboard?: InlineKeyboard,
  entities?: readonly ReferralMessageEntity[],
) {
  return {
    ...(keyboard ? { reply_markup: keyboard } : {}),
    ...(entities?.length ? { entities: [...entities] } : {}),
    link_preview_options: { is_disabled: true as const },
  };
}

bot.on('message', async (context) => {
  const supportOutcome = await handleTelegramSupportMessage(
    {
      text: 'text' in context.message ? context.message.text : undefined,
      chat: context.chat ? { id: context.chat.id, type: context.chat.type } : undefined,
      from: context.from ? { id: context.from.id, isBot: context.from.is_bot } : undefined,
    },
    config.supportContactUrl,
    {
      reply: (text) => context.reply(text),
      resolveContact: supportContact.resolve,
      botUsername: context.me.username,
    },
  );
  if (supportOutcome === 'handled') return;

  if (
    isTelegramPrivateChannelCommand(
      {
        text: 'text' in context.message ? context.message.text : undefined,
        chat: context.chat ? { id: context.chat.id, type: context.chat.type } : undefined,
        from: context.from ? { id: context.from.id, isBot: context.from.is_bot } : undefined,
      },
      context.me.username,
    )
  ) {
    await context.reply('FetanAgent Updates', {
      reply_markup: new InlineKeyboard().url('Open channel', FETANAGENT_UPDATES_CHANNEL_URL),
    });
    return;
  }

  if (playerActions.enabled) {
    const metadata = {
      updateId: context.update.update_id,
      chat: context.chat ? { id: context.chat.id, type: context.chat.type } : undefined,
      from: context.from
        ? {
            id: context.from.id,
            isBot: context.from.is_bot,
            languageCode: context.from.language_code,
          }
        : undefined,
    };
    const text = 'text' in context.message ? context.message.text : undefined;
    const replyToMessage =
      'reply_to_message' in context.message ? context.message.reply_to_message : undefined;
    if (isTelegramPrivateHelpCommand({ ...metadata, command: text })) {
      await context.reply(telegramDepositHelpText(config.receiverSmsCandidateEnabled));
      return;
    }
    if (
      text === '/platform' &&
      context.chat?.type === 'private' &&
      context.from?.id === context.chat.id
    ) {
      const [showKemerbet, showOnewin] = await Promise.all([
        kemerbetDiscoveryEnabled(),
        onewinDiscoveryEnabled(),
      ]);
      if (!showKemerbet && !showOnewin) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      const keyboard = new InlineKeyboard();
      if (showKemerbet) keyboard.text('KemerBet', TELEGRAM_KEMERBET_MENU_CALLBACK_DATA);
      if (showOnewin) {
        if (showKemerbet) keyboard.row();
        keyboard.text('1win', TELEGRAM_ONEWIN_MENU_CALLBACK_DATA);
      }
      await context.reply('Choose your platform:', { reply_markup: keyboard });
      return;
    }
    if (isTelegramSavedPlayerChangeCommand({ ...metadata, command: text })) {
      if (
        !(await selectKemerbetForExplicitChoice(metadata, (replyText, options) =>
          context.reply(replyText, options),
        ))
      )
        return;
      await context.reply(TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT);
      return;
    }
    const rootAction = reduceTelegramRootMenuAction({ ...metadata, command: text });
    if (rootAction) {
      if (!config.onewinCustomerFlowEnabled && (text === '/start' || text === '/menu')) {
        const descriptor = await describeOnewinSession(metadata);
        if (!descriptor) {
          await replyOnewinRouteSupport(
            (replyText, options) => context.reply(replyText, options),
            depositRouteCheckUnavailableText,
          );
          return;
        }
        if (descriptor.status !== 'none' || descriptor.platformCode !== 'kemerbet') {
          let previousOnewinPaymentPending = false;
          if (
            !(await selectKemerbetForExplicitChoice(
              metadata,
              (replyText, options) => context.reply(replyText, options),
              descriptor,
              (result) => {
                previousOnewinPaymentPending =
                  String(result.state) === 'selected_with_pending_onewin';
              },
            ))
          )
            return;
          await replyKemerbetMenuAfterSelection(
            (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            previousOnewinPaymentPending,
          );
          return;
        }
      }
      if (config.onewinCustomerFlowEnabled && (text === '/start' || text === '/menu')) {
        const modeAction = reduceDepositPlatformModeProbeAction(metadata);
        let mode: TelegramPrivateActionResult | undefined;
        try {
          if (modeAction) mode = await deliverTelegramPrivateAction(modeAction, playerActions);
        } catch {
          // The existing platform choice cannot be guessed from a failed lookup.
        }
        if (mode?.outcome !== 'deposit_platform_mode') {
          const keyboard = await supportKeyboard();
          await context.reply(
            depositRouteCheckUnavailableText,
            keyboard ? { reply_markup: keyboard } : undefined,
          );
          return;
        }
        if (mode.platformCode === 'onewin' && modeAction) {
          if (await onewinDiscoveryEnabled()) {
            await deliverPlayerAction(
              { ...modeAction, kind: 'onewin_menu_command' },
              (replyText, keyboard) =>
                context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            );
            return;
          }
          const descriptorAction = reduceOnewinPaymentSessionDescriptorAction(metadata);
          let descriptor: TelegramPrivateActionResult | undefined;
          try {
            if (descriptorAction)
              descriptor = await deliverTelegramPrivateAction(descriptorAction, playerActions);
          } catch {
            // A failed session check must not expose another platform's receiver.
          }
          if (
            descriptor?.outcome !== 'onewin_payment_session_descriptor' ||
            descriptor.status !== 'none'
          ) {
            const keyboard = await hiddenOnewinKeyboard();
            await context.reply(
              descriptor?.outcome === 'onewin_payment_session_descriptor' &&
                descriptor.status === 'active'
                ? 'Your 1win payment request is still open. Send its receipt here or contact /support.'
                : onewinProofIntakeUnavailableText,
              { reply_markup: keyboard },
            );
            return;
          }
          let previousOnewinPaymentPending = false;
          if (
            !(await selectKemerbetForExplicitChoice(
              metadata,
              (replyText, options) => context.reply(replyText, options),
              undefined,
              (result) => {
                previousOnewinPaymentPending =
                  String(result.state) === 'selected_with_pending_onewin';
              },
            ))
          )
            return;
          await replyKemerbetMenuAfterSelection(
            (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            previousOnewinPaymentPending,
          );
          return;
        }
      }
      if (!(await kemerbetDiscoveryEnabled())) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      await deliverPlayerAction(rootAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (text === '/onewin' && !(await onewinDiscoveryEnabled())) {
      await context.reply(onewinHiddenText, { reply_markup: await hiddenOnewinKeyboard() });
      return;
    }
    const onewinMenuAction =
      text === '/onewin' && config.onewinCustomerFlowEnabled
        ? reduceOnewinMenuCommandAction({ ...metadata, command: text })
        : undefined;
    if (onewinMenuAction) {
      await deliverPlayerAction(onewinMenuAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    const referralAction = reduceTelegramReferralCommandAction({ ...metadata, command: text });
    if (referralAction) {
      await deliverReferralAction(
        referralAction,
        context.me.username,
        (replyText, keyboard, entities) =>
          context.reply(replyText, referralReplyOptions(keyboard, entities)),
      );
      return;
    }
    if (
      config.onewinCustomerFlowEnabled &&
      context.chat?.type === 'private' &&
      context.from?.id === context.chat.id &&
      !context.from.is_bot &&
      text !== '/deposit' &&
      !(
        config.receiverSmsCandidateEnabled &&
        isTelegramCbeSmsDepositStartCommand({ ...metadata, command: text })
      ) &&
      isPotentialOnewinPaymentMaterial({
        text,
        hasMedia: 'photo' in context.message || 'document' in context.message,
        isReply: replyToMessage !== undefined,
      })
    ) {
      const hasMedia = 'photo' in context.message || 'document' in context.message;
      const probeAction = reduceOnewinPaymentSessionDescriptorAction(metadata);
      if (!probeAction) return;
      let result: TelegramPrivateActionResult;
      try {
        result = await deliverTelegramPrivateAction(probeAction, playerActions);
        if (result.outcome !== 'onewin_payment_session_descriptor')
          throw new Error('Unexpected 1win payment-session check result.');
      } catch {
        const keyboard = await supportKeyboard();
        await context.reply(
          depositRouteCheckUnavailableText,
          keyboard ? { reply_markup: keyboard } : undefined,
        );
        return;
      }
      if (result.outcome === 'onewin_payment_session_descriptor') {
        // The descriptor includes the durable platform choice. KemerBet numeric IDs therefore
        // need no second 1win capture round trip, while a selected 1win capture still wins.
        if (
          result.platformCode === 'onewin' &&
          (result.status !== 'none' || (await onewinDiscoveryEnabled())) &&
          isPotentialOnewinUserIdText(text)
        ) {
          const captureAction = reduceOnewinCaptureProbeAction({ ...metadata, text });
          let capture: TelegramPrivateActionResult | undefined;
          try {
            if (captureAction)
              capture = await deliverTelegramPrivateAction(captureAction, playerActions);
          } catch {
            // The current platform may own this ID; never fall back to KemerBet on failure.
          }
          if (capture?.outcome !== 'onewin_capture_probe') {
            await context.reply('I couldn’t check your 1win User ID entry. Please try again.');
            return;
          }
          if (capture.active) {
            const userIdAction = reduceOnewinUserIdTextAction({ ...metadata, text }, true);
            if (!userIdAction) {
              await context.reply(ONEWIN_USER_ID_INPUT_TEXT);
              return;
            }
            await deliverPlayerAction(userIdAction, (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            );
            return;
          }
        }
        if (
          result.platformCode === 'onewin' &&
          (result.status === 'active' ||
            result.status === 'proof_pending' ||
            result.status === 'combined_active' ||
            result.status === 'combined_proof_pending' ||
            result.status === 'combined_expired_review') &&
          hasMedia
        ) {
          if (!config.depositMediaQueueEnabled || !config.depositMediaWorkerEnabled) {
            const keyboard = await supportKeyboard();
            await context.reply(
              onewinProofIntakeUnavailableText,
              keyboard ? { reply_markup: keyboard } : undefined,
            );
            return;
          }
          const selection = selectTelegramProofMedia(context.message);
          if (selection.kind !== 'selected') {
            const keyboard = await supportKeyboard();
            await context.reply(
              selection.kind === 'too_large'
                ? 'File too large. Send an image or PDF under 5 MB, or contact /support if you already paid.'
                : 'Send a JPG, PNG or PDF, or contact /support if you already paid.',
              keyboard ? { reply_markup: keyboard } : undefined,
            );
            return;
          }
          const caption = 'caption' in context.message ? (context.message.caption ?? null) : null;
          const enqueue =
            result.status === 'combined_active' ||
            result.status === 'combined_proof_pending' ||
            result.status === 'combined_expired_review'
              ? reduceOnewinCombinedMediaEnqueueAction(
                  metadata,
                  result.requestToken,
                  selection.media,
                  caption,
                )
              : result.status === 'active' || result.status === 'proof_pending'
                ? reduceOnewinMediaEnqueueAction(
                    metadata,
                    { sessionToken: result.sessionToken, providerCode: result.providerCode },
                    selection.media,
                    caption,
                  )
                : undefined;
          if (!enqueue) {
            const keyboard = await supportKeyboard();
            await context.reply(
              onewinProofIntakeUnavailableText,
              keyboard ? { reply_markup: keyboard } : undefined,
            );
            return;
          }
          let newlyEnqueued = false;
          try {
            const queued = await deliverTelegramPrivateActionWithRetry(enqueue, playerActions);
            if (
              (queued.outcome !== 'onewin_media_enqueued' &&
                queued.outcome !== 'onewin_combined_media_enqueued') ||
              !queued.accepted
            )
              throw new Error('The 1win media enqueue was unavailable.');
            newlyEnqueued = queued.newlyEnqueued;
          } catch {
            const keyboard = await supportKeyboard();
            await context.reply(
              '⚠️ I couldn’t confirm your 1win receipt submission. Keep your receipt and contact /support if you already paid.',
              keyboard ? { reply_markup: keyboard } : undefined,
            );
            return;
          }
          if (newlyEnqueued) {
            try {
              await startTelegramTemporaryMessage(
                temporaryMessageDependencies,
                String(metadata.updateId),
                String(context.chat.id),
                TELEGRAM_TEMPORARY_MEDIA_TEXT,
              );
            } catch {
              // The proof is already durably queued; a temporary progress message is optional.
            }
          }
          return;
        }
        if (
          result.platformCode === 'onewin' &&
          (result.status === 'combined_active' ||
            result.status === 'combined_proof_pending' ||
            result.status === 'combined_expired_review')
        ) {
          const candidate = reduceOnewinCombinedProofCandidate({
            request: { requestToken: result.requestToken },
            text: text ?? '',
            sourceKind: 'sms',
          });
          const proofAction = reduceOnewinCombinedTextProofAction(metadata, result, candidate);
          if (proofAction) {
            await deliverPlayerAction(proofAction, (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            );
          } else {
            const keyboard = await supportKeyboard();
            await context.reply(
              presentOnewinProofCandidateFailure(candidate) ?? onewinProofIntakeUnavailableText,
              keyboard ? { reply_markup: keyboard } : undefined,
            );
          }
          return;
        }
        if (
          result.platformCode === 'onewin' &&
          (result.status === 'active' || result.status === 'proof_pending')
        ) {
          const candidate = reduceOnewinSessionProofCandidate({
            session: { sessionToken: result.sessionToken, providerCode: result.providerCode },
            text: text ?? '',
            sourceKind: 'sms',
          });
          const proofAction = reduceOnewinTextProofAction(metadata, result, candidate);
          if (proofAction) {
            await deliverPlayerAction(proofAction, (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            );
          } else {
            const keyboard = await supportKeyboard();
            await context.reply(
              result.status === 'proof_pending' && candidate.kind === 'reference_candidate'
                ? ONEWIN_CBE_BANK_V2_RETRY_TEXT
                : (presentOnewinProofCandidateFailure(candidate) ??
                    onewinProofIntakeUnavailableText),
              keyboard ? { reply_markup: keyboard } : undefined,
            );
          }
          return;
        }
        if (result.platformCode === 'onewin' && result.status !== 'none') {
          const keyboard = await supportKeyboard();
          await context.reply(
            onewinProofIntakeUnavailableText,
            keyboard ? { reply_markup: keyboard } : undefined,
          );
          return;
        }
        if (
          result.platformCode === 'onewin' &&
          !isTelegramGuidedDepositStartCommand({ ...metadata, command: text }) &&
          !(
            config.receiverSmsCandidateEnabled &&
            isTelegramCbeSmsDepositStartCommand({ ...metadata, command: text })
          )
        ) {
          if (await onewinDiscoveryEnabled()) {
            const keyboard = await supportKeyboard();
            await context.reply(
              onewinSelectionGuidanceText,
              keyboard ? { reply_markup: keyboard } : undefined,
            );
          } else {
            await context.reply(onewinReturnGuidanceText, {
              reply_markup: await hiddenOnewinKeyboard(),
            });
          }
          return;
        }
      }
    }
    if (isTelegramGuidedDepositStartCommand({ ...metadata, command: text })) {
      if (config.onewinCustomerFlowEnabled) {
        const descriptorAction = reduceOnewinPaymentSessionDescriptorAction(metadata);
        let descriptor: TelegramPrivateActionResult | undefined;
        try {
          if (descriptorAction)
            descriptor = await deliverTelegramPrivateAction(descriptorAction, playerActions);
        } catch {
          // A generic Deposit command must not guess the platform when the saved choice is unknown.
        }
        if (descriptor?.outcome !== 'onewin_payment_session_descriptor') {
          await replyOnewinRouteSupport(
            (replyText, options) => context.reply(replyText, options),
            depositRouteCheckUnavailableText,
          );
          return;
        }
        if (descriptor.platformCode === 'onewin') {
          if (!(await onewinDiscoveryEnabled())) {
            await context.reply(onewinHiddenText, { reply_markup: await hiddenOnewinKeyboard() });
            return;
          }
          // SQL admission reuses an unproven card or opens the next card after
          // an earlier proof was durably submitted. Prior payments keep their
          // original request and User ID; the menu never decides that binding.
          const combinedAction = reduceOnewinCombinedStartAction(metadata);
          if (combinedAction)
            await deliverPlayerAction(combinedAction, (replyText, keyboard) =>
              context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
            );
          return;
        }
      }
      let selectedKemerbetNow = false;
      if (
        !(await selectKemerbetForExplicitChoice(
          metadata,
          (replyText, options) => context.reply(replyText, options),
          undefined,
          () => {
            selectedKemerbetNow = true;
          },
        ))
      )
        return;
      if (selectedKemerbetNow) {
        await replyKemerbetMenuAfterSelection((replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
        return;
      }
      const methods = await loadTelegramPaymentMethods(
        config.supportContactUrl,
        config.receiverSmsCandidateEnabled,
        fetch,
        Boolean(config.cbeBankCandidateEnabled),
      );
      const action = config.receiverSmsCandidateEnabled
        ? reduceTelegramSavedCombinedDestinationAction(metadata, methods)
        : methods.telebirr
          ? reduceTelegramSavedTelebirrDestinationAction(metadata)
          : undefined;
      if (action)
        await deliverPlayerAction(action, (replyText, keyboard) =>
          context.reply(replyText, replyOptions(keyboard, replyText)),
        );
      else
        await context.reply(message('en', 'depositUnavailable'), await depositUnavailableOptions());
      return;
    }
    if (
      config.receiverSmsCandidateEnabled &&
      isTelegramCbeSmsDepositStartCommand({ ...metadata, command: text })
    ) {
      let selectedKemerbetNow = false;
      if (
        !(await selectKemerbetForExplicitChoice(
          metadata,
          (replyText, options) => context.reply(replyText, options),
          undefined,
          () => {
            selectedKemerbetNow = true;
          },
        ))
      )
        return;
      if (selectedKemerbetNow) {
        await replyKemerbetMenuAfterSelection((replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
        return;
      }
      const action = reduceTelegramSavedCbeSmsDestinationAction(metadata);
      if (action)
        await deliverPlayerAction(action, (replyText, keyboard) =>
          context.reply(replyText, replyOptions(keyboard, replyText)),
        );
      return;
    }
    if (
      !config.onewinCustomerFlowEnabled &&
      context.chat?.type === 'private' &&
      context.from?.id === context.chat.id &&
      !context.from.is_bot &&
      isPotentialOnewinPaymentMaterial({
        text,
        hasMedia: 'photo' in context.message || 'document' in context.message,
        isReply: replyToMessage !== undefined,
      })
    ) {
      const descriptor = await describeOnewinSession(metadata);
      if (!descriptor) {
        await replyOnewinRouteSupport(
          (replyText, options) => context.reply(replyText, options),
          depositRouteCheckUnavailableText,
        );
        return;
      }
      if (descriptor.platformCode !== 'kemerbet') {
        await replyOnewinRouteSupport(
          (replyText, options) => context.reply(replyText, options),
          descriptor.status !== 'none' ? onewinOpenSessionSupportText : onewinReturnGuidanceText,
        );
        return;
      }
    }
    const standalonePlayerId = reduceTelegramStandalonePlayerIdSubmission({
      ...metadata,
      text,
      playerValidationEnabled: config.playerValidationIntakeEnabled,
    });
    if (standalonePlayerId) {
      if (!(await kemerbetDiscoveryEnabled())) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      await deliverPlayerAction(standalonePlayerId, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    const destinationSubmission = reduceTelegramGuidedDepositDestinationSubmission({
      ...metadata,
      text,
      replyToMessage,
      playerValidationEnabled: config.playerValidationIntakeEnabled,
    });
    if (destinationSubmission) {
      if (!(await kemerbetDiscoveryEnabled())) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      if (destinationSubmission.kind === 'action') {
        await deliverPlayerAction(destinationSubmission.action, (replyText, keyboard) =>
          context.reply(replyText, replyOptions(keyboard, replyText)),
        );
      } else {
        await context.reply(TELEGRAM_GUIDED_DEPOSIT_PLAYER_INVALID_TEXT);
      }
      return;
    }
    if (
      ('photo' in context.message || 'document' in context.message) &&
      context.chat?.type === 'private' &&
      context.from?.id === context.chat.id &&
      !context.from.is_bot
    ) {
      if (!(await kemerbetDiscoveryEnabled())) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      const selection = selectTelegramProofMedia(context.message);
      if (selection.kind !== 'selected') {
        await context.reply(
          selection.kind === 'too_large'
            ? 'File too large. Send an image or PDF under 5 MB, or type the reference.'
            : config.receiverSmsCandidateEnabled
              ? 'Send a JPG, PNG or PDF, or type the payment reference.'
              : 'Send a JPG, PNG or PDF, or type the TeleBirr reference.',
          await depositActionOptions(),
        );
        return;
      }
      if (config.depositMediaQueueEnabled) {
        try {
          const queued = await deliverTelegramPrivateActionWithRetry(
            {
              version: 1,
              kind: 'deposit_media_enqueue',
              updateId: String(metadata.updateId),
              privateChatId: String(context.chat.id),
              fileId: selection.media.fileId,
              fileKind: selection.media.kind,
              fileSize: selection.media.fileSize ?? null,
              caption: 'caption' in context.message ? (context.message.caption ?? null) : null,
              promptPlayerId: parseTelegramTelebirrPaymentPromptReply(replyToMessage) ?? null,
            },
            playerActions,
          );
          if (queued.outcome !== 'deposit_media_enqueued' || !queued.accepted) {
            await replyDepositMediaEnqueueFailure(metadata, (replyText, options) =>
              context.reply(replyText, options),
            );
            return;
          }
          if (queued.newlyEnqueued) {
            try {
              await startTelegramTemporaryMessage(
                temporaryMessageDependencies,
                String(metadata.updateId),
                String(context.chat.id),
                TELEGRAM_TEMPORARY_MEDIA_TEXT,
              );
            } catch {
              // Queuing is durable; a temporary progress message is optional.
            }
          }
        } catch {
          await replyDepositMediaEnqueueFailure(metadata, (replyText, options) =>
            context.reply(replyText, options),
          );
        }
        return;
      }
      const temporary = await startTelegramTemporaryMessage(
        temporaryMessageDependencies,
        String(metadata.updateId),
        String(context.chat.id),
        TELEGRAM_TEMPORARY_MEDIA_TEXT,
      );
      const captionV2Submission =
        config.receiverSmsCandidateEnabled && config.cbeBankCandidateEnabled
          ? reduceTelegramAutoReceiverSmsMediaSubmission(
              {
                ...metadata,
                replyToMessage,
                caption: 'caption' in context.message ? context.message.caption : undefined,
                extractedText: '',
                sourceKind: selection.media.kind === 'pdf' ? 'pdf_text' : 'ocr_text',
              },
              true,
            )
          : undefined;
      const captionV2Fallback =
        captionV2Submission?.kind === 'action' &&
        captionV2Submission.action.kind === 'cbe_bank_v2_proof_command'
          ? ({ kind: 'text', text: '' } as const)
          : undefined;
      let extracted: Awaited<ReturnType<typeof extractTelegramProofMediaText>>;
      try {
        extracted = await extractSelectedProofMedia(
          selection.media,
          Boolean('caption' in context.message && context.message.caption?.trim()),
        );
      } catch {
        if (!captionV2Fallback) {
          await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
          await context.reply(
            'I couldn’t read that receipt. Try again or type the reference.',
            await depositActionOptions(),
          );
          return;
        }
        extracted = captionV2Fallback;
      }
      if (extracted.kind !== 'text') {
        if (!captionV2Fallback) {
          await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
          await context.reply(
            extracted.kind === 'busy'
              ? 'Receipt reading is busy. Try again or type the reference.'
              : extracted.kind === 'too_large'
                ? 'File too large. Send an image or PDF under 5 MB, or type the reference.'
                : extracted.kind === 'unreadable'
                  ? unreadableReferenceText
                  : 'I couldn’t read that receipt. Try again or type the reference.',
            await depositActionOptions(),
          );
          return;
        }
        extracted = captionV2Fallback;
      }
      const mediaMetadata = {
        ...metadata,
        caption: 'caption' in context.message ? context.message.caption : undefined,
        extractedText: extracted.text,
        sourceKind: selection.media.kind === 'pdf' ? ('pdf_text' as const) : ('ocr_text' as const),
      };
      if (
        !config.receiverSmsCandidateEnabled &&
        (isCbeBirrReceiptText(extracted.text) || isCbeBirrReceiptText(mediaMetadata.caption))
      ) {
        await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
        await context.reply(
          'CBE Birr deposits are unavailable. Contact support if you already paid.',
        );
        return;
      }
      const mediaSubmission = config.receiverSmsCandidateEnabled
        ? reduceTelegramAutoReceiverSmsMediaSubmission(
            { ...mediaMetadata, replyToMessage },
            Boolean(config.cbeBankCandidateEnabled),
          )
        : parseTelegramTelebirrPaymentPromptReply(replyToMessage)
          ? reduceTelegramGuidedDepositMediaSubmission({ ...mediaMetadata, replyToMessage })
          : reduceTelegramSavedTelebirrMediaSubmission(mediaMetadata);
      if (mediaSubmission?.kind === 'action') {
        await deliverPlayerAction(
          mediaSubmission.action,
          (replyText, keyboard) =>
            context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
          { handle: temporary },
        );
      } else {
        await cancelTelegramTemporaryMessage(temporaryMessageDependencies, temporary);
        await context.reply(
          mediaSubmission?.kind === 'selection_required'
            ? TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT
            : mediaSubmission?.kind === 'ask_ft'
              ? cbeBankFtRequiredText
              : unreadableReferenceText,
          await depositActionOptions(),
        );
      }
      return;
    }
    const autoSmsSubmission = config.receiverSmsCandidateEnabled
      ? reduceTelegramAutoReceiverSmsTextSubmission(
          { ...metadata, command: text, replyToMessage },
          Boolean(config.cbeBankCandidateEnabled),
        )
      : undefined;
    if (autoSmsSubmission) {
      if (autoSmsSubmission.kind === 'action') {
        await deliverPlayerAction(autoSmsSubmission.action, (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
      } else {
        await context.reply(
          autoSmsSubmission.kind === 'selection_required'
            ? TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT
            : autoSmsSubmission.kind === 'ask_ft'
              ? cbeBankFtRequiredText
              : TELEGRAM_INVALID_PAYMENT_REFERENCE_TEXT,
          await depositActionOptions(),
        );
      }
      return;
    }
    const cbeSmsSubmission = config.receiverSmsCandidateEnabled
      ? reduceTelegramSavedCbeSmsProofSubmission(
          { ...metadata, command: text },
          config.receiverSmsCandidateEnabled,
        )
      : undefined;
    if (cbeSmsSubmission) {
      if (cbeSmsSubmission.kind === 'action') {
        await deliverPlayerAction(cbeSmsSubmission.action, (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
      } else {
        await context.reply(
          cbeSmsSubmission.kind === 'selection_required'
            ? TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT
            : TELEGRAM_INVALID_PAYMENT_REFERENCE_TEXT,
          await depositActionOptions(),
        );
      }
      return;
    }
    const guidedSubmission = config.receiverSmsCandidateEnabled
      ? undefined
      : reduceTelegramGuidedDepositProofSubmission({ ...metadata, text, replyToMessage });
    if (guidedSubmission) {
      if (guidedSubmission.kind === 'action') {
        await deliverPlayerAction(guidedSubmission.action, (replyText, keyboard) =>
          context.reply(replyText, replyOptions(keyboard, replyText)),
        );
      } else {
        await context.reply(
          guidedSubmission.kind === 'selection_required'
            ? TELEGRAM_GUIDED_DEPOSIT_SELECTION_TEXT
            : TELEGRAM_GUIDED_DEPOSIT_INVALID_TEXT,
          await depositActionOptions(),
        );
      }
      return;
    }
    const cbeDryRunAction = reduceTelegramCbeBirrDryRunCommand({ ...metadata, command: text });
    if (cbeDryRunAction) {
      await deliverPlayerAction(cbeDryRunAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    const proofSubmission = reduceTelegramDepositProofSubmission(
      { ...metadata, command: text },
      config.receiverSmsCandidateEnabled,
      Boolean(config.cbeBankCandidateEnabled),
    );
    if (proofSubmission) {
      if (proofSubmission.kind === 'action') {
        await deliverPlayerAction(proofSubmission.action, (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
      } else {
        await context.reply(
          proofSubmission.kind === 'selection_required'
            ? telegramDepositReferenceSelectionText(config.receiverSmsCandidateEnabled)
            : telegramDepositHelpText(config.receiverSmsCandidateEnabled),
          await depositActionOptions(),
        );
      }
      return;
    }
    const depositAction = reduceTelegramDepositStatusCommand({ ...metadata, command: text });
    if (depositAction) {
      await deliverPlayerAction(depositAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (isRecognizedTelegramDepositStatusCommand({ ...metadata, command: text })) {
      await context.reply(TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT, await depositActionOptions());
      return;
    }
    if (!config.receiverSmsCandidateEnabled && isCbeBirrReceiptText(text)) {
      await context.reply(
        'CBE Birr deposits are unavailable. Contact support if you already paid.',
      );
      return;
    }
    const savedProof = config.receiverSmsCandidateEnabled
      ? undefined
      : reduceTelegramSavedTelebirrProofSubmission({ ...metadata, command: text });
    if (savedProof) {
      if (savedProof.kind === 'action') {
        await deliverPlayerAction(savedProof.action, (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
      } else {
        await context.reply(
          savedProof.kind === 'selection_required'
            ? TELEGRAM_GUIDED_DEPOSIT_SELECTION_TEXT
            : TELEGRAM_GUIDED_DEPOSIT_INVALID_TEXT,
          await depositActionOptions(),
        );
      }
      return;
    }
    if (
      !config.playerValidationIntakeEnabled &&
      !(typeof text === 'string' && text.startsWith('/'))
    ) {
      const playerIdAction = reduceTelegramPlayerIdTextAction({ ...metadata, text });
      if (playerIdAction) {
        if (!(await kemerbetDiscoveryEnabled())) {
          await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
          return;
        }
        await deliverPlayerAction(playerIdAction, (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
        return;
      }
    }
  }

  if (!apiIngress.enabled) {
    if (
      playerActions.enabled &&
      context.chat?.type === 'private' &&
      context.from?.id === context.chat.id &&
      context.from.is_bot === false
    ) {
      await context.reply(message('en', 'unrecognizedPrivateMessage'));
    }
    return;
  }

  const inbound = toTelegramPrivateInboundEvent({
    updateId: context.update.update_id,
    chat: context.chat
      ? {
          id: context.chat.id,
          type: context.chat.type,
        }
      : undefined,
    from: context.from
      ? {
          id: context.from.id,
          isBot: context.from.is_bot,
          firstName: context.from.first_name,
          lastName: context.from.last_name,
          username: context.from.username,
          languageCode: context.from.language_code,
        }
      : undefined,
  });
  if (!inbound) return;

  try {
    await deliverTelegramPrivateInboundWithRetry(inbound, apiIngress);
  } catch {
    console.warn(
      { updateId: inbound.updateId },
      'Private Telegram inbound delivery was unavailable; no customer action was started.',
    );
    await context.reply(message(inbound.preferredLocale, 'inboxUnavailable'));
    return;
  }

  await context.reply(
    message(
      inbound.preferredLocale,
      playerActions.enabled ? 'unrecognizedPrivateMessage' : 'stageZero',
    ),
  );
});

if (playerActions.enabled) {
  bot.on('callback_query:data', async (context) => {
    const callbackMetadata = {
      updateId: context.update.update_id,
      chat: context.chat ? { id: context.chat.id, type: context.chat.type } : undefined,
      from: context.from
        ? {
            id: context.from.id,
            isBot: context.from.is_bot,
            languageCode: context.from.language_code,
          }
        : undefined,
      callbackData: context.callbackQuery.data,
    };
    const guidedDepositStart = isTelegramGuidedDepositStartCallback(callbackMetadata);
    const kemerbetSwitchAction = reduceKemerbetMenuCallbackAction(callbackMetadata);
    const kemerbetOpenMenuAction =
      callbackMetadata.callbackData === KEMERBET_OPEN_MENU_CALLBACK_DATA
        ? reduceTelegramRootMenuAction({ ...callbackMetadata, command: '/menu' })
        : undefined;
    const onewinAction =
      reduceOnewinMenuCallbackAction(callbackMetadata) ??
      reduceOnewinUserIdBeginCallbackAction(callbackMetadata) ??
      reduceOnewinSavedUserIdChangeCallbackAction(callbackMetadata);
    const onewinDepositMenuAction = reduceOnewinCombinedDepositCallbackAction(callbackMetadata);
    const onewinMethodAction = reduceOnewinPaymentMethodCallbackAction(callbackMetadata);
    const referralAction = reduceTelegramReferralCallbackAction(callbackMetadata);
    const changePlayer = isTelegramSavedPlayerChangeCallback(callbackMetadata);
    const action =
      reduceTelegramDepositProofStatusCallbackAction(callbackMetadata) ??
      reduceTelegramPlayerRegistrationCallbackAction(callbackMetadata);
    await context.answerCallbackQuery();
    if (kemerbetOpenMenuAction) {
      if (!(await kemerbetDiscoveryEnabled())) {
        await replyKemerbetUnavailable((replyText, options) => context.reply(replyText, options));
        return;
      }
      const modeAction = reduceDepositPlatformModeProbeAction(callbackMetadata);
      let mode: TelegramPrivateActionResult | undefined;
      try {
        if (modeAction) mode = await deliverTelegramPrivateAction(modeAction, playerActions);
      } catch {
        // A stale button must not open a different platform's menu when the mode is unknown.
      }
      if (mode?.outcome !== 'deposit_platform_mode' || mode.platformCode !== 'kemerbet') {
        await context.reply('Choose KemerBet to open its menu.', {
          reply_markup: new InlineKeyboard().text(
            '🔄 Switch to KemerBet',
            TELEGRAM_KEMERBET_MENU_CALLBACK_DATA,
          ),
        });
        return;
      }
      await deliverPlayerAction(kemerbetOpenMenuAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (kemerbetSwitchAction) {
      let previousOnewinPaymentPending = false;
      if (
        !(await selectKemerbetForExplicitChoice(
          callbackMetadata,
          (replyText, options) => context.reply(replyText, options),
          undefined,
          (result) => {
            previousOnewinPaymentPending = String(result.state) === 'selected_with_pending_onewin';
          },
        ))
      )
        return;
      await replyKemerbetMenuAfterSelection(
        (replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        previousOnewinPaymentPending,
      );
      return;
    }
    if (
      (onewinAction || onewinDepositMenuAction || onewinMethodAction) &&
      !(await onewinDiscoveryEnabled())
    ) {
      await context.reply(onewinHiddenText, { reply_markup: await hiddenOnewinKeyboard() });
      return;
    }
    if (onewinAction) {
      await deliverPlayerAction(onewinAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (onewinDepositMenuAction) {
      await deliverPlayerAction(onewinDepositMenuAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (onewinMethodAction) {
      await deliverPlayerAction(onewinMethodAction, (replyText, keyboard) =>
        context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
      );
      return;
    }
    if (referralAction) {
      await deliverReferralAction(
        referralAction,
        context.me.username,
        (replyText, keyboard, entities) =>
          context.reply(replyText, referralReplyOptions(keyboard, entities)),
      );
      return;
    }
    if (guidedDepositStart) {
      // The old KemerBet Deposit button is an explicit choice of KemerBet.
      // The signed selector preserves any earlier 1win payment independently.
      let selectedKemerbetNow = false;
      let previousOnewinPaymentPending = false;
      if (
        !(await selectKemerbetForExplicitChoice(
          callbackMetadata,
          (replyText, options) => context.reply(replyText, options),
          undefined,
          (result) => {
            selectedKemerbetNow = true;
            previousOnewinPaymentPending = String(result.state) === 'selected_with_pending_onewin';
          },
        ))
      )
        return;
      if (selectedKemerbetNow) {
        await replyKemerbetMenuAfterSelection(
          (replyText, keyboard) =>
            context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
          previousOnewinPaymentPending,
        );
        return;
      }
      const methods = await loadTelegramPaymentMethods(
        config.supportContactUrl,
        config.receiverSmsCandidateEnabled,
        fetch,
        Boolean(config.cbeBankCandidateEnabled),
      );
      const savedAction = config.receiverSmsCandidateEnabled
        ? reduceTelegramSavedCombinedDestinationAction(callbackMetadata, methods)
        : methods.telebirr
          ? reduceTelegramSavedTelebirrDestinationAction(callbackMetadata)
          : undefined;
      if (savedAction)
        await deliverPlayerAction(savedAction, (replyText, keyboard) =>
          context.reply(replyText, replyOptions(keyboard, replyText)),
        );
      else
        await context.reply(message('en', 'depositUnavailable'), await depositUnavailableOptions());
      return;
    }
    if (changePlayer) {
      if (
        !(await selectKemerbetForExplicitChoice(callbackMetadata, (replyText, options) =>
          context.reply(replyText, options),
        ))
      )
        return;
      await context.reply(TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT);
      return;
    }
    if (config.playerValidationIntakeEnabled && action?.kind === 'player_registration_callback') {
      if (
        !(await selectKemerbetForExplicitChoice(callbackMetadata, (replyText, options) =>
          context.reply(replyText, options),
        ))
      )
        return;
      await context.reply(TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT);
      return;
    }
    if (!action) {
      if (isRecognizedTelegramDepositProofStatusCallback(callbackMetadata)) {
        await context.reply(TELEGRAM_DEPOSIT_STATUS_UNAVAILABLE_TEXT, await depositActionOptions());
      }
      return;
    }
    if (action.kind === 'player_registration_callback') {
      let selectedKemerbetNow = false;
      if (
        !(await selectKemerbetForExplicitChoice(
          callbackMetadata,
          (replyText, options) => context.reply(replyText, options),
          undefined,
          () => {
            selectedKemerbetNow = true;
          },
        ))
      )
        return;
      if (selectedKemerbetNow) {
        await replyKemerbetMenuAfterSelection((replyText, keyboard) =>
          context.reply(replyText, keyboard ? { reply_markup: keyboard } : undefined),
        );
        return;
      }
    }
    await deliverPlayerAction(action, (replyText, keyboard) =>
      context.reply(replyText, replyOptions(keyboard, replyText)),
    );
  });
}

async function processQueuedOnewinMedia(
  delivery: Extract<
    TelegramPrivateActionResult,
    { readonly outcome: 'onewin_media_delivery' | 'onewin_combined_media_delivery' }
  >,
): Promise<void> {
  if (!playerActions.enabled) throw new Error('Telegram private actions are disabled.');
  const chatId = Number(delivery.privateChatId);
  const media: TelegramProofMedia = {
    kind: delivery.fileKind,
    fileId: delivery.fileId,
    fileSize: delivery.fileSize ?? undefined,
  };
  const sourceKind = delivery.fileKind === 'pdf' ? ('pdf_text' as const) : ('ocr_text' as const);
  const session =
    delivery.outcome === 'onewin_media_delivery'
      ? { sessionToken: delivery.sessionToken, providerCode: delivery.providerCode }
      : null;
  const reply = (text: string, keyboard?: InlineKeyboard) =>
    bot.api.sendMessage(chatId, text, keyboard ? { reply_markup: keyboard } : undefined);
  const replyWithSupport = async (text: string): Promise<void> => {
    const keyboard = await supportKeyboard();
    if (!keyboard) throw new Error('The 1win Support action is unavailable.');
    await reply(text, keyboard);
  };
  const captionV2 = session
    ? reduceOnewinSessionProofCandidate({
        session,
        text: '',
        caption: delivery.caption ?? '',
        sourceKind,
      })
    : reduceOnewinCombinedProofCandidate({
        request: {
          requestToken: (
            delivery as Extract<
              TelegramPrivateActionResult,
              { readonly outcome: 'onewin_combined_media_delivery' }
            >
          ).requestToken,
        },
        text: '',
        caption: delivery.caption ?? '',
        sourceKind,
      });
  const captionV2Fallback =
    captionV2.kind === 'cbe_bank_v2_candidate' ? ({ kind: 'text', text: '' } as const) : undefined;
  let extracted: Awaited<ReturnType<typeof extractSelectedProofMedia>>;
  try {
    extracted = await extractSelectedProofMedia(media, Boolean(delivery.caption?.trim()));
  } catch {
    if (!captionV2Fallback) throw new Error('The 1win media extraction will retry.');
    extracted = captionV2Fallback;
  }
  if (extracted.kind !== 'text') {
    if (captionV2Fallback) extracted = captionV2Fallback;
    else if (extracted.kind === 'busy') throw new Error('The 1win media extraction is busy.');
    else {
      await replyWithSupport(
        extracted.kind === 'too_large'
          ? 'File too large. Send an image or PDF under 5 MB, or contact /support if you already paid.'
          : 'I couldn’t read the reference. Send a clearer receipt or type the reference, or contact /support if you already paid.',
      );
      return;
    }
  }
  const candidate =
    delivery.outcome === 'onewin_media_delivery'
      ? reduceOnewinSessionProofCandidate({
          session: { sessionToken: delivery.sessionToken, providerCode: delivery.providerCode },
          text: extracted.text,
          caption: delivery.caption ?? '',
          sourceKind,
        })
      : reduceOnewinCombinedProofCandidate({
          request: { requestToken: delivery.requestToken },
          text: extracted.text,
          caption: delivery.caption ?? '',
          sourceKind,
        });
  const proofAction =
    delivery.outcome === 'onewin_media_delivery'
      ? reduceOnewinLeasedMediaProofAction(
          delivery,
          { sessionToken: delivery.sessionToken, providerCode: delivery.providerCode },
          candidate as ReturnType<typeof reduceOnewinSessionProofCandidate>,
        )
      : reduceOnewinCombinedLeasedMediaProofAction(
          delivery,
          candidate as ReturnType<typeof reduceOnewinCombinedProofCandidate>,
        );
  if (!proofAction) {
    await replyWithSupport(
      presentOnewinProofCandidateFailure(candidate) ?? onewinProofIntakeUnavailableText,
    );
    return;
  }
  const result = await deliverTelegramPrivateActionWithRetry(proofAction, playerActions);
  if (result.outcome === 'onewin_unavailable')
    throw new Error('The 1win leased proof capture will retry.');
  if (!isOnewinPrivateActionResult(result))
    throw new Error('Unexpected 1win leased proof response.');
  const presentation = await presentOnewinPrivateActionResult(result, {
    supportContactUrl: config.supportContactUrl,
  });
  if (presentation.kind === 'deferred') return;
  if (presentation.kind === 'menu') throw new Error('Unexpected 1win media proof menu.');
  const keyboard = presentation.kind === 'support' ? await supportKeyboard() : undefined;
  if (presentation.kind === 'support' && !keyboard)
    throw new Error('The 1win Support action is unavailable.');
  try {
    await reply(presentation.text, keyboard);
  } catch (error) {
    // A candidate was already captured. Never repeat it solely because Telegram delivery failed.
    if (result.outcome !== 'onewin_payment_candidate_received') throw error;
  }
}

async function processQueuedDepositMedia(
  delivery: Extract<TelegramPrivateActionResult, { readonly outcome: 'deposit_media_delivery' }>,
): Promise<void> {
  const chatId = Number(delivery.privateChatId);
  const reply = (text: string, keyboard?: InlineKeyboard) =>
    bot.api.sendMessage(chatId, text, keyboard ? { reply_markup: keyboard } : undefined);
  const media: TelegramProofMedia = {
    kind: delivery.fileKind,
    fileId: delivery.fileId,
    fileSize: delivery.fileSize ?? undefined,
  };
  const metadata = {
    updateId: Number(delivery.updateId),
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, isBot: false, languageCode: 'en' },
    replyToMessage: undefined,
    caption: delivery.caption ?? undefined,
    sourceKind: delivery.fileKind === 'pdf' ? ('pdf_text' as const) : ('ocr_text' as const),
  };
  const captionV2Submission =
    config.cbeBankCandidateEnabled && config.receiverSmsCandidateEnabled
      ? reduceTelegramAutoReceiverSmsMediaSubmission({ ...metadata, extractedText: '' }, true)
      : undefined;
  const captionV2Fallback =
    captionV2Submission?.kind === 'action' &&
    captionV2Submission.action.kind === 'cbe_bank_v2_proof_command'
      ? ({ kind: 'text', text: '' } as const)
      : undefined;
  let extracted: Awaited<ReturnType<typeof extractSelectedProofMedia>>;
  try {
    extracted = await extractSelectedProofMedia(media, Boolean(delivery.caption?.trim()));
  } catch {
    if (!captionV2Fallback) {
      await reply(
        'I couldn’t read that receipt. Try again or type the reference.',
        (await depositActionOptions())?.reply_markup,
      );
      return;
    }
    extracted = captionV2Fallback;
  }
  if (extracted.kind !== 'text') {
    if (!captionV2Fallback) {
      await reply(
        extracted.kind === 'busy'
          ? 'Receipt reading is busy. Try again or type the reference.'
          : extracted.kind === 'too_large'
            ? 'File too large. Send an image or PDF under 5 MB, or type the reference.'
            : extracted.kind === 'unreadable'
              ? unreadableReferenceText
              : 'I couldn’t read that receipt. Try again or type the reference.',
        (await depositActionOptions())?.reply_markup,
      );
      return;
    }
    extracted = captionV2Fallback;
  }
  const mediaSubmission = reduceTelegramAutoReceiverSmsMediaSubmission(
    { ...metadata, extractedText: extracted.text },
    Boolean(config.cbeBankCandidateEnabled),
  );
  if (mediaSubmission?.kind === 'action') {
    if (
      mediaSubmission.action.kind !== 'saved_receiver_sms_proof_command' &&
      mediaSubmission.action.kind !== 'saved_cbe_bank_proof_command' &&
      mediaSubmission.action.kind !== 'cbe_bank_v2_proof_command'
    )
      throw new Error('Unexpected queued media action.');
    if (delivery.selectedPlayerId === null) {
      await reply(TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT);
      return;
    }
    const bankProof =
      mediaSubmission.action.kind === 'saved_cbe_bank_proof_command' ||
      mediaSubmission.action.kind === 'cbe_bank_v2_proof_command';
    try {
      await deliverPlayerAction(
        mediaSubmission.action.kind === 'cbe_bank_v2_proof_command'
          ? { ...mediaSubmission.action, playerId: delivery.selectedPlayerId }
          : {
              ...mediaSubmission.action,
              kind: 'deposit_proof_command',
              providerCode: bankProof ? 'cbe_bank' : mediaSubmission.action.providerCode,
              playerId: delivery.selectedPlayerId,
            },
        reply,
        { handle: undefined, retryOnFailure: true },
      );
    } catch (error) {
      if (!bankProof || !(error instanceof QueuedTelegramPlayerActionDeliveryUnavailableError))
        throw error;
      // A failed private action has no acknowledged result. Keep the existing
      // one-use claim as authority if it was accepted, and clear this media job
      // after a visible retry prompt instead of blocking this chat indefinitely.
      await reply(
        TELEGRAM_PAYMENT_SUBMISSION_UNCONFIRMED_TEXT,
        (await depositUnavailableOptions())?.reply_markup,
      );
    }
  } else {
    await reply(
      mediaSubmission?.kind === 'selection_required'
        ? TELEGRAM_MULTIPLE_PAYMENT_REFERENCES_TEXT
        : mediaSubmission?.kind === 'ask_ft'
          ? cbeBankFtRequiredText
          : unreadableReferenceText,
      (await depositActionOptions())?.reply_markup,
    );
  }
}

bot.catch((error) => {
  console.error(
    {
      updateId: error.ctx.update.update_id,
      playerActionsEnabled: playerActions.enabled,
    },
    'Telegram bot update handling failed; processing or reply delivery may be incomplete.',
  );
});

const outcomeNotifierAbort = new AbortController();
let outcomeNotifier: Promise<void> | undefined;
let onewinOutcomeNotifier: Promise<void> | undefined;
const mediaWorkerAbort = new AbortController();
let mediaWorker: Promise<void> | undefined;
let onewinMediaWorker: Promise<void> | undefined;
await runTelegramPolling(
  bot,
  {
    allowed_updates: playerActions.enabled ? ['message', 'callback_query'] : ['message'],
    onStart: (botInfo) => {
      // Warm the fallback while Owner is healthy, before a later deposit outage.
      if (config.nodeEnv === 'production') {
        void supportContact.resolve();
        supportRefreshTimer = setInterval(() => void supportContact.resolve(), 60_000);
        supportRefreshTimer.unref();
      }
      if (playerActions.enabled) {
        if (config.depositMediaWorkerEnabled) {
          mediaWorker = runTelegramDepositMediaWorker(
            {
              request: (action) => deliverTelegramPrivateActionWithRetry(action, playerActions),
              process: processQueuedDepositMedia,
            },
            mediaWorkerAbort.signal,
          );
          if (config.onewinCustomerFlowEnabled && config.depositMediaQueueEnabled)
            onewinMediaWorker = runTelegramOnewinMediaWorker(
              {
                request: (action) => deliverTelegramPrivateActionWithRetry(action, playerActions),
                process: processQueuedOnewinMedia,
              },
              mediaWorkerAbort.signal,
            );
        }
        outcomeNotifier = runTelegramDepositOutcomeNotifier(
          {
            request: (action) => deliverTelegramPrivateActionWithRetry(action, playerActions),
            send: async (chatId, text, showDepositButton, showSupportButton) => {
              const keyboard = showSupportButton
                ? await supportKeyboard()
                : showDepositButton
                  ? inlineMenu(
                      await availableButtonsWithPlayAndWithdrawal(
                        'kemerbet',
                        outcomeActions,
                        true,
                        true,
                      ),
                    )
                  : undefined;
              // A review notice promises a direct Support action. Keep the
              // durable delivery pending if the public contact is temporarily
              // unavailable instead of sending a message without its button.
              if (showSupportButton && !keyboard) {
                throw new Error('Telegram Support action is unavailable for the deposit notice.');
              }
              const sent = await bot.api.sendMessage(
                chatId,
                text,
                keyboard ? { reply_markup: keyboard } : undefined,
              );
              if (showDepositButton) void syncPrivateCommands(chatId, true);
              return sent;
            },
            delete: (chatId, messageId) => bot.api.deleteMessage(chatId, messageId),
            sendReferral: (chatId, text, showCreditRequest) =>
              bot.api.sendMessage(
                chatId,
                text,
                showCreditRequest
                  ? {
                      reply_markup: inlineMenu([
                        { text: 'Credit request', callbackData: 'rwp1.preview' },
                      ]),
                    }
                  : undefined,
              ),
          },
          outcomeNotifierAbort.signal,
        );
        if (config.onewinOutcomeNotifierEnabled)
          onewinOutcomeNotifier = runTelegramOnewinOutcomeNotifier(
            {
              request: (action) => deliverTelegramPrivateActionWithRetry(action, playerActions),
              send: async (chatId, text, showSupportButton) => {
                const keyboard = showSupportButton ? await supportKeyboard() : undefined;
                if (showSupportButton && !keyboard)
                  throw new Error('Telegram Support action is unavailable for the 1win notice.');
                return bot.api.sendMessage(
                  chatId,
                  text,
                  keyboard ? { reply_markup: keyboard } : undefined,
                );
              },
            },
            outcomeNotifierAbort.signal,
          );
        void bot.api
          .setMyCommands([...TELEGRAM_PRIVATE_HOME_COMMANDS], {
            scope: { type: 'all_private_chats' },
          })
          .catch(() => console.warn('Telegram private command menu could not be published.'));
      }
      console.info(
        {
          username: botInfo.username,
          playerActionsEnabled: config.telegramActionChannel.enabled,
        },
        config.telegramBetaAdmission.enabled
          ? 'Telegram bot started with configured private admission and action handlers.'
          : playerActions.enabled
            ? 'Telegram bot started with private action handlers.'
            : 'Telegram bot started in Stage 0 mode.',
      );
    },
  },
  {
    onShutdown: () => {
      if (supportRefreshTimer) clearInterval(supportRefreshTimer);
      outcomeNotifierAbort.abort();
      mediaWorkerAbort.abort();
      pollingReadiness.stop();
    },
  },
);
await outcomeNotifier;
await onewinOutcomeNotifier;
await mediaWorker;
await onewinMediaWorker;
