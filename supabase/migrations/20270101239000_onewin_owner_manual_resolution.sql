-- Prepare Owner resolution for verified 1win payments. Unfenced payments use
-- approval followed by manual completion. Fenced uncertain attempts use one
-- reviewed-credit action after the Owner checks 1win history, crediting
-- manually only if the original action did not credit. No Owner decision calls
-- the 1win API. Functions remain ungranted until guarded route activation.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_owner_review_cases
  add column approved_by_admin_id uuid references app.admin_users(id) on delete restrict,
  add column resolved_by_admin_id uuid references app.admin_users(id) on delete restrict,
  add column rejection_reason text;
alter table app.onewin_owner_review_cases
  add constraint onewin_owner_review_actor_shape check (
    (status='open' and approved_by_admin_id is null
      and resolved_by_admin_id is null and rejection_reason is null)
    or (status='awaiting_manual_credit' and approved_by_admin_id is not null
      and resolved_by_admin_id is null and rejection_reason is null)
    or (status='resolved' and resolution_code='manually_credited'
      and approved_by_admin_id is not null and resolved_by_admin_id is not null
      and rejection_reason is null)
    or (status='resolved' and resolution_code='rejected'
      and approved_by_admin_id is null and resolved_by_admin_id is not null
      and rejection_reason is not null)
    or (status='resolved' and resolution_code in
      ('reconciled_credited','reconciled_no_credit')
      and approved_by_admin_id is null and resolved_by_admin_id is not null
      and rejection_reason is null)
  ),
  add constraint onewin_owner_review_rejection_reason_shape check (
    rejection_reason is null or (
      rejection_reason=pg_catalog.btrim(rejection_reason)
      and rejection_reason !~ '[[:cntrl:]]'
      and pg_catalog.char_length(rejection_reason) between 10 and 240
    )
  ),
  add constraint onewin_owner_review_fenced_outside_shape check (
    reason_code<>'credit_uncertain' or status<>'resolved'
      or (resolution_code='reconciled_credited'
        and original_attempt_reviewed_at is not null)
  );

-- A rejectable unfenced paid case still needs the exact authoritative source
-- and a permanent reservation or same-intent claim. No runnable or fenced
-- credit attempt may remain. Approval adds a stricter reason/receiver rule.
create function app.onewin_owner_unfenced_case_safe(p_case_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select coalesce((
    select evidence.provider_final_status='completed'
      and evidence.currency_code='ETB'
      and review.reason_code<>'credit_uncertain'
      and evidence.payment_provider_id=session.payment_provider_id
      and candidate.provider_code=provider.code
      and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
      and evidence.amount_minor=review.payment_amount_minor
      and evidence.occurred_at=review.payment_occurred_at
      and evidence.matched_receiver_account_id is not distinct from review.receiver_account_id
      and evidence.matched_receiver_account_version is not distinct from review.receiver_account_version
      and (review.deposit_intent_id is null or exists (
        select 1 from app.deposit_intents intent
          join app.platforms platform on platform.id=intent.platform_id
         where intent.id=review.deposit_intent_id
           and session.deposit_intent_id=intent.id
           and intent.customer_id=session.customer_id
           and platform.code='onewin'
      ))
      and (
        (review.payment_claim_id is null
          and exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
            where reservation.provider_payment_evidence_id=review.provider_payment_evidence_id
              and reservation.review_case_id=review.id)
          and not exists (select 1 from app.deposit_payment_claims claim
            where claim.provider_payment_evidence_id=review.provider_payment_evidence_id))
        or (review.payment_claim_id is not null
          and review.deposit_intent_id is not null
          and exists (select 1 from app.deposit_payment_claims claim
            where claim.id=review.payment_claim_id
              and claim.deposit_intent_id=review.deposit_intent_id
              and claim.provider_payment_evidence_id=review.provider_payment_evidence_id)
          and not exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
            where reservation.provider_payment_evidence_id=review.provider_payment_evidence_id)
          and not exists (select 1 from app.onewin_api_credit_attempts attempt
            where attempt.payment_claim_id=review.payment_claim_id
              and (attempt.final_action_fenced_at is not null
                or attempt.status<>'review_required'))
          and not exists (select 1 from app.deposit_jobs job
            where job.deposit_intent_id=review.deposit_intent_id
              and job.status in ('queued','retry_wait','leased')))
      )
      from app.onewin_owner_review_cases review
      join app.onewin_payment_sessions session on session.id=review.payment_session_id
      join app.onewin_payment_proof_candidates candidate
        on candidate.id=review.candidate_id
          and candidate.payment_session_id=session.id
      join app.payment_providers provider on provider.id=session.payment_provider_id
      join app.provider_payment_evidence evidence
        on evidence.id=review.provider_payment_evidence_id
     where review.id=p_case_id
       and review.status in ('open','awaiting_manual_credit')
  ),false)
