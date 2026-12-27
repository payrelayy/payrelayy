-- A terminal source-unavailable lookup has no bank evidence or execution job.
-- Owner may resolve it only after independently checking bank history. This
-- reservation never creates provider evidence, a payment claim, or an
-- automatic KemerBet credit.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.owner_cbe_bank_unavailable_resolutions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  request_id uuid not null unique,
  candidate_id uuid not null unique references app.cbe_bank_deposit_candidates(id) on delete restrict,
  payment_provider_id uuid not null references app.payment_providers(id) on delete restrict,
  reference_fingerprint text not null check (reference_fingerprint ~ '^[0-9a-f]{64}$'),
  decision text not null check (decision in ('approve','reject')),
  amount_minor bigint check (amount_minor between 2500 and 2500000),
  receiver_account_id uuid references app.receiver_accounts(id) on delete restrict,
  decided_by_admin_id uuid not null references app.admin_users(id) on delete restrict,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique(payment_provider_id,reference_fingerprint),
  check ((decision = 'approve' and amount_minor is not null and receiver_account_id is not null)
    or (decision = 'reject' and amount_minor is null and receiver_account_id is null))
);
create trigger owner_cbe_bank_unavailable_resolutions_immutable
before update or delete on app.owner_cbe_bank_unavailable_resolutions
for each row execute function app.reject_provider_payment_evidence_mutation();
alter table app.owner_cbe_bank_unavailable_resolutions owner to postgres;
alter table app.owner_cbe_bank_unavailable_resolutions enable row level security;
alter table app.owner_cbe_bank_unavailable_resolutions force row level security;
revoke all on app.owner_cbe_bank_unavailable_resolutions
  from public, anon, authenticated, service_role,
    fetanagent_owner_control, fetanagent_owner_control_runtime;

