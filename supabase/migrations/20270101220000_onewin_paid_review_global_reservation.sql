-- A verified, already-paid 1win transfer held for Owner review consumes the
-- same global one-use payment identity as an automatic deposit claim. Once
-- reserved it never becomes available for an automatic KemerBet/1win credit,
-- including after Owner approves manual credit or closes the review.
-- No runtime grant or payment switch is changed by this migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_paid_review_evidence_reservations (
  provider_payment_evidence_id uuid primary key
    references app.provider_payment_evidence(id) on delete restrict,
  review_case_id uuid not null unique
    references app.onewin_owner_review_cases(id) on delete restrict,
  reserved_at timestamptz not null default pg_catalog.clock_timestamp()
);

create function app.guard_onewin_paid_review_evidence_reservation()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  v_case app.onewin_owner_review_cases%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:one-use-payment-evidence:' || new.provider_payment_evidence_id::text,
    2027010122));
  select review.* into v_case from app.onewin_owner_review_cases review
   where review.id = new.review_case_id;
  if v_case.id is null
    or v_case.provider_payment_evidence_id <> new.provider_payment_evidence_id
    or v_case.payment_claim_id is not null
    or exists (
      select 1 from app.deposit_payment_claims claim
       where claim.provider_payment_evidence_id = new.provider_payment_evidence_id
    ) then
    raise exception 'A claimed payment cannot be reserved for 1win Owner review.';
  end if;
  return new;
end;
$$;
create trigger onewin_paid_review_evidence_reservations_guard
  before insert on app.onewin_paid_review_evidence_reservations
  for each row execute function app.guard_onewin_paid_review_evidence_reservation();
create trigger onewin_paid_review_evidence_reservations_immutable
  before update or delete on app.onewin_paid_review_evidence_reservations
  for each row execute function app.reject_provider_payment_evidence_mutation();

create function app.guard_global_claim_against_onewin_paid_review()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:one-use-payment-evidence:' || new.provider_payment_evidence_id::text,
    2027010122));
  if exists (
    select 1 from app.onewin_paid_review_evidence_reservations reservation
     where reservation.provider_payment_evidence_id = new.provider_payment_evidence_id
  ) then
    raise exception 'This payment is reserved for 1win Owner review.';
  end if;
  return new;
end;
$$;
-- The BEFORE INSERT trigger on the shared claim table is installed only by
-- the final guarded activation migration after one-use and latency tests.

create function app.reserve_onewin_paid_review_evidence()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if new.payment_claim_id is null then
    insert into app.onewin_paid_review_evidence_reservations(
      provider_payment_evidence_id,review_case_id
    ) values (new.provider_payment_evidence_id,new.id);
  end if;
  return new;
end;
$$;
create trigger onewin_owner_review_reserve_paid_evidence
  after insert on app.onewin_owner_review_cases
  for each row execute function app.reserve_onewin_paid_review_evidence();

alter function app.guard_onewin_paid_review_evidence_reservation() owner to postgres;
alter function app.guard_global_claim_against_onewin_paid_review() owner to postgres;
alter function app.reserve_onewin_paid_review_evidence() owner to postgres;
revoke all on function app.guard_onewin_paid_review_evidence_reservation(),
  app.guard_global_claim_against_onewin_paid_review(),
  app.reserve_onewin_paid_review_evidence()
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;
alter table app.onewin_paid_review_evidence_reservations owner to postgres;
alter table app.onewin_paid_review_evidence_reservations enable row level security;
alter table app.onewin_paid_review_evidence_reservations force row level security;
revoke all on app.onewin_paid_review_evidence_reservations
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime,
       fetanagent_owner_control, fetanagent_owner_control_runtime;
commit;
