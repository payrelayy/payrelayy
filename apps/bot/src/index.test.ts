import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
  buildTelegramTelebirrPaymentPrompt,
  buildTelegramCombinedPaymentPrompt,
} from './telegram-guided-deposit.js';

const runtime = vi.hoisted(() => ({
  actionDeliveries: [] as unknown[],
  actionResult: { version: 1, outcome: 'player_id_pending' } as unknown,
  actionResultsByKind: {} as Record<string, unknown>,
  actionError: false,
  observeOnewinSessionDescriptor: false,
  descriptorAfterEnqueueError: undefined as unknown,
  admissionCalls: [] as unknown[],
  admissionOutcome: 'ignored' as 'ignored' | 'admitted' | 'unavailable',
  callbackHandler: undefined as ((context: unknown) => Promise<void>) | undefined,
  catchHandler: undefined as ((error: unknown) => void) | undefined,
  captureSentMessages: false,
  commandUpdates: [] as { kind: string; commands?: unknown; scope: unknown }[],
  config: undefined as unknown,
  ingressDeliveries: [] as unknown[],
  instructionRecords: [] as unknown[],
  mediaReads: [] as unknown[],
  mediaResult: { kind: 'text', text: 'Transaction ID: SYNTB00000001' } as unknown,
  mediaWorkerProcess: undefined as ((delivery: unknown) => Promise<void>) | undefined,
  onewinMediaWorkerProcess: undefined as ((delivery: unknown) => Promise<void>) | undefined,
  messageHandler: undefined as ((context: unknown) => Promise<void>) | undefined,
  outcomeSend: undefined as
    | ((
        chatId: number,
        text: string,
        showDepositButton: boolean,
        showSupportButton?: boolean,
      ) => Promise<{ message_id: number }>)
    | undefined,
  onewinOutcomeSend: undefined as
    | ((
        chatId: number,
        text: string,
        showSupportButton: boolean,
      ) => Promise<{ message_id: number }>)
    | undefined,
  referralSend: undefined as
    | ((
        chatId: number,
        text: string,
        showCreditRequest: boolean,
      ) => Promise<{ message_id: number }>)
    | undefined,
  sentMessages: [] as Array<{
    chatId: number;
    text: string;
    buttons: Array<{ text: string; callbackData?: string; url?: string }> | undefined;
    rows: Array<Array<{ text: string; callbackData?: string; url?: string }>> | undefined;
  }>,
  startOptions: undefined as
    | {
        readonly allowed_updates: readonly string[];
        readonly onStart: (botInfo: { readonly username: string }) => void | Promise<void>;
      }
    | undefined,
}));

vi.mock('@fetanagent/config/bot', () => ({
  BOT_PUBLIC_SUPPORT_CONTACT_URL: 'https://owner.fetanagent.com/v1/public/support-contact',
  loadBotConfig: () => runtime.config,
  redactedBotConfigForLog: () => ({ redacted: true }),
}));

vi.mock('grammy', () => ({
  Bot: class {
    public api = {
      config: { use: vi.fn() },
      setMyCommands: async (commands: unknown, options: { scope: unknown }) => {
        runtime.commandUpdates.push({ kind: 'set', commands, scope: options.scope });
        return true;
      },
      deleteMyCommands: async (options: { scope: unknown }) => {
        runtime.commandUpdates.push({ kind: 'delete', scope: options.scope });
        return true;
      },
      sendMessage: async (
        chatId: number,
        text: string,
        options?: {
          reply_markup?: {
            buttons: Array<{ text: string; callbackData?: string; url?: string }>;
            rows: Array<Array<{ text: string; callbackData?: string; url?: string }>>;
          };
        },
      ) => {
        if (!runtime.captureSentMessages) throw new Error('Bot sendMessage is unavailable.');
        runtime.sentMessages.push({
          chatId,
          text,
          buttons: options?.reply_markup?.buttons,
          rows: options?.reply_markup?.rows,
        });
        return { message_id: 42 };
      },
    };
    public async init(): Promise<void> {}
    public use(_middleware: unknown): void {}

    public on(event: string, handler: (context: unknown) => Promise<void>): void {
      if (event === 'message') runtime.messageHandler = handler;
      if (event === 'callback_query:data') runtime.callbackHandler = handler;
    }

    public catch(handler: (error: unknown) => void): void {
      runtime.catchHandler = handler;
    }

    public stop(): void {}

    public async start(options: typeof runtime.startOptions): Promise<void> {
      runtime.startOptions = options;
    }
  },
  InlineKeyboard: class {
    public buttons: { text: string; callbackData?: string; url?: string }[] = [];
    public rows: { text: string; callbackData?: string; url?: string }[][] = [[]];

    public text(text: string, callbackData: string): this {
      const button = { text, callbackData };
      this.buttons.push(button);
      this.rows.at(-1)!.push(button);
      return this;
    }

    public row(): this {
      this.rows.push([]);
      return this;
    }

    public url(text: string, url: string): this {
      const button = { text, url };
      this.buttons.push(button);
      this.rows.at(-1)!.push(button);
      return this;
    }
  },
}));

vi.mock('./telegram-polling-readiness.js', () => ({
  createTelegramPollingReadiness: () => ({ transformer: vi.fn(), stop: vi.fn() }),
}));

vi.mock('./telegram-polling-lifecycle.js', () => ({
  runTelegramPolling: async (_bot: unknown, options: typeof runtime.startOptions) => {
    runtime.startOptions = options;
  },
}));

vi.mock('./telegram-deposit-outcome-notifier.js', () => ({
  runTelegramDepositOutcomeNotifier: async (dependencies: {
    send: typeof runtime.outcomeSend;
    sendReferral: typeof runtime.referralSend;
  }) => {
    runtime.outcomeSend = dependencies.send;
    runtime.referralSend = dependencies.sendReferral;
  },
}));

vi.mock('./telegram-onewin-outcome-notifier.js', () => ({
  runTelegramOnewinOutcomeNotifier: async (dependencies: {
    send: typeof runtime.onewinOutcomeSend;
  }) => {
    runtime.onewinOutcomeSend = dependencies.send;
  },
}));

vi.mock('./telegram-deposit-media-worker.js', () => ({
  runTelegramDepositMediaWorker: async (dependencies: {
    process: (delivery: unknown) => Promise<void>;
  }) => {
    runtime.mediaWorkerProcess = dependencies.process;
  },
}));

vi.mock('./telegram-onewin-media-worker.js', () => ({
  runTelegramOnewinMediaWorker: async (dependencies: {
    process: (delivery: unknown) => Promise<void>;
  }) => {
    runtime.onewinMediaWorkerProcess = dependencies.process;
  },
}));

vi.mock('./telegram-beta-invite-admission.js', () => ({
  handleTelegramBetaInviteMessage: async (...arguments_: unknown[]) => {
    runtime.admissionCalls.push(arguments_);
    return runtime.admissionOutcome;
  },
}));

vi.mock('./telegram-private-action-client.js', () => {
  const deliver = async (action: { kind: string }) => {
    if (
      action.kind === 'onewin_payment_session_descriptor_command' &&
      !(runtime.config as { onewinCustomerFlowEnabled?: boolean } | undefined)
        ?.onewinCustomerFlowEnabled &&
      !runtime.observeOnewinSessionDescriptor
    )
      return {
        version: 1,
        outcome: 'onewin_payment_session_descriptor',
        status: 'none',
        platformCode: 'kemerbet',
        sessionToken: null,
        providerCode: null,
        paymentDeadline: null,
      };
    runtime.actionDeliveries.push(action);
    if (action.kind === 'deposit_media_enqueue' && runtime.descriptorAfterEnqueueError) {
      runtime.actionResultsByKind.onewin_payment_session_descriptor_command =
        runtime.descriptorAfterEnqueueError;
      throw new Error('The guarded media enqueue rejected this route.');
    }
    if (runtime.actionError) throw new Error('Simulated transport failure.');
    return runtime.actionResultsByKind[action.kind] ?? runtime.actionResult;
  };
  return {
    deliverTelegramPrivateAction: deliver,
    deliverTelegramPrivateActionWithRetry: deliver,
  };
});

vi.mock('./telegram-payment-instruction-expiry.js', () => ({
  recordTelegramPaymentInstruction: async (...arguments_: unknown[]) => {
    runtime.instructionRecords.push(arguments_);
    return true;
  },
}));

vi.mock('./telegram-ingress.js', () => ({
  toTelegramPrivateInboundEvent: (metadata: { readonly updateId: number }) => ({
    updateId: String(metadata.updateId),
    preferredLocale: 'en',
  }),
  deliverTelegramPrivateInboundWithRetry: async (inbound: unknown) => {
    runtime.ingressDeliveries.push(inbound);
  },
}));

vi.mock('./telegram-deposit-media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./telegram-deposit-media.js')>()),
  extractTelegramProofMediaText: async (...arguments_: unknown[]) => {
    runtime.mediaReads.push(arguments_);
    return runtime.mediaResult;
  },
}));

interface TestMessageContext {
  readonly me: { readonly username: string };
  readonly update: { readonly update_id: number };
  readonly chat: { readonly id: number; readonly type: 'private' };
  readonly from: {
    readonly id: number;
    readonly is_bot: false;
    readonly first_name: string;
    readonly language_code: string;
  };
  readonly message: { readonly text: string };
  readonly replies: string[];
  readonly reply: (text: string) => Promise<void>;
}

function messageContext(text: string): TestMessageContext {
  const replies: string[] = [];
  return {
    me: { username: 'FetanAgentBot' },
    update: { update_id: 123456 },
    chat: { id: 123456789, type: 'private' },
    from: {
      id: 123456789,
      is_bot: false,
      first_name: 'Test',
      language_code: 'en',
    },
    message: { text },
    replies,
    reply: async (reply) => {
      replies.push(reply);
    },
  };
}

function botConfig(
  betaAdmissionEnabled: boolean,
  actionChannelEnabled: boolean,
  playerValidationIntakeEnabled = false,
  legacyIngressEnabled = !betaAdmissionEnabled,
  receiverSmsCandidateEnabled = false,
  depositMediaQueueEnabled = false,
  cbeBankCandidateEnabled = false,
) {
  return {
    nodeEnv: 'test',
    logLevel: 'silent',
    telegram: { enabled: true, token: '123456:test-token' },
    supportContactUrl: undefined as string | undefined,
    playerValidationIntakeEnabled,
    receiverSmsCandidateEnabled,
    depositMediaQueueEnabled,
    cbeBankCandidateEnabled,
    depositMediaWorkerEnabled: depositMediaQueueEnabled,
    screenshotReferenceReader: {
      enabled: false,
      modelAccessKey: undefined,
      backupModelEnabled: false,
    },
    apiIngress: legacyIngressEnabled
      ? {
          enabled: true,
          baseUrl: 'http://api:3000/',
          transportHmacSecret: 'a'.repeat(64),
        }
      : { enabled: false, baseUrl: undefined, transportHmacSecret: undefined },
    telegramBetaAdmission: betaAdmissionEnabled
      ? {
          enabled: true,
          baseUrl: 'http://beta-admission:3001/',
          transportHmacSecret: 'b'.repeat(64),
        }
      : { enabled: false, baseUrl: undefined, transportHmacSecret: undefined },
    telegramActionChannel: actionChannelEnabled
      ? {
          enabled: true,
          baseUrl: 'http://api:3000/',
          transportHmacSecret: 'c'.repeat(64),
        }
      : { enabled: false, baseUrl: undefined, transportHmacSecret: undefined },
  };
}

function readyOnewinCatalog() {
  return Response.json({
    version: 1,
    platforms: [
      { code: 'kemerbet', displayName: 'KemerBet', available: true },
      { code: 'onewin', displayName: '1win', available: true },
    ],
    methods: [
      { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
      { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
    ],
  });
}

function stubReadyOnewinCatalog() {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === 'https://owner.fetanagent.com/v1/public/deposit-catalog')
        return readyOnewinCatalog();
      throw new Error(`Unexpected public URL: ${String(input)}`);
    }),
  );
}

async function loadComposition(
  betaAdmissionEnabled: boolean,
  actionChannelEnabled: boolean,
  playerValidationIntakeEnabled = false,
  legacyIngressEnabled = !betaAdmissionEnabled,
  receiverSmsCandidateEnabled = false,
  depositMediaQueueEnabled = false,
  cbeBankCandidateEnabled = false,
) {
  runtime.config = botConfig(
    betaAdmissionEnabled,
    actionChannelEnabled,
    playerValidationIntakeEnabled,
    legacyIngressEnabled,
    receiverSmsCandidateEnabled,
    depositMediaQueueEnabled,
    cbeBankCandidateEnabled,
  );
  await import('./index.js');
  expect(runtime.messageHandler).toBeTypeOf('function');
  expect(runtime.startOptions).toBeDefined();
}

const signals = ['SIGINT', 'SIGTERM'] as const;
let signalListeners = signals.map((signal) => process.rawListeners(signal));

beforeEach(() => {
  signalListeners = signals.map((signal) => process.rawListeners(signal));
  vi.resetModules();
  runtime.actionDeliveries = [];
  runtime.actionResult = { version: 1, outcome: 'player_id_pending' };
  runtime.actionResultsByKind = {};
  runtime.actionError = false;
  runtime.observeOnewinSessionDescriptor = false;
  runtime.descriptorAfterEnqueueError = undefined;
  runtime.admissionCalls = [];
  runtime.admissionOutcome = 'ignored';
  runtime.callbackHandler = undefined;
  runtime.catchHandler = undefined;
  runtime.captureSentMessages = false;
  runtime.commandUpdates = [];
  runtime.config = undefined;
  runtime.ingressDeliveries = [];
  runtime.instructionRecords = [];
  runtime.mediaReads = [];
  runtime.mediaResult = { kind: 'text', text: 'Transaction ID: SYNTB00000001' };
  runtime.mediaWorkerProcess = undefined;
  runtime.onewinMediaWorkerProcess = undefined;
  runtime.messageHandler = undefined;
  runtime.outcomeSend = undefined;
  runtime.onewinOutcomeSend = undefined;
  runtime.referralSend = undefined;
  runtime.sentMessages = [];
  runtime.startOptions = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  signals.forEach((signal, index) => {
    for (const listener of process.rawListeners(signal)) {
      if (!signalListeners[index]?.includes(listener)) {
        process.removeListener(signal, listener as () => void);
      }
    }
  });
});

