-- A prior guarded profile was stopped after its then-known work drained. A
-- later authoritative source may now have arrived for a historical Support
-- case, so restart the workers/notifier with Owner admission still Off. This
-- gate never authorizes a new credit or overrides an unresolved final fence.
select case when
  (select count(*) from app.onewin_route_control where singleton and not enabled) = 1
  and (select count(*) from app.onewin_credit_transport_control
         where singleton and not profile_ready and not enabled
           and drain_request_id is null) = 1
  and not exists (select 1 from app.onewin_payment_source_controls where ready)
  and (select max(recorded_at) from app.onewin_profile_ready_receipts
         where not ready) >
      (select max(recorded_at) from app.onewin_profile_ready_receipts
         where ready)
  and pg_catalog.to_regprocedure('app.claim_telegram_onewin_sms_source_unavailable()')
    is not null
  and pg_catalog.has_function_privilege(
    'fetanagent_player_actions_runtime'::regrole,
    pg_catalog.to_regprocedure('app.claim_telegram_onewin_sms_source_unavailable()'),
    'EXECUTE') is true
  and pg_catalog.to_regrole('fetanagent_onewin_cbe_bank_lookup_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_cbe_bank_settlement_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_receiver_sms_settlement_runtime') is not null
  and pg_catalog.to_regrole('fetanagent_onewin_credit_runtime') is not null
  and not exists (select 1 from app.onewin_api_credit_attempts attempt
     where attempt.status in ('final_action_fenced','uncertain')
       or (attempt.status='prepared'
         and attempt.lease_expires_at>pg_catalog.clock_timestamp()))
  then 'ready' else 'blocked' end;
