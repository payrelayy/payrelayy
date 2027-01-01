-- Record the 1win platform switch independently of the three existing
-- payment-method switches. An Off interval must not be erased by a later On.
-- The 1win route remains CHECK-off and no runtime grant is added here.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app revoke execute on functions from public;

create table app.onewin_route_control_history (
  id bigint generated always as identity primary key,
  enabled boolean not null,
  changed_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
insert into app.onewin_route_control_history(enabled,changed_at)
values(false,'-infinity'::timestamptz);
create index onewin_route_control_history_time_idx
  on app.onewin_route_control_history(changed_at desc,id desc);
create trigger onewin_route_control_history_immutable
  before update or delete on app.onewin_route_control_history
  for each row execute function app.reject_deposit_ledger_delete();
alter table app.onewin_route_control_history owner to postgres;
alter table app.onewin_route_control_history enable row level security;
alter table app.onewin_route_control_history force row level security;
revoke all on app.onewin_route_control_history
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.record_onewin_route_control_change()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if new.enabled is distinct from old.enabled then
    insert into app.onewin_route_control_history(enabled,changed_at)
    values(new.enabled,pg_catalog.clock_timestamp());
  end if;
  return new;
end;
$$;
create trigger onewin_route_control_records_changes
  after update of enabled on app.onewin_route_control
  for each row execute function app.record_onewin_route_control_change();
alter function app.record_onewin_route_control_change() owner to postgres;
revoke all on function app.record_onewin_route_control_change()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.onewin_route_enabled_at(p_at timestamptz)
returns boolean language sql stable security definer
set search_path=pg_catalog,pg_temp as $$
  select coalesce((select history.enabled
    from app.onewin_route_control_history history
   where p_at is not null and history.changed_at<=p_at
   order by history.changed_at desc,history.id desc limit 1),false)
$$;
alter function app.onewin_route_enabled_at(timestamptz) owner to postgres;
revoke all on function app.onewin_route_enabled_at(timestamptz)
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;

create function app.enforce_onewin_route_history_on_proof_binding()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v_received_at timestamptz;
  v_opened_at timestamptz;
begin
  select event.received_at,session.opened_at
    into v_received_at,v_opened_at
    from app.inbound_events event
    join app.onewin_payment_sessions session on session.id=new.payment_session_id
   where event.id=new.origin_inbound_event_id;
  if v_received_at is null or v_opened_at is null then
    raise exception 'The 1win proof lacks its immutable submission time.';
  end if;
  new.submission_review_required := new.submission_review_required
    or not app.onewin_route_enabled_at(v_received_at)
    or not exists (select 1 from app.onewin_route_control control
      where control.singleton and control.enabled)
    or exists (select 1 from app.onewin_route_control_history history
      where not history.enabled and history.changed_at>v_opened_at
        and history.changed_at<=pg_catalog.clock_timestamp());
  return new;
end;
$$;
create trigger onewin_route_history_marks_submission_review
  before insert on app.onewin_payment_proof_event_bindings
  for each row execute function app.enforce_onewin_route_history_on_proof_binding();
alter function app.enforce_onewin_route_history_on_proof_binding() owner to postgres;
revoke all on function app.enforce_onewin_route_history_on_proof_binding()
  from public,anon,authenticated,service_role,
       fetanagent_player_actions,fetanagent_player_actions_runtime;
commit;
