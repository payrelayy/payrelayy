-- Separate 1win CBE Bank source observation. The lookup may verify a bank
-- receipt, but cannot create a payment claim, Owner paid case, or platform credit.
-- No worker role or route receives a grant in this preparation migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_cbe_bank_lookup_jobs (
  candidate_id uuid primary key references app.onewin_payment_proof_candidates(id) on delete restrict,
  status text not null default 'queued' check (status in
    ('queued','leased','retry_wait','verified','held_review')),
  source_kind text not null check (source_kind in ('pdf','v2')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 20),
  failure_generation bigint not null default 0 check (failure_generation>=0),
  lease_token uuid,
  lease_expires_at timestamptz,
  run_after timestamptz not null default pg_catalog.clock_timestamp(),
  last_v2_token_fingerprint text check (last_v2_token_fingerprint ~ '^[0-9a-f]{64}$'),
  last_completion_hash text check (last_completion_hash ~ '^[0-9a-f]{64}$'),
  last_completion_outcome text check (last_completion_outcome in
    ('verified','retry_wait','held_review')),
  last_reason text,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_cbe_bank_lookup_job_lease_shape check (
    (status='leased')=(lease_expires_at is not null and lease_token is not null)
  ),
  constraint onewin_cbe_bank_lookup_job_completion_shape check (
    (last_completion_hash is null)=(last_completion_outcome is null)
  )
);
create index onewin_cbe_bank_lookup_due_idx
  on app.onewin_cbe_bank_lookup_jobs(run_after,candidate_id)
  where status in ('queued','retry_wait','leased');
create index onewin_cbe_bank_lookup_held_notice_idx
  on app.onewin_cbe_bank_lookup_jobs(updated_at,candidate_id)
  where status='held_review';
create function app.guard_onewin_cbe_bank_lookup_job()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op='UPDATE' and new.candidate_id is distinct from old.candidate_id then
    raise exception 'The 1win CBE Bank lookup candidate is immutable.';
  end if;
  if tg_op='INSERT' then
    if new.failure_generation<>0 then
      raise exception 'A 1win Bank source cycle must start at generation zero.';
    end if;
  elsif new.status='held_review' and old.status<>'held_review' then
    new.failure_generation:=old.failure_generation+1;
  elsif new.failure_generation is distinct from old.failure_generation then
    raise exception 'The 1win Bank source failure generation is server-owned.';
  end if;
  if not exists (select 1 from app.onewin_payment_proof_candidates candidate
    where candidate.id=new.candidate_id and candidate.provider_code='cbe_bank'
      and candidate.duplicate_state='none'
      and candidate.proof_status in ('pending_source','review_pending')) then
    raise exception 'The 1win CBE Bank lookup requires a bound Bank candidate.';
  end if;
  return new;
end;
$$;
create trigger onewin_cbe_bank_lookup_job_guard
  before insert or update on app.onewin_cbe_bank_lookup_jobs
  for each row execute function app.guard_onewin_cbe_bank_lookup_job();
