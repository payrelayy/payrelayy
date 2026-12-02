-- Apply only after the transitional API is healthy with the no-grant surface.
-- Restore all four customer RPCs in one transaction before publishing Invite.
grant execute on function app.capture_telegram_referral(uuid,text),
  app.get_telegram_referral_snapshot(uuid),
  app.preview_telegram_referral_payout(uuid),
  app.request_telegram_referral_payout(uuid,text)
  to fetanagent_player_actions;
