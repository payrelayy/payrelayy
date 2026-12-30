-- Prepare the separate, stateless signed Player idle probe. No runtime grant
-- or Companion feature switch is included. Existing v1 one-use state remains.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

do $preflight$
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'Only the postgres operator may prepare the Player idle probe.';
  end if;
  if pg_catalog.to_regclass('app.telegram_player_validation_http_replays') is null
    or pg_catalog.to_regclass('app.telegram_player_validation_requests') is null
    or pg_catalog.to_regclass('app.telegram_player_validation_assignments') is null
    or pg_catalog.to_regprocedure(
      'app.claim_telegram_player_validation_assignment(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'
    ) is null
    or pg_catalog.to_regprocedure('app.require_agent_platform_companion_bridge_session()') is null
  then
    raise exception 'The existing Player validation protocol is unavailable.';
  end if;
  if pg_catalog.to_regprocedure('app.reject_legacy_player_validation_v2_request_id()') is not null
    or pg_catalog.to_regprocedure(
      'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)'
    ) is not null
    or exists (
      select 1 from pg_catalog.pg_trigger existing_trigger
      where existing_trigger.tgrelid = 'app.telegram_player_validation_http_replays'::regclass
        and existing_trigger.tgname = 'telegram_player_validation_http_replays_reject_v2_id'
    )
  then
    raise exception 'The Player idle probe namespace is already installed.';
  end if;
  if not pg_catalog.has_function_privilege(
    'fetanagent_companion_device_bridge_runtime',
    'app.claim_telegram_player_validation_assignment(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
    'EXECUTE'
  ) then
    raise exception 'The existing Player validation bridge grant is unavailable.';
  end if;
end;
$preflight$;

create function app.reject_legacy_player_validation_v2_request_id()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if pg_catalog.left(new.request_id, 4) = 'pv2_' then
    -- Existing v1 handlers catch unique_violation and return a rejected request.
    raise exception using errcode = '23505',
      message = 'The v2 Player idle-probe namespace is not valid on the v1 route.';
  end if;
  return new;
end;
$$;
alter function app.reject_legacy_player_validation_v2_request_id() owner to postgres;
revoke all on function app.reject_legacy_player_validation_v2_request_id()
  from public, anon, authenticated, service_role,
    fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime;
create trigger telegram_player_validation_http_replays_reject_v2_id
  before insert on app.telegram_player_validation_http_replays
  for each row execute function app.reject_legacy_player_validation_v2_request_id();

create function app.probe_telegram_player_validation_idle_v2(
  p_http_replay_identity text, p_http_body_digest text, p_http_request_id text,
  p_certificate_id text, p_device_id text, p_device_key_id text,
  p_request_issued_at timestamptz, p_request_expires_at timestamptz,
  p_assessed_at timestamptz, p_server_signer_key_id text
)
returns table (probe_state text)
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_now timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  v_certificate_id uuid;
  v_certificate app.agent_platform_companion_enrollment_certificates%rowtype;
  v_issued_milliseconds bigint;
begin
  perform app.require_agent_platform_companion_bridge_session();
  if p_http_replay_identity is null or p_http_replay_identity !~ '^sha256:[0-9a-f]{64}$'
    or p_http_body_digest is null or p_http_body_digest !~ '^sha256:[0-9a-f]{64}$'
    or p_http_request_id is null
    or p_http_request_id !~ '^pv2_[0-9]{13}_[A-Za-z0-9_-]{21}[AQgw]$'
    or p_certificate_id is null or p_certificate_id
       !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or p_device_id is null or p_device_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_device_key_id is null or p_device_key_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_server_signer_key_id is null
    or p_server_signer_key_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'
    or p_request_issued_at is null or p_request_expires_at is null or p_assessed_at is null
    or p_request_issued_at <> pg_catalog.date_trunc('milliseconds', p_request_issued_at)
    or p_request_expires_at <= p_request_issued_at
    or p_request_expires_at > p_request_issued_at + interval '1 minute'
    or p_assessed_at < p_request_issued_at or p_assessed_at >= p_request_expires_at
    or p_assessed_at <> pg_catalog.date_trunc('milliseconds', p_assessed_at)
    or p_assessed_at < v_now - interval '30 seconds'
    or p_assessed_at > v_now + interval '30 seconds'
    or p_request_issued_at < '2001-09-09 01:46:40+00'::timestamptz
    or p_request_issued_at >= '2286-11-20 17:46:40+00'::timestamptz
  then
    return;
  end if;
  v_issued_milliseconds := (
    extract(epoch from p_request_issued_at) * 1000)::bigint;
  if pg_catalog.substr(p_http_request_id, 5, 13)
      <> pg_catalog.lpad(v_issued_milliseconds::text, 13, '0') then
    return;
  end if;
  v_certificate_id := p_certificate_id::uuid;
  select certificate.* into v_certificate
    from app.agent_platform_companion_enrollment_certificates certificate
    join app.agent_platform_companion_server_signers signer
      on signer.id = certificate.server_signer_id
    left join app.agent_platform_companion_device_revocations device_revocation
      on device_revocation.certificate_id = certificate.certificate_id
    left join app.agent_platform_companion_server_signer_revocations signer_revocation
      on signer_revocation.server_signer_id = signer.id
   where certificate.certificate_id = v_certificate_id
     and certificate.device_id = p_device_id
     and certificate.device_key_id = p_device_key_id
     and certificate.certificate_signer_key_id = p_server_signer_key_id
     and certificate.valid_from <= p_assessed_at
     and certificate.valid_until > p_assessed_at + interval '30 seconds'
     and signer.signer_key_id = p_server_signer_key_id
     and signer.valid_from <= p_assessed_at
     and signer.valid_until > p_assessed_at
     and device_revocation.certificate_id is null
     and signer_revocation.server_signer_id is null;
  if v_certificate.certificate_id is null then return; end if;

  -- Stateless read-only hint: repeated probes re-evaluate current work.
  -- Any possible work remains unreserved. The client must send a fresh v1
  -- poll, whose permanent audit and one-use assignment path are unchanged.
  if exists (
    select 1 from app.telegram_player_validation_assignments assignment
    where assignment.state in ('claimed', 'signed')
  ) or exists (
    select 1 from app.telegram_player_validation_requests request
    where request.status = 'pending'
  ) then
    return query select 'work_possible'::text;
    return;
  end if;
  return query select 'none'::text;
end;
$$;
alter function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) owner to postgres;
revoke all on function app.probe_telegram_player_validation_idle_v2(
  text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text
) from public, anon, authenticated, service_role,
  fetanagent_companion_device_bridge, fetanagent_companion_device_bridge_runtime;

do $verify$
begin
  if pg_catalog.has_function_privilege(
      'fetanagent_companion_device_bridge_runtime',
      'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
      'EXECUTE'
    ) or pg_catalog.has_function_privilege(
      'fetanagent_companion_device_bridge',
      'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
      'EXECUTE'
    ) then
    raise exception 'The prepared Player idle probe must remain ungranted.';
  end if;
end;
$verify$;
commit;
