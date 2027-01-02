import { BOT_PUBLIC_SUPPORT_CONTACT_URL } from '@fetanagent/config/bot';
import { describe, expect, it, vi } from 'vitest';

import { TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA } from './telegram-guided-deposit.js';
import {
  TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA,
  TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA,
  TELEGRAM_KEMERBET_MENU_CALLBACK_DATA,
  KEMERBET_SWITCH_BUTTON_TEXT,
  TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA,
  TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
  buildOnewinAccountMenu,
  buildOnewinPaymentMethodMenu,
  isPotentialOnewinUserIdText,
  isPotentialOnewinPaymentMaterial,
  isOnewinPrivateActionResult,
  onewinPaymentProviderFromCallback,
  presentOnewinDepositChoices,
  presentOnewinPrivateActionResult,
  reduceOnewinUserIdInput,
} from './telegram-onewin-account.js';

describe('1win customer-entered User ID', () => {
  it('requires a separate matching second entry without claiming provider validation', () => {
    const first = reduceOnewinUserIdInput(
      { kind: 'awaiting_user_id', purpose: 'selection' },
      'User ID: 123456789',
    );
    expect(first).toEqual({
      kind: 'confirmation_needed',
      state: { kind: 'awaiting_confirmation', purpose: 'selection', candidateUserId: '123456789' },
      text: 'Send the same 1win User ID once more.',
    });
    if (first.kind !== 'confirmation_needed') throw new Error('First entry was not accepted.');
    expect(reduceOnewinUserIdInput(first.state, '123456789')).toEqual({
      kind: 'customer_confirmed',
      purpose: 'selection',
      userId: '123456789',
      text: '✅ User ID received.',
    });
  });

  it('resets after a mismatch and never treats a receipt as confirmation', () => {
    const state = {
      kind: 'awaiting_confirmation' as const,
      purpose: 'selection' as const,
      candidateUserId: '123456789',
    };
    expect(reduceOnewinUserIdInput(state, 'Receipt: 123456789')).toEqual({
      kind: 'invalid_input',
      state,
      text: 'Send the same 1win User ID once more. You can send your receipt after this step.',
    });
    expect(reduceOnewinUserIdInput(state, '987654321')).toEqual({
      kind: 'mismatch',
      state: { kind: 'awaiting_user_id', purpose: 'selection' },
      text: 'Those User IDs don’t match. Please send your 1win User ID again.',
    });
  });

  it('accepts one to fifteen digits and refuses a leading zero or prose', () => {
    for (const id of ['1', '12345678', '1234567890', '123456789012345'])
      expect(
        reduceOnewinUserIdInput({ kind: 'awaiting_user_id', purpose: 'selection' }, id).kind,
      ).toBe('confirmation_needed');
    for (const id of ['001234567', '0', '1234567890123456', 'User ID: 123456789 paid']) {
      expect(
        reduceOnewinUserIdInput({ kind: 'awaiting_user_id', purpose: 'selection' }, id).kind,
      ).toBe('invalid_input');
    }
  });

  it('probes plausible numeric User ID text while leaving payment proof prose alone', () => {
    expect(isPotentialOnewinUserIdText('123456789')).toBe(true);
    expect(isPotentialOnewinUserIdText('12345678')).toBe(true);
    expect(isPotentialOnewinUserIdText('1234567890')).toBe(true);
    expect(isPotentialOnewinUserIdText('User ID: 001234567')).toBe(true);
    expect(isPotentialOnewinUserIdText('Please add my deposit.\nUser ID: 123456789')).toBe(true);
    expect(isPotentialOnewinUserIdText('Receipt: 123456789')).toBe(false);
    expect(isPotentialOnewinUserIdText('FT1234567890')).toBe(false);
  });

  it('guards payment text, links, replies, photos and PDFs before legacy proof dispatch', () => {
    const material = (text: unknown, hasMedia = false, isReply = false) =>
      isPotentialOnewinPaymentMaterial({ text, hasMedia, isReply });
    expect(material('FT26364VV39R')).toBe(true);
    expect(material('https://mbreciept.cbe.com.et/v2-example')).toBe(true);
    expect(material('TeleBirr receipt')).toBe(true);
    expect(material('ABCDWXYZJK')).toBe(true);
    expect(material('hi', true)).toBe(true);
    expect(material(undefined, true)).toBe(true);
    expect(material('paid', false, true)).toBe(true);
    expect(material('hello')).toBe(true);
    expect(material('  ')).toBe(false);
    expect(
      isOnewinPrivateActionResult({
        version: 1,
        outcome: 'onewin_payment_session_probe',
        active: true,
      }),
    ).toBe(false);
    expect(
      isOnewinPrivateActionResult({
        version: 1,
        outcome: 'onewin_payment_session_descriptor',
        status: 'none',
        platformCode: 'kemerbet',
        sessionToken: null,
        providerCode: null,
        paymentDeadline: null,
      }),
    ).toBe(false);
  });

  it('uses the same customer confirmation for a server-authorized correction', () => {
    const first = reduceOnewinUserIdInput(
      { kind: 'awaiting_user_id', purpose: 'correction' },
      '432198765',
    );
    if (first.kind !== 'confirmation_needed') throw new Error('Correction entry was not accepted.');
    expect(reduceOnewinUserIdInput(first.state, '432198765')).toEqual({
      kind: 'customer_confirmed',
      purpose: 'correction',
      userId: '432198765',
      text: '✅ Corrected User ID received. We’ll update you here.',
    });
  });
});

