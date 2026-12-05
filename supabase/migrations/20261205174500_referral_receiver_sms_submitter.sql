-- A receiver-SMS deposit belongs to its Telegram submitter for referral purposes.
-- Its deposit intent belongs to the separate, possibly shared Player beneficiary.
-- This migration touches only referral evidence; it neither claims payments nor credits Players.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create or replace function app.capture_telegram_referral(p_inbound_event_id uuid,p_code text)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_invitee uuid; v_inviter uuid; v_existing uuid; v_enabled boolean;
begin
  v_invitee := app.referral_customer_for_inbound(p_inbound_event_id);
  if p_code is null or p_code !~ '^[0-9a-f]{32}$' then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral:'||v_invitee::text,20261202));
  select enabled into v_enabled from app.referral_settings where key = 'default' for share;
  if v_enabled is distinct from true then return false; end if;
  select attribution.inviter_customer_id into v_existing
    from app.referral_attributions attribution where attribution.invitee_customer_id = v_invitee;
  if v_existing is not null then
    return exists(select 1 from app.referral_codes code
      where code.code = p_code and code.customer_id = v_existing);
  end if;
  select code.customer_id into v_inviter from app.referral_codes code
    join app.customers inviter on inviter.id = code.customer_id and inviter.status = 'active'
    where code.code = p_code;
  if v_inviter is null or v_inviter = v_invitee then return false; end if;
  if exists (
      select 1 from app.deposit_intents intent
       where intent.customer_id = v_invitee
         and intent.receiver_sms_opening_id is null
         and intent.status = 'executed'
         and exists (select 1 from app.deposit_execution_attempts attempt
           where attempt.deposit_intent_id = intent.id
             and attempt.status = 'confirmed_executed'
             and attempt.exact_player_credit_match is true)
    ) or exists (
      select 1 from app.receiver_sms_deposit_candidates candidate
      join app.customer_identities identity
        on identity.id = candidate.origin_identity_id
       and identity.customer_id = candidate.submitting_customer_id
      join app.inbound_events inbound
        on inbound.id = candidate.origin_inbound_event_id
       and inbound.customer_identity_id = identity.id
      join app.receiver_sms_intent_openings opening on opening.candidate_id = candidate.id
      join app.deposit_intents intent
        on intent.id = opening.deposit_intent_id
       and intent.receiver_sms_opening_id = opening.id
       and intent.customer_id = candidate.beneficiary_customer_id
       and intent.player_account_id = candidate.player_account_id
      where candidate.submitting_customer_id = v_invitee
        and intent.status = 'executed'
        and exists (select 1 from app.deposit_execution_attempts attempt
          where attempt.deposit_intent_id = intent.id
            and attempt.status = 'confirmed_executed'
            and attempt.exact_player_credit_match is true)
    ) or exists (
      select 1 from app.owner_manual_payment_cases manual
      left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
      left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
      where manual.status = 'manually_credited'
        and coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id) = v_invitee
    ) then return false;
  end if;
  insert into app.referral_attributions(invitee_customer_id,inviter_customer_id,referral_code)
    values (v_invitee,v_inviter,p_code) on conflict (invitee_customer_id) do nothing;
  return found;
end;
$$;

create or replace function app.record_referral_first_deposit(
  p_customer_id uuid,p_source_kind text,p_source_id uuid,p_amount_minor bigint,p_completed_at timestamptz
) returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_inviter uuid; v_accepted_at timestamptz;
  v_settings app.referral_settings%rowtype; v_inserted boolean;
