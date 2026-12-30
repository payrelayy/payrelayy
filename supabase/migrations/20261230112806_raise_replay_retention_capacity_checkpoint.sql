-- The 11 GiB pilot checkpoint predates the reviewed 24 GB gp3 disk expansion.
-- Raise only the operator prune checkpoint to 14 GiB. The workflow retains
-- independent 6/5 GiB filesystem reserves, a 32 MiB WAL/run cap, lock checks,
-- and the same 250-row atomic batch. This migration does not delete data.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '1s';
set local statement_timeout = '30s';

do $capacity_revision$
declare
  v_expected record;
  v_function record;
  v_definition text;
  v_new_source text;
begin
  if session_user <> 'postgres' or current_user <> 'postgres' then
    raise exception 'the postgres replay retention operator is required';
  end if;

  for v_expected in
    select * from (values
      ('app.prune_routine_telebirr_replay_payload_batch(integer)',
       '7f89e08b649e3eeb12edb3e00fe89450'),
      ('app.prune_telegram_player_validation_poll_payload_batch(integer)',
       'f90e128c4373bd11d959467f2eff201c')
    ) as expected(signature, source_md5)
  loop
    select p.oid, p.prosrc, p.proowner, p.prosecdef, p.proconfig, p.proacl
      into strict v_function
      from pg_catalog.pg_proc p
      where p.oid = v_expected.signature::pg_catalog.regprocedure;

    if pg_catalog.md5(v_function.prosrc) <> v_expected.source_md5
      or v_function.proowner <> 'postgres'::pg_catalog.regrole
      or not v_function.prosecdef
      or v_function.proconfig is distinct from
         array['search_path=pg_catalog', 'lock_timeout=3s',
               'statement_timeout=20s']::text[]
      or v_function.proacl::text is distinct from '{postgres=X/postgres}'
      or pg_catalog.regexp_count(v_function.prosrc, '11811160064') <> 1
    then
      raise exception 'unexpected replay retention function: %',
        v_expected.signature;
    end if;

    v_definition := pg_catalog.pg_get_functiondef(v_function.oid);
    if pg_catalog.regexp_count(v_definition, '11811160064') <> 1 then
      raise exception 'unexpected replay retention definition: %',
        v_expected.signature;
    end if;
    v_new_source := pg_catalog.replace(v_function.prosrc,
      '11811160064', '15032385536');
    execute pg_catalog.replace(v_definition, '11811160064', '15032385536');

    select p.oid, p.prosrc, p.proowner, p.prosecdef, p.proconfig, p.proacl
      into strict v_function
      from pg_catalog.pg_proc p
      where p.oid = v_expected.signature::pg_catalog.regprocedure;
    if pg_catalog.md5(v_function.prosrc) <> pg_catalog.md5(v_new_source)
      or v_function.proowner <> 'postgres'::pg_catalog.regrole
      or not v_function.prosecdef
      or v_function.proconfig is distinct from
         array['search_path=pg_catalog', 'lock_timeout=3s',
               'statement_timeout=20s']::text[]
      or v_function.proacl::text is distinct from '{postgres=X/postgres}'
    then
      raise exception 'replay retention function changed unexpectedly: %',
        v_expected.signature;
    end if;
  end loop;
end;
$capacity_revision$;
commit;
