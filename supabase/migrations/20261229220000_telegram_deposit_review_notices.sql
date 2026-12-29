-- A verified payment can require Owner review because it is old, paused,
-- bound to a previous receiver, or stopped before or during credit execution.
-- Give the submitting Telegram user one interim update without changing a
-- payment claim, an execution fence, or an Owner decision.
-- Deploy the bot's review_needed/review_correction presenter before this SQL.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_stage_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_stage_check check (notification_stage in (
    'checking','waiting','old_pending','final','manual_final',
    'manual_correction','cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
    'cbe_bank_support_unavailable','review_notice','review_correction'));
alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_code_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_code_check check (outcome_code in (
    'checking','verified_waiting','credited','rejected','not_credited',
    'not_verified','already_used','wrong_receiver','invalid_reference',
    'manual_review','unrelated_receipt','held_review','older_pending',
    'old_rejected','cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
    'cbe_bank_support_unavailable','review_needed','review_correction'));
alter table app.telegram_deposit_outcome_deliveries
  drop constraint telegram_outcome_stage_code_check;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_stage_code_check check (
    (notification_stage='checking' and outcome_code='checking')
    or (notification_stage='waiting' and outcome_code='verified_waiting')
    or (notification_stage='old_pending' and outcome_code='older_pending')
    or (notification_stage='manual_final' and outcome_code in ('credited','rejected'))
    or (notification_stage='manual_correction' and outcome_code='credited')
    or (notification_stage='review_notice' and outcome_code='review_needed')
    or (notification_stage='review_correction' and outcome_code='review_correction')
    or (notification_stage in ('cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable') and outcome_code=notification_stage)
    or (notification_stage='final' and outcome_code not in (
      'checking','verified_waiting','older_pending','review_needed',
      'review_correction','cbe_bank_pdf_alternate','cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable'))
  );

create index receiver_sms_older_review_notice_scan_idx
  on app.receiver_sms_payment_matches(candidate_id,payment_event_id)
  where disposition='older_review';
create index cbe_bank_held_review_notice_scan_idx
  on app.cbe_bank_lookup_jobs(candidate_id)
  where status='held_review' and last_reason in
    ('payment_stale','owner_pause','old_receiver','settlement_failed');

