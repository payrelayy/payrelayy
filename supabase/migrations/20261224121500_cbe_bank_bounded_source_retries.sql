-- Give a slow bank PDF more chances within the existing five-minute source window.
-- Two consecutive 404/410 results still close a new invalid FT immediately.
-- This changes only source scheduling; settlement, one-use claims and the
-- Companion final-action fence are unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

alter table app.cbe_bank_lookup_jobs
  drop constraint cbe_bank_lookup_jobs_attempt_count_check;
alter table app.cbe_bank_lookup_jobs
  add constraint cbe_bank_lookup_jobs_attempt_count_check
  check (attempt_count between 0 and 20);

do $bank_lookup_claim$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_cbe_bank_lookup_job()'::pg_catalog.regprocedure);
  v_old text := '      and job.attempt_count < 12';
  v_new text := '      and job.attempt_count < 20';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank lookup claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_lookup_claim$;

do $bank_lookup_completion$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old_limit text := '    if v_job.attempt_count < 12';
  v_new_limit text := '    if v_job.attempt_count < 20';
  v_old_delay text := '      v_delay_seconds := least(60, 5 * v_job.attempt_count);';
  v_new_delay text := '      v_delay_seconds := least(20, 5 * v_job.attempt_count);';
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_limit,''))
      <> pg_catalog.length(v_old_limit)
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old_delay,''))
      <> pg_catalog.length(v_old_delay) then
    raise exception 'The reviewed CBE Bank lookup completion changed.';
  end if;
  execute pg_catalog.replace(
    pg_catalog.replace(v_source,v_old_limit,v_new_limit),
    v_old_delay,v_new_delay);
end;
$bank_lookup_completion$;

commit;
