begin;

-- The combined 1win queue migration replaced these bodies and changed their
-- function search paths. The running API's exact catalog preflight requires
-- pg_catalog for both claims; restore that setting without changing their
-- bodies, grants, queue semantics, or any financial switch.
alter function app.claim_telegram_deposit_media()
  set search_path = pg_catalog;

alter function app.claim_telegram_onewin_deposit_media()
  set search_path = pg_catalog;

commit;
