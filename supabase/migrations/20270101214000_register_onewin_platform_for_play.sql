-- Register 1win so the Owner may configure its separate Play destination.
-- This does not activate a credit adapter: the public catalog's code-owned
-- capability remains unavailable, and the financial 1win route is CHECK-off.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

-- A frozen historical KemerBet readiness claim blocks all platform writes,
-- even a new platform outside its code='kemerbet' cohort. Hold the table lock
-- across the exact insert so no other session can use the temporary exception.
lock table app.platforms in access exclusive mode nowait;

do $onewin_platform_registration_preflight$
begin
  if (select count(*) from app.platforms where code = 'kemerbet'
        and display_name = 'KemerBet' and status = 'active') <> 1 then
    raise exception 'The existing KemerBet platform differs from the reviewed row.';
  end if;
  if (select count(*) from pg_catalog.pg_trigger trigger
       where trigger.tgrelid = 'app.platforms'::regclass
         and trigger.tgname = 'platforms_serialize_kemerbet_readiness'
         and trigger.tgenabled = 'O'
         and not trigger.tgisinternal
         and trigger.tgtype = 30
         and trigger.tgfoid =
           'app.serialize_private_owner_kemerbet_readiness_source_mutation()'::regprocedure) <> 1 then
    raise exception 'The exact platform readiness guard is not enabled.';
  end if;
end;
$onewin_platform_registration_preflight$;

alter table app.platforms disable trigger platforms_serialize_kemerbet_readiness;

do $onewin_platform_registration$
begin
  if exists (select 1 from app.platforms where code = 'onewin') then
    raise exception 'The 1win platform already exists; inspect it before registration.';
  end if;
  insert into app.platforms(code, display_name, status)
    values ('onewin', '1win', 'active');
end;
$onewin_platform_registration$;

alter table app.platforms enable trigger platforms_serialize_kemerbet_readiness;

do $onewin_platform_registration_postflight$
begin
  if (select count(*) from app.platforms where code = 'onewin'
        and display_name = '1win' and status = 'active') <> 1
     or (select count(*) from app.platforms where code = 'kemerbet'
        and display_name = 'KemerBet' and status = 'active') <> 1
     or (select count(*) from pg_catalog.pg_trigger trigger
       where trigger.tgrelid = 'app.platforms'::regclass
         and trigger.tgname = 'platforms_serialize_kemerbet_readiness'
         and trigger.tgenabled = 'O'
         and not trigger.tgisinternal
         and trigger.tgtype = 30
         and trigger.tgfoid =
           'app.serialize_private_owner_kemerbet_readiness_source_mutation()'::regprocedure) <> 1 then
    raise exception 'The 1win registration or KemerBet readiness guard differs after insertion.';
  end if;
end;
$onewin_platform_registration_postflight$;

commit;
