-- Durable customer media intake. A file ID and OCR output are candidate evidence only.
-- Deploy the compatible API first, apply this migration, then enable the bot queue.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create table app.telegram_deposit_media_jobs (
  telegram_update_id bigint primary key check (telegram_update_id between 0 and 9007199254740991),
  private_chat_id bigint not null check (private_chat_id between 1 and 9007199254740991),
  file_id text not null check (pg_catalog.char_length(file_id) between 1 and 256
    and file_id !~ '[[:space:][:cntrl:]]'),
  file_kind text not null check (file_kind in ('photo', 'image', 'pdf')),
  file_size integer check (file_size between 0 and 5242880),
  caption text check (pg_catalog.char_length(caption) <= 1024),
  prompt_player_id text check (pg_catalog.char_length(prompt_player_id) between 1 and 64),
  selected_player_id text check (pg_catalog.char_length(selected_player_id) between 1 and 64),
  status text not null default 'pending' check (status in ('pending', 'leased', 'completed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default pg_catalog.clock_timestamp() + interval '2 seconds',
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  completed_at timestamptz,
  constraint telegram_deposit_media_job_state check (
    (status = 'pending' and lease_token is null and lease_expires_at is null and completed_at is null)
    or (status = 'leased' and lease_token is not null and lease_expires_at is not null
      and completed_at is null)
    or (status = 'completed' and lease_token is not null and lease_expires_at is null
      and completed_at is not null)
  )
);
create index telegram_deposit_media_pending_idx
  on app.telegram_deposit_media_jobs (next_attempt_at, created_at, telegram_update_id)
  where status in ('pending', 'leased');
create index telegram_deposit_media_chat_idx
  on app.telegram_deposit_media_jobs (private_chat_id, telegram_update_id)
  where status in ('pending', 'leased');
create index telegram_deposit_media_completed_idx
  on app.telegram_deposit_media_jobs (completed_at, telegram_update_id)
  where status = 'completed';
alter table app.telegram_deposit_media_jobs owner to postgres;
alter table app.telegram_deposit_media_jobs enable row level security;
alter table app.telegram_deposit_media_jobs force row level security;
revoke all on table app.telegram_deposit_media_jobs
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;

create function app.enqueue_telegram_deposit_media(
  p_update_id bigint, p_chat_id bigint, p_file_id text, p_file_kind text,
  p_file_size integer, p_caption text, p_prompt_player_id text
)
returns table (accepted boolean, newly_enqueued boolean)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_existing app.telegram_deposit_media_jobs%rowtype;
  v_selected_player_id text;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Telegram media intake is unavailable.';
  end if;
  accepted := false; newly_enqueued := false;
  if p_update_id is null or p_update_id not between 0 and 9007199254740991
    or p_chat_id is null or p_chat_id not between 1 and 9007199254740991
    or p_file_id is null or pg_catalog.char_length(p_file_id) not between 1 and 256
    or p_file_id ~ '[[:space:][:cntrl:]]'
    or p_file_kind is null or p_file_kind not in ('photo', 'image', 'pdf')
    or (p_file_size is not null and p_file_size not between 0 and 5242880)
    or (p_caption is not null and pg_catalog.char_length(p_caption) > 1024)
    or (p_prompt_player_id is not null and
      (pg_catalog.char_length(p_prompt_player_id) not between 1 and 64
        or p_prompt_player_id ~ '[[:space:][:cntrl:]]')) then
    return next; return;
  end if;
  -- Enqueue capacity and duplicate checks are serialized, so a burst cannot overfill the queue.
  perform pg_catalog.pg_advisory_xact_lock(174001921);
  select * into v_existing from app.telegram_deposit_media_jobs job
   where job.telegram_update_id = p_update_id for update;
  if found then
    accepted := v_existing.private_chat_id = p_chat_id
      and v_existing.file_id = p_file_id and v_existing.file_kind = p_file_kind
      and v_existing.file_size is not distinct from p_file_size
      and v_existing.caption is not distinct from p_caption
      and v_existing.prompt_player_id is not distinct from p_prompt_player_id;
    return next; return;
  end if;
  if (select pg_catalog.count(*) from app.telegram_deposit_media_jobs job
      where job.status in ('pending', 'leased')) >= 5000 then
    return next; return;
  end if;
  if p_prompt_player_id is not null then
    v_selected_player_id := p_prompt_player_id;
  else
    select player.player_id into v_selected_player_id
      from app.telegram_identities telegram_identity
      join app.customer_identities identity
        on identity.id = telegram_identity.customer_identity_id
       and identity.identity_kind = 'telegram' and identity.status = 'active'
      join app.customers customer on customer.id = identity.customer_id
       and customer.status = 'active'
      join app.telegram_player_selections selection
        on selection.telegram_identity_id = telegram_identity.customer_identity_id
      join app.customer_platform_players player on player.id = selection.player_account_id
     where telegram_identity.private_chat_id = p_chat_id
       and telegram_identity.telegram_user_id = p_chat_id
       and identity.external_subject = p_chat_id::text;
  end if;
  insert into app.telegram_deposit_media_jobs (
    telegram_update_id, private_chat_id, file_id, file_kind, file_size,
    caption, prompt_player_id, selected_player_id
  ) values (
    p_update_id, p_chat_id, p_file_id, p_file_kind, p_file_size,
    p_caption, p_prompt_player_id, v_selected_player_id
  );
  accepted := true; newly_enqueued := true;
  return next;
end;
$$;

create function app.claim_telegram_deposit_media()
returns table (
  media_update_id bigint, media_lease_token uuid, media_private_chat_id bigint,
  media_file_id text, media_file_kind text, media_file_size integer,
  media_caption text, media_selected_player_id text
)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Telegram media claim is unavailable.';
  end if;
  delete from app.telegram_deposit_media_jobs job where job.telegram_update_id in (
    select old.telegram_update_id from app.telegram_deposit_media_jobs old
     where old.status = 'completed' and old.completed_at < v_now - interval '7 days'
     order by old.completed_at, old.telegram_update_id limit 100
  );
  select job.telegram_update_id into v_update_id
    from app.telegram_deposit_media_jobs job
   where job.status in ('pending', 'leased')
     and job.next_attempt_at <= v_now
     and (job.status <> 'leased' or job.lease_expires_at <= v_now)
     and not exists (
       select 1 from app.telegram_deposit_media_jobs earlier
        where earlier.private_chat_id = job.private_chat_id
          and earlier.telegram_update_id < job.telegram_update_id
          and earlier.status in ('pending', 'leased')
     )
   order by job.created_at, job.telegram_update_id
   limit 1 for update skip locked;
  if v_update_id is null then return; end if;
  return query update app.telegram_deposit_media_jobs job
     set status = 'leased', attempts = job.attempts + 1,
         lease_token = pg_catalog.gen_random_uuid(),
         lease_expires_at = v_now + interval '3 minutes',
         next_attempt_at = v_now + interval '3 minutes'
   where job.telegram_update_id = v_update_id
   returning job.telegram_update_id, job.lease_token, job.private_chat_id,
             job.file_id, job.file_kind, job.file_size, job.caption, job.selected_player_id;
end;
$$;

create function app.complete_telegram_deposit_media(
  p_update_id bigint, p_lease_token uuid, p_result text
)
returns boolean
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_job app.telegram_deposit_media_jobs%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501', message = 'Telegram media completion is unavailable.';
  end if;
  if p_update_id is null or p_lease_token is null or p_result not in ('complete', 'retry') then
    return false;
  end if;
  select * into v_job from app.telegram_deposit_media_jobs job
   where job.telegram_update_id = p_update_id for update;
  if v_job.telegram_update_id is null or v_job.lease_token is distinct from p_lease_token then
    return false;
  end if;
  if v_job.status = 'completed' and p_result = 'complete' then return true; end if;
  if v_job.status <> 'leased' or v_job.lease_expires_at <= v_now then return false; end if;
  if p_result = 'complete' then
    update app.telegram_deposit_media_jobs job
       set status = 'completed', lease_expires_at = null, completed_at = v_now
     where job.telegram_update_id = p_update_id;
    -- The existing cleanup worker removes this same temporary message using its current copy.
    update app.telegram_deposit_temporary_messages notice
       set status = 'cancelled', next_attempt_at = v_now, updated_at = v_now
     where notice.telegram_update_id = p_update_id and notice.private_chat_id = v_job.private_chat_id
       and notice.status = 'active';
  else
    update app.telegram_deposit_media_jobs job
       set status = 'pending', lease_token = null, lease_expires_at = null,
           next_attempt_at = v_now + pg_catalog.make_interval(
             secs => pg_catalog.least(60, 5 * (1 << pg_catalog.least(v_job.attempts, 4)))
           )
     where job.telegram_update_id = p_update_id;
  end if;
  return true;
end;
$$;

-- A slow Telegram send may finish after the OCR job. Record the same reading notice
-- as cancelled immediately in that race, so it cannot linger after the final reply.
create or replace function app.record_telegram_deposit_temporary_message(
  p_update_id bigint, p_private_chat_id bigint, p_message_id bigint
)
returns boolean
language plpgsql security definer set search_path = pg_catalog
as $$
declare v_inserted integer;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501',
      message = 'Telegram temporary receipt recording is unavailable.';
  end if;
  if p_update_id is null or p_update_id < 0
    or p_private_chat_id is null or p_private_chat_id <= 0
    or p_private_chat_id > 9007199254740991
    or p_message_id is null or p_message_id <= 0 then
    return false;
  end if;
  insert into app.telegram_deposit_temporary_messages (
    telegram_update_id, private_chat_id, telegram_message_id
  ) values (p_update_id, p_private_chat_id, p_message_id)
  on conflict (telegram_update_id) do nothing;
  get diagnostics v_inserted = row_count;
  update app.telegram_deposit_temporary_messages notice
     set status = 'cancelled', next_attempt_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   where notice.telegram_update_id = p_update_id
     and notice.private_chat_id = p_private_chat_id
     and notice.telegram_message_id = p_message_id
     and notice.status = 'active'
     and exists (
       select 1 from app.telegram_deposit_media_jobs job
        where job.telegram_update_id = p_update_id
          and job.private_chat_id = p_private_chat_id
          and job.status = 'completed'
     );
  if v_inserted = 1 then return true; end if;
  return exists (
    select 1 from app.telegram_deposit_temporary_messages notice
     where notice.telegram_update_id = p_update_id
       and notice.private_chat_id = p_private_chat_id
       and notice.telegram_message_id = p_message_id
       and notice.status in ('active', 'cancelled', 'leased', 'deleted')
  );
end;
$$;

-- A queued receipt may legitimately wait longer than the old five-minute orphan timeout.
-- Preserve that notice until the job completes, while retaining all other cleanup rules.
create or replace function app.claim_telegram_deposit_temporary_deletion()
returns table (
  cleanup_update_id bigint, cleanup_lease_token uuid,
  cleanup_private_chat_id bigint, cleanup_message_id bigint
)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_update_id bigint;
begin
  if session_user not in ('postgres', 'fetanagent_player_actions_runtime') then
    raise exception using errcode = '42501',
      message = 'Telegram temporary receipt cleanup is unavailable.';
  end if;
  delete from app.telegram_deposit_temporary_messages notice
   where notice.telegram_update_id in (
     select expired.telegram_update_id
       from app.telegram_deposit_temporary_messages expired
      where expired.created_at < v_now - interval '7 days'
        and expired.status in ('deleted', 'unavailable')
      order by expired.created_at, expired.telegram_update_id limit 100
   );
  update app.telegram_deposit_temporary_messages notice
     set status = 'unavailable', lease_token = null,
         lease_expires_at = null, updated_at = v_now
   where notice.status in ('active', 'cancelled', 'leased')
     and (notice.attempts >= 10 or notice.created_at <= v_now - interval '48 hours')
     and (notice.status <> 'leased' or notice.lease_expires_at <= v_now);

  select notice.telegram_update_id into v_update_id
    from app.telegram_deposit_temporary_messages notice
   where notice.status in ('active', 'cancelled', 'leased')
     and notice.attempts < 10
     and notice.created_at > v_now - interval '48 hours'
     and notice.next_attempt_at <= v_now
     and (notice.status <> 'leased' or notice.lease_expires_at <= v_now)
     and (
       notice.status = 'cancelled'
       or (notice.created_at <= v_now - interval '5 minutes'
         and not exists (
           select 1 from app.telegram_deposit_media_jobs job
            where job.telegram_update_id = notice.telegram_update_id
              and job.private_chat_id = notice.private_chat_id
              and job.status in ('pending', 'leased')
         )
         and not exists (
           select 1 from app.inbound_events inbound_event
           join app.routine_telebirr_untrusted_proof_requests candidate
             on candidate.origin_request_key = inbound_event.id
            and candidate.intake_mode = 'paid'
            and candidate.origin_channel = 'telegram'
            where inbound_event.channel = 'telegram'
              and inbound_event.telegram_update_id = notice.telegram_update_id
         ))
       or exists (
         select 1 from app.inbound_events inbound_event
         join app.routine_telebirr_untrusted_proof_requests candidate
           on candidate.origin_request_key = inbound_event.id
          and candidate.intake_mode = 'paid'
          and candidate.origin_channel = 'telegram'
         join app.telegram_deposit_outcome_deliveries delivery
           on delivery.candidate_id = candidate.id
          and delivery.private_chat_id = notice.private_chat_id
          and delivery.status = 'sent'
          where inbound_event.channel = 'telegram'
            and inbound_event.telegram_update_id = notice.telegram_update_id
       )
     )
   order by notice.next_attempt_at, notice.created_at, notice.telegram_update_id
   limit 1 for update skip locked;
  if v_update_id is null then return; end if;
  return query
  update app.telegram_deposit_temporary_messages notice
     set status = 'leased', attempts = notice.attempts + 1,
         lease_token = pg_catalog.gen_random_uuid(),
         lease_expires_at = v_now + interval '90 seconds',
         next_attempt_at = v_now + interval '90 seconds',
         updated_at = v_now
   where notice.telegram_update_id = v_update_id
   returning notice.telegram_update_id, notice.lease_token,
             notice.private_chat_id, notice.telegram_message_id;
end;
$$;

alter function app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text)
  owner to postgres;
alter function app.claim_telegram_deposit_media() owner to postgres;
alter function app.complete_telegram_deposit_media(bigint,uuid,text) owner to postgres;
revoke all on function app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text),
  app.claim_telegram_deposit_media(), app.complete_telegram_deposit_media(bigint,uuid,text)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;
grant execute on function app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text),
  app.claim_telegram_deposit_media(), app.complete_telegram_deposit_media(bigint,uuid,text)
  to fetanagent_player_actions;
comment on table app.telegram_deposit_media_jobs is
  'Private durable Telegram file pointers and frozen Player selection; neither proves incoming payment.';
commit;
