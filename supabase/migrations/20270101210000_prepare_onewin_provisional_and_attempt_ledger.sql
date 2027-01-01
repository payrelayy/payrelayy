-- Dormant 1win account and API-attempt ledger. No runtime role is granted access,
-- no 1win platform or payment route is activated, and no current deposit table changes.
-- A later reviewed release must bind these rows to the existing one-use payment claim.

begin;

create table app.onewin_route_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  cutover_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint onewin_route_control_preparation_only check (not enabled),
  constraint onewin_route_control_disabled_shape check (enabled or cutover_at is null)
);
insert into app.onewin_route_control(singleton) values (true);

create table app.onewin_deposit_amount_policies (
  id uuid primary key default gen_random_uuid(),
  version integer not null unique check (version > 0),
  minimum_amount_minor bigint not null check (minimum_amount_minor > 0),
  maximum_amount_minor bigint not null check (maximum_amount_minor >= minimum_amount_minor),
  freshness_window_seconds integer not null check (freshness_window_seconds between 60 and 86400),
  currency_code char(3) not null check (currency_code = 'ETB'),
  status text not null check (status in ('prepared', 'active', 'retired')),
  created_at timestamptz not null default now(),
  constraint onewin_deposit_amount_policies_id_version_key unique (id, version)
);
insert into app.onewin_deposit_amount_policies
  (version, minimum_amount_minor, maximum_amount_minor, freshness_window_seconds,
   currency_code, status)
values (1, 10000, 2500000, 3600, 'ETB', 'prepared');

-- A 1win ID is provisional until a matching positive credit result. It is not
-- inserted into the KemerBet-style validated customer_platform_players table.
create table app.onewin_user_id_capture_sessions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references app.customers(id) on delete restrict,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  purpose text not null check (purpose in ('selection', 'correction')),
  correction_deposit_intent_id uuid references app.deposit_intents(id) on delete restrict,
  state text not null default 'awaiting_first'
    check (state in ('awaiting_first', 'awaiting_confirmation', 'confirmed', 'cancelled')),
  staged_user_id text check (staged_user_id ~ '^[1-9][0-9]{0,14}$'),
  staged_inbound_event_id uuid references app.inbound_events(id) on delete restrict,
  confirmed_selection_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint onewin_user_id_capture_sessions_purpose_shape check (
    (purpose = 'correction') = (correction_deposit_intent_id is not null)
  ),
  constraint onewin_user_id_capture_sessions_stage_shape check (
    (state = 'awaiting_confirmation') =
      (staged_user_id is not null and staged_inbound_event_id is not null)
  ),
  constraint onewin_user_id_capture_sessions_confirm_shape check (
    (state = 'confirmed') = (confirmed_selection_id is not null)
  ),
  constraint onewin_user_id_capture_sessions_id_customer_key unique (id, customer_id)
);
create unique index onewin_user_id_capture_sessions_one_open_identity_idx
  on app.onewin_user_id_capture_sessions(customer_identity_id)
  where state in ('awaiting_first', 'awaiting_confirmation');
create index onewin_user_id_capture_sessions_correction_idx
  on app.onewin_user_id_capture_sessions(correction_deposit_intent_id)
  where correction_deposit_intent_id is not null;

create table app.onewin_confirmed_user_ids (
  id uuid primary key default gen_random_uuid(),
  capture_id uuid not null unique,
  customer_id uuid not null,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  purpose text not null check (purpose in ('selection', 'correction')),
  correction_deposit_intent_id uuid references app.deposit_intents(id) on delete restrict,
  user_id text not null check (user_id ~ '^[1-9][0-9]{0,14}$'),
  first_inbound_event_id uuid not null references app.inbound_events(id) on delete restrict,
  confirmation_inbound_event_id uuid not null unique
    references app.inbound_events(id) on delete restrict,
  confirmed_at timestamptz not null default now(),
  constraint onewin_confirmed_user_ids_distinct_events check (
    first_inbound_event_id <> confirmation_inbound_event_id
  ),
  constraint onewin_confirmed_user_ids_purpose_shape check (
    (purpose = 'correction') = (correction_deposit_intent_id is not null)
  ),
  constraint onewin_confirmed_user_ids_capture_customer_fkey
    foreign key(capture_id, customer_id)
    references app.onewin_user_id_capture_sessions(id, customer_id) on delete restrict,
  constraint onewin_confirmed_user_ids_id_customer_key unique (id, customer_id)
);
create index onewin_confirmed_user_ids_latest_selection_idx
  on app.onewin_confirmed_user_ids(customer_identity_id, confirmed_at desc, id desc)
  where purpose = 'selection';