create function app.resolve_owner_cbe_bank_unavailable_payment(
  p_actor_auth_user_id uuid, p_candidate_id uuid, p_request_id uuid,
  p_decision text, p_amount_minor bigint, p_receiver_account_id uuid,
  p_bank_history_confirmed boolean, p_confirmed boolean
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp as $function$
declare
  v_actor_id uuid;
  v_candidate app.cbe_bank_deposit_candidates%rowtype;
  v_job app.cbe_bank_lookup_jobs%rowtype;
  v_existing app.owner_cbe_bank_unavailable_resolutions%rowtype;
  v_record app.owner_cbe_bank_unavailable_resolutions%rowtype;
  v_delivery app.telegram_deposit_outcome_deliveries%rowtype;
  v_new_delivery_id uuid;
  v_outcome text;
  v_amount bigint;
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_candidate_id is null or p_request_id is null
    or p_decision not in ('approve','reject') or p_decision is null
    or p_confirmed is distinct from true
    or (p_decision = 'approve' and
      (p_bank_history_confirmed is distinct from true
        or p_amount_minor is null or p_amount_minor not between 2500 and 2500000
        or p_receiver_account_id is null))
    or (p_decision = 'reject' and
      (p_amount_minor is not null or p_receiver_account_id is not null
        or p_bank_history_confirmed is distinct from true)) then
    raise exception using errcode = '42501', message = 'The Owner decision is unavailable.';
  end if;
  select owner_user.id into v_actor_id from app.admin_users owner_user
    where owner_user.auth_user_id = p_actor_auth_user_id
      and owner_user.role = 'owner' and owner_user.status = 'active' for share;
  if v_actor_id is null then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;

  -- Use the same global, lookup, intake, and evidence lock order as settlement.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'fetanagent:routine-telebirr-processing',20261004));
  select * into v_candidate from app.cbe_bank_deposit_candidates candidate
    where candidate.id = p_candidate_id for share;
  if v_candidate.id is null then raise exception 'The submission is unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint,20261223));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank_reference:' || v_candidate.reference_fingerprint,0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'cbe_bank:' || v_candidate.reference_fingerprint,20261021));

  select * into v_existing from app.owner_cbe_bank_unavailable_resolutions resolution
    where resolution.request_id = p_request_id for share;
  if v_existing.id is not null then
    if v_existing.candidate_id <> p_candidate_id or v_existing.decision <> p_decision
      or v_existing.decided_by_admin_id <> v_actor_id
      or v_existing.amount_minor is distinct from p_amount_minor
      or v_existing.receiver_account_id is distinct from p_receiver_account_id then
      raise exception 'The Owner decision replay conflicts.';
    end if;
    return pg_catalog.jsonb_build_object('resolutionId',v_existing.id,
      'status',v_existing.decision,'alreadyRecorded',true);
  end if;
  select * into v_job from app.cbe_bank_lookup_jobs job
    where job.candidate_id = p_candidate_id for update;
  if v_job.candidate_id is null
    or not exists (select 1 from app.payment_providers provider
      where provider.id = v_candidate.payment_provider_id and provider.code = 'cbe_bank')
    or not ((v_job.status = 'held_review' and v_job.last_reason = 'source_unavailable'
        and exists (select 1 from app.cbe_bank_review_holds hold
          where hold.candidate_id = p_candidate_id and hold.reason_code = 'source_unavailable'))
      or (v_job.status = 'retry_wait' and v_job.last_reason = 'unavailable'
        and v_job.lease_token is null and v_job.lease_expires_at is null
        and not exists (select 1 from app.cbe_bank_review_holds hold
          where hold.candidate_id = p_candidate_id)))
    or (p_decision = 'approve' and not exists (
      select 1 from app.receiver_accounts receiver
      where receiver.id = p_receiver_account_id
        and receiver.id = v_candidate.receiver_account_id
        and receiver.provider_id = v_candidate.payment_provider_id))
    or exists (select 1 from app.cbe_bank_deposit_candidates earlier
      where earlier.payment_provider_id = v_candidate.payment_provider_id
        and earlier.reference_fingerprint = v_candidate.reference_fingerprint
        and (earlier.recorded_at,earlier.id) < (v_candidate.recorded_at,v_candidate.id))
    or exists (select 1 from app.cbe_bank_receipt_observations observation
      join app.cbe_bank_deposit_candidates candidate
        on candidate.id = observation.candidate_id
      where candidate.payment_provider_id = v_candidate.payment_provider_id
        and candidate.reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.cbe_bank_settlement_lineages lineage
      where lineage.candidate_id = p_candidate_id)
    or exists (select 1 from app.provider_payment_evidence evidence
      where evidence.payment_provider_id = v_candidate.payment_provider_id
        and evidence.canonical_reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit
      where manual_credit.payment_provider_id = v_candidate.payment_provider_id
        and manual_credit.reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_stale_resolutions resolution
      where resolution.payment_provider_id = v_candidate.payment_provider_id
        and resolution.reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_submitted_resolutions resolution
      where resolution.payment_provider_id = v_candidate.payment_provider_id
        and resolution.reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_manual_payment_cases owner_case
      where owner_case.payment_provider_id = v_candidate.payment_provider_id
        and owner_case.reference_fingerprint = v_candidate.reference_fingerprint)
    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution
      where resolution.payment_provider_id = v_candidate.payment_provider_id
        and resolution.reference_fingerprint = v_candidate.reference_fingerprint) then
    raise exception 'The source-unavailable payment is not ready for Owner resolution.';
  end if;

  if v_job.status = 'retry_wait' then
    insert into app.cbe_bank_review_holds(candidate_id,reason_code)
      values(p_candidate_id,'source_unavailable');
    update app.cbe_bank_lookup_jobs job
      set status='held_review',last_reason='source_unavailable',
        updated_at=pg_catalog.clock_timestamp()
      where job.candidate_id=p_candidate_id and job.status='retry_wait'
        and job.last_reason='unavailable';
    if not found then raise exception 'The CBE receipt lookup changed.'; end if;
  end if;

  v_outcome := case when p_decision = 'approve' then 'credited' else 'rejected' end;
  v_amount := case when p_decision = 'approve' then p_amount_minor else null end;
  insert into app.telegram_deposit_outcome_deliveries (
    bank_candidate_id,notification_stage,private_chat_id,reference_masked,
    outcome_code,amount_minor,next_attempt_at,created_at,updated_at
  ) select v_candidate.id,'final',telegram_identity.private_chat_id,
      v_candidate.reference_masked,v_outcome,v_amount,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp()
    from app.telegram_identities telegram_identity
    join app.inbound_events inbound_event
      on inbound_event.id = v_candidate.origin_inbound_event_id
      and inbound_event.customer_identity_id = telegram_identity.customer_identity_id
      and inbound_event.channel = 'telegram'
    where telegram_identity.customer_identity_id = v_candidate.origin_identity_id
      and telegram_identity.private_chat_id = telegram_identity.telegram_user_id
    on conflict (bank_candidate_id,notification_stage) do nothing
    returning id into v_new_delivery_id;
  select * into v_delivery from app.telegram_deposit_outcome_deliveries delivery
    where delivery.bank_candidate_id = p_candidate_id
      and delivery.notification_stage = 'final' for update;
  if v_delivery.id is null
    or (v_new_delivery_id is null and v_delivery.outcome_code = 'credited')
    or v_delivery.status = 'leased' then
    raise exception 'The customer outcome is not ready for Owner resolution.';
  end if;
  if v_delivery.status = 'pending' then
    update app.telegram_deposit_outcome_deliveries delivery
      set outcome_code = v_outcome,amount_minor = v_amount,
        next_attempt_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
      where delivery.id = v_delivery.id and delivery.status = 'pending';
  elsif v_delivery.status = 'sent' and p_decision = 'approve' then
    insert into app.telegram_deposit_outcome_deliveries (
      bank_candidate_id,notification_stage,private_chat_id,reference_masked,
      outcome_code,amount_minor,next_attempt_at,created_at,updated_at
    ) values (v_candidate.id,'manual_correction',v_delivery.private_chat_id,
      v_candidate.reference_masked,'credited',p_amount_minor,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp())
    on conflict (bank_candidate_id,notification_stage) do nothing;
  elsif v_delivery.status = 'unavailable' then
    insert into app.telegram_deposit_outcome_deliveries (
      bank_candidate_id,notification_stage,private_chat_id,reference_masked,
      outcome_code,amount_minor,next_attempt_at,created_at,updated_at
    ) values (v_candidate.id,'manual_final',v_delivery.private_chat_id,
      v_candidate.reference_masked,v_outcome,v_amount,
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp())
    on conflict (bank_candidate_id,notification_stage) do nothing;
  end if;

  insert into app.owner_cbe_bank_unavailable_resolutions (
    request_id,candidate_id,payment_provider_id,reference_fingerprint,
    decision,amount_minor,receiver_account_id,decided_by_admin_id
  ) values (p_request_id,p_candidate_id,v_candidate.payment_provider_id,
    v_candidate.reference_fingerprint,p_decision,p_amount_minor,
    p_receiver_account_id,v_actor_id) returning * into v_record;
  return pg_catalog.jsonb_build_object('resolutionId',v_record.id,
    'status',v_record.decision,'alreadyRecorded',false);
