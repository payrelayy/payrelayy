import { describe, expect, it } from 'vitest';

import { presentTelegramReferral } from './telegram-referrals.js';

describe('Telegram referral presentation', () => {
  it('shows only a bot deep link, balance, and a payout action at the minimum', () => {
    const code = 'c'.repeat(32);
    const presentation = presentTelegramReferral(
      {
        version: 1,
        outcome: 'referral_overview',
        enabled: true,
        code,
        rewardMinor: '1000',
        minimumFirstDepositMinor: '2500',
        minimumPayoutMinor: '2500',
        invitedCount: 3,
        qualifiedCount: 3,
        earnedMinor: '3000',
        availableMinor: '3000',
        pendingMinor: '0',
        pendingPlayerId: null,
        latestPayoutStatus: null,
      },
      'FetanAgentBot',
    );
    expect(presentation.text).toContain(`https://t.me/FetanAgentBot?start=r_${code}`);
    expect(presentation.text).toContain('Available: 30.00 ETB');
    expect(presentation.buttons).toEqual([
      expect.objectContaining({ text: '📤 Share my link' }),
      { text: '💳 Request credit', callbackData: 'rwp1.preview' },
    ]);
  });

  it('hides the invite link and credit action while referrals are off', () => {
    const presentation = presentTelegramReferral(
      {
        version: 1,
        outcome: 'referral_overview',
        enabled: false,
        code: 'c'.repeat(32),
        rewardMinor: '1000',
        minimumFirstDepositMinor: '2500',
        minimumPayoutMinor: '2500',
        invitedCount: 3,
        qualifiedCount: 3,
        earnedMinor: '3000',
        availableMinor: '3000',
        pendingMinor: '0',
        pendingPlayerId: null,
        latestPayoutStatus: null,
      },
      'FetanAgentBot',
    );
    expect(presentation.text).toContain('temporarily off');
    expect(presentation.text).toContain('Available: 30.00 ETB');
    expect(presentation.text).not.toContain('https://t.me/');
    expect(presentation.buttons).toEqual([]);
    expect(
      presentTelegramReferral(
        { version: 1, outcome: 'referral_payout_preview', status: 'paused' },
        'FetanAgentBot',
      ).text,
    ).toContain('temporarily off');
  });

  it('captures the reviewed Player ID in the confirmation button and keeps pending requests separate', () => {
    const token = 'd'.repeat(32);
    const preview = presentTelegramReferral(
      {
        version: 1,
        outcome: 'referral_payout_preview',
        status: 'ready',
        amountMinor: '3000',
        playerId: 'PLAYER123',
        confirmationToken: token,
      },
      'FetanAgentBot',
    );
    expect(preview.text).toContain('Player ID: PLAYER123');
    expect(preview.buttons).toEqual([
      { text: 'Confirm request', callbackData: `rwp1.confirm.${token}` },
    ]);
    expect(
      presentTelegramReferral(
        {
          version: 1,
          outcome: 'referral_payout_preview',
          status: 'pending',
        },
        'FetanAgentBot',
      ).buttons,
    ).toEqual([]);
  });
});
