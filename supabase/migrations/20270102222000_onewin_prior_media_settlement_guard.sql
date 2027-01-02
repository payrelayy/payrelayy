-- A later 1win proof must not credit a newly saved User ID while an older
-- photo in the same private chat could describe that same transfer. This is
-- a per-chat settlement guard; other chats and KemerBet are unaffected.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create function app.onewin_prior_unresolved_media_state(
  p_candidate_id uuid,p_authoritative_occurred_at timestamptz default null
) returns text language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_identity_id uuid;
  v_update_id bigint;
  v_chat_id bigint;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime') then
    raise exception using errcode='42501',message='1win settlement guard is unavailable.';
  end if;
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
   where candidate.id=p_candidate_id;
  select event.customer_identity_id,event.telegram_update_id
    into v_identity_id,v_update_id
    from app.inbound_events event
   where event.id=v_candidate.origin_inbound_event_id and event.channel='telegram';
  select telegram_identity.private_chat_id into v_chat_id
    from app.telegram_identities telegram_identity
   where telegram_identity.customer_identity_id=v_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id;
  if v_candidate.id is null or v_identity_id is null or v_update_id is null
    or v_chat_id is null or not exists (
      select 1 from app.onewin_payment_sessions payment_session
       where payment_session.id=v_candidate.payment_session_id
         and payment_session.customer_identity_id=v_identity_id) then
    return 'review';
  end if;

  -- Capture order is not Telegram order. If OCR of an older image completes
  -- after a newer text proof, the newer candidate must not win the claim.
  if exists (
    select 1 from app.onewin_payment_proof_candidates prior
      join app.inbound_events prior_event
        on prior_event.id=prior.origin_inbound_event_id
      join app.onewin_payment_sessions prior_session
        on prior_session.id=prior.payment_session_id
     where prior_event.customer_identity_id=v_identity_id
       and prior_event.telegram_update_id<v_update_id
       and prior_session.customer_identity_id=v_identity_id
       and prior.provider_code=v_candidate.provider_code
       and prior.reference_fingerprint=v_candidate.reference_fingerprint
       and prior.id<>v_candidate.id
  ) then return 'review'; end if;

  -- The source time is signed SMS or a verified bank observation, never the
  -- customer's receipt text. A payment strictly later than an older image's
  -- server receipt time plus five minutes cannot be the image's transfer.
  if exists (
    select 1 from app.telegram_deposit_media_jobs job
      join app.inbound_events prior_event
        on prior_event.telegram_update_id=job.telegram_update_id
     where job.private_chat_id=v_chat_id
       and job.telegram_update_id<v_update_id
       and job.status in ('pending','leased')
       and prior_event.customer_identity_id=v_identity_id
       and (p_authoritative_occurred_at is null
         or p_authoritative_occurred_at<=prior_event.received_at+interval '5 minutes')
       and (exists (
         select 1 from app.onewin_telegram_media_bindings binding
           join app.onewin_payment_sessions payment_session
             on payment_session.id=binding.payment_session_id
          where binding.telegram_update_id=job.telegram_update_id
            and payment_session.customer_identity_id=v_identity_id)
         or exists (
         select 1 from app.onewin_combined_telegram_media_bindings binding
           join app.onewin_combined_requests request
             on request.payment_session_id=binding.payment_session_id
          where binding.telegram_update_id=job.telegram_update_id
            and request.customer_identity_id=v_identity_id))
       and job.created_at<=v_now-interval '3 minutes'
  ) then return 'review'; end if;

  if exists (
    select 1 from app.telegram_deposit_media_jobs job
      join app.inbound_events prior_event
        on prior_event.telegram_update_id=job.telegram_update_id
     where job.private_chat_id=v_chat_id
       and job.telegram_update_id<v_update_id
       and job.status in ('pending','leased')
       and prior_event.customer_identity_id=v_identity_id
       and (p_authoritative_occurred_at is null
         or p_authoritative_occurred_at<=prior_event.received_at+interval '5 minutes')
       and (exists (
         select 1 from app.onewin_telegram_media_bindings binding
           join app.onewin_payment_sessions payment_session
             on payment_session.id=binding.payment_session_id
          where binding.telegram_update_id=job.telegram_update_id
            and payment_session.customer_identity_id=v_identity_id)
         or exists (
         select 1 from app.onewin_combined_telegram_media_bindings binding
           join app.onewin_combined_requests request
             on request.payment_session_id=binding.payment_session_id
          where binding.telegram_update_id=job.telegram_update_id
            and request.customer_identity_id=v_identity_id))
  ) then return 'wait'; end if;
  return 'none';
