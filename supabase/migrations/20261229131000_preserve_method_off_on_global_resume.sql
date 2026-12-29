-- Releasing Pause all changes only the global gate. An individually Off wallet
-- stays Off; its recorded Off interval and any review hold remain intact.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- Serialize with an in-flight Owner toggle before choosing the boundary. The
-- old global Resume changed wallet controls; only requests before this marker
-- may still have that historical meaning in the pause-history predicate.
do $lock_owner_controls$
begin
  perform 1 from app.owner_deposit_availability control
    where control.singleton for update;
  perform 1 from app.owner_provider_deposit_controls control
    order by control.provider_code for update;
end;
$lock_owner_controls$;

create table app.owner_global_resume_independence_cutover (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null
);
alter table app.owner_global_resume_independence_cutover owner to postgres;
alter table app.owner_global_resume_independence_cutover enable row level security;
alter table app.owner_global_resume_independence_cutover force row level security;
revoke all on app.owner_global_resume_independence_cutover
  from public, anon, authenticated, service_role;
insert into app.owner_global_resume_independence_cutover (singleton,enabled_at)
  values (true,pg_catalog.clock_timestamp());

do $preserve_individual_method_off$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.set_owner_deposit_availability(uuid,uuid,boolean)'::pg_catalog.regprocedure);
  v_old text := $old$  if p_enabled then
    -- One Owner click resumes both methods atomically. A receiver rotation or
    -- stopped financial worker cannot be mistaken for a successful resume.
    perform 1 from app.owner_provider_deposit_controls control
      order by control.provider_code for update;
    if (select pg_catalog.count(*) from app.owner_provider_deposit_controls where provider_code in ('telebirr','cbe_birr')) <> 2
      or (app.owner_provider_deposit_readiness('telebirr') <> 'ready'
        and not (exists (select 1 from app.owner_provider_deposit_controls control
          where control.provider_code='telebirr' and control.receiver_rotation_pending)
          and app.owner_provider_deposit_readiness('telebirr') =
            'new_receiver_sms_not_seen'))
      or (app.owner_provider_deposit_readiness('cbe_birr') <> 'ready'
        and not (exists (select 1 from app.owner_provider_deposit_controls control
          where control.provider_code='cbe_birr' and control.receiver_rotation_pending)
          and app.owner_provider_deposit_readiness('cbe_birr') =
            'new_receiver_sms_not_seen')) then
      raise exception using errcode = 'P0001',
        message = 'A payment method is not ready to resume.';
    end if;
    with resumed as (
      update app.owner_provider_deposit_controls control
        set enabled = true, changed_at = pg_catalog.clock_timestamp(),
            changed_by_admin_id = v_actor_id
        where control.provider_code in ('telebirr','cbe_birr') and not control.enabled
        returning control.provider_code, control.changed_at
    )
    insert into app.owner_provider_deposit_control_requests
      (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
    select pg_catalog.gen_random_uuid(),resumed.provider_code,true,
      v_actor_id,resumed.changed_at from resumed;
  end if;$old$;
  v_new text := $new$  if p_enabled then
    -- Method controls are independent. Keep their lock ordering with Owner
    -- method changes, but never turn an individually Off method On here.
    perform 1 from app.owner_provider_deposit_controls control
      order by control.provider_code for update;
    if (select pg_catalog.count(*) from app.owner_provider_deposit_controls
          where provider_code in ('telebirr','cbe_birr')) <> 2
      or exists (
        select 1 from app.owner_provider_deposit_controls control
        where control.provider_code in ('telebirr','cbe_birr')
          and control.enabled
          and app.owner_provider_deposit_readiness(control.provider_code) <> 'ready'
          and not (control.receiver_rotation_pending
            and app.owner_provider_deposit_readiness(control.provider_code) =
              'new_receiver_sms_not_seen')
      ) then
      raise exception using errcode = 'P0001',
        message = 'A payment method is not ready to resume.';
    end if;
  end if;$new$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or (select proc.proowner = 'postgres'::pg_catalog.regrole
        and proc.prosecdef
        and proc.proconfig = array['search_path=pg_catalog']::text[]
        from pg_catalog.pg_proc proc
        where proc.oid =
          'app.set_owner_deposit_availability(uuid,uuid,boolean)'::pg_catalog.regprocedure)
      is distinct from true
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_old,'')) <>
         pg_catalog.length(v_old) then
    raise exception 'Owner global resume changed before preserving method Off.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$preserve_individual_method_off$;

do $preserve_historical_pause_intervals$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)'::pg_catalog.regprocedure);
  v_old text := $old$        and not exists (
          select 1 from app.owner_deposit_availability_requests resumed
          where p_provider_code in ('telebirr','cbe_birr')
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
        )$old$;
  v_new text := $new$        and not exists (
          select 1 from app.owner_deposit_availability_requests resumed
          where p_provider_code in ('telebirr','cbe_birr')
            and resumed.requested_enabled
            and resumed.recorded_at > paused.recorded_at
            and resumed.recorded_at <= p_payment_at - interval '5 seconds'
            and resumed.recorded_at < (select cutover.enabled_at
              from app.owner_global_resume_independence_cutover cutover
              where cutover.singleton)
        )$new$;
begin
  if session_user <> 'postgres' or current_user <> 'postgres'
    or v_source is null
    or (select proc.proowner = 'postgres'::pg_catalog.regrole
        and proc.prosecdef
        and proc.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        from pg_catalog.pg_proc proc
        where proc.oid =
          'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)'::pg_catalog.regprocedure)
      is distinct from true
    or pg_catalog.length(v_source) -
       pg_catalog.length(pg_catalog.replace(v_source,v_old,'')) <>
         pg_catalog.length(v_old) then
    raise exception 'Owner pause history changed before global Resume cutover.';
  end if;
  execute pg_catalog.replace(v_source,v_old,v_new);
end;
$preserve_historical_pause_intervals$;
commit;
