-- Separate, inert 1win paid-review and Telegram outcome records. A screenshot
-- cannot create a review: every case must name authoritative payment evidence.
-- No runtime role receives a new grant and no route is enabled here.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_payment_proof_candidates
  add constraint onewin_proof_candidate_id_session_key unique (id,payment_session_id);

create table app.onewin_owner_review_cases (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  payment_session_id uuid not null unique references app.onewin_payment_sessions(id) on delete restrict,
  candidate_id uuid not null unique,
  provider_payment_evidence_id uuid not null references app.provider_payment_evidence(id) on delete restrict,
  deposit_intent_id uuid references app.deposit_intents(id) on delete restrict,
  payment_claim_id uuid references app.deposit_payment_claims(id) on delete restrict,
  credit_attempt_id uuid references app.onewin_api_credit_attempts(id) on delete restrict,
  reason_code text not null check (reason_code in (
    'amount_out_of_range','payment_too_old','method_off_at_payment',
    'global_pause_at_payment','method_off_at_submission',
    'global_pause_at_submission','platform_off_at_payment',
    'platform_off_at_submission','platform_paused_before_credit',
    'method_paused_before_credit','global_paused_before_credit',
    'source_late_after_hold',
    'receiver_mismatch','duplicate_payment',
    'source_ambiguity','credit_preflight_failed','credit_uncertain',
    'correction_unresolved'
  )),
  status text not null default 'open' check (status in ('open','awaiting_manual_credit','resolved')),
  resolution_code text check (resolution_code in (
    'manually_credited','rejected','reconciled_credited',
    'reconciled_no_credit'
  )),
  payment_amount_minor bigint not null check (payment_amount_minor > 0),
  payment_occurred_at timestamptz not null,
  receiver_account_id uuid,
  receiver_account_version integer,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  approved_at timestamptz,
  resolved_at timestamptz,
  original_attempt_reviewed_at timestamptz,
  constraint onewin_owner_review_candidate_session_fkey
    foreign key(candidate_id,payment_session_id)
    references app.onewin_payment_proof_candidates(id,payment_session_id) on delete restrict,
  constraint onewin_owner_review_receiver_shape check (
    (receiver_account_id is null) = (receiver_account_version is null)
  ),
  constraint onewin_owner_review_credit_shape check (
    (credit_attempt_id is null or (deposit_intent_id is not null and payment_claim_id is not null))
    and (payment_claim_id is null or deposit_intent_id is not null)
    and (reason_code not in ('credit_preflight_failed','credit_uncertain','correction_unresolved')
      or credit_attempt_id is not null)
  ),
  constraint onewin_owner_review_resolution_shape check (
    (status='open' and approved_at is null and resolution_code is null and resolved_at is null)
    or (status='awaiting_manual_credit' and approved_at is not null
      and resolution_code is null and resolved_at is null)
    or (status='resolved' and resolution_code is not null and resolved_at is not null
      and ((resolution_code='manually_credited' and approved_at is not null)
        or (resolution_code<>'manually_credited' and approved_at is null)))
  ),
  constraint onewin_owner_review_reviewed_attempt_shape check (
    original_attempt_reviewed_at is null or (
      reason_code='credit_uncertain' and status='resolved'
      and resolution_code='reconciled_credited'
    )
  )
);
create unique index onewin_owner_review_claim_once_idx
  on app.onewin_owner_review_cases(payment_claim_id) where payment_claim_id is not null;
create index onewin_owner_review_open_idx
  on app.onewin_owner_review_cases(created_at,id) where status='open';

create function app.guard_onewin_owner_review_case()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_claim app.deposit_payment_claims%rowtype;
  v_attempt app.onewin_api_credit_attempts%rowtype;