end;
$$;
alter function app.onewin_prior_unresolved_media_state(uuid,timestamptz) owner to postgres;
revoke all on function app.onewin_prior_unresolved_media_state(uuid,timestamptz)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime,
  fetanagent_onewin_receiver_sms_settlement_runtime,
  fetanagent_onewin_cbe_bank_settlement_runtime;

-- A typed retry of an exact earlier 1win reference belongs to the first
-- submitted payment, even after a new card or saved User ID. This does not
-- infer a payment method from text: the caller passes its normalized method
-- and protected fingerprint. Media keeps its earlier immutable event route.
create function app.reserve_telegram_onewin_combined_reference_followup(
  p_origin_inbound_event_id uuid,p_provider_code text,p_reference_fingerprint text
) returns table(payment_session_id uuid,provider_code text,
  late_review_required boolean,submission_review_required boolean,
  already_bound boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_scope record;
  v_event app.inbound_events%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_candidate_update bigint;
  v_matches integer;
  v_provider_id uuid;
  v_result record;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_provider_code not in ('telebirr','cbe_birr','cbe_bank')
    or p_provider_code is null or p_reference_fingerprint is null
    or p_reference_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023',message='Invalid 1win reference follow-up.';
  end if;
  select * into v_scope from app.onewin_private_telegram_event_scope(
    p_origin_inbound_event_id);
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if app.telegram_deposit_platform_at_update(
      v_scope.customer_identity_id,v_event.telegram_update_id)<>'onewin' then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select pg_catalog.count(*) into v_matches
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.inbound_events candidate_event
      on candidate_event.id=candidate.origin_inbound_event_id
   where payment_session.customer_identity_id=v_scope.customer_identity_id
     and candidate_event.customer_identity_id=v_scope.customer_identity_id
     and candidate_event.telegram_update_id<v_event.telegram_update_id
     and candidate.provider_code=p_provider_code
     and candidate.reference_fingerprint=p_reference_fingerprint;
  if v_matches=0 then return; end if;
  if v_matches<>1 then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.inbound_events candidate_event
      on candidate_event.id=candidate.origin_inbound_event_id
   where payment_session.customer_identity_id=v_scope.customer_identity_id
     and candidate_event.customer_identity_id=v_scope.customer_identity_id
     and candidate_event.telegram_update_id<v_event.telegram_update_id
     and candidate.provider_code=p_provider_code
     and candidate.reference_fingerprint=p_reference_fingerprint
   for share of candidate;
  select payment_session.* into v_session
    from app.onewin_payment_sessions payment_session
   where payment_session.id=v_candidate.payment_session_id for update;
  select candidate_event.telegram_update_id into v_candidate_update
    from app.inbound_events candidate_event
   where candidate_event.id=v_candidate.origin_inbound_event_id;
  select provider.id into v_provider_id from app.payment_providers provider
   where provider.code=p_provider_code;
  if v_candidate.id is null or v_session.id is null
    or v_candidate_update>=v_event.telegram_update_id
    or v_session.customer_identity_id<>v_scope.customer_identity_id
    or v_session.status not in ('proof_pending','expired_review')
    or v_session.deposit_intent_id is not null
    or v_candidate.duplicate_state<>'none'
    or v_candidate.proof_status not in ('pending_source','review_pending')
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.candidate_id=v_candidate.id)
    or exists (select 1 from app.onewin_receiver_sms_settlement_results result
      where result.candidate_id=v_candidate.id)
    or exists (select 1 from app.onewin_cbe_bank_settlement_results result
      where result.candidate_id=v_candidate.id)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id=v_provider_id
        and evidence.canonical_reference_fingerprint=p_reference_fingerprint
        and (exists (select 1 from app.deposit_payment_claims claim
          where claim.provider_payment_evidence_id=evidence.id)
          or exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
            where reservation.provider_payment_evidence_id=evidence.id))) then
    raise exception using errcode='P0001',
      message='This payment needs Support review. Keep your receipt.';
  end if;
  select * into v_result from app.bind_telegram_onewin_proof_event(
    p_origin_inbound_event_id,v_session.id,p_provider_code,'text');
  payment_session_id:=v_result.payment_session_id;
  provider_code:=v_result.provider_code;
  late_review_required:=v_result.late_review_required;
  submission_review_required:=v_result.submission_review_required;
  already_bound:=v_result.already_bound;
  return next;
end;
$$;
alter function app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)
  owner to postgres;
revoke all on function app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)
  from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;
grant execute on function app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)
  to fetanagent_player_actions_runtime;