describe('inert 1win account menu', () => {
  const fetchDestination = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.redirect('https://onewin.example/play', 302));
  const fetchContact = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.redirect('https://t.me/withdraw_operator', 302));

  it('uses separate Owner Play and shared Withdraw destinations without enabling deposits', async () => {
    const menu = await buildOnewinAccountMenu({
      customerConfirmedUserId: '123456789',
      supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
      fetchDestination,
      fetchContact,
    });
    expect(menu).toEqual({
      text: '🎮 1win User ID: 123456789',
      buttons: [
        {
          text: '✏️ Change User ID',
          callbackData: TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
        },
        { text: '▶️ Play', url: 'https://onewin.example/play' },
        { text: '💸 Withdraw', url: 'https://t.me/withdraw_operator' },
        { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
      ],
    });
    expect(fetchDestination).toHaveBeenCalledWith(
      'https://owner.fetanagent.com/v1/public/play/onewin',
      expect.any(Object),
    );
  });

  it('requires explicit route readiness to expose a distinct 1win Deposit callback', async () => {
    const menu = await buildOnewinAccountMenu({
      customerConfirmedUserId: '123456789',
      depositRouteReady: true,
      availableProviderCodes: ['cbe_bank', 'telebirr'],
      supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
      fetchDestination,
      fetchContact,
    });
    expect(menu.buttons[0]).toEqual({
      text: '💰 Deposit',
      callbackData: TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA,
    });
    expect(menu.buttons[1]).toEqual({
      text: '✏️ Change User ID',
      callbackData: TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
    });
    expect(TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA).not.toBe(TELEGRAM_GUIDED_COMBINED_CALLBACK_DATA);
  });

  it('accepts variable-length 1win IDs in the account menu without changing the links', async () => {
    for (const customerConfirmedUserId of ['1', '12345678', '123456789012345']) {
      const menu = await buildOnewinAccountMenu({
        customerConfirmedUserId,
        supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
        fetchDestination,
        fetchContact,
      });
      expect(menu.buttons).toEqual([
        {
          text: '✏️ Change User ID',
          callbackData: TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
        },
        { text: '▶️ Play', url: 'https://onewin.example/play' },
        { text: '💸 Withdraw', url: 'https://t.me/withdraw_operator' },
        { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
      ]);
    }
    await expect(
      buildOnewinAccountMenu({ customerConfirmedUserId: '01234567', supportContactUrl: undefined }),
    ).rejects.toThrow('A confirmed 1win User ID is required.');
  });

  it('keeps an available deposit route usable when optional Play or Withdraw lookups are unavailable', async () => {
    const menu = await buildOnewinAccountMenu({
      customerConfirmedUserId: '123456789',
      depositRouteReady: true,
      availableProviderCodes: ['cbe_birr'],
      supportContactUrl: undefined,
    });
    expect(menu.buttons).toEqual([
      { text: '💰 Deposit', callbackData: TELEGRAM_ONEWIN_DEPOSIT_CALLBACK_DATA },
      {
        text: '✏️ Change User ID',
        callbackData: TELEGRAM_ONEWIN_SAVED_USER_ID_CHANGE_CALLBACK_DATA,
      },
      { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
    ]);
  });

  it('lists only currently available methods, using separate 1win callbacks', () => {
    expect(buildOnewinPaymentMethodMenu(['cbe_bank', 'telebirr'])).toEqual({
      text: 'Choose a payment method for your 1win deposit (100–25,000 ETB).',
      buttons: [
        { text: 'TeleBirr', callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.telebirr },
        { text: 'CBE Bank', callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.cbe_bank },
        { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
      ],
    });
    expect(buildOnewinPaymentMethodMenu([]).buttons).toEqual([
      { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
    ]);
    expect(() => buildOnewinPaymentMethodMenu(['telebirr', 'telebirr'])).toThrow(
      'Invalid 1win payment method availability.',
    );
    expect(onewinPaymentProviderFromCallback(TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.cbe_birr)).toBe(
      'cbe_birr',
    );
    expect(onewinPaymentProviderFromCallback('deposit')).toBeUndefined();
  });

  it('rereads a durable 1win selection before showing payment choices', () => {
    expect(
      presentOnewinDepositChoices({
        version: 1,
        outcome: 'onewin_menu',
        selectedUserId: '123456789',
        availableProviderCodes: ['telebirr', 'cbe_birr', 'cbe_bank'],
      }),
    ).toEqual({
      kind: 'menu',
      menu: {
        text: 'Choose a payment method for your 1win deposit (100–25,000 ETB).',
        buttons: [
          { text: 'TeleBirr', callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.telebirr },
          { text: 'CBE Birr', callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.cbe_birr },
          { text: 'CBE Bank', callbackData: TELEGRAM_ONEWIN_METHOD_CALLBACK_DATA.cbe_bank },
          { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
        ],
      },
    });
    expect(
      presentOnewinDepositChoices({
        version: 1,
        outcome: 'onewin_menu',
        selectedUserId: '123456789',
        availableProviderCodes: [],
      }).kind,
    ).toBe('menu');
    expect(
      presentOnewinDepositChoices({
        version: 1,
        outcome: 'onewin_menu',
        selectedUserId: null,
        availableProviderCodes: [],
      }),
    ).toMatchObject({ kind: 'menu', menu: { text: expect.stringContaining('User ID') } });
  });

  it('rejects an invalid or unconfirmed User ID before any Owner lookup', async () => {
    await expect(
      buildOnewinAccountMenu({
        customerConfirmedUserId: '001234',
        supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
        fetchDestination,
        fetchContact,
      }),
    ).rejects.toThrow('confirmed 1win User ID');
  });

  it('presents server-owned initial and corrected states without saying verified', async () => {
    const options = {
      supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
      fetchDestination,
      fetchContact,
    };
    expect(
      await presentOnewinPrivateActionResult(
        { version: 1, outcome: 'onewin_menu', selectedUserId: null, availableProviderCodes: [] },
        options,
      ),
    ).toEqual({
      kind: 'menu',
      menu: {
        text: '🎮 Send your 1win User ID to continue.',
        buttons: [
          { text: '➕ Add User ID', callbackData: TELEGRAM_ONEWIN_USER_ID_BEGIN_CALLBACK_DATA },
          { text: KEMERBET_SWITCH_BUTTON_TEXT, callbackData: TELEGRAM_KEMERBET_MENU_CALLBACK_DATA },
        ],
      },
    });
    expect(
      await presentOnewinPrivateActionResult(
        { version: 1, outcome: 'onewin_user_id_confirmation_needed', purpose: 'selection' },
        options,
      ),
    ).toEqual({
      kind: 'message',
      text: 'Send the same 1win User ID once more.',
    });
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_user_id_received',
          purpose: 'correction',
          userId: '123456789',
          availableProviderCodes: [],
        },
        options,
      ),
    ).toEqual({
      kind: 'message',
      text: '✅ Corrected User ID received. We’ll update you here.',
    });
  });
  it('shows receiver instructions only from an admitted unexpired destination', async () => {
    const result = {
      version: 1 as const,
      outcome: 'onewin_payment_destination' as const,
      sessionToken: 'A'.repeat(22),
      selectedUserId: '123456789',
      providerCode: 'cbe_bank' as const,
      providerName: 'CBE Bank' as const,
      receiverAccountHolderName: 'Official Receiver',
      receiverAccountReference: '1234567890123',
      receiverAccountMasked: '***0123',
      minimumAmountMinor: '10000' as const,
      maximumAmountMinor: '2500000' as const,
      paymentDeadline: '2027-01-02T12:00:00.000Z',
      acceptsPayments: true as const,
    };
    const options = {
      supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
      now: new Date('2027-01-02T11:00:00.000Z'),
    };
    const presentation = await presentOnewinPrivateActionResult(result, options);
    expect(presentation.kind).toBe('message');
    if (presentation.kind !== 'message') throw new Error('Expected payment instructions.');
    expect(presentation.text).toContain('100–25,000 ETB');
    expect(presentation.text).toContain('1234567890123');
    expect(presentation.text).toContain('🎮 1win User ID: 123456789');
    expect(presentation.text).toContain('Pay before Jan 2, 3:00 PM (Ethiopia time).');
    expect(presentation.text).toContain('After paying, send your receipt or reference here.');
    expect(presentation.text).toContain('For CBE Bank, send the receipt link or full bank SMS.');
    expect(presentation.text).not.toMatch(/not yet verified|payment request expires|UTC/iu);
    expect(presentation.text).not.toContain(result.sessionToken);
    expect(
      await presentOnewinPrivateActionResult(result, {
        ...options,
        now: new Date('2027-01-02T12:00:00.000Z'),
      }),
    ).toMatchObject({ kind: 'support' });
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'cbe_birr',
          status: 'duplicate_payment',
          duplicateState: 'none',
        },
        options,
      ),
    ).toEqual({
      kind: 'support',
      text: '⚠️ This reference is already used or being reviewed. Do not pay again. Contact /support.',
    });
  });
  it('shows one simple 1win card with every admitted method and its User ID', async () => {
    const result = {
      version: 1 as const,
      outcome: 'onewin_combined_destination' as const,
      requestToken: 'A'.repeat(22),
      selectedUserId: '123456789',
      receivers: [
        {
          providerCode: 'telebirr' as const,
          providerName: 'TeleBirr' as const,
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '1234567890',
          receiverAccountMasked: '***7890',
        },
        {
          providerCode: 'cbe_birr' as const,
          providerName: 'CBE Birr' as const,
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '12345678901',
          receiverAccountMasked: '***8901',
        },
        {
          providerCode: 'cbe_bank' as const,
          providerName: 'CBE Bank' as const,
          receiverAccountHolderName: 'Official Receiver',
          receiverAccountReference: '1234567890123',
          receiverAccountMasked: '***0123',
        },
      ],
      minimumAmountMinor: '10000' as const,
      maximumAmountMinor: '2500000' as const,
      paymentDeadline: '2027-01-02T12:00:00.000Z',
      acceptsPayments: true as const,
    };
    const presentation = await presentOnewinPrivateActionResult(result, {
      supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL,
      now: new Date('2027-01-02T11:00:00.000Z'),
    });
    expect(presentation.kind).toBe('message');
    if (presentation.kind !== 'message') throw new Error('Expected payment instructions.');
    expect(presentation.text).toContain('1win User ID: 123456789');
    expect(presentation.text).toContain('TeleBirr\nName: Official Receiver\nNumber: 1234567890');
    expect(presentation.text).toContain('CBE Birr\nName: Official Receiver\nNumber: 12345678901');
    expect(presentation.text).toContain('CBE Bank\nName: Official Receiver\nNumber: 1234567890123');
    expect(presentation.text).toContain('For CBE Bank, send the receipt link or full bank SMS.');
    expect(presentation.text).not.toMatch(
      /not yet verified|unconfirmed|choose a payment method|v2/iu,
    );
    expect(presentation.text).not.toContain(result.requestToken);
  });
  it('acknowledges only candidate intake and reserves review wording for a durable decision', async () => {
    const options = { supportContactUrl: BOT_PUBLIC_SUPPORT_CONTACT_URL };
    for (const [status, duplicateState] of [
      ['pending_source', 'none'],
      ['review_pending', 'none'],
    ] as const) {
      const presentation = await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'telebirr',
          status,
          duplicateState,
        },
        options,
      );
      expect(presentation).toEqual({
        kind: 'message',
        text: '⏳ Payment details received. We’ll update you here.',
      });
      expect(JSON.stringify(presentation)).not.toMatch(/verified|credited|needs review|Deposit/iu);
    }
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'telebirr',
          status: 'duplicate_review',
          duplicateState: 'candidate_conflict',
          requestReplayed: false,
        },
        options,
      ),
    ).toEqual({ kind: 'deferred' });
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'telebirr',
          status: 'duplicate_review',
          duplicateState: 'candidate_conflict',
          requestReplayed: true,
        },
        options,
      ),
    ).toEqual({
      kind: 'support',
      text: '⚠️ This reference is already used or being reviewed. Do not pay again. Contact /support.',
    });
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'cbe_bank',
          status: 'source_unavailable',
          duplicateState: 'none',
        },
        options,
      ),
    ).toEqual({
      kind: 'support',
      text: '⚠️ We couldn’t verify this payment yet. Keep your receipt and contact /support. Do not pay again.',
    });
    expect(
      await presentOnewinPrivateActionResult(
        {
          version: 1,
          outcome: 'onewin_payment_candidate_received',
          providerCode: 'telebirr',
          status: 'source_unavailable',
          duplicateState: 'none',
        },
        options,
      ),
    ).toMatchObject({ kind: 'support' });
    expect(
      await presentOnewinPrivateActionResult(
        { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' },
        options,
      ),
    ).toMatchObject({
      kind: 'support',
      text: expect.stringContaining('receipt link or full bank SMS'),
    });
    expect(
      await presentOnewinPrivateActionResult(
        { version: 1, outcome: 'onewin_payment_proof_invalid' },
        options,
      ),
    ).toEqual({
      kind: 'support',
      text: '⚠️ I couldn’t use that payment proof. If you already paid, keep your receipt and contact /support.',
    });
  });
});