begin
  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
      or old.payment_session_id is distinct from new.payment_session_id
      or old.candidate_id is distinct from new.candidate_id
      or old.provider_payment_evidence_id is distinct from new.provider_payment_evidence_id
      or old.deposit_intent_id is distinct from new.deposit_intent_id
      or old.payment_claim_id is distinct from new.payment_claim_id
      or old.credit_attempt_id is distinct from new.credit_attempt_id
      or old.reason_code is distinct from new.reason_code
      or old.payment_amount_minor is distinct from new.payment_amount_minor
      or old.payment_occurred_at is distinct from new.payment_occurred_at
      or old.receiver_account_id is distinct from new.receiver_account_id
      or old.receiver_account_version is distinct from new.receiver_account_version
      or old.created_at is distinct from new.created_at
      or not ((old.status='open' and new.status in ('awaiting_manual_credit','resolved'))
        or (old.status='awaiting_manual_credit' and new.status='resolved'))
      or (old.status='awaiting_manual_credit' and old.approved_at is distinct from new.approved_at)
      or (old.status='open' and new.status='awaiting_manual_credit'
        and (new.resolution_code is not null or new.resolved_at is not null))
      or (old.status='open' and new.status='resolved'
        and new.resolution_code='manually_credited')
      or (old.status='awaiting_manual_credit' and new.status='resolved'
        and new.resolution_code<>'manually_credited') then
      raise exception '1win review origin is immutable.';
    end if;
    return new;
  end if;
  select candidate.* into v_candidate from app.onewin_payment_proof_candidates candidate
   where candidate.id = new.candidate_id and candidate.payment_session_id = new.payment_session_id;
  select session.* into v_session from app.onewin_payment_sessions session
   where session.id = new.payment_session_id;
  select evidence.* into v_evidence from app.provider_payment_evidence evidence
   where evidence.id = new.provider_payment_evidence_id;
  if v_candidate.id is null or v_session.id is null or v_evidence.id is null
    or v_evidence.provider_final_status <> 'completed'
    or v_evidence.currency_code <> 'ETB'
    or v_evidence.payment_provider_id <> v_session.payment_provider_id
    or v_evidence.canonical_reference_fingerprint <> v_candidate.reference_fingerprint
    or v_evidence.amount_minor <> new.payment_amount_minor
    or v_evidence.occurred_at <> new.payment_occurred_at
    or v_evidence.matched_receiver_account_id is distinct from new.receiver_account_id
    or v_evidence.matched_receiver_account_version is distinct from new.receiver_account_version then
    raise exception '1win review requires matching authoritative payment evidence.';
  end if;
  if new.deposit_intent_id is not null and
    v_session.deposit_intent_id is distinct from new.deposit_intent_id then
    raise exception '1win review intent does not match its payment session.';
  end if;
  if new.payment_claim_id is not null then
    select claim.* into v_claim from app.deposit_payment_claims claim
     where claim.id = new.payment_claim_id;
    if v_claim.id is null
      or v_claim.deposit_intent_id <> new.deposit_intent_id
      or v_claim.provider_payment_evidence_id <> new.provider_payment_evidence_id then
      raise exception '1win review claim does not match its verified payment.';
    end if;
  end if;
  if new.credit_attempt_id is not null then
    select attempt.* into v_attempt from app.onewin_api_credit_attempts attempt
     where attempt.id = new.credit_attempt_id;
    if v_attempt.id is null or v_attempt.payment_claim_id <> new.payment_claim_id then
      raise exception '1win review attempt does not match its payment claim.';
    end if;
  end if;
  return new;
end;
$$;
create trigger guard_onewin_owner_review_case
  before insert or update on app.onewin_owner_review_cases
  for each row execute function app.guard_onewin_owner_review_case();
create trigger onewin_owner_review_no_delete
  before delete on app.onewin_owner_review_cases
  for each row execute function app.reject_deposit_ledger_delete();