-- Explicit audited definitions preserve existing function identity and ACLs.
-- Abort instead of replacing a financial function if production has drifted
-- from the last committed definition. These are MD5s of exact prosrc bodies,
-- used only as migration compatibility checks, not payment fingerprints.
do $$
begin
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
       where oid='app.settle_next_onewin_receiver_sms_match()'::regprocedure)
       is distinct from 'fe58d53b5092a31bdbb4d0d1abbf1a3a'
    or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
       where oid='app.settle_next_onewin_cbe_bank_verified()'::regprocedure)
       is distinct from 'df2f4b024d0b9ae07b2bf6255cfc3d67'
    or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc
       where oid='app.route_verified_onewin_payment(uuid,uuid)'::regprocedure)
       is distinct from 'fa801bfb7156de0488b3859d02017a5c'
  then
    raise exception 'The 1win settlement function baseline changed; migration stopped.';
  end if;
end;
$$;

create or replace function app.settle_next_onewin_receiver_sms_match()
returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_event app.receiver_sms_payment_events%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_result text;
begin
  if session_user not in ('postgres','fetanagent_onewin_receiver_sms_settlement_runtime') then
    raise exception using errcode='42501',message='1win receiver SMS settlement is unavailable.';
  end if;
  -- Route Off stops new admissions, not settlement of an already-bound paid
  -- proof. The shared policy records any intervening Off interval for Owner
  -- review instead of silently reviving auto credit after resume.
  if not exists (select 1 from app.onewin_payment_source_controls source_control
      where source_control.provider_code='telebirr' and source_control.ready)
    and not exists (select 1 from app.onewin_payment_source_controls source_control
      where source_control.provider_code='cbe_birr' and source_control.ready) then
    return 'disabled';
  end if;

  -- Source facts take priority over the five-minute missing-source timer.
  -- A prior missing-source hold remains visible to the shared policy so a
  -- delayed signed event can only enter paid Owner review, not auto-credit.
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.onewin_payment_source_controls source_control
      on source_control.provider_code=candidate.provider_code and source_control.ready
    join app.receiver_sms_payment_events event
      on event.provider_code=candidate.provider_code
     and event.reference_fingerprint=candidate.reference_fingerprint
    left join app.onewin_receiver_sms_settlement_retries retry
      on retry.candidate_id=candidate.id
   where candidate.provider_code in ('telebirr','cbe_birr')
     and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
     and payment_session.status in ('proof_pending','expired_review')
     and event.occurred_at<=v_now
     and (retry.retry_after is null or retry.retry_after<=v_now)
     and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
       where result.candidate_id=candidate.id)
     and not exists (select 1 from app.onewin_receiver_sms_source_holds hold
       where hold.candidate_id=candidate.id
         and hold.reason_code<>'no_receiver_sms_after_5m')
     and app.onewin_prior_unresolved_media_state(candidate.id,event.occurred_at)<>'wait'
   order by candidate.submitted_at,candidate.id
   limit 1 for update of candidate skip locked;

  if v_candidate.id is null then
    -- This timer reports missing authority, not a rejected or paid transfer.
    -- The immutable hold also prevents a delayed source from auto-crediting.
    select candidate.* into v_candidate
      from app.onewin_payment_proof_candidates candidate
      join app.onewin_payment_sessions payment_session
        on payment_session.id=candidate.payment_session_id
      join app.onewin_payment_source_controls source_control
        on source_control.provider_code=candidate.provider_code and source_control.ready
     where candidate.provider_code in ('telebirr','cbe_birr')
       and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
       and payment_session.status in ('proof_pending','expired_review')
       and candidate.submitted_at<=v_now-interval '5 minutes'
       and not exists (select 1 from app.receiver_sms_payment_events event
         where event.provider_code=candidate.provider_code
           and event.reference_fingerprint=candidate.reference_fingerprint)
       and not exists (select 1 from app.onewin_receiver_sms_source_holds hold
         where hold.candidate_id=candidate.id)
       and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
         where result.candidate_id=candidate.id)
       and app.onewin_prior_unresolved_media_state(candidate.id,null)<>'wait'
     order by candidate.submitted_at,candidate.id
     limit 1 for update of candidate skip locked;
    if v_candidate.id is null then return 'empty'; end if;
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code)
      values(v_candidate.id,'no_receiver_sms_after_5m');
    return 'held_review';
  end if;

  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
    where payment_session.id=v_candidate.payment_session_id for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    v_candidate.provider_code || ':' || v_candidate.reference_fingerprint,20261021));
  select event.* into v_event from app.receiver_sms_payment_events event
    where event.provider_code=v_candidate.provider_code
      and event.reference_fingerprint=v_candidate.reference_fingerprint for share;
  if v_event.id is null then return 'empty'; end if;
  if exists (select 1 from app.receiver_sms_payment_conflicts conflict
       where conflict.existing_event_id=v_event.id)
    or not exists (select 1 from app.routine_telebirr_device_enrollments enrollment
       where enrollment.id=v_event.device_enrollment_id
         and enrollment.device_id=v_event.device_id
         and enrollment.device_key_id=v_event.device_key_id
         and enrollment.device_public_key_spki_sha256=v_event.device_public_key_spki_sha256
         and enrollment.valid_from<=v_event.observed_at
         and enrollment.valid_until>v_now
         and not exists (select 1 from app.routine_telebirr_device_enrollment_revocations revocation
           where revocation.enrollment_id=enrollment.id)) then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'signed_source_conflict',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;

  -- The source event has already passed the paired-phone signature and exact
  -- enrolled receiver binding at ingestion. Reuse the globally unique provider
  -- fingerprint when an older platform route materialized the same payment.
  insert into app.provider_payment_evidence(
    payment_provider_id,canonical_reference_ciphertext,
    canonical_reference_fingerprint,canonical_reference_masked,
    reference_encryption_key_version,evidence_source,provider_final_status,
    amount_minor,currency_code,occurred_at,matched_receiver_account_id,
    matched_receiver_account_version,evidence_digest,adapter_version,
    normalization_version,retrieved_at
  ) values (
    v_event.payment_provider_id,v_candidate.reference_ciphertext,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.reference_key_version,'receiver_sms','completed',
    v_event.amount_minor,'ETB',v_event.occurred_at,v_event.receiver_account_id,
    v_event.receiver_account_version,v_event.event_body_digest,
    'receiver-sms-paired-phone-v1','receiver-sms-v1',v_now
  ) on conflict (payment_provider_id,canonical_reference_fingerprint) do nothing;
  select evidence.* into v_evidence from app.provider_payment_evidence evidence
    where evidence.payment_provider_id=v_event.payment_provider_id
      and evidence.canonical_reference_fingerprint=v_candidate.reference_fingerprint
    for share;
  if v_evidence.id is null
    or v_evidence.provider_final_status<>'completed'
    or v_evidence.amount_minor<>v_event.amount_minor
    or v_evidence.currency_code<>'ETB'
    or v_evidence.occurred_at<>v_event.occurred_at
    or v_evidence.matched_receiver_account_id is distinct from v_event.receiver_account_id
    or v_evidence.matched_receiver_account_version is distinct from v_event.receiver_account_version then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'evidence_mismatch',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;

  v_result:=app.route_verified_onewin_payment(v_candidate.id,v_evidence.id);
  if v_result='unavailable' then
    insert into app.onewin_receiver_sms_settlement_retries(
      candidate_id,retry_after,unavailable_count,updated_at)
    values(v_candidate.id,v_now+interval '15 seconds',1,v_now)
    on conflict (candidate_id) do update
      set unavailable_count=least(1000000,
            app.onewin_receiver_sms_settlement_retries.unavailable_count+1),
          retry_after=v_now+interval '15 seconds',updated_at=v_now;
    return 'empty';
  end if;
  if v_result not in ('settled','held_review','duplicate') or v_result is null then
    raise exception 'The shared 1win payment router returned an unknown outcome.';
  end if;
  insert into app.onewin_receiver_sms_settlement_results(
    candidate_id,payment_event_id,provider_payment_evidence_id,outcome)
  values(v_candidate.id,v_event.id,v_evidence.id,v_result);
  if v_result='duplicate' then
    insert into app.onewin_receiver_sms_source_holds(candidate_id,reason_code,payment_event_id)
      values(v_candidate.id,'duplicate_payment',v_event.id)
      on conflict (candidate_id,reason_code) do nothing;
    return 'held_review';
  end if;
  return v_result;