end;
$function$;
alter function app.resolve_owner_cbe_bank_unavailable_payment(
  uuid,uuid,uuid,text,bigint,uuid,boolean,boolean) owner to postgres;
revoke all on function app.resolve_owner_cbe_bank_unavailable_payment(
  uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)
  from public, anon, authenticated, service_role, fetanagent_owner_control_runtime;
grant execute on function app.resolve_owner_cbe_bank_unavailable_payment(
  uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)
  to fetanagent_owner_control;

-- Reserve this Owner decision across future source evidence and duplicate
-- submissions, even if the public CBE endpoint later recovers.
do $patch_evidence$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.block_automatic_evidence_for_owner_case()'::pg_catalog.regprocedure);
  v_old text := '    or exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit';
  v_new text := '    or exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution'
    || E'\n' || '      where resolution.payment_provider_id = new.payment_provider_id'
    || E'\n' || '        and resolution.reference_fingerprint = new.canonical_reference_fingerprint)'
    || E'\n' || v_old;
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The payment evidence guard changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_evidence$;

do $patch_duplicate$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.cbe_bank_duplicate_state(uuid)'::pg_catalog.regprocedure);
  v_old text := '  if exists (select 1 from app.owner_cbe_bank_manual_credits manual_credit';
  v_new text :=
    '  if exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution'
    || E'\n' || '    where resolution.payment_provider_id = v_candidate.payment_provider_id'
    || E'\n' || '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint'
    || E'\n' || '      and resolution.decision = ''approve'') then return ''credited''; end if;'
    || E'\n' ||
    '  if exists (select 1 from app.owner_cbe_bank_unavailable_resolutions resolution'
    || E'\n' || '    where resolution.payment_provider_id = v_candidate.payment_provider_id'
    || E'\n' || '      and resolution.reference_fingerprint = v_candidate.reference_fingerprint'
    || E'\n' || '      and resolution.decision = ''reject'') then return ''closed''; end if;'
    || E'\n' || v_old;
begin
  if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_old,''))
      <> pg_catalog.length(v_old) then
    raise exception 'The CBE Bank duplicate projection changed.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$patch_duplicate$;