alter function app.guard_onewin_owner_review_case() owner to postgres;
revoke all on function app.guard_onewin_owner_review_case()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;
alter table app.onewin_owner_review_cases owner to postgres;
alter table app.onewin_owner_review_cases enable row level security;
alter table app.onewin_owner_review_cases force row level security;
revoke all on app.onewin_owner_review_cases
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;

-- The Owner receives the customer-confirmed 1win User ID only inside this
-- separately authorized view. No full payment reference or API key leaves SQL.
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
         false,false,false,notice.status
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
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;

create table app.onewin_telegram_outcome_deliveries (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  payment_session_id uuid not null references app.onewin_payment_sessions(id) on delete restrict,
  candidate_id uuid references app.onewin_payment_proof_candidates(id) on delete restrict,
  source_generation bigint check (source_generation > 0),
  review_case_id uuid references app.onewin_owner_review_cases(id) on delete restrict,
  credit_attempt_id uuid references app.onewin_api_credit_attempts(id) on delete restrict,
  private_chat_id bigint not null check (private_chat_id > 0 and private_chat_id <= 9007199254740991),
  outcome_code text not null check (outcome_code in (
    'source_unavailable','review_needed','correction_needed','rejected','credited')),
  amount_minor bigint check (amount_minor > 0),
  status text not null default 'pending'
    check (status in ('pending','leased','sent','unavailable','cancelled')),
  attempts smallint not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default pg_catalog.clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  telegram_message_id bigint check (telegram_message_id > 0),
  sent_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_outcome_candidate_session_fkey
    foreign key(candidate_id,payment_session_id)
    references app.onewin_payment_proof_candidates(id,payment_session_id)
    on delete restrict,
  constraint onewin_outcome_origin_shape check (
    (outcome_code='review_needed' and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code='rejected' and review_case_id is not null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is null and amount_minor is null)
    or (outcome_code='source_unavailable' and candidate_id is not null
      and source_generation is not null
      and review_case_id is null and credit_attempt_id is null and amount_minor is null)
    or (outcome_code='correction_needed' and review_case_id is null
      and candidate_id is null and source_generation is null
      and credit_attempt_id is not null and amount_minor is null)
    or (outcome_code='credited' and amount_minor is not null
      and candidate_id is null and source_generation is null
      and ((review_case_id is not null) <> (credit_attempt_id is not null)))
  ),
  constraint onewin_outcome_delivery_shape check (
    (status='pending' and lease_token is null and lease_expires_at is null
      and sent_at is null and telegram_message_id is null)
    or (status='leased' and lease_token is not null and lease_expires_at is not null
      and sent_at is null and telegram_message_id is null)
    or (status='sent' and lease_token is not null and lease_expires_at is null
      and sent_at is not null and telegram_message_id is not null)
    or (status in ('unavailable','cancelled') and lease_token is null
      and lease_expires_at is null and sent_at is null and telegram_message_id is null)
  )
);
create unique index onewin_outcome_case_code_once_idx
  on app.onewin_telegram_outcome_deliveries(review_case_id,outcome_code)
  where review_case_id is not null;
create unique index onewin_outcome_candidate_code_once_idx
  on app.onewin_telegram_outcome_deliveries(candidate_id,outcome_code,source_generation)
  where candidate_id is not null;
create unique index onewin_outcome_credit_attempt_once_idx
  on app.onewin_telegram_outcome_deliveries(credit_attempt_id)
  where credit_attempt_id is not null;
create index onewin_outcome_pending_idx
  on app.onewin_telegram_outcome_deliveries(next_attempt_at,created_at,id)
  where status in ('pending','leased');
alter table app.onewin_telegram_outcome_deliveries owner to postgres;
alter table app.onewin_telegram_outcome_deliveries enable row level security;
alter table app.onewin_telegram_outcome_deliveries force row level security;
revoke all on app.onewin_telegram_outcome_deliveries
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;

