-- A payment session will bind one provisional 1win ID, method, policy and
-- receiver revision before instructions. The amount is known only after
-- authoritative payment verification. This preparation creates no session
-- and cannot activate payment or credit. The probe does not consume an event.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_payment_sessions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  customer_id uuid not null references app.customers(id) on delete restrict,
  customer_identity_id uuid not null references app.customer_identities(id) on delete restrict,
  selection_id uuid not null,
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  receiver_account_id uuid not null,
  receiver_account_version integer not null check (receiver_account_version > 0),
  receiver_reference_ciphertext text not null,
  receiver_reference_fingerprint text not null
    check (receiver_reference_fingerprint ~ '^[0-9a-f]{64}$'),
  receiver_holder_name_snapshot text not null,
  receiver_masked_snapshot text not null,
  receiver_instructions_snapshot jsonb not null
    check (pg_catalog.jsonb_typeof(receiver_instructions_snapshot) = 'object'),
  amount_policy_id uuid not null,
  amount_policy_version integer not null check (amount_policy_version > 0),
  freshness_window_seconds integer not null check (freshness_window_seconds between 60 and 86400),
  authoritative_amount_minor bigint check (authoritative_amount_minor > 0),
  currency_code char(3) not null default 'ETB' check (currency_code = 'ETB'),
  status text not null default 'active'
    check (status in ('active', 'proof_pending', 'expired_review',
      'correction_pending', 'verified', 'review', 'cancelled', 'completed')),
  deposit_intent_id uuid unique references app.deposit_intents(id) on delete restrict,
  opened_at timestamptz not null default pg_catalog.clock_timestamp(),
  payment_deadline_at timestamptz not null,
  status_changed_at timestamptz not null default pg_catalog.clock_timestamp(),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint onewin_payment_sessions_selection_customer_fkey
    foreign key(selection_id, customer_id)
    references app.onewin_confirmed_user_ids(id, customer_id) on delete restrict,
  constraint onewin_payment_sessions_receiver_revision_fkey
    foreign key(receiver_account_id, payment_provider_id, receiver_account_version)
    references app.receiver_accounts(id, provider_id, version) on delete restrict,
  constraint onewin_payment_sessions_policy_revision_fkey
    foreign key(amount_policy_id, amount_policy_version)
    references app.onewin_deposit_amount_policies(id, version) on delete restrict,
  constraint onewin_payment_sessions_deadline_shape check (
    payment_deadline_at = opened_at + pg_catalog.make_interval(secs => freshness_window_seconds)
  )
);
create unique index onewin_payment_sessions_one_active_identity_idx
  on app.onewin_payment_sessions(customer_identity_id)
  where status in ('active', 'proof_pending', 'expired_review', 'correction_pending');
create index onewin_payment_sessions_customer_created_idx
  on app.onewin_payment_sessions(customer_id, created_at desc);
create trigger onewin_payment_session_inert_guard
  before insert or update on app.onewin_payment_sessions
  for each row execute function app.reject_inert_onewin_financial_row();
create trigger onewin_payment_session_no_delete
  before delete on app.onewin_payment_sessions
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_payment_sessions owner to postgres;
alter table app.onewin_payment_sessions enable row level security;
alter table app.onewin_payment_sessions force row level security;
revoke all on app.onewin_payment_sessions
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.probe_telegram_onewin_payment_session(
  p_telegram_user_id bigint,
  p_private_chat_id bigint
)
returns boolean language plpgsql stable security definer set search_path = pg_catalog
as $$
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501',
      message = '1win payment session probe is unavailable.';
  end if;
  if p_telegram_user_id is null or p_telegram_user_id <= 0
    or p_private_chat_id is distinct from p_telegram_user_id then
    return false;
  end if;
  return exists (
    select 1 from app.telegram_identities telegram_identity
      join app.customer_identities identity
        on identity.id = telegram_identity.customer_identity_id
      join app.customers customer on customer.id = identity.customer_id
      join app.onewin_payment_sessions session
        on session.customer_identity_id = identity.id
       and session.customer_id = identity.customer_id
       and session.status in ('active', 'proof_pending', 'expired_review',
         'correction_pending')
     where telegram_identity.telegram_user_id = p_telegram_user_id
       and telegram_identity.private_chat_id = p_private_chat_id
       and identity.external_subject = p_telegram_user_id::text
       and identity.identity_kind = 'telegram'
       and identity.status = 'active' and customer.status = 'active'
  );
end;
$$;
alter function app.probe_telegram_onewin_payment_session(bigint,bigint) owner to postgres;
revoke all on function app.probe_telegram_onewin_payment_session(bigint,bigint)
  from public, anon, authenticated, service_role,
       fetanagent_player_actions, fetanagent_player_actions_runtime;
commit;
