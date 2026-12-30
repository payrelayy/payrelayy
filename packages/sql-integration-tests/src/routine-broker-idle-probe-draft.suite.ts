import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import { activeCertificate } from './routine-telebirr-execution-broker.suite.js';
import { paidJob, persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';

const signature =
  'app.probe_routine_telebirr_broker_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb,text)';
const path = '/v3/companion/device/routine-deposits:idle-probe';
const hash = () => `sha256:${createHash('sha256').update(randomUUID()).digest('hex')}`;

export function registerRoutineBrokerIdleProbeDraftSqlTests(
  getClient: () => Client,
  getOwnerAuthUserId: () => string,
  getOwnerAdminId: () => string,
  getMigrationsDirectory: () => string,
): void {
  describe('inert routine broker idle probe review draft', () => {
    it('skips genuine idle and observes newly queued work without persistent fixture state', async () => {
      const client = getClient();
      const absent = await client.query<{ absent: boolean }>(
        'select pg_catalog.to_regprocedure($1::text) is null as absent',
        [signature],
      );
      expect(absent.rows).toEqual([{ absent: true }]);
      await client.query('begin');
      try {
        const source = await readFile(
          join(
            getMigrationsDirectory(),
            '..',
            '..',
            'infra',
            'sql',
            'draft-routine-broker-idle-probe-v2.sql',
          ),
          'utf8',
        );
        // Strip the review draft's transaction wrapper so the entire fixture
        // remains rollback-only in the disposable post-cutover database.
        const sql = source.replace(/^begin;\s*$/mu, '').replace(/^commit;\s*$/mu, '');
        expect(sql).not.toBe(source);
        await client.query(`update app.feature_switches set mode = case
          when feature_key in ('payment_verification','deposit_execution')
            then 'live'::app.feature_mode
          else 'disabled'::app.feature_mode end
          where feature_key in ('payment_verification','deposit_execution',
            'private_live_deposit_pilot')`);
        const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
        const certificate = await activeCertificate(client, getOwnerAdminId());
        await client.query(
          `select app.activate_routine_telebirr_execution_transport(
            $1::uuid,$2::uuid,$3::uuid,$4::text)`,
          [
            getOwnerAuthUserId(),
            certificate.certificateId,
            randomUUID(),
            randomBytes(32).toString('hex'),
          ],
        );
        const bridgeSource = await readFile(
          join(
            getMigrationsDirectory(),
            '..',
            '..',
            'apps',
            'companion-device-bridge',
            'src',
            'routine-postgres-runtime.ts',
          ),
          'utf8',
        );
        const template =
          /export const ROUTINE_DEPOSIT_POSTGRES_PREFLIGHT_SQL = `([\s\S]*?)`;/u.exec(
            bridgeSource,
          )?.[1];
        if (!template) throw new Error('The exact broker preflight SQL is missing.');
        const signatures: Record<string, string> = {
          ROUTINE_FUNCTION:
            'app.execute_agent_platform_routine_deposit_command(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)',
          HISTORY_FUNCTION:
            'app.execute_agent_platform_routine_deposit_history_confirmation(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)',
          MODAL_FUNCTION:
            'app.execute_agent_platform_routine_deposit_modal_confirmation(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text,text,jsonb)',
          WINDOW_FUNCTION: 'app.routine_telebirr_pending_history_window(uuid,uuid)',
          IDLE_PROBE_FUNCTION: signature,
        };
        const preflightSql = template.replace(/\$\{([A-Z_]+)\}/gu, (_match, key: string) => {
          const value = signatures[key];
          if (!value) throw new Error('The broker preflight uses an unknown signature.');
          return value;
        });
        expect(preflightSql).not.toContain('${');
        const legacyPreflightSql = preflightSql.replace(
          /[ \t]+and routine\.oid is distinct from\s+pg_catalog\.to_regprocedure\('app\.probe_routine_telebirr_broker_idle_v2\([^']+\)'\)/u,
          '',
        );
        expect(legacyPreflightSql).not.toBe(preflightSql);
        const preflightAsRuntime = async (
          preflight = preflightSql,
        ): Promise<Record<string, boolean>> => {
          await client.query(`set local session authorization
            'fetanagent_routine_deposit_broker_runtime'`);
          try {
            const result = await client.query<Record<string, boolean>>(preflight);
            return result.rows[0]!;
          } finally {
            await client.query('reset session authorization');
          }
        };
        expect(Object.values(await preflightAsRuntime()).every((value) => value === true)).toBe(
          true,
        );
        expect(
          Object.values(await preflightAsRuntime(legacyPreflightSql)).every(
            (value) => value === true,
          ),
        ).toBe(true);
        await client.query(sql);
        const ungranted = await client.query<{ allowed: boolean; text_result: boolean }>(
          `select pg_catalog.has_function_privilege(
              'fetanagent_routine_deposit_broker_runtime', $1::text, 'execute') as allowed,
            routine.prorettype = 'pg_catalog.text'::pg_catalog.regtype as text_result
           from pg_catalog.pg_proc routine
           where routine.oid = pg_catalog.to_regprocedure($1::text)`,
          [signature],
        );
        expect(ungranted.rows).toEqual([{ allowed: false, text_result: true }]);
        expect(Object.values(await preflightAsRuntime()).every((value) => value === true)).toBe(
          true,
        );
        expect(
          Object.values(await preflightAsRuntime(legacyPreflightSql)).every(
            (value) => value === true,
          ),
        ).toBe(true);
        await client.query(`grant execute on function ${signature}
          to fetanagent_routine_deposit_broker`);
        const granted = await client.query<{ allowed: boolean }>(
          `select pg_catalog.has_function_privilege(
            'fetanagent_routine_deposit_broker_runtime', $1::text, 'execute') as allowed`,
          [signature],
        );
        expect(granted.rows).toEqual([{ allowed: true }]);
        expect(Object.values(await preflightAsRuntime()).every((value) => value === true)).toBe(
          true,
        );
        expect((await preflightAsRuntime(legacyPreflightSql)).command_allowed).toBe(false);
        await client.query('savepoint unsafe_catalog');
        await client.query(`alter function ${signature} set statement_timeout = '1s'`);
        expect((await preflightAsRuntime()).probe_grant_safe).toBe(false);
        await client.query('rollback to savepoint unsafe_catalog');
        await client.query('release savepoint unsafe_catalog');
        const assessedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
        const issuedAt = new Date(assessedAt.getTime() - 1000);
        const requestId = `bk2_${issuedAt.getTime()}_${randomBytes(16).toString('base64url')}`;
        const command = {
          contractVersion: 2,
          protocolMode: 'windows_companion_routine_deposit_idle_probe_v2',
          capability: 'kemerbet.deposit.routine.read_only_idle_probe.v2',
          requestId,
          workerInstanceId: randomUUID(),
          expectedPlatformAgentAccountId: policy.accountId,
        };
        const args = [
          hash(),
          hash(),
          randomUUID(),
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          issuedAt,
          new Date(issuedAt.getTime() + 60_000),
          assessedAt,
          certificate.signerKeyId,
          'companion-execution-production-v1',
          hash(),
          JSON.stringify(command),
          path,
        ];
        const call = `select app.probe_routine_telebirr_broker_idle_v2(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,
          $10::text,$11::text,$12::text,$13::jsonb,$14::text
        ) as state`;
        const asRuntime = async (values: unknown[]): Promise<string> => {
          await client.query(`set local session authorization
            'fetanagent_routine_deposit_broker_runtime'`);
          try {
            const result = await client.query<{ state: string }>(call, values);
            return result.rows[0]!.state;
          } finally {
            await client.query('reset session authorization');
          }
        };
        const before = await client.query<{ count: number }>(
          'select count(*)::integer as count from app.routine_telebirr_broker_requests',
        );
        const replayTable = await client.query<{ present: boolean }>(
          "select pg_catalog.to_regclass('app.routine_telebirr_broker_replay_keys') is not null as present",
        );
        const replayBefore = replayTable.rows[0]?.present
          ? await client.query<{ count: number }>(
              'select count(*)::integer as count from app.routine_telebirr_broker_replay_keys',
            )
          : undefined;
        const active = await client.query<{ count: number }>(
          `select count(*)::integer as count from app.deposit_execution_attempts attempt
            where attempt.platform_agent_account_id = $1::uuid
              and (attempt.status in (
                'prepared', 'final_action_fenced', 'reconciliation_required'
              ) or (attempt.status = 'review_required'
                and not attempt.routine_review_isolated))`,
          [policy.accountId],
        );
        expect(active.rows).toEqual([{ count: 0 }]);
        await client.query(`update app.feature_switches set mode = 'disabled'::app.feature_mode
          where feature_key in ('payment_verification','deposit_execution')`);
        expect(await asRuntime(args)).toBe('idle');
        expect(await asRuntime(args)).toBe('idle');
        await client.query('savepoint invalid_probe');
        await client.query(`set local session authorization
          'fetanagent_routine_deposit_broker_runtime'`);
        await expect(
          client.query(call, [
            ...args.slice(0, 12),
            JSON.stringify({ ...command, requestId: `bk2_0_${requestId.slice(-22)}` }),
            path,
          ]),
        ).rejects.toThrow();
        await client.query('rollback to savepoint invalid_probe');
        await client.query('release savepoint invalid_probe');
        await client.query(`update app.feature_switches set mode = 'live'::app.feature_mode
          where feature_key in ('payment_verification','deposit_execution')`);
        expect(await asRuntime(args)).toBe('idle');
        await client.query('savepoint paused_lane');
        await client.query(
          `insert into app.routine_telebirr_runtime_pauses (
          authorization_event_sequence, broker_request_id, reason_code, certificate_id
        ) select event.event_sequence, $1::uuid, 'operator_stopped', $2::uuid
          from app.routine_telebirr_processing_events event
          order by event.event_sequence desc limit 1`,
          [randomUUID(), certificate.certificateId],
        );
        expect(await asRuntime(args)).toBe('idle');
        await client.query('rollback to savepoint paused_lane');
        await client.query('release savepoint paused_lane');
        expect(await asRuntime(args)).toBe('idle');
        await client.query('savepoint revoked_device');
        await client.query(
          `insert into app.agent_platform_companion_device_revocations (
          certificate_id, revocation_request_key, revoked_by_admin_id,
          revoked_at, reason
        ) values ($1::uuid,$2::uuid,$3::uuid,$4::timestamptz,'owner_requested')`,
          [
            certificate.certificateId,
            randomUUID(),
            getOwnerAdminId(),
            new Date(assessedAt.getTime() - 1000),
          ],
        );
        await expect(asRuntime(args)).rejects.toThrow();
        await client.query('rollback to savepoint revoked_device');
        await client.query('release savepoint revoked_device');
        expect(await asRuntime(args)).toBe('idle');
        await paidJob(client, 2501);
        expect(await asRuntime(args)).toBe('work_possible');
        expect(
          (
            await client.query<{ count: number }>(
              'select count(*)::integer as count from app.routine_telebirr_broker_requests',
            )
          ).rows,
        ).toEqual(before.rows);
        if (replayBefore) {
          expect(
            (
              await client.query<{ count: number }>(
                'select count(*)::integer as count from app.routine_telebirr_broker_replay_keys',
              )
            ).rows,
          ).toEqual(replayBefore.rows);
        }
      } finally {
        await client.query('rollback');
      }
      const removed = await client.query<{ absent: boolean }>(
        'select pg_catalog.to_regprocedure($1::text) is null as absent',
        [signature],
      );
      expect(removed.rows).toEqual([{ absent: true }]);
    });
  });
}
