-- Read-only gate before starting the CBE Birr Telegram receipt worker.
-- The bot runtime needs all three private queue calls, with no table access.
select pg_catalog.to_regclass('app.telegram_deposit_media_jobs') is not null
  and coalesce(pg_catalog.has_function_privilege(
    'fetanagent_player_actions_runtime',
    pg_catalog.to_regprocedure('app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text)'),
    'EXECUTE'
  ), false)
  and coalesce(pg_catalog.has_function_privilege(
    'fetanagent_player_actions_runtime',
    pg_catalog.to_regprocedure('app.claim_telegram_deposit_media()'),
    'EXECUTE'
  ), false)
  and coalesce(pg_catalog.has_function_privilege(
    'fetanagent_player_actions_runtime',
    pg_catalog.to_regprocedure('app.complete_telegram_deposit_media(bigint,uuid,text)'),
    'EXECUTE'
  ), false);
