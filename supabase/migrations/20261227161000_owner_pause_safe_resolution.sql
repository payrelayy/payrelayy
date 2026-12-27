-- Reuse existing Owner cases and customer outcomes for paused payments.
-- A zero-attempt job cancelled by the pause is as safe to resolve as a
-- prepared attempt cancelled before its final action. A lease, fence, or
-- uncertain attempt never satisfies these Owner checks.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create function app.owner_candidate_requires_pause_review(
  p_actor_auth_user_id uuid,p_provider_code text,p_candidate_id uuid
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
declare v_submitted_at timestamptz;
declare v_payment_at timestamptz;
declare v_provider_code text;
begin
  if session_user <> 'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_candidate_id is null
    or p_provider_code not in ('wallet','telebirr','cbe_birr','cbe_bank')
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id=p_actor_auth_user_id
        and owner_user.role='owner' and owner_user.status='active') then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  if p_provider_code='cbe_bank' then
    v_provider_code := 'cbe_bank';
    select candidate.submitted_at,observation.occurred_at
      into v_submitted_at,v_payment_at
      from app.cbe_bank_deposit_candidates candidate
      left join app.cbe_bank_receipt_observations observation
        on observation.candidate_id=candidate.id
      where candidate.id=p_candidate_id;
  else
    select candidate.provider_code,candidate.submitted_at,sms.occurred_at
      into v_provider_code,v_submitted_at,v_payment_at
      from app.receiver_sms_deposit_candidates candidate
      left join app.receiver_sms_payment_events sms
        on sms.provider_code=candidate.provider_code
          and sms.reference_fingerprint=candidate.reference_fingerprint
      where candidate.id=p_candidate_id
        and (p_provider_code='wallet' or candidate.provider_code=p_provider_code);
  end if;
  if v_submitted_at is null then raise exception 'The submitted payment is unavailable.'; end if;
  return app.owner_payment_has_pause_history(
    v_provider_code,v_submitted_at,v_payment_at);
end;
$$;
alter function app.owner_candidate_requires_pause_review(uuid,text,uuid)
  owner to postgres;
revoke all on function app.owner_candidate_requires_pause_review(uuid,text,uuid)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.owner_candidate_requires_pause_review(uuid,text,uuid)
  to fetanagent_owner_control;

do $wallet_stopped_patch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.owner_can_record_stopped_credit(uuid,uuid)'::pg_catalog.regprocedure);
  v_old text := $old$      and exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and attempt.deposit_job_id = execution_job.id
          and attempt.status = 'cancelled_before_action'
          and attempt.final_action_fenced_at is null
          and attempt.reconciliation_required_at is null)$old$;
  v_new text := $new$      and (exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and attempt.deposit_job_id = execution_job.id
          and attempt.status = 'cancelled_before_action'
          and attempt.final_action_fenced_at is null
          and attempt.reconciliation_required_at is null)
        or (execution_job.attempt_count = 0
          and execution_job.status = 'cancelled'
          and not exists (select 1 from app.deposit_execution_attempts attempt
            where attempt.deposit_intent_id = intent.id)))$new$;
begin
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <> pg_catalog.length(v_old) then
    raise exception 'Wallet stopped-credit eligibility changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$wallet_stopped_patch$;

do $bank_stopped_patch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.owner_can_resolve_cbe_bank_stopped_payment(uuid,uuid)'::pg_catalog.regprocedure);
  v_attempt_count text := '      and execution_job.attempt_count > 0';
  v_old text := $old$      and exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and attempt.deposit_job_id = execution_job.id
          and attempt.status = 'cancelled_before_action'
          and attempt.final_action_fenced_at is null
          and attempt.reconciliation_required_at is null)$old$;
  v_new text := $new$      and (exists (select 1 from app.deposit_execution_attempts attempt
        where attempt.deposit_intent_id = intent.id
          and attempt.deposit_job_id = execution_job.id
          and attempt.status = 'cancelled_before_action'
          and attempt.final_action_fenced_at is null
          and attempt.reconciliation_required_at is null)
        or (execution_job.attempt_count = 0
          and execution_job.status = 'cancelled'
          and not exists (select 1 from app.deposit_execution_attempts attempt
            where attempt.deposit_intent_id = intent.id)))$new$;
begin
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_attempt_count,''))
      <> pg_catalog.length(v_attempt_count)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'CBE Bank stopped-payment eligibility changed.';
  end if;
  v_source := pg_catalog.replace(v_source,v_attempt_count,'');
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_stopped_patch$;

-- A bank receipt held for a pause can be resolved before the claim exists.
-- The verified amount and exact receiver still come from the bank receipt.
do $bank_verified_pause_patch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.owner_can_resolve_cbe_bank_stale_payment(uuid,uuid)'::pg_catalog.regprocedure);
  v_old text;
