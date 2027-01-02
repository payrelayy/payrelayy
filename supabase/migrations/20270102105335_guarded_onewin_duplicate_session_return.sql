-- Release only a finished, globally claimed duplicate 1win proof when the
-- customer explicitly selects KemerBet. A real or uncertain 1win payment
-- stays bound for review; no source evidence, payment claim, or credit changes.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create function app.onewin_duplicate_session_return_eligible(p_session_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1
      from app.onewin_payment_sessions payment_session
      join app.onewin_payment_proof_candidates candidate
        on candidate.payment_session_id=payment_session.id
      join app.onewin_telegram_outcome_deliveries delivery
        on delivery.payment_session_id=payment_session.id
       and delivery.candidate_id=candidate.id
       and delivery.outcome_code='duplicate_payment'
       and delivery.source_generation=1
       and delivery.status in ('sent','unavailable')
      join app.provider_payment_evidence evidence
        on evidence.payment_provider_id=payment_session.payment_provider_id
       and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint
       and evidence.provider_final_status='completed'
      join app.deposit_payment_claims payment_claim
        on payment_claim.provider_payment_evidence_id=evidence.id
     where payment_session.id=p_session_id
       and payment_session.status in ('proof_pending','expired_review')
       and payment_session.deposit_intent_id is null
       and candidate.proof_status='duplicate_review'
       and candidate.duplicate_state='already_claimed'
       and app.onewin_unverified_session_terminal_for_stop(payment_session.id)
       and not exists (
         select 1 from app.onewin_payment_proof_candidates other
          where other.payment_session_id=payment_session.id
            and other.id<>candidate.id)
       and not exists (
         select 1 from app.onewin_payment_proof_event_bindings other
          where other.payment_session_id=payment_session.id
            and other.origin_inbound_event_id<>candidate.origin_inbound_event_id)
       and not exists (
         select 1 from app.onewin_telegram_media_bindings binding
         join app.telegram_deposit_media_jobs media
           on media.telegram_update_id=binding.telegram_update_id
          where binding.payment_session_id=payment_session.id
            and media.status in ('pending','leased'))
       and not exists (
         select 1 from app.onewin_owner_review_cases review
          where review.payment_session_id=payment_session.id)
       and not exists (
         select 1 from app.onewin_verified_payment_openings opening
          where opening.payment_session_id=payment_session.id)
       and not exists (
         select 1 from app.onewin_verified_payment_lineages lineage
          where lineage.payment_session_id=payment_session.id)
  );
$$;

