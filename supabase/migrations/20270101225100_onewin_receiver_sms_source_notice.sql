-- Missing or conflicted signed SMS remains unverified. Use a separate
-- internal outcome code because the CBE Bank source claimer deliberately
-- cancels its own stale source_unavailable deliveries. Both render the same
-- honest Support guidance. No notification runtime grant is issued here.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_telegram_outcome_deliveries
  drop constraint onewin_telegram_outcome_deliveries_outcome_code_check;
alter table app.onewin_telegram_outcome_deliveries
  add constraint onewin_telegram_outcome_deliveries_outcome_code_check
  check (outcome_code in (
    'source_unavailable','sms_source_unavailable','review_needed',
    'correction_needed','rejected','credited'));
alter table app.onewin_telegram_outcome_deliveries
  drop constraint onewin_outcome_origin_shape;
alter table app.onewin_telegram_outcome_deliveries
  add constraint onewin_outcome_origin_shape check (
    (outcome_code='review_needed' and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code='rejected' and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code in ('source_unavailable','sms_source_unavailable')
      and candidate_id is not null and source_generation is not null
      and review_case_id is null and credit_attempt_id is null
      and amount_minor is null)
    or (outcome_code='correction_needed' and review_case_id is null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is not null and amount_minor is null)
    or (outcome_code='credited' and amount_minor is not null
      and candidate_id is null and source_generation is null
      and ((review_case_id is not null)<>(credit_attempt_id is not null)))
  );

create or replace function app.onewin_payment_candidate_visible_status(p_candidate_id uuid)
returns text language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select case
    when candidate.provider_code='cbe_bank'
      and candidate.proof_status in ('pending_source','review_pending','duplicate_review')
      and job.status='held_review'
      and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observation
        where observation.candidate_id=candidate.id)
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.candidate_id=candidate.id)
      then 'source_unavailable'
    when candidate.provider_code in ('telebirr','cbe_birr')
      and candidate.proof_status in ('pending_source','review_pending')
      and exists (select 1 from app.onewin_receiver_sms_source_holds hold
        where hold.candidate_id=candidate.id
          and hold.reason_code<>'duplicate_payment')
      and not exists (select 1 from app.onewin_receiver_sms_source_holds duplicate_hold
        where duplicate_hold.candidate_id=candidate.id
          and duplicate_hold.reason_code='duplicate_payment')
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.candidate_id=candidate.id)
      and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
        where result.candidate_id=candidate.id
          and result.outcome in ('settled','held_review','duplicate'))
      then 'source_unavailable'
    else candidate.proof_status end
  from app.onewin_payment_proof_candidates candidate
  left join app.onewin_cbe_bank_lookup_jobs job on job.candidate_id=candidate.id
  where candidate.id=p_candidate_id
