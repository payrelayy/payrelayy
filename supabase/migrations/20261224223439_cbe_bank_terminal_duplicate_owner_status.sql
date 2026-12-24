-- A second submission of the same FT is already terminal: it has an immutable
-- duplicate hold and never receives a lookup, claim, or credit job. Show that
-- outcome in Owner immediately. Two definitive negative bank reads also put a
-- payment-not-found hold in Rejected without waiting for Telegram delivery.
-- The bot has already given the existing
-- credited/submitted/closed duplicate reply at intake, so do not send a later
-- contradictory "not credited" notification for the duplicate candidate.
-- Bank source uncertainty and the original candidate keep their existing paths.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $bank_duplicate_owner_status$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_status_anchor text := '        when facts.intent_status in (''rejected'',''expired'',''cancelled'')';
  v_detail_anchor text := '        when facts.notification_status = ''sent''' || E'\n' ||
    '          and facts.notification_outcome = ''not_verified''';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_status_anchor,''))
      <> pg_catalog.length(v_status_anchor)
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_detail_anchor,''))
      <> pg_catalog.length(v_detail_anchor) then
    raise exception 'The reviewed CBE Bank Owner list changed.';
  end if;
  v_source := pg_catalog.replace(v_source,v_detail_anchor,
    '        when facts.lookup_status = ''held_review''' || E'\n' ||
    '          and facts.hold_reason = ''duplicate_reference''' || E'\n' ||
    '          then ''Reference already submitted; no separate credit''' || E'\n' ||
    v_detail_anchor);
  v_source := pg_catalog.replace(v_source,v_status_anchor,
    '        when facts.lookup_status = ''held_review''' || E'\n' ||
    '          and facts.hold_reason in (''duplicate_reference'',''payment_not_found'')' || E'\n' ||
    '          then ''rejected''' || E'\n' ||
    v_status_anchor);
  execute v_source;
end;
$bank_duplicate_owner_status$;

do $bank_duplicate_notification$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_anchor text := '  join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id = candidate.id';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_anchor,''))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The reviewed CBE Bank notification claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,
    v_anchor || E'\n' ||
    '    and not exists (select 1 from app.cbe_bank_review_holds duplicate_hold' || E'\n' ||
    '      where duplicate_hold.candidate_id = candidate.id' || E'\n' ||
    '        and duplicate_hold.reason_code = ''duplicate_reference'')');
end;
$bank_duplicate_notification$;

commit;
