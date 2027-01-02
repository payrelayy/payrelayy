import { ONE_WIN_SQL_SIGNATURES } from '@fetanagent/agent-platform-1win/postgres-store';

import { ONE_WIN_CREDIT_DATABASE_ROLE } from './config.js';

export interface OneWinPreflightQuery {
  query<T extends Record<string, unknown>>(
    sql: string,
    values: readonly unknown[],
  ): Promise<{ readonly rows: readonly T[] }>;
}

/** Catalog-only check before any claim. Runtime has four guarded functions and no app data rights. */
export async function assertOneWinCreditDatabaseBoundary(
  client: OneWinPreflightQuery,
): Promise<void> {
  const result = await client.query<{ safe: boolean }>(
    `select
      current_user = $1::text and session_user = current_user
      and exists (
        select 1 from pg_catalog.pg_roles role
        where role.rolname = current_user and role.rolcanlogin
          and not role.rolsuper and not role.rolinherit
          and not role.rolcreatedb and not role.rolcreaterole
          and not role.rolreplication and not role.rolbypassrls
          and role.rolconnlimit = 1
      )
      and pg_catalog.has_schema_privilege(current_user, 'app', 'USAGE')
      and not pg_catalog.has_schema_privilege(current_user, 'app', 'CREATE')
      and not exists (
        select 1 from pg_catalog.pg_class relation
        join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
        where namespace.nspname = 'app' and (
          (relation.relkind = 'S' and pg_catalog.has_sequence_privilege(
            current_user, relation.oid, 'USAGE,SELECT,UPDATE')) or
          (relation.relkind in ('r','p','v','m','f') and (
            pg_catalog.has_table_privilege(current_user, relation.oid,
              'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') or
            pg_catalog.has_any_column_privilege(current_user, relation.oid,
              'SELECT,INSERT,UPDATE,REFERENCES')
          ))
        )
      )
      and not exists (
        select 1 from pg_catalog.unnest($2::text[]) as allowed(signature)
        left join pg_catalog.pg_proc routine
          on routine.oid = pg_catalog.to_regprocedure(allowed.signature)
        left join pg_catalog.pg_roles owner on owner.oid = routine.proowner
        where routine.oid is null or
          not pg_catalog.has_function_privilege(current_user, routine.oid, 'EXECUTE') or
          not routine.prosecdef or routine.prokind <> 'f' or
          routine.proconfig is distinct from array['search_path=pg_catalog, pg_temp']::text[] or
          owner.rolname is distinct from 'postgres'
      )
      and (
        select pg_catalog.count(*) from pg_catalog.pg_proc routine
        join pg_catalog.pg_namespace namespace on namespace.oid = routine.pronamespace
        where namespace.nspname = 'app' and
          pg_catalog.has_function_privilege(current_user, routine.oid, 'EXECUTE')
      ) = pg_catalog.array_length($2::text[], 1) as safe`,
    [ONE_WIN_CREDIT_DATABASE_ROLE, [...ONE_WIN_SQL_SIGNATURES]],
  );
  if (result.rows.length !== 1 || result.rows[0]?.safe !== true)
    throw new Error('1win credit database boundary is unavailable.');
}
