-- A payment accepted before an Owner pause, or paid during a recorded pause,
-- cannot become an automatic credit when the switch is turned back on.
-- Source evidence remains separate from customer proof and the one-use claim.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create function app.owner_payment_has_pause_history(
  p_provider_code text, p_submitted_at timestamptz, p_payment_at timestamptz
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if p_provider_code is null
    or p_provider_code not in ('telebirr','cbe_birr','cbe_bank')
    or p_submitted_at is null then
    return true;
  end if;

  -- An unfinished submission is held if any pause began after it was accepted.
  -- Re-enabling the method cannot erase this historical fact. Control request
  -- rows are written in the same transaction as the switch change and use the
  -- switch-time clock, unlike the transaction-start audit timestamp.
  if exists (
    select 1 from app.owner_provider_deposit_control_requests request
    where request.provider_code=p_provider_code
      and not request.requested_enabled
      and request.recorded_at >= p_submitted_at - interval '5 seconds'
  ) or exists (
    select 1 from app.owner_deposit_availability_requests request
    where not request.requested_enabled
      and request.recorded_at >= p_submitted_at - interval '5 seconds'
  ) then return true; end if;

  -- A customer may submit after resumption using a transfer made while Off.
  -- A narrow boundary margin fails closed when clocks differ by a few seconds.
  if p_payment_at is not null and (
    exists (
      select 1 from app.owner_provider_deposit_control_requests paused
      where paused.provider_code=p_provider_code
        and not paused.requested_enabled
        and paused.recorded_at <= p_payment_at + interval '5 seconds'
        and not exists (
          select 1 from app.owner_provider_deposit_control_requests resumed
          where resumed.provider_code=p_provider_code
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )
        and not exists (
          select 1 from app.owner_deposit_availability_requests resumed
          where p_provider_code in ('telebirr','cbe_birr')
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )
    ) or exists (
      select 1 from app.owner_deposit_availability_requests paused
      where not paused.requested_enabled
        and paused.recorded_at <= p_payment_at + interval '5 seconds'
      and not exists (
        select 1 from app.owner_deposit_availability_requests resumed
        where resumed.requested_enabled
          and resumed.recorded_at > paused.recorded_at
          and resumed.recorded_at <= p_payment_at - interval '5 seconds'
      )
    )
  ) then return true; end if;

  -- Also cover a currently disabled switch if an older operator action did not
  -- record a request row. This is conservative and does not change the switch.
  if p_payment_at is not null and (
    exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code = p_provider_code and not control.enabled
        and control.changed_at <= p_payment_at + interval '5 seconds')
    or exists (select 1 from app.owner_deposit_availability control
      where control.singleton and not control.enabled
        and control.changed_at <= p_payment_at + interval '5 seconds')
  ) then return true; end if;
  return false;
end;
$$;
alter function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  owner to postgres;
revoke all on function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  to fetanagent_owner_control;

create function app.enforce_owner_pause_payment_admission()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_provider_code text;
  v_submitted_at timestamptz;
  v_payment_at timestamptz;
  v_intent_id uuid;
begin
  if tg_table_name in ('receiver_sms_deposit_candidates','cbe_bank_deposit_candidates')
    and tg_op = 'INSERT' then
    perform app.require_owner_deposit_availability();
    return new;
  end if;
  if tg_table_name = 'deposit_intents' and tg_op = 'INSERT' then
    perform app.require_owner_deposit_availability();
    if new.receiver_sms_opening_id is not null then
      select candidate.provider_code, candidate.submitted_at, sms.occurred_at
        into v_provider_code,v_submitted_at,v_payment_at
      from app.receiver_sms_intent_openings opening
      join app.receiver_sms_deposit_candidates candidate
        on candidate.id=opening.candidate_id
      join app.receiver_sms_payment_events sms
        on sms.id=opening.payment_event_id
      where opening.id=new.receiver_sms_opening_id;
    elsif new.cbe_bank_opening_id is not null then
      select 'cbe_bank',candidate.submitted_at,observation.occurred_at
        into v_provider_code,v_submitted_at,v_payment_at
      from app.cbe_bank_intent_openings opening
      join app.cbe_bank_deposit_candidates candidate
        on candidate.id=opening.candidate_id
      join app.cbe_bank_receipt_observations observation
        on observation.id=opening.observation_id
      where opening.id=new.cbe_bank_opening_id;
    end if;
    if (new.receiver_sms_opening_id is not null or new.cbe_bank_opening_id is not null)
      and app.owner_payment_has_pause_history(
        v_provider_code,v_submitted_at,v_payment_at) then
      raise exception 'This payment requires Owner review after a deposit pause.';
    end if;
    return new;
  end if;
  if tg_table_name = 'deposit_jobs' and tg_op = 'UPDATE' then
    if new.job_kind <> 'execute_deposit' or new.status <> 'leased'
      or old.status = new.status then return new; end if;
    v_intent_id := new.deposit_intent_id;
  elsif tg_table_name = 'deposit_execution_attempts' and tg_op = 'UPDATE' then
    if new.status <> 'final_action_fenced' or old.status = new.status
      then return new; end if;
    v_intent_id := new.deposit_intent_id;
  else
    return new;
  end if;
  perform app.require_owner_deposit_availability();
  select provider.code,submission.submitted_at,evidence.occurred_at
    into v_provider_code,v_submitted_at,v_payment_at
  from app.deposit_intents intent
  join app.payment_providers provider on provider.id=intent.payment_provider_id
  join app.deposit_payment_claims claim on claim.deposit_intent_id=intent.id
  join app.deposit_verification_attempts verification
    on verification.id=claim.verification_attempt_id
  join app.deposit_submissions submission
    on submission.id=verification.deposit_submission_id
  join app.provider_payment_evidence evidence
    on evidence.id=claim.provider_payment_evidence_id
  where intent.id=v_intent_id;
  if app.owner_payment_has_pause_history(
      v_provider_code,v_submitted_at,v_payment_at) then
    raise exception 'This payment requires Owner review after a deposit pause.';
  end if;
  return new;
