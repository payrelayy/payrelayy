-- An Owner pause is a review hold, not a failed receipt. The automatic
-- 70-minute final outcome must not turn that hold into not_verified or hide it
-- from Pending. Owner decisions continue to send their own final outcome.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $pause_bank_automatic_final$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_anchor text := $anchor$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and lookup.last_reason = 'source_unavailable'$anchor$;
  v_insert text := $insert$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and lookup.last_reason = 'owner_pause')
$insert$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_anchor,'')) <>
         pg_catalog.length(v_anchor) then
    raise exception 'The reviewed CBE Bank final notification changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,v_insert || v_anchor);
end;
$pause_bank_automatic_final$;

do $pause_bank_owner_list$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_status_anchor text := $anchor$        when facts.intent_status in ('rejected','expired','cancelled')
          or (facts.notification_status = 'sent' and$anchor$;
  v_detail_anchor text := $anchor$        when facts.notification_status = 'sent'
          and facts.notification_outcome = 'not_verified'$anchor$;
  v_reason_anchor text := $anchor$      when classified.lookup_status = 'retry_wait'
        and classified.lookup_reason = 'unavailable'$anchor$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_status_anchor,'')) <>
         pg_catalog.length(v_status_anchor)
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_detail_anchor,'')) <>
         pg_catalog.length(v_detail_anchor)
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_reason_anchor,'')) <>
         pg_catalog.length(v_reason_anchor) then
    raise exception 'The reviewed CBE Bank Owner list changed.';
  end if;
  v_source := pg_catalog.replace(v_source,v_status_anchor,
    $replacement$        when facts.lookup_status = 'held_review'
          and facts.lookup_reason = 'owner_pause'
          and facts.intent_status is null then 'pending'
$replacement$ || v_status_anchor);
  v_source := pg_catalog.replace(v_source,v_detail_anchor,
    $replacement$        when facts.lookup_status = 'held_review'
          and facts.lookup_reason = 'owner_pause'
          and facts.intent_status is null
          then 'Owner review: payment method paused'
$replacement$ || v_detail_anchor);
  v_source := pg_catalog.replace(v_source,v_reason_anchor,
    $replacement$      when classified.lookup_status = 'held_review'
        and classified.lookup_reason = 'owner_pause'
        and classified.intent_status is null then 'owner_pause'
$replacement$ || v_reason_anchor);
  execute v_source;
end;
$pause_bank_owner_list$;

-- A final message that was queued before this migration must not be delivered
-- as a false rejection. An Owner decision can later use the existing
-- unavailable-delivery correction path. Already sent legacy messages remain
-- in the audit trail; the Owner list above still shows their review hold.
update app.telegram_deposit_outcome_deliveries delivery
  set status='unavailable',updated_at=pg_catalog.clock_timestamp()
  from app.cbe_bank_lookup_jobs lookup
  where delivery.bank_candidate_id=lookup.candidate_id
    and delivery.notification_stage='final'
    and delivery.outcome_code='not_verified'
    and delivery.status='pending'
    and lookup.status='held_review'
    and lookup.last_reason='owner_pause';

commit;