alter table app.onewin_cbe_bank_lookup_jobs owner to postgres;
alter table app.onewin_cbe_bank_lookup_jobs enable row level security;
alter table app.onewin_cbe_bank_lookup_jobs force row level security;
revoke all on app.onewin_cbe_bank_lookup_jobs from public,anon,authenticated,service_role,
  fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_cbe_bank_v2_token_attempts (
  candidate_id uuid not null references app.onewin_payment_proof_candidates(id) on delete restrict,
  token_fingerprint text not null check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  first_claimed_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key(candidate_id,token_fingerprint)
);
create trigger onewin_cbe_bank_v2_token_attempts_immutable
  before update or delete on app.onewin_cbe_bank_v2_token_attempts
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_cbe_bank_v2_token_attempts owner to postgres;
alter table app.onewin_cbe_bank_v2_token_attempts enable row level security;
alter table app.onewin_cbe_bank_v2_token_attempts force row level security;
revoke all on app.onewin_cbe_bank_v2_token_attempts
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create table app.onewin_cbe_bank_receipt_observations (
  candidate_id uuid primary key references app.onewin_payment_proof_candidates(id) on delete restrict,
  reference_fingerprint text not null unique check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  receiver_account_id uuid not null,
  receiver_account_version integer not null check (receiver_account_version>0),
  amount_minor bigint not null check (amount_minor between 1 and 1000000000000),
  occurred_at timestamptz not null,
  retrieved_at timestamptz not null default pg_catalog.clock_timestamp(),
  source_digest text not null check (source_digest ~ '^[0-9a-f]{64}$'),
  source_kind text not null check (source_kind in ('pdf','v2')),
  adapter_version text not null check (adapter_version in
    ('cbe-bank-vat-receipt-v1','cbe-bank-v2-json-v1')),
  constraint onewin_cbe_bank_observation_receiver_revision_fkey
    foreign key(receiver_account_id,payment_provider_id,receiver_account_version)
    references app.receiver_accounts(id,provider_id,version) on delete restrict
);
create function app.guard_onewin_cbe_bank_receipt_observation()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (
    select 1 from app.onewin_payment_proof_candidates candidate
      join app.onewin_payment_sessions payment_session
        on payment_session.id=candidate.payment_session_id
      join app.onewin_cbe_bank_lookup_jobs job on job.candidate_id=candidate.id
     where candidate.id=new.candidate_id and candidate.provider_code='cbe_bank'
       and candidate.duplicate_state='none'
       and candidate.reference_fingerprint=new.reference_fingerprint
       and payment_session.payment_provider_id=new.payment_provider_id
       and job.status='leased' and job.source_kind=new.source_kind
  ) then
    raise exception 'The 1win CBE Bank observation lacks a leased bound source.';
  end if;
  return new;
end;
$$;
create trigger onewin_cbe_bank_receipt_observation_guard
  before insert on app.onewin_cbe_bank_receipt_observations
  for each row execute function app.guard_onewin_cbe_bank_receipt_observation();
create trigger onewin_cbe_bank_receipt_observation_immutable
  before update or delete on app.onewin_cbe_bank_receipt_observations
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_cbe_bank_receipt_observations owner to postgres;
alter table app.onewin_cbe_bank_receipt_observations enable row level security;
alter table app.onewin_cbe_bank_receipt_observations force row level security;
revoke all on app.onewin_cbe_bank_receipt_observations
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.enqueue_onewin_cbe_bank_source_lookup()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.provider_code='cbe_bank' and new.duplicate_state='none'
    and new.proof_status in ('pending_source','review_pending') then
    insert into app.onewin_cbe_bank_lookup_jobs(candidate_id,source_kind)
    values(new.id,case when new.v2_token_ciphertext is null then 'pdf' else 'v2' end);
  end if;
  return new;
end;
$$;
create trigger onewin_cbe_bank_source_enqueued
  after insert on app.onewin_payment_proof_candidates
  for each row execute function app.enqueue_onewin_cbe_bank_source_lookup();

-- A newly verified official v2 URL can restart only the original FT candidate.
-- A repeated token cannot reset a previously exhausted token's attempt budget.
create function app.requeue_onewin_cbe_bank_on_v2_followup()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_job app.onewin_cbe_bank_lookup_jobs%rowtype;
begin
  select job.* into v_job from app.onewin_cbe_bank_lookup_jobs job
   where job.candidate_id=new.candidate_id for update;
  if v_job.candidate_id is null or v_job.status='verified'
    or v_job.status='leased'
    or exists (select 1 from app.onewin_cbe_bank_v2_token_attempts attempted
      where attempted.candidate_id=new.candidate_id
        and attempted.token_fingerprint=new.v2_token_fingerprint)
    or exists (select 1 from app.onewin_cbe_bank_receipt_observations observation
      where observation.candidate_id=new.candidate_id)
    or exists (select 1 from app.onewin_owner_review_cases review
      where review.candidate_id=new.candidate_id)
    or exists (select 1 from app.provider_payment_evidence evidence
      join app.onewin_payment_proof_candidates candidate
        on candidate.id=new.candidate_id
      join app.onewin_payment_sessions payment_session
        on payment_session.id=candidate.payment_session_id
      where evidence.payment_provider_id=payment_session.payment_provider_id
        and evidence.canonical_reference_fingerprint=new.reference_fingerprint
        and (exists (select 1 from app.deposit_payment_claims payment_claim
          where payment_claim.provider_payment_evidence_id=evidence.id)
          or exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
            where reservation.provider_payment_evidence_id=evidence.id))) then
    return new;
  end if;
  update app.onewin_cbe_bank_lookup_jobs job set
    status='queued',source_kind='v2',attempt_count=0,run_after=pg_catalog.clock_timestamp(),
    lease_token=null,lease_expires_at=null,last_reason=null,
    updated_at=pg_catalog.clock_timestamp()
   where job.candidate_id=new.candidate_id;
  return new;
