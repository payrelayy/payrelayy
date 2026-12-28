-- Keep alternate-source advice available for every fresh customer message,
-- including a message received while an earlier explicit retry is in flight.
-- This changes only the reply disposition. The existing retry gate remains the
-- sole place that queues another two-read bank lookup.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch_repeat_guidance$
declare
  v_signature pg_catalog.regprocedure :=
    'app.resume_telegram_cbe_bank_unavailable_candidate(uuid,text,text,text,text,text)'::pg_catalog.regprocedure;
  v_source text;
  v_definition text;
  v_old text := $old$  if not v_can_retry then
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    if v_disposition='none' and v_job.status='held_review'
      and v_job.last_reason='source_unavailable' then
      v_disposition:='owner_review';
    end if;
    return query select v_candidate.id,'pending_lookup'::text,
      v_candidate.submitted_at,false,v_disposition;
    return;
  end if;$old$;
  v_new text := $new$  if not v_can_retry then
    v_disposition:=app.cbe_bank_duplicate_state(v_candidate.id);
    -- The one-time outcome rows are durable evidence that a source already
    -- failed twice. A new retry clears that source's exhausted flag while its
    -- job is queued, leased, or waiting for the second read. Neither a repeat
    -- message nor this projection queues an additional read.
    if v_disposition='none' and v_job.candidate_id is not null
      and v_now<v_candidate.submitted_at+interval '1 hour'
      and (v_job.status in ('queued','leased','retry_wait')
        or (v_job.status='held_review'
          and v_job.last_reason='source_unavailable'))
      and exists (select 1 from app.cbe_bank_review_holds hold
        where hold.candidate_id=v_candidate.id
          and hold.reason_code='source_unavailable')
      and not exists (select 1 from app.cbe_bank_receipt_observations observation
        where observation.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id=v_candidate.id)
      and not exists (select 1 from app.cbe_bank_intent_openings opening
        where opening.candidate_id=v_candidate.id)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=v_candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=v_candidate.payment_provider_id
          and credit.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions decision
        where decision.payment_provider_id=v_candidate.payment_provider_id
          and decision.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions decision
        where decision.payment_provider_id=v_candidate.payment_provider_id
          and decision.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_unavailable_resolutions decision
        where decision.payment_provider_id=v_candidate.payment_provider_id
          and decision.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=v_candidate.payment_provider_id
          and owner_case.reference_fingerprint=p_reference_fingerprint)
      and not exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
        where delivery.bank_candidate_id=v_candidate.id
          and delivery.notification_stage='final')
      and not app.owner_payment_has_pause_history(
        'cbe_bank',v_candidate.submitted_at,null) then
      v_disposition:=case
        when (v_job.pdf_exhausted and v_job.v2_exhausted)
          or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
            where delivery.bank_candidate_id=v_candidate.id
              and delivery.notification_stage='cbe_bank_support_unavailable')
          then 'both_sources_unavailable'
        when p_source_kind='pdf' and (v_job.pdf_exhausted
          or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
            where delivery.bank_candidate_id=v_candidate.id
              and delivery.notification_stage='cbe_bank_pdf_alternate'))
          then 'pdf_alternate_needed'
        when p_source_kind='v2' and (v_job.v2_exhausted
          or exists (select 1 from app.telegram_deposit_outcome_deliveries delivery
            where delivery.bank_candidate_id=v_candidate.id
              and delivery.notification_stage='cbe_bank_v2_alternate'))
          then 'v2_alternate_needed'
        else 'none' end;
    end if;
    if v_disposition='none' and v_job.status='held_review'
      and v_job.last_reason='source_unavailable' then
      v_disposition:='owner_review';
    end if;
    return query select v_candidate.id,'pending_lookup'::text,
      v_candidate.submitted_at,false,v_disposition;
    return;
  end if;$new$;
begin
  select routine.prosrc,pg_catalog.pg_get_functiondef(routine.oid)
    into v_source,v_definition from pg_catalog.pg_proc routine
    where routine.oid=v_signature
      and routine.proowner='postgres'::pg_catalog.regrole
      and routine.prosecdef and routine.prokind='f';
  if v_source is null
    or pg_catalog.length(v_source)-
      pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <>pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank repeat path changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
  if (select routine.prosrc from pg_catalog.pg_proc routine
      where routine.oid=v_signature)
      is distinct from pg_catalog.replace(v_source,v_old,v_new) then
    raise exception 'The CBE Bank repeat guidance patch is incomplete.';
  end if;
end;
$patch_repeat_guidance$;
commit;
