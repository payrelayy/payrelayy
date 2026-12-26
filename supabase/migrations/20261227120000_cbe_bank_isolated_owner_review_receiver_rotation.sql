-- CBE Bank uses the same fenced KemerBet execution lane as the wallets.
-- A signed, isolated Owner-review handoff keeps its one-use claim but is no
-- longer an in-flight credit that prevents a bank receiver change.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch$
declare
  v_target regprocedure :=
    'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)'::regprocedure;
  v_definition text;
  v_old_jobs text := $old$and job.job_kind = 'execute_deposit'
        and job.status in ('queued','leased','retry_wait')$old$;
  v_new_jobs text := $new$and job.job_kind in ('execute_deposit','reconcile_execution')
        and job.status in ('queued','leased','retry_wait')$new$;
  v_old_attempts text := $old$and attempt.status in ('prepared','final_action_fenced',
          'reconciliation_required','review_required')$old$;
  v_new_attempts text := $new$and (
          attempt.status in ('prepared','final_action_fenced',
            'reconciliation_required')
          or (attempt.status = 'review_required' and not (
            attempt.routine_review_isolated
            and intent.status = 'execution_review'
            and exists (
              select 1 from app.deposit_review_cases review
              where review.deposit_intent_id = intent.id
                and review.review_kind = 'execution'
            )
          ))
        )$new$;
begin
  if (select pg_catalog.md5(prosrc) = '6f156f9bafaf84e3ed0bf27d7c74e87c'
        and proowner = 'postgres'::regrole and prosecdef
        and proconfig = array['search_path=pg_catalog, pg_temp']::text[]
      from pg_catalog.pg_proc where oid = v_target) is not true
    or (select pg_catalog.pg_get_indexdef(indexrelid) like
        '%status = ''review_required''%NOT routine_review_isolated%'
      from pg_catalog.pg_index where indexrelid =
        'app.deposit_execution_attempts_one_blocking_agent_idx'::regclass
    ) is not true then
    raise exception 'CBE Bank receiver rotation changed before isolated-review update.';
  end if;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  if (pg_catalog.length(v_definition) -
        pg_catalog.length(pg_catalog.replace(v_definition,v_old_jobs,'')))
        / pg_catalog.length(v_old_jobs) <> 1
    or (pg_catalog.length(v_definition) -
        pg_catalog.length(pg_catalog.replace(v_definition,v_old_attempts,'')))
        / pg_catalog.length(v_old_attempts) <> 1 then
    raise exception 'CBE Bank receiver rotation guard changed before update.';
  end if;
  execute pg_catalog.replace(
    pg_catalog.replace(v_definition,v_old_jobs,v_new_jobs),
    v_old_attempts,v_new_attempts);
end;
$patch$;

comment on function app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)
  is 'Owner bank receiver rotation keeps the live method state and accepts a durably isolated execution review; active execution and reconciliation work still blocks rotation.';
commit;
