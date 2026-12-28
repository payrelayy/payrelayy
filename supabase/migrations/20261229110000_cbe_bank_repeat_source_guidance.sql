-- Classify a customer's explicit retry of an unavailable CBE Bank source so
-- Telegram can repeat useful guidance without changing the bank lookup cycle.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch_repeat_source_guidance$
declare
  v_signature pg_catalog.regprocedure :=
    'app.resume_telegram_cbe_bank_unavailable_candidate(uuid,text,text,text,text,text)'::pg_catalog.regprocedure;
  v_source text;
  v_definition text;
  v_old text := E'  return query select v_candidate.id,''pending_lookup''::text,\n    v_candidate.submitted_at,false,''none''::text;\nend;';
  v_new text := E'  -- The job snapshot still describes the sources that failed before this\n  -- permitted explicit retry. A settled or Owner-resolved payment took the\n  -- non-retry path above and keeps its existing duplicate disposition.\n  v_disposition:=case\n    when v_job.pdf_exhausted and v_job.v2_exhausted\n      then ''both_sources_unavailable''\n    when v_job.source_kind=''pdf'' and p_source_kind=''pdf''\n      and v_job.pdf_exhausted then ''pdf_alternate_needed''\n    when v_job.source_kind=''v2'' and p_source_kind=''v2''\n      and v_job.v2_exhausted then ''v2_alternate_needed''\n    else ''none'' end;\n  return query select v_candidate.id,''pending_lookup''::text,\n    v_candidate.submitted_at,false,v_disposition;\nend;';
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
    raise exception 'The reviewed CBE Bank retry source changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
  if (select routine.prosrc from pg_catalog.pg_proc routine
      where routine.oid=v_signature)
      is distinct from pg_catalog.replace(v_source,v_old,v_new) then
    raise exception 'The CBE Bank retry guidance patch is incomplete.';
  end if;
end;
$patch_repeat_source_guidance$;
commit;
