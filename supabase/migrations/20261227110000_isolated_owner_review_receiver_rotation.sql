-- A signed handoff to Owner review is no longer an in-flight credit. Keep its
-- claim and final-action fence immutable while allowing a new wallet receiver.
-- Active execution/reconciliation jobs and non-isolated attempts still veto a
-- live rotation. No payment or provider switch changes here.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $preflight$
begin
  if (select pg_catalog.md5(prosrc) = '417cb08b54af91482959fab4d9ab86e8'
        and proowner = 'postgres'::regrole and prosecdef
        and proconfig = array['search_path=pg_catalog']::text[]
      from pg_catalog.pg_proc
      where oid = 'app.require_owner_receiver_live_rotation(text)'::regprocedure
     ) is not true
    or (select pg_catalog.pg_get_indexdef(indexrelid) like
        '%status = ''review_required''%NOT routine_review_isolated%'
        from pg_catalog.pg_index
        where indexrelid =
          'app.deposit_execution_attempts_one_blocking_agent_idx'::regclass
       ) is not true then
    raise exception 'Owner receiver rotation guard changed before isolated-review update.';
  end if;
end;
$preflight$;

create or replace function app.require_owner_receiver_live_rotation(p_provider_code text)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare v_provider_id uuid;
begin
  if session_user not in ('postgres', 'fetanagent_owner_control_runtime')
    or p_provider_code not in ('telebirr', 'cbe_birr') then
    raise exception using errcode = '42501',
      message = 'The receiver change is unavailable.';
  end if;
  perform 1 from app.owner_provider_deposit_controls control
    where control.provider_code = p_provider_code for update;
  if not found then raise exception 'The provider control is unavailable.'; end if;
  select provider.id into v_provider_id from app.payment_providers provider
    where provider.code = p_provider_code and provider.status = 'active';
  if v_provider_id is null then raise exception 'The provider is unavailable.'; end if;
  if exists (
      select 1 from app.deposit_jobs job
      join app.deposit_intents intent on intent.id = job.deposit_intent_id
      where intent.payment_provider_id = v_provider_id
        and job.job_kind in ('execute_deposit', 'reconcile_execution')
        and job.status in ('queued','leased','retry_wait')
    ) or exists (
      select 1 from app.deposit_execution_attempts attempt
      join app.deposit_intents intent on intent.id = attempt.deposit_intent_id
      where intent.payment_provider_id = v_provider_id
        and (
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
        )
    ) then
    raise exception 'Resolve this provider''s in-flight credit before changing its receiver.';
  end if;
end;
$$;

comment on function app.require_owner_receiver_live_rotation(text) is
  'Allows live wallet receiver rotation past a terminal, signed Owner-review handoff only. Active jobs, unfenced work and non-isolated uncertain credits still block; existing claims and fences remain immutable.';
commit;