end;
$$;
alter function app.enforce_owner_pause_payment_admission() owner to postgres;
revoke all on function app.enforce_owner_pause_payment_admission()
  from public, anon, authenticated, service_role;
create trigger receiver_sms_candidates_owner_global_pause
before insert on app.receiver_sms_deposit_candidates for each row
execute function app.enforce_owner_pause_payment_admission();
create trigger cbe_bank_candidates_owner_global_pause
before insert on app.cbe_bank_deposit_candidates for each row
execute function app.enforce_owner_pause_payment_admission();
create trigger deposit_intents_owner_global_and_history_pause
before insert on app.deposit_intents for each row
execute function app.enforce_owner_pause_payment_admission();
create trigger deposit_jobs_owner_global_and_history_pause
before update on app.deposit_jobs for each row
execute function app.enforce_owner_pause_payment_admission();
create trigger deposit_attempts_owner_global_and_history_pause
before update on app.deposit_execution_attempts for each row
execute function app.enforce_owner_pause_payment_admission();

-- Stop zero-attempt jobs while the Owner's Off transaction is still open.
-- Jobs already leased are handled by the existing pre-action cancellation and
-- one-shot fence; they are never declared safe merely because a switch changed.
create function app.quarantine_owner_paused_unstarted_jobs()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_job app.deposit_jobs%rowtype;
  v_provider_code text;
  v_bank_job app.cbe_bank_lookup_jobs%rowtype;
begin
  if old.enabled is distinct from true or new.enabled is distinct from false
    then return new; end if;
  if tg_table_name='owner_provider_deposit_controls' then
    v_provider_code := new.provider_code;
  end if;
  for v_job in
    select job.* from app.deposit_jobs job
    join app.deposit_intents intent on intent.id=job.deposit_intent_id
    join app.payment_providers provider on provider.id=intent.payment_provider_id
    where job.job_kind='execute_deposit'
      and job.status in ('queued','retry_wait') and job.attempt_count=0
      and intent.status='execution_pending'
      and (tg_table_name='owner_deposit_availability'
        or provider.code=v_provider_code)
    order by job.created_at,job.id
    for update of job skip locked
  loop
    if exists (select 1 from app.deposit_execution_attempts attempt
      where attempt.deposit_job_id=v_job.id) then continue; end if;
    update app.deposit_jobs job
      set status='cancelled',last_error_code='owner_pause_before_action'
      where job.id=v_job.id and job.status in ('queued','retry_wait');
    update app.deposit_intents intent set status='execution_review'
      where intent.id=v_job.deposit_intent_id and intent.status='execution_pending';
    if not found then raise exception 'Paused job intent changed.'; end if;
    insert into app.deposit_review_cases
      (deposit_intent_id,review_kind,reason_code)
      values(v_job.deposit_intent_id,'execution','owner_pause_before_action')
      on conflict (deposit_intent_id,review_kind)
        where status in ('open','assigned') do nothing;
  end loop;
  if tg_table_name='owner_deposit_availability' or v_provider_code='cbe_bank' then
    for v_bank_job in
      select lookup.* from app.cbe_bank_lookup_jobs lookup
      where lookup.status in ('queued','retry_wait','verified')
      order by lookup.updated_at,lookup.candidate_id
      for update of lookup skip locked
    loop
      insert into app.cbe_bank_review_holds(candidate_id,reason_code)
        values(v_bank_job.candidate_id,'owner_pause') on conflict do nothing;
      update app.cbe_bank_lookup_jobs lookup
        set status='held_review',last_reason='owner_pause',
          updated_at=pg_catalog.clock_timestamp()
        where lookup.candidate_id=v_bank_job.candidate_id
          and lookup.status='verified';
    end loop;
  end if;
  return new;
