-- A successful global resume switches both wallet methods On. Record those
-- transitions permanently: the mutable method control row is overwritten by
-- the next Off action, so it cannot prove an earlier payment was made while On.
-- Existing held matches and review cases are not reopened by this migration.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $record_wallet_resume$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.set_owner_deposit_availability(uuid,uuid,boolean)'::pg_catalog.regprocedure);
  v_old text := $old$    update app.owner_provider_deposit_controls control
      set enabled = true, changed_at = pg_catalog.clock_timestamp(),
          changed_by_admin_id = v_actor_id
      where control.provider_code in ('telebirr','cbe_birr') and not control.enabled;$old$;
  v_new text := $new$    with resumed as (
      update app.owner_provider_deposit_controls control
        set enabled = true, changed_at = pg_catalog.clock_timestamp(),
            changed_by_admin_id = v_actor_id
        where control.provider_code in ('telebirr','cbe_birr') and not control.enabled
        returning control.provider_code, control.changed_at
    )
    insert into app.owner_provider_deposit_control_requests
      (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
    select pg_catalog.gen_random_uuid(),resumed.provider_code,true,
      v_actor_id,resumed.changed_at from resumed;$new$;
begin
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner global resume changed before history patch.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$record_wallet_resume$;

-- A rotated wallet receiver may be shown immediately while the first signed
-- SMS is pending. Intake marks those submissions for Owner review. Enable must
-- use that same admission rule; credit execution still requires full readiness.
do $allow_wallet_review_intake$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  v_definition := pg_catalog.pg_get_functiondef(
    'app.set_owner_provider_deposit_control(uuid,uuid,text,boolean)'::pg_catalog.regprocedure);
  v_old := $old$if p_enabled and app.owner_provider_deposit_readiness(p_provider_code) <> 'ready' then$old$;
  v_new := $new$if p_enabled and app.owner_provider_deposit_readiness(p_provider_code) <> 'ready'
    and not (p_provider_code in ('telebirr','cbe_birr')
      and exists (select 1 from app.owner_provider_deposit_controls control
        where control.provider_code=p_provider_code and control.receiver_rotation_pending)
      and app.owner_provider_deposit_readiness(p_provider_code) =
        'new_receiver_sms_not_seen') then$new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner method enable changed before review-intake patch.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);

  v_definition := pg_catalog.pg_get_functiondef(
    'app.set_owner_deposit_availability(uuid,uuid,boolean)'::pg_catalog.regprocedure);
  v_old := $old$or app.owner_provider_deposit_readiness('telebirr') <> 'ready'
      or app.owner_provider_deposit_readiness('cbe_birr') <> 'ready' then$old$;
  v_new := $new$or (app.owner_provider_deposit_readiness('telebirr') <> 'ready'
        and not (exists (select 1 from app.owner_provider_deposit_controls control
          where control.provider_code='telebirr' and control.receiver_rotation_pending)
          and app.owner_provider_deposit_readiness('telebirr') =
            'new_receiver_sms_not_seen'))
      or (app.owner_provider_deposit_readiness('cbe_birr') <> 'ready'
        and not (exists (select 1 from app.owner_provider_deposit_controls control
          where control.provider_code='cbe_birr' and control.receiver_rotation_pending)
          and app.owner_provider_deposit_readiness('cbe_birr') =
            'new_receiver_sms_not_seen')) then$new$;
  if (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
      <> pg_catalog.length(v_old) then
    raise exception 'Owner global enable changed before review-intake patch.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$allow_wallet_review_intake$;

create or replace function app.owner_payment_has_pause_history(
  p_provider_code text, p_submitted_at timestamptz, p_payment_at timestamptz
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if p_provider_code is null
    or p_provider_code not in ('telebirr','cbe_birr','cbe_bank')
    or p_submitted_at is null then
    return true;
  end if;

  -- A submission accepted before a pause stays held after every later resume.
  if exists (
    select 1 from app.owner_provider_deposit_control_requests request
    where request.provider_code=p_provider_code
      and not request.requested_enabled
      and request.recorded_at >= p_submitted_at - interval '5 seconds'
  ) or exists (
    select 1 from app.owner_deposit_availability_requests request
    where not request.requested_enabled
      and request.recorded_at >= p_submitted_at - interval '5 seconds'
  ) then return true; end if;

  -- A global On historically switched both wallet methods On atomically. It
  -- never switched CBE Bank On. New wallet transitions also have method rows.
  if p_payment_at is not null and (
    exists (
      select 1 from app.owner_provider_deposit_control_requests paused
      where paused.provider_code=p_provider_code
        and not paused.requested_enabled
        and paused.recorded_at <= p_payment_at + interval '5 seconds'
        and not exists (
          select 1 from app.owner_provider_deposit_control_requests resumed
          where resumed.provider_code=p_provider_code
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )
        and not exists (
          select 1 from app.owner_deposit_availability_requests resumed
          where p_provider_code in ('telebirr','cbe_birr')
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )
        and not exists (
          select 1 from app.owner_provider_deposit_controls resumed
          where resumed.provider_code=p_provider_code
            and resumed.enabled
            and resumed.changed_at > paused.recorded_at
            and resumed.changed_at <= p_payment_at - interval '5 seconds'
        )
    ) or exists (
      select 1 from app.owner_deposit_availability_requests paused
      where not paused.requested_enabled
        and paused.recorded_at <= p_payment_at + interval '5 seconds'
        and not exists (
          select 1 from app.owner_deposit_availability_requests resumed
          where resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )
    )
  ) then return true; end if;

  -- A current Off switch covers any older operator action without a request.
  if p_payment_at is not null and (
    exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code=p_provider_code and not control.enabled
        and control.changed_at <= p_payment_at + interval '5 seconds')
    or exists (select 1 from app.owner_deposit_availability control
      where control.singleton and not control.enabled
        and control.changed_at <= p_payment_at + interval '5 seconds')
  ) then return true; end if;
  return false;
end;
$$;
alter function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  owner to postgres;
revoke all on function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
  to fetanagent_owner_control_runtime;
commit;
