-- Select only the approved wallet rows needed for the requested page before
-- building their full Owner display. Pending and rejected paths are unchanged.
-- The expensive projection previously ran across thousands of executed rows.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.list_owner_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text;
  v_new text;
begin
  if pg_catalog.strpos(v_definition,'approved_recent as materialized') > 0 then
    return;
  end if;
  if v_definition is null
    or pg_catalog.strpos(v_definition,
      'case when intent.status = ''execution_review'' and app.owner_history_approved_credit(intent.id)') = 0
    or pg_catalog.strpos(v_definition,'paged as materialized') = 0 then
    raise exception 'Owner submitted-payment projection changed before page optimization.';
  end if;

  v_old := 'with submissions as (';
  v_new := $new$with approved_recent as materialized (
      select candidate.id
      from app.receiver_sms_deposit_candidates candidate
      left join app.receiver_sms_settlement_lineages lineage
        on lineage.candidate_id = candidate.id
      left join app.deposit_intents intent
        on intent.id = lineage.deposit_intent_id
      left join app.owner_manual_payment_cases owner_case
        on owner_case.payment_provider_id = candidate.payment_provider_id
          and owner_case.reference_fingerprint = candidate.reference_fingerprint
      where intent.status = 'executed'
        or (owner_case.candidate_id = candidate.id
          and owner_case.status = 'manually_credited')
        or (intent.status = 'execution_review'
          and app.owner_history_approved_credit(intent.id))
      order by candidate.submitted_at desc,candidate.id desc
      limit p_limit + p_offset
    ), approved_legacy_recent as materialized (
      select legacy.id
      from app.routine_telebirr_old_payment_observations observation
      join app.routine_telebirr_untrusted_proof_requests legacy
        on legacy.id = observation.candidate_id
          and legacy.origin_channel = 'telegram'
      join app.owner_manual_payment_cases owner_case
        on owner_case.payment_provider_id = observation.payment_provider_id
          and owner_case.reference_fingerprint = observation.reference_fingerprint
          and owner_case.legacy_candidate_id = legacy.id
          and owner_case.status = 'manually_credited'
      order by legacy.submitted_at desc,legacy.id desc
      limit p_limit + p_offset
    ), submissions as ($new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner submitted-payment CTE changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition,v_old,v_new);

  v_old := $old$and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint
      union all$old$;
  v_new := $new$and evidence.canonical_reference_fingerprint = candidate.reference_fingerprint
      where p_status <> 'approved'
        or candidate.id in (select id from approved_recent)
      union all$new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner wallet submission branch changed.';
  end if;
  v_definition := pg_catalog.replace(v_definition,v_old,v_new);

  v_old := $old$and opening.reference_fingerprint = observation.reference_fingerprint
    ), classified as ($old$;
  v_new := $new$and opening.reference_fingerprint = observation.reference_fingerprint
      where p_status <> 'approved'
        or legacy.id in (select id from approved_legacy_recent)
    ), classified as ($new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner legacy submission branch changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$patch$;

commit;
