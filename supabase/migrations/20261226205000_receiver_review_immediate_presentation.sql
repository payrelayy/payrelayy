-- A changed wallet receiver may be shown immediately while its first signed
-- receiver SMS is outstanding. Proofs submitted in that interval are immutable
-- Owner-review holds and never become automatic credits after readiness recovers.
-- The existing execution/lease/final-action veto remains unchanged.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table app.receiver_sms_deposit_candidates
  add column owner_receiver_review_hold boolean not null default false;

create function app.require_owner_provider_deposit_intake_enabled(p_provider_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_enabled boolean;
  v_rotation_pending boolean;
  v_provider_code text;
  v_readiness text;
begin
  select control.enabled, control.receiver_rotation_pending, control.provider_code
    into v_enabled, v_rotation_pending, v_provider_code
    from app.payment_providers provider
    join app.owner_provider_deposit_controls control
      on control.provider_code = provider.code
    where provider.id = p_provider_id and provider.status = 'active'
    for share of control;
  if v_enabled is distinct from true then
    raise exception 'This payment method is paused by the Owner.';
  end if;
  if v_rotation_pending then
    v_readiness := app.owner_provider_deposit_readiness(v_provider_code);
    if v_readiness <> 'ready'
      and not (v_provider_code in ('telebirr', 'cbe_birr')
        and v_readiness = 'new_receiver_sms_not_seen') then
      raise exception 'The replacement receiver is waiting for current verification.';
    end if;
  end if;
end;
$$;
alter function app.require_owner_provider_deposit_intake_enabled(uuid) owner to postgres;
revoke all on function app.require_owner_provider_deposit_intake_enabled(uuid)
  from public, anon, authenticated, service_role;

-- Preserve the deployed, audited routine and its grants. Only the new proof
-- intake branch may use the review admission; execution keeps its old guard.
do $review_intake_patch$
declare
  v_target regprocedure;
  v_definition text;
  v_old text;
  v_new text;
begin
  v_target := 'app.enforce_owner_provider_deposit_pause()'::regprocedure;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  v_old := $old$  elsif tg_table_name = 'receiver_sms_deposit_candidates' and tg_op = 'INSERT' then
    perform app.require_owner_provider_deposit_enabled(
      (pg_catalog.to_jsonb(new)->>'payment_provider_id')::uuid);$old$;
  v_new := $new$  elsif tg_table_name = 'receiver_sms_deposit_candidates' and tg_op = 'INSERT' then
    perform app.require_owner_provider_deposit_intake_enabled(
      (pg_catalog.to_jsonb(new)->>'payment_provider_id')::uuid);
    new.owner_receiver_review_hold :=
      app.owner_provider_deposit_readiness(new.provider_code) = 'new_receiver_sms_not_seen';$new$;
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      / pg_catalog.length(v_old) <> 1 then
    raise exception 'Receiver candidate guard changed before review intake patch.';
  end if;
  execute pg_catalog.replace(v_definition, v_old, v_new);

  for v_target in select unnest(array[
    'app.prepare_telegram_live_telebirr_destination(uuid,text,text)'::regprocedure,
    'app.prepare_telegram_live_cbe_sms_destination(uuid,text)'::regprocedure
  ]) loop
    v_definition := pg_catalog.pg_get_functiondef(v_target);
    v_old := 'perform app.require_owner_provider_deposit_enabled(v_provider_id);';
    v_new := 'perform app.require_owner_provider_deposit_intake_enabled(v_provider_id);';
    if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
        / pg_catalog.length(v_old) <> 1 then
      raise exception 'Telegram receiver destination changed before review intake patch: %', v_target;
    end if;
    execute pg_catalog.replace(v_definition, v_old, v_new);
  end loop;

  v_target := 'app.match_receiver_sms_payment(text,text)'::regprocedure;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  v_old := 'if exists (select 1 from app.receiver_sms_payment_conflicts conflict';
  v_new := 'if v_candidate.owner_receiver_review_hold or exists (select 1 from app.receiver_sms_payment_conflicts conflict';
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      / pg_catalog.length(v_old) <> 1 then
    raise exception 'Receiver SMS matching changed before review hold patch.';
  end if;
  execute pg_catalog.replace(v_definition, v_old, v_new);
end;
$review_intake_patch$;

create or replace function app.public_provider_deposit_controls()
returns table(provider_code text, accepting boolean)
language sql security definer set search_path = pg_catalog
as $$
  select control.provider_code,
    control.enabled and coalesce((select all_methods.enabled
      from app.owner_deposit_availability all_methods where all_methods.singleton), false)
      and (app.owner_provider_deposit_readiness(control.provider_code) = 'ready'
        or (control.provider_code in ('telebirr', 'cbe_birr')
          and control.receiver_rotation_pending
          and app.owner_provider_deposit_readiness(control.provider_code) =
            'new_receiver_sms_not_seen'))
  from app.owner_provider_deposit_controls control
  order by control.provider_code
$$;

-- A bank receipt binds the new account exactly, so an already-on CBE Bank
-- method can stay on at a rotation. An Owner-paused method stays paused.
do $bank_receiver_patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)'::regprocedure);
  v_old text := 'set enabled = false, receiver_rotation_pending = true,';
  v_new text := 'set receiver_rotation_pending = true,';
