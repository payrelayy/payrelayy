-- Supavisor can briefly retain a prior backend when the bounded API pool
-- reconnects. Leave two spare role slots around the existing two-client API
-- pool. Deploy the API catalog preflight that accepts limits 2 and 4 first.
-- This changes no function grant, payment switch, claim, or credit fence.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $player_action_role_guard$
begin
  if not exists (
    select 1
    from pg_catalog.pg_roles role
    where role.rolname = 'fetanagent_player_actions_runtime'
      and not role.rolinherit and not role.rolsuper
      and not role.rolcreatedb and not role.rolcreaterole
      and not role.rolreplication and not role.rolbypassrls
      and role.rolconnlimit in (2, 4)
  ) or (
    select count(*)
    from pg_catalog.pg_auth_members membership
    join pg_catalog.pg_roles member_role on member_role.oid = membership.member
    where member_role.rolname = 'fetanagent_player_actions_runtime'
  ) <> 1 or not exists (
    select 1
    from pg_catalog.pg_auth_members membership
    join pg_catalog.pg_roles granted_role on granted_role.oid = membership.roleid
    join pg_catalog.pg_roles member_role on member_role.oid = membership.member
    where granted_role.rolname = 'fetanagent_player_actions'
      and member_role.rolname = 'fetanagent_player_actions_runtime'
      and membership.inherit_option and not membership.set_option
      and not membership.admin_option
  ) then
    raise exception 'The Player-ID action runtime role is outside its bounded scaffold.';
  end if;
end
$player_action_role_guard$;

alter role fetanagent_player_actions_runtime connection limit 4;

do $player_action_role_postcondition$
begin
  if not exists (
    select 1 from pg_catalog.pg_roles role
    where role.rolname = 'fetanagent_player_actions_runtime'
      and role.rolconnlimit = 4
      and not role.rolinherit and not role.rolsuper
      and not role.rolcreatedb and not role.rolcreaterole
      and not role.rolreplication and not role.rolbypassrls
  ) then
    raise exception 'The Player-ID action connection limit did not reach four.';
  end if;
end
$player_action_role_postcondition$;
commit;
