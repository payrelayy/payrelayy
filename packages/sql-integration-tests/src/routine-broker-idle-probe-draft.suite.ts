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
  createRuntimeClient: (password: string) => Client,
): void {
  describe('inert routine broker idle probe review draft', () => {
    it('makes no ledger writes, preserves queued work, and has no production grant', async () => {
      const client = getClient();
      const sql = await readFile(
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
      await client.query(sql);
      const grant = await client.query<{ allowed: boolean }>(
        `select has_function_privilege(
          'fetanagent_routine_deposit_broker_runtime', $1::text, 'execute'
        ) as allowed`,
        [signature],
      );
      expect(grant.rows).toEqual([{ allowed: false }]);

      const originalModes = await client.query<{ feature_key: string; mode: string }>(
        `select feature_key, mode::text from app.feature_switches
          where feature_key in ('payment_verification','deposit_execution',
            'private_live_deposit_pilot') order by feature_key`,
      );
      const password = randomBytes(32).toString('hex');
      const runtime = createRuntimeClient(password);
      let activated = false;
      let granted = false;
      try {
        await client.query(
          `update app.feature_switches set mode = case
            when feature_key in ('payment_verification','deposit_execution')
              then 'live'::app.feature_mode
            else 'disabled'::app.feature_mode end
           where feature_key in ('payment_verification','deposit_execution',
             'private_live_deposit_pilot')`,
        );
        const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
        const certificate = await activeCertificate(client, getOwnerAdminId());
        await client.query(
          `select app.activate_routine_telebirr_execution_transport(
            $1::uuid,$2::uuid,$3::uuid,$4::text)`,
          [getOwnerAuthUserId(), certificate.certificateId, randomUUID(), password],
        );
        activated = true;
        await client.query(`grant execute on function ${signature}
          to fetanagent_routine_deposit_broker`);
        granted = true;
        await runtime.connect();
        await client.query(
          `update app.feature_switches set mode = 'disabled'::app.feature_mode
             where feature_key in ('payment_verification','deposit_execution')`,
        );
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
        const call = `select ${signature.slice(0, signature.indexOf('('))}(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,
          $10::text,$11::text,$12::text,$13::jsonb,$14::text
        ) as state`;
        const before = await client.query<{ count: number }>(
          `select count(*)::integer as count from app.routine_telebirr_broker_requests`,
        );
        const active = await client.query<{ count: number }>(
          `select count(*)::integer as count from app.deposit_execution_attempts attempt
            where attempt.platform_agent_account_id = $1::uuid
              and (attempt.status in (
                'prepared', 'final_action_fenced', 'reconciliation_required'
              ) or (attempt.status = 'review_required'
                and not attempt.routine_review_isolated))`,
          [policy.accountId],
        );
        const expectedState = active.rows[0]!.count > 0 ? 'work_possible' : 'idle';
        expect((await runtime.query<{ state: string }>(call, args)).rows).toEqual([
          { state: expectedState },
        ]);
        expect((await runtime.query<{ state: string }>(call, args)).rows).toEqual([
          { state: expectedState },
        ]);
        expect(
          (
            await client.query<{ count: number }>(
              `select count(*)::integer as count from app.routine_telebirr_broker_requests`,
            )
          ).rows,
        ).toEqual(before.rows);
        await expect(
          runtime.query(call, [
            ...args.slice(0, 12),
            JSON.stringify({ ...command, requestId: `bk2_0_${requestId.slice(-22)}` }),
            path,
          ]),
        ).rejects.toThrow();

        await client.query(
          `update app.feature_switches set mode = 'live'::app.feature_mode
             where feature_key in ('payment_verification','deposit_execution')`,
        );
        await paidJob(client, 2501);
        expect((await runtime.query<{ state: string }>(call, args)).rows).toEqual([
          { state: 'work_possible' },
        ]);
        expect(
          (
            await client.query<{ count: number }>(
              `select count(*)::integer as count from app.routine_telebirr_broker_requests`,
            )
          ).rows,
        ).toEqual(before.rows);
      } finally {
        await runtime.end().catch(() => undefined);
        if (activated)
          await client
            .query(
              `select app.disable_routine_telebirr_execution_transport(
            $1::uuid,'operator_requested')`,
              [randomUUID()],
            )
            .catch(() => undefined);
        if (granted)
          await client
            .query(
              `revoke all on function ${signature}
          from fetanagent_routine_deposit_broker`,
            )
            .catch(() => undefined);
        for (const item of originalModes.rows)
          await client.query(
            `update app.feature_switches set mode = $2::app.feature_mode
            where feature_key = $1::text`,
            [item.feature_key, item.mode],
          );
      }
    });
  });
}