create or replace function app.guard_onewin_payment_session()
returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
declare
  v_selection app.onewin_confirmed_user_ids%rowtype;
  v_receiver app.receiver_accounts%rowtype;
  v_policy app.onewin_deposit_amount_policies%rowtype;
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime',
      'fetanagent_onewin_receiver_sms_settlement_runtime',
      'fetanagent_onewin_cbe_bank_settlement_runtime',
      'fetanagent_onewin_credit_runtime') then
    raise exception using errcode='42501',message='The 1win session is unavailable.';
  end if;
  if tg_op='INSERT' then
    select * into v_selection from app.onewin_confirmed_user_ids
      where id=new.selection_id and customer_id=new.customer_id
        and customer_identity_id=new.customer_identity_id and purpose='selection';
    select * into v_receiver from app.receiver_accounts
      where id=new.receiver_account_id and provider_id=new.payment_provider_id
        and version=new.receiver_account_version and status='active'
        and retired_at is null;
    select * into v_policy from app.onewin_deposit_amount_policies
      where id=new.amount_policy_id and version=new.amount_policy_version
        and status='active';
    if new.status<>'active' or new.deposit_intent_id is not null
      or new.authoritative_amount_minor is not null
      or v_selection.id is null or v_receiver.id is null or v_policy.id is null
      or v_receiver.account_reference_ciphertext<>new.receiver_reference_ciphertext
      or v_receiver.account_reference_fingerprint<>new.receiver_reference_fingerprint
      or v_receiver.account_holder_name<>new.receiver_holder_name_snapshot
      or v_receiver.account_reference_masked<>new.receiver_masked_snapshot
      or v_receiver.instructions<>new.receiver_instructions_snapshot
      or v_policy.minimum_amount_minor<>10000
      or v_policy.maximum_amount_minor<>2500000
      or v_policy.freshness_window_seconds<>new.freshness_window_seconds
      or not exists (select 1 from app.onewin_route_control control
          where control.singleton and control.enabled)
      or not exists (select 1 from app.onewin_payment_source_controls source_control
          join app.payment_providers provider
            on provider.code=source_control.provider_code
          where provider.id=new.payment_provider_id and source_control.ready)
    then raise exception 'The 1win payment session cannot be admitted.'; end if;
    return new;
  end if;
  if new.id is distinct from old.id
    or new.customer_id is distinct from old.customer_id
    or new.customer_identity_id is distinct from old.customer_identity_id
    or new.selection_id is distinct from old.selection_id
    or new.payment_provider_id is distinct from old.payment_provider_id
    or new.receiver_account_id is distinct from old.receiver_account_id
    or new.receiver_account_version is distinct from old.receiver_account_version
    or new.receiver_reference_ciphertext is distinct from old.receiver_reference_ciphertext
    or new.receiver_reference_fingerprint is distinct from old.receiver_reference_fingerprint
    or new.receiver_holder_name_snapshot is distinct from old.receiver_holder_name_snapshot
    or new.receiver_masked_snapshot is distinct from old.receiver_masked_snapshot
    or new.receiver_instructions_snapshot is distinct from old.receiver_instructions_snapshot
    or new.amount_policy_id is distinct from old.amount_policy_id
    or new.amount_policy_version is distinct from old.amount_policy_version
    or new.freshness_window_seconds is distinct from old.freshness_window_seconds
    or new.currency_code is distinct from old.currency_code
    or new.opened_at is distinct from old.opened_at
    or new.payment_deadline_at is distinct from old.payment_deadline_at
    or new.created_at is distinct from old.created_at
    or (old.deposit_intent_id is not null
      and new.deposit_intent_id is distinct from old.deposit_intent_id)
    or (old.authoritative_amount_minor is not null
      and new.authoritative_amount_minor is distinct from old.authoritative_amount_minor)
  then raise exception 'The 1win payment session binding is immutable.'; end if;
  if new.status<>old.status and not (
    (old.status='active' and new.status in
      ('proof_pending','expired_review','cancelled'))
    or (old.status='proof_pending' and new.status in
      ('expired_review','verified','review'))
    or (old.status in ('proof_pending','expired_review')
      and new.status='cancelled'
      and app.onewin_duplicate_session_return_eligible(old.id))
    or (old.status='expired_review' and new.status in ('verified','review'))
    or (old.status='verified' and new.status in
      ('correction_pending','review','completed'))
    or (old.status='correction_pending' and new.status in ('review','completed'))
  ) then raise exception 'The 1win payment session cannot change state.'; end if;
  if new.deposit_intent_id is distinct from old.deposit_intent_id then
    if old.status not in ('proof_pending','expired_review')
      or new.status<>'verified' or new.authoritative_amount_minor is null
      or not exists (select 1 from app.onewin_verified_payment_openings opening
          where opening.deposit_intent_id=new.deposit_intent_id
            and opening.payment_session_id=new.id)
    then raise exception 'The 1win intent cannot rebind its payment session.'; end if;
  elsif new.authoritative_amount_minor is distinct from old.authoritative_amount_minor then
    raise exception 'The 1win payment amount cannot change independently.';
  end if;
  return new;
end;
$$;

