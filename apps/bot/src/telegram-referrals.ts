import type { TelegramPrivateActionResult } from '@fetanagent/contracts';

import type { PrivateTelegramMenuButton } from './private-menu.js';

type ReferralResult = Extract<
  TelegramPrivateActionResult,
  {
    readonly outcome: 'referral_overview' | 'referral_payout_preview' | 'referral_payout_request';
  }
>;

export interface ReferralMessageEntity {
  readonly type: 'bold' | 'url';
  readonly offset: number;
  readonly length: number;
}

function etb(minor: string): string {
  const amount = BigInt(minor);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

export function presentTelegramReferral(
  result: ReferralResult,
  botUsername: string,
): {
  readonly text: string;
  readonly buttons: readonly PrivateTelegramMenuButton[];
  readonly entities?: readonly ReferralMessageEntity[];
} {
  if (!/^[A-Za-z0-9_]{5,32}$/u.test(botUsername))
    throw new Error('Telegram bot username is unavailable.');

  if (result.outcome === 'referral_overview') {
    const title = '🎁 Invite & Earn';
    const link = `https://t.me/${botUsername}?start=r_${result.code}`;
    const reward = `${etb(result.rewardMinor)} ETB`;
    const creditStatus =
      result.latestPayoutStatus === 'pending'
        ? `Credit request: Pending (${etb(result.pendingMinor)} ETB)`
        : result.latestPayoutStatus === 'paid'
          ? 'Credit request: Credited'
          : result.latestPayoutStatus === 'rejected'
            ? 'Credit request: Declined'
            : '';
    const text = [
      title,
      result.enabled
        ? `Share your link. Earn ${reward} per eligible users`
        : 'Referrals are temporarily off.',
      result.enabled ? `Your link: ${link}` : '',
      `Qualified invites: ${result.qualifiedCount}`,
      `Earned: ${etb(result.earnedMinor)} ETB`,
      `Available: ${etb(result.availableMinor)} ETB`,
      creditStatus,
      result.enabled ? `Minimum credit: ${etb(result.minimumPayoutMinor)} ETB` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const entities: ReferralMessageEntity[] = [{ type: 'bold', offset: 0, length: title.length }];
    if (result.enabled) {
      entities.push(
        { type: 'bold', offset: text.indexOf(reward), length: reward.length },
        { type: 'url', offset: text.indexOf(link), length: link.length },
      );
    }
    const buttons: PrivateTelegramMenuButton[] = result.enabled
      ? [
          {
            text: '📤 Share my link',
            url: `https://t.me/share/url?url=${encodeURIComponent(link)}`,
          },
        ]
      : [];
    if (
      result.enabled &&
      result.pendingMinor === '0' &&
      BigInt(result.availableMinor) >= BigInt(result.minimumPayoutMinor)
    )
      buttons.push({ text: '💳 Request credit', callbackData: 'rwp1.preview' });
    return { text, buttons, entities };
  }

  if (result.outcome === 'referral_payout_preview') {
    if (result.status === 'paused')
      return {
        text: 'Referrals are temporarily off. Your earned balance is safe. Check /invite for status.',
        buttons: [],
      };
    if (result.status === 'pending')
      return {
        text: 'Your credit request is pending. Check /invite for status.',
        buttons: [],
      };
    if (result.status === 'below_minimum')
      return {
        text: 'Your available reward balance is below 25.00 ETB. Check /invite for your balance.',
        buttons: [],
      };
    if (result.status === 'player_missing')
      return {
        text: 'Save and verify a KemerBet Player ID first. Then request your reward credit again.',
        buttons: [],
      };
    if (result.status !== 'ready') throw new Error('Unexpected referral payout preview.');
    return {
      text: `Confirm reward credit\nAmount: ${etb(result.amountMinor)} ETB\nPlayer ID: ${result.playerId}`,
      buttons: [
        { text: 'Confirm request', callbackData: `rwp1.confirm.${result.confirmationToken}` },
      ],
    };
  }

  if (result.status === 'pending')
    return {
      text: '✅ Credit request submitted. Check /invite for status.',
      buttons: [],
    };
  if (result.status === 'paid')
    return {
      text: '✅ Reward credited. Check /invite for your balance.',
      buttons: [],
    };
  if (result.status === 'rejected')
    return {
      text: 'Credit request declined. Your balance is available again. Open /invite to request credit.',
      buttons: [],
    };
  return {
    text:
      result.status === 'paused'
        ? 'Referrals are temporarily off. Your earned balance is safe. Check /invite for status.'
        : result.status === 'changed'
          ? 'Your balance or saved Player ID changed. Open /invite and review the amount and Player ID again.'
          : result.status === 'player_missing'
            ? 'Save and verify a KemerBet Player ID first. Then open /invite to request credit.'
            : 'Your available reward balance is below 25.00 ETB. Check /invite for your balance.',
    buttons: [],
  };
}
