-- Apply after the Owner runtime understands the expanded exact-function
-- allowlist. Granting these functions to its predecessor would stop startup.
-- This migration does not change either platform switch or any payment switch.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';

do $platform_grant_preflight$
declare v_signature text;
begin
  if session_user<>'postgres' or current_user<>'postgres' then
    raise exception 'The platform grant handoff requires postgres.';
  end if;
  foreach v_signature in array array[
    'app.get_owner_kemerbet_route_control(uuid)',
    'app.set_owner_kemerbet_route_control(uuid,uuid,boolean,timestamptz)',
    'app.public_deposit_registry_platform_v3()'
  ] loop
    if pg_catalog.to_regprocedure(v_signature) is null then
      raise exception 'A platform control function is absent: %',v_signature;
    end if;
  end loop;
  if not pg_catalog.pg_has_role(
      'fetanagent_owner_control_runtime'::pg_catalog.regrole,
      'fetanagent_owner_control'::pg_catalog.regrole,'member') then
    raise exception 'The Owner runtime does not inherit its reviewed group.';
  end if;
  if not exists (select 1 from app.kemerbet_route_control control
      where control.singleton and control.enabled)
    or (select pg_catalog.count(*) from app.kemerbet_route_control)<>1 then
    raise exception 'The KemerBet route is not in its unchanged live state.';
  end if;
  if not exists (select 1 from app.onewin_route_control control
      where control.singleton and not control.enabled) then
    raise exception 'The 1win route is not Off.';
  end if;
end;
$platform_grant_preflight$;

grant execute on function
  app.get_owner_kemerbet_route_control(uuid),
  app.set_owner_kemerbet_route_control(uuid,uuid,boolean,timestamptz)
  to fetanagent_owner_control_runtime;
grant execute on function app.public_deposit_registry_platform_v3()
  to fetanagent_owner_control;

commit;