-- A bounded poll creates separate deliveries from an open paid case or a
-- durably confirmed 1win API response. No customer proof creates a delivery.
create function app.claim_telegram_onewin_outcome()
returns table (
  notification_id uuid,
  lease_token uuid,
  private_chat_id bigint,
  platform_code text,
  outcome_code text,
  amount_minor bigint,
  show_support_button boolean
)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_delivery_id uuid;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501', message='1win outcome delivery is unavailable.';
  end if;
  -- A source failure cannot prove that money arrived. Notify the customer
  -- without opening an Owner paid-review case or claiming the reference.
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,candidate_id,source_generation,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select session.id,candidate.id,job.failure_generation,telegram_identity.private_chat_id,
         'source_unavailable',null,v_now
    from app.onewin_cbe_bank_lookup_jobs job
    join app.onewin_payment_proof_candidates candidate on candidate.id=job.candidate_id
    join app.onewin_payment_sessions session on session.id=candidate.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where job.status='held_review' and job.failure_generation>0
     and candidate.provider_code='cbe_bank'
     and candidate.duplicate_state='none'
     and session.status in ('proof_pending','expired_review')
     and not exists (
       select 1 from app.onewin_cbe_bank_receipt_observations observation
        where observation.candidate_id=candidate.id
     )
     and not exists (
       select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=session.payment_provider_id
          and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
          and evidence.provider_final_status='completed'
     )
     and not exists (
       select 1 from app.onewin_owner_review_cases review
        where review.payment_session_id=session.id
     )
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.candidate_id=candidate.id
          and existing.outcome_code='source_unavailable'
          and existing.source_generation=job.failure_generation
     )
   order by job.updated_at,candidate.id limit 100
  on conflict do nothing;

  -- A later official v2 link can restart the same FT candidate. Never send a
  -- stale source-failure notice after that retry or a verified source result.
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='source_unavailable'
     and delivery.status in ('pending','leased')
     and not exists (
       select 1 from app.onewin_cbe_bank_lookup_jobs job
         join app.onewin_payment_proof_candidates candidate
           on candidate.id=job.candidate_id
         join app.onewin_payment_sessions session
           on session.id=candidate.payment_session_id
        where candidate.id=delivery.candidate_id
          and session.id=delivery.payment_session_id
          and job.status='held_review'
          and job.failure_generation=delivery.source_generation
          and session.status in ('proof_pending','expired_review')
          and not exists (
            select 1 from app.onewin_cbe_bank_receipt_observations observation
             where observation.candidate_id=candidate.id
          )
          and not exists (
            select 1 from app.provider_payment_evidence evidence
             where evidence.payment_provider_id=session.payment_provider_id
               and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
               and evidence.provider_final_status='completed'
          )
          and not exists (
            select 1 from app.onewin_owner_review_cases review
             where review.payment_session_id=session.id
          )
     );

  -- A correction prompt is permitted only after an authoritative payment and
  -- an exact, durably recorded CASH01 no-credit result. The matching capture
  -- must already be open so the next numeric Telegram message enters the
  -- correction path instead of being mistaken for a new deposit.
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,credit_attempt_id,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select session.id,attempt.id,telegram_identity.private_chat_id,
         'correction_needed',null,v_now
    from app.onewin_api_credit_attempts attempt
    join app.onewin_credit_targets target on target.id=attempt.target_id
     and target.payment_claim_id=attempt.payment_claim_id
    join app.deposit_payment_claims claim on claim.id=attempt.payment_claim_id
     and claim.deposit_intent_id=target.deposit_intent_id
    join app.provider_payment_evidence evidence on evidence.id=claim.provider_payment_evidence_id
    join app.onewin_payment_sessions session on session.deposit_intent_id=target.deposit_intent_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where attempt.status='invalid_user_id'
     and attempt.final_action_fenced_at is not null
     and attempt.provider_error_code='CASH01'
     and attempt.provider_error_message='Wrong user id, user not found'
     and attempt.response_digest is not null
     and session.status='correction_pending'
     and evidence.provider_final_status='completed'
     and evidence.currency_code='ETB'
     and evidence.payment_provider_id=session.payment_provider_id
     and evidence.matched_receiver_account_id=session.receiver_account_id
     and evidence.matched_receiver_account_version=session.receiver_account_version
     and exists (
       select 1 from app.onewin_payment_proof_candidates candidate
        where candidate.payment_session_id=session.id
          and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
     )
     and exists (
       select 1 from app.onewin_user_id_capture_sessions capture
        where capture.customer_id=session.customer_id
          and capture.customer_identity_id=session.customer_identity_id
          and capture.correction_deposit_intent_id=target.deposit_intent_id
          and capture.purpose='correction' and capture.state='awaiting_first'
     )
     and not exists (
       select 1 from app.onewin_api_credit_attempts newer
        where newer.payment_claim_id=attempt.payment_claim_id
          and newer.attempt_number>attempt.attempt_number
     )
     and not exists (
       select 1 from app.onewin_owner_review_cases review
        where review.payment_session_id=session.id
     )
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.credit_attempt_id=attempt.id
     )
   order by attempt.resolved_at,attempt.id limit 100
  on conflict do nothing;

  -- A customer correction or Owner handoff supersedes an unsent prompt for
  -- the earlier rejected User ID. Historical sent notices remain auditable.
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='correction_needed'
     and delivery.status in ('pending','leased')
     and not exists (
       select 1 from app.onewin_api_credit_attempts attempt
         join app.onewin_credit_targets target on target.id=attempt.target_id
         join app.onewin_payment_sessions session
           on session.id=delivery.payment_session_id
          and session.deposit_intent_id=target.deposit_intent_id
        where attempt.id=delivery.credit_attempt_id
          and attempt.status='invalid_user_id'
          and session.status='correction_pending'
          and exists (
            select 1 from app.onewin_user_id_capture_sessions capture
             where capture.customer_id=session.customer_id
               and capture.customer_identity_id=session.customer_identity_id
               and capture.correction_deposit_intent_id=target.deposit_intent_id
               and capture.purpose='correction' and capture.state='awaiting_first'
          )
          and not exists (
            select 1 from app.onewin_api_credit_attempts newer
             where newer.payment_claim_id=attempt.payment_claim_id
               and newer.attempt_number>attempt.attempt_number
          )
          and not exists (
            select 1 from app.onewin_owner_review_cases review
             where review.payment_session_id=session.id
          )
     );
  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,review_case_id,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select review.payment_session_id,review.id,telegram_identity.private_chat_id,
         'review_needed',null,v_now
    from app.onewin_owner_review_cases review
    join app.onewin_payment_sessions session on session.id=review.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where review.status='open'
     and not exists (
       select 1 from app.onewin_api_credit_attempts attempt
        where attempt.payment_claim_id=review.payment_claim_id
          and attempt.status='confirmed'
     )
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.review_case_id=review.id
          and existing.outcome_code='review_needed'
     )
   order by review.created_at,review.id limit 100
  on conflict do nothing;

  -- An Owner resolution made before delivery must not produce a stale notice.
  update app.onewin_telegram_outcome_deliveries delivery
     set status='cancelled',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.outcome_code='review_needed'
     and delivery.status in ('pending','leased')
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.id=delivery.review_case_id and review.status='open');

  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,review_case_id,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select review.payment_session_id,review.id,telegram_identity.private_chat_id,
         'rejected',null,v_now
    from app.onewin_owner_review_cases review
    join app.onewin_payment_sessions session on session.id=review.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where review.status='resolved' and review.resolution_code='rejected'
     and not exists (
       select 1 from app.onewin_api_credit_attempts attempt
        where attempt.payment_claim_id=review.payment_claim_id
          and attempt.status='confirmed'
     )
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.review_case_id=review.id
          and existing.outcome_code='rejected'
     )
   order by review.resolved_at,review.id limit 100
  on conflict do nothing;

  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,review_case_id,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select review.payment_session_id,review.id,telegram_identity.private_chat_id,
         'credited',review.payment_amount_minor,v_now
    from app.onewin_owner_review_cases review
    join app.onewin_payment_sessions session on session.id=review.payment_session_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where review.status='resolved' and review.resolution_code in
     ('manually_credited','reconciled_credited')
     and (
       (review.resolution_code='manually_credited' and not exists (
         select 1 from app.onewin_api_credit_attempts attempt
          where attempt.payment_claim_id=review.payment_claim_id
            and attempt.final_action_fenced_at is not null
       ))
       or (review.resolution_code='reconciled_credited'
         and review.reason_code='credit_uncertain'
         and review.original_attempt_reviewed_at is not null and exists (
         select 1 from app.onewin_api_credit_attempts attempt
          where attempt.id=review.credit_attempt_id
            and attempt.payment_claim_id=review.payment_claim_id
            and attempt.status='review_required'
            and attempt.final_action_fenced_at is not null
            and attempt.provider_deposit_id is null
            and attempt.provider_cash_id is null
       ) and not exists (
         select 1 from app.onewin_api_credit_attempts confirmed
          where confirmed.payment_claim_id=review.payment_claim_id
            and confirmed.status='confirmed'
       ))
     )
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.review_case_id=review.id and existing.outcome_code='credited'
     )
   order by review.resolved_at,review.id limit 100
  on conflict do nothing;

  insert into app.onewin_telegram_outcome_deliveries(
    payment_session_id,credit_attempt_id,private_chat_id,outcome_code,amount_minor,
    next_attempt_at
  )
  select session.id,attempt.id,telegram_identity.private_chat_id,
         'credited',attempt.provider_amount_minor,v_now
    from app.onewin_api_credit_attempts attempt
    join app.onewin_credit_targets target on target.id=attempt.target_id
     and target.payment_claim_id=attempt.payment_claim_id
    join app.onewin_payment_sessions session on session.deposit_intent_id=target.deposit_intent_id
    join app.telegram_identities telegram_identity
      on telegram_identity.customer_identity_id=session.customer_identity_id
     and telegram_identity.private_chat_id=telegram_identity.telegram_user_id
   where attempt.status='confirmed' and attempt.final_action_fenced_at is not null
     and attempt.provider_deposit_id is not null and attempt.response_digest is not null
     and not exists (
       select 1 from app.onewin_telegram_outcome_deliveries existing
        where existing.credit_attempt_id=attempt.id
     )
   order by attempt.resolved_at,attempt.id limit 100
  on conflict do nothing;

  update app.onewin_telegram_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,updated_at=v_now
   where delivery.status='leased' and delivery.attempts>=10
     and delivery.lease_expires_at<=v_now;
  select delivery.id into v_delivery_id
    from app.onewin_telegram_outcome_deliveries delivery
   where delivery.status in ('pending','leased') and delivery.attempts<10
     and delivery.outcome_code<>'sms_source_unavailable'
     and delivery.next_attempt_at<=v_now
     and (delivery.status='pending' or delivery.lease_expires_at<=v_now)
     and (delivery.outcome_code<>'review_needed' or exists (
       select 1 from app.onewin_owner_review_cases review
        where review.id=delivery.review_case_id and review.status='open'))
     and (delivery.outcome_code<>'correction_needed' or exists (
       select 1 from app.onewin_api_credit_attempts attempt
         join app.onewin_credit_targets target on target.id=attempt.target_id
         join app.onewin_payment_sessions session
           on session.id=delivery.payment_session_id
          and session.deposit_intent_id=target.deposit_intent_id
        where attempt.id=delivery.credit_attempt_id
          and attempt.status='invalid_user_id'
          and session.status='correction_pending'
          and exists (
            select 1 from app.onewin_user_id_capture_sessions capture
             where capture.customer_id=session.customer_id
               and capture.customer_identity_id=session.customer_identity_id
               and capture.correction_deposit_intent_id=target.deposit_intent_id
               and capture.purpose='correction' and capture.state='awaiting_first'
          )
          and not exists (
            select 1 from app.onewin_api_credit_attempts newer
             where newer.payment_claim_id=attempt.payment_claim_id
               and newer.attempt_number>attempt.attempt_number
          )
          and not exists (
            select 1 from app.onewin_owner_review_cases review
             where review.payment_session_id=session.id
          )
     ))
     and (delivery.outcome_code<>'source_unavailable' or exists (
       select 1 from app.onewin_cbe_bank_lookup_jobs job
         join app.onewin_payment_proof_candidates candidate
           on candidate.id=job.candidate_id
         join app.onewin_payment_sessions session
           on session.id=candidate.payment_session_id
        where candidate.id=delivery.candidate_id
          and session.id=delivery.payment_session_id
          and job.status='held_review'
          and job.failure_generation=delivery.source_generation
          and session.status in ('proof_pending','expired_review')
          and not exists (
            select 1 from app.onewin_cbe_bank_receipt_observations observation
             where observation.candidate_id=candidate.id
          )
          and not exists (
            select 1 from app.provider_payment_evidence evidence
             where evidence.payment_provider_id=session.payment_provider_id
               and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
               and evidence.provider_final_status='completed'
          )
          and not exists (
            select 1 from app.onewin_owner_review_cases review
             where review.payment_session_id=session.id
          )
     ))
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
             'onewin'::text,delivery.outcome_code,delivery.amount_minor,
             (delivery.outcome_code in
               ('source_unavailable','duplicate_payment',
                'review_needed','correction_needed','rejected'));