$$;
alter function app.onewin_payment_candidate_visible_status(uuid) owner to postgres;
revoke all on function app.onewin_payment_candidate_visible_status(uuid)
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.claim_telegram_onewin_sms_source_unavailable()
returns table (
  notification_id uuid,
  lease_token uuid,
  private_chat_id bigint,
  platform_code text,
  outcome_code text,
  amount_minor bigint,
  show_support_button boolean
) language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_now timestamptz:=pg_catalog.clock_timestamp();
  v_delivery_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',
      message='1win receiver SMS notice is unavailable.';
  end if;

  -- One notice per candidate. Source absence never creates a paid Owner case.
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,candidate_id,source_generation,private_chat_id,
    outcome_code,next_attempt_at
  )
  select payment_session.id,candidate.id,1,telegram_identity.private_chat_id,
         'sms_source_unavailable',v_now
    from app.onewin_receiver_sms_source_holds hold
    join app.onewin_payment_proof_candidates candidate on candidate.id=hold.candidate_id
    join app.onewin_payment_sessions payment_session
      on payment_session.id=candidate.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=payment_session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where candidate.provider_code in ('telebirr','cbe_birr')
     and payment_session.status in ('proof_pending','expired_review')
     and hold.reason_code<>'duplicate_payment'
     and (hold.reason_code<>'no_receiver_sms_after_5m'
       or not exists (select 1 from app.receiver_sms_payment_events event
         where event.provider_code=candidate.provider_code
           and event.reference_fingerprint=candidate.reference_fingerprint))
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.candidate_id=candidate.id)
     and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
       where result.candidate_id=candidate.id
         and result.outcome in ('settled','held_review','duplicate'))
     and not exists (select 1 from app.onewin_telegram_outcome_deliveries existing
       where existing.candidate_id=candidate.id
         and existing.outcome_code='sms_source_unavailable'
         and existing.source_generation=1)
   order by hold.held_at,candidate.id limit 100
  on conflict do nothing;

  -- If a delayed signed event arrives, suppress an unsent missing-source
  -- notice while the matched payment is routed only to paid Owner review.
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='sms_source_unavailable'
     and delivery.status in ('pending','leased')
     and not exists (
       select 1 from app.onewin_receiver_sms_source_holds hold
         join app.onewin_payment_proof_candidates candidate
           on candidate.id=hold.candidate_id
         join app.onewin_payment_sessions payment_session
           on payment_session.id=candidate.payment_session_id
        where candidate.id=delivery.candidate_id
          and payment_session.id=delivery.payment_session_id
          and payment_session.status in ('proof_pending','expired_review')
          and hold.reason_code<>'duplicate_payment'
          and (hold.reason_code<>'no_receiver_sms_after_5m'
            or not exists (select 1 from app.receiver_sms_payment_events event
              where event.provider_code=candidate.provider_code
                and event.reference_fingerprint=candidate.reference_fingerprint))
          and not exists (select 1 from app.onewin_owner_review_cases review
            where review.candidate_id=candidate.id)
          and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
            where result.candidate_id=candidate.id
              and result.outcome in ('settled','held_review','duplicate'))
     );

  update app.onewin_telegram_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='sms_source_unavailable'
     and delivery.status='leased' and delivery.attempts>=10
     and delivery.lease_expires_at<=v_now;
  select delivery.id into v_delivery_id
    from app.onewin_telegram_outcome_deliveries delivery
   where delivery.outcome_code='sms_source_unavailable'
     and delivery.status in ('pending','leased') and delivery.attempts<10
     and delivery.next_attempt_at<=v_now
     and (delivery.status='pending' or delivery.lease_expires_at<=v_now)
   order by delivery.next_attempt_at,delivery.created_at,delivery.id
   limit 1 for update skip locked;
  if v_delivery_id is null then return; end if;
  return query
  update app.onewin_telegram_outcome_deliveries delivery
     set status='leased',attempts=delivery.attempts+1,
         lease_token=pg_catalog.gen_random_uuid(),
         lease_expires_at=v_now+interval '90 seconds',
         next_attempt_at=v_now+interval '90 seconds',updated_at=v_now
   where delivery.id=v_delivery_id
   returning delivery.id,delivery.lease_token,delivery.private_chat_id,
             'onewin'::text,delivery.outcome_code,delivery.amount_minor,true;
end;
$$;
alter function app.claim_telegram_onewin_sms_source_unavailable() owner to postgres;
revoke all on function app.claim_telegram_onewin_sms_source_unavailable()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

-- A signed source can arrive while an unverified Support notice is pending or
-- leased. Cancel it in the same transaction that commits the terminal route,
-- before the later duplicate or paid-review notification is projected.
create function app.cancel_onewin_sms_source_notice_after_settlement()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,
         updated_at=pg_catalog.clock_timestamp()
   where delivery.candidate_id=new.candidate_id
     and delivery.outcome_code='sms_source_unavailable'
     and delivery.status in ('pending','leased');
  return new;
end;
$$;
alter function app.cancel_onewin_sms_source_notice_after_settlement() owner to postgres;
revoke all on function app.cancel_onewin_sms_source_notice_after_settlement()
  from public,anon,authenticated,service_role;
create trigger onewin_sms_source_notice_cancel_after_settlement
  after insert on app.onewin_receiver_sms_settlement_results
  for each row execute function app.cancel_onewin_sms_source_notice_after_settlement();

commit;
