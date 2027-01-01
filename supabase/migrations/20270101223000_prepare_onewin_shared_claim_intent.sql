-- Add a narrow 1win opening to the existing one-use claim ledger. A provisional
-- User ID is never disguised as a validated KemerBet Player account. This
-- migration changes no runtime grant or financial switch.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_verified_payment_openings (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  payment_session_id uuid not null unique
    references app.onewin_payment_sessions(id) on delete restrict,
  candidate_id uuid not null unique,
  provider_payment_evidence_id uuid not null unique
    references app.provider_payment_evidence(id) on delete restrict,
  deposit_intent_id uuid not null unique,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_verified_payment_opening_bound_candidate_fkey
    foreign key(candidate_id,payment_session_id)
    references app.onewin_payment_proof_candidates(id,payment_session_id)
    on delete restrict
);
create trigger onewin_verified_payment_openings_immutable
  before update or delete on app.onewin_verified_payment_openings
  for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.onewin_verified_payment_openings owner to postgres;
alter table app.onewin_verified_payment_openings enable row level security;
alter table app.onewin_verified_payment_openings force row level security;
revoke all on app.onewin_verified_payment_openings
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

alter table app.deposit_intents
  alter column player_account_id drop not null,
  alter column deposit_policy_version_id drop not null,
  alter column deposit_policy_version drop not null;
alter table app.deposit_intents
  add column onewin_verified_payment_opening_id uuid unique
    references app.onewin_verified_payment_openings(id) on delete restrict,
  add column onewin_amount_policy_id uuid,
  add column onewin_amount_policy_version integer,
  add constraint deposit_intents_onewin_policy_revision_fkey
    foreign key(onewin_amount_policy_id,onewin_amount_policy_version)
    references app.onewin_deposit_amount_policies(id,version) on delete restrict,
  add constraint deposit_intents_onewin_or_validated_player_shape check (
    (onewin_verified_payment_opening_id is null
      and player_account_id is not null
      and deposit_policy_version_id is not null
      and deposit_policy_version is not null
      and onewin_amount_policy_id is null
      and onewin_amount_policy_version is null)
    or (onewin_verified_payment_opening_id is not null
      and player_account_id is null
      and player_deposit_eligibility_decision_id is null
      and deposit_policy_version_id is null
      and deposit_policy_version is null
      and onewin_amount_policy_id is not null
      and onewin_amount_policy_version is not null)
  );
alter table app.deposit_intents drop constraint if exists deposit_intent_single_payment_origin;
alter table app.deposit_intents drop constraint if exists deposit_intent_single_sms_or_receipt_origin;
do $onewin_payment_origin$
begin
  if exists (select 1 from pg_catalog.pg_attribute
    where attrelid='app.deposit_intents'::pg_catalog.regclass
      and attname='cbe_bank_opening_id' and not attisdropped) then
    execute 'alter table app.deposit_intents add constraint '
      || 'deposit_intent_single_payment_origin check ('
      || 'pg_catalog.num_nonnulls(onewin_verified_payment_opening_id,'
      || 'cbe_bank_opening_id,receiver_sms_opening_id,'
      || 'routine_telebirr_paid_opening_challenge_id,'
      || 'private_live_telebirr_outcome_id)<=1)';
  else
    execute 'alter table app.deposit_intents add constraint '
      || 'deposit_intent_single_sms_or_receipt_origin check ('
      || 'pg_catalog.num_nonnulls(onewin_verified_payment_opening_id,'
      || 'receiver_sms_opening_id,routine_telebirr_paid_opening_challenge_id,'
      || 'private_live_telebirr_outcome_id)<=1)';
  end if;
end;
$onewin_payment_origin$;

-- Preserve the original validated-Player trigger for every legacy insert.
-- 1win instead validates its immutable session and authoritative evidence.
drop trigger deposit_intents_enforce_player_deposit_eligibility on app.deposit_intents;
create trigger deposit_intents_enforce_player_deposit_eligibility
  before insert on app.deposit_intents
  for each row when (new.onewin_verified_payment_opening_id is null)
  execute function app.require_player_deposit_eligibility_for_intent();
drop trigger deposit_intents_populate_snapshot on app.deposit_intents;
do $onewin_legacy_snapshot_trigger$
begin
  if exists (select 1 from pg_catalog.pg_attribute
    where attrelid='app.deposit_intents'::pg_catalog.regclass
      and attname='cbe_bank_opening_id' and not attisdropped) then
    execute 'create trigger deposit_intents_populate_snapshot '
      || 'before insert on app.deposit_intents for each row when ('
      || 'new.onewin_verified_payment_opening_id is null and '
      || 'new.routine_telebirr_paid_opening_challenge_id is null and '
      || 'new.receiver_sms_opening_id is null and '
      || 'new.cbe_bank_opening_id is null) '
      || 'execute function app.populate_deposit_intent_snapshot()';
  else
    execute 'create trigger deposit_intents_populate_snapshot '
      || 'before insert on app.deposit_intents for each row when ('
      || 'new.onewin_verified_payment_opening_id is null and '
      || 'new.routine_telebirr_paid_opening_challenge_id is null and '
      || 'new.receiver_sms_opening_id is null) '
      || 'execute function app.populate_deposit_intent_snapshot()';
  end if;
end;
$onewin_legacy_snapshot_trigger$;

