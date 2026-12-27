-- Owner Pending and Rejected lists only need the newest page of wallet rows.
-- Find that page using the existing status rules, then build full details for
-- those rows. This removes thousands of old duplicate checks per refresh.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

create index if not exists receiver_sms_candidates_owner_submitted_idx
  on app.receiver_sms_deposit_candidates (submitted_at desc, id desc);

do $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.list_owner_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text;
  v_new text;
begin
  if pg_catalog.strpos(v_definition,'review_recent as materialized') > 0 then
    return;
  end if;
  if v_definition is null
    or pg_catalog.strpos(v_definition,'approved_recent as materialized') = 0
    or pg_catalog.strpos(v_definition,'paged as materialized') = 0 then
    raise exception 'Owner submitted-payment projection changed before review paging.';
  end if;

  v_old := '    ), submissions as (';
  v_new := $new$    ), review_recent as materialized (
      select candidate.id
      from app.receiver_sms_deposit_candidates candidate
      left join app.owner_manual_payment_cases owner_case
        on owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint
      left join app.receiver_sms_settlement_lineages lineage
        on lineage.candidate_id = candidate.id
      left join app.deposit_intents intent
        on intent.id = lineage.deposit_intent_id
      where case
        when (owner_case.candidate_id = candidate.id
            and owner_case.status = 'manually_credited')
          or intent.status = 'executed'
          or (intent.status = 'execution_review'
            and app.owner_history_approved_credit(intent.id))
          then 'approved'
        when owner_case.candidate_id = candidate.id
          and owner_case.status = 'rejected' then 'rejected'
        when (case when owner_case.candidate_id = candidate.id
            then owner_case.status else null::text end) is null
          and intent.status is null
          and app.receiver_sms_duplicate_state(candidate.id) <> 'none'
          then 'rejected'
        else 'pending' end = p_status
      order by candidate.submitted_at desc,candidate.id desc
      limit p_limit + p_offset
    ), review_legacy_recent as materialized (
      select legacy.id
      from app.routine_telebirr_old_payment_observations observation
      join app.routine_telebirr_untrusted_proof_requests legacy
        on legacy.id = observation.candidate_id
          and legacy.origin_channel = 'telegram'
      left join app.owner_manual_payment_cases owner_case
        on owner_case.payment_provider_id = observation.payment_provider_id
          and owner_case.reference_fingerprint = observation.reference_fingerprint
      where case
        when owner_case.legacy_candidate_id = legacy.id
          and owner_case.status = 'manually_credited' then 'approved'
        when owner_case.legacy_candidate_id = legacy.id
          and owner_case.status = 'rejected' then 'rejected'
        else 'pending' end = p_status
      order by legacy.submitted_at desc,legacy.id desc
      limit p_limit + p_offset
    ), submissions as ($new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner submitted-payment CTE boundary changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition,v_old,v_new);

  v_old := $old$where p_status <> 'approved'
        or candidate.id in (select id from approved_recent)
      union all$old$;
  v_new := $new$where (p_status <> 'approved'
          or candidate.id in (select id from approved_recent))
        and (p_status = 'approved'
          or candidate.id in (select id from review_recent))
      union all$new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner wallet page filter changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition,v_old,v_new);

  v_old := $old$where p_status <> 'approved'
        or legacy.id in (select id from approved_legacy_recent)
    ), classified as ($old$;
  v_new := $new$where (p_status <> 'approved'
          or legacy.id in (select id from approved_legacy_recent))
        and (p_status = 'approved'
          or legacy.id in (select id from review_legacy_recent))
    ), classified as ($new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner legacy page filter changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$patch$;

commit;