begin
  if p_customer_id is null or p_source_id is null or p_amount_minor is null
     or p_completed_at is null or p_source_kind not in ('automatic','owner_manual') then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral:'||p_customer_id::text,20261202));
  select attribution.inviter_customer_id,attribution.accepted_at into v_inviter,v_accepted_at
    from app.referral_attributions attribution
    where attribution.invitee_customer_id = p_customer_id;
  if v_inviter is null then return; end if;
  insert into app.referral_first_deposits(
    invitee_customer_id,source_kind,source_id,amount_minor,completed_at
  ) values (p_customer_id,p_source_kind,p_source_id,p_amount_minor,p_completed_at)
  on conflict (invitee_customer_id) do nothing;
  v_inserted := found;
  if not v_inserted then return; end if;
  -- A prior credit uses the first-deposit slot but can never earn a referral reward.
  if p_completed_at < v_accepted_at then return; end if;
  select * into v_settings from app.referral_settings where key = 'default' for share;
  if v_settings.key is null then raise exception 'Referral settings are unavailable.'; end if;
  if not v_settings.enabled or p_amount_minor < v_settings.minimum_first_deposit_minor then return; end if;
  insert into app.referral_rewards(invitee_customer_id,inviter_customer_id,amount_minor)
    values (p_customer_id,v_inviter,v_settings.reward_amount_minor);
end;
$$;

-- The five-argument recorder remains the private first-deposit ledger primitive.
-- Financial completion hooks use this source-bound wrapper so a previously credited
-- Player cannot earn another referral through a different Telegram identity.
create function app.record_referral_first_deposit_for_player(
  p_customer_id uuid,p_source_kind text,p_source_id uuid,p_amount_minor bigint,
  p_completed_at timestamptz,p_player_account_id uuid
) returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_valid_source boolean; v_prior_player_credit boolean;
begin
  if p_customer_id is null or p_source_id is null or p_amount_minor is null
     or p_completed_at is null or p_player_account_id is null
     or p_source_kind not in ('automatic','owner_manual') then return; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('referral:'||p_customer_id::text,20261202));
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('referral-player:'||p_player_account_id::text,20261205));
  if not exists (select 1 from app.referral_attributions
    where invitee_customer_id = p_customer_id) then return; end if;

  if p_source_kind = 'automatic' then
    select true into v_valid_source
      from app.deposit_intents intent
      join app.deposit_execution_attempts attempt
        on attempt.deposit_intent_id = intent.id
       and attempt.status = 'confirmed_executed'
       and attempt.exact_player_credit_match is true
     where intent.id = p_source_id
       and intent.player_account_id = p_player_account_id
       and intent.expected_amount_minor = p_amount_minor
       and intent.status = 'executed'
       and attempt.resolved_at = p_completed_at
       and (
         (intent.receiver_sms_opening_id is null and intent.customer_id = p_customer_id)
         or exists (
           select 1 from app.receiver_sms_intent_openings opening
           join app.receiver_sms_deposit_candidates candidate
             on candidate.id = opening.candidate_id
           join app.customer_identities identity
             on identity.id = candidate.origin_identity_id
            and identity.customer_id = candidate.submitting_customer_id
           join app.inbound_events inbound
             on inbound.id = candidate.origin_inbound_event_id
            and inbound.customer_identity_id = identity.id
          where opening.id = intent.receiver_sms_opening_id
            and opening.deposit_intent_id = intent.id
            and candidate.submitting_customer_id = p_customer_id
            and candidate.beneficiary_customer_id = intent.customer_id
            and candidate.player_account_id = intent.player_account_id
         )
       )
     limit 1;
  else
    select true into v_valid_source
      from app.owner_manual_payment_cases manual
      left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
      left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
     where manual.id = p_source_id
       and manual.status = 'manually_credited'
       and manual.amount_minor = p_amount_minor
       and manual.completed_at = p_completed_at
       and coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id) = p_customer_id
       and coalesce(candidate.player_account_id,legacy.player_account_id) = p_player_account_id;
  end if;
  if v_valid_source is distinct from true then return; end if;

  select exists (
    select 1 from app.deposit_intents prior_intent
    join app.deposit_execution_attempts prior_attempt
      on prior_attempt.deposit_intent_id = prior_intent.id
     and prior_attempt.status = 'confirmed_executed'
     and prior_attempt.exact_player_credit_match is true
    where prior_intent.player_account_id = p_player_account_id
      and prior_intent.status = 'executed'
      and prior_attempt.resolved_at is not null
      and (prior_attempt.resolved_at,'automatic'::text,prior_intent.id)
        < (p_completed_at,p_source_kind,p_source_id)
  ) or exists (
    select 1 from app.owner_manual_payment_cases prior_manual
    left join app.receiver_sms_deposit_candidates candidate on candidate.id = prior_manual.candidate_id
    left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = prior_manual.legacy_candidate_id
    where prior_manual.status = 'manually_credited'
      and prior_manual.completed_at is not null
      and coalesce(candidate.player_account_id,legacy.player_account_id) = p_player_account_id
      and (prior_manual.completed_at,'owner_manual'::text,prior_manual.id)
        < (p_completed_at,p_source_kind,p_source_id)
  ) into v_prior_player_credit;

  if v_prior_player_credit then
    insert into app.referral_first_deposits(
      invitee_customer_id,source_kind,source_id,amount_minor,completed_at
    ) values (p_customer_id,p_source_kind,p_source_id,p_amount_minor,p_completed_at)
    on conflict (invitee_customer_id) do nothing;
    return;
  end if;
  perform app.record_referral_first_deposit(
    p_customer_id,p_source_kind,p_source_id,p_amount_minor,p_completed_at);