end;
$$;
create trigger onewin_cbe_bank_v2_followup_requeued
  after insert on app.onewin_cbe_bank_v2_followups
  for each row execute function app.requeue_onewin_cbe_bank_on_v2_followup();

create function app.claim_onewin_cbe_bank_lookup_job()
returns table(
  candidate_id uuid,lease_token uuid,reference_ciphertext text,
  reference_fingerprint text,reference_masked text,
  v2_token_ciphertext text,v2_token_fingerprint text,
  source_kind text,receiver_revisions jsonb
)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_job app.onewin_cbe_bank_lookup_jobs%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_followup app.onewin_cbe_bank_v2_followups%rowtype;
  v_revisions jsonb;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_onewin_cbe_bank_lookup_runtime') then
    raise exception using errcode='42501',message='1win CBE Bank source lookup is unavailable.';
  end if;
  -- Source verification is read-only at the provider edge. A payment already
  -- admitted before an Owner pause must still be verified so it can be held
  -- for review; the later settlement boundary decides credit eligibility.
  -- A v2 link can arrive while an older PDF/v2 lease is still active. If that
  -- worker dies, promote the latest untried token before reclaiming or
  -- exhausting the stale lease; never strand a working official link behind
  -- twenty expired reads of the older source.
  update app.onewin_cbe_bank_lookup_jobs job set
    status='queued',source_kind='v2',attempt_count=0,run_after=v_now,
    lease_token=null,lease_expires_at=null,
    last_reason='new_v2_after_expired_lease',updated_at=v_now
   where job.candidate_id=(
     select expired.candidate_id from app.onewin_cbe_bank_lookup_jobs expired
       join app.onewin_payment_proof_candidates candidate
         on candidate.id=expired.candidate_id
       join lateral (
         select followup.v2_token_fingerprint as token_fingerprint
           from app.onewin_cbe_bank_v2_followups followup
          where followup.candidate_id=expired.candidate_id
            and followup.payment_session_id=candidate.payment_session_id
            and followup.reference_fingerprint=candidate.reference_fingerprint
          order by followup.submitted_at desc,followup.origin_inbound_event_id desc
          limit 1
       ) latest on true
      where expired.status='leased' and expired.lease_expires_at<v_now
        and candidate.duplicate_state='none'
        and candidate.proof_status in ('pending_source','review_pending')
        and not exists (select 1 from app.onewin_cbe_bank_v2_token_attempts attempted
          where attempted.candidate_id=expired.candidate_id
            and attempted.token_fingerprint=latest.token_fingerprint)
        and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observed
          where observed.candidate_id=expired.candidate_id)
        and not exists (select 1 from app.onewin_owner_review_cases review
          where review.candidate_id=expired.candidate_id)
      order by expired.lease_expires_at,expired.candidate_id
      for update of expired skip locked limit 1
   );
  update app.onewin_cbe_bank_lookup_jobs job set
    status='held_review',lease_token=null,lease_expires_at=null,
    last_reason='lookup_lease_exhausted',updated_at=v_now
   where job.candidate_id=(
     select exhausted.candidate_id from app.onewin_cbe_bank_lookup_jobs exhausted
      where exhausted.status='leased' and exhausted.lease_expires_at<v_now
        and exhausted.attempt_count>=20
      order by exhausted.lease_expires_at,exhausted.candidate_id
      for update skip locked limit 1
   );
  select job.* into v_job from app.onewin_cbe_bank_lookup_jobs job
    join app.onewin_payment_proof_candidates candidate on candidate.id=job.candidate_id
    join app.onewin_payment_sessions payment_session on payment_session.id=candidate.payment_session_id
   where job.run_after<=v_now and job.attempt_count<20
     and (job.status in ('queued','retry_wait')
       or (job.status='leased' and job.lease_expires_at<v_now))
     and candidate.duplicate_state='none'
     and candidate.proof_status in ('pending_source','review_pending')
     and payment_session.status in ('proof_pending','expired_review')
     and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observation
       where observation.candidate_id=job.candidate_id)
     and not exists (select 1 from app.onewin_owner_review_cases review
       where review.candidate_id=job.candidate_id)
   order by job.run_after,candidate.submitted_at,job.candidate_id
   for update of job skip locked limit 1;
  if v_job.candidate_id is null then return; end if;
  select candidate.* into v_candidate from app.onewin_payment_proof_candidates candidate
   where candidate.id=v_job.candidate_id for share;
  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
   where payment_session.id=v_candidate.payment_session_id for share;
  select followup.* into v_followup from app.onewin_cbe_bank_v2_followups followup
   where followup.candidate_id=v_candidate.id
     and followup.payment_session_id=v_candidate.payment_session_id
     and followup.reference_fingerprint=v_candidate.reference_fingerprint
   order by followup.submitted_at desc,followup.origin_inbound_event_id desc limit 1;
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id',receiver.id,'version',receiver.version,
      'ciphertext',receiver.account_reference_ciphertext,
      'fingerprint',receiver.account_reference_fingerprint,
      'masked',receiver.account_reference_masked,
      'holderName',receiver.account_holder_name,
      'active',receiver.status='active' and receiver.retired_at is null)
      order by receiver.version desc) into v_revisions
    from app.receiver_accounts receiver
   where receiver.provider_id=v_session.payment_provider_id
     and (receiver.status='active'
       or receiver.retired_at>=v_candidate.submitted_at-interval '1 hour');
  if v_revisions is null or pg_catalog.jsonb_array_length(v_revisions)>8 then
    update app.onewin_cbe_bank_lookup_jobs job set
      status='held_review',lease_token=null,lease_expires_at=null,
      last_reason='receiver_unavailable',updated_at=v_now
     where job.candidate_id=v_job.candidate_id;
    return;
  end if;
  if v_job.source_kind='v2'
    and coalesce(v_followup.v2_token_ciphertext,v_candidate.v2_token_ciphertext) is null then
    update app.onewin_cbe_bank_lookup_jobs job set
      status='held_review',lease_token=null,lease_expires_at=null,
      last_reason='v2_token_unavailable',updated_at=v_now
     where job.candidate_id=v_job.candidate_id;
    return;
  end if;
  update app.onewin_cbe_bank_lookup_jobs job set
    status='leased',lease_token=pg_catalog.gen_random_uuid(),
    lease_expires_at=v_now+interval '2 minutes',attempt_count=job.attempt_count+1,
    last_v2_token_fingerprint=case when job.source_kind='v2'
      then coalesce(v_followup.v2_token_fingerprint,v_candidate.v2_token_fingerprint)
      else job.last_v2_token_fingerprint end,
    updated_at=v_now
   where job.candidate_id=v_job.candidate_id returning * into v_job;
  if v_job.source_kind='v2' then
    insert into app.onewin_cbe_bank_v2_token_attempts(candidate_id,token_fingerprint)
    values(v_candidate.id,v_job.last_v2_token_fingerprint)
    on conflict do nothing;
  end if;
  candidate_id:=v_candidate.id;
  lease_token:=v_job.lease_token;
  reference_ciphertext:=v_candidate.reference_ciphertext;
  reference_fingerprint:=v_candidate.reference_fingerprint;
  reference_masked:=v_candidate.reference_masked;
  source_kind:=v_job.source_kind;
  v2_token_ciphertext:=case when source_kind='v2'
    then coalesce(v_followup.v2_token_ciphertext,v_candidate.v2_token_ciphertext)
    else null end;
  v2_token_fingerprint:=case when source_kind='v2'
    then coalesce(v_followup.v2_token_fingerprint,v_candidate.v2_token_fingerprint)
    else null end;
  receiver_revisions:=v_revisions;
  return next;