create function app.populate_onewin_verified_payment_intent_snapshot()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_opening app.onewin_verified_payment_openings%rowtype;
  v_session app.onewin_payment_sessions%rowtype;
  v_candidate app.onewin_payment_proof_candidates%rowtype;
  v_evidence app.provider_payment_evidence%rowtype;
  v_platform app.platforms%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres',
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime') then
    raise exception using errcode='42501',
      message='The 1win verified payment opening is unavailable.';
  end if;
  select opening.* into v_opening
    from app.onewin_verified_payment_openings opening
   where opening.id=new.onewin_verified_payment_opening_id
     and opening.deposit_intent_id=new.id for share;
  select payment_session.* into v_session
    from app.onewin_payment_sessions payment_session
   where payment_session.id=v_opening.payment_session_id for update;
  select candidate.* into v_candidate
    from app.onewin_payment_proof_candidates candidate
   where candidate.id=v_opening.candidate_id for share;
  select evidence.* into v_evidence
    from app.provider_payment_evidence evidence
   where evidence.id=v_opening.provider_payment_evidence_id for key share;
  select platform.* into v_platform from app.platforms platform
   where platform.id=new.platform_id for share;
  select policy.* into v_policy
    from app.onewin_deposit_amount_policies policy
   where policy.id=v_session.amount_policy_id
     and policy.version=v_session.amount_policy_version for share;
  if v_opening.id is null or v_session.id is null or v_candidate.id is null
    or v_evidence.id is null or v_platform.id is null or v_policy.id is null
    or v_platform.code<>'onewin' or v_platform.status<>'active'
    or v_session.status not in ('proof_pending','expired_review')
    or v_session.deposit_intent_id is not null
    or v_session.customer_id<>new.customer_id
    or v_candidate.payment_session_id<>v_session.id
    or v_candidate.duplicate_state<>'none'
    or v_candidate.provider_code not in ('telebirr','cbe_birr','cbe_bank')
    or v_evidence.payment_provider_id<>v_session.payment_provider_id
    or v_evidence.canonical_reference_fingerprint<>v_candidate.reference_fingerprint
    or v_evidence.provider_final_status<>'completed'
    or v_evidence.currency_code<>'ETB'
    or v_evidence.matched_receiver_account_id is distinct from v_session.receiver_account_id
    or v_evidence.matched_receiver_account_version is distinct from v_session.receiver_account_version
    or v_evidence.occurred_at<v_session.opened_at
    or v_evidence.occurred_at>v_now+interval '5 minutes'
    or v_evidence.amount_minor not between v_policy.minimum_amount_minor
      and v_policy.maximum_amount_minor
    or v_policy.minimum_amount_minor<>10000
    or v_policy.maximum_amount_minor<>2500000
    or v_policy.freshness_window_seconds<>3600
    or new.player_account_id is not null
    or new.player_deposit_eligibility_decision_id is not null
    or new.deposit_policy_version_id is not null
    or new.deposit_policy_version is not null
    or new.customer_id is distinct from v_session.customer_id
    or new.payment_provider_id is distinct from v_session.payment_provider_id
    or new.receiver_account_id is distinct from v_session.receiver_account_id
    or new.expected_amount_minor is distinct from v_evidence.amount_minor
    or new.origin_inbound_event_id is not null
    or pg_catalog.to_jsonb(new)->>'cbe_bank_opening_id' is not null
    or new.receiver_sms_opening_id is not null
    or new.routine_telebirr_paid_opening_challenge_id is not null
    or new.private_live_telebirr_outcome_id is not null
    or exists (select 1 from app.deposit_payment_claims claim
      where claim.provider_payment_evidence_id=v_evidence.id)
    or exists (select 1 from app.onewin_paid_review_evidence_reservations reservation
      where reservation.provider_payment_evidence_id=v_evidence.id) then
    raise exception 'The 1win verified payment snapshot is unavailable.';
  end if;
  new.receiver_account_version:=v_session.receiver_account_version;
  new.receiver_account_holder_name_snapshot:=v_session.receiver_holder_name_snapshot;
  new.receiver_account_masked_snapshot:=v_session.receiver_masked_snapshot;
  new.receiver_instructions_snapshot:=v_session.receiver_instructions_snapshot;
  new.onewin_amount_policy_id:=v_policy.id;
  new.onewin_amount_policy_version:=v_policy.version;
  new.minimum_amount_minor:=v_policy.minimum_amount_minor;
  new.maximum_amount_minor:=v_policy.maximum_amount_minor;
  new.freshness_window_seconds:=v_policy.freshness_window_seconds;
  new.currency_code:='ETB';
  new.opened_at:=v_evidence.occurred_at;
  new.payment_deadline_at:=v_evidence.occurred_at
    +pg_catalog.make_interval(secs=>v_policy.freshness_window_seconds);
  new.status:='intake_received';
  new.status_changed_at:=v_now;
  new.verified_at:=null;
  new.rejection_reason_code:=null;
  return new;
end;
$$;
create trigger deposit_intents_populate_onewin_verified_payment_snapshot
  before insert on app.deposit_intents
  for each row when (new.onewin_verified_payment_opening_id is not null)
  execute function app.populate_onewin_verified_payment_intent_snapshot();
alter function app.populate_onewin_verified_payment_intent_snapshot() owner to postgres;
revoke all on function app.populate_onewin_verified_payment_intent_snapshot()
  from public, anon, authenticated, service_role;

create function app.guard_onewin_verified_payment_intent_link()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if new.onewin_verified_payment_opening_id
       is distinct from old.onewin_verified_payment_opening_id
    or new.onewin_amount_policy_id is distinct from old.onewin_amount_policy_id
    or new.onewin_amount_policy_version is distinct from old.onewin_amount_policy_version then
    raise exception 'The 1win verified payment opening is immutable.';
  end if;
  return new;
end;
$$;
create trigger deposit_intents_onewin_verified_payment_link_immutable
  before update on app.deposit_intents
  for each row execute function app.guard_onewin_verified_payment_intent_link();
alter function app.guard_onewin_verified_payment_intent_link() owner to postgres;
revoke all on function app.guard_onewin_verified_payment_intent_link()
  from public, anon, authenticated, service_role;
commit;