describe('Telegram admission, private action, and ingress composition', () => {
  it('publishes a short blue command menu only for private chats', async () => {
    await loadComposition(false, true, true, false, true);
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    expect(runtime.commandUpdates).toEqual([
      {
        kind: 'set',
        commands: [
          { command: 'start', description: 'Home' },
          { command: 'deposit', description: 'Deposit' },
          { command: 'invite', description: 'Invite & Earn' },
          { command: 'support', description: 'Support' },
          { command: 'channel', description: 'Telegram Channel' },
        ],
        scope: { type: 'all_private_chats' },
      },
    ]);
  });

  it('opens the official updates channel without entering a deposit pipeline', async () => {
    await loadComposition(false, true);
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string }> | undefined;
    }> = [];
    const context = messageContext('/channel');
    await runtime.messageHandler!({
      ...context,
      reply: async (
        text: string,
        options?: { reply_markup?: { buttons: Array<{ text: string; url?: string }> } },
      ) => {
        replies.push({ text, buttons: options?.reply_markup?.buttons });
      },
    });
    expect(replies).toEqual([
      {
        text: 'FetanAgent Updates',
        buttons: [{ text: 'Open channel', url: 'https://t.me/FetanAgentUpdates' }],
      },
    ]);
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('acknowledges a receipt without exposing the extracted reference', async () => {
    await loadComposition(false, true, false, false, true);
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: TB12345678' };
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      matchStatus: 'pending_sms',
    };
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    expect(context.replies).toEqual(['⏳ Payment details received. We’ll update you here.']);
    expect(runtime.actionDeliveries).toHaveLength(1);
  });

  it('queues a receipt with the existing reading message and submits the same proof action later', async () => {
    await loadComposition(false, true, false, false, true, true);
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: TB12345678' };
    runtime.captureSentMessages = true;
    runtime.actionResultsByKind = {
      deposit_media_enqueue: {
        version: 1,
        outcome: 'deposit_media_enqueued',
        accepted: true,
        newlyEnqueued: true,
      },
      deposit_temporary_record: {
        version: 1,
        outcome: 'deposit_temporary_recorded',
        accepted: true,
      },
      deposit_proof_command: {
        version: 1,
        outcome: 'receiver_sms_candidate_received',
        providerCode: 'telebirr',
        providerName: 'TeleBirr',
        matchStatus: 'pending_sms',
      },
    };
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    expect(runtime.mediaReads).toHaveLength(0);
    expect(context.replies).toEqual([]);
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual(['⏳ Reading your receipt.']);
    expect(runtime.actionDeliveries[0]).toMatchObject({
      kind: 'deposit_media_enqueue',
      updateId: '123456',
      fileId: 'photo-id',
      fileKind: 'photo',
    });
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    const delivery = {
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      selectedPlayerId: 'PLAYER-DEMO-42',
    };
    await runtime.mediaWorkerProcess!(delivery);
    expect(runtime.mediaReads).toHaveLength(1);
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'deposit_proof_command',
        updateId: '123456',
        playerId: 'PLAYER-DEMO-42',
        providerCode: 'telebirr',
        transactionReference: 'TB12345678',
      }),
    );
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual([
      '⏳ Reading your receipt.',
      '⏳ Payment details received. We’ll update you here.',
    ]);
    runtime.actionError = true;
    await expect(runtime.mediaWorkerProcess!(delivery)).rejects.toThrow(
      'Queued Telegram Player-ID action delivery is unavailable.',
    );
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual([
      '⏳ Reading your receipt.',
      '⏳ Payment details received. We’ll update you here.',
    ]);
  });

  it('clears a failed CBE Bank media action without claiming all deposits are unavailable', async () => {
    await loadComposition(false, true, false, false, true, true, true);
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: FT26001ABCDE' };
    runtime.actionError = true;
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await expect(
      runtime.mediaWorkerProcess!({
        version: 1,
        outcome: 'deposit_media_delivery',
        updateId: '123456',
        leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
        privateChatId: '123456789',
        fileId: 'photo-id',
        fileKind: 'photo',
        fileSize: 100,
        caption: null,
        selectedPlayerId: 'PLAYER-DEMO-42',
      }),
    ).resolves.toBeUndefined();
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'cbe_bank',
        transactionReference: 'FT26001ABCDE',
      }),
    );
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual([
      '⚠️ I couldn’t confirm this submission right now. Please wait for an update here or contact /support before sending it again.',
    ]);
  });

  it('routes a queued v2 screenshot URL with its selected Player without converting it to an FT action', async () => {
    await loadComposition(false, true, false, false, true, true, true);
    runtime.mediaResult = {
      kind: 'text',
      text: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
    };
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.mediaWorkerProcess!({
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      selectedPlayerId: 'PLAYER-DEMO-42',
    });
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
        playerId: 'PLAYER-DEMO-42',
      }),
    );
  });

  it('uses a strict v2 caption when immediate photo reading is unreadable', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.mediaResult = { kind: 'unreadable' };
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: {
        photo: [{ file_id: 'photo-id', file_size: 100 }],
        caption: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      },
    });
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      }),
    );
  });

  it('uses a strict v2 caption when queued photo reading is unreadable', async () => {
    await loadComposition(false, true, false, false, true, true, true);
    runtime.mediaResult = { kind: 'unreadable' };
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.mediaWorkerProcess!({
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      selectedPlayerId: 'PLAYER-DEMO-42',
    });
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
        playerId: 'PLAYER-DEMO-42',
      }),
    );
    expect(runtime.sentMessages.map((sent) => sent.text)).not.toContain(
      'I couldn’t read that receipt. Try again or type the reference.',
    );
  });

  it('does not use a malformed v2 caption when photo reading is unreadable', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.mediaResult = { kind: 'unreadable' };
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: {
        photo: [{ file_id: 'photo-id', file_size: 100 }],
        caption: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst?next=unsafe',
      },
    });
    expect(runtime.actionDeliveries).toEqual([]);
  });

  it('reports an uncertain submission when a typed Bank FT action cannot be delivered', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.actionError = true;
    const context = messageContext('FT26001ABCDE');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'saved_cbe_bank_proof_command',
        transactionReference: 'FT26001ABCDE',
      }),
    );
    expect(context.replies).toEqual([
      '⚠️ I couldn’t confirm this submission right now. Please wait for an update here or contact /support before sending it again.',
    ]);
  });

  it('keeps a repeated CBE Bank FT tied to its original Player without a Deposit button', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'already_used',
      duplicateState: 'same_account_pending',
    };
    const replies: Array<{ text: string; buttons: unknown[] | undefined }> = [];
    await runtime.messageHandler!({
      ...messageContext('FT26001ABCDE'),
      reply: async (text: string, options?: { reply_markup?: { buttons: unknown[] } }) => {
        replies.push({ text, buttons: options?.reply_markup?.buttons });
      },
    });
    expect(replies).toEqual([
      {
        text: '⏳ This payment stays linked to the original Player ID. It can’t be moved to another Player ID. If we asked for more proof, select the original Player ID and send it here.',
        buttons: undefined,
      },
    ]);
  });

  it('replies with only the configured Support button when both CBE Bank sources are unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
    );
    runtime.config = {
      ...botConfig(false, true, false, false, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    runtime.actionResult = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'pending_lookup',
      duplicateState: 'both_sources_unavailable',
    };
    const context = messageContext('FT26001ABCDE');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string }> | undefined;
    }> = [];
    await runtime.messageHandler!({
      ...context,
      reply: async (
        text: string,
        options?: { reply_markup?: { buttons: (typeof replies)[number]['buttons'] } },
      ) => {
        replies.push({ text, buttons: options?.reply_markup?.buttons });
      },
    });
    expect(replies).toEqual([
      {
        text: '⚠️ CBE Bank verification is unavailable right now. Please contact support. We’ll update you here.',
        buttons: [{ text: '💬 Support', url: 'https://t.me/help_team' }],
      },
    ]);
  });

  it.each([
    ['TeleBirr', 'TB12345678', 'saved_receiver_sms_proof_command'],
    ['CBE Birr', 'CBE12345678', 'saved_receiver_sms_proof_command'],
    ['CBE Bank', 'FT26001ABCDE', 'saved_cbe_bank_proof_command'],
    [
      'CBE Bank',
      'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      'cbe_bank_v2_proof_command',
    ],
  ] as const)(
    'shows only Support when a %s text proof is unavailable',
    async (method, proof, kind) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
      );
      runtime.config = {
        ...botConfig(false, true, false, false, true, false, true),
        supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
      };
      await import('./index.js');
      runtime.actionResult = { version: 1, outcome: 'deposit_unavailable' };
      const replies: Array<{ text: string; buttons: unknown[] | undefined }> = [];
      await runtime.messageHandler!({
        ...messageContext(proof),
        reply: async (text: string, options?: { reply_markup?: { buttons: unknown[] } }) => {
          replies.push({ text, buttons: options?.reply_markup?.buttons });
        },
      });
      expect(runtime.actionDeliveries).toEqual([expect.objectContaining({ kind })]);
      expect(replies).toEqual([
        {
          text: `⚠️ ${method} payment submissions are unavailable right now. If you already paid, contact /support.`,
          buttons: [{ text: '💬 Support', url: 'https://t.me/help_team' }],
        },
      ]);
    },
  );

  it('does not claim deposits are unavailable when a v2 proof reply fails after API acceptance', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'pending_lookup',
    };
    const context = messageContext('https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst');
    const attemptedReplies: string[] = [];
    await expect(
      runtime.messageHandler!({
        ...context,
        reply: async (text: string) => {
          attemptedReplies.push(text);
          throw new Error('Simulated Telegram send failure.');
        },
      }),
    ).resolves.toBeUndefined();
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({ kind: 'cbe_bank_v2_proof_command' }),
    );
    expect(runtime.actionDeliveries).toHaveLength(1);
    expect(attemptedReplies).toHaveLength(1);
    expect(attemptedReplies).not.toContain(
      'Deposits are unavailable right now. Need help? /support.',
    );
  });

  it('repeats the FT request without a Deposit button for repeated unavailable v2 links', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.actionResult = { version: 1, outcome: 'cbe_bank_v2_reference_needed' };
    const replies: Array<{ text: string; buttons: unknown[] | undefined }> = [];
    for (let index = 0; index < 3; index += 1) {
      const context = messageContext('https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst');
      await runtime.messageHandler!({
        ...context,
        update: { update_id: 123456 + index },
        reply: async (text: string, options?: { reply_markup?: { buttons: unknown[] } }) => {
          replies.push({ text, buttons: options?.reply_markup?.buttons });
        },
      });
    }
    expect(runtime.actionDeliveries).toHaveLength(3);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'cbe_bank_v2_proof_command' }),
      expect.objectContaining({ kind: 'cbe_bank_v2_proof_command' }),
      expect.objectContaining({ kind: 'cbe_bank_v2_proof_command' }),
    ]);
    expect(replies).toEqual(
      Array.from({ length: 3 }, () => ({
        text: 'I couldn’t read the CBE Bank receipt right now. Please send its 12-character transaction ID beginning FT.',
        buttons: undefined,
      })),
    );
  });

  it('reports an uncertain submission when a v2 proof action cannot be delivered', async () => {
    await loadComposition(false, true, false, false, true, false, true);
    runtime.actionError = true;
    const context = messageContext('https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({ kind: 'cbe_bank_v2_proof_command' }),
    );
    expect(context.replies).toEqual([
      '⚠️ I couldn’t confirm this submission right now. Please wait for an update here or contact /support before sending it again.',
    ]);
  });

  it.each(['photo', 'document'] as const)(
    'routes a replied %s receipt through the existing protected proof action',
    async (kind) => {
      await loadComposition(false, true);
      const context = messageContext('');
      const prompt = buildTelegramTelebirrPaymentPrompt({
        playerId: 'PLAYER-DEMO-42',
        receiverAccountHolderName: 'Demo Receiver',
        receiverAccountReference: '0000000042',
      });
      await runtime.messageHandler!({
        ...context,
        message: {
          reply_to_message: { from: { is_bot: true }, text: prompt },
          ...(kind === 'photo'
            ? { photo: [{ file_id: 'photo-id', file_size: 100 }] }
            : { document: { file_id: 'pdf-id', file_size: 100, mime_type: 'application/pdf' } }),
        },
      });
      expect(runtime.mediaReads).toHaveLength(1);
      expect(runtime.actionDeliveries).toEqual([
        {
          version: 1,
          kind: 'deposit_proof_command',
          updateId: '123456',
          telegramUserId: '123456789',
          privateChatId: '123456789',
          preferredLocale: 'en',
          providerCode: 'telebirr',
          playerId: 'PLAYER-DEMO-42',
          transactionReference: 'SYNTB00000001',
        },
      ]);
      expect(runtime.ingressDeliveries).toHaveLength(0);
    },
  );

  it('accepts a private direct receipt but never downloads from a group', async () => {
    await loadComposition(false, true);
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    await runtime.messageHandler!({
      ...context,
      chat: { id: -123456789, type: 'group' },
      message: {
        photo: [{ file_id: 'photo-id', file_size: 100 }],
        reply_to_message: {
          from: { is_bot: true },
          text: buildTelegramTelebirrPaymentPrompt({
            playerId: 'PLAYER-DEMO-42',
            receiverAccountHolderName: 'Demo Receiver',
            receiverAccountReference: '0000000042',
          }),
        },
      },
    });
    expect(runtime.mediaReads).toHaveLength(1);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_telebirr_proof_command',
        transactionReference: 'SYNTB00000001',
      }),
    ]);
  });

  it('submits a direct TeleBirr reference using the saved-Player action', async () => {
    await loadComposition(false, true);
    const context = messageContext('syntb00000001');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_telebirr_proof_command',
        transactionReference: 'SYNTB00000001',
      }),
    ]);
  });

  it('does not route a clearly CBE Birr receipt into TeleBirr', async () => {
    await loadComposition(false, true);
    const context = messageContext('CBE Birr receipt Txn ID TESTCBE123456');
    await runtime.messageHandler!(context);
    expect(context.replies).toEqual([expect.stringContaining('CBE Birr deposits are unavailable')]);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('never starts a deposit when the replied receipt cannot be read', async () => {
    await loadComposition(false, true);
    runtime.mediaResult = { kind: 'unavailable' };
    const context = messageContext('');
    await runtime.messageHandler!({
      ...context,
      message: {
        photo: [{ file_id: 'photo-id', file_size: 100 }],
        reply_to_message: {
          from: { is_bot: true },
          text: buildTelegramTelebirrPaymentPrompt({
            playerId: 'PLAYER-DEMO-42',
            receiverAccountHolderName: 'Demo Receiver',
            receiverAccountReference: '0000000042',
          }),
        },
      },
    });
    expect(context.replies).toEqual([expect.stringContaining('couldn’t read that receipt')]);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it.each([
    { beta: false, action: false },
    { beta: true, action: false },
    { beta: false, action: true },
    { beta: true, action: true },
  ])(
    'handles public /support before every pipeline with beta=$beta action=$action',
    async ({ beta, action }) => {
      await loadComposition(beta, action);
      for (const command of ['/support', '/support@FetanAgentBot', '/support@fetanagentbot help']) {
        const context = messageContext(command);
        await runtime.messageHandler!(context);
        expect(context.replies[0]).toContain('Support is unavailable');
      }
      expect(runtime.admissionCalls).toHaveLength(0);
      expect(runtime.actionDeliveries).toHaveLength(0);
      expect(runtime.ingressDeliveries).toHaveLength(0);
    },
  );

  it.each(['/support', '/support@FetanAgentBot', '/support@FETANAGENTBOT help'])(
    'looks up the configured contact without admission, action or inbound delivery: %s',
    async (command) => {
      const fetchContact = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } }));
      vi.stubGlobal('fetch', fetchContact);
      runtime.config = {
        ...botConfig(true, true),
        supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
      };
      await import('./index.js');
      const context = messageContext(command);
      await runtime.messageHandler!(context);
      expect(context.replies[0]).toContain('https://t.me/help_team');
      expect(runtime.admissionCalls).toHaveLength(0);
      expect(runtime.actionDeliveries).toHaveLength(0);
      expect(runtime.ingressDeliveries).toHaveLength(0);
      expect(fetchContact).toHaveBeenCalledOnce();
    },
  );

  it('keeps /support available during an Owner API interruption after a verified contact', async () => {
    const fetchContact = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ supportContact: { telegramUsername: 'help_team' } }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchContact);
    runtime.config = {
      ...botConfig(true, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    const first = messageContext('/support');
    const duringOutage = messageContext('/support');
    await runtime.messageHandler!(first);
    await runtime.messageHandler!(duringOutage);
    expect(first.replies).toEqual(['Contact support: https://t.me/help_team']);
    expect(duringOutage.replies).toEqual(['Contact support: https://t.me/help_team']);
    expect(fetchContact).toHaveBeenCalledTimes(2);
    expect(runtime.admissionCalls).toHaveLength(0);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('offers a direct Support action when both deposit methods are unavailable', async () => {
    const fetchPublic = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) =>
        String(url).endsWith('/payment-methods')
          ? Response.json({ methods: { telebirr: false, cbe_birr: false } })
          : Response.json({ supportContact: { telegramUsername: 'help_team' } }),
      );
    vi.stubGlobal('fetch', fetchPublic);
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      options: { reply_markup?: { buttons: Array<{ text: string; url?: string }> } } | undefined;
    }> = [];
    await runtime.messageHandler!({
      ...messageContext('/deposit'),
      reply: async (text: string, options?: (typeof replies)[number]['options']) => {
        replies.push({ text, options });
      },
    });
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toBe('Deposits are unavailable right now. Need help? /support.');
    expect(replies[0]!.options?.reply_markup?.buttons).toEqual([
      { text: '💬 Support', url: 'https://t.me/help_team' },
    ]);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it.each([
    { beta: false, action: false },
    { beta: true, action: false },
    { beta: false, action: true },
    { beta: true, action: true },
  ])(
    'consumes other-bot and malformed support addresses with beta=$beta action=$action',
    async ({ beta, action }) => {
      await loadComposition(beta, action);
      const fetchContact = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchContact);
      for (const command of [
        '/support@AnotherBot',
        '/support@',
        '/support@@FetanAgentBot',
        '/support@FetanAgentBot.extra',
      ]) {
        const context = messageContext(command);
        await runtime.messageHandler!(context);
        expect(context.replies).toHaveLength(0);
      }
      expect(fetchContact).not.toHaveBeenCalled();
      expect(runtime.admissionCalls).toHaveLength(0);
      expect(runtime.actionDeliveries).toHaveLength(0);
      expect(runtime.ingressDeliveries).toHaveLength(0);
    },
  );

  it.each(['/support', '/support@FetanAgentBot'])(
    'does not turn group support into an inbox event: %s',
    async (command) => {
      await loadComposition(false, false);
      const context = messageContext(command);
      await runtime.messageHandler!({ ...context, chat: { id: -123456789, type: 'group' } });
      expect(context.replies).toHaveLength(0);
      expect(runtime.admissionCalls).toHaveLength(0);
      expect(runtime.actionDeliveries).toHaveLength(0);
      expect(runtime.ingressDeliveries).toHaveLength(0);
    },
  );

  it('adds support discoverability without replacing existing deposit help', async () => {
    await loadComposition(false, true);
    const context = messageContext('/help');
    await runtime.messageHandler!(context);
    expect(context.replies[0]).toContain('Help: /support.');
    expect(context.replies[0]).toContain('Tap Deposit for payment details.');
  });

  it.each([
    {
      betaAdmissionEnabled: false,
      actionChannelEnabled: false,
      expectedAdmissionCalls: 0,
      expectedActionDeliveries: 0,
      expectedIngressDeliveries: 1,
    },
    {
      betaAdmissionEnabled: true,
      actionChannelEnabled: false,
      expectedAdmissionCalls: 0,
      expectedActionDeliveries: 0,
      expectedIngressDeliveries: 0,
    },
    {
      betaAdmissionEnabled: false,
      actionChannelEnabled: true,
      expectedAdmissionCalls: 0,
      expectedActionDeliveries: 1,
      expectedIngressDeliveries: 0,
    },
    {
      betaAdmissionEnabled: true,
      actionChannelEnabled: true,
      expectedAdmissionCalls: 0,
      expectedActionDeliveries: 1,
      expectedIngressDeliveries: 0,
    },
  ])(
    'routes proof-first commands with beta=$betaAdmissionEnabled and action=$actionChannelEnabled',
    async ({
      betaAdmissionEnabled,
      actionChannelEnabled,
      expectedAdmissionCalls,
      expectedActionDeliveries,
      expectedIngressDeliveries,
    }) => {
      await loadComposition(betaAdmissionEnabled, actionChannelEnabled);

      const context = messageContext('/deposit telebirr PLAYER-DEMO-42 SYNTHETICREF7890');
      await runtime.messageHandler!(context);

      expect(runtime.admissionCalls).toHaveLength(expectedAdmissionCalls);
      expect(runtime.actionDeliveries).toHaveLength(expectedActionDeliveries);
      expect(runtime.ingressDeliveries).toHaveLength(expectedIngressDeliveries);
      expect(runtime.callbackHandler === undefined).toBe(!actionChannelEnabled);
      expect(runtime.startOptions!.allowed_updates).toEqual(
        actionChannelEnabled ? ['message', 'callback_query'] : ['message'],
      );
    },
  );

  it('does not let the retired admission handler short-circuit an action', async () => {
    runtime.admissionOutcome = 'admitted';
    await loadComposition(true, true);

    await runtime.messageHandler!(
      messageContext('/deposit cbe_birr PLAYER-DEMO-42 SYNTHETICCBE7890'),
    );

    expect(runtime.admissionCalls).toHaveLength(0);
    expect(runtime.actionDeliveries).toHaveLength(1);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('routes a public /start through the action channel without admission', async () => {
    await loadComposition(true, true);

    await runtime.messageHandler!(messageContext('/start'));

    expect(runtime.admissionCalls).toHaveLength(0);
    expect(runtime.actionDeliveries).toEqual([
      {
        version: 1,
        kind: 'root_menu',
        updateId: '123456',
        telegramUserId: '123456789',
        privateChatId: '123456789',
        preferredLocale: 'en',
      },
    ]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('runs the invite-free production action channel without legacy ingress', async () => {
    await loadComposition(false, true, true, false);

    await runtime.messageHandler!(messageContext('/start'));
    await runtime.messageHandler!(messageContext('ordinary private message'));

    expect(runtime.admissionCalls).toHaveLength(0);
    expect(runtime.actionDeliveries).toEqual([
      {
        version: 1,
        kind: 'root_menu',
        updateId: '123456',
        telegramUserId: '123456789',
        privateChatId: '123456789',
        preferredLocale: 'en',
      },
    ]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(runtime.startOptions!.allowed_updates).toEqual(['message', 'callback_query']);
  });

  it('renders Deposit as the first root-menu action', async () => {
    await loadComposition(false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    const context = messageContext('/menu');
    let keyboard: { buttons: { text: string; callbackData: string }[] } | undefined;
    await runtime.messageHandler!({
      ...context,
      reply: async (text: string, options?: { reply_markup: typeof keyboard }) => {
        context.replies.push(text);
        keyboard = options?.reply_markup;
      },
    });

    expect(context.replies[0]).toContain('FetanAgent');
    expect(keyboard?.buttons).toEqual([{ text: '➕ Add Player ID', callbackData: 'sp1.change' }]);
    expect(runtime.commandUpdates).toEqual([
      { kind: 'delete', scope: { type: 'chat', chat_id: 123456789 } },
    ]);
  });

  it('keeps Support visible on the saved-Player menu when deposit methods are offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (url) => {
        if (String(url).endsWith('/payment-methods'))
          return Response.json({ methods: { telebirr: false, cbe_birr: false } });
        if (String(url).endsWith('/withdrawal-chat'))
          return Response.redirect('https://t.me/balem18', 302);
        return Response.json({ supportContact: { telegramUsername: 'help_team' } });
      }),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: 'PLAYER-DEMO-42',
    };
    let buttons: Array<{ text: string; callbackData?: string; url?: string }> = [];
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (_text: string, options?: { reply_markup?: { buttons: typeof buttons } }) => {
        buttons = options?.reply_markup?.buttons ?? [];
      },
    });
    expect(buttons).toEqual([
      { text: '💸 Withdraw', url: 'https://t.me/balem18' },
      { text: '💬 Support', url: 'https://t.me/help_team' },
    ]);
  });

  it('uses the current Owner handler only after a Player ID is saved', async () => {
    let handler = 'balem18';
    const fetchPublic = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).endsWith('/payment-methods'))
        return Response.json({ methods: { telebirr: true, cbe_birr: true } });
      if (String(url).endsWith('/withdrawal-chat'))
        return Response.redirect(`https://t.me/${handler}`, 302);
      throw new Error('Unexpected public lookup');
    });
    vi.stubGlobal('fetch', fetchPublic);
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    const menus: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string }>;
      rows: Array<Array<{ text: string; url?: string }>>;
    }> = [];
    const reply = async (
      text: string,
      options?: {
        reply_markup?: {
          buttons: Array<{ text: string; url?: string }>;
          rows: Array<Array<{ text: string; url?: string }>>;
        };
      },
    ) => {
      menus.push({
        text,
        buttons: options?.reply_markup?.buttons ?? [],
        rows: options?.reply_markup?.rows ?? [],
      });
    };

    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(menus[0]!.buttons).toEqual([{ text: '➕ Add Player ID', callbackData: 'sp1.change' }]);
    expect(fetchPublic.mock.calls.some(([url]) => String(url).endsWith('/withdrawal-chat'))).toBe(
      false,
    );

    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: 'PLAYER-DEMO-42',
    };
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(menus[1]!.text).toBe('FetanAgent\nPlayer ID: PLAYER-DEMO-42');
    expect(menus[1]!.buttons[1]).toEqual({ text: '💸 Withdraw', url: 'https://t.me/balem18' });
    expect(menus[1]!.rows).toEqual([
      [
        { text: '💰 Deposit', callbackData: 'gd1.deposit' },
        { text: '💸 Withdraw', url: 'https://t.me/balem18' },
      ],
    ]);
    handler = 'new_handler';
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(menus[2]!.buttons[1]).toEqual({ text: '💸 Withdraw', url: 'https://t.me/new_handler' });
  });

  it('adds Withdraw beside Deposit on final payment notices while keeping their text', async () => {
    let handler = 'balem18';
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (url) => {
        if (String(url).endsWith('/payment-methods'))
          return Response.json({ methods: { telebirr: true, cbe_birr: true } });
        if (String(url).endsWith('/withdrawal-chat'))
          return Response.redirect(`https://t.me/${handler}`, 302);
        throw new Error('Unexpected public lookup');
      }),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.captureSentMessages = true;
    await import('./index.js');
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    const approved = '✅ Deposit complete\n100.00 ETB credited to your Player account.';
    await runtime.outcomeSend!(123456789, approved, true);
    expect(runtime.sentMessages[0]).toEqual({
      chatId: 123456789,
      text: approved,
      buttons: [
        { text: '💰 Deposit', callbackData: 'gd1.deposit' },
        { text: '💸 Withdraw', url: 'https://t.me/balem18' },
      ],
      rows: [
        [
          { text: '💰 Deposit', callbackData: 'gd1.deposit' },
          { text: '💸 Withdraw', url: 'https://t.me/balem18' },
        ],
      ],
    });

    handler = 'new_handler';
    const rejected = '❌ Deposit not credited. Contact support if you need help.';
    await runtime.outcomeSend!(123456789, rejected, true);
    expect(runtime.sentMessages[1]!.text).toBe(rejected);
    expect(runtime.sentMessages[1]!.buttons?.[1]).toEqual({
      text: '💸 Withdraw',
      url: 'https://t.me/new_handler',
    });

    await runtime.outcomeSend!(123456789, '⏳ Still checking your payment.', false);
    expect(runtime.sentMessages[2]!.buttons).toBeUndefined();
    expect(runtime.sentMessages[2]!.rows).toBeUndefined();

    await runtime.referralSend!(
      123456789,
      '🎁 You earned 10.00 ETB from an eligible invite.\n\nYour balance is 30.00 ETB',
      true,
    );
    expect(runtime.sentMessages[3]!.buttons).toEqual([
      { text: 'Credit request', callbackData: 'rwp1.preview' },
    ]);
    await runtime.referralSend!(
      123456789,
      '✅ 30.00 ETB reward credited to your Player account.',
      false,
    );
    expect(runtime.sentMessages[4]!.buttons).toBeUndefined();
  });

  it('sends only the configured Support button for a durable CBE Bank outage notice', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.captureSentMessages = true;
    await import('./index.js');
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });

    const text =
      '⚠️ CBE Bank verification is unavailable right now. Please contact support. We’ll update you here.';
    await runtime.outcomeSend!(123456789, text, false, true);
    expect(runtime.sentMessages).toEqual([
      {
        chatId: 123456789,
        text,
        buttons: [{ text: '💬 Support', url: 'https://t.me/help_team' }],
        rows: [[{ text: '💬 Support', url: 'https://t.me/help_team' }]],
      },
    ]);
  });

  it('retries a review notice instead of sending it without a Support button', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 })),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.captureSentMessages = true;
    await import('./index.js');
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });

    await expect(
      runtime.outcomeSend!(
        123456789,
        '⚠️ Your deposit needs review. Please contact support. We’ll update you here.',
        false,
        true,
      ),
    ).rejects.toThrow('Telegram Support action is unavailable');
    expect(runtime.sentMessages).toEqual([]);
  });

  it('starts the separate 1win notifier only under its flag and sends review with Support only', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      onewinCustomerFlowEnabled: true,
      onewinOutcomeNotifierEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.captureSentMessages = true;
    await import('./index.js');
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });

    const text = '⚠️ Your deposit needs review. Please contact support. We’ll update you here.';
    await runtime.onewinOutcomeSend!(123456789, text, true);
    expect(runtime.sentMessages).toEqual([
      {
        chatId: 123456789,
        text,
        buttons: [{ text: '💬 Support', url: 'https://t.me/help_team' }],
        rows: [[{ text: '💬 Support', url: 'https://t.me/help_team' }]],
      },
    ]);
    await runtime.onewinOutcomeSend!(123456789, '✅ Deposit complete', false);
    expect(runtime.sentMessages[1]!.buttons).toBeUndefined();
  });

  it('does not start the 1win notifier under the default-off flag', async () => {
    await loadComposition(false, true);
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    expect(runtime.onewinOutcomeSend).toBeUndefined();
  });

  it('keeps 1win outcome delivery available when new customer admission is disabled', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: false,
      onewinOutcomeNotifierEnabled: true,
    };
    await import('./index.js');
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    expect(runtime.onewinOutcomeSend).toBeTypeOf('function');
  });

  it('keeps media and typed proof out of KemerBet while a hidden 1win session is unresolved', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: false,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string }> | undefined;
    }> = [];
    const reply = async (
      text: string,
      options?: { reply_markup?: { buttons: Array<{ text: string; url?: string }> } },
    ) => {
      replies.push({ text, buttons: options?.reply_markup?.buttons });
    };
    await runtime.messageHandler!({
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
      reply,
    });
    await runtime.messageHandler!({
      ...messageContext('EA26123456'),
      update: { update_id: 123457 },
      reply,
    });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'onewin_payment_session_descriptor_command',
    ]);
    expect(runtime.mediaReads).toHaveLength(0);
    expect(replies).toHaveLength(2);
    for (const response of replies) {
      expect(response.text).toContain('earlier 1win request');
      expect(response.text).not.toContain('before sending another deposit');
      expect(response.buttons).toEqual([{ text: '💬 Support', url: 'https://t.me/help_team' }]);
    }
  });

  it('fails closed when a hidden 1win session cannot be checked', async () => {
    await loadComposition(false, true, true, false, true, true, true);
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionError = true;
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies[0]).toContain('can’t check which deposit this belongs to');
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
    ]);
  });

  it('keeps the normal KemerBet media route when the observed binding has no 1win session', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: false,
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.actionResultsByKind.deposit_media_enqueue = {
      version: 1,
      outcome: 'deposit_media_enqueued',
      accepted: true,
      newlyEnqueued: false,
    };
    await import('./index.js');
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies).toEqual([]);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'deposit_media_enqueue',
    ]);
  });

  it('queues a new KemerBet receipt when the selected path is KemerBet and an older 1win request is pending', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'kemerbet',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.deposit_media_enqueue = {
      version: 1,
      outcome: 'deposit_media_enqueued',
      accepted: true,
      newlyEnqueued: false,
    };
    await import('./index.js');
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies).toEqual([]);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'deposit_media_enqueue',
    ]);
  });

  it('sends a new typed payment reference through KemerBet when that path is selected after a 1win hold', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'kemerbet',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      matchStatus: 'pending_sms',
    };
    await import('./index.js');
    const proof = messageContext('EA26123456');
    await runtime.messageHandler!(proof);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'telebirr',
        transactionReference: 'EA26123456',
      }),
    ]);
    expect(
      runtime.actionDeliveries.some(
        (value) => (value as { kind: string }).kind === 'onewin_payment_reference_command',
      ),
    ).toBe(false);
    expect(proof.replies).toEqual(['⏳ Payment details received. We’ll update you here.']);
  });

  it('uses a signed KemerBet choice to release only a proven terminal hidden 1win session', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: false,
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'cancelled',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResultsByKind.root_menu = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await import('./index.js');
    const menu = messageContext('/menu');
    await runtime.messageHandler!(menu);
    expect(menu.replies).toEqual(['✅ KemerBet selected. Choose an option:']);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'kemerbet_platform_select_command',
    ]);
  });

  it('rechecks the platform after a guarded media enqueue rejects a route change', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: false,
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.descriptorAfterEnqueueError = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    await import('./index.js');
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies[0]).toContain('earlier 1win request');
    expect(receipt.replies[0]).not.toContain('before sending another deposit');
    expect(receipt.replies[0]).not.toContain('Receipt reading is busy');
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'deposit_media_enqueue',
      'onewin_payment_session_descriptor_command',
    ]);
  });

  it('does not describe a KemerBet receipt enqueue failure as 1win review or OCR capacity', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      onewinCustomerFlowEnabled: false,
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'kemerbet',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    await import('./index.js');
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies[0]).toContain('couldn’t receive this receipt right now');
    expect(receipt.replies[0]).not.toContain('earlier 1win');
    expect(receipt.replies[0]).not.toContain('Receipt reading is busy');
  });

  it('lets an explicit KemerBet Deposit callback select KemerBet while an older 1win request stays open', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'selected_with_pending_onewin',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await import('./index.js');
    const context = {
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'gd1.deposit' },
      answerCallbackQuery: async () => {},
    };
    await runtime.callbackHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'deposit_platform_mode_probe_command' }),
      expect.objectContaining({ kind: 'kemerbet_platform_select_command' }),
    ]);
    expect(context.replies[0]).toContain('KemerBet selected');
    expect(context.replies[0]).toContain('earlier 1win request stays with 1win');
  });

  it('does not show a KemerBet receiver if the signed platform selection fails', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'onewin_unavailable',
    };
    await import('./index.js');
    const context = {
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'gd1.deposit' },
      answerCallbackQuery: async () => {},
    };
    await runtime.callbackHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'deposit_platform_mode_probe_command' }),
      expect.objectContaining({ kind: 'kemerbet_platform_select_command' }),
    ]);
    expect(context.replies).toEqual([
      '⚠️ I can’t check which deposit this belongs to right now. Please try again shortly. If you already paid, contact /support.',
    ]);
  });

  it('preserves the KemerBet Deposit callback when there is no 1win session', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'none',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await import('./index.js');
    await runtime.callbackHandler!({
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'gd1.deposit' },
      answerCallbackQuery: async () => {},
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'deposit_platform_mode_probe_command' }),
      expect.objectContaining({ kind: 'saved_combined_destination_command' }),
    ]);
  });

  it('keeps an overlapping numeric ID and early media in the explicitly selected 1win flow', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true, true, false, true, true, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.onewin_platform_select_command = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: null,
      availableProviderCodes: [],
    };
    runtime.actionResultsByKind.onewin_capture_probe_command = {
      version: 1,
      outcome: 'onewin_capture_probe',
      active: false,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    await import('./index.js');
    await runtime.messageHandler!(messageContext('/onewin'));
    const id = { ...messageContext('12345678'), update: { update_id: 123457 } };
    await runtime.messageHandler!(id);
    const receipt = {
      ...messageContext(''),
      update: { update_id: 123458 },
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_platform_select_command',
      'onewin_payment_session_descriptor_command',
      'onewin_capture_probe_command',
      'onewin_payment_session_descriptor_command',
    ]);
    expect(id.replies[0]).toContain('No 1win deposit is open yet');
    expect(receipt.replies[0]).toContain('Keep your receipt and contact /support');
    expect(runtime.mediaReads).toHaveLength(0);
  });

  it('routes a numeric ID to 1win after the user switches from a KemerBet Player prompt', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'none',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResultsByKind.onewin_platform_select_command = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: null,
      availableProviderCodes: [],
    };
    runtime.actionResultsByKind.onewin_capture_probe_command = {
      version: 1,
      outcome: 'onewin_capture_probe',
      active: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.actionResultsByKind.onewin_user_id_text_command = {
      version: 1,
      outcome: 'onewin_user_id_confirmation_needed',
      purpose: 'selection',
    };
    await import('./index.js');
    await runtime.messageHandler!(messageContext('/change_player_id'));
    await runtime.messageHandler!({ ...messageContext('/onewin'), update: { update_id: 123457 } });
    const id = { ...messageContext('12345678'), update: { update_id: 123458 } };
    await runtime.messageHandler!(id);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'onewin_platform_select_command',
      'onewin_payment_session_descriptor_command',
      'onewin_capture_probe_command',
      'onewin_user_id_text_command',
    ]);
    expect(id.replies[0]).toBe('Send the same 1win User ID once more.');
  });

  it('lets the newer explicit KemerBet choice cancel only an unprotected 1win capture', async () => {
    runtime.config = {
      ...botConfig(false, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'cancelled',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResultsByKind.onewin_capture_probe_command = {
      version: 1,
      outcome: 'onewin_capture_probe',
      active: false,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    await import('./index.js');
    const changed = messageContext('/change_player_id');
    await runtime.messageHandler!(changed);
    expect(changed.replies).toEqual([TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT]);
    const id = { ...messageContext('12345678'), update: { update_id: 123457 } };
    await runtime.messageHandler!(id);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'kemerbet_platform_select_command',
      'onewin_payment_session_descriptor_command',
      'player_validation_request_command',
    ]);
  });

  it('does not show a KemerBet prompt when an older selector still blocks a pending 1win session', async () => {
    runtime.config = {
      ...botConfig(false, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'blocked_payment_session',
      platformCode: 'onewin',
      alreadyProcessed: false,
    };
    await import('./index.js');
    const changed = messageContext('/change_player_id');
    await runtime.messageHandler!(changed);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'deposit_platform_mode_probe_command' }),
      expect.objectContaining({ kind: 'kemerbet_platform_select_command' }),
    ]);
    expect(changed.replies[0]).toContain('can’t check which deposit this belongs to');
    expect(changed.replies).not.toContain(TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT);
  });

  it('renders selected 1win Play and shared Withdraw on neutral Home without changing platform', async () => {
    const fetchPublic = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/public/play/onewin'))
        return Response.redirect('https://1win.example/play', 302);
      if (url.endsWith('/v1/public/withdrawal-chat'))
        return Response.redirect('https://t.me/balem18', 302);
      if (url.endsWith('/v1/public/deposit-catalog')) return readyOnewinCatalog();
      throw new Error(`Unexpected public URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchPublic);
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.onewin_menu_command = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: '12345678',
      availableProviderCodes: ['telebirr'],
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string; callbackData?: string }> | undefined;
    }> = [];
    for (const command of ['/start', '/menu'])
      await runtime.messageHandler!({
        ...messageContext(command),
        reply: async (
          text: string,
          options?: { reply_markup?: { buttons: (typeof replies)[number]['buttons'] } },
        ) => {
          replies.push({ text, buttons: options?.reply_markup?.buttons });
        },
      });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'onewin_menu_command',
      'deposit_platform_mode_probe_command',
      'onewin_menu_command',
    ]);
    for (const reply of replies) {
      expect(reply.buttons).toEqual([
        { text: '💰 Deposit', callbackData: 'onewin.deposit.v1' },
        { text: '✏️ Change User ID', callbackData: 'onewin.user_id.change.v1' },
        { text: '▶️ Play', url: 'https://1win.example/play' },
        { text: '💸 Withdraw', url: 'https://t.me/balem18' },
        { text: '🔄 Switch to KemerBet', callbackData: 'platform.kemerbet.v1' },
      ]);
    }
    expect(fetchPublic.mock.calls.some(([url]) => String(url).includes('/play/kemerbet'))).toBe(
      false,
    );
  });

  it('opens one all-method 1win deposit card from the generic Deposit command', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.actionResultsByKind.onewin_combined_start_command = {
      version: 1,
      outcome: 'onewin_combined_destination',
      requestToken: 'A'.repeat(22),
      selectedUserId: '12345678',
      receivers: [
        {
          providerCode: 'telebirr',
          providerName: 'TeleBirr',
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '1234567890',
          receiverAccountMasked: '***7890',
        },
        {
          providerCode: 'cbe_birr',
          providerName: 'CBE Birr',
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '12345678901',
          receiverAccountMasked: '***8901',
        },
      ],
      minimumAmountMinor: '10000',
      maximumAmountMinor: '2500000',
      paymentDeadline: '2099-01-02T12:00:00.000Z',
      acceptsPayments: true,
    };
    await import('./index.js');
    const context = messageContext('/deposit');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'onewin_combined_start_command',
    ]);
    expect(context.replies).toHaveLength(1);
    expect(context.replies[0]).toContain('💰 1win deposit');
    expect(context.replies[0]).toContain('TeleBirr\nName: Official Receiver\nNumber: 1234567890');
    expect(context.replies[0]).toContain('CBE Birr\nName: Official Receiver\nNumber: 12345678901');
  });

  it('keeps the hidden 1win path closed when Deposit is typed', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: false,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    await import('./index.js');
    const context = messageContext('/deposit');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
    ]);
    expect(context.replies[0]).toContain('1win is unavailable');
  });

  it('asks SQL for a new 1win card after an earlier proof was submitted', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_proof_pending',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken: 'A'.repeat(22),
      paymentDeadline: '2027-01-03T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_combined_start_command = {
      version: 1,
      outcome: 'onewin_combined_destination',
      requestToken: 'B'.repeat(22),
      selectedUserId: '987654321',
      receivers: [
        {
          providerCode: 'telebirr',
          providerName: 'TeleBirr',
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '1234567890',
          receiverAccountMasked: '***7890',
        },
      ],
      minimumAmountMinor: '10000',
      maximumAmountMinor: '2500000',
      paymentDeadline: '2099-01-03T00:00:00.000Z',
      acceptsPayments: true,
    };
    await import('./index.js');
    const context = messageContext('/deposit');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'onewin_combined_start_command',
    ]);
    expect(context.replies[0]).toContain('🎮 1win User ID: 987654321');
    expect(context.replies[0]).not.toContain('earlier 1win payment request');
  });

  it('passes an older receipt update to SQL even when the visible card is newer', async () => {
    runtime.config = { ...botConfig(false, true), onewinCustomerFlowEnabled: true };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_active',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken: 'B'.repeat(22),
      paymentDeadline: '2099-01-03T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_combined_reference_command = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'telebirr',
      status: 'pending_source',
      duplicateState: 'none',
    };
    await import('./index.js');
    const context = {
      ...messageContext('ABCDEF1234'),
      update: { update_id: 123450 },
    };
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'onewin_payment_session_descriptor_command',
        updateId: '123450',
      }),
      expect.objectContaining({
        kind: 'onewin_combined_reference_command',
        updateId: '123450',
        requestToken: 'B'.repeat(22),
        providerCode: 'telebirr',
        transactionReference: 'ABCDEF1234',
      }),
    ]);
    expect(runtime.actionDeliveries[1]).not.toHaveProperty('userId');
    expect(context.replies).toContain('⏳ Payment details received. We’ll update you here.');
  });

  it('routes Change User ID through saved selection, never old-payment correction', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.onewin_saved_user_id_change_begin_command = {
      version: 1,
      outcome: 'onewin_user_id_prompt',
      purpose: 'selection',
    };
    await import('./index.js');
    const context = {
      ...messageContext(''),
      callbackQuery: { data: 'onewin.user_id.change.v1' },
      answerCallbackQuery: async () => {},
    };
    await runtime.callbackHandler!(context);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_saved_user_id_change_begin_command',
    ]);
    expect(context.replies).toEqual(['🎮 Send your 1win User ID.']);
  });

  it('keeps generic Deposit on KemerBet after switching away from an unresolved 1win request', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'kemerbet',
      sessionToken: 'old-session',
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-03T00:00:00.000Z',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'selected_with_pending_onewin',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await import('./index.js');
    await runtime.messageHandler!(messageContext('/deposit'));
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'deposit_platform_mode_probe_command',
      'saved_combined_destination_command',
    ]);
  });

  it('makes the CBE Birr command a separate step when it switches from 1win', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'selected_with_pending_onewin',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await import('./index.js');
    const switchCommand = messageContext('/cbe');
    await runtime.messageHandler!(switchCommand);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'kemerbet_platform_select_command',
    ]);
    expect(switchCommand.replies[0]).toContain('KemerBet selected');
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    await runtime.messageHandler!({ ...messageContext('/cbe'), update: { update_id: 123457 } });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'kemerbet_platform_select_command',
      'deposit_platform_mode_probe_command',
      'saved_cbe_sms_destination_command',
    ]);
  });

  it('does not reuse a platform-switch update for a legacy Player callback', async () => {
    runtime.config = {
      ...botConfig(false, true, false),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'none',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    await import('./index.js');
    const context = {
      ...messageContext(''),
      callbackQuery: { data: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w' },
      answerCallbackQuery: async () => {},
    };
    await runtime.callbackHandler!(context);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'kemerbet_platform_select_command',
    ]);
    expect(context.replies[0]).toContain('KemerBet selected');
  });

  it('keeps the unselected default KemerBet Home when the 1win route is enabled', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await import('./index.js');
    await runtime.messageHandler!(messageContext('/menu'));
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'root_menu',
    ]);
  });

  it('hides 1win from the production Home while keeping the KemerBet menu', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await import('./index.js');
    const buttons: Array<{ text: string; callbackData?: string }> = [];
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (_text: string, options?: { reply_markup?: { buttons: typeof buttons } }) => {
        buttons.push(...(options?.reply_markup?.buttons ?? []));
      },
    });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'root_menu',
    ]);
    expect(buttons.some((button) => button.callbackData === 'onewin.menu.v1')).toBe(false);
    const direct = messageContext('/onewin');
    await runtime.messageHandler!(direct);
    expect(direct.replies[0]).toContain('1win is unavailable');
    expect(runtime.actionDeliveries).toHaveLength(2);
  });

  it('offers a KemerBet switch on Home when a hidden 1win request is still open', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith('/v1/public/deposit-catalog')
          ? readyOnewinCatalog()
          : Response.json({ supportContact: { telegramUsername: 'fetanagent_support' } }),
      ),
    );
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: false,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'active',
      platformCode: 'onewin',
      sessionToken: 'old-session',
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-03T00:00:00.000Z',
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; callbackData?: string; url?: string }> | undefined;
    }> = [];
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (
        text: string,
        options?: { reply_markup?: { buttons: (typeof replies)[number]['buttons'] } },
      ) => replies.push({ text, buttons: options?.reply_markup?.buttons }),
    });
    expect(replies[0]?.text).toContain('1win payment request is still open');
    expect(replies[0]?.buttons).toContainEqual({
      text: '🔄 Switch to KemerBet',
      callbackData: 'platform.kemerbet.v1',
    });
    expect(replies[0]?.buttons).toContainEqual({
      text: '💬 Support',
      url: 'https://t.me/fetanagent_support',
    });
  });

  it('hides KemerBet from platform selection and stops an old KemerBet button while 1win stays available', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input).endsWith('/v1/public/deposit-catalog'))
          return Response.json({
            version: 1,
            platforms: [
              { code: 'kemerbet', displayName: 'KemerBet', available: false },
              { code: 'onewin', displayName: '1win', available: true },
            ],
            methods: [
              { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
              { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
            ],
          });
        return Response.json({ supportContact: { telegramUsername: 'fetanagent_support' } });
      }),
    );
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    const platformReplies: Array<{ rows: Array<Array<{ text: string }>> | undefined }> = [];
    await runtime.messageHandler!({
      ...messageContext('/platform'),
      reply: async (
        _text: string,
        options?: { reply_markup?: { rows: Array<Array<{ text: string }>> } },
      ) => {
        platformReplies.push({ rows: options?.reply_markup?.rows });
      },
    });
    expect(platformReplies[0]?.rows?.flat().map((button) => button.text)).toEqual(['1win']);
    const oldButton = messageContext('');
    await runtime.callbackHandler!({
      ...oldButton,
      callbackQuery: { data: 'platform.kemerbet.v1' },
      answerCallbackQuery: async () => {},
    });
    expect(oldButton.replies[0]).toContain('KemerBet is unavailable');
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('stops old KemerBet ID and receipt submissions before opening the receipt reader while Off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith('/v1/public/deposit-catalog')
          ? Response.json({
              version: 1,
              platforms: [
                { code: 'kemerbet', displayName: 'KemerBet', available: false },
                { code: 'onewin', displayName: '1win', available: false },
              ],
              methods: [
                { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
                { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
              ],
            })
          : Response.json({ supportContact: { telegramUsername: 'fetanagent_support' } }),
      ),
    );
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    await import('./index.js');
    const id = messageContext('12345678');
    await runtime.messageHandler!(id);
    expect(id.replies[0]).toContain('KemerBet is unavailable');
    const receipt = {
      ...messageContext(''),
      message: { photo: [{ file_id: 'receipt', file_size: 1000 }] },
    };
    await runtime.messageHandler!(receipt);
    expect(receipt.replies[0]).toContain('KemerBet is unavailable');
    expect(runtime.mediaReads).toHaveLength(0);
    expect(runtime.actionDeliveries.map((action) => (action as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'onewin_payment_session_descriptor_command',
    ]);
  });

  it('shows a one-tap switch in each menu only after both flags and catalog readiness', async () => {
    stubReadyOnewinCatalog();
    runtime.config = {
      ...botConfig(false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: true,
      onewinDiscoveryEnabled: true,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    runtime.actionResultsByKind.root_menu = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    runtime.actionResultsByKind.onewin_platform_select_command = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: null,
      availableProviderCodes: [],
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; callbackData?: string }> | undefined;
    }> = [];
    const reply = async (
      text: string,
      options?: { reply_markup?: { buttons: (typeof replies)[number]['buttons'] } },
    ) => {
      replies.push({ text, buttons: options?.reply_markup?.buttons });
    };
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(replies[0]?.buttons).toContainEqual({
      text: '🔄 Switch to 1win',
      callbackData: 'onewin.menu.v1',
    });
    await runtime.callbackHandler!({
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'onewin.menu.v1' },
      answerCallbackQuery: async () => {},
      reply,
    });
    expect(replies[1]?.buttons).toContainEqual({
      text: '🔄 Switch to KemerBet',
      callbackData: 'platform.kemerbet.v1',
    });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'root_menu',
      'onewin_platform_select_command',
    ]);
  });

  it('switches from an old 1win request to the KemerBet menu in one callback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input) === 'https://owner.fetanagent.com/v1/public/deposit-catalog')
          return readyOnewinCatalog();
        if (String(input) === 'https://owner.fetanagent.com/v1/public/support-contact')
          return Response.json({ supportContact: { telegramUsername: 'fetanagent_support' } });
        throw new Error(`Unexpected public URL: ${String(input)}`);
      }),
    );
    runtime.config = {
      ...botConfig(false, true, true),
      onewinCustomerFlowEnabled: false,
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    runtime.observeOnewinSessionDescriptor = true;
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'active',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'selected_with_pending_onewin',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResultsByKind.root_menu = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await import('./index.js');
    const replies: Array<{
      text: string;
      buttons: Array<{ text: string; url?: string }> | undefined;
    }> = [];
    const receiveReply = async (
      text: string,
      options?: { reply_markup?: { buttons: (typeof replies)[number]['buttons'] } },
    ) => {
      replies.push({ text, buttons: options?.reply_markup?.buttons });
    };
    await runtime.callbackHandler!({
      ...messageContext(''),
      callbackQuery: { data: 'platform.kemerbet.v1' },
      answerCallbackQuery: async () => {},
      reply: receiveReply,
    });
    expect(replies).toHaveLength(1);
    expect(replies[0]?.text).toContain('Your earlier 1win request stays with 1win');
    expect(replies[0]?.buttons).toContainEqual({
      text: '💬 Support',
      url: 'https://t.me/fetanagent_support',
    });
    expect(replies[0]?.buttons).toContainEqual({
      text: '🏠 Open KemerBet menu',
      callbackData: 'platform.kemerbet.open.v1',
    });
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'kemerbet_platform_select_command',
    ]);
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'kemerbet',
    };
    await runtime.callbackHandler!({
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'platform.kemerbet.open.v1' },
      answerCallbackQuery: async () => {},
      reply: receiveReply,
    });
    expect(replies[1]?.text).toBe('FetanAgent');
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'kemerbet_platform_select_command',
      'deposit_platform_mode_probe_command',
      'root_menu',
    ]);
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    await runtime.callbackHandler!({
      ...messageContext(''),
      update: { update_id: 123458 },
      callbackQuery: { data: 'platform.kemerbet.open.v1' },
      answerCallbackQuery: async () => {},
      reply: receiveReply,
    });
    expect(replies[2]?.text).toBe('Choose KemerBet to open its menu.');
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'onewin_payment_session_descriptor_command',
      'kemerbet_platform_select_command',
      'deposit_platform_mode_probe_command',
      'root_menu',
      'deposit_platform_mode_probe_command',
    ]);
  });

  it('returns an idle 1win selection to KemerBet through a guarded transition', async () => {
    runtime.config = {
      ...botConfig(false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    runtime.actionResultsByKind.kemerbet_platform_select_command = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'none',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    runtime.actionResultsByKind.root_menu = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await import('./index.js');
    const first = messageContext('/menu');
    await runtime.messageHandler!(first);
    expect(first.replies).toEqual(['✅ KemerBet selected. Choose an option:']);
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'onewin_payment_session_descriptor_command',
      'deposit_platform_mode_probe_command',
      'kemerbet_platform_select_command',
    ]);
  });

  it('keeps an active 1win payment open while hiding new 1win selection in production', async () => {
    runtime.config = {
      ...botConfig(false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.deposit_platform_mode_probe_command = {
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'active',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    await import('./index.js');
    const menu = messageContext('/menu');
    await runtime.messageHandler!(menu);
    expect(menu.replies[0]).toContain('payment request is still open');
    expect(runtime.actionDeliveries.map((value) => (value as { kind: string }).kind)).toEqual([
      'deposit_platform_mode_probe_command',
      'onewin_payment_session_descriptor_command',
    ]);
    const select = messageContext('/onewin');
    await runtime.messageHandler!(select);
    expect(select.replies[0]).toContain('1win is unavailable');
    expect(runtime.actionDeliveries).toHaveLength(2);
  });

  it('does not restart idle 1win capture through old text or buttons in production', async () => {
    runtime.config = {
      ...botConfig(false, true),
      nodeEnv: 'production',
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    await import('./index.js');
    const id = messageContext('12345678');
    await runtime.messageHandler!(id);
    expect(id.replies[0]).toContain('1win is unavailable');
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
    ]);
    const callback = {
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'onewin.menu.v1' },
      answerCallbackQuery: async () => {},
    };
    await runtime.callbackHandler!(callback);
    expect(callback.replies[0]).toContain('1win is unavailable');
    expect(runtime.actionDeliveries).toHaveLength(1);
  });

  it('asks for official v2 proof after a 1win bank FT without submitting another FT candidate', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    await import('./index.js');
    const context = messageContext('FT26001ABCDE');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
    ]);
    expect(context.replies).toHaveLength(1);
    expect(context.replies[0]).toContain('receipt link or full bank SMS');
  });

  it('routes repeated 1win wallet references to the same pending session for a source-hold reply', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_payment_reference_command = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'telebirr',
      status: 'source_unavailable',
      duplicateState: 'none',
    };
    await import('./index.js');
    const context = messageContext('AB12CD3456');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
      expect.objectContaining({
        kind: 'onewin_payment_reference_command',
        sessionToken: 'A'.repeat(22),
        providerCode: 'telebirr',
        transactionReference: 'AB12CD3456',
      }),
    ]);
    expect(context.replies).toContain(
      '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
    );
  });

  it('routes a late receipt by detected method under its original combined 1win request', async () => {
    runtime.config = { ...botConfig(false, true), onewinCustomerFlowEnabled: true };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_expired_review',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken: 'A'.repeat(22),
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_combined_reference_command = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'cbe_birr',
      status: 'review_pending',
      duplicateState: 'none',
    };
    await import('./index.js');
    const context = messageContext('AB12CD34567');
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
      expect.objectContaining({
        kind: 'onewin_combined_reference_command',
        requestToken: 'A'.repeat(22),
        providerCode: 'cbe_birr',
        transactionReference: 'AB12CD34567',
      }),
    ]);
    expect(context.replies).toContain('⏳ Payment details received. We’ll update you here.');
  });

  it('submits a later official v2 URL under the original 1win bank session', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_cbe_bank_v2_command = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'cbe_bank',
      status: 'pending_source',
      duplicateState: 'none',
    };
    await import('./index.js');
    const context = messageContext(
      'FT26001ABCDE https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
    );
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'onewin_payment_session_descriptor_command' }),
      expect.objectContaining({
        kind: 'onewin_cbe_bank_v2_command',
        sessionToken: 'A'.repeat(22),
        claimedReference: 'FT26001ABCDE',
      }),
    ]);
    expect(context.replies).toEqual(['⏳ Payment details received. We’ll update you here.']);
  });

  it('keeps offering the v2 retry prompt on later bank-source failures without opening a deposit route', async () => {
    runtime.config = {
      ...botConfig(false, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_cbe_bank_v2_command = {
      version: 1,
      outcome: 'onewin_cbe_bank_v2_reference_needed',
    };
    await import('./index.js');
    const proof = 'FT26001ABCDE https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst';
    const first = messageContext(proof);
    const second = { ...messageContext(proof), update: { update_id: 123457 } };
    await runtime.messageHandler!(first);
    await runtime.messageHandler!(second);
    expect(
      runtime.actionDeliveries.filter(
        (action) => (action as { kind?: string }).kind === 'onewin_cbe_bank_v2_command',
      ),
    ).toHaveLength(2);
    for (const context of [first, second]) {
      expect(context.replies).toHaveLength(1);
      expect(context.replies[0]).toContain('receipt link or full bank SMS');
      expect(context.replies[0]).not.toContain('Deposit');
    }
  });

  it('binds a later 1win bank screenshot to its original session before OCR', async () => {
    runtime.config = {
      ...botConfig(false, true, false, false, true, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_media_enqueue = {
      version: 1,
      outcome: 'onewin_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    };
    runtime.actionResultsByKind.deposit_temporary_record = {
      version: 1,
      outcome: 'deposit_temporary_recorded',
      accepted: true,
    };
    runtime.actionResultsByKind.onewin_media_cbe_bank_v2_candidate = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'cbe_bank',
      status: 'pending_source',
      duplicateState: 'none',
    };
    runtime.mediaResult = {
      kind: 'text',
      text: 'FT26001ABCDE https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
    };
    runtime.captureSentMessages = true;
    await import('./index.js');
    await runtime.messageHandler!({
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    expect(runtime.mediaReads).toHaveLength(0);
    expect(runtime.actionDeliveries[0]).toMatchObject({
      kind: 'onewin_payment_session_descriptor_command',
    });
    expect(runtime.actionDeliveries[1]).toMatchObject({
      kind: 'onewin_media_enqueue',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      fileId: 'photo-id',
    });
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.onewinMediaWorkerProcess!({
      version: 1,
      outcome: 'onewin_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      providerCode: 'cbe_bank',
      sessionToken: 'A'.repeat(22),
    });
    expect(runtime.actionDeliveries).toContainEqual(
      expect.objectContaining({
        kind: 'onewin_media_cbe_bank_v2_candidate',
        updateId: '123456',
        leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      }),
    );
    expect(runtime.sentMessages.at(-1)?.text).toBe(
      '⏳ Payment details received. We’ll update you here.',
    );
  });

  it('queues a combined 1win receipt by request before OCR without choosing a method', async () => {
    runtime.config = {
      ...botConfig(false, true, false, false, true, true, true),
      onewinCustomerFlowEnabled: true,
    };
    runtime.actionResultsByKind.onewin_payment_session_descriptor_command = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_expired_review',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken: 'A'.repeat(22),
      paymentDeadline: '2027-01-02T00:00:00.000Z',
    };
    runtime.actionResultsByKind.onewin_combined_media_enqueue = {
      version: 1,
      outcome: 'onewin_combined_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    };
    runtime.actionResultsByKind.deposit_temporary_record = {
      version: 1,
      outcome: 'deposit_temporary_recorded',
      accepted: true,
    };
    await import('./index.js');
    await runtime.messageHandler!({
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    expect(runtime.mediaReads).toHaveLength(0);
    expect(runtime.actionDeliveries[1]).toMatchObject({
      kind: 'onewin_combined_media_enqueue',
      requestToken: 'A'.repeat(22),
      fileId: 'photo-id',
    });
    expect(runtime.actionDeliveries[1]).not.toHaveProperty('providerCode');
  });

  it('adds Support beside a remaining status action when its Deposit action is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockImplementation(async (url) =>
          String(url).endsWith('/payment-methods')
            ? Response.json({ methods: { telebirr: false, cbe_birr: false } })
            : Response.json({ supportContact: { telegramUsername: 'help_team' } }),
        ),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    runtime.actionResult = {
      version: 1,
      outcome: 'telebirr_live_deposit_status',
      proofToken: 'A'.repeat(22),
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      amountMinor: '10000',
      currencyCode: 'ETB',
      depositStatus: { label: 'Checking payment', tone: 'working' },
      financialMode: 'live',
    };
    let buttons: Array<{ text: string; callbackData?: string; url?: string }> = [];
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (_text: string, options?: { reply_markup?: { buttons: typeof buttons } }) => {
        buttons = options?.reply_markup?.buttons ?? [];
      },
    });
    expect(buttons).toEqual([
      { text: 'Refresh status', callbackData: `dps1.${'A'.repeat(22)}` },
      { text: '💬 Support', url: 'https://t.me/help_team' },
    ]);
  });

  it('keeps Refresh status above the side-by-side Deposit and Withdraw actions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (url) => {
        if (String(url).endsWith('/payment-methods'))
          return Response.json({ methods: { telebirr: true, cbe_birr: true } });
        if (String(url).endsWith('/withdrawal-chat'))
          return Response.redirect('https://t.me/balem18', 302);
        throw new Error('Unexpected public lookup');
      }),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    const proofToken = 'A'.repeat(22);
    runtime.actionResult = {
      version: 1,
      outcome: 'telebirr_live_deposit_status',
      proofToken,
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      amountMinor: '10000',
      currencyCode: 'ETB',
      depositStatus: { label: 'Checking payment', tone: 'working' },
      financialMode: 'live',
    };
    let rows: Array<Array<{ text: string; callbackData?: string; url?: string }>> = [];
    await runtime.messageHandler!({
      ...messageContext(`/deposit_status p1.${proofToken}`),
      reply: async (
        _text: string,
        options?: {
          reply_markup?: {
            rows: Array<Array<{ text: string; callbackData?: string; url?: string }>>;
          };
        },
      ) => {
        rows = options?.reply_markup?.rows ?? [];
      },
    });
    expect(rows).toEqual([
      [{ text: 'Refresh status', callbackData: `dps1.${proofToken}` }],
      [
        { text: '💰 Deposit', callbackData: 'gd1.deposit' },
        { text: '💸 Withdraw', url: 'https://t.me/balem18' },
      ],
    ]);
  });

  it('offers one Deposit action on the live SMS menu and routes CBE proof automatically', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: 'PLAYER-DEMO-42',
    };
    let buttons: { text: string; callbackData?: string; url?: string }[] = [];
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (_text: string, options?: { reply_markup?: { buttons: typeof buttons } }) => {
        buttons = options?.reply_markup?.buttons ?? [];
      },
    });
    expect(buttons).toEqual([{ text: '💰 Deposit', callbackData: 'gd1.deposit' }]);
    expect(runtime.commandUpdates).toEqual([
      {
        kind: 'set',
        commands: [
          { command: 'start', description: 'Home' },
          { command: 'deposit', description: 'Deposit' },
          { command: 'change_player_id', description: 'Change Player ID' },
          { command: 'invite', description: 'Invite & Earn' },
          { command: 'support', description: 'Support' },
          { command: 'channel', description: 'Telegram Channel' },
        ],
        scope: { type: 'chat', chat_id: 123456789 },
      },
    ]);
    runtime.actionDeliveries = [];
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await runtime.callbackHandler!({
      ...messageContext(''),
      update: { update_id: 123457 },
      callbackQuery: { data: 'gd1.deposit' },
      answerCallbackQuery: async () => {},
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_combined_destination_command',
        providerCodes: ['telebirr', 'cbe_birr'],
      }),
    ]);
    runtime.actionDeliveries = [];
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      matchStatus: 'pending_sms',
    };
    const prompt = buildTelegramCombinedPaymentPrompt({
      playerId: 'PLAYER-DEMO-42',
      receivers: [
        {
          providerCode: 'telebirr',
          receiverAccountHolderName: 'TeleBirr Owner Name',
          receiverAccountReference: '251900000042',
        },
        {
          providerCode: 'cbe_birr',
          receiverAccountHolderName: 'CBE Owner Name',
          receiverAccountReference: '251900000043',
        },
      ],
    });
    await runtime.messageHandler!({
      ...messageContext('CBE12345678'),
      message: {
        text: 'CBE12345678',
        reply_to_message: {
          text: prompt,
          from: { is_bot: true },
        },
      },
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'cbe_birr',
        playerId: 'PLAYER-DEMO-42',
        transactionReference: 'CBE12345678',
      }),
    ]);
  });

  it('shows both configured receivers in one message and records TeleBirr expiry', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'combined_deposit_destination',
      selectedPlayerId: 'PLAYER-DEMO-42',
      acceptsPayments: true,
      receivers: [
        {
          providerCode: 'telebirr',
          providerName: 'TeleBirr',
          receiverAccountHolderName: 'TeleBirr Owner Name',
          receiverAccountReference: '251900000042',
          receiverAccountMasked: '***0042',
        },
        {
          providerCode: 'cbe_birr',
          providerName: 'CBE Birr',
          receiverAccountHolderName: 'CBE Owner Name',
          receiverAccountReference: '251900000043',
          receiverAccountMasked: '***0043',
        },
      ],
    };
    const replies: {
      text: string;
      options:
        | {
            reply_markup?: { buttons?: unknown[] };
            entities?: { type: string; offset: number; length: number }[];
          }
        | undefined;
    }[] = [];
    await runtime.messageHandler!({
      ...messageContext('/deposit'),
      reply: async (
        text: string,
        options?: {
          reply_markup?: { buttons?: unknown[] };
          entities?: { type: string; offset: number; length: number }[];
        },
      ) => {
        replies.push({ text, options });
        return { message_id: 42 };
      },
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_combined_destination_command',
        providerCodes: ['telebirr', 'cbe_birr'],
      }),
    ]);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Name: TeleBirr Owner Name\nNumber: 900000042');
    expect(replies[0]!.text).toContain('Name: CBE Owner Name\nNumber: 900000043');
    expect(replies[0]!.text).toContain('Saved Player ID: PLAYER-DEMO-42');
    expect(replies[0]!.text).not.toContain('2519000000');
    expect(replies[0]!.text).toContain('Send 25–25,000 ETB using one method.');
    expect(replies[0]!.text).not.toContain(
      'Valid for 1 hour. Check the receiver name before paying.',
    );
    expect(replies[0]!.text).toContain('After paying, send your receipt or reference here.');
    expect(replies[0]!.options?.reply_markup).toBeUndefined();
    expect(
      replies[0]!.options?.entities?.map((entity) => ({
        type: entity.type,
        text: replies[0]!.text.slice(entity.offset, entity.offset + entity.length),
      })),
    ).toEqual([
      { type: 'bold', text: '💰 FetanAgent deposit' },
      { type: 'bold', text: 'Send 25–25,000 ETB' },
      { type: 'bold', text: 'TeleBirr' },
      { type: 'code', text: '900000042' },
      { type: 'bold', text: 'CBE Birr' },
      { type: 'code', text: '900000043' },
      { type: 'bold', text: 'Saved Player ID:' },
      { type: 'code', text: 'PLAYER-DEMO-42' },
    ]);
    expect(runtime.instructionRecords).toHaveLength(1);
    expect(runtime.instructionRecords[0]).toEqual([expect.anything(), '123456', '123456789', 42]);
  });

  it('shows CBE only without trying TeleBirr-only expiry registration', async () => {
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          methods: { telebirr: false, cbe_birr: true },
        }),
      ),
    );
    await import('./index.js');
    runtime.actionResult = {
      version: 1,
      outcome: 'combined_deposit_destination',
      selectedPlayerId: 'PLAYER-DEMO-42',
      acceptsPayments: true,
      receivers: [
        {
          providerCode: 'cbe_birr',
          providerName: 'CBE Birr',
          receiverAccountHolderName: 'CBE Owner Name',
          receiverAccountReference: '251900000043',
          receiverAccountMasked: '***0043',
        },
      ],
    };
    const replies: {
      text: string;
      options:
        | {
            reply_markup?: { buttons?: unknown[] };
            entities?: { type: string; offset: number; length: number }[];
          }
        | undefined;
    }[] = [];
    await runtime.callbackHandler!({
      ...messageContext(''),
      callbackQuery: { data: 'gd1.deposit' },
      answerCallbackQuery: async () => {},
      reply: async (
        text: string,
        options?: {
          reply_markup?: { buttons?: unknown[] };
          entities?: { type: string; offset: number; length: number }[];
        },
      ) => {
        replies.push({ text, options });
        return { message_id: 42 };
      },
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ providerCodes: ['cbe_birr'] }),
    ]);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Name: CBE Owner Name\nNumber: 900000043');
    expect(replies[0]!.text).not.toContain('TeleBirr\n');
    expect(replies[0]!.text).not.toContain('Valid for 1 hour');
    expect(replies[0]!.options?.reply_markup).toBeUndefined();
    expect(
      replies[0]!.options?.entities?.map((entity) =>
        replies[0]!.text.slice(entity.offset, entity.offset + entity.length),
      ),
    ).toEqual([
      '💰 FetanAgent deposit',
      'Send 25–25,000 ETB',
      'CBE Birr',
      '900000043',
      'Saved Player ID:',
      'PLAYER-DEMO-42',
    ]);
    expect(runtime.instructionRecords).toHaveLength(0);
  });

  it('accepts either bare reference and a CBE screenshot without a method selection', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      matchStatus: 'pending_sms',
    };
    await runtime.messageHandler!(messageContext('TB12345678'));
    await runtime.messageHandler!(messageContext('CBE12345678'));
    runtime.mediaResult = { kind: 'text', text: 'Txn ID: CBE12345678. Paid 100 ETB.' };
    await runtime.messageHandler!({
      ...messageContext(''),
      message: { photo: [{ file_id: 'photo-id', file_size: 100 }] },
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'telebirr',
        transactionReference: 'TB12345678',
      }),
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'cbe_birr',
        transactionReference: 'CBE12345678',
      }),
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'cbe_birr',
        transactionReference: 'CBE12345678',
      }),
    ]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('attaches Deposit to an immediate duplicate rejection and routes the button to the deposit flow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (url) => {
        if (String(url).endsWith('/payment-methods'))
          return Response.json({ methods: { telebirr: true, cbe_birr: true } });
        if (String(url).endsWith('/withdrawal-chat'))
          return Response.redirect('https://t.me/balem18', 302);
        throw new Error('Unexpected public lookup');
      }),
    );
    runtime.config = {
      ...botConfig(false, true, true, false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      matchStatus: 'already_used',
      duplicateState: 'credited',
    };
    const context = messageContext('CBE12345678');
    let keyboard: { buttons: { text: string; callbackData: string }[] } | undefined;
    await runtime.messageHandler!({
      ...context,
      reply: async (text: string, options?: { reply_markup: typeof keyboard }) => {
        context.replies.push(text);
        keyboard = options?.reply_markup;
      },
    });
    expect(context.replies).toEqual([
      '❌ This payment was already credited. It can’t be credited again.',
    ]);
    expect(keyboard?.buttons).toEqual([
      { text: '💰 Deposit', callbackData: 'gd1.deposit' },
      { text: '💸 Withdraw', url: 'https://t.me/balem18' },
    ]);
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        transactionReference: 'CBE12345678',
      }),
    ]);
    runtime.actionDeliveries = [];
    runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
    await runtime.callbackHandler!({
      ...context,
      callbackQuery: { data: keyboard?.buttons[0]?.callbackData },
      answerCallbackQuery: async () => {},
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'saved_combined_destination_command' }),
    ]);
  });

  it.each([
    {
      method: 'CBE Bank FT',
      proof: 'FT26001ABCDE',
      actionKind: 'saved_cbe_bank_proof_command',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      outcome: 'cbe_bank_candidate_received',
    },
    {
      method: 'CBE Bank v2 link',
      proof: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      actionKind: 'cbe_bank_v2_proof_command',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      outcome: 'cbe_bank_candidate_received',
    },
    {
      method: 'CBE Bank SMS',
      proof:
        'Dear receiver, you have received ETB 29.00 to your account 1***8468. ' +
        'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
      actionKind: 'cbe_bank_v2_proof_command',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      outcome: 'cbe_bank_candidate_received',
    },
    {
      method: 'TeleBirr',
      proof: 'TB12345678',
      actionKind: 'saved_receiver_sms_proof_command',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      outcome: 'receiver_sms_candidate_received',
    },
    {
      method: 'CBE Birr',
      proof: 'CBE12345678',
      actionKind: 'saved_receiver_sms_proof_command',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      outcome: 'receiver_sms_candidate_received',
    },
  ] as const)(
    'replies already credited for a repeated $method proof',
    async ({ proof, actionKind, providerCode, providerName, outcome }) => {
      await loadComposition(false, true, true, false, true, false, true);
      runtime.actionResult = {
        version: 1,
        outcome,
        providerCode,
        providerName,
        matchStatus: 'already_used',
        duplicateState: 'credited',
      };
      const context = messageContext(proof);
      await runtime.messageHandler!(context);
      expect(runtime.actionDeliveries).toEqual([expect.objectContaining({ kind: actionKind })]);
      expect(context.replies).toEqual([
        '❌ This payment was already credited. It can’t be credited again.',
      ]);
    },
  );

  it('replies already credited for a queued repeat CBE Bank screenshot', async () => {
    await loadComposition(false, true, false, false, true, true, true);
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: FT26001ABCDE' };
    runtime.actionResult = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'already_used',
      duplicateState: 'credited',
    };
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.mediaWorkerProcess!({
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      selectedPlayerId: 'PLAYER-DEMO-42',
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'cbe_bank',
        transactionReference: 'FT26001ABCDE',
      }),
    ]);
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual([
      '❌ This payment was already credited. It can’t be credited again.',
    ]);
  });

  it('processes a previously queued KemerBet image without re-probing a newer 1win session', async () => {
    runtime.config = {
      ...botConfig(false, true, false, false, true, true, true),
      onewinCustomerFlowEnabled: true,
    };
    await import('./index.js');
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: TB12345678' };
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      matchStatus: 'pending_sms',
    };
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.mediaWorkerProcess!({
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      selectedPlayerId: 'PLAYER-DEMO-42',
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'telebirr',
        transactionReference: 'TB12345678',
      }),
    ]);
  });

  it.each([
    ['TeleBirr', 'telebirr', 'TB12345678'],
    ['CBE Birr', 'cbe_birr', 'CBE12345678'],
    ['CBE Bank', 'cbe_bank', 'FT26001ABCDE'],
  ] as const)(
    'shows only Support when a queued %s screenshot proof is unavailable',
    async (method, providerCode, reference) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json({ supportContact: { telegramUsername: 'help_team' } })),
      );
      runtime.config = {
        ...botConfig(false, true, false, false, true, true, true),
        supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
      };
      await import('./index.js');
      runtime.mediaResult = { kind: 'text', text: `Transaction ID: ${reference}` };
      runtime.actionResult = { version: 1, outcome: 'deposit_unavailable' };
      runtime.captureSentMessages = true;
      await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
      await runtime.mediaWorkerProcess!({
        version: 1,
        outcome: 'deposit_media_delivery',
        updateId: '123456',
        leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
        privateChatId: '123456789',
        fileId: 'photo-id',
        fileKind: 'photo',
        fileSize: 100,
        caption: null,
        selectedPlayerId: 'PLAYER-DEMO-42',
      });
      expect(runtime.actionDeliveries).toEqual([
        expect.objectContaining({ kind: 'deposit_proof_command', providerCode }),
      ]);
      expect(runtime.sentMessages).toEqual([
        {
          chatId: 123456789,
          text: `⚠️ ${method} payment submissions are unavailable right now. If you already paid, contact /support.`,
          buttons: [{ text: '💬 Support', url: 'https://t.me/help_team' }],
          rows: [[{ text: '💬 Support', url: 'https://t.me/help_team' }]],
        },
      ]);
    },
  );

  it('asks for alternate v2 proof on a queued repeat screenshot after PDF lookup failed', async () => {
    await loadComposition(false, true, false, false, true, true, true);
    runtime.mediaResult = { kind: 'text', text: 'Transaction ID: FT26001ABCDE' };
    runtime.actionResult = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'pending_lookup',
      duplicateState: 'pdf_alternate_needed',
    };
    runtime.captureSentMessages = true;
    await runtime.startOptions!.onStart({ username: 'FetanAgentBot' });
    await runtime.mediaWorkerProcess!({
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123456',
      leaseToken: 'e1287f1c-6b9d-41a6-9c21-d05486131def',
      privateChatId: '123456789',
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 100,
      caption: null,
      selectedPlayerId: 'PLAYER-DEMO-42',
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'cbe_bank',
        transactionReference: 'FT26001ABCDE',
      }),
    ]);
    expect(runtime.sentMessages.map((sent) => sent.text)).toEqual([
      '⚠️ I couldn’t open the CBE Bank receipt PDF. Please send the official v2 receipt link or paste the full CBE SMS containing it. We’ll update you here.',
    ]);
    expect(runtime.sentMessages[0]?.buttons).toBeUndefined();
    expect(runtime.sentMessages[0]?.rows).toBeUndefined();
  });

  it.each([
    ['telebirr', 'TB12345678'],
    ['cbe_birr', 'CBE12345678'],
  ] as const)(
    'acknowledges a new %s payment without suggesting another deposit',
    async (providerCode, reference) => {
      await loadComposition(false, true, true, false, true);
      runtime.actionResult = {
        version: 1,
        outcome: 'receiver_sms_candidate_received',
        providerCode,
        providerName: providerCode === 'telebirr' ? 'TeleBirr' : 'CBE Birr',
        matchStatus: 'pending_sms',
      };
      const context = messageContext(reference);
      const reply = vi.fn(async (text: string, options?: unknown) => {
        context.replies.push(text);
        return options;
      });
      await runtime.messageHandler!({ ...context, reply });
      expect(context.replies).toEqual(['⏳ Payment details received. We’ll update you here.']);
      expect(reply).toHaveBeenCalledExactlyOnceWith(context.replies[0], undefined);
      expect(runtime.actionDeliveries).toEqual([
        expect.objectContaining({
          kind: 'saved_receiver_sms_proof_command',
          transactionReference: reference,
        }),
      ]);
    },
  );

  it('routes a pasted CBE SMS and a captioned PDF with an unrelated feedback link', async () => {
    await loadComposition(false, true, true, false, true);
    const reference = 'SYNTHCBE001';
    const sms =
      `Dear customer, you sent 110.00Br. on 27/10/26 15:05,Txn ID ${reference}. ` +
      `For invoice https://cbepay1.cbe.com.et/aureceipt?TID=${reference}&PH=900000001 ` +
      'For feedback https://shorturl.at/gy3A0';
    runtime.actionResult = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      matchStatus: 'pending_sms',
    };
    await runtime.messageHandler!(messageContext(sms));
    runtime.mediaResult = {
      kind: 'text',
      text: `Order ID ${reference}\nReceipt Number Transaction Date Amount`,
    };
    await runtime.messageHandler!({
      ...messageContext(''),
      message: {
        caption: sms,
        document: {
          file_id: 'synthetic-pdf-id',
          file_size: 100,
          file_name: 'receipt.pdf',
          mime_type: 'application/pdf',
        },
      },
    });
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'cbe_birr',
        transactionReference: reference,
      }),
      expect.objectContaining({
        kind: 'saved_receiver_sms_proof_command',
        providerCode: 'cbe_birr',
        transactionReference: reference,
      }),
    ]);
  });

  it('asks for one reference when a live SMS proof contains two methods', async () => {
    await loadComposition(false, true, true, false, true);
    const context = messageContext('Txn ID: TB12345678. Txn ID: CBE12345678.');
    let keyboard: { buttons: { text: string; callbackData: string }[] } | undefined;
    await runtime.messageHandler!({
      ...context,
      reply: async (text: string, options?: { reply_markup: typeof keyboard }) => {
        context.replies.push(text);
        keyboard = options?.reply_markup;
      },
    });
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(context.replies).toEqual([expect.stringContaining('more than one reference')]);
    expect(keyboard?.buttons).toEqual([{ text: '💰 Deposit', callbackData: 'gd1.deposit' }]);
    expect(JSON.stringify(context.replies)).not.toMatch(/TB12345678|CBE12345678/);
  });

  it('hides manual review in the opt-in menu and does not send a stale review callback', async () => {
    await loadComposition(false, true, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    let keyboard: { buttons: { text: string; callbackData: string }[] } | undefined;
    await runtime.messageHandler!({
      ...messageContext('/menu'),
      reply: async (_text: string, options?: { reply_markup: typeof keyboard }) => {
        keyboard = options?.reply_markup;
      },
    });
    expect(keyboard?.buttons).toEqual([{ text: '➕ Add Player ID', callbackData: 'sp1.change' }]);

    runtime.actionDeliveries = [];
    const replies: string[] = [];
    await runtime.callbackHandler!({
      update: { update_id: 123457 },
      chat: { id: 123456789, type: 'private' },
      from: { id: 123456789, is_bot: false, language_code: 'en' },
      callbackQuery: { data: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w' },
      answerCallbackQuery: async () => {},
      reply: async (text: string) => {
        replies.push(text);
      },
    });
    expect(replies).toEqual([TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT]);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('does not redeem an old invite token', async () => {
    runtime.admissionOutcome = 'admitted';
    await loadComposition(true, true);

    await runtime.messageHandler!(messageContext(`/start ${'A'.repeat(43)}`));

    expect(runtime.admissionCalls).toHaveLength(0);
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('falls through from an unknown command to ingress when admission is disabled', async () => {
    await loadComposition(false, true);

    const context = messageContext('/unknown');
    await runtime.messageHandler!(context);

    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(1);
    expect(context.replies).toEqual([
      'I didn’t understand that. Open /menu for Deposit or Player ID, or /support for help.',
    ]);
  });

  it('guides an unrecognized private message when legacy ingress is disabled', async () => {
    await loadComposition(false, true, true, false);

    const context = messageContext('hello');
    await runtime.messageHandler!(context);

    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(context.replies).toEqual([
      'I didn’t understand that. Open /menu for Deposit or Player ID, or /support for help.',
    ]);
  });

  it('handles action callbacks when admission is disabled', async () => {
    await loadComposition(false, true);
    const replies: string[] = [];
    let callbackAnswered = false;

    await runtime.callbackHandler!({
      update: { update_id: 123457 },
      chat: { id: 123456789, type: 'private' },
      from: { id: 123456789, is_bot: false, language_code: 'en' },
      callbackQuery: {
        data: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      },
      answerCallbackQuery: async () => {
        callbackAnswered = true;
      },
      reply: async (text: string) => {
        replies.push(text);
      },
    });

    expect(callbackAnswered).toBe(true);
    expect(runtime.actionDeliveries).toHaveLength(1);
    expect(replies).toEqual(['Your Player ID is being checked. We’ll update you here.']);
  });

  it.each(['command', 'button'] as const)(
    'opens the same normal Player ID prompt from the %s entry point',
    async (entryPoint) => {
      await loadComposition(false, true);
      runtime.actionResult = { version: 1, outcome: 'player_selection_missing' };
      const replies: { text: string; options?: unknown }[] = [];
      const reply = async (text: string, options?: unknown) => {
        replies.push({ text, options });
      };

      if (entryPoint === 'command') {
        await runtime.messageHandler!({ ...messageContext('/deposit'), reply });
      } else {
        const answerCallbackQuery = vi.fn(async () => {});
        await runtime.callbackHandler!({
          ...messageContext(''),
          update: { update_id: 123457 },
          callbackQuery: { data: 'gd1.deposit' },
          answerCallbackQuery,
          reply,
        });
        expect(answerCallbackQuery).toHaveBeenCalledOnce();
      }

      expect(replies).toEqual([{ text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT, options: undefined }]);
      expect(runtime.actionDeliveries).toEqual([
        expect.objectContaining({ kind: 'saved_telebirr_destination_command' }),
      ]);
      expect(runtime.ingressDeliveries).toHaveLength(0);
    },
  );

  it('opens Change Player ID without forcing a Telegram reply', async () => {
    await loadComposition(false, true, true, false, true);
    const replies: { text: string; options?: unknown }[] = [];
    await runtime.callbackHandler!({
      ...messageContext(''),
      callbackQuery: { data: 'sp1.change' },
      answerCallbackQuery: async () => {},
      reply: async (text: string, options?: unknown) => {
        replies.push({ text, options });
      },
    });

    expect(replies).toEqual([{ text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT, options: undefined }]);
    expect(runtime.actionDeliveries).toHaveLength(0);

    runtime.actionResult = { version: 1, outcome: 'player_validation_queued' };
    await runtime.messageHandler!(messageContext('28379330'));
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'player_validation_request_command',
        playerId: '28379330',
      }),
    ]);
  });

  it('opens Change Player ID from the blue Telegram command menu', async () => {
    await loadComposition(false, true, true, false, true);
    const context = messageContext('/change_player_id');
    await runtime.messageHandler!(context);
    expect(context.replies).toEqual([TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT]);
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('saves one Player ID and offers Deposit without starting payment', async () => {
    await loadComposition(false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'player_selection_saved',
      playerId: 'PLAYER-DEMO-42',
    };
    const context = messageContext('PLAYER-DEMO-42');
    const replies: { text: string; options?: unknown }[] = [];
    await runtime.messageHandler!({
      ...context,
      message: {
        text: 'PLAYER-DEMO-42',
        reply_to_message: {
          text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
          from: { is_bot: true },
        },
      },
      reply: async (text: string, options?: unknown) => {
        replies.push({ text, options });
      },
    });

    expect(runtime.actionDeliveries).toEqual([
      {
        version: 1,
        kind: 'save_player_selection_command',
        updateId: '123456',
        telegramUserId: '123456789',
        privateChatId: '123456789',
        preferredLocale: 'en',
        playerId: 'PLAYER-DEMO-42',
      },
    ]);
    expect(replies[0]?.text).toBe('✅ Player ID verified. You can deposit now.');
    expect(replies[0]?.options).toBeDefined();
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('offers Owner-managed Play between Deposit and Withdraw only for a verified saved Player', async () => {
    const fetchPublic = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/public/deposit-catalog'))
        return Response.json({
          version: 1,
          platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: true }],
          methods: [
            { code: 'telebirr', displayName: 'TeleBirr', implemented: true, accepting: true },
            { code: 'cbe_birr', displayName: 'CBE Birr', implemented: true, accepting: false },
          ],
        });
      if (url.endsWith('/v1/public/play/kemerbet'))
        return Response.redirect('https://kemer.co/', 302);
      if (url.endsWith('/v1/public/withdrawal-chat'))
        return Response.redirect('https://t.me/balem18', 302);
      throw new Error(`Unexpected public URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchPublic);
    runtime.config = {
      ...botConfig(false, true),
      supportContactUrl: 'https://owner.fetanagent.com/v1/public/support-contact',
    };
    await import('./index.js');

    const replies: Array<{ rows: Array<Array<{ text: string; url?: string }>> | undefined }> = [];
    const reply = async (
      _text: string,
      options?: { reply_markup?: { rows: (typeof replies)[number]['rows'] } },
    ) => {
      replies.push({ rows: options?.reply_markup?.rows });
    };
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: null,
    };
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(replies[0]?.rows?.flat().some((button) => button.text === '▶️ Play')).toBe(false);
    expect(fetchPublic.mock.calls.some(([url]) => String(url).includes('/public/play/'))).toBe(
      false,
    );

    replies.length = 0;
    runtime.actionResult = {
      version: 1,
      outcome: 'menu',
      callbackData: 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w',
      selectedPlayerId: '29208245',
    };
    await runtime.messageHandler!({ ...messageContext('/menu'), reply });
    expect(replies[0]?.rows?.[0]?.map((button) => button.text)).toEqual([
      '💰 Deposit',
      '▶️ Play',
      '💸 Withdraw',
    ]);
    expect(replies[0]?.rows?.[0]?.[1]?.url).toBe('https://kemer.co/');
  });

  it('queues a guided Player ID for signed Find only with the explicit opt-in', async () => {
    await loadComposition(false, true, true);
    runtime.actionResult = { version: 1, outcome: 'player_validation_queued' };
    const context = messageContext('PLAYER-DEMO-42');
    await runtime.messageHandler!({
      ...context,
      message: {
        text: 'PLAYER-DEMO-42',
        reply_to_message: {
          text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
          from: { is_bot: true },
        },
      },
    });

    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'player_validation_request_command',
        playerId: 'PLAYER-DEMO-42',
      }),
    ]);
    expect(context.replies).toEqual([expect.stringContaining('Checking your Player ID')]);
    expect(context.replies[0]).not.toContain('✅ Player ID');
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('checks an unprompted eight-digit Player ID before the automatic payment-reference route', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = { version: 1, outcome: 'player_validation_queued' };
    const context = messageContext('28379330');
    await runtime.messageHandler!(context);

    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'player_validation_request_command',
        playerId: '28379330',
      }),
    ]);
    expect(context.replies).toEqual([expect.stringContaining('Checking your Player ID')]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('checks a labelled Player ID in a deposit question without treating the amount as payment', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = { version: 1, outcome: 'player_validation_queued' };
    const context = messageContext(
      'Hi Kemerbet agent, I want to deposit 200 ETB.\nMy Player ID: `28418789`',
    );
    await runtime.messageHandler!(context);

    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'player_validation_request_command',
        playerId: '28418789',
      }),
    ]);
    expect(context.replies).toEqual([expect.stringContaining('Checking your Player ID')]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('treats eight digits replying to payment instructions as a Player ID, not a payment', async () => {
    await loadComposition(false, true, true, false, true);
    runtime.actionResult = { version: 1, outcome: 'player_validation_queued' };
    const prompt = buildTelegramCombinedPaymentPrompt({
      playerId: '28379330',
      receivers: [
        {
          providerCode: 'telebirr',
          receiverAccountHolderName: 'Demo Receiver',
          receiverAccountReference: '251900000042',
        },
      ],
    });
    const context = messageContext('12345678');
    await runtime.messageHandler!({
      ...context,
      message: { text: '12345678', reply_to_message: { text: prompt, from: { is_bot: true } } },
    });

    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'player_validation_request_command',
        playerId: '12345678',
      }),
    ]);
  });

  it('does not reinterpret unrelated free text as a Player-ID Find request', async () => {
    await loadComposition(false, true, true);
    await runtime.messageHandler!(messageContext('NOT-A-PLAYER-ID'));
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('accepts only the transaction number after the displayed payment details', async () => {
    await loadComposition(false, true);
    runtime.actionResult = {
      version: 1,
      outcome: 'telebirr_shadow_verification_queued',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'verification_queued',
      verificationMode: 'shadow_no_money',
    };
    const paymentPrompt = buildTelegramTelebirrPaymentPrompt({
      playerId: 'PLAYER-DEMO-42',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountReference: '0000000042',
    });
    const context = messageContext('SYNTB00000001');
    await runtime.messageHandler!({
      ...context,
      message: {
        text: 'SYNTB00000001',
        reply_to_message: { text: paymentPrompt, from: { is_bot: true } },
      },
    });

    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({
        kind: 'deposit_proof_command',
        providerCode: 'telebirr',
        playerId: 'PLAYER-DEMO-42',
        transactionReference: 'SYNTB00000001',
      }),
    ]);
    expect(context.replies[0]).toContain('Test reference received');
    expect(JSON.stringify(context.replies)).not.toMatch(/SYNTB|PLAYER-DEMO|0000000042/);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('keeps an invalid guided reply local and does not disclose it', async () => {
    await loadComposition(false, true);
    const unsafeInput = 'PLAYER DEMO 42';
    const context = messageContext(unsafeInput);
    await runtime.messageHandler!({
      ...context,
      message: {
        text: unsafeInput,
        reply_to_message: {
          text: TELEGRAM_GUIDED_DEPOSIT_PROMPT_TEXT,
          from: { is_bot: true },
        },
      },
    });

    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(context.replies).toHaveLength(1);
    expect(context.replies[0]).toContain('Player ID doesn’t look right');
    expect(context.replies[0]).not.toMatch(/PLAYER-DEMO|PRIVATE-INVALID/);
  });

  it('rejects malformed deposit input without echoing it or falling through to ingress', async () => {
    await loadComposition(false, true);
    const unsafeInput = '/deposit telebirr PLAYER-DEMO-42 INVALID-REFERENCE';
    const context = messageContext(unsafeInput);

    await runtime.messageHandler!(context);

    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(context.replies).toHaveLength(1);
    expect(context.replies[0]).not.toContain(unsafeInput);
  });

  it.each([
    'https://customer-controlled.invalid/receipt/SYNTB00000001?private=do-not-forward',
    'Synthetic Receiver paid ETB 900.00.\nTransaction ID: SYNTB00000001. Fee ETB 5.00.',
  ])(
    'routes a pasted TeleBirr proof into existing protected capture and tracking',
    async (proofText) => {
      await loadComposition(false, true);
      runtime.actionResult = {
        version: 1,
        outcome: 'deposit_proof_received',
        proofToken: 'A'.repeat(22),
        providerCode: 'telebirr',
        providerName: 'TeleBirr',
        proofStatus: 'proof_received',
        financialMode: 'dry_run',
      };
      const context = messageContext(`/deposit telebirr PLAYER-DEMO-42 ${proofText}`);
      await runtime.messageHandler!(context);

      expect(runtime.actionDeliveries).toEqual([
        {
          version: 1,
          kind: 'deposit_proof_command',
          updateId: '123456',
          telegramUserId: '123456789',
          privateChatId: '123456789',
          preferredLocale: 'en',
          providerCode: 'telebirr',
          playerId: 'PLAYER-DEMO-42',
          transactionReference: 'SYNTB00000001',
        },
      ]);
      expect(runtime.ingressDeliveries).toHaveLength(0);
      expect(context.replies[0]).toContain('p1.AAAAAAAAAAAAAAAAAAAAAA');
      expect(context.replies[0]).toContain('No Player credit will be made');
      expect(JSON.stringify(context.replies)).not.toMatch(
        /SYNTB|PLAYER-DEMO|900|5\.00|https:|Synthetic Receiver/,
      );
      expect(JSON.stringify(runtime.actionDeliveries)).not.toContain(proofText);
    },
  );

  it('requires explicit selection for different URL/SMS references without dispatch or disclosure', async () => {
    await loadComposition(false, true);
    const context = messageContext(
      '/deposit telebirr PLAYER-DEMO-42 https://example.invalid/receipt/SYNTB00000001 Transaction ID: SYNTB00000002',
    );
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(context.replies).toEqual([expect.stringContaining('more than one reference')]);
    expect(context.replies[0]).toContain('Send just one.');
    expect(context.replies[0]).not.toMatch(/SYNTB|PLAYER-DEMO|example\.invalid/);
  });

  it('rejects malformed pasted proof locally and does not mistake it for Player-ID registration', async () => {
    await loadComposition(false, true);
    const context = messageContext(
      '/deposit telebirr PLAYER-DEMO-42 Transaction ID: SYNTB00000001. Transaction ID: short.',
    );
    await runtime.messageHandler!(context);
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
    expect(context.replies[0]).toContain('Tap Deposit for payment details.');
    expect(context.replies[0]).not.toMatch(/SYNTB|PLAYER-DEMO/);
  });

  it('does not leak pasted receipt details through transport-failure logs or replies', async () => {
    await loadComposition(false, true);
    runtime.actionError = true;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const context = messageContext(
      '/deposit telebirr PLAYER-DEMO-42 Synthetic Receiver paid ETB 900.00. Transaction ID: SYNTB00000001.',
    );
    try {
      await runtime.messageHandler!(context);
      expect(warning).toHaveBeenCalledOnce();
      expect(JSON.stringify(warning.mock.calls)).not.toMatch(
        /SYNTB|PLAYER-DEMO|Synthetic Receiver|900/,
      );
      expect(JSON.stringify(context.replies)).not.toMatch(
        /SYNTB|PLAYER-DEMO|Synthetic Receiver|900/,
      );
      expect(runtime.ingressDeliveries).toHaveLength(0);
    } finally {
      warning.mockRestore();
    }
  });

  it('delivers a proof receipt button through the real presentation and callback handler', async () => {
    await loadComposition(false, true);
    const proofToken = 'A'.repeat(22);
    runtime.actionResult = {
      version: 1,
      outcome: 'deposit_proof_received',
      proofToken,
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'proof_received',
      financialMode: 'dry_run',
    };
    let keyboard: { buttons: { text: string; callbackData: string }[] } | undefined;
    const context = messageContext('/deposit telebirr PLAYER-DEMO-42 SYNTHETICREF7890');
    await runtime.messageHandler!({
      ...context,
      reply: async (text: string, options?: { reply_markup: typeof keyboard }) => {
        context.replies.push(text);
        keyboard = options?.reply_markup;
      },
    });
    expect(keyboard?.buttons).toEqual([
      { text: 'Check status', callbackData: `dps1.${proofToken}` },
      { text: '💰 Deposit', callbackData: 'gd1.deposit' },
    ]);
    expect(context.replies[0]).toContain(`/deposit_status p1.${proofToken}`);
    runtime.actionResult = { ...(runtime.actionResult as object), outcome: 'deposit_proof_status' };
    const answerCallbackQuery = vi.fn(async () => {});
    const reply = vi.fn(async (_text: string, _options?: unknown) => {});
    await runtime.callbackHandler!({
      ...context,
      update: { update_id: 123457 },
      callbackQuery: { data: keyboard?.buttons[0]?.callbackData },
      answerCallbackQuery,
      reply,
    });
    expect(answerCallbackQuery).toHaveBeenCalledOnce();
    expect(runtime.actionDeliveries[1]).toMatchObject({
      kind: 'deposit_proof_status_command',
      proofToken,
      telegramUserId: '123456789',
      privateChatId: '123456789',
    });
    expect(reply.mock.calls[0]?.[0]).toBe(context.replies[0]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('routes the proof handle and keeps legacy bare-token status intact', async () => {
    await loadComposition(false, true);
    const token = 'A'.repeat(22);
    await runtime.messageHandler!(messageContext(`/deposit_status p1.${token}`));
    await runtime.messageHandler!(messageContext(`/deposit_status ${token}`));
    expect(runtime.actionDeliveries).toEqual([
      expect.objectContaining({ kind: 'deposit_proof_status_command', proofToken: token }),
      expect.objectContaining({ kind: 'deposit_status_command', depositToken: token }),
    ]);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('uses one generic reply for malformed, unavailable and transport-failed proof status', async () => {
    await loadComposition(false, true);
    const malformed = messageContext('/deposit_status p1.private-invalid-input');
    await runtime.messageHandler!(malformed);
    expect(runtime.actionDeliveries).toHaveLength(0);
    const unavailable = messageContext(`/deposit_status p1.${'A'.repeat(22)}`);
    runtime.actionResult = { version: 1, outcome: 'deposit_status_unavailable' };
    await runtime.messageHandler!(unavailable);
    const failed = messageContext(`/deposit_status p1.${'A'.repeat(22)}`);
    runtime.actionError = true;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await runtime.messageHandler!(failed);
    } finally {
      warning.mockRestore();
    }
    expect(malformed.replies).toEqual(unavailable.replies);
    expect(failed.replies).toEqual(unavailable.replies);
    expect(malformed.replies[0]).toContain('Deposit status is unavailable');
    expect(malformed.replies[0]).not.toContain('private-invalid-input');
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });

  it('answers a malformed proof callback without dispatching an action', async () => {
    await loadComposition(false, true);
    const context = messageContext('');
    const answerCallbackQuery = vi.fn(async () => {});
    await runtime.callbackHandler!({
      ...context,
      callbackQuery: { data: 'dps1.private-invalid-input' },
      answerCallbackQuery,
    });
    expect(answerCallbackQuery).toHaveBeenCalledOnce();
    expect(context.replies[0]).toContain('Deposit status is unavailable');
    expect(context.replies[0]).not.toContain('private-invalid-input');
    expect(runtime.actionDeliveries).toHaveLength(0);
  });

  it('/help shows the button-first staging guidance', async () => {
    await loadComposition(false, true);
    const context = messageContext('/help');
    await runtime.messageHandler!(context);
    expect(context.replies[0]).toContain('Tap Deposit for payment details.');
    expect(context.replies[0]).toContain('send your receipt or reference');
    expect(context.replies[0]).toContain('/support');
    expect(runtime.actionDeliveries).toHaveLength(0);
    expect(runtime.ingressDeliveries).toHaveLength(0);
  });
});
