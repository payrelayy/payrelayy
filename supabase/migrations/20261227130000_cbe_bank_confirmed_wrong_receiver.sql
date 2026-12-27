-- A parsed bank PDF for the submitted FT and no configured receiver is a
-- terminal wrong-receiver result. Unreadable PDFs, source failures, name
-- conflicts, and previous receiver revisions retain Owner review. No payment
-- claim or credit execution is created by this source decision.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

alter table app.cbe_bank_review_holds
  drop constraint cbe_bank_review_holds_reason_code_check;
alter table app.cbe_bank_review_holds
  add constraint cbe_bank_review_holds_reason_code_check check (reason_code in (
    'source_unavailable', 'receipt_unreadable', 'receipt_conflict', 'receiver_mismatch',
    'confirmed_wrong_receiver', 'old_receiver', 'payment_stale', 'payment_future',
    'duplicate_reference', 'policy_unavailable', 'settlement_failed',
    'amount_out_of_range', 'amount_conflict', 'payment_not_found', 'reference_reused'));

-- Keep every configured historical receiver in the lookup's comparison set.
-- Otherwise a payment to an older configured account could be misclassified
-- as an unrelated receiver after the earlier one-hour lookup window.
do $bank_wrong_receiver_history$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job()'::pg_catalog.regprocedure);
  v_old text := '      and (receiver.status = ''active''' || E'\n' ||
    '        or receiver.retired_at >= v_candidate.submitted_at - interval ''1 hour'')';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank receiver lookup changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,'');
end;
$bank_wrong_receiver_history$;

do $bank_wrong_receiver_completion$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old_reason text := '''receiver_mismatch'', ''parse'')';
  v_new_reason text := '''receiver_mismatch'', ''confirmed_wrong_receiver'', ''parse'')';
  v_old_hold text := 'when ''receiver_mismatch'' then ''receiver_mismatch''';
  v_new_hold text := 'when ''receiver_mismatch'' then ''receiver_mismatch''' || E'\n' ||
    '      when ''confirmed_wrong_receiver'' then ''confirmed_wrong_receiver''';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_reason,''))
      <> pg_catalog.length(v_old_reason)
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_hold,''))
      <> pg_catalog.length(v_old_hold) then
    raise exception 'The reviewed CBE Bank lookup completion changed.';
  end if;
  execute pg_catalog.replace(
    pg_catalog.replace(v_source,v_old_reason,v_new_reason),v_old_hold,v_new_hold);
end;
$bank_wrong_receiver_completion$;

do $bank_wrong_receiver_notification$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_old_outcome text := '    case when intent.status = ''executed'' then ''credited''' || E'\n' ||
    '      when intent.status = ''rejected'' then ''rejected''' || E'\n' ||
    '      when intent.status in (''expired'',''cancelled'') then ''not_credited''' || E'\n' ||
    '      else ''not_verified'' end,';
  v_new_outcome text := '    case when intent.status = ''executed'' then ''credited''' || E'\n' ||
    '      when intent.status = ''rejected'' then ''rejected''' || E'\n' ||
    '      when intent.status in (''expired'',''cancelled'') then ''not_credited''' || E'\n' ||
    '      when lookup.last_reason = ''confirmed_wrong_receiver'' then ''wrong_receiver''' || E'\n' ||
    '      else ''not_verified'' end,';
  v_old_ready text := '          or (lookup.last_reason = ''payment_not_found_twice''';
  v_new_ready text := '          or lookup.last_reason = ''confirmed_wrong_receiver''' || E'\n' ||
    v_old_ready;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_outcome,''))
      <> pg_catalog.length(v_old_outcome)
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_ready,''))
      <> pg_catalog.length(v_old_ready) then
    raise exception 'The reviewed CBE Bank notification claim changed.';
  end if;
  execute pg_catalog.replace(
    pg_catalog.replace(v_source,v_old_outcome,v_new_outcome),v_old_ready,v_new_ready);
end;
$bank_wrong_receiver_notification$;

do $bank_wrong_receiver_owner_status$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old_status text := 'facts.hold_reason in (''duplicate_reference'',''payment_not_found'')';
  v_new_status text := 'facts.hold_reason in (''duplicate_reference'',''payment_not_found'',''confirmed_wrong_receiver'')';
  v_old_detail text := '        when facts.notification_status = ''sent''' || E'\n' ||
    '          and facts.notification_outcome = ''not_verified''';
  v_new_detail text := '        when facts.lookup_status = ''held_review''' || E'\n' ||
    '          and facts.hold_reason = ''confirmed_wrong_receiver''' || E'\n' ||
    '          then ''Receipt paid to a different receiver; no automatic credit''' || E'\n' ||
    v_old_detail;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_status,''))
      <> pg_catalog.length(v_old_status)
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_detail,''))
      <> pg_catalog.length(v_old_detail) then
    raise exception 'The reviewed CBE Bank Owner list changed.';
  end if;
  execute pg_catalog.replace(
    pg_catalog.replace(v_source,v_old_status,v_new_status),v_old_detail,v_new_detail);
end;
$bank_wrong_receiver_owner_status$;

do $bank_wrong_receiver_duplicate$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_old text := 'lookup.last_reason = ''payment_not_found_twice''';
  v_new text := 'lookup.last_reason in (''payment_not_found_twice'',''confirmed_wrong_receiver'')';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank duplicate reply changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_wrong_receiver_duplicate$;

commit;