end;
$$;

create or replace function app.settle_next_onewin_cbe_bank_verified()
returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_job app.onewin_cbe_bank_lookup_jobs%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_observation app.onewin_cbe_bank_receipt_observations%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_route_result text;
  v_reason text;
  v_sqlstate text;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_onewin_cbe_bank_settlement_runtime') then
    raise exception using errcode='42501',message='1win CBE Bank settlement is unavailable.';
  end if;

  -- One verified receipt is processed at a time per worker. SKIP LOCKED lets
  -- independent workers make progress without reusing the same candidate.
  select job.* into v_job from app.onewin_cbe_bank_lookup_jobs job
    join app.onewin_cbe_bank_receipt_observations observation
      on observation.candidate_id=job.candidate_id
   where job.status='verified'
     and not exists (select 1 from app.onewin_cbe_bank_settlement_results result
       where result.candidate_id=job.candidate_id)
     and app.onewin_prior_unresolved_media_state(job.candidate_id,observation.occurred_at)<>'wait'
   order by job.updated_at,job.candidate_id
   limit 1 for update of job skip locked;
  if v_job.candidate_id is null then return 'idle'; end if;

  -- An error in materialization or routing rolls back only the inner block.
  -- The verified observation stays immutable and the candidate is held for
  -- explicit review; an unknown external state is never retried blindly.
  begin
    select candidate.* into v_candidate
      from app.onewin_payment_proof_candidates candidate
     where candidate.id=v_job.candidate_id for update;
    select payment_session.* into v_session
      from app.onewin_payment_sessions payment_session
     where payment_session.id=v_candidate.payment_session_id for share;
    select observation.* into v_observation
      from app.onewin_cbe_bank_receipt_observations observation
     where observation.candidate_id=v_job.candidate_id for share;
    if v_candidate.id is null or v_session.id is null
      or v_observation.candidate_id is null
      or v_candidate.provider_code<>'cbe_bank'
      or v_candidate.duplicate_state<>'none'
      or v_candidate.proof_status not in ('pending_source','review_pending')
      or v_candidate.reference_fingerprint<>v_observation.reference_fingerprint
      or v_session.payment_provider_id<>v_observation.payment_provider_id
      or v_observation.source_kind<>v_job.source_kind
      or (v_observation.source_kind='pdf' and
        v_observation.adapter_version<>'cbe-bank-vat-receipt-v1')
      or (v_observation.source_kind='v2' and
        v_observation.adapter_version<>'cbe-bank-v2-json-v1')
    then
      v_reason:='source_mismatch';
    else
      -- Legacy KemerBet Bank settlement uses this same FT advisory key. The
      -- unique provider/FT evidence row is shared across both platforms.
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        'cbe_bank:'||v_candidate.reference_fingerprint,20261223));
      insert into app.provider_payment_evidence(
        payment_provider_id,canonical_reference_ciphertext,
        canonical_reference_fingerprint,canonical_reference_masked,
        reference_encryption_key_version,evidence_source,provider_final_status,
        amount_minor,currency_code,occurred_at,matched_receiver_account_id,
        matched_receiver_account_version,evidence_digest,adapter_version,
        normalization_version,retrieved_at
      ) values (
        v_observation.payment_provider_id,v_candidate.reference_ciphertext,
        v_candidate.reference_fingerprint,v_candidate.reference_masked,
        v_candidate.reference_key_version,'provider_receipt_lookup','completed',
        v_observation.amount_minor,'ETB',v_observation.occurred_at,
        v_observation.receiver_account_id,v_observation.receiver_account_version,
        v_observation.source_digest,v_observation.adapter_version,
        'cbe-bank-ft-v1',v_observation.retrieved_at
      ) on conflict (payment_provider_id,canonical_reference_fingerprint) do nothing;
      select evidence.* into v_evidence from app.provider_payment_evidence evidence
       where evidence.payment_provider_id=v_observation.payment_provider_id
         and evidence.canonical_reference_fingerprint=v_observation.reference_fingerprint
       for share;
      -- A prior KemerBet PDF and this v2 read can have different source
      -- digests. They may share the FT only when all payment facts agree.
      if v_evidence.id is null
        or v_evidence.evidence_source<>'provider_receipt_lookup'
        or v_evidence.provider_final_status<>'completed'
        or v_evidence.currency_code<>'ETB'
        or v_evidence.normalization_version<>'cbe-bank-ft-v1'
        or v_evidence.amount_minor<>v_observation.amount_minor
        or v_evidence.occurred_at<>v_observation.occurred_at
        or v_evidence.matched_receiver_account_id
          is distinct from v_observation.receiver_account_id
        or v_evidence.matched_receiver_account_version
          is distinct from v_observation.receiver_account_version
      then
        v_reason:='evidence_mismatch';
      else
        v_route_result:=app.route_verified_onewin_payment(v_candidate.id,v_evidence.id);
        if v_route_result='settled' then
          if not exists (select 1 from app.onewin_verified_payment_lineages lineage
            join app.deposit_payment_claims claim
              on claim.id=lineage.payment_claim_id
            where lineage.candidate_id=v_candidate.id
              and lineage.provider_payment_evidence_id=v_evidence.id
              and claim.provider_payment_evidence_id=v_evidence.id) then
            raise exception '1win Bank settlement has no durable one-use claim.';
          end if;
        elsif v_route_result='held_review' then
          if not exists (select 1 from app.onewin_owner_review_cases review
            where review.candidate_id=v_candidate.id
              and review.provider_payment_evidence_id=v_evidence.id) then
            raise exception '1win Bank settlement has no durable Owner case.';
          end if;
          v_reason:='owner_review';
        elsif v_route_result='duplicate' then
          v_reason:='duplicate_payment';
        elsif v_route_result='unavailable' then
          v_reason:='settlement_unavailable';
        else
          raise exception '1win Bank settlement returned an unknown result.';
        end if;
      end if;
    end if;
  exception when others then
    get stacked diagnostics v_sqlstate=returned_sqlstate;
    raise log '1win CBE Bank settlement failed (SQLSTATE %)',v_sqlstate;
    v_evidence:=null;
    v_route_result:=null;
    v_reason:='settlement_failed';
  end;

  if v_reason is null then
    insert into app.onewin_cbe_bank_settlement_results(
      candidate_id,provider_payment_evidence_id,outcome)
    values(v_job.candidate_id,v_evidence.id,'settled');
    update app.onewin_cbe_bank_lookup_jobs job
      set status='settled',last_reason=null,updated_at=v_now
      where job.candidate_id=v_job.candidate_id and job.status='verified';
    return 'settled';
  end if;
  insert into app.onewin_cbe_bank_settlement_results(
    candidate_id,provider_payment_evidence_id,outcome,reason_code)
  values(v_job.candidate_id,v_evidence.id,
    case when v_reason='duplicate_payment' then 'duplicate' else 'held_review' end,
    v_reason);
  update app.onewin_cbe_bank_lookup_jobs job
    set status='held_review',last_reason=v_reason,updated_at=v_now
    where job.candidate_id=v_job.candidate_id and job.status='verified';
  return 'held_review';
