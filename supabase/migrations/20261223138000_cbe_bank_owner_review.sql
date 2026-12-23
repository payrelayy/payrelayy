-- Read-only Owner review for bank receipts that cannot be automatically credited.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
alter default privileges for role postgres in schema app
  revoke execute on functions from public;
create function app.list_owner_cbe_bank_review_cases(
  p_actor_auth_user_id uuid,p_limit integer
) returns table (
  candidate_id uuid,reference_ciphertext text,reference_fingerprint text,
  reference_masked text,submitted_at timestamptz,player_id text,
  reason_code text,amount_minor bigint,payment_at timestamptz,
  receiver_masked text
) language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if session_user not in ('postgres','fetanagent_owner_control_runtime')
    or p_actor_auth_user_id is null or p_limit not between 1 and 50
    or not exists (select 1 from app.admin_users owner_user
      where owner_user.auth_user_id = p_actor_auth_user_id
        and owner_user.role = 'owner' and owner_user.status = 'active') then
    raise exception using errcode = '42501', message = 'An active Owner is required.';
  end if;
  return query select candidate.id,candidate.reference_ciphertext,
    candidate.reference_fingerprint,candidate.reference_masked,
    candidate.submitted_at,player.player_id,hold.reason_code,
    observation.amount_minor,observation.occurred_at,
    receiver.account_reference_masked
  from app.cbe_bank_review_holds hold
  join app.cbe_bank_deposit_candidates candidate on candidate.id = hold.candidate_id
  join app.cbe_bank_lookup_jobs job on job.candidate_id = candidate.id
    and job.status = 'held_review'
  join app.customer_platform_players player on player.id = candidate.player_account_id
  left join app.cbe_bank_receipt_observations observation
    on observation.candidate_id = candidate.id
  left join app.receiver_accounts receiver on receiver.id =
    coalesce(observation.receiver_account_id,candidate.receiver_account_id)
  order by hold.recorded_at desc,candidate.id desc
  limit p_limit;
end;
$$;
alter function app.list_owner_cbe_bank_review_cases(uuid,integer) owner to postgres;
revoke all on function app.list_owner_cbe_bank_review_cases(uuid,integer)
  from public, anon, authenticated, service_role,
    fetanagent_owner_control_runtime;
grant execute on function app.list_owner_cbe_bank_review_cases(uuid,integer)
  to fetanagent_owner_control;
commit;