begin
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      / pg_catalog.length(v_old) <> 1 then
    raise exception 'CBE Bank receiver rotation changed before immediate cutover patch.';
  end if;
  execute pg_catalog.replace(v_definition, v_old, v_new);
end;
$bank_receiver_patch$;

-- Customer-facing names are independent of immutable, receipt-verified holder
-- names. A new receiver revision starts with its official name unless Owner
-- explicitly saves a display name for that exact active revision.
create table app.receiver_customer_display_name_changes (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  receiver_account_id uuid not null references app.receiver_accounts(id) on delete restrict,
  actor_admin_id uuid not null references app.admin_users(id) on delete restrict,
  customer_display_name text not null check (
    pg_catalog.char_length(customer_display_name) between 2 and 160
    and customer_display_name = pg_catalog.btrim(customer_display_name)
    and customer_display_name !~ '[[:cntrl:]]'
  ),
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index receiver_customer_display_name_latest_idx
  on app.receiver_customer_display_name_changes(receiver_account_id, id desc);
alter table app.receiver_customer_display_name_changes enable row level security;
alter table app.receiver_customer_display_name_changes force row level security;
alter table app.receiver_customer_display_name_changes owner to postgres;
revoke all on app.receiver_customer_display_name_changes
  from public, anon, authenticated, service_role;
create function app.reject_receiver_customer_display_name_change_mutation()
returns trigger language plpgsql set search_path = pg_catalog
as $$
begin
  raise exception 'Receiver customer display-name changes are immutable.';
end;
$$;
alter function app.reject_receiver_customer_display_name_change_mutation() owner to postgres;
revoke all on function app.reject_receiver_customer_display_name_change_mutation()
  from public, anon, authenticated, service_role;
create trigger receiver_customer_display_name_changes_immutable
before update or delete on app.receiver_customer_display_name_changes
for each row execute function app.reject_receiver_customer_display_name_change_mutation();

create function app.customer_receiver_display_name(p_receiver_account_id uuid)
returns text language sql stable security definer set search_path = pg_catalog
as $$
  select change.customer_display_name
  from app.receiver_customer_display_name_changes change
  join app.receiver_accounts receiver on receiver.id = change.receiver_account_id
  where receiver.id = p_receiver_account_id
    and receiver.status = 'active' and receiver.retired_at is null
  order by change.id desc limit 1
$$;
alter function app.customer_receiver_display_name(uuid) owner to postgres;
revoke all on function app.customer_receiver_display_name(uuid)
  from public, anon, authenticated, service_role;
grant execute on function app.customer_receiver_display_name(uuid)
  to fetanagent_owner_control;

-- Resolve the bot-only alias inside destinations that already have the bot's
-- guarded EXECUTE grant. This does not widen the bot runtime's exact function
-- permission catalog or alter the official identity used by receipt checks.
do $destination_name_patch$
declare
  v_target regprocedure;
  v_definition text;
  v_old text;
  v_new text;
  v_core text;
begin
  v_target := 'app.prepare_telegram_live_telebirr_destination(uuid,text,text)'::regprocedure;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  foreach v_core in array array[
    'prepare_telegram_routine_telebirr_paid_destination_core',
    'prepare_telegram_live_telebirr_destination_pilot_core'
  ] loop
    v_old := 'return query select * from app.' || v_core || $args$(
      p_origin_inbound_event_id, p_player_id, p_semantic_input_hmac);$args$;
    v_new := 'return query select prepared.provider_code, prepared.receiver_revision_id,
      coalesce(app.customer_receiver_display_name(prepared.receiver_revision_id),
        prepared.receiver_account_holder_name),
      prepared.receiver_account_reference_ciphertext,
      prepared.receiver_account_reference_fingerprint,
      prepared.receiver_account_masked, prepared.payments_enabled,
      prepared.request_replayed from app.' || v_core || $args$(
      p_origin_inbound_event_id, p_player_id, p_semantic_input_hmac) prepared;$args$;
    if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
        / pg_catalog.length(v_old) <> 1 then
      raise exception 'TeleBirr bot destination changed before name patch: %', v_core;
    end if;
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  end loop;
  execute v_definition;

  v_target := 'app.prepare_telegram_live_cbe_sms_destination(uuid,text)'::regprocedure;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  v_old := $old$return query select 'cbe_birr'::text, v_receiver.id,
    v_receiver.account_holder_name$old$;
  v_new := $new$return query select 'cbe_birr'::text, v_receiver.id,
    coalesce(app.customer_receiver_display_name(v_receiver.id),
      v_receiver.account_holder_name)$new$;
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      / pg_catalog.length(v_old) <> 1 then
    raise exception 'CBE Birr bot destination changed before name patch.';
  end if;
  execute pg_catalog.replace(v_definition, v_old, v_new);

  v_target := 'app.prepare_telegram_cbe_bank_destination(uuid,text)'::regprocedure;
  v_definition := pg_catalog.pg_get_functiondef(v_target);
  v_old := $old$return query select 'cbe_bank'::text,v_receiver.id,v_receiver.account_holder_name,$old$;
  v_new := $new$return query select 'cbe_bank'::text,v_receiver.id,
    coalesce(app.customer_receiver_display_name(v_receiver.id),
      v_receiver.account_holder_name),$new$;
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      / pg_catalog.length(v_old) <> 1 then
    raise exception 'CBE Bank bot destination changed before name patch.';
  end if;
  execute pg_catalog.replace(v_definition, v_old, v_new);
