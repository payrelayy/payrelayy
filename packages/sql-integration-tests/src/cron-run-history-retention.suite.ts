import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

export function registerCronRunHistoryRetentionSqlTests(
  getClient: () => Client,
  getMigrationsDirectory: () => string,
): void {
  describe('bounded pg_cron run history retention', () => {
    beforeAll(async () => {
      const migrationName = '20261230130000_bound_cron_run_history.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
    });

    it('deletes only completed runs older than 30 days in bounded batches', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const existingCron = await client.query<{ present: boolean }>(
          "select to_regclass('cron.job_run_details') is not null as present",
        );
        expect(existingCron.rows[0]?.present).toBe(false);
        await client.query('create schema cron');
        await client.query(
          'create table cron.job_run_details (runid bigint primary key, end_time timestamptz)',
        );
        await client.query(
          `insert into cron.job_run_details(runid,end_time)
           select id, now() - interval '31 days'
           from generate_series(1, 5001) as id`,
        );
        await client.query(
          `insert into cron.job_run_details(runid,end_time) values
           (60000, now() - interval '29 days'), (60001, null)`,
        );

        const allowed = await client.query<{ permitted: boolean }>(
          "select has_function_privilege('anon', 'app.purge_expired_cron_run_history(integer)', 'EXECUTE') as permitted",
        );
        expect(allowed.rows).toEqual([{ permitted: false }]);

        await client.query('savepoint invalid_limit');
        await expect(
          client.query('select app.purge_expired_cron_run_history(5001)'),
        ).rejects.toThrow('Cron history retention limit must be between 1 and 5000.');
        await client.query('rollback to savepoint invalid_limit');

        const first = await client.query<{ deleted: number }>(
          'select app.purge_expired_cron_run_history(5000) as deleted',
        );
        expect(first.rows).toEqual([{ deleted: 5000 }]);
        const second = await client.query<{ deleted: number }>(
          'select app.purge_expired_cron_run_history(5000) as deleted',
        );
        expect(second.rows).toEqual([{ deleted: 1 }]);
        const third = await client.query<{ deleted: number }>(
          'select app.purge_expired_cron_run_history(5000) as deleted',
        );
        expect(third.rows).toEqual([{ deleted: 0 }]);
        const remaining = await client.query<{ runid: string }>(
          'select runid::text from cron.job_run_details order by runid',
        );
        expect(remaining.rows).toEqual([{ runid: '60000' }, { runid: '60001' }]);
      } finally {
        await client.query('rollback');
      }
    }, 120_000);

    it('installs one bounded hourly job and rejects a duplicate', async () => {
      const client = getClient();
      await client.query('create schema cron');
      await client.query(
        'create table cron.job_run_details (runid bigint primary key, end_time timestamptz)',
      );
      await client.query(`
        create table cron.job (
          jobid bigint generated always as identity primary key,
          jobname text not null unique,
          schedule text not null,
          command text not null,
          username text not null,
          active boolean not null
        )
      `);
      await client.query(`
        create function cron.schedule(p_name text, p_schedule text, p_command text)
        returns bigint language plpgsql as $function$
        declare v_jobid bigint;
        begin
          insert into cron.job(jobname, schedule, command, username, active)
          values(p_name, p_schedule, p_command, current_user, true)
          returning jobid into v_jobid;
          return v_jobid;
        end;
        $function$
      `);

      const migrationName = '20261230140000_schedule_bounded_cron_run_history.sql';
      const migrationSource = await readFile(join(getMigrationsDirectory(), migrationName), 'utf8');
      await client.query(migrationSource);
      await client.query('insert into sql_integration.applied_migrations(filename) values($1)', [
        migrationName,
      ]);
      const jobs = await client.query<{
        jobname: string;
        schedule: string;
        command: string;
        username: string;
        active: boolean;
      }>('select jobname, schedule, command, username, active from cron.job');
      expect(jobs.rows).toEqual([
        {
          jobname: 'fetanagent-cron-run-history-retention-v1',
          schedule: '43 * * * *',
          command: 'select app.purge_expired_cron_run_history(5000)',
          username: 'postgres',
          active: true,
        },
      ]);
      await expect(client.query(migrationSource)).rejects.toThrow(
        'The cron history retention job name is already present.',
      );
      await client.query('rollback');
      const jobCount = await client.query<{ count: string }>(
        'select count(*)::text as count from cron.job',
      );
      expect(jobCount.rows).toEqual([{ count: '1' }]);
    });
  });
}