-- Every arm is based on a bank-hosted receipt, a signed paired-phone payment
-- event, or an already fenced execution attempt. Customer proof alone never
-- becomes a notification or evidence of payment. The original Telegram
-- identity receives the notice, even if the Player account has another owner.
create function app.telegram_deposit_review_notice_eligible()
returns table (
  candidate_id uuid, bank_candidate_id uuid, private_chat_id bigint,
  reference_masked text, notification_stage text, outcome_code text
)
language sql stable security definer set search_path = '' as $$
  with open_execution_reviews as (
    select intent.id as deposit_intent_id
    from app.deposit_review_cases review
    join app.deposit_intents intent on intent.id=review.deposit_intent_id
    join app.deposit_payment_claims payment_claim
      on payment_claim.deposit_intent_id=intent.id
    join app.provider_payment_evidence evidence
      on evidence.id=payment_claim.provider_payment_evidence_id
      and evidence.payment_provider_id=intent.payment_provider_id
      and evidence.provider_final_status='completed'
      and evidence.currency_code='ETB'
      and evidence.amount_minor=intent.expected_amount_minor
      and evidence.evidence_source in ('receiver_sms','provider_receipt_lookup')
    join app.receiver_accounts receiver
      on receiver.id=evidence.matched_receiver_account_id
      and receiver.provider_id=evidence.payment_provider_id
      and receiver.version=evidence.matched_receiver_account_version
    where review.review_kind='execution' and review.status in ('open','assigned')
      and intent.status='execution_review'
      and review.reason_code not in ('owner_attested_manual_credit',
        'owner_attested_outside_credit_before_action')
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=evidence.payment_provider_id
          and owner_case.reference_fingerprint=evidence.canonical_reference_fingerprint
          and owner_case.status='manually_credited')
      and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=evidence.payment_provider_id
          and credit.reference_fingerprint=evidence.canonical_reference_fingerprint)
  ), eligible as (
    -- Current TeleBirr and CBE Birr: signed incoming SMS, with a durable
    -- older/held match or a recorded pause/preflight hold.
    select candidate.id as candidate_id, null::uuid as bank_candidate_id,
      telegram.private_chat_id, candidate.reference_masked
    from app.receiver_sms_payment_matches matched
    join app.receiver_sms_deposit_candidates candidate
      on candidate.id=matched.candidate_id
    join app.receiver_sms_payment_events sms
      on sms.id=matched.payment_event_id
      and sms.provider_code=candidate.provider_code
      and sms.reference_fingerprint=candidate.reference_fingerprint
    join app.receiver_accounts receiver
      on receiver.id=sms.receiver_account_id
      and receiver.provider_id=candidate.payment_provider_id
      and receiver.version=sms.receiver_account_version
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    where sms.amount_minor between 2500 and 2500000
      and sms.occurred_at<=pg_catalog.statement_timestamp()
      and sms.occurred_at<=candidate.submitted_at + interval '5 minutes'
      and (matched.disposition in ('older_review','held_review')
        or candidate.owner_receiver_review_hold
        or exists (select 1 from app.receiver_sms_settlement_holds held
          where held.candidate_id=candidate.id)
        or app.owner_payment_has_pause_history(candidate.provider_code,
          candidate.submitted_at,sms.occurred_at))
      and not exists (select 1 from app.receiver_sms_payment_conflicts conflict
        where conflict.existing_event_id=sms.id)
      and not exists (select 1 from app.receiver_sms_owner_decisions decision
        where decision.candidate_id=candidate.id)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=candidate.payment_provider_id
          and owner_case.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.receiver_sms_intent_openings opening
        where opening.candidate_id=candidate.id)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.receiver_sms_deposit_candidates earlier
        where earlier.provider_code=candidate.provider_code
          and earlier.reference_fingerprint=candidate.reference_fingerprint
          and (earlier.submitted_at,earlier.id)<(candidate.submitted_at,candidate.id))

    union all

    -- Older TeleBirr phone path, retained for unresolved historical cases.
    select candidate.id, null::uuid, telegram.private_chat_id,
      candidate.candidate_reference_masked
    from app.routine_telebirr_old_payment_observations observation
    join app.routine_telebirr_untrusted_proof_requests candidate
      on candidate.id=observation.candidate_id
      and candidate.origin_channel='telegram' and candidate.intake_mode='paid'
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_request_key
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    where observation.amount_minor between 2500 and 2500000
      and observation.occurred_at < candidate.submitted_at - interval '1 hour'
      and not exists (select 1 from app.routine_telebirr_old_payment_decisions decision
        where decision.candidate_id=candidate.id)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=observation.payment_provider_id
          and owner_case.reference_fingerprint=observation.reference_fingerprint)
      and not exists (select 1 from app.routine_telebirr_fast_results result
        where result.candidate_id=candidate.id)
      and not exists (select 1 from app.routine_telebirr_paid_intent_openings opening
        where opening.payment_provider_id=observation.payment_provider_id
          and opening.reference_fingerprint=observation.reference_fingerprint)
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=observation.payment_provider_id
          and evidence.canonical_reference_fingerprint=observation.reference_fingerprint)

    union all

    -- Only a verified receipt held for age, pause, a known previous receiver,
    -- or settlement failure qualifies. A prior observation does not make a
    -- later source/policy/unreadable failure safe to label verified.
    select null::uuid, candidate.id, telegram.private_chat_id,
      candidate.reference_masked
    from app.cbe_bank_deposit_candidates candidate
    join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id=candidate.id
      and lookup.status='held_review'
      and lookup.last_reason in ('payment_stale','owner_pause',
        'old_receiver','settlement_failed')
    join app.cbe_bank_review_holds hold on hold.candidate_id=candidate.id
      and hold.reason_code=lookup.last_reason
    join app.cbe_bank_receipt_observations observation
      on observation.candidate_id=candidate.id
      and observation.reference_fingerprint=candidate.reference_fingerprint
    join app.receiver_accounts receiver
      on receiver.id=observation.receiver_account_id
      and receiver.provider_id=candidate.payment_provider_id
      and receiver.version=observation.receiver_account_version
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    where observation.amount_minor between 2500 and 2500000
      and observation.currency_code='ETB'
      and observation.occurred_at<=pg_catalog.statement_timestamp()
      and observation.occurred_at<=candidate.submitted_at + interval '5 minutes'
      and (lookup.last_reason<>'payment_stale'
        or (observation.receiver_account_id=candidate.receiver_account_id
          and observation.receiver_account_version=candidate.receiver_account_version
          and (observation.occurred_at < candidate.submitted_at - interval '1 hour'
            or observation.retrieved_at >= observation.occurred_at + interval '1 hour')))
      and (lookup.last_reason<>'owner_pause'
        or app.owner_payment_has_pause_history('cbe_bank',
          candidate.submitted_at,observation.occurred_at))
      and (lookup.last_reason<>'settlement_failed'
        or (observation.receiver_account_id=candidate.receiver_account_id
          and observation.receiver_account_version=candidate.receiver_account_version))
      and (lookup.last_reason<>'old_receiver'
        or (observation.receiver_account_id<>candidate.receiver_account_id
          or observation.receiver_account_version<>candidate.receiver_account_version
          or receiver.status<>'active' or receiver.retired_at is not null))
      and not exists (select 1 from app.cbe_bank_settlement_lineages lineage
        where lineage.candidate_id=candidate.id)
      and not exists (select 1 from app.cbe_bank_deposit_candidates earlier
        where earlier.payment_provider_id=candidate.payment_provider_id
          and earlier.reference_fingerprint=candidate.reference_fingerprint
          and (earlier.recorded_at,earlier.id)<(candidate.recorded_at,candidate.id))
      and not exists (select 1 from app.provider_payment_evidence evidence
        where evidence.payment_provider_id=candidate.payment_provider_id
          and evidence.canonical_reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
        where resolution.payment_provider_id=candidate.payment_provider_id
          and resolution.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
        where resolution.payment_provider_id=candidate.payment_provider_id
          and resolution.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_cbe_bank_manual_credits credit
        where credit.payment_provider_id=candidate.payment_provider_id
          and credit.reference_fingerprint=candidate.reference_fingerprint)
      and not exists (select 1 from app.owner_manual_payment_cases owner_case
        where owner_case.payment_provider_id=candidate.payment_provider_id
          and owner_case.reference_fingerprint=candidate.reference_fingerprint)

    union all

    -- Execution review is durable and the payment has a one-use claim bound
    -- to authoritative source evidence. Include both fenced uncertainty and
    -- stopped or failed pre-action cases. An unverified proof never qualifies.
    select candidate.id, null::uuid, telegram.private_chat_id,
      candidate.reference_masked
    from open_execution_reviews review
    join app.receiver_sms_intent_openings opening
      on opening.deposit_intent_id=review.deposit_intent_id
    join app.receiver_sms_deposit_candidates candidate
      on candidate.id=opening.candidate_id
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    union all

    select candidate.id, null::uuid, telegram.private_chat_id,
      candidate.candidate_reference_masked
    from open_execution_reviews review
    join app.routine_telebirr_paid_intent_openings opening
      on opening.deposit_intent_id=review.deposit_intent_id
    join app.routine_telebirr_untrusted_proof_requests candidate
      on candidate.id=opening.candidate_id
      and candidate.origin_channel='telegram' and candidate.intake_mode='paid'
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_request_key
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
    union all

    select null::uuid, candidate.id, telegram.private_chat_id,
      candidate.reference_masked
    from open_execution_reviews review
    join app.cbe_bank_settlement_lineages lineage
      on lineage.deposit_intent_id=review.deposit_intent_id
    join app.cbe_bank_deposit_candidates candidate
      on candidate.id=lineage.candidate_id
    join app.telegram_identities telegram
      on telegram.customer_identity_id=candidate.origin_identity_id
      and telegram.private_chat_id=telegram.telegram_user_id
    join app.inbound_events inbound_event
      on inbound_event.id=candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id=candidate.origin_identity_id
      and inbound_event.channel='telegram'
  ), cases as (
    select distinct eligible.candidate_id,eligible.bank_candidate_id,
      eligible.private_chat_id,eligible.reference_masked,
      case when exists (
        select 1 from app.telegram_deposit_outcome_deliveries prior
        where ((eligible.candidate_id is not null
            and prior.candidate_id=eligible.candidate_id)
          or (eligible.bank_candidate_id is not null
            and prior.bank_candidate_id=eligible.bank_candidate_id))
          and ((prior.notification_stage='final'
            and prior.outcome_code='not_verified' and prior.status='sent')
            or prior.notification_stage='review_correction'))
        then 'review_correction'::text else 'review_notice'::text end
        as notification_stage
    from eligible
    where not exists (
      select 1 from app.telegram_deposit_outcome_deliveries terminal
      where ((eligible.candidate_id is not null
          and terminal.candidate_id=eligible.candidate_id)
        or (eligible.bank_candidate_id is not null
          and terminal.bank_candidate_id=eligible.bank_candidate_id))
        and terminal.notification_stage in ('final','manual_final','manual_correction')
        and terminal.status in ('pending','leased','sent')
        and terminal.outcome_code in ('credited','rejected','not_credited',
          'old_rejected','wrong_receiver','invalid_reference','already_used')
    )
  )
  select cases.candidate_id,cases.bank_candidate_id,cases.private_chat_id,
    cases.reference_masked,cases.notification_stage,
    case when cases.notification_stage='review_correction'
      then 'review_correction'::text else 'review_needed'::text end
  from cases;