end;
$$;

create function app.complete_onewin_cbe_bank_lookup_job(
  p_candidate_id uuid,p_lease_token uuid,p_result_kind text,
  p_receiver_account_id uuid,p_receiver_account_version integer,
  p_amount_minor bigint,p_occurred_at timestamptz,p_source_digest text,
  p_review_reason text
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_job app.onewin_cbe_bank_lookup_jobs%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_followup_exists boolean;
  v_latest_token_fingerprint text;
  v_result_hash text;
  v_outcome text;
  v_now timestamptz:=pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres','fetanagent_onewin_cbe_bank_lookup_runtime')
    or p_candidate_id is null or p_lease_token is null
    or p_result_kind not in ('found','old_receiver','not_found_yet','unavailable','review')
    or p_result_kind is null then
    raise exception using errcode='42501',message='1win CBE Bank completion is unavailable.';
  end if;
  v_result_hash:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_result_kind,p_receiver_account_id,
      p_receiver_account_version,p_amount_minor,p_occurred_at,
      p_source_digest,p_review_reason)::text,'UTF8')),'hex');
  select job.* into v_job from app.onewin_cbe_bank_lookup_jobs job
   where job.candidate_id=p_candidate_id for update;
  if v_job.candidate_id is null or v_job.lease_token is distinct from p_lease_token then
    raise exception 'The 1win CBE Bank lease is unavailable.';
  end if;
  if v_job.status<>'leased' then
    if v_job.last_completion_hash=v_result_hash
      and v_job.last_completion_outcome is not null then
      return v_job.last_completion_outcome;
    end if;
    raise exception 'The 1win CBE Bank completion conflicts with its receipt.';
  end if;
  if v_job.lease_expires_at<=v_now then
    raise exception 'The 1win CBE Bank lease expired.';
  end if;
  select candidate.* into v_candidate from app.onewin_payment_proof_candidates candidate
   where candidate.id=p_candidate_id for share;
  select payment_session.* into v_session from app.onewin_payment_sessions payment_session
   where payment_session.id=v_candidate.payment_session_id for share;
  if p_result_kind in ('found','old_receiver') then
    if p_receiver_account_id is null or p_receiver_account_version is null
      or p_amount_minor is null or p_amount_minor not between 1 and 1000000000000
      or p_occurred_at is null or p_source_digest !~ '^[0-9a-f]{64}$'
      or p_source_digest is null or p_review_reason is not null
      or not exists (select 1 from app.receiver_accounts receiver
        where receiver.id=p_receiver_account_id
          and receiver.provider_id=v_session.payment_provider_id
          and receiver.version=p_receiver_account_version) then
      raise exception 'The 1win CBE Bank source facts are invalid.';
    end if;
    insert into app.onewin_cbe_bank_receipt_observations(
      candidate_id,reference_fingerprint,payment_provider_id,receiver_account_id,
      receiver_account_version,amount_minor,occurred_at,source_digest,
      source_kind,adapter_version)
    values(p_candidate_id,v_candidate.reference_fingerprint,v_session.payment_provider_id,
      p_receiver_account_id,
      p_receiver_account_version,p_amount_minor,p_occurred_at,p_source_digest,
      v_job.source_kind,case when v_job.source_kind='v2'
        then 'cbe-bank-v2-json-v1' else 'cbe-bank-vat-receipt-v1' end);
    v_outcome:='verified';
    update app.onewin_cbe_bank_lookup_jobs job set status='verified',
      lease_expires_at=null,last_reason=null,last_completion_hash=v_result_hash,
      last_completion_outcome=v_outcome,updated_at=v_now
     where job.candidate_id=p_candidate_id;
    return v_outcome;
  end if;
  if p_receiver_account_id is not null or p_receiver_account_version is not null
    or p_amount_minor is not null or p_occurred_at is not null
    or p_source_digest is not null then
    raise exception 'The 1win CBE Bank source result shape is invalid.';
  end if;
  if p_result_kind='review' then
    if p_review_reason not in ('ambiguous','conflicting_facts','receiver_mismatch','parse')
      or p_review_reason is null then
      raise exception 'The 1win CBE Bank review reason is invalid.';
    end if;
    if p_review_reason='parse' and v_job.source_kind='v2' then
      select followup.v2_token_fingerprint into v_latest_token_fingerprint
        from app.onewin_cbe_bank_v2_followups followup
       where followup.candidate_id=p_candidate_id
         and followup.payment_session_id=v_candidate.payment_session_id
         and followup.reference_fingerprint=v_candidate.reference_fingerprint
       order by followup.submitted_at desc,followup.origin_inbound_event_id desc limit 1;
      if v_latest_token_fingerprint is not null
        and v_latest_token_fingerprint is distinct from v_job.last_v2_token_fingerprint
        and not exists (select 1 from app.onewin_cbe_bank_v2_token_attempts attempted
          where attempted.candidate_id=p_candidate_id
            and attempted.token_fingerprint=v_latest_token_fingerprint) then
        v_outcome:='retry_wait';
        update app.onewin_cbe_bank_lookup_jobs job set
          status=v_outcome,source_kind='v2',attempt_count=0,run_after=v_now,
          lease_expires_at=null,last_reason='new_v2_after_parse',
          last_completion_hash=v_result_hash,last_completion_outcome=v_outcome,
          updated_at=v_now
         where job.candidate_id=p_candidate_id;
        return v_outcome;
      end if;
    end if;
    v_outcome:='held_review';
  else
    if p_review_reason is not null then
      raise exception 'The 1win CBE Bank source result shape is invalid.';
    end if;
    select followup.v2_token_fingerprint into v_latest_token_fingerprint
      from app.onewin_cbe_bank_v2_followups followup
     where followup.candidate_id=p_candidate_id
       and followup.payment_session_id=v_candidate.payment_session_id
       and followup.reference_fingerprint=v_candidate.reference_fingerprint
     order by followup.submitted_at desc,followup.origin_inbound_event_id desc limit 1;
    v_followup_exists:=v_latest_token_fingerprint is not null
      or v_candidate.v2_token_ciphertext is not null;
    if (v_job.source_kind='pdf' and v_followup_exists)
      or (v_job.source_kind='v2' and v_latest_token_fingerprint is not null
        and v_latest_token_fingerprint is distinct from v_job.last_v2_token_fingerprint
        and not exists (select 1 from app.onewin_cbe_bank_v2_token_attempts attempted
          where attempted.candidate_id=p_candidate_id
            and attempted.token_fingerprint=v_latest_token_fingerprint)) then
      v_outcome:='retry_wait';
      update app.onewin_cbe_bank_lookup_jobs job set source_kind='v2',
        attempt_count=0,run_after=v_now,lease_expires_at=null,
        last_reason=p_result_kind,last_completion_hash=v_result_hash,
        last_completion_outcome=v_outcome,updated_at=v_now,status=v_outcome
       where job.candidate_id=p_candidate_id;
      return v_outcome;
    end if;
    v_outcome:=case when v_job.attempt_count<12
      and v_now<v_candidate.submitted_at+interval '5 minutes'
      then 'retry_wait' else 'held_review' end;
  end if;
  update app.onewin_cbe_bank_lookup_jobs job set status=v_outcome,
    lease_expires_at=null,
    run_after=case when v_outcome='retry_wait'
      then v_now+pg_catalog.make_interval(secs=>least(60,5*v_job.attempt_count))
      else job.run_after end,
    last_reason=case when p_result_kind='review' then p_review_reason else p_result_kind end,
    last_completion_hash=v_result_hash,last_completion_outcome=v_outcome,
    updated_at=v_now
   where job.candidate_id=p_candidate_id;
  return v_outcome;