end;
$destination_name_patch$;

create function app.set_owner_receiver_customer_display_name(
  p_actor_auth_user_id uuid, p_request_id uuid,
  p_receiver_account_id uuid, p_customer_display_name text
) returns text language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_admin_id uuid;
  v_existing app.receiver_customer_display_name_changes%rowtype;
  v_receiver app.receiver_accounts%rowtype;
begin
  if session_user not in ('postgres', 'fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_request_id is null
    or p_receiver_account_id is null or p_customer_display_name is null
    or pg_catalog.char_length(p_customer_display_name) not between 2 and 160
    or p_customer_display_name <> pg_catalog.btrim(p_customer_display_name)
    or p_customer_display_name ~ '[[:cntrl:]]' then
    raise exception using errcode = '42501',
      message = 'Receiver display name change is unavailable.';
  end if;
  select admin.id into v_admin_id from app.admin_users admin
    where admin.auth_user_id = p_actor_auth_user_id
      and admin.role = 'owner' and admin.status = 'active' for share;
  if v_admin_id is null then
    raise exception using errcode = '42501', message = 'Only the active Owner can change receiver names.';
  end if;
  select * into v_existing from app.receiver_customer_display_name_changes change
    where change.request_id = p_request_id;
  if v_existing.id is not null then
    if v_existing.receiver_account_id <> p_receiver_account_id
      or v_existing.actor_admin_id <> v_admin_id
      or v_existing.customer_display_name <> p_customer_display_name then
      raise exception 'The receiver name request key was already used differently.';
    end if;
    return v_existing.customer_display_name;
  end if;
  select * into v_receiver from app.receiver_accounts receiver
    where receiver.id = p_receiver_account_id
      and receiver.status = 'active' and receiver.retired_at is null for update;
  if v_receiver.id is null then
    raise exception 'The active receiver changed. Refresh before saving.';
  end if;
  select * into v_existing from app.receiver_customer_display_name_changes change
    where change.request_id = p_request_id;
  if v_existing.id is not null then
    if v_existing.receiver_account_id <> p_receiver_account_id
      or v_existing.actor_admin_id <> v_admin_id
      or v_existing.customer_display_name <> p_customer_display_name then
      raise exception 'The receiver name request key was already used differently.';
    end if;
    return v_existing.customer_display_name;
  end if;
  insert into app.receiver_customer_display_name_changes
    (request_id, receiver_account_id, actor_admin_id, customer_display_name)
    values (p_request_id, p_receiver_account_id, v_admin_id, p_customer_display_name);
  insert into app.audit_events
    (actor_kind, actor_admin_id, action, resource_type, resource_id, metadata)
    values ('admin', v_admin_id, 'configuration.receiver_customer_display_name_changed',
      'receiver_account', p_receiver_account_id,
      pg_catalog.jsonb_build_object('receiver_revision_id', p_receiver_account_id));
  return p_customer_display_name;
end;
$$;
alter function app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)
  owner to postgres;
revoke all on function app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)
  to fetanagent_owner_control;

comment on column app.receiver_sms_deposit_candidates.owner_receiver_review_hold is
  'Immutable at submission: a proof sent before the replacement wallet receiver has signed SMS evidence is held for Owner review even after readiness recovers.';
comment on function app.require_owner_provider_deposit_intake_enabled(uuid) is
  'Allows paid proof intake during a receiver-SMS-only wallet readiness gap; never grants execution or final-action authority.';
commit;
