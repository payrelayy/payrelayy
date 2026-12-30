-- Disposable proof only. Do not apply this file to production.
-- The completed replay identity remains permanently reserved; only its
-- no-work assignment-poll response JSON can be removed after seven days.
alter table app.private_live_telebirr_device_command_replays
  add column response_pruned_at timestamptz;

alter table app.private_live_telebirr_device_command_replays
  drop constraint private_live_telebirr_device_replay_state_shape_check;
alter table app.private_live_telebirr_device_command_replays
  add constraint private_live_telebirr_device_replay_state_shape_check check (
    (state = 'claimed'
      and claim_lease_expires_at is not null
      and response is null
      and completed_at is null
      and response_pruned_at is null)
    or (state = 'completed'
      and claim_lease_expires_at is null
      and completed_at is not null
      and (
        (response is not null and response_pruned_at is null)
        or (response is null and response_pruned_at is not null
          and response_pruned_at >= completed_at + interval '7 days'
          and response_pruned_at > request_expires_at)
      ))
  );

-- Keep the existing completion contract boolean after a no-work payload is
-- pruned. This is the live routine with only the completed-row comparison
-- changed to return false when the stored response is SQL NULL.
create or replace function app.complete_private_telebirr_device_replay(
  p_replay_identity text,
  p_response jsonb,
  p_request_expires_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  now_at timestamptz;
  replay app.private_live_telebirr_device_command_replays%rowtype;
  response_key_count integer;
begin
  perform app.require_telebirr_device_state_session();

  now_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  if p_replay_identity is null
    or p_replay_identity !~ '^sha256:[0-9a-f]{64}$'
    or p_request_expires_at is null
    or p_response is null
    or pg_catalog.jsonb_typeof(p_response) <> 'object'
    or pg_catalog.pg_column_size(p_response) > 262144 then
    return false;
  end if;

  select pg_catalog.count(*)::integer
    into response_key_count
    from pg_catalog.jsonb_object_keys(p_response);
  if response_key_count <> 2
    or not p_response ? 'acknowledgement'
    or not p_response ? 'assignment'
    or pg_catalog.jsonb_typeof(p_response -> 'acknowledgement') <> 'object'
    or (
      p_response -> 'assignment' <> 'null'::jsonb
      and pg_catalog.jsonb_typeof(p_response -> 'assignment') <> 'object'
    ) then
    return false;
  end if;

  select command_replay.*
    into replay
    from app.private_live_telebirr_device_command_replays command_replay
   where command_replay.replay_identity = p_replay_identity
   for update;
  if replay.replay_identity is null
    or replay.request_expires_at
      is distinct from pg_catalog.date_trunc('milliseconds', p_request_expires_at) then
    return false;
  end if;

  if replay.state = 'completed' then
    return coalesce(replay.response = p_response, false);
  end if;
  if now_at >= replay.request_expires_at then
    return false;
  end if;

  update app.private_live_telebirr_device_command_replays command_replay
     set state = 'completed',
         claim_lease_expires_at = null,
         response = p_response,
         completed_at = now_at,
         updated_at = now_at
   where command_replay.replay_identity = replay.replay_identity;
  return true;
end;
$$;

-- The production build would need a separate reviewed CONCURRENTLY operation.
create index private_live_telebirr_device_unpruned_completed_idx
  on app.private_live_telebirr_device_command_replays
    (completed_at, replay_identity)
  where state = 'completed' and response is not null;

create function app.guard_private_telebirr_device_response_retention()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    -- The live release routine still deletes uncompleted claims on failure.
    if old.state = 'completed' then
      raise exception 'Completed TeleBirr device replay identities are permanent.';
    end if;
    return old;
  end if;

  -- A completed response has no normal update path. The only permitted
  -- mutation removes its payload in a bounded, operator-owned batch.
  if old.state = 'completed' then
    if session_user <> 'postgres' or current_user <> 'postgres'
      or coalesce(pg_catalog.current_setting(
        'app.telebirr_device_response_retention_batch', true), '') <> 'on'
      or old.response is null or new.response is not null
      or old.response -> 'assignment' is distinct from 'null'::jsonb
      or old.response #>> '{acknowledgement,body,command}' is distinct from 'assignment_poll'
      or old.response #>> '{acknowledgement,body,outcome}' is distinct from 'no_assignment'
      or old.response #> '{acknowledgement,body,assignmentBodyDigest}'
        is distinct from 'null'::jsonb
      or old.response #> '{acknowledgement,body,observationBodyDigest}'
        is distinct from 'null'::jsonb
      or old.response #> '{acknowledgement,body,reasonCode}'
        is distinct from 'null'::jsonb
      or new.response_pruned_at is null
      or old.completed_at >= pg_catalog.clock_timestamp() - interval '7 days'
      or old.request_expires_at >= pg_catalog.clock_timestamp()
      or new.replay_identity is distinct from old.replay_identity
      or new.request_expires_at is distinct from old.request_expires_at
      or new.state is distinct from old.state
      or new.claim_lease_expires_at is distinct from old.claim_lease_expires_at
      or new.claimed_at is distinct from old.claimed_at
      or new.last_claimed_at is distinct from old.last_claimed_at
      or new.completed_at is distinct from old.completed_at
    then
      raise exception 'Completed TeleBirr device replay responses are immutable outside an old-response batch.';
    end if;
  end if;
  return new;
end;
$$;
alter function app.guard_private_telebirr_device_response_retention() owner to postgres;
revoke all on function app.guard_private_telebirr_device_response_retention()
  from public, anon, authenticated, service_role;
create trigger private_live_telebirr_device_response_retention_guard
before update or delete on app.private_live_telebirr_device_command_replays
for each row execute function app.guard_private_telebirr_device_response_retention();

create function app.prune_private_telebirr_device_response_batch(p_limit integer default 250)
returns integer language plpgsql security invoker set search_path = pg_catalog
set lock_timeout = '3s' set statement_timeout = '20s' as $$
declare
  candidate record;
  pruned_count integer := 0;
  now_at timestamptz := pg_catalog.clock_timestamp();
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or p_limit is null or p_limit < 1 or p_limit > 250 then
    raise exception 'The TeleBirr device response retention batch is unavailable.';
  end if;
  perform pg_catalog.set_config('app.telebirr_device_response_retention_batch', 'on', true);
  for candidate in
    select replay.replay_identity
      from app.private_live_telebirr_device_command_replays replay
     where replay.state = 'completed'
       and replay.response is not null
       and replay.response -> 'assignment' = 'null'::jsonb
       and replay.response #>> '{acknowledgement,body,command}' = 'assignment_poll'
       and replay.response #>> '{acknowledgement,body,outcome}' = 'no_assignment'
       and replay.response #> '{acknowledgement,body,assignmentBodyDigest}' = 'null'::jsonb
       and replay.response #> '{acknowledgement,body,observationBodyDigest}' = 'null'::jsonb
       and replay.response #> '{acknowledgement,body,reasonCode}' = 'null'::jsonb
       and replay.completed_at < now_at - interval '7 days'
       and replay.request_expires_at < now_at
     order by replay.completed_at, replay.replay_identity
     limit p_limit for update
  loop
    update app.private_live_telebirr_device_command_replays replay
       set response = null,
           response_pruned_at = now_at,
           updated_at = now_at
     where replay.replay_identity = candidate.replay_identity
       and replay.state = 'completed'
       and replay.response is not null;
    if not found then
      raise exception 'The selected TeleBirr device response disappeared.';
    end if;
    pruned_count := pruned_count + 1;
  end loop;
  perform pg_catalog.set_config('app.telebirr_device_response_retention_batch', 'off', true);
  return pruned_count;
end;
$$;
alter function app.prune_private_telebirr_device_response_batch(integer) owner to postgres;
revoke all on function app.prune_private_telebirr_device_response_batch(integer)
  from public, anon, authenticated, service_role,
    fetanagent_telebirr_device_state, fetanagent_telebirr_device_state_runtime;