end;
$$;
alter function app.quarantine_owner_paused_unstarted_jobs() owner to postgres;
revoke all on function app.quarantine_owner_paused_unstarted_jobs()
  from public, anon, authenticated, service_role;
create trigger owner_method_pause_quarantine_unstarted_jobs
after update of enabled on app.owner_provider_deposit_controls for each row
execute function app.quarantine_owner_paused_unstarted_jobs();
create trigger owner_global_pause_quarantine_unstarted_jobs
after update of enabled on app.owner_deposit_availability for each row
execute function app.quarantine_owner_paused_unstarted_jobs();

-- A new wallet SMS match that was paid during Off is explicitly review-only.
create function app.hold_receiver_sms_match_after_owner_pause()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare v_candidate app.receiver_sms_deposit_candidates%rowtype;
declare v_payment_at timestamptz;
begin
  select * into v_candidate from app.receiver_sms_deposit_candidates candidate
    where candidate.id=new.candidate_id;
  select event.occurred_at into v_payment_at
    from app.receiver_sms_payment_events event where event.id=new.payment_event_id;
  if app.owner_payment_has_pause_history(
      v_candidate.provider_code,v_candidate.submitted_at,v_payment_at) then
    new.disposition := 'held_review';
  end if;
  return new;
end;
$$;
alter function app.hold_receiver_sms_match_after_owner_pause() owner to postgres;
revoke all on function app.hold_receiver_sms_match_after_owner_pause()
  from public, anon, authenticated, service_role;
create trigger receiver_sms_matches_owner_pause
before insert on app.receiver_sms_payment_matches for each row
execute function app.hold_receiver_sms_match_after_owner_pause();

-- Keep historical ready matches from being settled after a later pause.
do $wallet_settlement_patch$
declare v_source text := pg_catalog.pg_get_functiondef(
  'app.finalize_receiver_sms_match(uuid)'::pg_catalog.regprocedure);
v_old text := '  v_intent_id := pg_catalog.gen_random_uuid();';
v_new text :=
  '  if app.owner_payment_has_pause_history(v_candidate.provider_code,'
    || 'v_candidate.submitted_at,v_event.occurred_at) then'
    || E'\n' || '    return;'
    || E'\n' || '  end if;'
    || E'\n' || v_old;
begin
  if (pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,'')))
    <> pg_catalog.length(v_old) then
    raise exception 'Wallet settlement changed before Owner pause patch.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$wallet_settlement_patch$;

-- A verified CBE receipt is retained as source evidence, but is held before
-- the one-use claim when the payment was made during Off or a pause intervened.
alter table app.cbe_bank_review_holds
  drop constraint cbe_bank_review_holds_reason_code_check;
alter table app.cbe_bank_review_holds
  add constraint cbe_bank_review_holds_reason_code_check check (reason_code in (
    'source_unavailable','receipt_unreadable','receipt_conflict','receiver_mismatch',
    'confirmed_wrong_receiver','old_receiver','payment_stale','payment_future','duplicate_reference',
    'policy_unavailable','settlement_failed','amount_out_of_range',
    'amount_conflict','payment_not_found','reference_reused','owner_pause'));
do $bank_lookup_patch$
declare v_source text := pg_catalog.pg_get_functiondef(
  'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
v_old text := '      if p_result_kind = ''old_receiver''';
v_new text :=
  '      if p_amount_minor between 2500 and 2500000'
    || ' and p_occurred_at <= v_now'
    || ' and app.owner_payment_has_pause_history(''cbe_bank'','
    || 'v_candidate.submitted_at,p_occurred_at) then'
    || E'\n' || '        v_hold_reason := ''owner_pause'';'
    || E'\n' || '      elsif p_result_kind = ''old_receiver''';
begin
  if (pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,'')))
    <> pg_catalog.length(v_old) then
    raise exception 'CBE Bank lookup changed before Owner pause patch.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_lookup_patch$;

-- An in-flight source lookup can finish after the Owner switches Off. Keep a
-- valid receipt as evidence; route a missing or unreadable result to review.
do $bank_unavailable_pause_patch$
declare v_source text := pg_catalog.pg_get_functiondef(
  'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)'::pg_catalog.regprocedure);
v_old text := '  if v_hold_reason is not null then';
v_new text :=
  '  if p_result_kind in (''not_found_yet'',''unavailable'')'
  || E'\n' || '    and app.owner_payment_has_pause_history(''cbe_bank'','
    || 'v_candidate.submitted_at,null) then'
  || E'\n' || '    v_hold_reason := ''owner_pause'';'
  || E'\n' || '  end if;'
  || E'\n' || v_old;