$$;
alter function app.telegram_deposit_review_notice_eligible() owner to postgres;
revoke all on function app.telegram_deposit_review_notice_eligible()
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.materialize_telegram_deposit_review_notices()
returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime') then
    raise exception using errcode='42501',
      message='Telegram deposit review delivery is unavailable.';
  end if;
  insert into app.telegram_deposit_outcome_deliveries
    (candidate_id,bank_candidate_id,notification_stage,private_chat_id,
      reference_masked,outcome_code,amount_minor)
  select eligible.candidate_id,eligible.bank_candidate_id,
    eligible.notification_stage,eligible.private_chat_id,
    eligible.reference_masked,eligible.outcome_code,null::bigint
  from app.telegram_deposit_review_notice_eligible() eligible
  where not exists (select 1 from app.telegram_deposit_outcome_deliveries prior
    where prior.notification_stage=eligible.notification_stage
      and prior.candidate_id is not distinct from eligible.candidate_id
      and prior.bank_candidate_id is not distinct from eligible.bank_candidate_id)
  order by eligible.bank_candidate_id,eligible.candidate_id
  limit 100
  on conflict do nothing;
end;
$$;
alter function app.materialize_telegram_deposit_review_notices() owner to postgres;
revoke all on function app.materialize_telegram_deposit_review_notices()
  from public,anon,authenticated,service_role,
    fetanagent_player_actions,fetanagent_player_actions_runtime;