create index onewin_confirmed_user_ids_correction_intent_idx
  on app.onewin_confirmed_user_ids(correction_deposit_intent_id, confirmed_at desc)
  where purpose = 'correction';
alter table app.onewin_user_id_capture_sessions
  add constraint onewin_user_id_capture_sessions_confirmed_selection_fkey
  foreign key(confirmed_selection_id) references app.onewin_confirmed_user_ids(id)
  on delete restrict deferrable initially deferred;

-- One inbound event may perform only one durable 1win account action. Receipts
-- make Telegram retries return their original result instead of advancing phase.
create table app.onewin_user_id_action_receipts (
  origin_inbound_event_id uuid primary key references app.inbound_events(id) on delete restrict,
  capture_id uuid not null references app.onewin_user_id_capture_sessions(id) on delete restrict,
  action_kind text not null check (action_kind in ('begin', 'submit')),
  semantic_input_hmac text,
  submitted_user_id text check (submitted_user_id ~ '^[1-9][0-9]{0,14}$'),
  result_state text not null check (
    result_state in ('awaiting_first', 'awaiting_confirmation', 'mismatch', 'confirmed')
  ),
  selection_id uuid references app.onewin_confirmed_user_ids(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint onewin_user_id_action_receipts_input_shape check (
    (action_kind = 'begin' and semantic_input_hmac is null and submitted_user_id is null)
    or (action_kind = 'submit' and
      semantic_input_hmac ~ '^hmac-sha256-v[1-9][0-9]*:[0-9a-f]{64}$' and
      submitted_user_id is not null)
  ),
  constraint onewin_user_id_action_receipts_result_shape check (
    (result_state = 'confirmed') = (selection_id is not null)
  )
);

-- Reuse app.deposit_payment_claims and its existing (id, deposit_intent_id)
-- key. Its unique provider evidence binding prevents cross-platform reuse.

create table app.onewin_credit_targets (
  id uuid primary key default gen_random_uuid(),
  deposit_intent_id uuid not null references app.deposit_intents(id) on delete restrict,
  payment_claim_id uuid not null,
  selection_id uuid not null references app.onewin_confirmed_user_ids(id) on delete restrict,
  target_version integer not null check (target_version > 0),
  created_at timestamptz not null default now(),
  constraint onewin_credit_targets_claim_intent_fkey
    foreign key(payment_claim_id, deposit_intent_id)
    references app.deposit_payment_claims(id, deposit_intent_id) on delete restrict,
  constraint onewin_credit_targets_claim_version_key unique(payment_claim_id, target_version),
  constraint onewin_credit_targets_id_claim_key unique(id, payment_claim_id)
);

create table app.onewin_api_credit_attempts (
  id uuid primary key default gen_random_uuid(),
  payment_claim_id uuid not null references app.deposit_payment_claims(id) on delete restrict,
  target_id uuid not null unique,
  attempt_number integer not null check (attempt_number > 0),
  idempotency_key uuid not null unique,
  status text not null default 'prepared' check (
    status in ('prepared', 'final_action_fenced', 'invalid_user_id',
      'confirmed', 'uncertain', 'review_required')
  ),
  final_action_fenced_at timestamptz,
  provider_deposit_id bigint,
  provider_cash_id bigint,
  provider_user_id text check (provider_user_id ~ '^[1-9][0-9]{0,14}$'),
  provider_amount_minor bigint check (provider_amount_minor > 0),
  provider_error_code text,
  provider_error_message text,
  response_digest text check (response_digest ~ '^[0-9a-f]{64}$'),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint onewin_api_credit_attempts_target_claim_fkey
    foreign key(target_id, payment_claim_id)
    references app.onewin_credit_targets(id, payment_claim_id) on delete restrict,
  constraint onewin_api_credit_attempts_claim_attempt_key
    unique(payment_claim_id, attempt_number),
  constraint onewin_api_credit_attempts_status_shape check (
    (status = 'prepared' and final_action_fenced_at is null
      and provider_deposit_id is null and provider_cash_id is null
      and provider_user_id is null and provider_amount_minor is null
      and provider_error_code is null and provider_error_message is null
      and response_digest is null and resolved_at is null)
    or (status = 'final_action_fenced' and final_action_fenced_at is not null
      and provider_deposit_id is null and provider_cash_id is null
      and provider_user_id is null and provider_amount_minor is null
      and provider_error_code is null and provider_error_message is null
      and response_digest is null and resolved_at is null)
    or (status = 'invalid_user_id' and final_action_fenced_at is not null
      and provider_deposit_id is null and provider_cash_id is null
      and provider_user_id is null and provider_amount_minor is null
      and provider_error_code = 'CASH01'
      and provider_error_message = 'Wrong user id, user not found'
      and response_digest is not null and resolved_at is not null)
    or (status = 'confirmed' and final_action_fenced_at is not null
      and provider_deposit_id > 0 and provider_cash_id > 0
      and provider_user_id is not null and provider_amount_minor is not null
      and provider_error_code is null and provider_error_message is null
      and response_digest is not null and resolved_at is not null)
    or (status = 'uncertain' and final_action_fenced_at is not null
      and provider_deposit_id is null and provider_cash_id is null
      and provider_user_id is null and provider_amount_minor is null
      and provider_error_code is null and provider_error_message is null
      and resolved_at is null)
    or (status = 'review_required'
      and provider_deposit_id is null and provider_cash_id is null
      and provider_user_id is null and provider_amount_minor is null
      and provider_error_code is null and provider_error_message is null
      and resolved_at is not null)
  )
);
create unique index onewin_api_credit_attempts_one_blocking_claim_idx
  on app.onewin_api_credit_attempts(payment_claim_id)
  where status <> 'invalid_user_id';
create index onewin_api_credit_attempts_unresolved_idx
  on app.onewin_api_credit_attempts(status, created_at)
  where status in ('final_action_fenced', 'uncertain', 'review_required');
create unique index onewin_api_credit_attempts_provider_credit_idx
  on app.onewin_api_credit_attempts(provider_cash_id, provider_deposit_id)
  where status = 'confirmed';

create trigger onewin_user_id_capture_sessions_set_updated_at
  before update on app.onewin_user_id_capture_sessions
  for each row execute function app.set_updated_at();
create trigger onewin_api_credit_attempts_set_updated_at
  before update on app.onewin_api_credit_attempts
  for each row execute function app.set_updated_at();
create trigger onewin_route_control_set_updated_at
  before update on app.onewin_route_control
  for each row execute function app.set_updated_at();

create trigger onewin_deposit_amount_policies_no_mutation
  before update or delete on app.onewin_deposit_amount_policies
  for each row execute function app.reject_deposit_ledger_delete();
create trigger onewin_confirmed_user_ids_no_mutation
  before update or delete on app.onewin_confirmed_user_ids
  for each row execute function app.reject_deposit_ledger_delete();
create trigger onewin_user_id_action_receipts_no_mutation
  before update or delete on app.onewin_user_id_action_receipts
  for each row execute function app.reject_deposit_ledger_delete();
create trigger onewin_credit_targets_no_mutation
  before update or delete on app.onewin_credit_targets
  for each row execute function app.reject_deposit_ledger_delete();
create trigger onewin_user_id_capture_sessions_no_delete
  before delete on app.onewin_user_id_capture_sessions
  for each row execute function app.reject_deposit_ledger_delete();
create trigger onewin_api_credit_attempts_no_delete
  before delete on app.onewin_api_credit_attempts
  for each row execute function app.reject_deposit_ledger_delete();

alter table app.onewin_route_control enable row level security;
alter table app.onewin_route_control force row level security;
alter table app.onewin_deposit_amount_policies enable row level security;
alter table app.onewin_deposit_amount_policies force row level security;
alter table app.onewin_user_id_capture_sessions enable row level security;
alter table app.onewin_user_id_capture_sessions force row level security;
alter table app.onewin_confirmed_user_ids enable row level security;
alter table app.onewin_confirmed_user_ids force row level security;
alter table app.onewin_user_id_action_receipts enable row level security;
alter table app.onewin_user_id_action_receipts force row level security;
alter table app.onewin_credit_targets enable row level security;
alter table app.onewin_credit_targets force row level security;
alter table app.onewin_api_credit_attempts enable row level security;
alter table app.onewin_api_credit_attempts force row level security;

revoke all on
  app.onewin_route_control,
  app.onewin_deposit_amount_policies,
  app.onewin_user_id_capture_sessions,
  app.onewin_confirmed_user_ids,
  app.onewin_user_id_action_receipts,
  app.onewin_credit_targets,
  app.onewin_api_credit_attempts
from public, anon, authenticated, service_role;

commit;
