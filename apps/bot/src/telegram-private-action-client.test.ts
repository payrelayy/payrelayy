import type { TelegramPrivateActionEnvelope } from '@fetanagent/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  TelegramPrivateActionDeliveryError,
  deliverTelegramPrivateAction,
  deliverTelegramPrivateActionWithRetry,
} from './telegram-private-action-client.js';
import {
  reduceTelegramDepositProofCommand,
  reduceTelegramDepositProofStatusCallbackAction,
  reduceTelegramDepositStatusCommand,
} from './telegram-private-action.js';
import { presentTelegramPlayerIdFlowResult } from './telegram-player-id-flow.js';

const action: TelegramPrivateActionEnvelope = {
  version: 1,
  kind: 'root_menu',
  updateId: '10',
  telegramUserId: '20',
  privateChatId: '20',
  preferredLocale: 'en',
};
const config = {
  baseUrl: 'http://api:3000/',
  transportHmacSecret: 'a'.repeat(64),
};

describe('Telegram private-action bot client', () => {
  it('accepts only bounded 1win provisional-account outcomes and ordered ready methods', async () => {
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction({ ...action, kind: 'onewin_menu_command' }, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    const menu = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: '123456789',
      availableProviderCodes: ['telebirr', 'cbe_birr', 'cbe_bank'],
    };
    await expect(deliver(menu)).resolves.toEqual(menu);
    await expect(
      deliver({ version: 1, outcome: 'onewin_user_id_confirmation_needed', purpose: 'selection' }),
    ).resolves.toMatchObject({ purpose: 'selection' });
    await expect(
      deliver({
        version: 1,
        outcome: 'onewin_user_id_received',
        purpose: 'correction',
        userId: '765432109',
        availableProviderCodes: [],
      }),
    ).resolves.toMatchObject({ userId: '765432109' });
    for (const invalid of [
      { ...menu, selectedUserId: '001234' },
      { ...menu, availableProviderCodes: ['cbe_bank', 'telebirr'] },
      { ...menu, availableProviderCodes: ['telebirr', 'telebirr'] },
      { ...menu, availableProviderCodes: ['1win'] },
      { ...menu, selectedUserId: null },
      { ...menu, extra: 'unexpected' },
      {
        version: 1,
        outcome: 'onewin_user_id_received',
        purpose: 'correction',
        userId: '765432109',
        availableProviderCodes: ['telebirr'],
      },
      { ...menu, selectedUserId: '0' },
      { ...menu, selectedUserId: '1234567890123456' },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts only the exact read-only 1win capture probe result', async () => {
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction({ ...action, kind: 'onewin_capture_probe_command' }, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(
      deliver({ version: 1, outcome: 'onewin_capture_probe', active: true }),
    ).resolves.toEqual({ version: 1, outcome: 'onewin_capture_probe', active: true });
    await expect(
      deliver({ version: 1, outcome: 'onewin_capture_probe', active: false }),
    ).resolves.toEqual({ version: 1, outcome: 'onewin_capture_probe', active: false });
    for (const invalid of [
      { version: 1, outcome: 'onewin_capture_probe', active: 'true' },
      { version: 1, outcome: 'onewin_capture_probe', active: true, extra: 1 },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts only the exact read-only 1win payment-session probe result', async () => {
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction(
        { ...action, kind: 'onewin_payment_session_probe_command' },
        config,
        { fetch: async () => ({ status: 200, json: async () => result }) },
      );
    for (const active of [true, false])
      await expect(
        deliver({ version: 1, outcome: 'onewin_payment_session_probe', active }),
      ).resolves.toEqual({ version: 1, outcome: 'onewin_payment_session_probe', active });
    for (const invalid of [
      { version: 1, outcome: 'onewin_payment_session_probe', active: 'true' },
      { version: 1, outcome: 'onewin_payment_session_probe', active: true, extra: 1 },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('binds explicit platform transitions to their exact signed actions', async () => {
    const deliver = (kind: TelegramPrivateActionEnvelope['kind'], result: unknown) =>
      deliverTelegramPrivateAction({ ...action, kind } as TelegramPrivateActionEnvelope, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    const mode = { version: 1, outcome: 'deposit_platform_mode', platformCode: 'onewin' };
    const selected = {
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'cancelled',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    };
    const menu = {
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: '12345678',
      availableProviderCodes: ['telebirr'],
    };
    await expect(deliver('deposit_platform_mode_probe_command', mode)).resolves.toEqual(mode);
    await expect(deliver('kemerbet_platform_select_command', selected)).resolves.toEqual(selected);
    const selectedWithPendingOnewin = {
      ...selected,
      state: 'selected_with_pending_onewin',
    };
    await expect(
      deliver('kemerbet_platform_select_command', selectedWithPendingOnewin),
    ).resolves.toEqual(selectedWithPendingOnewin);
    await expect(deliver('onewin_platform_select_command', menu)).resolves.toEqual(menu);
    for (const invalid of [
      { ...mode, platformCode: 'other' },
      { ...mode, extra: true },
    ])
      await expect(deliver('deposit_platform_mode_probe_command', invalid)).rejects.toBeInstanceOf(
        TelegramPrivateActionDeliveryError,
      );
    for (const invalid of [
      { ...selected, state: 'blocked_payment_session' },
      { ...selected, alreadyProcessed: 'false' },
      { ...selected, extra: true },
      { ...selectedWithPendingOnewin, platformCode: 'onewin' },
    ])
      await expect(deliver('kemerbet_platform_select_command', invalid)).rejects.toBeInstanceOf(
        TelegramPrivateActionDeliveryError,
      );
    await expect(deliver('onewin_platform_select_command', mode)).rejects.toBeInstanceOf(
      TelegramPrivateActionDeliveryError,
    );
    await expect(deliver('root_menu', menu)).rejects.toBeInstanceOf(
      TelegramPrivateActionDeliveryError,
    );
  });
  it('accepts only a strictly bounded 1win payment-session descriptor for its own action', async () => {
    const descriptor = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'active',
      platformCode: 'onewin',
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_bank',
      paymentDeadline: '2027-01-02T12:00:00.000Z',
    };
    const none = {
      ...descriptor,
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    };
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction(
        { ...action, kind: 'onewin_payment_session_descriptor_command' },
        config,
        { fetch: async () => ({ status: 200, json: async () => result }) },
      );
    await expect(deliver(none)).resolves.toEqual(none);
    for (const status of ['active', 'proof_pending', 'expired_review', 'correction_pending'])
      await expect(deliver({ ...descriptor, status })).resolves.toMatchObject({ status });
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => descriptor }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    for (const invalid of [
      { ...descriptor, extra: true },
      { ...descriptor, status: 'unrecognized' },
      { ...descriptor, platformCode: 'kemerbet' },
      { ...descriptor, sessionToken: null },
      { ...descriptor, sessionToken: 'short' },
      { ...descriptor, providerCode: '1win' },
      { ...descriptor, paymentDeadline: '2027-02-30T12:00:00.000Z' },
      { ...descriptor, paymentDeadline: '2027-01-02T12:00:00Z' },
      { ...none, sessionToken: 'A'.repeat(22) },
      { ...none, providerCode: 'telebirr' },
      { ...none, paymentDeadline: descriptor.paymentDeadline },
      { ...none, platformCode: 'other' },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts a combined request only on its own action with frozen ordered receivers', async () => {
    const requestToken = 'A'.repeat(22);
    const destination = {
      version: 1,
      outcome: 'onewin_combined_destination',
      requestToken,
      selectedUserId: '123456789',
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
      paymentDeadline: '2027-01-02T12:00:00.000Z',
      acceptsPayments: true,
    };
    const deliver = (kind: TelegramPrivateActionEnvelope['kind'], result: unknown) =>
      deliverTelegramPrivateAction({ ...action, kind } as TelegramPrivateActionEnvelope, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(deliver('onewin_combined_start_command', destination)).resolves.toEqual(
      destination,
    );
    await expect(deliver('onewin_menu_command', destination)).rejects.toBeInstanceOf(
      TelegramPrivateActionDeliveryError,
    );
    await expect(
      deliver('onewin_combined_start_command', {
        ...destination,
        receivers: [...destination.receivers].reverse(),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    const descriptor = {
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_active',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken,
      paymentDeadline: destination.paymentDeadline,
    };
    await expect(deliver('onewin_payment_session_descriptor_command', descriptor)).resolves.toEqual(
      descriptor,
    );
    await expect(
      deliver('onewin_payment_session_descriptor_command', {
        ...descriptor,
        providerCode: 'telebirr',
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts only a bounded server-admitted 1win payment destination', async () => {
    const destination = {
      version: 1,
      outcome: 'onewin_payment_destination',
      sessionToken: 'A'.repeat(22),
      selectedUserId: '123456789',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      receiverAccountHolderName: 'Official Receiver',
      receiverAccountReference: '1234567890123',
      receiverAccountMasked: '***0123',
      minimumAmountMinor: '10000',
      maximumAmountMinor: '2500000',
      paymentDeadline: '2027-01-02T12:00:00.000Z',
      acceptsPayments: true,
    };
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction(
        { ...action, kind: 'onewin_payment_method_command', providerCode: 'cbe_bank' },
        config,
        { fetch: async () => ({ status: 200, json: async () => result }) },
      );
    await expect(deliver(destination)).resolves.toEqual(destination);
    await expect(
      deliverTelegramPrivateAction(
        { ...action, kind: 'onewin_payment_method_command', providerCode: 'telebirr' },
        config,
        { fetch: async () => ({ status: 200, json: async () => destination }) },
      ),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => destination }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    for (const invalid of [
      { ...destination, extra: true },
      { ...destination, providerName: 'CBE Birr' },
      { ...destination, selectedUserId: '0' },
      { ...destination, sessionToken: 'bad' },
      { ...destination, receiverAccountMasked: '***9999' },
      { ...destination, minimumAmountMinor: '1' },
      { ...destination, paymentDeadline: 'tomorrow' },
      { ...destination, acceptsPayments: false },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts only proof results bound to the 1win action and method', async () => {
    const referenceAction = {
      ...action,
      kind: 'onewin_payment_reference_command' as const,
      sessionToken: 'A'.repeat(22),
      providerCode: 'telebirr' as const,
      proofKind: 'text' as const,
      transactionReference: 'AB12CD3456',
    };
    const bankV2Action = {
      ...action,
      kind: 'onewin_cbe_bank_v2_command' as const,
      sessionToken: 'A'.repeat(22),
      proofKind: 'v2_link' as const,
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-abcdefghijklmnopqrst',
    };
    const mediaReferenceAction = {
      version: 1 as const,
      kind: 'onewin_media_reference_candidate' as const,
      updateId: '10',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      transactionReference: 'AB12CD3456',
    };
    const mediaV2Action = {
      version: 1 as const,
      kind: 'onewin_media_cbe_bank_v2_candidate' as const,
      updateId: mediaReferenceAction.updateId,
      leaseToken: mediaReferenceAction.leaseToken,
      receiptUrl: bankV2Action.receiptUrl,
    };
    const received = {
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'telebirr',
      status: 'pending_source',
      duplicateState: 'none',
    };
    const deliver = (proofAction: TelegramPrivateActionEnvelope, result: unknown) =>
      deliverTelegramPrivateAction(proofAction, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(deliver(referenceAction, received)).resolves.toEqual(received);
    await expect(
      deliver(referenceAction, {
        ...received,
        status: 'duplicate_review',
        duplicateState: 'candidate_conflict',
        requestReplayed: false,
      }),
    ).resolves.toMatchObject({ status: 'duplicate_review', requestReplayed: false });
    await expect(deliver(mediaReferenceAction, received)).resolves.toEqual(received);
    await expect(
      deliver(referenceAction, { ...received, status: 'review_pending' }),
    ).resolves.toMatchObject({ status: 'review_pending' });
    await expect(
      deliver(referenceAction, { ...received, status: 'source_unavailable' }),
    ).resolves.toMatchObject({ status: 'source_unavailable' });
    await expect(
      deliver(referenceAction, { ...received, status: 'duplicate_payment' }),
    ).resolves.toMatchObject({ status: 'duplicate_payment' });
    await expect(
      deliver(referenceAction, {
        ...received,
        status: 'duplicate_payment',
        duplicateState: 'candidate_conflict',
      }),
    ).resolves.toMatchObject({ status: 'duplicate_payment' });
    await expect(
      deliver(referenceAction, {
        ...received,
        status: 'duplicate_review',
        duplicateState: 'already_claimed',
      }),
    ).resolves.toMatchObject({ status: 'duplicate_review' });
    await expect(
      deliver(bankV2Action, {
        ...received,
        providerCode: 'cbe_bank',
        status: 'duplicate_review',
        duplicateState: 'candidate_conflict',
      }),
    ).resolves.toMatchObject({ providerCode: 'cbe_bank' });
    await expect(
      deliver(bankV2Action, {
        ...received,
        providerCode: 'cbe_bank',
        status: 'source_unavailable',
      }),
    ).resolves.toMatchObject({ status: 'source_unavailable' });
    await expect(
      deliver(bankV2Action, { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' }),
    ).resolves.toMatchObject({ outcome: 'onewin_cbe_bank_v2_reference_needed' });
    await expect(
      deliver(mediaV2Action, { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' }),
    ).resolves.toMatchObject({ outcome: 'onewin_cbe_bank_v2_reference_needed' });
    await expect(
      deliver(referenceAction, { version: 1, outcome: 'onewin_payment_proof_invalid' }),
    ).resolves.toMatchObject({ outcome: 'onewin_payment_proof_invalid' });
    for (const [proofAction, invalid] of [
      [referenceAction, { ...received, providerCode: 'cbe_birr' }],
      [referenceAction, { ...received, status: 'duplicate_review' }],
      [
        referenceAction,
        { ...received, status: 'source_unavailable', duplicateState: 'already_claimed' },
      ],
      [
        referenceAction,
        { ...received, status: 'pending_source', duplicateState: 'already_claimed' },
      ],
      [referenceAction, { ...received, extra: true }],
      [action, received],
      [mediaV2Action, received],
      [referenceAction, { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' }],
      [action, { version: 1, outcome: 'onewin_payment_proof_invalid' }],
    ] as const)
      await expect(deliver(proofAction, invalid)).rejects.toBeInstanceOf(
        TelegramPrivateActionDeliveryError,
      );
  });
  it('accepts only exact 1win media enqueue and leased binding results', async () => {
    const enqueue = {
      ...action,
      kind: 'onewin_media_enqueue' as const,
      sessionToken: 'A'.repeat(22),
      providerCode: 'cbe_birr' as const,
      fileId: 'AgAC_safe=',
      fileKind: 'photo' as const,
      fileSize: 1024,
      caption: null,
    };
    const lookup = {
      version: 1 as const,
      kind: 'onewin_media_binding_lookup' as const,
      updateId: '10',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
    };
    const deliver = (mediaAction: TelegramPrivateActionEnvelope, result: unknown) =>
      deliverTelegramPrivateAction(mediaAction, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    const enqueued = {
      version: 1,
      outcome: 'onewin_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    };
    const legacy = {
      version: 1,
      outcome: 'onewin_media_binding',
      providerCode: null,
      sessionToken: null,
    };
    const oneWinBinding = {
      ...legacy,
      providerCode: 'cbe_birr',
      sessionToken: 'A'.repeat(22),
    };
    await expect(deliver(enqueue, enqueued)).resolves.toEqual(enqueued);
    await expect(deliver(lookup, legacy)).resolves.toEqual(legacy);
    await expect(deliver(lookup, oneWinBinding)).resolves.toEqual(oneWinBinding);
    for (const [mediaAction, invalid] of [
      [enqueue, { ...enqueued, extra: true }],
      [lookup, enqueued],
      [enqueue, oneWinBinding],
      [lookup, { ...oneWinBinding, sessionToken: 'short' }],
      [lookup, { ...oneWinBinding, providerCode: null }],
      [lookup, { ...legacy, sessionToken: 'A'.repeat(22) }],
      [lookup, { ...oneWinBinding, extra: true }],
    ] as const)
      await expect(deliver(mediaAction, invalid)).rejects.toBeInstanceOf(
        TelegramPrivateActionDeliveryError,
      );
  });
  it('accepts only a 1win-bound delivery from the dedicated media claim', async () => {
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_media_claim' };
    const delivery = {
      version: 1,
      outcome: 'onewin_media_delivery',
      updateId: '123',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '456',
      fileId: 'AgAC_safe=',
      fileKind: 'pdf',
      fileSize: 1024,
      caption: null,
      providerCode: 'cbe_bank',
      sessionToken: 'A'.repeat(22),
    };
    const deliver = (mediaAction: TelegramPrivateActionEnvelope, result: unknown) =>
      deliverTelegramPrivateAction(mediaAction, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(deliver(claim, delivery)).resolves.toEqual(delivery);
    await expect(deliver(claim, { version: 1, outcome: 'onewin_media_none' })).resolves.toEqual({
      version: 1,
      outcome: 'onewin_media_none',
    });
    for (const [mediaAction, invalid] of [
      [claim, { ...delivery, selectedPlayerId: 'PLAYER-1' }],
      [claim, { ...delivery, sessionToken: null }],
      [claim, { ...delivery, providerCode: 'kemerbet' }],
      [claim, { ...delivery, caption: 'bad\u0000caption' }],
      [claim, { ...delivery, fileSize: 5 * 1024 * 1024 + 1 }],
      [claim, { ...delivery, extra: true }],
      [action, delivery],
      [action, { version: 1, outcome: 'onewin_media_none' }],
    ] as const)
      await expect(deliver(mediaAction, invalid)).rejects.toBeInstanceOf(
        TelegramPrivateActionDeliveryError,
      );
  });
  it('allows bounded bank-link lookup and database capture time without changing other action deadlines', async () => {
    const actualTimeout = AbortSignal.timeout;
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((milliseconds) => actualTimeout(milliseconds));
    const fetch = async () => ({
      status: 200,
      json: async () => ({ version: 1, outcome: 'deposit_unavailable' }),
    });
    try {
      await deliverTelegramPrivateAction(
        {
          ...action,
          kind: 'cbe_bank_v2_proof_command',
          receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
        },
        config,
        { fetch },
      );
      await deliverTelegramPrivateAction(action, config, { fetch });
      expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([12_000, 5_000]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('accepts only bounded durable media deliveries', async () => {
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_media_claim' };
    const delivery = {
      version: 1,
      outcome: 'deposit_media_delivery',
      updateId: '123',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '456',
      fileId: 'AgAC_safe=',
      fileKind: 'pdf',
      fileSize: 1024,
      caption: null,
      selectedPlayerId: 'PLAYER-1',
    };
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(deliver(delivery)).resolves.toEqual(delivery);
    for (const invalid of [
      { ...delivery, fileId: 'invalid\nfile-id' },
      { ...delivery, fileSize: 5 * 1024 * 1024 + 1 },
      { ...delivery, selectedPlayerId: 'two players' },
      { ...delivery, bytes: 'untrusted attachment' },
    ])
      await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('requires referral availability in the overview and accepts a paused payout', async () => {
    const overview = {
      version: 1,
      outcome: 'referral_overview',
      enabled: false,
      code: 'a'.repeat(32),
      rewardMinor: '1000',
      minimumFirstDepositMinor: '2500',
      minimumPayoutMinor: '2500',
      invitedCount: 0,
      qualifiedCount: 0,
      earnedMinor: '0',
      availableMinor: '0',
      pendingMinor: '0',
      pendingPlayerId: null,
      latestPayoutStatus: null,
    };
    const deliver = (result: unknown) =>
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      });
    await expect(deliver(overview)).resolves.toEqual(overview);
    const { enabled: _enabled, ...invalid } = overview;
    await expect(deliver(invalid)).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    await expect(
      deliver({ version: 1, outcome: 'referral_payout_preview', status: 'paused' }),
    ).resolves.toMatchObject({ status: 'paused' });
    await expect(
      deliver({ version: 1, outcome: 'referral_payout_request', status: 'paused' }),
    ).resolves.toMatchObject({ status: 'paused' });
  });
  it('accepts only bounded screenshot correction indexes', async () => {
    const probe: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'receiver_sms_screenshot_reference_probe',
      providerCode: 'telebirr',
      transactionReference: 'DK0S123456',
    };
    for (const correctionIndex of [null, 1, 15]) {
      await expect(
        deliverTelegramPrivateAction(probe, config, {
          fetch: async () => ({
            status: 200,
            json: async () => ({
              version: 1,
              outcome: 'receiver_sms_screenshot_reference_probe',
              correctionIndex,
            }),
          }),
        }),
      ).resolves.toMatchObject({ correctionIndex });
    }
    await expect(
      deliverTelegramPrivateAction(probe, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({
            version: 1,
            outcome: 'receiver_sms_screenshot_reference_probe',
            correctionIndex: 16,
          }),
        }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });
  it('accepts only ordered, internally consistent combined receiver details', async () => {
    const receiver = (providerCode: 'telebirr' | 'cbe_birr', receiverAccountReference: string) => ({
      providerCode,
      providerName: providerCode === 'telebirr' ? 'TeleBirr' : 'CBE Birr',
      receiverAccountHolderName: providerCode === 'telebirr' ? 'Tele Owner' : 'CBE Owner',
      receiverAccountReference,
      receiverAccountMasked: `***${receiverAccountReference.slice(-4)}`,
    });
    const telebirr = receiver('telebirr', '0000000042');
    const cbe = receiver('cbe_birr', '0000000043');
    const destination = {
      version: 1,
      outcome: 'combined_deposit_destination',
      selectedPlayerId: 'PLAYER-DEMO-42',
      acceptsPayments: true,
      receivers: [telebirr, cbe],
    };
    for (const receivers of [[telebirr, cbe], [telebirr], [cbe]]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => ({ ...destination, receivers }) }),
        }),
      ).resolves.toEqual({ ...destination, receivers });
    }
    for (const receivers of [
      [],
      [cbe, telebirr],
      [telebirr, telebirr],
      [{ ...telebirr, receiverAccountMasked: '***9999' }],
      [{ ...cbe, providerName: 'TeleBirr' }],
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => ({ ...destination, receivers }) }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    }
  });

  it('accepts only the non-payable CBE Birr staging instruction preview', async () => {
    const preview = {
      version: 1,
      outcome: 'cbe_birr_dry_run_instruction_preview',
      instructionToken: 'AAAAAAAAAAAAAAAAAAAAAA',
      expiresAt: '2026-10-18T01:00:00.000Z',
      acceptsPayments: false,
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => preview }),
      }),
    ).resolves.toEqual(preview);
    for (const invalid of [
      { ...preview, acceptsPayments: true },
      { ...preview, receiverAccountReference: '0000000042' },
      { ...preview, instructionToken: 'invalid' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only a bounded selected Player in private menu and receiver results', async () => {
    const callbackData = 'prc1.AAAAAAAAAAAAAAAAAAAAAA._____________________w';
    const menu = { version: 1, outcome: 'menu', callbackData, selectedPlayerId: 'PLAYER-DEMO-42' };
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => menu }),
      }),
    ).resolves.toEqual(menu);
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...menu, selectedPlayerId: 'BAD PLAYER' }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({
            ...menu,
            selectedPlayerId: 'PLAYER-DEMO-42',
            receiverAccountReference: '0000000042',
          }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });
  it('signs the exact serialized bytes and accepts only a strict safe result', async () => {
    let captured: RequestInit | undefined;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        now: () => new Date('2026-08-11T12:00:00.000Z'),
        nonce: () => 'n'.repeat(32),
        fetch: async (_input, init) => {
          captured = init;
          return {
            status: 200,
            json: async () => ({ version: 1, outcome: 'player_id_pending' }),
          };
        },
      }),
    ).resolves.toEqual({ version: 1, outcome: 'player_id_pending' });
    expect(Buffer.from(captured?.body as Uint8Array).toString('utf8')).toBe(JSON.stringify(action));
    expect(captured?.headers).toMatchObject({
      'content-type': 'application/vnd.fetanagent.telegram-private-action+json',
      'x-fetanagent-action-nonce': 'n'.repeat(32),
    });
    expect(JSON.stringify(captured?.headers)).not.toContain(config.transportHmacSecret);
  });

  it('uses two fresh nonces at most for retryable failures', async () => {
    const nonces = ['a'.repeat(32), 'b'.repeat(32)];
    const deliveredNonces: string[] = [];
    let attempts = 0;
    await expect(
      deliverTelegramPrivateActionWithRetry(action, config, {
        nonce: () => nonces[attempts] ?? 'c'.repeat(32),
        fetch: async (_input, init) => {
          const headers = init?.headers as Record<string, string>;
          deliveredNonces.push(headers['x-fetanagent-action-nonce'] ?? '');
          attempts += 1;
          return attempts === 1
            ? { status: 503, json: async () => ({}) }
            : { status: 200, json: async () => ({ version: 1, outcome: 'menu_required' }) };
        },
      }),
    ).resolves.toEqual({ version: 1, outcome: 'menu_required' });
    expect(deliveredNonces).toEqual(nonces);
  });

  it('accepts the bounded already-registered Player ID result', async () => {
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ version: 1, outcome: 'player_id_exists' }),
        }),
      }),
    ).resolves.toEqual({ version: 1, outcome: 'player_id_exists' });
  });

  it('accepts only the minimal queued Player validation result', async () => {
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ version: 1, outcome: 'player_validation_queued' }),
        }),
      }),
    ).resolves.toEqual({ version: 1, outcome: 'player_validation_queued' });
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({
            version: 1,
            outcome: 'player_validation_queued',
            playerId: 'PLAYER-DEMO-42',
          }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });

  it('accepts only a bounded bot-only Player validation delivery', async () => {
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'player_validation_outcome_claim',
    };
    const delivery = {
      version: 1,
      outcome: 'player_validation_outcome_delivery',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      outcomeCode: 'selected',
    } as const;
    for (const response of [
      { version: 1, outcome: 'player_validation_outcome_none' },
      delivery,
      { ...delivery, outcomeCode: 'review_required' },
      { version: 1, outcome: 'player_validation_outcome_completed', accepted: true },
    ]) {
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => response }),
        }),
      ).resolves.toEqual(response);
    }
    for (const invalid of [
      { ...delivery, outcomeCode: 'approved_without_find' },
      { ...delivery, privateChatId: '0' },
      { ...delivery, playerId: '28379330' },
      { ...delivery, notificationId: 'not-a-uuid' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    }
  });

  it('accepts bounded referral notifications and rejects invented balances or outcomes', async () => {
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'referral_notification_claim',
    };
    const delivery = {
      version: 1,
      outcome: 'referral_notification_delivery',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      outcomeCode: 'earned',
      amountMinor: '1000',
      availableMinor: '2500',
      canRequestCredit: true,
    } as const;
    for (const value of [
      { version: 1, outcome: 'referral_notification_none' },
      delivery,
      { ...delivery, outcomeCode: 'credited', canRequestCredit: false },
      { version: 1, outcome: 'referral_notification_completed', accepted: true },
    ])
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => value }),
        }),
      ).resolves.toEqual(value);
    for (const value of [
      { ...delivery, outcomeCode: 'approved' },
      { ...delivery, availableMinor: '-1' },
      { ...delivery, canRequestCredit: 'yes' },
      { ...delivery, privateChatId: '0' },
      { ...delivery, invitedUserId: '123' },
    ])
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => value }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });

  it('accepts exact one-hour instruction record and expiry responses', async () => {
    const recordAction: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'payment_instruction_record',
      updateId: '10',
      privateChatId: '20',
      telegramMessageId: 42,
    };
    const claimAction: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'payment_instruction_expiry_claim',
    };
    const delivery = {
      version: 1,
      outcome: 'payment_instruction_expiry_delivery',
      instructionEventId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      telegramMessageId: 42,
      suppressMenu: false,
    } as const;
    const completeAction: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'payment_instruction_expiry_complete',
      instructionEventId: delivery.instructionEventId,
      leaseToken: delivery.leaseToken,
      expiryResult: 'complete',
    };

    for (const [request, response] of [
      [recordAction, { version: 1, outcome: 'payment_instruction_recorded', accepted: true }],
      [recordAction, { version: 1, outcome: 'payment_instruction_recorded', accepted: false }],
      [claimAction, { version: 1, outcome: 'payment_instruction_expiry_none' }],
      [claimAction, delivery],
      [
        completeAction,
        { version: 1, outcome: 'payment_instruction_expiry_completed', accepted: true },
      ],
    ] as const) {
      await expect(
        deliverTelegramPrivateAction(request, config, {
          fetch: async () => ({ status: 200, json: async () => response }),
        }),
      ).resolves.toEqual(response);
    }

    for (const invalid of [
      { ...delivery, instructionEventId: 'not-a-uuid' },
      { ...delivery, privateChatId: '0' },
      { ...delivery, telegramMessageId: 0 },
      { ...delivery, suppressMenu: 'false' },
      { ...delivery, receiverAccountReference: 'must-not-leak' },
      { version: 1, outcome: 'payment_instruction_recorded', accepted: true, extra: 1 },
    ]) {
      await expect(
        deliverTelegramPrivateAction(claimAction, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    }
  });

  it('accepts only an amount-free, masked verified-waiting notification', async () => {
    const waiting = {
      version: 1,
      outcome: 'deposit_outcome_delivery',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      outcomeCode: 'verified_waiting',
      amountMinor: null,
      referenceMasked: '***1A2B',
    } as const;
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({ status: 200, json: async () => waiting }),
      }),
    ).resolves.toEqual(waiting);
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...waiting, outcomeCode: 'checking' }),
        }),
      }),
    ).resolves.toEqual({ ...waiting, outcomeCode: 'checking' });
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...waiting, outcomeCode: 'already_used' }),
        }),
      }),
    ).resolves.toEqual({ ...waiting, outcomeCode: 'already_used' });
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...waiting, outcomeCode: 'wrong_receiver' }),
        }),
      }),
    ).resolves.toEqual({ ...waiting, outcomeCode: 'wrong_receiver' });
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...waiting, outcomeCode: 'manual_review' }),
        }),
      }),
    ).resolves.toEqual({ ...waiting, outcomeCode: 'manual_review' });
    for (const outcomeCode of [
      'cbe_bank_pdf_alternate',
      'cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable',
      'review_needed',
      'review_correction',
    ] as const) {
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({
            status: 200,
            json: async () => ({ ...waiting, outcomeCode }),
          }),
        }),
      ).resolves.toEqual({ ...waiting, outcomeCode });
    }
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...waiting, amountMinor: '3000' }),
        }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });

  it('accepts only 1win-bound final deliveries from the separate outcome claim', async () => {
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    const delivery = {
      version: 1,
      outcome: 'onewin_outcome_delivery',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      platformCode: 'onewin',
      outcomeCode: 'review_needed',
      amountMinor: null,
      showSupportButton: true,
    } as const;
    for (const response of [
      { version: 1, outcome: 'onewin_outcome_none' },
      delivery,
      { ...delivery, outcomeCode: 'correction_needed' },
      { ...delivery, outcomeCode: 'source_unavailable' },
      { ...delivery, outcomeCode: 'sms_source_unavailable' },
      { ...delivery, outcomeCode: 'bank_settlement_unavailable' },
      { ...delivery, outcomeCode: 'duplicate_payment' },
      { ...delivery, outcomeCode: 'rejected' },
      {
        ...delivery,
        outcomeCode: 'credited',
        amountMinor: '2500000',
        showSupportButton: false,
      },
      {
        ...delivery,
        outcomeCode: 'credited',
        amountMinor: '2500001',
        showSupportButton: false,
      },
      {
        ...delivery,
        outcomeCode: 'credited',
        amountMinor: '9999',
        showSupportButton: false,
      },
    ])
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => response }),
        }),
      ).resolves.toEqual(response);
    for (const invalid of [
      { ...delivery, platformCode: 'kemerbet' },
      { ...delivery, amountMinor: '10000' },
      { ...delivery, showSupportButton: false },
      { ...delivery, outcomeCode: 'correction_needed', amountMinor: '10000' },
      { ...delivery, outcomeCode: 'correction_needed', showSupportButton: false },
      { ...delivery, outcomeCode: 'source_unavailable', amountMinor: '10000' },
      { ...delivery, outcomeCode: 'sms_source_unavailable', showSupportButton: false },
      { ...delivery, outcomeCode: 'bank_settlement_unavailable', showSupportButton: false },
      { ...delivery, outcomeCode: 'duplicate_payment', amountMinor: '10000' },
      { ...delivery, outcomeCode: 'rejected', showSupportButton: false },
      { ...delivery, privateChatId: '0' },
      { ...delivery, receiptReference: 'must-not-leak' },
      {
        ...delivery,
        outcomeCode: 'credited',
        amountMinor: '9223372036854775808',
        showSupportButton: false,
      },
    ])
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    await expect(
      deliverTelegramPrivateAction({ version: 1, kind: 'deposit_outcome_claim' }, config, {
        fetch: async () => ({ status: 200, json: async () => delivery }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);

    const complete: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'onewin_outcome_complete',
      notificationId: delivery.notificationId,
      leaseToken: delivery.leaseToken,
      deliveryResult: 'sent',
      telegramMessageId: 42,
    };
    const acknowledged = { version: 1, outcome: 'onewin_outcome_completed', accepted: true };
    await expect(
      deliverTelegramPrivateAction(complete, config, {
        fetch: async () => ({ status: 200, json: async () => acknowledged }),
      }),
    ).resolves.toEqual(acknowledged);
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({ status: 200, json: async () => acknowledged }),
      }),
    ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
  });

  it('accepts a bounded bot-owned temporary deletion lease and rejects extra data', async () => {
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'deposit_temporary_cleanup_claim',
    };
    const delivery = {
      version: 1,
      outcome: 'deposit_temporary_cleanup_delivery',
      updateId: '123',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      telegramMessageId: 42,
    };
    await expect(
      deliverTelegramPrivateAction(claim, config, {
        fetch: async () => ({ status: 200, json: async () => delivery }),
      }),
    ).resolves.toEqual(delivery);
    for (const invalid of [
      { ...delivery, privateChatId: '0' },
      { ...delivery, telegramMessageId: 0 },
      { ...delivery, paymentReference: 'must-not-leak' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(claim, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toBeInstanceOf(TelegramPrivateActionDeliveryError);
    }
  });

  it('accepts only exact, internally consistent TeleBirr receiver projections', async () => {
    const preview = {
      version: 1,
      outcome: 'telebirr_deposit_preview',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountMasked: '***0042',
      acceptsPayments: false,
    } as const;
    const destination = {
      ...preview,
      outcome: 'telebirr_deposit_destination',
      receiverAccountReference: '0000000042',
      acceptsPayments: true,
    } as const;
    const review = {
      ...preview,
      outcome: 'telebirr_deposit_destination_review',
      receiverAccountReference: '0000000042',
      amountMinor: '2500',
      currencyCode: 'ETB',
    } as const;

    for (const result of [preview, destination, review]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => result }),
        }),
      ).resolves.toEqual(result);
    }

    for (const invalid of [
      { ...preview, receiverAccountReference: '0000000042' },
      { ...preview, acceptsPayments: true },
      { ...destination, receiverAccountMasked: '***0000' },
      { ...destination, receiverAccountReference: '09123 47494' },
      { ...destination, acceptsPayments: false },
      { ...destination, databaseReceiverId: 'private' },
      { ...review, receiverAccountMasked: '***0000' },
      { ...review, amountMinor: '5000' },
      { ...review, currencyCode: 'USD' },
      { ...review, acceptsPayments: true },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => invalid }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only the bounded customer projection on deposit instructions', async () => {
    const safeResult = {
      version: 1,
      outcome: 'deposit_instructions',
      depositToken: 'A'.repeat(22),
      amountMinor: '2500',
      currencyCode: 'ETB',
      providerName: 'CBE Birr',
      receiverAccountHolderName: 'FetanAgent staging',
      receiverAccountMasked: '****1234',
      customerInstruction: 'Simulation only.',
      paymentDeadline: '2026-08-12T13:00:00.000Z',
      depositStatus: { label: 'Preparing deposit', tone: 'working' },
      financialMode: 'live',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => safeResult }),
      }),
    ).resolves.toEqual(safeResult);

    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({
            ...safeResult,
            depositStatus: {
              label: 'Preparing deposit',
              tone: 'working',
              executionAttemptId: 'not-customer-safe',
            },
          }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });

  it('rejects malformed success bodies and never retries a 4xx response', async () => {
    let attempts = 0;
    await expect(
      deliverTelegramPrivateActionWithRetry(action, config, {
        fetch: async () => {
          attempts += 1;
          return { status: 401, json: async () => ({ sensitive: 'detail' }) };
        },
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    expect(attempts).toBe(1);
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ version: 1, outcome: 'menu', callbackData: 'raw-player-id' }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });

  it('accepts only exact customer-safe reference and status results', async () => {
    const referenceResult = {
      version: 1,
      outcome: 'deposit_reference_received',
      depositStatus: { label: 'Checking payment', tone: 'working' },
      financialMode: 'live',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => referenceResult }),
      }),
    ).resolves.toEqual(referenceResult);

    const statusResult = {
      version: 1,
      outcome: 'deposit_status',
      amountMinor: '2500',
      currencyCode: 'ETB',
      depositStatus: { label: 'Completed', tone: 'success' },
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => statusResult }),
      }),
    ).resolves.toEqual(statusResult);
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...statusResult, executionAttemptId: 'private' }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });

  it.each(['deposit_proof_received', 'deposit_proof_status'] as const)(
    'accepts only the exact amount-free dry-run %s projection',
    async (outcome) => {
      const proofResult = {
        version: 1,
        outcome,
        proofToken: `${'B'.repeat(21)}A`,
        providerCode: 'telebirr',
        providerName: 'TeleBirr',
        proofStatus: 'proof_received',
        financialMode: 'dry_run',
      } as const;
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => proofResult }),
        }),
      ).resolves.toEqual(proofResult);

      for (const unsafeResult of [
        { ...proofResult, providerName: 'CBE Birr' },
        { ...proofResult, providerCode: 'unknown' },
        { ...proofResult, proofToken: 'B'.repeat(22) },
        { ...proofResult, proofToken: `p1.${'A'.repeat(22)}` },
        { ...proofResult, proofToken: `${'A'.repeat(22)}\n` },
        { ...proofResult, proofStatus: 'completed' },
        { ...proofResult, financialMode: 'live' },
        { ...proofResult, amountMinor: '2500' },
        { ...proofResult, transactionReference: 'SYNTHETICREF7890' },
        { ...proofResult, playerId: 'PLAYER-DEMO-42' },
        { ...proofResult, proofToken: undefined },
      ]) {
        await expect(
          deliverTelegramPrivateAction(action, config, {
            fetch: async () => ({ status: 200, json: async () => unsafeResult }),
          }),
        ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
      }
    },
  );

  it('accepts only the fully redacted no-money TeleBirr shadow-queue projection', async () => {
    const queuedResult = {
      version: 1,
      outcome: 'telebirr_shadow_verification_queued',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'verification_queued',
      verificationMode: 'shadow_no_money',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => queuedResult }),
      }),
    ).resolves.toEqual(queuedResult);

    for (const unsafeResult of [
      { ...queuedResult, providerCode: 'cbe_birr' },
      { ...queuedResult, proofStatus: 'verified' },
      { ...queuedResult, verificationMode: 'live' },
      { ...queuedResult, proofToken: 'A'.repeat(22) },
      { ...queuedResult, shadowProofRequestId: 'private' },
      { ...queuedResult, playerId: 'PLAYER-DEMO-42' },
      { ...queuedResult, transactionReference: 'SYNTHETICREF7890' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafeResult }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only the fully redacted no-money routine candidate projection', async () => {
    const candidateResult = {
      version: 1,
      outcome: 'telebirr_routine_candidate_recorded_no_money',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'untrusted_received',
      verificationMode: 'not_started_no_money',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => candidateResult }),
      }),
    ).resolves.toEqual(candidateResult);

    for (const unsafeResult of [
      { ...candidateResult, providerCode: 'cbe_birr' },
      { ...candidateResult, proofStatus: 'verified' },
      { ...candidateResult, verificationMode: 'live' },
      { ...candidateResult, proofToken: 'A'.repeat(22) },
      { ...candidateResult, proofRequestId: 'private' },
      { ...candidateResult, playerId: 'PLAYER-DEMO-42' },
      { ...candidateResult, transactionReference: 'FETANTESTREF7890' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafeResult }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only the fully redacted paid-pending routine candidate projection', async () => {
    const candidateResult = {
      version: 1,
      outcome: 'telebirr_routine_candidate_recorded_paid_pending',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'pending_verification',
      verificationMode: 'phone_receipt_pending',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => candidateResult }),
      }),
    ).resolves.toEqual(candidateResult);

    for (const unsafeResult of [
      { ...candidateResult, providerCode: 'cbe_birr' },
      { ...candidateResult, proofStatus: 'verified' },
      { ...candidateResult, verificationMode: 'live' },
      { ...candidateResult, proofRequestId: 'private' },
      { ...candidateResult, playerId: 'PLAYER-DEMO-42' },
      { ...candidateResult, transactionReference: 'AB12CD34EF' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafeResult }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts the bounded SMS duplicate state and rejects private or unknown fields', async () => {
    const result = {
      version: 1,
      outcome: 'receiver_sms_candidate_received',
      providerCode: 'cbe_birr',
      providerName: 'CBE Birr',
      matchStatus: 'already_used',
      duplicateState: 'same_account_pending',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      }),
    ).resolves.toEqual(result);
    for (const unsafe of [
      { ...result, duplicateState: 'credited_and_amount' },
      { ...result, playerId: 'PLAYER-DEMO-42' },
      { ...result, transactionReference: 'AB12CD34EF' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafe }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only the bounded CBE Bank duplicate state', async () => {
    const result = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'already_used',
      duplicateState: 'same_account_pending',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => result }),
      }),
    ).resolves.toEqual(result);
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ ...result, duplicateState: 'owner_review' }),
        }),
      }),
    ).resolves.toMatchObject({ duplicateState: 'owner_review' });
    for (const unsafe of [
      { ...result, duplicateState: 'unknown' },
      { ...result, transactionReference: 'FT26001ABCDE' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafe }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it.each([
    ['pdf_alternate_needed', 'official v2 receipt link'],
    ['v2_alternate_needed', 'transaction ID beginning FT'],
    ['both_sources_unavailable', 'contact support'],
  ] as const)('accepts and presents %s guidance', async (duplicateState, expectedText) => {
    const response = {
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'pending_lookup',
      duplicateState,
    } as const;
    const result = await deliverTelegramPrivateAction(action, config, {
      fetch: async () => ({ status: 200, json: async () => response }),
    });
    expect(result).toEqual(response);
    const presentation = presentTelegramPlayerIdFlowResult(result);
    expect(presentation).toMatchObject({
      kind: duplicateState === 'both_sources_unavailable' ? 'support' : 'message',
      text: expect.stringContaining(expectedText),
    });
    expect(JSON.stringify(presentation)).not.toMatch(/Owner review|already credited|invalid/iu);
  });

  it.each([
    ['cbe_bank', 'CBE Bank', 'cbe_bank_candidate_received'],
    ['telebirr', 'TeleBirr', 'receiver_sms_candidate_received'],
    ['cbe_birr', 'CBE Birr', 'receiver_sms_candidate_received'],
  ] as const)(
    'accepts and presents an already credited %s response from the API',
    async (providerCode, providerName, outcome) => {
      const response = {
        version: 1,
        outcome,
        providerCode,
        providerName,
        matchStatus: 'already_used',
        duplicateState: 'credited',
      } as const;
      const result = await deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => response }),
      });
      expect(result).toEqual(response);
      expect(presentTelegramPlayerIdFlowResult(result)).toMatchObject({
        kind: 'menu',
        menu: {
          text: '❌ This payment was already credited. It can’t be credited again.',
        },
      });
    },
  );

  it('accepts narrow v2 guidance outcomes without leaking receipt tokens', async () => {
    for (const outcome of [
      'cbe_bank_v2_reference_needed',
      'cbe_bank_v2_support_queued',
      'cbe_bank_v2_invalid_receipt',
      'cbe_bank_v2_reference_conflict',
      'cbe_bank_v2_not_completed',
    ] as const) {
      const result = { version: 1, outcome } as const;
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => result }),
        }),
      ).resolves.toEqual(result);
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({
            status: 200,
            json: async () => ({ ...result, receiptUrl: 'https://mbreciept.cbe.com.et/v2-secret' }),
          }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only the narrow same-customer completed-duplicate projection', async () => {
    const duplicateResult = {
      version: 1,
      outcome: 'telebirr_routine_candidate_already_used',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'already_used',
      verificationMode: 'same_customer_completed_ledger',
    } as const;
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({ status: 200, json: async () => duplicateResult }),
      }),
    ).resolves.toEqual(duplicateResult);
    for (const unsafeResult of [
      { ...duplicateResult, providerCode: 'cbe_birr' },
      { ...duplicateResult, proofStatus: 'pending_verification' },
      { ...duplicateResult, verificationMode: 'phone_receipt_pending' },
      { ...duplicateResult, transactionReference: 'AB12CD34EF' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafeResult }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only exact live TeleBirr queue and status projections', async () => {
    const proofToken = `${'B'.repeat(21)}A`;
    const queued = {
      version: 1,
      outcome: 'telebirr_live_verification_queued',
      proofToken,
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      depositStatus: { label: 'Checking payment', tone: 'working' },
      financialMode: 'live',
    } as const;
    const status = {
      version: 1,
      outcome: 'telebirr_live_deposit_status',
      proofToken,
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      amountMinor: null,
      currencyCode: null,
      depositStatus: { label: 'Being checked', tone: 'working' },
      financialMode: 'live',
    } as const;
    for (const result of [queued, status]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => result }),
        }),
      ).resolves.toEqual(result);
    }

    for (const unsafeResult of [
      { ...queued, proofToken: 'B'.repeat(22) },
      { ...queued, financialMode: 'dry_run' },
      { ...queued, transactionReference: 'SYNTHETICREF7890' },
      { ...status, amountMinor: '2500' },
      { ...status, currencyCode: 'ETB' },
      { ...status, amountMinor: '2500', currencyCode: null },
      { ...status, providerCode: 'cbe_birr' },
      { ...status, liveProofId: 'private' },
    ]) {
      await expect(
        deliverTelegramPrivateAction(action, config, {
          fetch: async () => ({ status: 200, json: async () => unsafeResult }),
        }),
      ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
    }
  });

  it('accepts only a generic two-key status-unavailable response', async () => {
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({ version: 1, outcome: 'deposit_status_unavailable' }),
        }),
      }),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_status_unavailable' });
    await expect(
      deliverTelegramPrivateAction(action, config, {
        fetch: async () => ({
          status: 200,
          json: async () => ({
            version: 1,
            outcome: 'deposit_status_unavailable',
            reason: 'foreign_customer',
          }),
        }),
      }),
    ).rejects.toEqual(new TelegramPrivateActionDeliveryError(false));
  });

  it('roundtrips proof submission, tracking command and button through the signed client', async () => {
    const metadata = {
      updateId: 10,
      chat: { id: 20, type: 'private' },
      from: { id: 20, isBot: false, languageCode: 'en' },
    };
    const proofToken = 'A'.repeat(22);
    const proofResult = {
      version: 1,
      outcome: 'deposit_proof_received',
      proofToken,
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'proof_received',
      financialMode: 'dry_run',
    } as const;
    const submitAction = reduceTelegramDepositProofCommand({
      ...metadata,
      command: '/deposit telebirr PLAYER-DEMO-42 SYNTHETICREF7890',
    });
    expect(submitAction?.kind).toBe('deposit_proof_command');
    if (!submitAction) throw new Error('Expected a valid proof action.');
    const receipt = await deliverTelegramPrivateAction(submitAction, config, {
      fetch: async () => ({ status: 200, json: async () => proofResult }),
    });
    const presentation = presentTelegramPlayerIdFlowResult(receipt);
    expect(presentation.kind).toBe('menu');
    if (presentation.kind !== 'menu') throw new Error('Expected tracking button.');
    const command = presentation.menu.text.match(/\/deposit_status p1\.[A-Za-z0-9_-]{22}/u)?.[0];
    const commandAction = reduceTelegramDepositStatusCommand({
      ...metadata,
      updateId: 11,
      command,
    });
    const callbackAction = reduceTelegramDepositProofStatusCallbackAction({
      ...metadata,
      updateId: 11,
      callbackData: presentation.menu.buttons[0]?.callbackData,
    });
    expect(commandAction).toEqual(callbackAction);
    expect(commandAction).toMatchObject({
      kind: 'deposit_proof_status_command',
      proofToken,
      telegramUserId: '20',
      privateChatId: '20',
    });
    if (!callbackAction) throw new Error('Expected a proof status action.');
    let captured: unknown;
    const status = await deliverTelegramPrivateAction(callbackAction, config, {
      fetch: async (_url, init) => {
        captured = JSON.parse(Buffer.from(init?.body as Uint8Array).toString('utf8'));
        return {
          status: 200,
          json: async () => ({ ...proofResult, outcome: 'deposit_proof_status' }),
        };
      },
    });
    expect(captured).toEqual(callbackAction);
    expect(JSON.stringify(captured)).not.toMatch(/PLAYER-DEMO|SYNTHETICREF|transactionReference/u);
    expect(presentTelegramPlayerIdFlowResult(status)).toEqual(presentation);
  });
});