end;
$$;

create or replace function app.route_verified_onewin_payment(
  p_candidate_id uuid,p_provider_payment_evidence_id uuid
) returns text language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_binding app.onewin_payment_proof_event_bindings%rowtype;
  v_provider_code text;
  v_reason text;
  v_prior_media_state text;
  v_verification_mode app.feature_mode;
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_intent_id uuid:=pg_catalog.gen_random_uuid();
  v_opening_id uuid;
  v_submission_id uuid;
  v_verification_id uuid;
  v_claim_id uuid;
  v_target_id uuid;
begin
  if session_user not in ('postgres',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime')
    or p_candidate_id is null or p_provider_payment_evidence_id is null then
    raise exception using errcode='42501',
      message='The 1win verified payment route is unavailable.';
  end if;
  -- Reject obviously unrelated source tuples before taking the shared
  -- financial switch lock. The same facts are checked again under the
  -- evidence/candidate locks below, so this is only a fast preflight.
  if not exists (
    select 1 from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.provider_payment_evidence evidence
      on evidence.id=p_provider_payment_evidence_id
   where candidate.id=p_candidate_id
     and candidate.provider_code in ('telebirr','cbe_birr','cbe_bank')
     and payment_session.payment_provider_id=evidence.payment_provider_id
     and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
     and evidence.provider_final_status='completed') then
    return 'unavailable';
  end if;
  -- Legacy KemerBet claim acquisition takes payment_verification first and
  -- our shared INSERT guard then takes the evidence lock. Use that same order
  -- to avoid a cross-platform deadlock. No external call occurs here.
  select feature_switch.mode into v_verification_mode
    from app.feature_switches feature_switch
   where feature_switch.feature_key='payment_verification' for update;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:one-use-payment-evidence:'
      ||p_provider_payment_evidence_id::text,2027010122));
  select candidate.* into v_candidate from app.onewin_payment_proof_candidates candidate
   where candidate.id=p_candidate_id for update;
  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
   where payment_session.id=v_candidate.payment_session_id for update;
  select evidence.* into v_evidence from app.provider_payment_evidence evidence
   where evidence.id=p_provider_payment_evidence_id for key share;
  select policy.* into v_policy from app.onewin_deposit_amount_policies policy
   where policy.id=v_session.amount_policy_id
     and policy.version=v_session.amount_policy_version for share;
  select binding.* into v_binding from app.onewin_payment_proof_event_bindings binding
   where binding.origin_inbound_event_id=v_candidate.origin_inbound_event_id
     and binding.payment_session_id=v_session.id for share;
  select provider.code into v_provider_code from app.payment_providers provider
   where provider.id=v_session.payment_provider_id for share;
  if v_candidate.id is null or v_session.id is null or v_evidence.id is null
    or v_binding.origin_inbound_event_id is null or v_policy.id is null
    or v_provider_code is distinct from v_candidate.provider_code
    or v_evidence.payment_provider_id<>v_session.payment_provider_id
    or v_evidence.canonical_reference_fingerprint<>v_candidate.reference_fingerprint
    or v_evidence.provider_final_status<>'completed'
    or v_evidence.currency_code<>'ETB'
    or v_policy.minimum_amount_minor<>10000
    or v_policy.maximum_amount_minor<>2500000
    or v_policy.freshness_window_seconds<>3600
  then return 'unavailable'; end if;
  if v_candidate.duplicate_state<>'none'
    or v_candidate.proof_status='duplicate_review'
    or exists (select 1 from app.onewin_payment_proof_candidates earlier
      where earlier.payment_session_id=v_session.id
        and (earlier.submitted_at,earlier.id)<(v_candidate.submitted_at,v_candidate.id))
  then return 'duplicate'; end if;
  if v_candidate.provider_code='cbe_bank' then
    if not exists (select 1 from app.onewin_cbe_bank_receipt_observations observed
      join app.onewin_cbe_bank_lookup_jobs job on job.candidate_id=observed.candidate_id
      where observed.candidate_id=v_candidate.id and job.status='verified'
        and observed.reference_fingerprint=v_candidate.reference_fingerprint
        and observed.payment_provider_id=v_evidence.payment_provider_id
        and observed.receiver_account_id is not distinct from
          v_evidence.matched_receiver_account_id
        and observed.receiver_account_version is not distinct from
          v_evidence.matched_receiver_account_version
        and observed.amount_minor=v_evidence.amount_minor
        and observed.occurred_at=v_evidence.occurred_at)
    then return 'unavailable'; end if;
  elsif v_candidate.provider_code in ('telebirr','cbe_birr') then
    if not exists (select 1 from app.receiver_sms_payment_events sms
      where sms.provider_code=v_candidate.provider_code
        and sms.payment_provider_id=v_evidence.payment_provider_id
        and sms.reference_fingerprint=v_evidence.canonical_reference_fingerprint
        and sms.amount_minor=v_evidence.amount_minor
        and sms.occurred_at=v_evidence.occurred_at
        and sms.receiver_account_id is not distinct from
          v_evidence.matched_receiver_account_id
        and sms.receiver_account_version is not distinct from
          v_evidence.matched_receiver_account_version
        and not exists (select 1 from app.receiver_sms_payment_conflicts conflict
          where conflict.existing_event_id=sms.id))
    then return 'unavailable'; end if;
  else return 'unavailable'; end if;
  if exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_session_id=v_session.id
        and review.candidate_id=v_candidate.id
        and review.provider_payment_evidence_id=v_evidence.id)
  then return 'held_review'; end if;
  if exists (select 1 from app.onewin_verified_payment_lineages lineage
      where lineage.payment_session_id=v_session.id) then
    if exists (select 1 from app.onewin_verified_payment_lineages lineage
      where lineage.payment_session_id=v_session.id
        and lineage.candidate_id=v_candidate.id
        and lineage.provider_payment_evidence_id=v_evidence.id)
    then return 'settled'; end if;
    return 'duplicate';
  end if;
  if exists (select 1 from app.deposit_payment_claims claim
      where claim.provider_payment_evidence_id=v_evidence.id)
    or exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
      where reservation.provider_payment_evidence_id=v_evidence.id)
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.payment_session_id=v_session.id)
  then return 'duplicate'; end if;
  if v_session.status not in ('proof_pending','expired_review') then
    return 'unavailable';
  end if;
  v_prior_media_state:=app.onewin_prior_unresolved_media_state(
    v_candidate.id,v_evidence.occurred_at);
  if v_prior_media_state='wait' then return 'unavailable'; end if;
  if v_prior_media_state='review' then
    v_reason:='source_ambiguity';
  elsif v_evidence.matched_receiver_account_id is distinct from v_session.receiver_account_id
    or v_evidence.matched_receiver_account_version
      is distinct from v_session.receiver_account_version then
    v_reason:='receiver_mismatch';
  elsif v_evidence.amount_minor not between v_policy.minimum_amount_minor
      and v_policy.maximum_amount_minor then
    v_reason:='amount_out_of_range';
  elsif v_evidence.occurred_at<v_session.opened_at
    or v_evidence.occurred_at>v_candidate.submitted_at+interval '5 minutes'
    or v_evidence.occurred_at>v_now+interval '5 minutes' then
    v_reason:='source_ambiguity';
  elsif v_evidence.occurred_at+interval '1 hour'<=v_now
    or v_binding.late_review_required then
    v_reason:='payment_too_old';
  elsif not app.onewin_route_enabled_at(v_evidence.occurred_at)
    or exists (select 1 from app.onewin_route_control_history history
      where not history.enabled and history.changed_at>v_session.opened_at
        and history.changed_at<=v_now) then
    v_reason:='platform_off_at_payment';
  elsif v_binding.submission_review_required
    or not app.onewin_route_enabled_at(v_candidate.submitted_at)
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled) then
    v_reason:='platform_off_at_submission';
  elsif app.owner_payment_has_pause_history(v_provider_code,
      v_candidate.submitted_at,v_evidence.occurred_at) then
    v_reason:='method_off_at_payment';
  elsif v_candidate.provider_code in ('telebirr','cbe_birr') and exists (
    select 1 from app.onewin_receiver_sms_source_holds held
      where held.candidate_id=v_candidate.id
        and held.reason_code='no_receiver_sms_after_5m') then
    v_reason:='source_late_after_hold';
  elsif not exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code=v_provider_code and control.enabled)
    or not exists (select 1 from app.owner_deposit_availability control
      where control.singleton and control.enabled) then
    v_reason:='method_off_at_submission';
  elsif v_verification_mode is distinct from 'live' then
    v_reason:='global_pause_at_submission';
  end if;
  if v_reason is not null then
    insert into app.onewin_owner_review_cases(
      payment_session_id,candidate_id,provider_payment_evidence_id,
      reason_code,payment_amount_minor,payment_occurred_at,
      receiver_account_id,receiver_account_version
    ) values (
      v_session.id,v_candidate.id,v_evidence.id,v_reason,v_evidence.amount_minor,
      v_evidence.occurred_at,v_evidence.matched_receiver_account_id,
      v_evidence.matched_receiver_account_version
    );
    update app.onewin_payment_sessions
      set status='review',status_changed_at=v_now,updated_at=v_now
      where id=v_session.id;
    return 'held_review';
  end if;
  if v_policy.status<>'active'
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or v_now>=v_evidence.occurred_at+interval '1 hour' then
    return 'unavailable';
  end if;
  insert into app.onewin_verified_payment_openings(
    payment_session_id,candidate_id,provider_payment_evidence_id,
    deposit_intent_id
  ) values (v_session.id,v_candidate.id,v_evidence.id,v_intent_id)
  returning id into v_opening_id;
  insert into app.deposit_intents(
    id,customer_id,platform_id,player_account_id,payment_provider_id,
    receiver_account_id,deposit_policy_version_id,deposit_policy_version,
    expected_amount_minor,onewin_verified_payment_opening_id
  ) select v_intent_id,v_session.customer_id,platform.id,null,
      v_session.payment_provider_id,v_session.receiver_account_id,null,null,
      v_evidence.amount_minor,v_opening_id
      from app.platforms platform where platform.code='onewin';
  if not found then raise exception 'The 1win platform is unavailable.'; end if;
  update app.onewin_payment_sessions
    set deposit_intent_id=v_intent_id,authoritative_amount_minor=v_evidence.amount_minor,
        status='verified',status_changed_at=v_now,updated_at=v_now
    where id=v_session.id and deposit_intent_id is null;
  if not found then raise exception 'The 1win session was already linked.'; end if;
  update app.deposit_intents set status='verification_pending' where id=v_intent_id;
  insert into app.deposit_submissions(
    deposit_intent_id,submission_number,submitted_reference_ciphertext,
    submitted_reference_fingerprint,submitted_reference_masked,
    reference_encryption_key_version,status,origin_inbound_event_id,submitted_at
  ) values (v_intent_id,1,v_candidate.reference_ciphertext,
    v_candidate.reference_fingerprint,v_candidate.reference_masked,
    v_candidate.reference_key_version,'received',
    v_candidate.origin_inbound_event_id,v_candidate.submitted_at)
  returning id into v_submission_id;
  update app.deposit_submissions set status='verification_enqueued'
    where id=v_submission_id;
  insert into app.deposit_verification_attempts(
    deposit_intent_id,deposit_submission_id,attempt_number,outcome,
    provider_payment_evidence_id,adapter_version,response_digest,
    started_at,completed_at
  ) values (v_intent_id,v_submission_id,1,'verified',v_evidence.id,
    'onewin-authoritative-source-v1',v_evidence.evidence_digest,
    v_candidate.submitted_at,v_now)
  returning id into v_verification_id;
  v_claim_id:=app.claim_verified_deposit_payment(
    v_intent_id,v_verification_id,v_evidence.id);
  insert into app.onewin_credit_targets(
    deposit_intent_id,payment_claim_id,selection_id,target_version
  ) values (v_intent_id,v_claim_id,v_session.selection_id,1)
  returning id into v_target_id;
  insert into app.onewin_verified_payment_lineages(
    candidate_id,payment_session_id,provider_payment_evidence_id,
    opening_id,deposit_intent_id,deposit_submission_id,
    verification_attempt_id,payment_claim_id,credit_target_id
  ) values (v_candidate.id,v_session.id,v_evidence.id,v_opening_id,
    v_intent_id,v_submission_id,v_verification_id,v_claim_id,v_target_id);
  return 'settled';
end;
$$;
commit;