begin
  if (pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,'')))
    <> pg_catalog.length(v_old) then
    raise exception 'CBE Bank lookup completion changed before pause patch.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_unavailable_pause_patch$;

-- A receipt verified just before Off can still be waiting for settlement.
do $bank_settlement_patch$
declare v_source text := pg_catalog.pg_get_functiondef(
  'app.finalize_cbe_bank_verified_candidate(uuid)'::pg_catalog.regprocedure);
v_old text := '  v_now := pg_catalog.clock_timestamp();';
v_new text := v_old || E'\n'
  || '  if v_job.status = ''verified'' and v_observation.id is not null'
  || E'\n' || '    and app.owner_payment_has_pause_history(''cbe_bank'','
    || 'v_candidate.submitted_at,v_observation.occurred_at) then'
  || E'\n' || '    insert into app.cbe_bank_review_holds(candidate_id,reason_code)'
  || E'\n' || '      values(p_candidate_id,''owner_pause'') on conflict do nothing;'
  || E'\n' || '    update app.cbe_bank_lookup_jobs set status=''held_review'','
    || 'last_reason=''owner_pause'',updated_at=v_now'
  || E'\n' || '      where candidate_id=p_candidate_id and status=''verified'';'
  || E'\n' || '    return;'
  || E'\n' || '  end if;';
begin
  if (pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,'')))
    <> pg_catalog.length(v_old) then
    raise exception 'CBE Bank settlement changed before Owner pause patch.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_settlement_patch$;

-- Apply the same fence to unfinished work from already recorded Off periods,
-- including the method that is Off when this migration is installed.
do $pause_backfill$
declare
  v_job app.deposit_jobs%rowtype;
  v_bank_job app.cbe_bank_lookup_jobs%rowtype;
begin
  for v_job in
    select job.* from app.deposit_jobs job
    join app.deposit_intents intent on intent.id=job.deposit_intent_id
    join app.payment_providers provider on provider.id=intent.payment_provider_id
    join app.deposit_payment_claims claim on claim.deposit_intent_id=intent.id
    join app.deposit_verification_attempts verification
      on verification.id=claim.verification_attempt_id
    join app.deposit_submissions submission
      on submission.id=verification.deposit_submission_id
    join app.provider_payment_evidence evidence
      on evidence.id=claim.provider_payment_evidence_id
    where job.job_kind='execute_deposit' and job.status in ('queued','retry_wait')
      and job.attempt_count=0 and intent.status='execution_pending'
      and provider.code in ('telebirr','cbe_birr','cbe_bank')
      and app.owner_payment_has_pause_history(
        provider.code,submission.submitted_at,evidence.occurred_at)
    order by job.created_at,job.id
    for update of job skip locked
  loop
    if exists (select 1 from app.deposit_execution_attempts attempt
      where attempt.deposit_intent_id=v_job.deposit_intent_id) then continue; end if;
    update app.deposit_jobs set status='cancelled',
      last_error_code='owner_pause_before_action' where id=v_job.id;
    update app.deposit_intents set status='execution_review'
      where id=v_job.deposit_intent_id and status='execution_pending';
    if not found then raise exception 'Historical paused intent changed.'; end if;
    insert into app.deposit_review_cases(deposit_intent_id,review_kind,reason_code)
      values(v_job.deposit_intent_id,'execution','owner_pause_before_action')
      on conflict (deposit_intent_id,review_kind)
        where status in ('open','assigned') do nothing;
  end loop;
  for v_bank_job in
    select lookup.* from app.cbe_bank_lookup_jobs lookup
    join app.cbe_bank_deposit_candidates candidate
      on candidate.id=lookup.candidate_id
    left join app.cbe_bank_receipt_observations observation
      on observation.candidate_id=candidate.id
    where lookup.status in ('queued','retry_wait','verified')
      and app.owner_payment_has_pause_history(
        'cbe_bank',candidate.submitted_at,observation.occurred_at)
    order by lookup.updated_at,lookup.candidate_id
    for update of lookup skip locked
  loop
    insert into app.cbe_bank_review_holds(candidate_id,reason_code)
      values(v_bank_job.candidate_id,'owner_pause') on conflict do nothing;
    update app.cbe_bank_lookup_jobs set status='held_review',
      last_reason='owner_pause',updated_at=pg_catalog.clock_timestamp()
      where candidate_id=v_bank_job.candidate_id
        and status in ('queued','retry_wait','verified');
  end loop;
end;
$pause_backfill$;

comment on function app.owner_payment_has_pause_history(text,timestamptz,timestamptz) is
  'Historical Owner Off intervals and interrupted submissions are immutable automatic-credit vetoes; current switches remain independent.';
commit;
