-- A verified Bank source can stop at the ledger boundary without proving a
-- paid Owner-review case. Give that terminal technical hold a distinct Support
-- notice. It neither claims the FT nor authorizes platform credit.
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
    'source_unavailable','sms_source_unavailable',
    'bank_settlement_unavailable','duplicate_payment',
    'review_needed','correction_needed','rejected','credited'));
alter table app.onewin_telegram_outcome_deliveries
  drop constraint onewin_outcome_origin_shape;
alter table app.onewin_telegram_outcome_deliveries
  add constraint onewin_outcome_origin_shape check (
    (outcome_code in ('review_needed','rejected') and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code in ('source_unavailable','sms_source_unavailable',
       'bank_settlement_unavailable','duplicate_payment')
      and candidate_id is not null and source_generation is not null
      and review_case_id is null and credit_attempt_id is null
      and amount_minor is null)
    or (outcome_code='correction_needed' and review_case_id is null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is not null and amount_minor is null)
    or (outcome_code='credited' and amount_minor is not null
      and candidate_id is null and source_generation is null
      and ((review_case_id is not null) <> (credit_attempt_id is not null)))
  );
create index onewin_outcome_bank_technical_open_idx
  on app.onewin_telegram_outcome_deliveries(created_at,id)
  where outcome_code='bank_settlement_unavailable'
    and status in ('pending','leased');

create function app.queue_onewin_bank_settlement_unavailable_notice()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if new.outcome<>'held_review' or new.reason_code not in
    ('source_mismatch','evidence_mismatch',
     'settlement_unavailable','settlement_failed') then
    return new;
  end if;
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,candidate_id,source_generation,private_chat_id,
    outcome_code,next_attempt_at)
  select session.id,candidate.id,1,telegram_identity.private_chat_id,
         'bank_settlement_unavailable',pg_catalog.clock_timestamp()
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions session on session.id=candidate.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where candidate.id=new.candidate_id
     and candidate.provider_code='cbe_bank'
     and candidate.duplicate_state='none'
     and candidate.proof_status in ('pending_source','review_pending')
     and session.status in ('proof_pending','expired_review')
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.candidate_id=candidate.id)
  on conflict do nothing;
  return new;
end;
$$;
alter function app.queue_onewin_bank_settlement_unavailable_notice() owner to postgres;
revoke all on function app.queue_onewin_bank_settlement_unavailable_notice()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
create trigger onewin_bank_settlement_unavailable_notice
  after insert on app.onewin_cbe_bank_settlement_results
  for each row execute function app.queue_onewin_bank_settlement_unavailable_notice();

create or replace function app.onewin_payment_candidate_visible_status(p_candidate_id uuid)
returns text language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select case
    when exists (select 1 from app.onewin_receiver_sms_settlement_results result
      where result.candidate_id=candidate.id and result.outcome='duplicate')
      or exists (select 1 from app.onewin_cbe_bank_settlement_results result
        where result.candidate_id=candidate.id and result.outcome='duplicate')
      then 'duplicate_payment'
    when candidate.provider_code='cbe_bank'
      and exists (select 1 from app.onewin_cbe_bank_settlement_results result
        where result.candidate_id=candidate.id and result.outcome='held_review'
          and result.reason_code in ('source_mismatch','evidence_mismatch',
            'settlement_unavailable','settlement_failed'))
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.candidate_id=candidate.id)
      then 'source_unavailable'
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
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.candidate_id=candidate.id)
      and not exists (select 1 from app.onewin_receiver_sms_settlement_results result
        where result.candidate_id=candidate.id
          and result.outcome in ('settled','held_review'))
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

-- Keep the existing bounded outbox poll, review eligibility, and retry logic.
-- Its original body becomes a private base; the public runtime entry now
-- cancels stale Bank technical notices and marks that result Support-only.
alter function app.claim_telegram_onewin_outcome()
  rename to claim_telegram_onewin_outcome_base;
create function app.claim_telegram_onewin_outcome()
returns table(
  notification_id uuid,lease_token uuid,private_chat_id bigint,
  platform_code text,outcome_code text,amount_minor bigint,
  show_support_button boolean)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',message='1win outcome delivery is unavailable.';
  end if;
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='bank_settlement_unavailable'
     and delivery.status in ('pending','leased')
     and not exists (
       select 1 from app.onewin_cbe_bank_settlement_results result
       join app.onewin_payment_proof_candidates candidate
         on candidate.id=result.candidate_id
       join app.onewin_payment_sessions session
         on session.id=candidate.payment_session_id
      where result.candidate_id=delivery.candidate_id
        and session.id=delivery.payment_session_id
        and candidate.provider_code='cbe_bank'
        and result.outcome='held_review'
        and result.reason_code in ('source_mismatch','evidence_mismatch',
          'settlement_unavailable','settlement_failed')
        and session.status in ('proof_pending','expired_review')
        and not exists (select 1 from app.onewin_owner_review_cases review
          where review.candidate_id=candidate.id)
        and not exists (select 1 from app.onewin_cbe_bank_settlement_results duplicate
          where duplicate.candidate_id=candidate.id and duplicate.outcome='duplicate')
     );
  return query
    select original.notification_id,original.lease_token,
      original.private_chat_id,original.platform_code,original.outcome_code,
      original.amount_minor,
      (original.show_support_button
        or original.outcome_code='bank_settlement_unavailable')
    from app.claim_telegram_onewin_outcome_base() original;
end;
$$;
alter function app.claim_telegram_onewin_outcome() owner to postgres;
revoke all on function app.claim_telegram_onewin_outcome()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.claim_telegram_onewin_outcome_base()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
comment on function app.claim_telegram_onewin_outcome() is
  'Bounded 1win outcome poll with Support-only terminal Bank settlement holds.';
commit;