do $patch_owner_list$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_anchor text;
  v_anchors text[] := array[
    '      observation.occurred_at as payment_at, observation.amount_minor,',
    '      lookup.status as lookup_status, hold.reason_code as hold_reason,',
    '      stale_resolution.decision as stale_owner_decision,',
    '    left join app.owner_cbe_bank_stale_resolutions stale_resolution',
    '      case' || E'\n' || '        when facts.stale_owner_decision in (',
    '      case' || E'\n' || '        when facts.stale_owner_decision = ''approve'' then',
    '          then ''Owner recorded outside credit before submission''',
    '        when facts.lookup_status = ''retry_wait'' then ''Receipt lookup retrying''',
    '    case when classified.stale_owner_decision is not null then null',
    '      else classified.hold_reason end,',
    '    case when classified.stale_owner_decided_at is not null'
  ];
begin
  foreach v_anchor in array v_anchors loop
    if pg_catalog.length(v_source) - pg_catalog.length(pg_catalog.replace(v_source,v_anchor,''))
        <> pg_catalog.length(v_anchor) then
      raise exception 'The CBE Bank Owner projection changed.';
    end if;
  end loop;
  v_source := pg_catalog.replace(v_source,
    '      lookup.status as lookup_status, hold.reason_code as hold_reason,',
    '      lookup.status as lookup_status,lookup.last_reason as lookup_reason,'
      || E'\n' || '      hold.reason_code as hold_reason,');
  v_source := pg_catalog.replace(v_source,
    '      observation.occurred_at as payment_at, observation.amount_minor,',
    '      observation.occurred_at as payment_at,'
      || E'\n' || '      coalesce(observation.amount_minor,outage_resolution.amount_minor) as amount_minor,');
  v_source := pg_catalog.replace(v_source,
    '      stale_resolution.decision as stale_owner_decision,',
    '      outage_resolution.decision as outage_owner_decision,'
      || E'\n' || '      outage_resolution.recorded_at as outage_owner_decided_at,'
      || E'\n' || '      stale_resolution.decision as stale_owner_decision,');
  v_source := pg_catalog.replace(v_source,
    '    left join app.owner_cbe_bank_stale_resolutions stale_resolution',
    '    left join app.owner_cbe_bank_unavailable_resolutions outage_resolution'
      || E'\n' || '      on outage_resolution.candidate_id = candidate.id'
      || E'\n' || '    left join app.owner_cbe_bank_stale_resolutions stale_resolution');
  v_source := pg_catalog.replace(v_source,
    '      case' || E'\n' || '        when facts.stale_owner_decision in (',
    '      case' || E'\n' ||
      '        when facts.outage_owner_decision = ''approve'' then ''approved''' || E'\n' ||
      '        when facts.outage_owner_decision = ''reject'' then ''rejected''' || E'\n' ||
      '        when facts.stale_owner_decision in (');
  v_source := pg_catalog.replace(v_source,
    '      case' || E'\n' || '        when facts.stale_owner_decision = ''approve'' then',
    '      case' || E'\n' ||
      '        when facts.outage_owner_decision = ''approve'' then ''Owner confirmed bank history; credit Player in KemerBet immediately''' || E'\n' ||
      '        when facts.outage_owner_decision = ''reject'' then ''Owner rejected after bank-history review''' || E'\n' ||
      '        when facts.stale_owner_decision = ''approve'' then');
  v_source := pg_catalog.replace(v_source,
    '          then ''Owner recorded outside credit before submission''',
    '          then ''Owner confirmed outside KemerBet credit''');
  v_source := pg_catalog.replace(v_source,
    '        when facts.lookup_status = ''retry_wait'' then ''Receipt lookup retrying''',
    '        when facts.lookup_status = ''retry_wait'' and facts.lookup_reason = ''unavailable'''
      || E'\n' || '          then ''Public CBE receipt unavailable; Owner may review bank history'''
      || E'\n' || '        when facts.lookup_status = ''retry_wait'' then ''Receipt lookup retrying''');
  v_source := pg_catalog.replace(v_source,
    '    case when classified.stale_owner_decision is not null then null',
    '    case when classified.outage_owner_decision is not null then null'
      || E'\n' || '      when classified.stale_owner_decision is not null then null');
  v_source := pg_catalog.replace(v_source,
    '      else classified.hold_reason end,',
    '      when classified.lookup_status = ''retry_wait'''
      || E'\n' || '        and classified.lookup_reason = ''unavailable'''
      || E'\n' || '        then ''source_unavailable'''
      || E'\n' || '      else classified.hold_reason end,');
  v_source := pg_catalog.replace(v_source,
    '    case when classified.stale_owner_decided_at is not null',
    '    case when classified.outage_owner_decided_at is not null'
      || E'\n' || '      then classified.outage_owner_decided_at'
      || E'\n' || '      when classified.stale_owner_decided_at is not null');
  execute v_source;
end;
$patch_owner_list$;
commit;