begin
  v_old := 'lookup.status = ''held_review'' and lookup.last_reason = ''payment_stale''';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank lookup hold changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'lookup.status = ''held_review'' and lookup.last_reason in (''payment_stale'',''owner_pause'')');
  v_old := 'hold.reason_code = ''payment_stale''';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank review hold changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'hold.reason_code in (''payment_stale'',''owner_pause'')');
  v_old := 'and observation.receiver_account_id = candidate.receiver_account_id'
    || E'\n' || '      and observation.receiver_account_version = candidate.receiver_account_version';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank candidate receiver guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'and (hold.reason_code = ''owner_pause'' or'
    || ' (observation.receiver_account_id = candidate.receiver_account_id'
    || ' and observation.receiver_account_version = candidate.receiver_account_version))');
  v_old := 'and receiver.status = ''active'' and receiver.retired_at is null';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank receiver guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'and (hold.reason_code = ''owner_pause'' or'
    || ' (receiver.status = ''active'' and receiver.retired_at is null))');
  v_old := 'and observation.occurred_at <= candidate.submitted_at';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank receipt time guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'and ((hold.reason_code = ''owner_pause'''
    || ' and observation.occurred_at <= candidate.submitted_at + interval ''5 minutes'')'
    || ' or (hold.reason_code = ''payment_stale'''
    || ' and observation.occurred_at <= candidate.submitted_at))');
  v_old := $old$      and (observation.occurred_at < candidate.submitted_at - interval '1 hour'
        or observation.retrieved_at >= observation.occurred_at + interval '1 hour')$old$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank stale guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    $new$      and ((hold.reason_code = 'owner_pause'
          and app.owner_payment_has_pause_history('cbe_bank',
            candidate.submitted_at,observation.occurred_at))
        or (hold.reason_code = 'payment_stale'
          and (observation.occurred_at < candidate.submitted_at - interval '1 hour'
            or observation.retrieved_at >= observation.occurred_at + interval '1 hour')))$new$);
  execute v_source;
end;
$bank_verified_pause_patch$;

-- A pause can stop a bank lookup before it obtained a PDF. The Owner can use
-- the existing bank-history decision after the job is durably held.
do $bank_unverified_pause_patch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.resolve_owner_cbe_bank_unavailable_payment(uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)'::pg_catalog.regprocedure);
  v_old text;
begin
  v_old := 'v_job.last_reason = ''source_unavailable''';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank unavailable job guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'v_job.last_reason in (''source_unavailable'',''owner_pause'')');
  v_old := 'hold.reason_code = ''source_unavailable''';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank unavailable hold guard changed.'; end if;
  v_source := pg_catalog.replace(v_source,v_old,
    'hold.reason_code in (''source_unavailable'',''owner_pause'')');
  execute v_source;
end;
$bank_unverified_pause_patch$;

do $bank_owner_copy_patch$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_old text :=
    'when facts.outage_owner_decision = ''approve'' then ''Owner confirmed bank history; credit Player in KemerBet immediately''';
  v_new text :=
    'when facts.outage_owner_decision = ''approve'' and'
    || ' app.owner_payment_has_pause_history(''cbe_bank'',facts.submitted_at,facts.payment_at)'
    || ' then ''Owner recorded earlier manual credit after pause'''
    || E'\n' || '        ' || v_old;
begin
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then raise exception 'Bank Owner outcome copy changed.'; end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$bank_owner_copy_patch$;