do $review_delivery_claim$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_old text;
  v_new text;
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null then
    raise exception 'The reviewed Telegram notification claim is unavailable.';
  end if;
  -- The 70-minute fallback must never label any eligible verified Bank hold
  -- not_verified. A later Owner decision still uses the existing final stage.
  v_old:=$anchor$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and lookup.last_reason = 'owner_pause')$anchor$;
  v_new:=v_old || E'\n' ||
    $replacement$    and not (lineage.candidate_id is null and lookup.status = 'held_review'
      and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
        where eligible.bank_candidate_id=candidate.id))$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The CBE Bank held-review final notification changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);

  -- The legacy TeleBirr old-observation path also has a generic +70-minute
  -- no-opening fallback. An authoritative signed old observation must stay
  -- open for its Owner decision instead of receiving not_verified.
  v_old:='     and candidate.submitted_at >= v_cutover' || E'\n' ||
    '     and candidate.submitted_at >= v_now - interval ''7 days''';
  v_new:=v_old || E'\n' ||
    $replacement$     and not (opening.candidate_id is null and exists (
       select 1 from app.routine_telebirr_old_payment_observations old_payment
       where old_payment.candidate_id=candidate.id))$replacement$;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The legacy TeleBirr final notification changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);

  -- The stage key is the durable once-only marker. Keep it past the usual
  -- seven-day final-outcome retention while its Owner case can remain open.
  v_old:='where expired.created_at < v_now - interval ''7 days''';
  v_new:=v_old || E'\n' ||
    '        and expired.notification_stage not in (''review_notice'',''review_correction'')';
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The Telegram review-notice retention changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_old,v_new);

  v_old:='  update app.telegram_deposit_outcome_deliveries delivery'
    || E'\n' || '     set status = ''unavailable'', lease_token = null,'
    || E'\n' || '         lease_expires_at = null, updated_at = v_now'
    || E'\n' || '   where delivery.status = ''leased'' and delivery.attempts >= 10';
  v_new:=$replacement$  -- Cancel an old queued bank fallback before it can be sent. An active
  -- lease may already be in Telegram's transport, but its database token is
  -- invalidated and it cannot be claimed again.
  update app.telegram_deposit_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.bank_candidate_id is not null
     and delivery.notification_stage='final'
     and delivery.outcome_code='not_verified'
     and delivery.status in ('pending','leased')
     and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
       where eligible.bank_candidate_id=delivery.bank_candidate_id);

  update app.telegram_deposit_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.candidate_id is not null
     and delivery.notification_stage='final'
     and delivery.outcome_code='not_verified'
     and delivery.status in ('pending','leased')
     and exists (select 1 from app.routine_telebirr_old_payment_observations old_payment
       where old_payment.candidate_id=delivery.candidate_id)
     and not exists (select 1 from app.routine_telebirr_paid_intent_openings opening
       where opening.candidate_id=delivery.candidate_id)
     and not exists (select 1 from app.routine_telebirr_old_payment_decisions decision
       where decision.candidate_id=delivery.candidate_id)
     and not exists (select 1 from app.owner_manual_payment_cases owner_case
       where owner_case.legacy_candidate_id=delivery.candidate_id);

  perform app.materialize_telegram_deposit_review_notices();

  -- A final decision wins over an unsent interim notice. Recheck after
  -- materialization, immediately before choosing a Telegram lease.
  update app.telegram_deposit_outcome_deliveries delivery
     set status='unavailable',lease_token=null,lease_expires_at=null,
         updated_at=v_now
   where delivery.notification_stage in ('review_notice','review_correction')
     and delivery.status in ('pending','leased')
     and not exists (select 1
       from app.telegram_deposit_review_notice_eligible() eligible
       where eligible.candidate_id is not distinct from delivery.candidate_id
         and eligible.bank_candidate_id is not distinct from delivery.bank_candidate_id
         and eligible.notification_stage=delivery.notification_stage);

