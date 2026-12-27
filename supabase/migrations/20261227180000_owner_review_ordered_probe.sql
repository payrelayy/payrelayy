-- Keep the Pending/Rejected preselection in submission order. LATERAL probes
-- preserve the one-row joins and let the ordered index stop after one page,
-- instead of hashing every historical submission before sorting.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.list_owner_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text := $old$from app.receiver_sms_deposit_candidates candidate
      left join app.owner_manual_payment_cases owner_case
        on owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint
      left join app.receiver_sms_settlement_lineages lineage
        on lineage.candidate_id = candidate.id
      left join app.deposit_intents intent
        on intent.id = lineage.deposit_intent_id
      where case$old$;
  v_new text := $new$from app.receiver_sms_deposit_candidates candidate
      left join lateral (
        select matched.candidate_id,matched.status
        from app.owner_manual_payment_cases matched
        where matched.payment_provider_id = candidate.payment_provider_id
          and matched.reference_fingerprint = candidate.reference_fingerprint
        limit 1
      ) owner_case on true
      left join lateral (
        select matched_intent.id,matched_intent.status
        from app.receiver_sms_settlement_lineages matched_lineage
        join app.deposit_intents matched_intent
          on matched_intent.id = matched_lineage.deposit_intent_id
        where matched_lineage.candidate_id = candidate.id
        limit 1
      ) intent on true
      where case$new$;
begin
  if pg_catalog.strpos(v_definition,'matched_lineage.candidate_id = candidate.id') > 0 then
    return;
  end if;
  if v_definition is null
    or pg_catalog.strpos(v_definition,'review_recent as materialized') = 0
    or pg_catalog.to_regclass('app.receiver_sms_candidates_owner_submitted_idx') is null
    or (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner review preselection changed before ordered lookup.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$patch$;

commit;
