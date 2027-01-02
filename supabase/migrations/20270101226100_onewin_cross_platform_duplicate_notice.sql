-- A source-verified 1win candidate can lose the global one-use claim to an
-- earlier KemerBet or other 1win claim after its initial "details received"
-- reply. Project that terminal duplicate as a durable Support notice. This
-- migration adds no payment authority or runtime grant.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_telegram_outcome_deliveries
  drop constraint onewin_telegram_outcome_deliveries_outcome_code_check;
alter table app.onewin_telegram_outcome_deliveries
  add constraint onewin_telegram_outcome_deliveries_outcome_code_check
  check (outcome_code in (
    'source_unavailable','sms_source_unavailable','duplicate_payment',
    'review_needed','correction_needed','rejected','credited'));
alter table app.onewin_telegram_outcome_deliveries
  drop constraint onewin_outcome_origin_shape;
alter table app.onewin_telegram_outcome_deliveries
  add constraint onewin_outcome_origin_shape check (
    (outcome_code in ('review_needed','rejected') and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code in ('source_unavailable','sms_source_unavailable','duplicate_payment')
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

-- A repeated proof in the same session must report the terminal duplicate,
-- even when its immutable original candidate had duplicate_state='none'.
create or replace function app.onewin_payment_candidate_visible_status(p_candidate_id uuid)
returns text language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select case
    when exists (select 1 from app.onewin_receiver_sms_settlement_results result
      where result.candidate_id=candidate.id and result.outcome='duplicate')
      or exists (select 1 from app.onewin_cbe_bank_settlement_results result
        where result.candidate_id=candidate.id and result.outcome='duplicate')
      then 'duplicate_payment'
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

create function app.queue_onewin_cross_platform_duplicate_notice()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
  if new.outcome<>'duplicate' then return new; end if;
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,candidate_id,source_generation,private_chat_id,
    outcome_code,next_attempt_at
  )
  select session.id,candidate.id,1,telegram_identity.private_chat_id,
         'duplicate_payment',pg_catalog.clock_timestamp()
    from app.onewin_payment_proof_candidates candidate
    join app.onewin_payment_sessions session on session.id=candidate.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where candidate.id=new.candidate_id
     and candidate.provider_code in ('telebirr','cbe_birr','cbe_bank')
     and candidate.proof_status in ('pending_source','review_pending')
     and candidate.duplicate_state='none'
  on conflict do nothing;
  return new;
end;
$$;
alter function app.queue_onewin_cross_platform_duplicate_notice() owner to postgres;
revoke all on function app.queue_onewin_cross_platform_duplicate_notice()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
create trigger onewin_sms_duplicate_notice
  after insert on app.onewin_receiver_sms_settlement_results
  for each row execute function app.queue_onewin_cross_platform_duplicate_notice();
create trigger onewin_cbe_bank_duplicate_notice
  after insert on app.onewin_cbe_bank_settlement_results
  for each row execute function app.queue_onewin_cross_platform_duplicate_notice();

commit;
