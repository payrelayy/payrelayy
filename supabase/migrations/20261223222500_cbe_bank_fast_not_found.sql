-- Two consecutive negative bank lookups close a new FT promptly. A timeout,
-- malformed response, or receiver rotation cannot become a negative verdict.
-- Existing submissions retain their previous timing and notification rules.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_fast_not_found_cutover (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null
);
insert into app.cbe_bank_fast_not_found_cutover(singleton,enabled_at)
values(true,pg_catalog.clock_timestamp());
alter table app.cbe_bank_fast_not_found_cutover owner to postgres;
alter table app.cbe_bank_fast_not_found_cutover enable row level security;
alter table app.cbe_bank_fast_not_found_cutover force row level security;
revoke all on app.cbe_bank_fast_not_found_cutover
  from public, anon, authenticated, service_role;

-- Keep the existing source lease, receiver review, and five-minute handling
-- of unavailable results. Only a second consecutive negative result closes.
do $fast_negative_lookup$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
  v_old text := '    if v_job.attempt_count < 12';
  v_new text := $replacement$    if p_result_kind = 'not_found_yet'
      and v_job.last_reason = 'not_found_yet'
      and v_candidate.submitted_at >= (select cutover.enabled_at
        from app.cbe_bank_fast_not_found_cutover cutover where cutover.singleton)
      and exists (select 1 from app.receiver_accounts receiver
        where receiver.id = v_candidate.receiver_account_id
          and receiver.version = v_candidate.receiver_account_version
          and receiver.status = 'active' and receiver.retired_at is null) then
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(p_candidate_id,'payment_not_found')
        on conflict(candidate_id) do nothing;
      update app.cbe_bank_lookup_jobs job set status = 'held_review',
        lease_token = null, lease_expires_at = null, updated_at = v_now,
        last_reason = 'payment_not_found_twice'
        where job.candidate_id = p_candidate_id;
      return 'held_review';
    end if;
    if v_job.attempt_count < 12$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank lookup completion changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$fast_negative_lookup$;

-- The existing final customer wording already says to check the reference.
-- Do not wait for the general 70-minute inconclusive-review window once the
-- bank has returned two consecutive negatives for a new submission.
do $fast_negative_message$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_old text := $old$or (lineage.candidate_id is null and lookup.status = 'held_review'
        and candidate.submitted_at <= v_now - interval '70 minutes'))$old$;
  v_new text := $replacement$or (lineage.candidate_id is null and lookup.status = 'held_review'
        and (candidate.submitted_at <= v_now - interval '70 minutes'
          or (lookup.last_reason = 'payment_not_found_twice'
            and candidate.submitted_at >= (select cutover.enabled_at
              from app.cbe_bank_fast_not_found_cutover cutover where cutover.singleton)))))$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank notification claim changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$fast_negative_message$;

-- A repeated FT receives the existing closed-payment reply once its first
-- submission has the durable two-negative decision. No claim or credit runs.
do $fast_negative_duplicate$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_old text := $old$and v_first.submitted_at <= pg_catalog.clock_timestamp() - interval '70 minutes'$old$;
  v_new text := $replacement$and (v_first.submitted_at <= pg_catalog.clock_timestamp() - interval '70 minutes'
        or (lookup.last_reason = 'payment_not_found_twice'
          and v_first.submitted_at >= (select cutover.enabled_at
            from app.cbe_bank_fast_not_found_cutover cutover where cutover.singleton)))$replacement$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The reviewed CBE Bank duplicate state changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$fast_negative_duplicate$;

commit;
