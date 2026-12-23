-- Separate CBE Bank registry, immutable customer candidates and receipt observations.
-- All customer and financial routes remain disabled. No SMS is used as bank evidence.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.cbe_bank_route_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  cutover_at timestamptz,
  changed_at timestamptz not null default pg_catalog.clock_timestamp(),
  check (not enabled or cutover_at is not null)
);
insert into app.cbe_bank_route_control (singleton, enabled) values (true, false);
alter table app.cbe_bank_route_control owner to postgres;
alter table app.cbe_bank_route_control enable row level security;
alter table app.cbe_bank_route_control force row level security;
revoke all on app.cbe_bank_route_control from public, anon, authenticated, service_role;

create table app.cbe_bank_deposit_candidates (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  origin_inbound_event_id uuid not null unique
    references app.inbound_events (id) on delete restrict,
  origin_identity_id uuid not null
    references app.customer_identities (id) on delete restrict,
  submitting_customer_id uuid not null
    references app.customers (id) on delete restrict,
  platform_id uuid not null references app.platforms (id) on delete restrict,
  player_account_id uuid not null
    references app.customer_platform_players (id) on delete restrict,
  player_deposit_eligibility_decision_id uuid not null
    references app.player_deposit_eligibility_decisions (id) on delete restrict,
  payment_provider_id uuid not null references app.payment_providers (id) on delete restrict,
  receiver_account_id uuid not null,
  receiver_account_version integer not null,
  reference_ciphertext text not null
    check (reference_ciphertext ~ '^v2[.]cbe_bank[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]{11,43}$'),
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  reference_masked text not null check (reference_masked ~ '^\*{3}[A-Z0-9]{4}$'),
  reference_key_version smallint not null check (reference_key_version = 2),
  reference_profile_version smallint not null check (reference_profile_version = 2),
  semantic_input_hmac text not null
    check (semantic_input_hmac ~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$'),
  submitted_at timestamptz not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  foreign key (player_account_id, submitting_customer_id, platform_id)
    references app.customer_platform_players (id, customer_id, platform_id) on delete restrict,
  foreign key (receiver_account_id, payment_provider_id, receiver_account_version)
    references app.receiver_accounts (id, provider_id, version) on delete restrict
);
create index cbe_bank_candidates_reference_idx
  on app.cbe_bank_deposit_candidates (reference_fingerprint, submitted_at, id);
create index cbe_bank_candidates_customer_idx
  on app.cbe_bank_deposit_candidates (submitting_customer_id, submitted_at desc);
create trigger cbe_bank_candidates_immutable
before update or delete on app.cbe_bank_deposit_candidates
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_deposit_candidates owner to postgres;
alter table app.cbe_bank_deposit_candidates enable row level security;
alter table app.cbe_bank_deposit_candidates force row level security;
revoke all on app.cbe_bank_deposit_candidates from public, anon, authenticated, service_role;

-- Source reads may be retried after a crash. Only the later credit action has a one-shot fence.
create table app.cbe_bank_lookup_jobs (
  candidate_id uuid primary key references app.cbe_bank_deposit_candidates (id) on delete restrict,
  status text not null default 'queued'
    check (status in ('queued', 'leased', 'retry_wait', 'verified', 'held_review', 'settled')),
  run_after timestamptz not null default pg_catalog.clock_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count between 0 and 12),
  last_reason text,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  check ((status = 'leased') = (lease_token is not null and lease_expires_at is not null))
);
create index cbe_bank_lookup_jobs_ready_idx
  on app.cbe_bank_lookup_jobs (run_after, candidate_id)
  where status in ('queued', 'retry_wait', 'leased');
create index cbe_bank_lookup_jobs_verified_idx
  on app.cbe_bank_lookup_jobs (updated_at, candidate_id)
  where status = 'verified';
alter table app.cbe_bank_lookup_jobs owner to postgres;
alter table app.cbe_bank_lookup_jobs enable row level security;
alter table app.cbe_bank_lookup_jobs force row level security;
revoke all on app.cbe_bank_lookup_jobs from public, anon, authenticated, service_role;

-- The bank-hosted PDF is fetched by the trusted source worker. The customer PDF is never stored
-- here and cannot populate these authoritative facts.
alter table app.receiver_accounts
  add constraint receiver_accounts_id_version_key unique (id, version);
create table app.cbe_bank_receipt_observations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates (id) on delete restrict,
  reference_fingerprint text not null unique check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  receiver_account_id uuid not null,
  receiver_account_version integer not null,
  amount_minor bigint not null check (amount_minor between 1 and 1000000000000),
  currency_code char(3) not null default 'ETB' check (currency_code = 'ETB'),
  occurred_at timestamptz not null,
  retrieved_at timestamptz not null,
  pdf_sha256 text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  adapter_version text not null check (adapter_version = 'cbe-bank-vat-receipt-v1'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  foreign key (receiver_account_id, receiver_account_version)
    references app.receiver_accounts (id, version) on delete restrict
);
create trigger cbe_bank_observations_immutable
before update or delete on app.cbe_bank_receipt_observations
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_receipt_observations owner to postgres;
alter table app.cbe_bank_receipt_observations enable row level security;
alter table app.cbe_bank_receipt_observations force row level security;
revoke all on app.cbe_bank_receipt_observations from public, anon, authenticated, service_role;

create table app.cbe_bank_review_holds (
  candidate_id uuid primary key references app.cbe_bank_deposit_candidates (id) on delete restrict,
  reason_code text not null check (reason_code in (
    'source_unavailable', 'receipt_unreadable', 'receipt_conflict', 'receiver_mismatch',
    'old_receiver', 'payment_stale', 'payment_future', 'duplicate_reference',
    'policy_unavailable', 'settlement_failed', 'amount_out_of_range',
    'amount_conflict', 'payment_not_found', 'reference_reused')),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create trigger cbe_bank_review_holds_immutable
before update or delete on app.cbe_bank_review_holds
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.cbe_bank_review_holds owner to postgres;
alter table app.cbe_bank_review_holds enable row level security;
alter table app.cbe_bank_review_holds force row level security;
revoke all on app.cbe_bank_review_holds from public, anon, authenticated, service_role;

commit;
