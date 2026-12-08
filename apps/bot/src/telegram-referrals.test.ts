import { describe, expect, it } from 'vitest';

import { presentTelegramReferral } from './telegram-referrals.js';

describe('Telegram referral presentation', () => {
  it('shows the concise adjustable reward message with a clickable link and payout action', () => {
    const code = 'c'.repeat(32);
    const overview = {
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
    } as const;
    const presentation = presentTelegramReferral(overview, 'FetanAgentBot');
    const link = `https://t.me/FetanAgentBot?start=r_${code}`;
    expect(presentation.text).toBe(
      [
        '🎁 Invite & Earn',
        'Share your link. Earn 10.00 ETB per eligible users',
        `Your link: ${link}`,
        'Qualified invites: 3',
        'Earned: 30.00 ETB',
        'Available: 30.00 ETB',
        'Minimum credit: 25.00 ETB',
      ].join('\n'),
    );
    expect(
      presentation.entities?.map((entity) => ({
        type: entity.type,
        text: presentation.text.slice(entity.offset, entity.offset + entity.length),
      })),
    ).toEqual([
      { type: 'bold', text: '🎁 Invite & Earn' },
      { type: 'bold', text: '10.00 ETB' },
      { type: 'url', text: link },
    ]);
    expect(presentation.buttons).toEqual([
      expect.objectContaining({ text: '📤 Share my link' }),
      { text: '💳 Request credit', callbackData: 'rwp1.preview' },
    ]);
    const pending = presentTelegramReferral(
      {
        ...overview,
        availableMinor: '0',
        pendingMinor: '3000',
        pendingPlayerId: 'PLAYER123',
        latestPayoutStatus: 'pending',
      },
      'FetanAgentBot',
    );
    expect(pending.text).toBe(
      presentation.text.replace(
        'Available: 30.00 ETB',
        'Available: 0.00 ETB\nCredit request: Pending (30.00 ETB)',
      ),
    );
    expect(pending.text).not.toContain('PLAYER123');
    expect(pending.buttons).toHaveLength(1);

    const credited = presentTelegramReferral(
      { ...overview, availableMinor: '0', latestPayoutStatus: 'paid' },
      'FetanAgentBot',
    );
    expect(credited.text).toContain('Credit request: Credited');
    expect(credited.text).not.toContain('Credit request: Pending');

    const declined = presentTelegramReferral(
      { ...overview, latestPayoutStatus: 'rejected' },
      'FetanAgentBot',
    );
    expect(declined.text).toContain('Credit request: Declined');
    expect(declined.buttons).toHaveLength(2);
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
    expect(presentation.text).not.toContain('Minimum credit:');
    expect(presentation.buttons).toEqual([]);
    expect(
      presentTelegramReferral(
        { version: 1, outcome: 'referral_payout_preview', status: 'paused' },
        'FetanAgentBot',
      ).text,
    ).toContain('temporarily off');
  });

  it('confirms the destination without showing internal reward handling', () => {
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
    expect(preview.text).toBe('Confirm reward credit\nAmount: 30.00 ETB\nPlayer ID: PLAYER123');
    expect(preview.buttons).toEqual([
      { text: 'Confirm request', callbackData: `rwp1.confirm.${token}` },
    ]);
    const pendingPreview = presentTelegramReferral(
      { version: 1, outcome: 'referral_payout_preview', status: 'pending' },
      'FetanAgentBot',
    );
    expect(pendingPreview.text).toBe('Your credit request is pending. Check /invite for status.');
    expect(pendingPreview.buttons).toEqual([]);

    const pendingRequest = presentTelegramReferral(
      {
        version: 1,
        outcome: 'referral_payout_request',
        status: 'pending',
        amountMinor: '3000',
        playerId: 'PLAYER123',
      },
      'FetanAgentBot',
    );
    expect(pendingRequest.text).toBe('✅ Credit request submitted. Check /invite for status.');
    expect(pendingRequest.text).not.toContain('PLAYER123');
    expect(pendingRequest.buttons).toEqual([]);

    expect(
      presentTelegramReferral(
        {
          version: 1,
          outcome: 'referral_payout_request',
          status: 'paid',
          amountMinor: '3000',
          playerId: 'PLAYER123',
        },
        'FetanAgentBot',
      ).text,
    ).toBe('✅ Reward credited. Check /invite for your balance.');
    expect(
      presentTelegramReferral(
        {
          version: 1,
          outcome: 'referral_payout_request',
          status: 'rejected',
          amountMinor: '3000',
          playerId: 'PLAYER123',
        },
        'FetanAgentBot',
      ).text,
    ).toBe(
      'Credit request declined. Your balance is available again. Open /invite to request credit.',
    );
  });
});