end;
$$;
alter function app.record_referral_first_deposit_for_player(
  uuid,text,uuid,bigint,timestamptz,uuid) owner to postgres;
revoke all on function app.record_referral_first_deposit_for_player(
  uuid,text,uuid,bigint,timestamptz,uuid) from public;

create or replace function app.record_automatic_referral_deposit()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_intent app.deposit_intents%rowtype;
  v_attempt app.deposit_execution_attempts%rowtype;
  v_submitting_customer_id uuid;
begin
  if tg_table_name = 'deposit_intents' then
    if new.status <> 'executed' then return new; end if;
    select * into v_intent from app.deposit_intents where id = new.id;
  else
    if new.status <> 'confirmed_executed' or new.exact_player_credit_match is distinct from true then
      return new;
    end if;
    select * into v_intent from app.deposit_intents where id = new.deposit_intent_id;
  end if;
  if v_intent.status <> 'executed' then return new; end if;
  select * into v_attempt from app.deposit_execution_attempts attempt
    where attempt.deposit_intent_id = v_intent.id
      and attempt.status = 'confirmed_executed' and attempt.exact_player_credit_match is true
    order by attempt.resolved_at,attempt.id limit 1;
  if v_attempt.id is null then return new; end if;
  if v_intent.receiver_sms_opening_id is null then
    v_submitting_customer_id := v_intent.customer_id;
  else
    select candidate.submitting_customer_id into v_submitting_customer_id
      from app.receiver_sms_intent_openings opening
      join app.receiver_sms_deposit_candidates candidate on candidate.id = opening.candidate_id
      join app.customer_identities identity
        on identity.id = candidate.origin_identity_id
       and identity.customer_id = candidate.submitting_customer_id
      join app.inbound_events inbound
        on inbound.id = candidate.origin_inbound_event_id
       and inbound.customer_identity_id = identity.id
     where opening.id = v_intent.receiver_sms_opening_id
       and opening.deposit_intent_id = v_intent.id
       and candidate.beneficiary_customer_id = v_intent.customer_id
       and candidate.player_account_id = v_intent.player_account_id;
  end if;
  if v_submitting_customer_id is not null then
    perform app.record_referral_first_deposit_for_player(
      v_submitting_customer_id,'automatic',v_intent.id,
      v_intent.expected_amount_minor,v_attempt.resolved_at,v_intent.player_account_id);
  end if;
  return new;
end;
$$;

create or replace function app.record_owner_manual_referral_deposit()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_customer_id uuid; v_player_account_id uuid;
begin
  if new.status <> 'manually_credited' then return new; end if;
  select coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id),
         coalesce(candidate.player_account_id,legacy.player_account_id)
    into v_customer_id,v_player_account_id
    from app.owner_manual_payment_cases manual
    left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
    left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
    where manual.id = new.id;
  if v_customer_id is not null and v_player_account_id is not null then
    perform app.record_referral_first_deposit_for_player(
      v_customer_id,'owner_manual',new.id,new.amount_minor,new.completed_at,v_player_account_id);
  end if;
  return new;