create or replace function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(
  p_origin_inbound_event_id uuid
) returns table(state text,platform_code text,already_processed boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_scope record;
  v_receipt app.telegram_deposit_platform_mode_receipts%rowtype;
  v_capture app.onewin_user_id_capture_sessions%rowtype;
  v_event app.inbound_events%rowtype;
  v_mode app.telegram_deposit_platform_modes%rowtype;
  v_closed_duplicate_sessions integer := 0;
begin
  select * into v_scope from app.onewin_private_telegram_event_scope(p_origin_inbound_event_id);
  select receipt.* into v_receipt from app.telegram_deposit_platform_mode_receipts receipt
   where receipt.origin_inbound_event_id=p_origin_inbound_event_id for update;
  if v_receipt.origin_inbound_event_id is not null then
    if v_receipt.customer_identity_id<>v_scope.customer_identity_id
      or v_receipt.action_kind<>'kemerbet_select' then
      raise exception 'The Telegram platform choice conflicts with its receipt.';
    end if;
    state:=v_receipt.result_state;
    platform_code:=v_receipt.result_platform_code;
    already_processed:=true;
    return next;
    return;
  end if;
  if v_scope.processed_at is not null or exists (
    select 1 from app.inbound_event_consumptions consumption
     where consumption.origin_inbound_event_id=p_origin_inbound_event_id
  ) then
    raise exception 'The Telegram event already has another action.';
  end if;
  select event.* into v_event from app.inbound_events event
   where event.id=p_origin_inbound_event_id;
  if v_event.external_event_id !~ '^update:[0-9]{1,16}$' then
    raise exception 'The Telegram update ID is unavailable.';
  end if;
  select mode.* into v_mode from app.telegram_deposit_platform_modes mode
   where mode.customer_identity_id=v_scope.customer_identity_id for update;
  if v_mode.customer_identity_id is not null
    and v_mode.selected_update_id > pg_catalog.substring(v_event.external_event_id,8)::bigint then
    raise exception 'The Telegram platform choice is stale.';
  end if;
  -- A confirmed duplicate already consumed by the global one-use claim is not
  -- another payment. An explicit KemerBet choice may close only that session.
  update app.onewin_payment_sessions payment_session
     set status='cancelled',status_changed_at=pg_catalog.clock_timestamp(),
         updated_at=pg_catalog.clock_timestamp()
   where payment_session.customer_identity_id=v_scope.customer_identity_id
     and payment_session.status in ('proof_pending','expired_review')
     and app.onewin_duplicate_session_return_eligible(payment_session.id);
  get diagnostics v_closed_duplicate_sessions = row_count;
  if exists (select 1 from app.onewin_payment_sessions payment_session
    where payment_session.customer_identity_id=v_scope.customer_identity_id
      and payment_session.status in ('active','proof_pending','expired_review','correction_pending')) then
    state:='blocked_payment_session';
    platform_code:='onewin';
  else
    select capture.* into v_capture from app.onewin_user_id_capture_sessions capture
     where capture.customer_identity_id=v_scope.customer_identity_id
       and capture.state in ('awaiting_first','awaiting_confirmation') for update;
    if v_capture.id is not null and v_capture.purpose='correction' then
      state:='blocked_correction';
      platform_code:='onewin';
    else
      if v_capture.id is not null then
        update app.onewin_user_id_capture_sessions capture
           set state='cancelled',staged_user_id=null,staged_inbound_event_id=null
         where capture.id=v_capture.id;
        state:='cancelled';
      else
        state:=case when v_closed_duplicate_sessions > 0 then 'cancelled' else 'none' end;
      end if;
      platform_code:=app.set_telegram_deposit_platform_mode_for_event(
        p_origin_inbound_event_id,'kemerbet');
    end if;
  end if;
  insert into app.telegram_deposit_platform_mode_receipts(
    origin_inbound_event_id,customer_identity_id,action_kind,result_state,result_platform_code)
  values(p_origin_inbound_event_id,v_scope.customer_identity_id,
    'kemerbet_select',state,platform_code);
  already_processed:=false;
  return next;
end;
$$;
alter function app.onewin_duplicate_session_return_eligible(uuid) owner to postgres;
alter function app.guard_onewin_payment_session() owner to postgres;
alter function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid) owner to postgres;
revoke all on function app.onewin_duplicate_session_return_eligible(uuid)
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
revoke all on function app.guard_onewin_payment_session()
  from public,anon,authenticated,service_role;
revoke all on function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
grant execute on function app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)
  to fetanagent_player_actions_runtime;
commit;
