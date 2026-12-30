import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { activeCertificate, digest } from './routine-telebirr-execution-broker.suite.js';

type Batch = {
  scanned: number;
  inserted: number;
  scanned_total: string;
  last_request_id?: string | null;
  last_replay_identity?: string | null;
  complete: boolean;
};

export function registerCompactReplayFingerprintBackfillSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getMigrationsDirectory: () => string,
  createAdminClient: () => Client,
): void {
  describe('bounded historical replay-fingerprint backfill', () => {
    beforeAll(async () => {
      const migrationName = '20261230030000_replay_fingerprint_backfill_batches.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
    });

    it('resumes small batches and covers every existing source row without touching credits', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const legacyBrokerIds = [randomUUID(), randomUUID(), randomUUID()];
      const legacyPlayerIds = [digest(), digest(), digest()];
      await client.query('begin');
      try {
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        await client.query(
          'alter table app.telegram_player_validation_http_replays disable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
        for (const requestId of legacyBrokerIds) {
          await client.query(
            `insert into app.routine_telebirr_broker_requests (
              request_id, http_replay_identity, http_request_body_digest, command_digest,
              certificate_id, operation, command_body, result_body, assessed_at
            ) values ($1::uuid, $2, $3, $4, $5::uuid, 'lease', '{}'::jsonb,
              'null'::jsonb, clock_timestamp())`,
            [requestId, digest(), digest(), digest(), certificateId],
          );
        }
        for (const replayIdentity of legacyPlayerIds) {
          await client.query(
            `insert into app.telegram_player_validation_http_replays (
              replay_identity, request_id, request_body_digest, certificate_id,
              canonical_path, issued_at, expires_at, received_at
            ) select $1, $2, $3, $4::uuid,
              '/v1/companion/device/player-validations:poll', moment,
              moment + interval '1 minute', moment
            from (select date_trunc('milliseconds', clock_timestamp()) as moment) times`,
            [replayIdentity, randomUUID(), digest(), certificateId],
          );
        }
        await client.query(
          'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        await client.query(
          'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }

      const before = await client.query<{
        broker: string;
        player: string;
        claims: string;
        attempts: string;
      }>(
        `select
          (select count(*)::text from app.routine_telebirr_broker_requests) as broker,
          (select count(*)::text from app.telegram_player_validation_http_replays) as player,
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      const missingBefore = await client.query<{ broker: number; player: number }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_requests source
            left join app.routine_telebirr_broker_replay_fingerprints key using (request_id)
            where key.request_id is null) as broker,
          (select count(*)::integer from app.telegram_player_validation_http_replays source
            left join app.telegram_player_validation_http_replay_fingerprints key
              on key.replay_identity = substr(source.replay_identity, 8, 32)::uuid
            where key.replay_identity is null) as player`,
      );
      expect(missingBefore.rows[0]?.broker).toBeGreaterThanOrEqual(3);
      expect(missingBefore.rows[0]?.player).toBeGreaterThanOrEqual(3);

      const brokerFirst = await client.query<Batch>(
        'select * from app.backfill_routine_telebirr_replay_fingerprints_batch(1)',
      );
      const brokerSecond = await client.query<Batch>(
        'select * from app.backfill_routine_telebirr_replay_fingerprints_batch(1)',
      );
      const playerFirst = await client.query<Batch>(
        'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(1)',
      );
      const playerSecond = await client.query<Batch>(
        'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(1)',
      );
      expect(brokerFirst.rows[0]?.scanned).toBe(1);
      expect(brokerSecond.rows[0]?.scanned).toBe(1);
      expect(BigInt(brokerSecond.rows[0]!.scanned_total)).toBe(2n);
      expect(playerFirst.rows[0]?.scanned).toBe(1);
      expect(playerSecond.rows[0]?.scanned).toBe(1);
      expect(BigInt(playerSecond.rows[0]!.scanned_total)).toBe(2n);

      for (const sql of [
        'select * from app.backfill_routine_telebirr_replay_fingerprints_batch(250)',
        'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(250)',
      ]) {
        let finished = false;
        for (let batchNumber = 0; batchNumber < 1000; batchNumber += 1) {
          const result = await client.query<Batch>(sql);
          if (result.rows[0]?.complete) {
            finished = true;
            break;
          }
        }
        expect(finished).toBe(true);
      }

      const after = await client.query<{
        broker: string;
        player: string;
        claims: string;
        attempts: string;
        missing_broker: number;
        missing_player: number;
      }>(
        `select
          (select count(*)::text from app.routine_telebirr_broker_requests) as broker,
          (select count(*)::text from app.telegram_player_validation_http_replays) as player,
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts,
          (select count(*)::integer from app.routine_telebirr_broker_requests source
            left join app.routine_telebirr_broker_replay_fingerprints key using (request_id)
            where key.request_id is null) as missing_broker,
          (select count(*)::integer from app.telegram_player_validation_http_replays source
            left join app.telegram_player_validation_http_replay_fingerprints key
              on key.replay_identity = substr(source.replay_identity, 8, 32)::uuid
            where key.replay_identity is null) as missing_player`,
      );
      expect(after.rows[0]).toMatchObject({
        ...before.rows[0],
        missing_broker: 0,
        missing_player: 0,
      });
      const progress = await client.query<{
        source_name: string;
        scanned_rows: string;
        completed: boolean;
      }>(
        `select source_name, scanned_rows::text,
          completed_at is not null as completed
        from app.replay_fingerprint_backfill_progress order by source_name`,
      );
      expect(progress.rows).toEqual([
        { source_name: 'broker', scanned_rows: before.rows[0]!.broker, completed: true },
        { source_name: 'player_validation', scanned_rows: before.rows[0]!.player, completed: true },
      ]);
      for (const sql of [
        'select * from app.backfill_routine_telebirr_replay_fingerprints_batch(1)',
        'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(1)',
      ]) {
        expect((await client.query<Batch>(sql)).rows[0]).toMatchObject({
          scanned: 0,
          inserted: 0,
          complete: true,
        });
      }
    });

    it('rejects mismatched broker keys atomically', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const requestId = '00000000-0000-0000-0000-000000000001';
      const replayIdentity = digest();
      await client.query('begin');
      try {
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        await client.query(
          `insert into app.routine_telebirr_broker_requests (
            request_id, http_replay_identity, http_request_body_digest, command_digest,
            certificate_id, operation, command_body, result_body, assessed_at
          ) values ($1::uuid, $2, $3, $4, $5::uuid, 'lease', '{}'::jsonb,
            'null'::jsonb, clock_timestamp())`,
          [requestId, replayIdentity, digest(), digest(), certificateId],
        );
        await client.query(
          'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        await client.query(
          `insert into app.routine_telebirr_broker_replay_fingerprints (
            request_id, http_replay_identity, http_request_body_digest, command_digest
          ) select request_id, substr($2, 8, 32)::uuid,
            substr(http_request_body_digest, 8, 32)::uuid,
            substr(command_digest, 8, 32)::uuid
          from app.routine_telebirr_broker_requests where request_id = $1::uuid`,
          [requestId, digest()],
        );
        await client.query(
          `update app.replay_fingerprint_backfill_progress
          set last_broker_request_id = null, completed_at = null,
            scanned_rows = 0, inserted_rows = 0 where source_name = 'broker'`,
        );
        await expect(
          client.query('select * from app.backfill_routine_telebirr_replay_fingerprints_batch(1)'),
        ).rejects.toThrow(/mismatched or missing keys/iu);
      } finally {
        await client.query('rollback');
      }
      expect(
        (
          await client.query<{ count: number }>(
            'select count(*)::integer as count from app.routine_telebirr_broker_requests where request_id = $1::uuid',
            [requestId],
          )
        ).rows[0]?.count,
      ).toBe(0);
    });

    it('fails closed on a historical broker digest-prefix collision', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const sourceDigest = digest();
      const collidingDigest =
        sourceDigest.slice(0, 39) +
        (sourceDigest.slice(39) === '0'.repeat(32) ? '1' : '0').repeat(32);
      expect(collidingDigest).not.toBe(sourceDigest);
      await client.query('begin');
      try {
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        for (const [requestId, replayIdentity] of [
          ['00000000-0000-0000-0000-000000000001', sourceDigest],
          ['00000000-0000-0000-0000-000000000002', collidingDigest],
        ]) {
          await client.query(
            `insert into app.routine_telebirr_broker_requests (
              request_id,http_replay_identity,http_request_body_digest,command_digest,
              certificate_id,operation,command_body,result_body,assessed_at
            ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,
              'null'::jsonb,clock_timestamp())`,
            [requestId, replayIdentity, digest(), digest(), certificateId],
          );
        }
        await client.query(
          'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
        await client.query(
          `update app.replay_fingerprint_backfill_progress
           set last_broker_request_id=null,completed_at=null,scanned_rows=0,
             inserted_rows=0 where source_name='broker'`,
        );
        await client.query('savepoint before_collision');
        await expect(
          client.query('select * from app.backfill_routine_telebirr_replay_fingerprints_batch(2)'),
        ).rejects.toThrow(/mismatched or missing keys/iu);
        await client.query('rollback to savepoint before_collision');
        const state = await client.query<{ scanned: string; keys: number }>(
          `select
            (select scanned_rows::text from app.replay_fingerprint_backfill_progress
              where source_name='broker') as scanned,
            (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
              where request_id in (
                '00000000-0000-0000-0000-000000000001'::uuid,
                '00000000-0000-0000-0000-000000000002'::uuid
              )) as keys`,
        );
        expect(state.rows[0]).toEqual({ scanned: '0', keys: 0 });
      } finally {
        await client.query('rollback');
      }
    });

    it('rejects mismatched Player fingerprints atomically', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const replayIdentity = `sha256:${'0'.repeat(63)}1`;
      await client.query('begin');
      try {
        await client.query(
          'alter table app.telegram_player_validation_http_replays disable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
        await client.query(
          `insert into app.telegram_player_validation_http_replays (
            replay_identity,request_id,request_body_digest,certificate_id,
            canonical_path,issued_at,expires_at,received_at
          ) select $1,$2,$3,$4::uuid,
            '/v1/companion/device/player-validations:poll',moment,
            moment + interval '1 minute',moment
          from (select date_trunc('milliseconds',clock_timestamp()) as moment) times`,
          [replayIdentity, randomUUID(), digest(), certificateId],
        );
        await client.query(
          'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
        await client.query(
          `insert into app.telegram_player_validation_http_replay_fingerprints (
            replay_identity,request_id,request_body_digest
          ) select substr(replay_identity,8,32)::uuid,$2,
            substr(request_body_digest,8,32)::uuid
          from app.telegram_player_validation_http_replays
          where replay_identity=$1`,
          [replayIdentity, randomUUID()],
        );
        await client.query(
          `update app.replay_fingerprint_backfill_progress
           set last_player_replay_identity=null,completed_at=null,scanned_rows=0,
             inserted_rows=0 where source_name='player_validation'`,
        );
        await client.query('savepoint before_mismatch');
        await expect(
          client.query(
            'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(1)',
          ),
        ).rejects.toThrow(/mismatched or missing keys/iu);
        await client.query('rollback to savepoint before_mismatch');
        const state = await client.query<{ scanned: string }>(
          `select scanned_rows::text as scanned
            from app.replay_fingerprint_backfill_progress
            where source_name='player_validation'`,
        );
        expect(state.rows[0]?.scanned).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('serializes a second operator and keeps runtime roles out', async () => {
      const client = getClient();
      const other = createAdminClient();
      await other.connect();
      try {
        await client.query('begin');
        await client.query(
          `select source_name from app.replay_fingerprint_backfill_progress
          where source_name = 'broker' for update`,
        );
        await expect(
          other.query('select * from app.backfill_routine_telebirr_replay_fingerprints_batch(1)'),
        ).rejects.toMatchObject({ code: '55P03' });
      } finally {
        await client.query('rollback');
        await other.end();
      }
      const privileges = await client.query<{
        service_read: boolean;
        broker_execute: boolean;
        bridge_execute: boolean;
      }>(
        `select
          has_table_privilege('service_role', 'app.replay_fingerprint_backfill_progress', 'select')
            as service_read,
          has_function_privilege('fetanagent_routine_deposit_broker_runtime',
            'app.backfill_routine_telebirr_replay_fingerprints_batch(integer)', 'execute')
            as broker_execute,
          has_function_privilege('fetanagent_companion_device_bridge_runtime',
            'app.backfill_telegram_player_validation_replay_fingerprints_batch(integer)', 'execute')
            as bridge_execute`,
      );
      expect(privileges.rows[0]).toEqual({
        service_read: false,
        broker_execute: false,
        bridge_execute: false,
      });
      await expect(
        client.query('select * from app.backfill_routine_telebirr_replay_fingerprints_batch(251)'),
      ).rejects.toThrow(/between 1 and 250/iu);
      await expect(
        client.query(
          'select * from app.backfill_telegram_player_validation_replay_fingerprints_batch(0)',
        ),
      ).rejects.toThrow(/between 1 and 250/iu);
    });
  });
}
