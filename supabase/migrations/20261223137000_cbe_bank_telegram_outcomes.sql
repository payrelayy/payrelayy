-- Reuse the existing bot delivery lease for terminal bank outcomes. The bank
-- candidate is a separate source; the message is never payment evidence.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;
alter table app.telegram_deposit_outcome_deliveries
  add column bank_candidate_id uuid references app.cbe_bank_deposit_candidates(id)
    on delete restrict;
alter table app.telegram_deposit_outcome_deliveries
  alter column candidate_id drop not null;
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_one_candidate_source_check
    check ((candidate_id is null) <> (bank_candidate_id is null));
alter table app.telegram_deposit_outcome_deliveries
  add constraint telegram_outcome_bank_candidate_stage_key
    unique(bank_candidate_id,notification_stage);

do $extend_bank_telegram_outcomes$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.claim_telegram_deposit_outcome_notification()'::pg_catalog.regprocedure);
  v_anchor text := '  -- Never start a stale waiting send after the intent left the queue.';
  v_insert text := $insert$
  -- The submitting Telegram identity receives one final bank outcome. A held
  -- lookup is inconclusive until the payment window plus the existing margin.
  insert into app.telegram_deposit_outcome_deliveries (
    bank_candidate_id, notification_stage, private_chat_id, reference_masked,
    outcome_code, amount_minor, next_attempt_at, created_at, updated_at
  )
  select candidate.id, 'final', telegram_identity.private_chat_id,
    candidate.reference_masked,
    case when intent.status = 'executed' then 'credited'
      when intent.status = 'rejected' then 'rejected'
      when intent.status in ('expired','cancelled') then 'not_credited'
      else 'not_verified' end,
    case when intent.status = 'executed' then intent.expected_amount_minor
      else null end,
    v_now,v_now,v_now
  from app.cbe_bank_deposit_candidates candidate
  join app.telegram_identities telegram_identity
    on telegram_identity.customer_identity_id = candidate.origin_identity_id
    and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
  join app.inbound_events inbound_event
    on inbound_event.id = candidate.origin_inbound_event_id
    and inbound_event.customer_identity_id = candidate.origin_identity_id
    and inbound_event.channel = 'telegram'
  join app.cbe_bank_lookup_jobs lookup on lookup.candidate_id = candidate.id
  left join app.cbe_bank_settlement_lineages lineage
    on lineage.candidate_id = candidate.id
  left join app.deposit_intents intent on intent.id = lineage.deposit_intent_id
  where candidate.submitted_at >= (select control.cutover_at
      from app.cbe_bank_route_control control where control.singleton)
    and candidate.submitted_at >= v_now - interval '7 days'
    and (intent.status in ('executed','rejected','expired','cancelled')
      or (lineage.candidate_id is null and lookup.status = 'held_review'
        and candidate.submitted_at <= v_now - interval '70 minutes'))
    and not exists (select 1 from app.telegram_deposit_outcome_deliveries existing
      where existing.bank_candidate_id = candidate.id
        and existing.notification_stage = 'final')
  order by candidate.submitted_at,candidate.id
  limit 100
  on conflict (bank_candidate_id,notification_stage) do nothing;

$insert$;
begin
  if pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_anchor,''))
      <> pg_catalog.length(v_anchor) then
    raise exception 'The Telegram outcome claim changed.';
  end if;
  execute pg_catalog.replace(v_definition,v_anchor,v_insert || v_anchor);
end;
$extend_bank_telegram_outcomes$;
commit;