end;
$$;

create function app.complete_telegram_onewin_outcome(
  p_notification_id uuid,p_lease_token uuid,p_result text,
  p_telegram_message_id bigint default null
)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_delivery app.onewin_telegram_outcome_deliveries%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501', message='1win outcome completion is unavailable.';
  end if;
  if p_notification_id is null or p_lease_token is null
    or p_result not in ('sent','retry','unavailable') or p_result is null
    or (p_result='sent' and (p_telegram_message_id is null or p_telegram_message_id<=0))
    or (p_result<>'sent' and p_telegram_message_id is not null) then
    return false;
  end if;
  select delivery.* into v_delivery from app.onewin_telegram_outcome_deliveries delivery
   where delivery.id=p_notification_id for update;
  if v_delivery.id is null or v_delivery.lease_token is distinct from p_lease_token then
    return false;
  end if;
  if v_delivery.status='sent' and p_result='sent'
    and v_delivery.telegram_message_id=p_telegram_message_id then return true; end if;
  if v_delivery.status<>'leased' or v_delivery.lease_expires_at<=v_now then return false; end if;
  if p_result='sent' then
    update app.onewin_telegram_outcome_deliveries delivery
       set status='sent',lease_expires_at=null,telegram_message_id=p_telegram_message_id,
           sent_at=v_now,updated_at=v_now where delivery.id=p_notification_id;
  elsif p_result='unavailable' or v_delivery.attempts>=10 then
    update app.onewin_telegram_outcome_deliveries delivery
       set status='unavailable',lease_token=null,lease_expires_at=null,
           updated_at=v_now where delivery.id=p_notification_id;
  else
    update app.onewin_telegram_outcome_deliveries delivery
       set status='pending',lease_token=null,lease_expires_at=null,
           next_attempt_at=v_now+pg_catalog.make_interval(
             secs=>least(300,5*(1 << v_delivery.attempts))
           ),updated_at=v_now where delivery.id=p_notification_id;
  end if;
  return true;
end;
$$;
alter function app.claim_telegram_onewin_outcome() owner to postgres;
alter function app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint) owner to postgres;
revoke all on function app.claim_telegram_onewin_outcome(),
  app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;

commit;
