-- The Owner list visits every wallet submission when finding terminal rows.
-- The History reconciliation predicate can only succeed for an intent in
-- execution_review. Skip its joins for executed and other terminal intents.
-- This changes only the read projection; claims, fences and credit stay intact.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $patch$
declare
  v_definition text := pg_catalog.pg_get_functiondef(
    'app.list_owner_submitted_payments(uuid,text,integer,integer)'::pg_catalog.regprocedure);
  v_history_definition text := pg_catalog.pg_get_functiondef(
    'app.owner_history_approved_credit(uuid)'::pg_catalog.regprocedure);
  v_old text := 'case when app.owner_history_approved_credit(intent.id)';
  v_new text :=
    'case when intent.status = ''execution_review'' and app.owner_history_approved_credit(intent.id)';
begin
  if pg_catalog.strpos(v_definition, v_new) > 0 then
    return;
  end if;
  if v_definition is null or v_history_definition is null
    or pg_catalog.strpos(v_history_definition,
      'intent.status = ''execution_review''') = 0
    or (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition,v_old,'')))
        <> pg_catalog.length(v_old) then
    raise exception 'Owner submitted-payment History predicate changed before optimization.';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end;
$patch$;

commit;
