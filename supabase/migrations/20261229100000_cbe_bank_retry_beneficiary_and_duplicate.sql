-- Keep a Telegram submitter distinct from the selected Player's beneficiary
-- during technical-source retries. A different sender or Player must enter the
-- established duplicate intake, which preserves the one-use payment claim.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

create function pg_temp.patch_cbe_bank_retry_function(
  p_signature pg_catalog.regprocedure, p_old text[], p_new text[]
) returns void language plpgsql set search_path = pg_catalog, pg_temp as $patch$
declare
  v_source text;
  v_definition text;
  v_expected text;
  v_index integer;
begin
  select routine.prosrc, pg_catalog.pg_get_functiondef(routine.oid)
    into v_source, v_definition
    from pg_catalog.pg_proc routine
    where routine.oid = p_signature
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and routine.prosecdef and routine.prokind = 'f';
  if v_source is null or pg_catalog.cardinality(p_old) = 0
    or pg_catalog.cardinality(p_old) <> pg_catalog.cardinality(p_new) then
    raise exception 'The reviewed CBE Bank retry function changed.';
  end if;
  v_expected := v_source;
  for v_index in 1..pg_catalog.cardinality(p_old) loop
    if p_old[v_index] is null or p_old[v_index] = ''
      or p_new[v_index] is null
      or pg_catalog.length(v_expected) -
        pg_catalog.length(pg_catalog.replace(v_expected,p_old[v_index],''))
        <> pg_catalog.length(p_old[v_index]) then
      raise exception 'The reviewed CBE Bank retry patch is not unique.';
    end if;
    v_expected := pg_catalog.replace(v_expected,p_old[v_index],p_new[v_index]);
    v_definition := pg_catalog.replace(v_definition,p_old[v_index],p_new[v_index]);
  end loop;
  execute v_definition;
  if (select routine.prosrc from pg_catalog.pg_proc routine
      where routine.oid = p_signature) is distinct from v_expected then
    raise exception 'The reviewed CBE Bank retry patch is incomplete.';
  end if;
end;
$patch$;
revoke all on function pg_temp.patch_cbe_bank_retry_function(
  pg_catalog.regprocedure,text[],text[]) from public;

-- The unavailable-v2 session is only a protected support correlation record.
-- The selected Player may belong to a different active customer than the
-- Telegram submitter. Later binding still requires the exact identity/Player.
select pg_temp.patch_cbe_bank_retry_function(
  'app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)'::pg_catalog.regprocedure,
  array[
    E'select * into v_player from app.customer_platform_players player\n    where player.customer_id=v_identity.customer_id\n      and player.player_id=p_player_id and player.status=''active'';'
  ], array[
    E'select player.* into v_player from app.customer_platform_players player\n    join app.customers beneficiary on beneficiary.id=player.customer_id\n      and beneficiary.status=''active''\n    join app.platforms platform on platform.id=player.platform_id\n      and platform.code=''kemerbet'' and platform.status=''active''\n    where player.player_id=p_player_id and player.status=''active''\n      and player.validation_status=''valid'';'
  ]);

-- The candidate already binds the submitting identity and the beneficiary.
-- Check the Player against the latter, while preserving the identity guard.
select pg_temp.patch_cbe_bank_retry_function(
  'app.resume_telegram_cbe_bank_unavailable_candidate(uuid,text,text,text,text,text)'::pg_catalog.regprocedure,
  array[
    'and player.customer_id=v_identity.customer_id',
    E'  if v_candidate.id is null then return; end if;\n  -- A first v2 link'
  ], array[
    'and player.customer_id=v_candidate.beneficiary_customer_id',
    E'  if v_candidate.id is null then return; end if;\n  -- The original inbound must replay through the base intake, which checks\n  -- its complete semantic HMAC and proof before returning the same candidate.\n  if v_candidate.origin_inbound_event_id=p_origin_inbound_event_id then return; end if;\n  -- A first v2 link'
  ]);

-- The resume helper is for an exact original identity and Player. If it finds
-- another sender's FT, use the ordinary candidate path to classify the
-- duplicate. Only the identity-mismatch exception is delegated; every other
-- retry error stays an error. The exception subtransaction releases its locks.
select pg_temp.patch_cbe_bank_retry_function(
  'app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)'::pg_catalog.regprocedure,
  array[
    'declare v_result record;',
    E'  select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(\n    p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,\n    p_reference_masked,''pdf'',null);\n  if found then'
  ], array[
    E'declare v_result record;\n  v_resume_found boolean:=false;',
    E'  begin\n    select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(\n      p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,\n      p_reference_masked,''pdf'',null);\n    v_resume_found:=found;\n  exception when raise_exception then\n    if sqlerrm<>''The CBE Bank retry identity is unavailable.'' then raise; end if;\n  end;\n  if v_resume_found then'
  ]);

select pg_temp.patch_cbe_bank_retry_function(
  'app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text,text,text)'::pg_catalog.regprocedure,
  array[
    'declare v_result record;',
    E'  select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(\n    p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,\n    p_reference_masked,''v2'',p_v2_token_fingerprint);\n  if found then'
  ], array[
    E'declare v_result record;\n  v_resume_found boolean:=false;',
    E'  begin\n    select * into v_result from app.resume_telegram_cbe_bank_unavailable_candidate(\n      p_origin_inbound_event_id,p_player_id,p_reference_fingerprint,\n      p_reference_masked,''v2'',p_v2_token_fingerprint);\n    v_resume_found:=found;\n  exception when raise_exception then\n    if sqlerrm<>''The CBE Bank retry identity is unavailable.'' then raise; end if;\n  end;\n  if v_resume_found then'
  ]);

drop function pg_temp.patch_cbe_bank_retry_function(
  pg_catalog.regprocedure,text[],text[]);
commit;
