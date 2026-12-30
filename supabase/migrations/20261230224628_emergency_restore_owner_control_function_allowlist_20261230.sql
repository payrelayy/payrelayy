-- The Owner runtime's exact function allowlist predates these two grants.
-- Revoke them while the compatible route is prepared; the private functions
-- and all held payment records remain available to postgres for review.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $revoke_if_installed$
begin
  if pg_catalog.to_regprocedure(
      'app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)'
    ) is not null then
    revoke execute on function
      app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)
      from fetanagent_owner_control;
  end if;
  if pg_catalog.to_regprocedure(
      'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)'
    ) is not null then
    revoke execute on function
      app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)
      from fetanagent_owner_control;
  end if;
end;
$revoke_if_installed$;
commit;
