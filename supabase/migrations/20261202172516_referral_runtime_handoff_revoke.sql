-- Keep the predecessor API's exact function surface healthy until the replacement
-- runtime accepts the referral functions with or without their customer grant.
-- A later migration restores the four grants after the replacement is live.
revoke execute on function app.capture_telegram_referral(uuid,text),
  app.get_telegram_referral_snapshot(uuid),
  app.preview_telegram_referral_payout(uuid),
  app.request_telegram_referral_payout(uuid,text)
  from fetanagent_player_actions;
