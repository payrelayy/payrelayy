-- Register 1win so the Owner may configure its separate Play destination.
-- This does not activate a credit adapter: the public catalog's code-owned
-- capability remains unavailable, and the financial 1win route is CHECK-off.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $onewin_platform_registration$
begin
  if exists (select 1 from app.platforms where code = 'onewin') then
    raise exception 'The 1win platform already exists; inspect it before registration.';
  end if;
  insert into app.platforms(code, display_name, status)
    values ('onewin', '1win', 'active');
end;
$onewin_platform_registration$;

commit;