end;
$$;

-- Repair only the first confirmed credit for each existing attribution. The current
-- untouched, enabled settings version is required so historical reward terms are known.
-- A credit before link acceptance consumes the first slot without earning a reward.
do $$
declare v_first record;
begin
  if not exists (select 1 from app.referral_settings
     where key = 'default' and enabled and version = 1 and reward_amount_minor = 1000) then
    return;
  end if;
  for v_first in
    with confirmed_credits as (
      select attribution.invitee_customer_id, 'automatic'::text as source_kind,
             intent.id as source_id, intent.expected_amount_minor as amount_minor,
             attempt.resolved_at as completed_at, intent.player_account_id
        from app.referral_attributions attribution
        join app.receiver_sms_deposit_candidates candidate
          on candidate.submitting_customer_id = attribution.invitee_customer_id
        join app.customer_identities identity
          on identity.id = candidate.origin_identity_id
         and identity.customer_id = candidate.submitting_customer_id
        join app.inbound_events inbound
          on inbound.id = candidate.origin_inbound_event_id
         and inbound.customer_identity_id = identity.id
        join app.receiver_sms_intent_openings opening on opening.candidate_id = candidate.id
        join app.deposit_intents intent
          on intent.id = opening.deposit_intent_id
         and intent.receiver_sms_opening_id = opening.id
         and intent.customer_id = candidate.beneficiary_customer_id
         and intent.player_account_id = candidate.player_account_id
        join app.deposit_execution_attempts attempt
          on attempt.deposit_intent_id = intent.id
         and attempt.status = 'confirmed_executed'
         and attempt.exact_player_credit_match is true
       where intent.status = 'executed' and attempt.resolved_at is not null
      union all
      select attribution.invitee_customer_id, 'automatic'::text,
             intent.id, intent.expected_amount_minor, attempt.resolved_at,
             intent.player_account_id
        from app.referral_attributions attribution
        join app.deposit_intents intent
          on intent.customer_id = attribution.invitee_customer_id
         and intent.receiver_sms_opening_id is null
        join app.deposit_execution_attempts attempt
          on attempt.deposit_intent_id = intent.id
         and attempt.status = 'confirmed_executed'
         and attempt.exact_player_credit_match is true
       where intent.status = 'executed' and attempt.resolved_at is not null
      union all
      select attribution.invitee_customer_id, 'owner_manual'::text,
             manual.id, manual.amount_minor, manual.completed_at,
             coalesce(candidate.player_account_id,legacy.player_account_id)
        from app.referral_attributions attribution
        join app.owner_manual_payment_cases manual on manual.status = 'manually_credited'
        left join app.receiver_sms_deposit_candidates candidate on candidate.id = manual.candidate_id
        left join app.routine_telebirr_untrusted_proof_requests legacy on legacy.id = manual.legacy_candidate_id
       where coalesce(candidate.submitting_customer_id,legacy.submitting_customer_id)
             = attribution.invitee_customer_id
         and manual.completed_at is not null
    ), first_credit as (
      select distinct on (invitee_customer_id)
             invitee_customer_id,source_kind,source_id,amount_minor,completed_at,
             player_account_id
        from confirmed_credits
       order by invitee_customer_id,completed_at,source_kind,source_id
    )
    select first_credit.* from first_credit
    where not exists (select 1 from app.referral_first_deposits recorded
      where recorded.invitee_customer_id = first_credit.invitee_customer_id)
  loop
    perform app.record_referral_first_deposit_for_player(
      v_first.invitee_customer_id,v_first.source_kind,v_first.source_id,
      v_first.amount_minor,v_first.completed_at,v_first.player_account_id);
  end loop;
end;
$$;
commit;