-- A pause-held bank payment is already credited before Owner chooses the
-- positive outcome. The existing stale/stopped functions use this decision.
create function app.reject_owner_paused_stopped_wallet_payment(
  p_actor_auth_user_id uuid,p_candidate_id uuid,p_request_id uuid,
  p_confirmed_no_credit boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_candidate app.receiver_sms_deposit_candidates%rowtype;
  v_sms app.receiver_sms_payment_events%rowtype;
  v_case app.owner_manual_payment_cases%rowtype;
  v_intent_id uuid;
begin
  if session_user <> 'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_candidate_id is null or p_request_id is null
    or p_confirmed_no_credit is distinct from true then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id=p_actor_auth_user_id
      and owner_user.role='owner' and owner_user.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501',message='An active Owner is required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing',20261004));
  select * into v_candidate from app.receiver_sms_deposit_candidates candidate
    where candidate.id=p_candidate_id for share;
  if v_candidate.id is null then raise exception 'The submitted payment is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    v_candidate.provider_code || ':' || v_candidate.reference_fingerprint,20261021));
  select * into v_case from app.owner_manual_payment_cases owner_case
    where owner_case.candidate_id=p_candidate_id for share;
  if v_case.id is not null then
    if v_case.status='rejected' then
      return pg_catalog.jsonb_build_object('caseId',v_case.id,'status','rejected');
    end if;
    raise exception 'The payment already has an Owner decision.';
  end if;
  select lineage.deposit_intent_id into v_intent_id
    from app.receiver_sms_settlement_lineages lineage
    where lineage.candidate_id=p_candidate_id;
  if v_intent_id is null then raise exception 'The automatic credit review is unavailable.'; end if;
  perform 1 from app.deposit_intents intent where intent.id=v_intent_id for update;
  perform 1 from app.deposit_jobs job where job.deposit_intent_id=v_intent_id for update;
  perform 1 from app.deposit_execution_attempts attempt
    where attempt.deposit_intent_id=v_intent_id for update;
  select * into v_sms from app.receiver_sms_payment_events sms
    where sms.provider_code=v_candidate.provider_code
      and sms.reference_fingerprint=v_candidate.reference_fingerprint for share;
  if not app.owner_payment_has_pause_history(
      v_candidate.provider_code,v_candidate.submitted_at,v_sms.occurred_at)
    or not app.owner_can_record_stopped_credit(
      p_actor_auth_user_id,p_candidate_id) then
    raise exception 'Automatic credit is not proven stopped before the final action.';
  end if;
  insert into app.owner_manual_payment_cases
    (provider_code,payment_provider_id,reference_fingerprint,reference_masked,
     candidate_id,payment_event_id,status,amount_minor,receiver_account_id,
     receiver_account_version,rejection_reason,decided_by_admin_id)
  values(v_candidate.provider_code,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.id,v_sms.id,'rejected',v_sms.amount_minor,v_sms.receiver_account_id,
    v_sms.receiver_account_version,
    'Owner rejected this pause-held payment after bank review.',v_actor_id)
  returning * into v_case;
  update app.deposit_review_cases review
    set status='resolved',resolution_code='owner_pause_rejected',
      assigned_admin_id=v_actor_id
    where review.deposit_intent_id=v_intent_id
      and review.review_kind='execution' and review.status in ('open','assigned');
  if not found then raise exception 'The execution review changed.'; end if;
  update app.deposit_intents intent
    set status='rejected',rejection_reason_code='owner_rejected_after_execution_review'
    where intent.id=v_intent_id and intent.status='execution_review';
  if not found then raise exception 'The deposit intent changed.'; end if;
  perform app.queue_owner_manual_payment_outcome(p_candidate_id,'rejected',null);
  return pg_catalog.jsonb_build_object('caseId',v_case.id,'status','rejected');
end;
$$;
alter function app.reject_owner_paused_stopped_wallet_payment(uuid,uuid,uuid,boolean)
  owner to postgres;
revoke all on function app.reject_owner_paused_stopped_wallet_payment(uuid,uuid,uuid,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.reject_owner_paused_stopped_wallet_payment(uuid,uuid,uuid,boolean)
  to fetanagent_owner_control;

-- This separate Owner call requires an explicit attestation that the Player
-- was credited before the database records a pause-held wallet approval.
create function app.record_owner_paused_wallet_credit(
  p_actor_auth_user_id uuid,p_candidate_id uuid,p_amount_minor bigint,
  p_receiver_account_id uuid,p_bank_payment_confirmed boolean,
  p_player_already_credited boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_candidate app.receiver_sms_deposit_candidates%rowtype;
  v_payment_at timestamptz;
  v_decision jsonb;
  v_completed jsonb;
begin
  if session_user <> 'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_candidate_id is null
    or p_player_already_credited is distinct from true then
    raise exception using errcode='42501',message='Owner manual credit confirmation is required.';
  end if;
  select * into v_candidate from app.receiver_sms_deposit_candidates candidate
    where candidate.id=p_candidate_id for share;
  select sms.occurred_at into v_payment_at from app.receiver_sms_payment_events sms
    where sms.provider_code=v_candidate.provider_code
      and sms.reference_fingerprint=v_candidate.reference_fingerprint for share;
  if not app.owner_payment_has_pause_history(
      v_candidate.provider_code,v_candidate.submitted_at,v_payment_at) then
    raise exception 'The submitted payment is not held for pause review.';
  end if;
  if exists (select 1 from app.receiver_sms_settlement_lineages lineage
      where lineage.candidate_id=p_candidate_id) then
    return app.record_owner_stopped_credit(
      p_actor_auth_user_id,p_candidate_id,p_player_already_credited);
  end if;
  v_decision := app.decide_owner_manual_payment_case(
    p_actor_auth_user_id,p_candidate_id,'approve',null);
  v_completed := app.complete_owner_manual_payment_case(
    p_actor_auth_user_id,(v_decision->>'caseId')::uuid,null,
    p_amount_minor,p_receiver_account_id,p_bank_payment_confirmed,true);
  if v_completed->>'status' <> 'manually_credited' then
    raise exception 'The Owner credit could not be recorded.';
  end if;
  return v_completed;
end;
$$;
alter function app.record_owner_paused_wallet_credit(uuid,uuid,bigint,uuid,boolean,boolean)
  owner to postgres;
revoke all on function app.record_owner_paused_wallet_credit(uuid,uuid,bigint,uuid,boolean,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.record_owner_paused_wallet_credit(uuid,uuid,bigint,uuid,boolean,boolean)
  to fetanagent_owner_control;
commit;
