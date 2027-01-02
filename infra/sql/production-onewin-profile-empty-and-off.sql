-- Read-only gate for the first 1win profile start. A prior successful start
-- uses the separate route-Off recovery gate, so late source evidence can be
-- reconciled by restarted workers instead of blocking recovery.
select case when
  (select count(*) from app.onewin_route_control where singleton and not enabled) = 1
  and not exists (select 1 from app.onewin_profile_ready_receipts where ready)
  and (select count(*) from app.onewin_credit_transport_control
         where singleton and not profile_ready and not enabled
           and drain_request_id is null) = 1
  and not exists (select 1 from app.onewin_payment_source_controls where ready)
  and pg_catalog.to_regprocedure('app.claim_telegram_onewin_sms_source_unavailable()') is not null
  and pg_catalog.has_function_privilege(
    'fetanagent_player_actions_runtime'::regrole,
    pg_catalog.to_regprocedure('app.claim_telegram_onewin_sms_source_unavailable()'),
    'EXECUTE') is true
  and pg_catalog.to_regrole('fetanagent_onewin_cbe_bank_lookup_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_cbe_bank_settlement_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_receiver_sms_settlement_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_credit_runtime') is not null
  and pg_catalog.to_regprocedure('app.arm_onewin_credit_release_drain(uuid)') is not null
  and pg_catalog.to_regprocedure('app.onewin_credit_release_idle()') is not null
  and pg_catalog.to_regprocedure('app.disarm_onewin_credit_release_drain(uuid)') is not null
  and not exists (
    select 1 from app.onewin_payment_sessions
     where status<>'cancelled'
  )
  and not exists (
    select 1 from app.onewin_owner_review_cases
     where status in ('open','awaiting_manual_credit')
  )
  and not exists (
    select 1 from app.onewin_cbe_bank_lookup_jobs
     where status in ('queued','leased','retry_wait','verified')
  )
  and not exists (
    select 1 from app.onewin_telegram_media_bindings binding
      join app.telegram_deposit_media_jobs job
        on job.telegram_update_id = binding.telegram_update_id
     where job.status in ('pending','leased')
  )
  and not exists (
    select 1 from app.onewin_api_credit_attempts
     where status in ('prepared','final_action_fenced','uncertain')
  )
  and not exists (
    select 1 from app.onewin_telegram_outcome_deliveries
     where status in ('pending','leased')
  )
  and not exists (
    select 1 from app.onewin_owner_review_cases review
     where review.status='resolved' and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries delivery
        where delivery.review_case_id=review.id
          and delivery.outcome_code=case
            when review.resolution_code in
              ('manually_credited','reconciled_credited') then 'credited'
            when review.resolution_code='rejected' then 'rejected'
            else null end
          and delivery.status in ('sent','unavailable')
     )
  )
  and not exists (
    select 1 from app.onewin_payment_sessions payment_session
     where payment_session.status='review' and not exists (
       select 1 from app.onewin_owner_review_cases review
        where review.payment_session_id=payment_session.id
          and review.status='resolved'
     )
  )
  and not exists (
    select 1 from app.onewin_payment_sessions payment_session
     where payment_session.status='completed' and not exists (
       select 1 from app.onewin_api_credit_attempts attempt
         join app.onewin_credit_targets target on target.id=attempt.target_id
         join app.onewin_telegram_outcome_deliveries delivery
           on delivery.credit_attempt_id=attempt.id
        where target.deposit_intent_id=payment_session.deposit_intent_id
          and attempt.status='confirmed'
          and delivery.payment_session_id=payment_session.id
          and delivery.outcome_code='credited'
          and delivery.status in ('sent','unavailable')
     )
  )
  and not exists (
    select 1 from app.onewin_api_credit_attempts attempt
     where attempt.status='confirmed' and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries delivery
        where delivery.credit_attempt_id=attempt.id
          and delivery.outcome_code='credited'
          and delivery.status in ('sent','unavailable')
     )
  )
  then 'ready' else 'blocked' end;
