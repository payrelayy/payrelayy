import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  activeCertificate,
  digest,
  execute,
  leaseCommand,
} from './routine-telebirr-execution-broker.suite.js';
import { paidJob, persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';

const aged = (): Date => new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000);
const lowRequestId = (): ReturnType<typeof randomUUID> =>
  `00000000-0000-4000-8000-${randomUUID().replaceAll('-', '').slice(0, 12)}` as ReturnType<
    typeof randomUUID
  >;

export function registerAtomicReplayPayloadRetentionSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
  createBrokerRuntimeClient: (password: string) => Client,
  createOperatorClient: () => Client,
): void {
  describe('operator-only atomic replay payload retention pilot', () => {
    beforeAll(async () => {
      const migrationName = '20261230040000_atomic_replay_payload_retention_batches.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
      const capacityMigrationName = '20261230112806_raise_replay_retention_capacity_checkpoint.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), capacityMigrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [capacityMigrationName],
      );
      // Player needs a separate index; broker must use its production-existing
      // certificate-and-age index, so never add a broker shortcut in tests.
      await getClient().query(
        `create index concurrently telegram_player_validation_poll_retention_age_request_idx
          on app.telegram_player_validation_http_replays (received_at)
          where canonical_path = '/v1/companion/device/player-validations:poll'`,
      );
    });

    it('raises only the two postgres-only prune checkpoints to 14 GiB', async () => {
      const result = await getClient().query<{
        name: string;
        revised: number;
        former: number;
        security_definer: boolean;
        acl: string;
      }>(`select p.proname as name,
          regexp_count(p.prosrc, '15032385536') as revised,
          regexp_count(p.prosrc, '11811160064') as former,
          p.prosecdef as security_definer, p.proacl::text as acl
        from pg_proc p
        where p.oid in (
          'app.prune_routine_telebirr_replay_payload_batch(integer)'::regprocedure,
          'app.prune_telegram_player_validation_poll_payload_batch(integer)'::regprocedure)
        order by p.proname`);
      expect(result.rows).toEqual([
        {
          name: 'prune_routine_telebirr_replay_payload_batch',
          revised: 1,
          former: 0,
          security_definer: true,
          acl: '{postgres=X/postgres}',
        },
        {
          name: 'prune_telegram_player_validation_poll_payload_batch',
          revised: 1,
          former: 0,
          security_definer: true,
          acl: '{postgres=X/postgres}',
        },
      ]);
    });

    it('mirrors an old broker row before pruning and rejects a real replay without another attempt', async () => {
      const client = getClient();
      const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
      const certificate = await activeCertificate(client, getOwnerAdminId());
      await paidJob(client);
      const password = randomBytes(32).toString('hex');
      await client.query(
        `select app.activate_routine_telebirr_execution_transport(
          $1::uuid,$2::uuid,$3::uuid,$4::text)`,
        [getOwnerAuthUserId(), certificate.certificateId, randomUUID(), password],
      );
      const runtime = createBrokerRuntimeClient(password);
      const requestId = lowRequestId();
      const replayIdentity = digest();
      const bodyDigest = digest();
      const commandDigest = digest();
      try {
        await runtime.connect();
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        try {
          await client.query(
            `insert into app.routine_telebirr_broker_requests (
              request_id, http_replay_identity, http_request_body_digest, command_digest,
              certificate_id, operation, command_body, result_body, assessed_at, completed_at
            ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease',$6::jsonb,'null'::jsonb,$7,$7)`,
            [
              requestId,
              replayIdentity,
              bodyDigest,
              commandDigest,
              certificate.certificateId,
              JSON.stringify(leaseCommand(policy.accountId, requestId)),
              aged(),
            ],
          );
        } finally {
          await client.query(
            'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
          );
        }
        await expect(
          client.query(
            'delete from app.routine_telebirr_broker_requests where request_id=$1::uuid',
            [requestId],
          ),
        ).rejects.toThrow(/Deposit-ledger records must be retained/iu);
        await runtime.query('begin');
        try {
          await runtime.query("select set_config('app.replay_payload_retention_batch','on',true)");
          await expect(
            runtime.query(
              'delete from app.routine_telebirr_broker_requests where request_id=$1::uuid',
              [requestId],
            ),
          ).rejects.toThrow(/permission denied/iu);
        } finally {
          await runtime.query('rollback');
        }
        await expect(
          runtime.query('select * from app.prune_routine_telebirr_replay_payload_batch(1)'),
        ).rejects.toThrow(/permission denied/iu);
        const privilege = await client.query<{ allowed: boolean }>(
          `select pg_catalog.has_function_privilege(
            'service_role',
            'app.prune_routine_telebirr_replay_payload_batch(integer)',
            'execute') as allowed`,
        );
        expect(privilege.rows[0]?.allowed).toBe(false);
        await expect(
          client.query('select * from app.prune_routine_telebirr_replay_payload_batch(251)'),
        ).rejects.toThrow(/batch limit must be between 1 and 250/iu);
        const before = await client.query<{ claims: string; attempts: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        await client.query(
          `update app.replay_payload_retention_progress
            set last_broker_certificate_id=null, last_broker_completed_at=null,
              last_broker_request_id=null,
              sweep_cutoff=null
            where source_name='broker'`,
        );
        await runtime.query("set statement_timeout = '12s'");
        const runtimePid = await runtime.query<{ pid: number }>('select pg_backend_pid() as pid');
        let operatorTransactionOpen = false;
        let replayAttempt: Promise<unknown> | undefined;
        try {
          await client.query('begin');
          operatorTransactionOpen = true;
          const result = await client.query<{
            scanned: number;
            mirrored: number;
            deleted: number;
          }>('select * from app.prune_routine_telebirr_replay_payload_batch(250)');
          expect(result.rows[0]!.scanned).toBeLessThanOrEqual(250);
          expect(result.rows[0]!.mirrored).toBeLessThanOrEqual(result.rows[0]!.deleted);
          const source = await client.query<{ present: boolean }>(
            `select exists (select 1 from app.routine_telebirr_broker_requests
              where request_id=$1::uuid) as present`,
            [requestId],
          );
          expect(source.rows[0]?.present).toBe(false);
          replayAttempt = execute(runtime, certificate, leaseCommand(policy.accountId), {
            replayIdentity,
            bodyDigest: digest(),
            commandDigest: digest(),
            httpRequestId: randomUUID(),
          });
          void replayAttempt.catch(() => undefined);
          let observedWait = false;
          for (let attempt = 0; attempt < 100; attempt += 1) {
            const state = await client.query<{ waiting: boolean }>(
              `select exists (select 1 from pg_stat_activity
                where pid=$1::integer and wait_event_type='Lock') as waiting`,
              [runtimePid.rows[0]!.pid],
            );
            if (state.rows[0]!.waiting) {
              observedWait = true;
              break;
            }
            await client.query('select pg_sleep(0.025)');
          }
          expect(observedWait).toBe(true);
          await client.query('commit');
          operatorTransactionOpen = false;
          await expect(replayAttempt).rejects.toThrow(/replay identity is already bound/iu);
          replayAttempt = undefined;
        } finally {
          if (operatorTransactionOpen) {
            await client.query('rollback');
          }
          if (replayAttempt !== undefined) {
            await Promise.allSettled([replayAttempt]);
          }
        }
        const compact = await client.query<{ count: number }>(
          `select count(*)::integer as count from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid and http_replay_identity=substr($2,8,32)::uuid
              and http_request_body_digest=substr($3,8,32)::uuid
              and command_digest=substr($4,8,32)::uuid`,
          [requestId, replayIdentity, bodyDigest, commandDigest],
        );
        expect(compact.rows[0]?.count).toBe(1);
        const after = await client.query<{ claims: string; attempts: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        expect(after.rows).toEqual(before.rows);
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid,'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('retains young, result-bearing, non-lease, and linked broker records', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
      const ids = [lowRequestId(), lowRequestId(), lowRequestId(), lowRequestId()];
      for (const [index, requestId] of ids.entries()) {
        const timestamp = index === 0 ? new Date() : aged();
        await client.query(
          `insert into app.routine_telebirr_broker_requests (
            request_id, http_replay_identity, http_request_body_digest, command_digest,
            certificate_id, operation, command_body, result_body, assessed_at, completed_at
          ) values ($1::uuid,$2,$3,$4,$5::uuid,$6,'{}'::jsonb,$7::jsonb,$8,$8)`,
          [
            requestId,
            digest(),
            digest(),
            digest(),
            certificate.certificateId,
            index === 2 ? 'fence' : 'lease',
            index === 1 ? JSON.stringify({ phase: 'execute' }) : 'null',
            timestamp,
          ],
        );
      }
      await client.query(
        `insert into app.routine_telebirr_runtime_pauses (
          authorization_event_sequence, broker_request_id, reason_code, certificate_id
        ) select event.event_sequence, $1::uuid, 'operator_stopped', $2::uuid
          from app.routine_telebirr_processing_events event
          where event.authorization_id=$3::uuid`,
        [ids[3], certificate.certificateId, policy.authorityId],
      );
      await client.query(
        `update app.replay_payload_retention_progress
          set last_broker_certificate_id=null, last_broker_completed_at=null,
            last_broker_request_id=null,
            sweep_cutoff=null
          where source_name='broker'`,
      );
      await client.query('select * from app.prune_routine_telebirr_replay_payload_batch(250)');
      const preserved = await client.query<{ count: number }>(
        `select count(*)::integer as count from app.routine_telebirr_broker_requests
          where request_id=any($1::uuid[])`,
        [ids],
      );
      expect(preserved.rows[0]?.count).toBe(4);
      await client.query('begin');
      try {
        await client.query("select set_config('app.replay_payload_retention_batch','on',true)");
        await expect(
          client.query(
            'delete from app.routine_telebirr_broker_requests where request_id=$1::uuid',
            [ids[0]],
          ),
        ).rejects.toThrow(/Deposit-ledger records must be retained/iu);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps the certificate FK and advances equal-time rows across a certificate boundary', async () => {
      const client = getClient();
      const indexState = await client.query<{ existing: boolean; shortcut_absent: boolean }>(
        `select
          exists (select 1 from pg_index i where i.indexrelid =
            'app.routine_telebirr_broker_recent_lease'::regclass
            and i.indisvalid and i.indisready) as existing,
          to_regclass('app.routine_telebirr_replay_retention_age_request_idx')
            is null as shortcut_absent`,
      );
      expect(indexState.rows).toEqual([{ existing: true, shortcut_absent: true }]);
      const certificates = await client.query<{ certificate_id: string }>(
        `select certificate_id::text from app.agent_platform_companion_enrollment_certificates
          order by certificate_id desc limit 2`,
      );
      expect(certificates.rows).toHaveLength(2);
      const lastCertificate = certificates.rows[0]!.certificate_id;
      const previousCertificate = certificates.rows[1]!.certificate_id;
      await client.query('begin');
      try {
        await client.query('set local enable_seqscan=off');
        const plan = await client.query<{ 'QUERY PLAN': string }>(
          `explain select source.request_id from app.routine_telebirr_broker_requests source
            where source.certificate_id=$1::uuid and source.operation='lease'
              and source.result_body='null'::jsonb
              and source.completed_at < clock_timestamp()-interval '7 days'
            order by source.completed_at, source.request_id limit 1 for update`,
          [lastCertificate],
        );
        expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(
          'routine_telebirr_broker_recent_lease',
        );
      } finally {
        await client.query('rollback');
      }
      const insertSql = `insert into app.routine_telebirr_broker_requests (
        request_id, http_replay_identity, http_request_body_digest, command_digest,
        certificate_id, operation, command_body, result_body, assessed_at, completed_at
      ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,'null'::jsonb,$6,$6)`;
      await expect(
        client.query(insertSql, [randomUUID(), digest(), digest(), digest(), null, aged()]),
      ).rejects.toThrow(/null value|not-null/iu);
      await expect(
        client.query(insertSql, [randomUUID(), digest(), digest(), digest(), randomUUID(), aged()]),
      ).rejects.toThrow(/foreign key/iu);
      const sameTime = new Date('2000-01-01T00:00:00.000Z');
      const ids = [randomUUID(), randomUUID()].sort();
      for (const requestId of ids) {
        await client.query(insertSql, [
          requestId,
          digest(),
          digest(),
          digest(),
          lastCertificate,
          sameTime,
        ]);
      }
      await client.query(
        `update app.replay_payload_retention_progress
          set sweep_cutoff=clock_timestamp()-interval '7 days',
            last_broker_certificate_id=$1::uuid,
            last_broker_completed_at=clock_timestamp(),
            last_broker_request_id='ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid
          where source_name='broker'`,
        [previousCertificate],
      );
      for (const requestId of ids) {
        const result = await client.query<{ scanned: number; deleted: number }>(
          'select * from app.prune_routine_telebirr_replay_payload_batch(1)',
        );
        expect(result.rows[0]).toMatchObject({ scanned: 1, deleted: 1 });
        const progress = await client.query<{ certificate_id: string; request_id: string }>(
          `select last_broker_certificate_id::text as certificate_id,
            last_broker_request_id::text as request_id
            from app.replay_payload_retention_progress where source_name='broker'`,
        );
        expect(progress.rows).toEqual([{ certificate_id: lastCertificate, request_id: requestId }]);
      }
      const reserved = await client.query<{ source_count: number; key_count: number }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_requests
            where request_id=any($1::uuid[])) as source_count,
          (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
            where request_id=any($1::uuid[])) as key_count`,
        [ids],
      );
      expect(reserved.rows).toEqual([{ source_count: 0, key_count: 2 }]);
    });

    it('stops pruning if a new cascading broker reference is added', async () => {
      const client = getClient();
      const before = await client.query<{ safe: boolean }>(
        'select app.replay_broker_retention_fk_inventory_safe() as safe',
      );
      expect(before.rows).toEqual([{ safe: true }]);
      await client.query(
        `create table app.replay_retention_unexpected_link (
          id uuid primary key,
          broker_request_id uuid references app.routine_telebirr_broker_requests(request_id)
            on delete cascade
        )`,
      );
      try {
        const changed = await client.query<{ safe: boolean }>(
          'select app.replay_broker_retention_fk_inventory_safe() as safe',
        );
        expect(changed.rows).toEqual([{ safe: false }]);
        await expect(
          client.query('select * from app.prune_routine_telebirr_replay_payload_batch(1)'),
        ).rejects.toThrow(/reference inventory changed/iu);
      } finally {
        await client.query('drop table app.replay_retention_unexpected_link');
      }
      const restored = await client.query<{ safe: boolean }>(
        'select app.replay_broker_retention_fk_inventory_safe() as safe',
      );
      expect(restored.rows).toEqual([{ safe: true }]);
    });

    it('restores source, compact key, and cursor together after a crashed batch transaction', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const requestId = lowRequestId();
      const replayIdentity = digest();
      await client.query(
        'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
      );
      try {
        await client.query(
          `insert into app.routine_telebirr_broker_requests (
            request_id, http_replay_identity, http_request_body_digest, command_digest,
            certificate_id, operation, command_body, result_body, assessed_at, completed_at
          ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,'null'::jsonb,$6,$6)`,
          [requestId, replayIdentity, digest(), digest(), certificate.certificateId, aged()],
        );
      } finally {
        await client.query(
          'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
      }
      await client.query(
        `update app.replay_payload_retention_progress
          set last_broker_certificate_id=null, last_broker_completed_at=null,
            last_broker_request_id=null,
            sweep_cutoff=null
          where source_name='broker'`,
      );
      const before = await client.query<{
        certificate_id: string | null;
        cursor_at: string | null;
        cursor: string | null;
        scanned: string;
        mirrored: string;
        deleted: string;
      }>(
        `select last_broker_certificate_id::text as certificate_id,
          last_broker_completed_at::text as cursor_at,
          last_broker_request_id::text as cursor, scanned_rows::text as scanned,
          mirrored_rows::text as mirrored, deleted_rows::text as deleted
          from app.replay_payload_retention_progress where source_name='broker'`,
      );
      await client.query('begin');
      try {
        await client.query('select * from app.prune_routine_telebirr_replay_payload_batch(250)');
        const inTransaction = await client.query<{ source: boolean; key: boolean }>(
          `select
            exists(select 1 from app.routine_telebirr_broker_requests
              where request_id=$1::uuid) as source,
            exists(select 1 from app.routine_telebirr_broker_replay_fingerprints
              where request_id=$1::uuid) as key`,
          [requestId],
        );
        expect(inTransaction.rows).toEqual([{ source: false, key: true }]);
      } finally {
        // Simulate a connection failure before COMMIT.
        await client.query('rollback');
      }
      const after = await client.query<{ source: boolean; key: boolean }>(
        `select
          exists(select 1 from app.routine_telebirr_broker_requests
            where request_id=$1::uuid) as source,
          exists(select 1 from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid) as key`,
        [requestId],
      );
      expect(after.rows).toEqual([{ source: true, key: false }]);
      const progress = await client.query<{
        certificate_id: string | null;
        cursor_at: string | null;
        cursor: string | null;
        scanned: string;
        mirrored: string;
        deleted: string;
      }>(
        `select last_broker_certificate_id::text as certificate_id,
          last_broker_completed_at::text as cursor_at,
          last_broker_request_id::text as cursor, scanned_rows::text as scanned,
          mirrored_rows::text as mirrored, deleted_rows::text as deleted
          from app.replay_payload_retention_progress where source_name='broker'`,
      );
      expect(progress.rows).toEqual(before.rows);
    });

    it('prunes only covered, old Player polls and retains signed result submissions', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const pollReplay = digest();
      const pollBodyDigest = digest();
      const submitReplay = digest();
      const youngReplay = digest();
      const pollId = `00000000${randomUUID().replaceAll('-', '').slice(0, 8)}`;
      const submitId = `submit_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await client.query(
        'alter table app.telegram_player_validation_http_replays disable trigger telegram_player_validation_http_replays_mirror_fingerprint',
      );
      try {
        await client.query(
          `insert into app.telegram_player_validation_http_replays (
            replay_identity, request_id, request_body_digest, certificate_id,
            canonical_path, issued_at, expires_at, received_at
          ) values ($1,$2,$3,$4::uuid,
            '/v1/companion/device/player-validations:poll',
            $5,$5::timestamptz + interval '1 minute',$5)`,
          [pollReplay, pollId, pollBodyDigest, certificate.certificateId, aged()],
        );
      } finally {
        await client.query(
          'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
      }
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) values ($1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:submit',
          $5,$5::timestamptz + interval '1 minute',$5)`,
        [submitReplay, submitId, digest(), certificate.certificateId, aged()],
      );
      const now = new Date(Math.floor(Date.now() / 1_000) * 1_000);
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) values ($1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:poll',
          $5,$5::timestamptz + interval '1 minute',$5)`,
        [youngReplay, randomUUID(), digest(), certificate.certificateId, now],
      );
      await expect(
        client.query(
          'delete from app.telegram_player_validation_http_replays where replay_identity=$1',
          [pollReplay],
        ),
      ).rejects.toThrow(/append-only/iu);
      await client.query('begin');
      try {
        await client.query("select set_config('app.replay_payload_retention_batch','on',true)");
        await expect(
          client.query(
            'delete from app.telegram_player_validation_http_replays where replay_identity=$1',
            [submitReplay],
          ),
        ).rejects.toThrow(/append-only/iu);
      } finally {
        await client.query('rollback');
      }
      let removed = false;
      for (let batch = 0; batch < 30; batch += 1) {
        await client.query(
          'select * from app.prune_telegram_player_validation_poll_payload_batch(250)',
        );
        const source = await client.query<{ present: boolean }>(
          `select exists (select 1 from app.telegram_player_validation_http_replays
            where replay_identity=$1) as present`,
          [pollReplay],
        );
        if (!source.rows[0]!.present) {
          removed = true;
          break;
        }
      }
      expect(removed).toBe(true);
      const preserved = await client.query<{ submit: boolean; young: boolean; key: boolean }>(
        `select
          exists(select 1 from app.telegram_player_validation_http_replays
            where replay_identity=$1) as submit,
          exists(select 1 from app.telegram_player_validation_http_replays
            where replay_identity=$4) as young,
          exists(select 1 from app.telegram_player_validation_http_replay_fingerprints
            where replay_identity=substr($2,8,32)::uuid and request_id=$3) as key`,
        [submitReplay, pollReplay, pollId, youngReplay],
      );
      expect(preserved.rows).toEqual([{ submit: true, young: true, key: true }]);
      const claimTime = new Date(Math.floor(Date.now() / 1_000) * 1_000);
      const freshIdentity = digest();
      const freshBody = digest();
      const freshRequestId = randomUUID();
      const fresh = await client.query<{ claim_state: string }>(
        `select * from app.claim_telegram_player_validation_assignment(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`,
        [
          freshIdentity,
          freshBody,
          freshRequestId,
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          claimTime,
          new Date(claimTime.getTime() + 60_000),
          claimTime,
          certificate.signerKeyId,
        ],
      );
      expect(fresh.rows).toHaveLength(1);
      const freshAccepted = await client.query<{ inserted: boolean }>(
        `select exists(select 1 from app.telegram_player_validation_http_replays
          where replay_identity=$1 and request_id=$2) as inserted`,
        [freshIdentity, freshRequestId],
      );
      expect(freshAccepted.rows).toEqual([{ inserted: true }]);
      const beforeEffects = await client.query<{ assignments: string; claims: string }>(
        `select
          (select count(*)::text from app.telegram_player_validation_assignments) as assignments,
          (select count(*)::text from app.deposit_payment_claims) as claims`,
      );
      for (const [replayIdentity, bodyDigest, requestId] of [
        [pollReplay, digest(), randomUUID()],
        [digest(), pollBodyDigest, randomUUID()],
        [digest(), digest(), pollId],
      ]) {
        const replay = await client.query(
          `select * from app.claim_telegram_player_validation_assignment(
            $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
            $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`,
          [
            replayIdentity,
            bodyDigest,
            requestId,
            certificate.certificateId,
            certificate.deviceId,
            certificate.deviceKeyId,
            claimTime,
            new Date(claimTime.getTime() + 60_000),
            claimTime,
            certificate.signerKeyId,
          ],
        );
        expect(replay.rows).toEqual([]);
      }
      const afterEffects = await client.query<{ assignments: string; claims: string }>(
        `select
          (select count(*)::text from app.telegram_player_validation_assignments) as assignments,
          (select count(*)::text from app.deposit_payment_claims) as claims`,
      );
      expect(afterEffects.rows).toEqual(beforeEffects.rows);
    });

    it('advances the exact Player cursor through a large equal-time group', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const prefix = `tie_${randomUUID().replaceAll('-', '').slice(0, 10)}_`;
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) select
          'sha256:' || md5($1::text || 'replay' || g::text)
            || md5($1::text || 'replay_tail' || g::text),
          $1::text || lpad(g::text, 4, '0'),
          'sha256:' || md5($1::text || 'body' || g::text)
            || md5($1::text || 'body_tail' || g::text),
          $2::uuid, '/v1/companion/device/player-validations:poll',
          '2000-01-01'::timestamptz,
          '2000-01-01'::timestamptz + interval '1 minute',
          '2000-01-01'::timestamptz
        from generate_series(1,1024) g`,
        [prefix, certificate.certificateId],
      );
      await client.query(
        `update app.replay_payload_retention_progress
          set sweep_cutoff=null, last_player_received_at=null,
            last_player_request_id=null
          where source_name='player_validation'`,
      );
      let deleted = 0;
      for (let batch = 0; batch < 5; batch += 1) {
        const result = await client.query<{ scanned: number; deleted: number }>(
          'select * from app.prune_telegram_player_validation_poll_payload_batch(250)',
        );
        deleted += result.rows[0]!.deleted;
        expect(result.rows[0]!.scanned).toBeLessThanOrEqual(250);
      }
      expect(deleted).toBe(1024);
      const state = await client.query<{ source_count: number; key_count: number }>(
        `select
          (select count(*)::integer from app.telegram_player_validation_http_replays
            where request_id like $1::text || '%') as source_count,
          (select count(*)::integer from app.telegram_player_validation_http_replay_fingerprints
            where request_id like $1::text || '%') as key_count`,
        [prefix],
      );
      expect(state.rows).toEqual([{ source_count: 0, key_count: 1024 }]);
    });

    it('stops a blocked old Player row without moving the cursor', async () => {
      const client = getClient();
      const blocker = createOperatorClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const replayIdentity = digest();
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) values ($1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:poll',
          '1900-01-01'::timestamptz,
          '1900-01-01'::timestamptz + interval '1 minute',
          '1900-01-01'::timestamptz)`,
        [replayIdentity, randomUUID(), digest(), certificate.certificateId],
      );
      await client.query(
        `update app.replay_payload_retention_progress
          set sweep_cutoff=null, last_player_received_at=null,
            last_player_request_id=null
          where source_name='player_validation'`,
      );
      const before = await client.query<{ cutoff: string | null; cursor: string | null }>(
        `select sweep_cutoff::text as cutoff, last_player_request_id as cursor
          from app.replay_payload_retention_progress where source_name='player_validation'`,
      );
      try {
        await blocker.connect();
        await blocker.query('begin');
        await blocker.query(
          `select replay_identity from app.telegram_player_validation_http_replays
            where replay_identity=$1 for update`,
          [replayIdentity],
        );
        await expect(
          client.query(
            'select * from app.prune_telegram_player_validation_poll_payload_batch(250)',
          ),
        ).rejects.toThrow(/lock timeout/iu);
      } finally {
        await blocker.query('rollback').catch(() => undefined);
        await blocker.end().catch(() => undefined);
      }
      const after = await client.query<{ cutoff: string | null; cursor: string | null }>(
        `select sweep_cutoff::text as cutoff, last_player_request_id as cursor
          from app.replay_payload_retention_progress where source_name='player_validation'`,
      );
      expect(after.rows).toEqual(before.rows);
      const source = await client.query<{ present: boolean }>(
        `select exists(select 1 from app.telegram_player_validation_http_replays
          where replay_identity=$1) as present`,
        [replayIdentity],
      );
      expect(source.rows[0]?.present).toBe(true);
    });
  });
}
