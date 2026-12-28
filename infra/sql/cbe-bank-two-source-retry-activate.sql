-- Disposable-test activation fixture. Do not apply this from the first
-- production release: its migration workflow applies every pending file.
-- Move it into supabase/migrations only after the source-aware worker is
-- deployed and older workers have drained. Financial switches stay unchanged.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='20s';

-- Block a concurrent claim while checking the cutover boundary. Any active
-- lease means an older worker could complete under the new policy.
lock table app.cbe_bank_lookup_jobs in share row exclusive mode nowait;
do $drained$
begin
  if session_user<>'postgres' or current_user<>'postgres'
    or exists (select 1 from app.cbe_bank_lookup_jobs job
      where job.status='leased') then
    raise exception 'CBE Bank lookup workers must drain before activation.';
  end if;
end;
$drained$;

update app.cbe_bank_two_source_retry_control
  set enabled=true,enabled_at=pg_catalog.clock_timestamp()
  where singleton and not enabled;
do $control$
begin
  if not exists (select 1 from app.cbe_bank_two_source_retry_control control
      where control.singleton and control.enabled
        and control.enabled_at is not null) then
    raise exception 'CBE Bank two-source retry control is unavailable.';
  end if;
end;
$control$;

-- Revoking both old claim signatures is essential: an old worker otherwise
-- falls back from v2 to legacy and could read a source-switched PDF job as v2.
revoke execute on function app.claim_cbe_bank_lookup_job()
  from fetanagent_cbe_bank_lookup;
revoke execute on function app.claim_cbe_bank_lookup_job_v2()
  from fetanagent_cbe_bank_lookup;
grant execute on function app.claim_cbe_bank_lookup_job_v3()
  to fetanagent_cbe_bank_lookup;
grant execute on function
  app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
    uuid,text,text,text,text,smallint,smallint,text)
  to fetanagent_player_actions;
grant execute on function
  app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
    uuid,text,text,text,text,smallint,smallint,text,text,text)
  to fetanagent_player_actions;
grant execute on function
  app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)
  to fetanagent_player_actions;

commit;
