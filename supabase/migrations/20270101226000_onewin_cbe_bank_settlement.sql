-- The Bank lookup records immutable source facts. This dormant finalizer alone
-- materializes shared evidence and passes it through the same one-use 1win
-- claim policy as the signed receiver-SMS source. No runtime grants here.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

alter table app.onewin_cbe_bank_lookup_jobs
  drop constraint onewin_cbe_bank_lookup_jobs_status_check;
alter table app.onewin_cbe_bank_lookup_jobs
  add constraint onewin_cbe_bank_lookup_jobs_status_check
    check (status in ('queued','leased','retry_wait','verified','settled','held_review'));

-- The observation's candidate_id is its primary key, so it is also the exact
-- source identity in this append-only settlement result.
create table app.onewin_cbe_bank_settlement_results (
  candidate_id uuid primary key
    references app.onewin_cbe_bank_receipt_observations(candidate_id) on delete restrict,
  provider_payment_evidence_id uuid
    references app.provider_payment_evidence(id) on delete restrict,
  outcome text not null check (outcome in ('settled','held_review','duplicate')),
  reason_code text check (reason_code in (
    'owner_review','duplicate_payment','evidence_mismatch',
    'source_mismatch','settlement_unavailable','settlement_failed')),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_cbe_bank_settlement_result_shape check (
    (outcome='settled' and reason_code is null and provider_payment_evidence_id is not null)
    or (outcome='duplicate' and reason_code='duplicate_payment'
      and provider_payment_evidence_id is not null)
    or (outcome='held_review' and reason_code in (
      'owner_review','evidence_mismatch','source_mismatch',
      'settlement_unavailable','settlement_failed'))
  )
);
create trigger onewin_cbe_bank_settlement_results_immutable
  before update or delete on app.onewin_cbe_bank_settlement_results
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_cbe_bank_settlement_results owner to postgres;
alter table app.onewin_cbe_bank_settlement_results enable row level security;
alter table app.onewin_cbe_bank_settlement_results force row level security;
revoke all on app.onewin_cbe_bank_settlement_results
  from public,anon,authenticated,service_role;

create function app.settle_next_onewin_cbe_bank_verified()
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
alter function app.settle_next_onewin_cbe_bank_verified() owner to postgres;
revoke all on function app.settle_next_onewin_cbe_bank_verified()
  from public,anon,authenticated,service_role;
comment on function app.settle_next_onewin_cbe_bank_verified() is
  'Dormant one-at-a-time 1win CBE Bank verified-source finalizer. The common policy claims payment once or holds it for Owner review; no KemerBet job.';
commit;