$replacement$ || v_old;
  if pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
    <>pg_catalog.length(v_old) then
    raise exception 'The Telegram notification lease changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$review_delivery_claim$;

-- Cancel already queued false-negative Bank messages in the same release
-- transaction. Sent records remain immutable audit history; an unresolved
-- verified hold qualifies for the separate correction notice.
update app.telegram_deposit_outcome_deliveries delivery
  set status='unavailable',lease_token=null,lease_expires_at=null,
    updated_at=pg_catalog.clock_timestamp()
  where delivery.bank_candidate_id is not null
    and delivery.notification_stage='final'
    and delivery.outcome_code='not_verified'
    and delivery.status in ('pending','leased')
    and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
      where eligible.bank_candidate_id=delivery.bank_candidate_id);

update app.telegram_deposit_outcome_deliveries delivery
  set status='unavailable',lease_token=null,lease_expires_at=null,
    updated_at=pg_catalog.clock_timestamp()
  where delivery.candidate_id is not null
    and delivery.notification_stage='final'
    and delivery.outcome_code='not_verified'
    and delivery.status in ('pending','leased')
    and exists (select 1 from app.routine_telebirr_old_payment_observations old_payment
      where old_payment.candidate_id=delivery.candidate_id)
    and not exists (select 1 from app.routine_telebirr_paid_intent_openings opening
      where opening.candidate_id=delivery.candidate_id)
    and not exists (select 1 from app.routine_telebirr_old_payment_decisions decision
      where decision.candidate_id=delivery.candidate_id)
    and not exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.legacy_candidate_id=delivery.candidate_id);

do $patch_bank_owner_stale_visibility$
declare
  v_source text:=pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_status text:=$anchor$        when facts.intent_status in ('rejected','expired','cancelled')
          or (facts.notification_status = 'sent' and$anchor$;
  v_detail text:=$anchor$        when facts.notification_status = 'sent'
          and facts.notification_outcome = 'not_verified'$anchor$;
begin
  if session_user<>'postgres' or current_user<>'postgres' or v_source is null
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_status,''))
      <>pg_catalog.length(v_status)
    or pg_catalog.length(v_source)-pg_catalog.length(pg_catalog.replace(v_source,v_detail,''))
      <>pg_catalog.length(v_detail) then
    raise exception 'The CBE Bank Owner review presentation changed.';
  end if;
  v_source:=pg_catalog.replace(v_source,v_status,
    $replacement$        when facts.lookup_status='held_review'
          and facts.stale_owner_decision is null
          and facts.owner_decision is null and facts.intent_status is null
          and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
            where eligible.bank_candidate_id=facts.candidate_id)
          then 'pending'
$replacement$ || v_status);
  v_source:=pg_catalog.replace(v_source,v_detail,
    $replacement$        when facts.lookup_status='held_review'
          and facts.stale_owner_decision is null
          and facts.owner_decision is null and facts.intent_status is null
          and exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
            where eligible.bank_candidate_id=facts.candidate_id)
          then 'Owner review: verified payment'
$replacement$ || v_detail);
  execute v_source;
end;
$patch_bank_owner_stale_visibility$;

-- Materialize a bounded first page now; later bot polls drain any larger
-- backfill. The eligibility query is repeated at claim time, so a case closed
-- during the release cannot receive a new review notice.
select app.materialize_telegram_deposit_review_notices();

comment on function app.telegram_deposit_review_notice_eligible() is
  'Read-only open-case test for receipt/SMS verified holds and evidence-backed execution review; original Telegram identity only.';
comment on function app.materialize_telegram_deposit_review_notices() is
  'Idempotent one-time interim Telegram review materializer. No payment claim, execution retry, or Owner decision.';
comment on table app.telegram_deposit_outcome_deliveries is
  'Masked Telegram outcome queue. Ordinary rows expire after seven days; review stages persist as once-only markers until explicit archival policy.';
commit;
