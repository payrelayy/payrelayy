-- A global resume can switch a wallet method On without a method-specific On
-- request. Use the method control's actual On transition to close that Off
-- interval, while retaining immutable holds for payments made during Off.
-- Restore only the Owner runtime's read access needed by submitted payments.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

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

  -- An unfinished submission stays held if any pause began after acceptance.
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

  -- A payment made during Off stays held even if submitted after resumption.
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

  -- A currently disabled switch also covers actions without a request row.
  if p_payment_at is not null and (
    exists (select 1 from app.owner_provider_deposit_controls control
      where control.provider_code = p_provider_code and not control.enabled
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
