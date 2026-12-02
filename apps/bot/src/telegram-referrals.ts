import type { TelegramPrivateActionResult } from '@fetanagent/contracts';

import type { PrivateTelegramMenuButton } from './private-menu.js';

type ReferralResult = Extract<
  TelegramPrivateActionResult,
  {
    readonly outcome: 'referral_overview' | 'referral_payout_preview' | 'referral_payout_request';
  }
>;

function etb(minor: string): string {
  const amount = BigInt(minor);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

export function presentTelegramReferral(
  result: ReferralResult,
  botUsername: string,
): { readonly text: string; readonly buttons: readonly PrivateTelegramMenuButton[] } {
  if (!/^[A-Za-z0-9_]{5,32}$/u.test(botUsername))
    throw new Error('Telegram bot username is unavailable.');

  if (result.outcome === 'referral_overview') {
    const link = `https://t.me/${botUsername}?start=r_${result.code}`;
    const text = [
      '🎁 Invite & Earn',
      result.enabled
        ? `Share your link. Earn ${etb(result.rewardMinor)} ETB once when a friend's first confirmed deposit is at least ${etb(result.minimumFirstDepositMinor)} ETB.`
        : 'Referrals are temporarily off. Your earned balance and pending requests are safe.',
      '',
      result.enabled ? `Your link: ${link}` : '',
      `Qualified invites: ${result.qualifiedCount}`,
      `Earned: ${etb(result.earnedMinor)} ETB`,
      `Available: ${etb(result.availableMinor)} ETB`,
      result.pendingMinor !== '0'
        ? `Awaiting Owner credit: ${etb(result.pendingMinor)} ETB to Player ID ${result.pendingPlayerId}`
        : result.enabled
          ? `Request credit from ${etb(result.minimumPayoutMinor)} ETB. Credit goes to your saved, verified Player ID.`
          : '',
      result.pendingMinor === '0' && result.latestPayoutStatus === 'paid'
        ? 'Your last reward credit was marked completed by Owner.'
        : result.pendingMinor === '0' && result.latestPayoutStatus === 'rejected'
          ? 'Your last request was rejected. Your balance is available for a new request.'
          : '',
    ]
      .filter(Boolean)
      .join('\n');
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
    return { text, buttons };
  }

  if (result.outcome === 'referral_payout_preview') {
    if (result.status === 'paused')
      return {
        text: 'Referrals are temporarily off. Your earned balance is safe. Check /invite for status.',
        buttons: [],
      };
    if (result.status === 'pending')
      return {
        text: 'Your reward credit request is awaiting Owner review. Check /invite for its status.',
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
      text: `Confirm reward credit request\nAmount: ${etb(result.amountMinor)} ETB\nPlayer ID: ${result.playerId}\n\nOwner will credit this Player ID manually after review.`,
      buttons: [
        { text: 'Confirm request', callbackData: `rwp1.confirm.${result.confirmationToken}` },
      ],
    };
  }

  if (result.status === 'pending')
    return {
      text: `✅ Request sent to Owner\nAmount: ${etb(result.amountMinor)} ETB\nPlayer ID: ${result.playerId}\n\nCheck /invite for status.`,
      buttons: [],
    };
  if (result.status === 'paid')
    return {
      text: 'This reward request was marked credited by Owner. Check /invite for your balance.',
      buttons: [],
    };
  if (result.status === 'rejected')
    return {
      text: 'This reward request was rejected. Your reward balance is available again; open /invite to request credit.',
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
