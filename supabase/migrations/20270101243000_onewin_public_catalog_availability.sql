-- Publish the 1win platform only while its separately guarded admission route
-- and runtime are ready. Keep the existing KemerBet and method projection
-- unchanged; a registry row alone cannot expose the new customer route.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create or replace function app.public_deposit_registry()
returns table (
  entry_kind text,
  code text,
  display_name text,
  adapter_key text,
  record_status text,
  accepting boolean
)
language sql security definer set search_path=pg_catalog
as $$
  select 'platform'::text as entry_kind, platform.code as code,
    platform.display_name as display_name,
    null::text as adapter_key, platform.status::text as record_status,
    case when platform.code='onewin' then
      case when exists (
        select 1 from app.onewin_route_control control
         where control.singleton and control.enabled
      ) then app.onewin_route_readiness_code()='ready'
      else false end
    else null::boolean end as accepting
  from app.platforms platform
  union all
  select 'method'::text, provider.code, provider.display_name,
    provider.adapter_key, provider.status::text,
    coalesce(control.accepting,false)
  from app.payment_providers provider
  left join app.public_provider_deposit_controls() control
    on control.provider_code=provider.code
  order by entry_kind,code
$$;
alter function app.public_deposit_registry() owner to postgres;
revoke all on function app.public_deposit_registry()
  from public,anon,authenticated,service_role,fetanagent_owner_control_runtime;
grant execute on function app.public_deposit_registry()
  to fetanagent_owner_control;

comment on function app.public_deposit_registry() is
  'Read-only platform and provider facts. 1win availability requires its guarded route and ready runtime; no receiver or customer data is returned.';

commit;