end;
$$;

-- This is a signed customer-facing status projection only. It cannot turn a
-- candidate into evidence or reopen a source read. Repeated FT/v2 submissions
-- after a technical hold receive immediate Support guidance.
create function app.onewin_payment_candidate_visible_status(p_candidate_id uuid)
returns text language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select case
    when candidate.provider_code='cbe_bank'
      and candidate.proof_status in ('pending_source','review_pending')
      and job.status='held_review'
      and not exists (select 1 from app.onewin_cbe_bank_receipt_observations observation
        where observation.candidate_id=candidate.id)
      and not exists (select 1 from app.onewin_owner_review_cases review
        where review.candidate_id=candidate.id)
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

alter function app.enqueue_onewin_cbe_bank_source_lookup() owner to postgres;
alter function app.guard_onewin_cbe_bank_lookup_job() owner to postgres;
alter function app.guard_onewin_cbe_bank_receipt_observation() owner to postgres;
alter function app.requeue_onewin_cbe_bank_on_v2_followup() owner to postgres;
alter function app.claim_onewin_cbe_bank_lookup_job() owner to postgres;
alter function app.complete_onewin_cbe_bank_lookup_job(
  uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text) owner to postgres;
revoke all on function app.enqueue_onewin_cbe_bank_source_lookup(),
  app.guard_onewin_cbe_bank_lookup_job(),
  app.guard_onewin_cbe_bank_receipt_observation(),
  app.requeue_onewin_cbe_bank_on_v2_followup(),
  app.claim_onewin_cbe_bank_lookup_job(),
  app.complete_onewin_cbe_bank_lookup_job(
    uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;
commit;