$$;
alter function app.onewin_owner_unfenced_case_safe(uuid) owner to postgres;
revoke all on function app.onewin_owner_unfenced_case_safe(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_owner_control, fetanagent_owner_control_runtime,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.onewin_owner_manual_case_safe(p_case_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from app.onewin_owner_review_cases review
    join app.onewin_payment_sessions session on session.id=review.payment_session_id
    where review.id=p_case_id
      and app.onewin_owner_unfenced_case_safe(review.id)
      and review.reason_code in (
        'amount_out_of_range','payment_too_old','method_off_at_payment',
        'global_pause_at_payment','method_off_at_submission',
        'global_pause_at_submission','platform_off_at_payment',
        'platform_off_at_submission','platform_paused_before_credit',
        'method_paused_before_credit','global_paused_before_credit',
        'source_late_after_hold',
        'credit_preflight_failed'
      )
      and review.receiver_account_id=session.receiver_account_id
      and review.receiver_account_version=session.receiver_account_version
  )
$$;
alter function app.onewin_owner_manual_case_safe(uuid) owner to postgres;
revoke all on function app.onewin_owner_manual_case_safe(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_owner_control, fetanagent_owner_control_runtime,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

-- The matching 1win API request is already fenced and cannot be repeated.
-- This predicate permits only a reviewed, isolated uncertain outcome whose
-- exact incoming payment and one-use claim remain intact. The Owner may mark
-- the original API credit or one subsequent manual credit after checking
-- history. It never authorizes an API retry or automatic credit.
create function app.onewin_owner_fenced_outside_case_safe(p_case_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select coalesce((
    select review.status='open' and review.reason_code='credit_uncertain'
      and evidence.provider_final_status='completed'
      and evidence.currency_code='ETB'
      and evidence.payment_provider_id=session.payment_provider_id
      and candidate.provider_code=provider.code
      and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
      and evidence.amount_minor=review.payment_amount_minor
      and evidence.occurred_at=review.payment_occurred_at
      and evidence.matched_receiver_account_id is not distinct from review.receiver_account_id
      and evidence.matched_receiver_account_version is not distinct from review.receiver_account_version
      and review.receiver_account_id=session.receiver_account_id
      and review.receiver_account_version=session.receiver_account_version
      and platform.code='onewin'
      and intent.customer_id=session.customer_id
      and session.deposit_intent_id=intent.id
      and claim.provider_payment_evidence_id=evidence.id
      and claim.deposit_intent_id=intent.id
      and target.deposit_intent_id=intent.id
      and selected.customer_id=session.customer_id
      and selected.customer_identity_id=session.customer_identity_id
      and ((selected.purpose='selection' and selected.id=session.selection_id)
        or (selected.purpose='correction'
          and selected.correction_deposit_intent_id=intent.id))
      and attempt.status='review_required'
      and attempt.final_action_fenced_at is not null
      and attempt.provider_deposit_id is null
      and attempt.provider_cash_id is null
      and attempt.provider_user_id is null
      and attempt.provider_amount_minor is null
      and not exists (select 1 from app.onewin_api_credit_attempts other
        where other.payment_claim_id=claim.id and other.id<>attempt.id
          and other.status<>'invalid_user_id')
      and not exists (select 1 from app.onewin_credit_targets later
        where later.payment_claim_id=claim.id
          and later.target_version>target.target_version)
      and not exists (select 1 from app.deposit_jobs job
        where job.deposit_intent_id=intent.id
          and job.status in ('queued','retry_wait','leased'))
      and not exists (select 1 from app.onewin_telegram_outcome_deliveries delivery
        where delivery.credit_attempt_id=attempt.id and delivery.outcome_code='credited')
      from app.onewin_owner_review_cases review
      join app.onewin_payment_sessions session on session.id=review.payment_session_id
      join app.onewin_payment_proof_candidates candidate
        on candidate.id=review.candidate_id
          and candidate.payment_session_id=session.id
      join app.payment_providers provider on provider.id=session.payment_provider_id
      join app.provider_payment_evidence evidence
        on evidence.id=review.provider_payment_evidence_id
      join app.deposit_payment_claims claim on claim.id=review.payment_claim_id
      join app.deposit_intents intent on intent.id=review.deposit_intent_id
      join app.platforms platform on platform.id=intent.platform_id
      join app.onewin_api_credit_attempts attempt
        on attempt.id=review.credit_attempt_id and attempt.payment_claim_id=claim.id
      join app.onewin_credit_targets target
        on target.id=attempt.target_id and target.payment_claim_id=claim.id
      join app.onewin_confirmed_user_ids selected on selected.id=target.selection_id
     where review.id=p_case_id
  ),false)
$$;
alter function app.onewin_owner_fenced_outside_case_safe(uuid) owner to postgres;
revoke all on function app.onewin_owner_fenced_outside_case_safe(uuid)
  from public, anon, authenticated, service_role,
       fetanagent_owner_control, fetanagent_owner_control_runtime,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

drop function app.list_owner_onewin_review_cases(integer,integer);
create function app.list_owner_onewin_review_cases(p_limit integer,p_offset integer)
returns table (
  case_id uuid,candidate_id uuid,payment_session_id uuid,user_id text,
  provider_code text,reference_masked text,submitted_at timestamptz,
  payment_occurred_at timestamptz,payment_amount_minor bigint,
  receiver_account_id uuid,receiver_account_version integer,
  payment_claim_id uuid,deposit_intent_id uuid,credit_attempt_id uuid,
  attempt_status text,final_action_fenced_at timestamptz,
  reason_code text,status text,created_at timestamptz,
  can_approve boolean,can_reject boolean,can_complete boolean,
  can_record_fenced_outside_credit boolean,
  review_notice_status text
)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime') then
    raise exception using errcode='42501', message='1win Owner review is unavailable.';
  end if;
  if p_limit is null or p_limit not between 1 and 100
    or p_offset is null or p_offset not between 0 and 100000 then
    raise exception using errcode='22023', message='Invalid 1win Owner review page.';
  end if;
  return query
  select review.id,review.candidate_id,review.payment_session_id,
         coalesce(target_selection.user_id,session_selection.user_id),
         provider.code,candidate.reference_masked,candidate.submitted_at,
         review.payment_occurred_at,review.payment_amount_minor,
         review.receiver_account_id,review.receiver_account_version,
         review.payment_claim_id,review.deposit_intent_id,review.credit_attempt_id,
         attempt.status,attempt.final_action_fenced_at,
         review.reason_code,review.status,review.created_at,
         review.status='open' and app.onewin_owner_manual_case_safe(review.id),
         review.status='open' and app.onewin_owner_unfenced_case_safe(review.id),
         review.status='awaiting_manual_credit'
           and app.onewin_owner_manual_case_safe(review.id),
         app.onewin_owner_fenced_outside_case_safe(review.id),
         notice.status
    from app.onewin_owner_review_cases review
    join app.onewin_payment_sessions session on session.id=review.payment_session_id
    join app.onewin_payment_proof_candidates candidate on candidate.id=review.candidate_id
    join app.onewin_confirmed_user_ids session_selection on session_selection.id=session.selection_id
    join app.payment_providers provider on provider.id=session.payment_provider_id
    left join app.onewin_api_credit_attempts attempt on attempt.id=review.credit_attempt_id
    left join app.onewin_credit_targets target on target.id=attempt.target_id
    left join app.onewin_confirmed_user_ids target_selection on target_selection.id=target.selection_id
    left join app.onewin_telegram_outcome_deliveries notice
      on notice.review_case_id=review.id and notice.outcome_code='review_needed'
   where review.status in ('open','awaiting_manual_credit')
   order by review.created_at desc,review.id desc
   limit p_limit offset p_offset;
end;
$$;
alter function app.list_owner_onewin_review_cases(integer,integer) owner to postgres;
revoke all on function app.list_owner_onewin_review_cases(integer,integer)
  from public, anon, authenticated, service_role,
       fetanagent_owner_control, fetanagent_owner_control_runtime,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.decide_owner_onewin_review_case(
  p_actor_auth_user_id uuid,p_case_id uuid,p_decision text,p_rejection_reason text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_claim_id uuid;
  v_case app.onewin_owner_review_cases%rowtype;
  v_now timestamptz;
begin
  if session_user<>'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_case_id is null
    or p_decision not in ('approve','reject') or p_decision is null
    or (p_decision='approve' and p_rejection_reason is not null)
    or (p_decision='reject' and (p_rejection_reason is null
      or p_rejection_reason<>pg_catalog.btrim(p_rejection_reason)
      or p_rejection_reason ~ '[[:cntrl:]]'
      or pg_catalog.char_length(p_rejection_reason) not between 10 and 240)) then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
   where owner_user.auth_user_id=p_actor_auth_user_id
     and owner_user.role='owner' and owner_user.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select review.payment_claim_id into v_claim_id
    from app.onewin_owner_review_cases review where review.id=p_case_id;
  if not found then raise exception 'The 1win Owner case is unavailable.'; end if;
  if v_claim_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:onewin-claim:' || v_claim_id::text,2027010122));
  end if;
  select review.* into v_case from app.onewin_owner_review_cases review
   where review.id=p_case_id for update;
  if v_case.id is null or v_case.payment_claim_id is distinct from v_claim_id then
    raise exception 'The 1win Owner case changed.';
  end if;
  if p_decision='approve' and v_case.status='awaiting_manual_credit' then
    return pg_catalog.jsonb_build_object('caseId',v_case.id,'status',v_case.status);
  end if;
  if p_decision='reject' and v_case.status='resolved'
    and v_case.resolution_code='rejected'
    and v_case.rejection_reason=p_rejection_reason then
    return pg_catalog.jsonb_build_object('caseId',v_case.id,'status',v_case.status);
  end if;
  if v_case.status<>'open' or not (
    case when p_decision='approve' then app.onewin_owner_manual_case_safe(v_case.id)
      else app.onewin_owner_unfenced_case_safe(v_case.id) end
  ) then
    raise exception 'The 1win payment needs reconciliation before an Owner decision.';
  end if;
  v_now := pg_catalog.clock_timestamp();
  if p_decision='approve' then
    update app.onewin_owner_review_cases review
       set status='awaiting_manual_credit',approved_at=v_now,
           approved_by_admin_id=v_actor_id
     where review.id=v_case.id and review.status='open';
  else
    update app.onewin_owner_review_cases review
       set status='resolved',resolution_code='rejected',resolved_at=v_now,
           resolved_by_admin_id=v_actor_id,rejection_reason=p_rejection_reason
     where review.id=v_case.id and review.status='open';
  end if;
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.review_case_id=v_case.id
     and delivery.outcome_code='review_needed'
     and delivery.status in ('pending','leased');
  return pg_catalog.jsonb_build_object('caseId',v_case.id,
    'status',case when p_decision='approve' then 'awaiting_manual_credit' else 'resolved' end);
end;
$$;

create function app.complete_owner_onewin_manual_credit(
  p_actor_auth_user_id uuid,p_case_id uuid,p_player_credited_confirmed boolean
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_claim_id uuid;
  v_case app.onewin_owner_review_cases%rowtype;
begin
  if session_user<>'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_case_id is null
    or p_player_credited_confirmed is distinct from true then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
   where owner_user.auth_user_id=p_actor_auth_user_id
     and owner_user.role='owner' and owner_user.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select review.payment_claim_id into v_claim_id
    from app.onewin_owner_review_cases review where review.id=p_case_id;
  if not found then raise exception 'The 1win Owner case is unavailable.'; end if;
  if v_claim_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'fetanagent:onewin-claim:' || v_claim_id::text,2027010122));
  end if;
  select review.* into v_case from app.onewin_owner_review_cases review
   where review.id=p_case_id for update;
  if v_case.id is null or v_case.payment_claim_id is distinct from v_claim_id then
    raise exception 'The 1win Owner case changed.';
  end if;
  if v_case.status='resolved' and v_case.resolution_code='manually_credited' then
    return pg_catalog.jsonb_build_object('caseId',v_case.id,'status',v_case.status);
  end if;
  if v_case.status<>'awaiting_manual_credit'
    or not app.onewin_owner_manual_case_safe(v_case.id) then
    raise exception 'The 1win payment needs reconciliation before manual completion.';
  end if;
  update app.onewin_owner_review_cases review
     set status='resolved',resolution_code='manually_credited',
         resolved_at=pg_catalog.clock_timestamp(),resolved_by_admin_id=v_actor_id
   where review.id=v_case.id and review.status='awaiting_manual_credit';
  return pg_catalog.jsonb_build_object('caseId',v_case.id,'status','resolved');
end;
$$;

create function app.record_owner_onewin_fenced_outside_credit(
  p_actor_auth_user_id uuid,p_case_id uuid,
  p_player_credited_confirmed boolean,p_original_attempt_reviewed boolean
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_actor_id uuid;
  v_claim_id uuid;
  v_case app.onewin_owner_review_cases%rowtype;
  v_now timestamptz;
begin
  if session_user<>'fetanagent_owner_control_runtime'
    or p_actor_auth_user_id is null or p_case_id is null
    or p_player_credited_confirmed is distinct from true
    or p_original_attempt_reviewed is distinct from true then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
   where owner_user.auth_user_id=p_actor_auth_user_id
     and owner_user.role='owner' and owner_user.status='active' for share;
  if v_actor_id is null then
    raise exception using errcode='42501', message='An active Owner is required.';
  end if;
  select review.payment_claim_id into v_claim_id
    from app.onewin_owner_review_cases review where review.id=p_case_id;
  if not found or v_claim_id is null then
    raise exception 'The 1win fenced Owner case is unavailable.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:onewin-claim:' || v_claim_id::text,2027010122));
  select review.* into v_case from app.onewin_owner_review_cases review
   where review.id=p_case_id for update;
  if v_case.id is null or v_case.payment_claim_id is distinct from v_claim_id then
    raise exception 'The 1win Owner case changed.';
  end if;
  if v_case.status='resolved' and v_case.resolution_code='reconciled_credited'
    and v_case.reason_code='credit_uncertain'
    and v_case.original_attempt_reviewed_at is not null then
    return pg_catalog.jsonb_build_object('caseId',v_case.id,'status','resolved');
  end if;
  perform 1 from app.onewin_api_credit_attempts attempt
    where attempt.id=v_case.credit_attempt_id for update;
  if not app.onewin_owner_fenced_outside_case_safe(v_case.id) then
    raise exception 'The fenced 1win credit is not ready for reviewed completion.';
  end if;
  v_now:=pg_catalog.clock_timestamp();
  update app.onewin_owner_review_cases review
     set status='resolved',resolution_code='reconciled_credited',
         resolved_at=v_now,resolved_by_admin_id=v_actor_id,
         original_attempt_reviewed_at=v_now
   where review.id=v_case.id and review.status='open';
  if not found then raise exception 'The 1win Owner case changed.'; end if;
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.review_case_id=v_case.id
     and delivery.outcome_code='review_needed'
     and delivery.status in ('pending','leased');
  return pg_catalog.jsonb_build_object('caseId',v_case.id,'status','resolved');
end;
$$;
alter function app.decide_owner_onewin_review_case(uuid,uuid,text,text) owner to postgres;
alter function app.complete_owner_onewin_manual_credit(uuid,uuid,boolean) owner to postgres;
alter function app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean) owner to postgres;
revoke all on function app.decide_owner_onewin_review_case(uuid,uuid,text,text),
  app.complete_owner_onewin_manual_credit(uuid,uuid,boolean),
  app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)
  from public, anon, authenticated, service_role,
       fetanagent_owner_control, fetanagent_owner_control_runtime,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
