-- The seven-day proof purge must not delete a candidate that is still the
-- immutable parent of a terminal rejection, fast result, Owner alert, old
-- observation, or manual credit case. One such row otherwise aborts the whole
-- fixed-size cron batch.
-- Keep the existing age, batch size, and signed payment/credit records intact.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch_telebirr_proof_retention$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.purge_expired_routine_telebirr_untrusted_proofs()'::pg_catalog.regprocedure);
  v_old text := $anchor$     where candidate.submitted_at <= pg_catalog.statement_timestamp() - interval '7 days'
     order by candidate.submitted_at, candidate.id$anchor$;
  v_new text := $replacement$     where candidate.submitted_at <= pg_catalog.statement_timestamp() - interval '7 days'
       and not exists (select 1 from app.routine_telebirr_paid_terminal_rejections terminal
         where terminal.candidate_id=candidate.id)
       and not exists (select 1 from app.routine_telebirr_fast_results result
         where result.candidate_id=candidate.id)
       and not exists (select 1 from app.routine_telebirr_fast_owner_alerts alert
         where alert.alert_code='held_review' and alert.candidate_id=candidate.id)
       and not exists (select 1 from app.owner_manual_payment_cases manual_case
         where manual_case.legacy_candidate_id=candidate.id)
       and not exists (select 1 from app.routine_telebirr_old_payment_observations old_payment
         where old_payment.candidate_id=candidate.id)
     order by candidate.submitted_at, candidate.id$replacement$;
  v_owner text;
  v_security_definer boolean;
begin
  select pg_catalog.pg_get_userbyid(routine.proowner), routine.prosecdef
    into v_owner, v_security_definer
    from pg_catalog.pg_proc routine
   where routine.oid =
     'app.purge_expired_routine_telebirr_untrusted_proofs()'::pg_catalog.regprocedure;
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null or v_owner <> 'postgres' or v_security_definer
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
       <> pg_catalog.length(v_old) then
    raise exception 'The TeleBirr proof retention function changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_telebirr_proof_retention$;

comment on function app.purge_expired_routine_telebirr_untrusted_proofs() is
  'Postgres-only fixed-batch 7-day purge of unreferenced legacy proof candidates and replay claims; retain candidates bound to immutable payment, Owner, or manual-credit audit.';
commit;
