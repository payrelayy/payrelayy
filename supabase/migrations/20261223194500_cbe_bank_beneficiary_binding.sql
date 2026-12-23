-- Keep the Telegram submitter for audit and bot replies while the selected
-- eligible Player's customer owns the deposit intent, as on the wallet routes.
-- The bank route must be stopped and its candidate table empty for this cutover.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $preflight$
begin
  if current_user <> 'postgres' or session_user <> 'postgres'
    or (select count(*) <> 1 from app.cbe_bank_route_control
        where singleton and not enabled)
    or exists (select 1 from app.owner_provider_deposit_controls
        where provider_code = 'cbe_bank' and enabled)
    or exists (select 1 from app.cbe_bank_deposit_candidates)
    or exists (select 1 from app.cbe_bank_receipt_observations)
    or exists (select 1 from app.cbe_bank_settlement_lineages) then
    raise exception 'CBE Bank beneficiary cutover requires a stopped, empty route.';
  end if;
end;
$preflight$;

alter table app.cbe_bank_deposit_candidates
  add column beneficiary_customer_id uuid not null
    references app.customers(id) on delete restrict;
alter table app.cbe_bank_deposit_candidates
  drop constraint cbe_bank_deposit_candidates_player_account_id_submitting_c_fkey;
alter table app.cbe_bank_deposit_candidates
  add constraint cbe_bank_candidates_beneficiary_player_fkey
  foreign key (player_account_id, beneficiary_customer_id, platform_id)
  references app.customer_platform_players(id, customer_id, platform_id)
  on delete restrict;
comment on column app.cbe_bank_deposit_candidates.beneficiary_customer_id is
  'Owner of the selected eligible Player; may differ from the Telegram submitter.';

create function pg_temp.patch_reviewed_bank_function(
  p_signature pg_catalog.regprocedure, p_source_sha256 text,
  p_old text[], p_new text[]
) returns void language plpgsql set search_path = pg_catalog, pg_temp as $patch$
declare
  v_source text;
  v_definition text;
  v_expected text;
  v_index integer;
  v_old text;
  v_new text;
begin
  select routine.prosrc, pg_catalog.pg_get_functiondef(routine.oid)
    into v_source, v_definition
    from pg_catalog.pg_proc routine
    where routine.oid = p_signature
      and routine.proowner = 'postgres'::pg_catalog.regrole
      and routine.prosecdef and routine.prokind = 'f';
  if v_source is null
    or pg_catalog.encode(pg_catalog.sha256(
      pg_catalog.convert_to(v_source,'UTF8')),'hex') <> p_source_sha256
    or pg_catalog.cardinality(p_old) <> pg_catalog.cardinality(p_new)
    or pg_catalog.cardinality(p_old) = 0 then
    raise exception 'The reviewed CBE Bank function changed.';
  end if;
  v_expected := v_source;
  for v_index in 1..pg_catalog.cardinality(p_old) loop
    v_old := p_old[v_index];
    v_new := p_new[v_index];
    if v_old is null or v_new is null or v_old = ''
      or pg_catalog.length(v_expected) -
        pg_catalog.length(pg_catalog.replace(v_expected,v_old,''))
        <> pg_catalog.length(v_old) then
      raise exception 'The reviewed CBE Bank patch is not unique.';
    end if;
    v_expected := pg_catalog.replace(v_expected,v_old,v_new);
    v_definition := pg_catalog.replace(v_definition,v_old,v_new);
  end loop;
  execute v_definition;
  if (select routine.prosrc from pg_catalog.pg_proc routine
      where routine.oid = p_signature) is distinct from v_expected then
    raise exception 'The reviewed CBE Bank patch is incomplete.';
  end if;
end;
$patch$;
revoke all on function pg_temp.patch_reviewed_bank_function(
  pg_catalog.regprocedure,text,text[],text[]) from public;

select pg_temp.patch_reviewed_bank_function(
  'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)'::pg_catalog.regprocedure,
  'a5f1e1bffb1132347475b5e5027c41c346708671996426e501bd9856b916d0cb',
  array[
    'or v_player_owner <> v_customer.id or v_player_id <> p_player_id then',
    E'select player.customer_id into v_player_owner from app.customer_platform_players player\n    where player.id = v_boundary.player_account_id for share;',
    'or v_player_owner is distinct from v_customer.id then',
    E'origin_inbound_event_id, origin_identity_id, submitting_customer_id,\n    platform_id',
    E'p_origin_inbound_event_id, v_identity.id, v_customer.id,\n    v_boundary.platform_id'
  ], array[
    E'or v_player_owner is distinct from v_existing.beneficiary_customer_id\n      or v_player_id <> p_player_id then',
    E'select player.customer_id into v_player_owner from app.customer_platform_players player\n    join app.customers beneficiary on beneficiary.id = player.customer_id\n      and beneficiary.status = ''active''\n    where player.id = v_boundary.player_account_id for share of player, beneficiary;',
    'or v_player_owner is null then',
    E'origin_inbound_event_id, origin_identity_id, submitting_customer_id,\n    beneficiary_customer_id, platform_id',
    E'p_origin_inbound_event_id, v_identity.id, v_customer.id,\n    v_player_owner, v_boundary.platform_id'
  ]);

select pg_temp.patch_reviewed_bank_function(
  'app.populate_cbe_bank_intent_snapshot()'::pg_catalog.regprocedure,
  '6e4340c7161745665870a7a1cf8b08eaf893cc7ccedd65add1195bbff093ab5f',
  array['new.customer_id is distinct from v_candidate.submitting_customer_id'],
  array['new.customer_id is distinct from v_candidate.beneficiary_customer_id']);

select pg_temp.patch_reviewed_bank_function(
  'app.finalize_cbe_bank_verified_candidate(uuid)'::pg_catalog.regprocedure,
  'f858e957713f14e6c4e8d35caba6aa9d4aba06bdc99a8c6fc6bb99f1150cab7d',
  array['values(v_intent_id,v_candidate.submitting_customer_id,v_candidate.platform_id,'],
  array['values(v_intent_id,v_candidate.beneficiary_customer_id,v_candidate.platform_id,']);

select pg_temp.patch_reviewed_bank_function(
  'app.assess_cbe_bank_execution_job(uuid)'::pg_catalog.regprocedure,
  '89c68641da40926715e762b381d1d744b78492a16ccd3cd5010daaf3be892e48',
  array['intent.customer_id = candidate.submitting_customer_id'],
  array['intent.customer_id = candidate.beneficiary_customer_id']);

drop function pg_temp.patch_reviewed_bank_function(
  pg_catalog.regprocedure,text,text[],text[]);
commit;
