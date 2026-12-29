-- Give the protected Telegram intake a cheap Owner-switch check before it
-- reads an external CBE v2 URL. This is presentation preflight only: each
-- capture and settlement function keeps its existing authoritative gates.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;

create function app.telegram_payment_method_owner_enabled(p_provider_code text)
returns boolean language plpgsql stable security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_player_actions_runtime')
    or p_provider_code is null
    or p_provider_code not in ('telebirr','cbe_birr','cbe_bank') then
    raise exception using errcode = '42501',
      message = 'Telegram payment availability is unavailable.';
  end if;
  return exists (
    select 1 from app.owner_deposit_availability all_methods
    join app.owner_provider_deposit_controls method
      on method.provider_code = p_provider_code
    where all_methods.singleton and all_methods.enabled and method.enabled
  );
end;
$$;
alter function app.telegram_payment_method_owner_enabled(text) owner to postgres;
revoke all on function app.telegram_payment_method_owner_enabled(text)
  from public, anon, authenticated, service_role,
    fetanagent_player_actions, fetanagent_player_actions_runtime;
grant execute on function app.telegram_payment_method_owner_enabled(text)
  to fetanagent_player_actions;
comment on function app.telegram_payment_method_owner_enabled(text) is
  'Private read-only Owner Off preflight for Telegram proof intake. Capture and settlement gates remain authoritative.';

-- A method can turn Off after the API read but before a failed CBE v2 HTTP
-- request finishes. Lock the same Owner controls before recording its short
-- unavailable-source session so that Off never accepts that session either.
do $bank_v2_unavailable_owner_gate$
declare
  v_source text := pg_catalog.pg_get_functiondef(
    'app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)'::pg_catalog.regprocedure);
  v_anchor text := '  select * into v_inbound from app.inbound_events inbound';
  v_replacement text :=
    '  perform app.require_owner_deposit_availability();' || E'\n' ||
    '  perform 1 from app.owner_provider_deposit_controls control' || E'\n' ||
    '    where control.provider_code=''cbe_bank'' and control.enabled for share;' || E'\n' ||
    '  if not found then' || E'\n' ||
    '    raise exception ''This payment method is paused by the Owner.'';' || E'\n' ||
    '  end if;' || E'\n' ||
    v_anchor;
begin
  if v_source is null or
    pg_catalog.length(v_source) -
      pg_catalog.length(pg_catalog.replace(v_source,v_anchor,'')) <>
      pg_catalog.length(v_anchor) then
    raise exception 'The CBE Bank unavailable-session boundary changed.';
  end if;
  execute pg_catalog.replace(v_source,v_anchor,v_replacement);
end;
$bank_v2_unavailable_owner_gate$;
commit;
