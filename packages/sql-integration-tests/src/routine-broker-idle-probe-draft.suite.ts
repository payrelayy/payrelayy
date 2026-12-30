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
          join(getMigrationsDirectory(), '20261230141000_prepare_routine_broker_idle_probe_v2.sql'),
          'utf8',
        );
        // Strip the preparation migration's transaction wrapper so the entire fixture
        // remains rollback-only in the disposable post-cutover database.
        const sql = source.replace(/^begin;\s*$/mu, '').replace(/^commit;\s*$/mu, '');
        expect(sql).not.toBe(source);
        // The post-cutover compatibility fixture deliberately excludes this
        // later production migration. Install it only in this rollback-only
        // draft test so the v2 guard sees the current production v1 source.
        const livenessSource = await readFile(
          join(getMigrationsDirectory(), '20261223201500_routine_worker_liveness_index_cutoff.sql'),
          'utf8',
        );
        const livenessSql = livenessSource
          .replace(/^begin;\s*$/mu, '')
          .replace(/^commit;\s*$/mu, '');
        await client.query(livenessSql);
        const reviewedSource =
          /v_expected_source constant text := \$source\$([\s\S]*?)\$source\$;/u.exec(sql)?.[1];
        expect(reviewedSource).toBeDefined();
        const reviewedV1 = await client.query<{ source_match: boolean; acl: string | null }>(
          `select routine.prosrc = $1::text as source_match, routine.proacl::text as acl
           from pg_catalog.pg_proc routine
           where routine.oid =
             'app.routine_telebirr_signed_worker_recent(interval)'::pg_catalog.regprocedure`,
          [reviewedSource],
        );
        expect(reviewedV1.rows).toEqual([{ source_match: true, acl: '{postgres=X/postgres}' }]);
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
        // Model a worker whose activation has already been live for minutes.
        // This rollback-only event lets the 45/90-second readers be checked
        // without waiting on wall-clock time or mutating immutable events.
        await client.query(
          `insert into app.routine_telebirr_runtime_events (
          request_key,event_kind,authorization_id,certificate_id,device_id,
          device_key_id,no_money_signer_key_id,execution_signer_key_id,
          platform_agent_account_id,valid_until,recorded_at
        ) select $1::uuid,'activate',activation.authorization_id,
          activation.certificate_id,activation.device_id,activation.device_key_id,
          activation.no_money_signer_key_id,activation.execution_signer_key_id,
          activation.platform_agent_account_id,activation.valid_until,
          pg_catalog.statement_timestamp() - interval '2 minutes'
          from app.routine_telebirr_runtime_events activation
          order by activation.event_sequence desc limit 1`,
          [randomUUID()],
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
        await client.query('savepoint altered_v1_request_boundary');
        await client.query(`alter function
          app.execute_agent_platform_routine_deposit_command(
            text,text,text,text,text,text,timestamptz,timestamptz,
            timestamptz,text,text,text,jsonb
          ) set search_path = public`);
        await expect(client.query(sql)).rejects.toThrow(
          'The v1 broker UUID request boundary changed.',
        );
        await client.query('rollback to savepoint altered_v1_request_boundary');
        await client.query('release savepoint altered_v1_request_boundary');
        expect(
          (
            await client.query<{ absent: boolean }>(
              "select pg_catalog.to_regclass('app.routine_telebirr_worker_heartbeat_v2') is null as absent",
            )
          ).rows,
        ).toEqual([{ absent: true }]);
        await client.query('savepoint altered_v1_liveness_acl');
        await client.query(`grant execute on function
          app.routine_telebirr_signed_worker_recent(interval)
          to fetanagent_routine_deposit_broker_runtime`);
        await expect(client.query(sql)).rejects.toThrow(
          'The reviewed v1 signed-worker liveness definition or ACL changed.',
        );
        await client.query('rollback to savepoint altered_v1_liveness_acl');
        await client.query('release savepoint altered_v1_liveness_acl');
        await client.query('savepoint altered_v1_liveness_source');
        await client.query(`create or replace function
          app.routine_telebirr_signed_worker_recent(p_max_age interval)
          returns boolean language sql volatile security invoker
          set search_path = pg_catalog as $$ select false $$`);
        await expect(client.query(sql)).rejects.toThrow(
          'The reviewed v1 signed-worker liveness definition or ACL changed.',
        );
        await client.query('rollback to savepoint altered_v1_liveness_source');
        await client.query('release savepoint altered_v1_liveness_source');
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
        expect(
          (
            await client.query<{ direct_access: boolean }>(
              `select pg_catalog.has_table_privilege(
            'fetanagent_routine_deposit_broker_runtime',
            'app.routine_telebirr_worker_heartbeat_v2',
            'select,insert,update,delete') as direct_access`,
            )
          ).rows,
        ).toEqual([{ direct_access: false }]);
        expect(
          (
            await client.query<{ owner_allowed: boolean; public_denied: boolean }>(
              `select pg_catalog.has_function_privilege(
              'fetanagent_owner_control_runtime',
              'app.get_owner_system_overview(uuid)', 'execute') as owner_allowed,
            not pg_catalog.has_function_privilege(
              'public', 'app.get_owner_system_overview(uuid)', 'execute') as public_denied`,
            )
          ).rows,
        ).toEqual([{ owner_allowed: true, public_denied: true }]);
        expect(Object.values(await preflightAsRuntime()).every((value) => value === true)).toBe(
          true,
        );
        expect(
          Object.values(await preflightAsRuntime(legacyPreflightSql)).every(
            (value) => value === true,
          ),
        ).toBe(true);
        const readRolloutSql = async (name: string): Promise<string> => {
          const source = await readFile(
            join(getMigrationsDirectory(), '..', '..', 'infra', 'sql', name),
            'utf8',
          );
          const unwrapped = source.replace(/^begin;\s*$/mu, '').replace(/^commit;\s*$/mu, '');
          expect(unwrapped).not.toBe(source);
          return unwrapped;
        };
        const stateSql = await readRolloutSql(
          'production-routine-broker-idle-probe-v2-grant-state.sql',
        );
        const productionGrantSql = await readRolloutSql(
          'production-routine-broker-idle-probe-v2-grant.sql',
        );
        const productionRevokeSql = await readRolloutSql(
          'production-routine-broker-idle-probe-v2-revoke-new-grant.sql',
        );
        const rolloutState = async (): Promise<string> => {
          const results = await client.query<{ grant_state: string }>(stateSql);
          const batches = Array.isArray(results) ? results : [results];
          const selected = batches.find((batch) => batch.command === 'SELECT');
          return selected?.rows[0]?.grant_state ?? 'missing';
        };
        expect(await rolloutState()).toBe('ungranted');
        await client.query('savepoint unrelated_broker_acl');
        await client.query(`grant execute on function ${signature} to public`);
        await expect(rolloutState()).rejects.toThrow(
          'The reviewed broker idle probe catalog or ACL has drifted.',
        );
        await client.query('rollback to savepoint unrelated_broker_acl');
        await client.query('release savepoint unrelated_broker_acl');
        await client.query(productionGrantSql);
        expect(await rolloutState()).toBe('granted');
        await client.query('savepoint duplicate_production_grant');
        await expect(client.query(productionGrantSql)).rejects.toThrow(
          'The reviewed bounded broker probe grant is unavailable.',
        );
        await client.query('rollback to savepoint duplicate_production_grant');
        await client.query('release savepoint duplicate_production_grant');
        await client.query(productionRevokeSql);
        expect(await rolloutState()).toBe('ungranted');
        const grantSource = await readFile(
          join(
            getMigrationsDirectory(),
            '..',
            '..',
            'infra',
            'sql',
            'draft-routine-broker-idle-probe-v2-grant.sql',
          ),
          'utf8',
        );
        const grantSql = grantSource.replace(/^begin;\s*$/mu, '').replace(/^commit;\s*$/mu, '');
        expect(grantSql).not.toBe(grantSource);
        await client.query('savepoint altered_probe_grant_target');
        await client.query(`alter function ${signature}
          set statement_timeout = '1s'`);
        await expect(client.query(grantSql)).rejects.toThrow(
          'The reviewed bounded broker probe grant is unavailable.',
        );
        await client.query('rollback to savepoint altered_probe_grant_target');
        await client.query('release savepoint altered_probe_grant_target');
        await client.query(grantSql);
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
        const issuedAt = new Date();
        const assessedAt = new Date(issuedAt.getTime() + 1);
        const requestId = `bk2_${issuedAt.getTime()}_${randomBytes(16).toString('base64url')}`;
        const command = {
          contractVersion: 2,
          protocolMode: 'windows_companion_routine_deposit_idle_probe_v2',
          capability: 'kemerbet.deposit.routine.bounded_idle_probe.v2',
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
        const freshArgs = (): unknown[] => {
          const currentIssuedAt = new Date();
          return [
            hash(),
            hash(),
            randomUUID(),
            certificate.certificateId,
            certificate.deviceId,
            certificate.deviceKeyId,
            currentIssuedAt,
            new Date(currentIssuedAt.getTime() + 60_000),
            new Date(currentIssuedAt.getTime() + 1),
            certificate.signerKeyId,
            'companion-execution-production-v1',
            hash(),
            JSON.stringify({
              ...command,
              requestId: `bk2_${currentIssuedAt.getTime()}_${randomBytes(16).toString('base64url')}`,
            }),
            path,
          ];
        };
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
        const jobsBeforeV1Namespace = await client.query<{ count: number }>(
          'select count(*)::integer as count from app.deposit_jobs',
        );
        await client.query('savepoint v2_id_on_v1_command');
        const v1Command = {
          contractVersion: 1,
          protocolMode: 'windows_companion_routine_deposit_execution_v1',
          capability: 'kemerbet.deposit.submit.verified_receipt_amount.routine.v1',
          operation: 'lease',
          requestId,
          workerInstanceId: command.workerInstanceId,
          expectedPlatformAgentAccountId: policy.accountId,
        };
        const v1Call = `select app.execute_agent_platform_routine_deposit_command(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,
          $10::text,$11::text,$12::text,$13::jsonb
        )`;
        await client.query(`set local session authorization
          'fetanagent_routine_deposit_broker_runtime'`);
        await expect(
          client.query(v1Call, [...args.slice(0, 12), JSON.stringify(v1Command)]),
        ).rejects.toThrow('The routine broker command is invalid.');
        await client.query('rollback to savepoint v2_id_on_v1_command');
        await client.query('release savepoint v2_id_on_v1_command');
        expect(
          (
            await client.query<{ count: number }>(
              'select count(*)::integer as count from app.routine_telebirr_broker_requests',
            )
          ).rows,
        ).toEqual(before.rows);
        expect(
          (
            await client.query<{ count: number }>(
              'select count(*)::integer as count from app.deposit_jobs',
            )
          ).rows,
        ).toEqual(jobsBeforeV1Namespace.rows);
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
        const firstHeartbeat = await client.query<{
          activation_event_sequence: string;
          certificate_id: string;
          signed_request_issued_at: Date;
          recorded_at: Date;
        }>(`select activation_event_sequence::text, certificate_id,
          signed_request_issued_at, recorded_at
          from app.routine_telebirr_worker_heartbeat_v2`);
        expect(firstHeartbeat.rows).toHaveLength(1);
        expect(firstHeartbeat.rows[0]?.certificate_id).toBe(certificate.certificateId);
        expect(firstHeartbeat.rows[0]?.signed_request_issued_at).toEqual(issuedAt);
        expect(await asRuntime(args)).toBe('idle');
        expect(
          (
            await client.query(`select activation_event_sequence::text,
          certificate_id, signed_request_issued_at, recorded_at
          from app.routine_telebirr_worker_heartbeat_v2`)
          ).rows,
        ).toEqual(firstHeartbeat.rows);
        const live = await client.query<{ recent: boolean; observed: boolean }>(
          `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent,
            app.observe_routine_telebirr_worker_liveness() as observed`,
        );
        expect(live.rows).toEqual([{ recent: true, observed: true }]);
        await client.query(`set local session authorization
          'fetanagent_owner_control_runtime'`);
        try {
          const overview = await client.query<{ seen: Date }>(
            `select (app.get_owner_system_overview($1::uuid)
              ->> 'routineCompanionLastSeenAt')::timestamptz as seen`,
            [getOwnerAuthUserId()],
          );
          expect(overview.rows[0]?.seen).toEqual(issuedAt);
        } finally {
          await client.query('reset session authorization');
        }
        await client.query('savepoint stale_heartbeat');
        await client.query(`update app.routine_telebirr_worker_heartbeat_v2
          set signed_request_issued_at = pg_catalog.statement_timestamp() - interval '46 seconds'`);
        expect(
          (
            await client.query<{ recent: boolean; recent90: boolean; observed: boolean }>(
              `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent,
            app.routine_telebirr_signed_worker_recent(interval '90 seconds') as recent90,
            app.observe_routine_telebirr_worker_liveness() as observed`,
            )
          ).rows,
        ).toEqual([{ recent: false, recent90: true, observed: true }]);
        const olderSeen = (
          await client.query<{ signed_request_issued_at: Date }>(
            'select signed_request_issued_at from app.routine_telebirr_worker_heartbeat_v2',
          )
        ).rows[0]!.signed_request_issued_at;
        await client.query(`set local session authorization
          'fetanagent_owner_control_runtime'`);
        try {
          expect(
            (
              await client.query<{ seen: Date }>(
                `select (app.get_owner_system_overview($1::uuid)
              ->> 'routineCompanionLastSeenAt')::timestamptz as seen`,
                [getOwnerAuthUserId()],
              )
            ).rows[0]?.seen,
          ).toEqual(olderSeen);
        } finally {
          await client.query('reset session authorization');
        }
        await client.query(`update app.routine_telebirr_worker_heartbeat_v2
          set signed_request_issued_at = pg_catalog.statement_timestamp() - interval '91 seconds'`);
        expect(
          (
            await client.query<{ observed: boolean }>(
              'select app.observe_routine_telebirr_worker_liveness() as observed',
            )
          ).rows,
        ).toEqual([{ observed: false }]);
        await client.query(
          `insert into app.routine_telebirr_broker_requests (
          request_id,http_replay_identity,http_request_body_digest,command_digest,
          certificate_id,operation,command_body,result_body,assessed_at
        ) values ($1::uuid,$2::text,$3::text,$4::text,$5::uuid,
          'lease','{}'::jsonb,'null'::jsonb,pg_catalog.statement_timestamp())`,
          [randomUUID(), hash(), hash(), hash(), certificate.certificateId],
        );
        expect(
          (
            await client.query<{ recent: boolean }>(
              `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent`,
            )
          ).rows,
        ).toEqual([{ recent: true }]);
        await client.query('rollback to savepoint stale_heartbeat');
        await client.query('release savepoint stale_heartbeat');
        expect(
          (
            await client.query<{ recent: boolean }>(
              `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent`,
            )
          ).rows,
        ).toEqual([{ recent: true }]);
        await client.query('savepoint rotated_activation');
        await client.query(
          `insert into app.routine_telebirr_runtime_events (
          request_key,event_kind,authorization_id,certificate_id,device_id,
          device_key_id,no_money_signer_key_id,execution_signer_key_id,
          platform_agent_account_id,valid_until,reason_code
        ) select $1::uuid,'disable',activation.authorization_id,
          activation.certificate_id,activation.device_id,activation.device_key_id,
          activation.no_money_signer_key_id,activation.execution_signer_key_id,
          activation.platform_agent_account_id,activation.valid_until,'rotation'
          from app.routine_telebirr_runtime_events activation
          order by activation.event_sequence desc limit 1`,
          [randomUUID()],
        );
        expect(
          (
            await client.query<{ recent: boolean }>(
              `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent`,
            )
          ).rows,
        ).toEqual([{ recent: false }]);
        await client.query('rollback to savepoint rotated_activation');
        await client.query('release savepoint rotated_activation');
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
        await client.query('savepoint expired_probe');
        const staleIssuedAt = new Date(Date.now() - 11_000);
        const staleArgs = [
          ...freshArgs().slice(0, 6),
          staleIssuedAt,
          new Date(staleIssuedAt.getTime() + 60_000),
          new Date(),
          ...args.slice(9, 12),
          JSON.stringify({
            ...command,
            requestId: `bk2_${staleIssuedAt.getTime()}_${randomBytes(16).toString('base64url')}`,
          }),
          path,
        ];
        await expect(asRuntime(staleArgs)).rejects.toThrow();
        await client.query('rollback to savepoint expired_probe');
        await client.query('release savepoint expired_probe');
        expect(
          (
            await client.query<{ signed_request_issued_at: Date }>(
              'select signed_request_issued_at from app.routine_telebirr_worker_heartbeat_v2',
            )
          ).rows[0]?.signed_request_issued_at,
        ).toEqual(issuedAt);
        await client.query(`update app.feature_switches set mode = 'live'::app.feature_mode
          where feature_key in ('payment_verification','deposit_execution')`);
        expect(await asRuntime(freshArgs())).toBe('idle');
        await client.query('savepoint paused_lane');
        await client.query(
          `insert into app.routine_telebirr_runtime_pauses (
          authorization_event_sequence, broker_request_id, reason_code, certificate_id
        ) select event.event_sequence, $1::uuid, 'operator_stopped', $2::uuid
          from app.routine_telebirr_processing_events event
          order by event.event_sequence desc limit 1`,
          [randomUUID(), certificate.certificateId],
        );
        expect(await asRuntime(freshArgs())).toBe('idle');
        await client.query('rollback to savepoint paused_lane');
        await client.query('release savepoint paused_lane');
        expect(await asRuntime(freshArgs())).toBe('idle');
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
        expect(
          (
            await client.query<{ recent: boolean }>(
              `select app.routine_telebirr_signed_worker_recent(interval '45 seconds') as recent`,
            )
          ).rows,
        ).toEqual([{ recent: false }]);
        await expect(asRuntime(freshArgs())).rejects.toThrow();
        await client.query('rollback to savepoint revoked_device');
        await client.query('release savepoint revoked_device');
        expect(await asRuntime(freshArgs())).toBe('idle');
        await paidJob(client, 2501);
        expect(await asRuntime(freshArgs())).toBe('work_possible');
        expect(
          (
            await client.query<{ count: number }>(
              'select count(*)::integer as count from app.routine_telebirr_worker_heartbeat_v2',
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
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
