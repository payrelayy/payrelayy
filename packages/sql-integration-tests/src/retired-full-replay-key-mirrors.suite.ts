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
import { persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';

const aged = (): Date => new Date(Date.now() - 9 * 24 * 60 * 60 * 1_000);
const sharedPrefix = (value: string): string =>
  `${value.slice(0, 39)}${value.slice(39) === '0'.repeat(32) ? '1' : '0'.repeat(32)}`;

export function registerRetiredFullReplayKeyMirrorsSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
  createBrokerRuntimeClient: (password: string) => Client,
): void {
  describe('retired phase-1 full replay-key mirror writes', () => {
    const oldBroker = {
      requestId: randomUUID(),
      replay: digest(),
      body: digest(),
      command: digest(),
    };
    const oldPlayer = {
      requestId: randomUUID(),
      replay: digest(),
      body: digest(),
    };

    beforeAll(async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      // Emulate rows accepted after phase 1 but before fingerprint mirrors.
      await client.query(
        'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
      );
      try {
        await client.query(
          `insert into app.routine_telebirr_broker_requests (
            request_id, http_replay_identity, http_request_body_digest, command_digest,
            certificate_id, operation, command_body, result_body, assessed_at, completed_at
          ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,
            'null'::jsonb,$6::timestamptz,$6::timestamptz)`,
          [
            oldBroker.requestId,
            oldBroker.replay,
            oldBroker.body,
            oldBroker.command,
            certificate.certificateId,
            aged(),
          ],
        );
      } finally {
        await client.query(
          'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_mirror_replay_fingerprint',
        );
      }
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
            $5::timestamptz,$5::timestamptz + interval '1 minute',$5::timestamptz)`,
          [
            oldPlayer.replay,
            oldPlayer.requestId,
            oldPlayer.body,
            certificate.certificateId,
            aged(),
          ],
        );
      } finally {
        await client.query(
          'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_mirror_fingerprint',
        );
      }
      // Earlier suites reserve orphan full keys to prove phase-1 rejection.
      // Cover those test-only reservations with exact permanent fingerprints
      // before retiring their insert triggers. Production preflight separately
      // measured zero such uncovered rows and the migration fails if any remain.
      await client.query(
        `insert into app.routine_telebirr_broker_replay_fingerprints (
          request_id, http_replay_identity, http_request_body_digest, command_digest
        ) select key.request_id,
          substr(encode(key.http_replay_identity, 'hex'), 1, 32)::uuid,
          substr(encode(key.http_request_body_digest, 'hex'), 1, 32)::uuid,
          substr(encode(key.command_digest, 'hex'), 1, 32)::uuid
        from app.routine_telebirr_broker_replay_keys key
        where not exists (select 1 from app.routine_telebirr_broker_requests source
          where source.request_id=key.request_id)
        on conflict do nothing`,
      );
      await client.query(
        `insert into app.telegram_player_validation_http_replay_fingerprints (
          replay_identity, request_id, request_body_digest
        ) select substr(encode(key.replay_identity, 'hex'), 1, 32)::uuid,
          key.request_id,
          substr(encode(key.request_body_digest, 'hex'), 1, 32)::uuid
        from app.telegram_player_validation_http_replay_keys key
        where not exists (select 1 from app.telegram_player_validation_http_replays source
          where source.request_id=key.request_id)
        on conflict do nothing`,
      );
      const migrationName = '20261230050000_retire_full_replay_key_mirror_writes.sql';
      await client.query(await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'));
      await client.query('insert into sql_integration.applied_migrations(filename) values($1)', [
        migrationName,
      ]);
    });

    it('keeps the fingerprint and source guards active while stopping only full-key writes', async () => {
      const client = getClient();
      const triggers = await client.query<{ tgname: string; tgenabled: string }>(
        `select tgname, tgenabled from pg_trigger
          where (tgrelid, tgname) in (
            ('app.routine_telebirr_broker_requests'::regclass,
              'routine_telebirr_broker_requests_mirror_replay_key'),
            ('app.routine_telebirr_broker_requests'::regclass,
              'routine_telebirr_broker_requests_mirror_replay_fingerprint'),
            ('app.routine_telebirr_broker_requests'::regclass,
              'routine_telebirr_broker_requests_immutable'),
            ('app.telegram_player_validation_http_replays'::regclass,
              'telegram_player_validation_http_replays_mirror_key'),
            ('app.telegram_player_validation_http_replays'::regclass,
              'telegram_player_validation_http_replays_mirror_fingerprint'),
            ('app.telegram_player_validation_http_replays'::regclass,
              'telegram_player_validation_http_replays_immutable'))
          order by tgname`,
      );
      expect(triggers.rows).toHaveLength(6);
      for (const trigger of triggers.rows) {
        expect(trigger.tgenabled).toBe(
          trigger.tgname.endsWith('mirror_key') || trigger.tgname.endsWith('mirror_replay_key')
            ? 'D'
            : 'O',
        );
      }
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const freshBroker = {
        requestId: randomUUID(),
        replay: digest(),
        body: digest(),
        command: digest(),
      };
      const freshPlayer = { requestId: randomUUID(), replay: digest(), body: digest() };
      await client.query(
        `insert into app.routine_telebirr_broker_requests (
          request_id, http_replay_identity, http_request_body_digest, command_digest,
          certificate_id, operation, command_body, result_body, assessed_at
        ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,
          'null'::jsonb,clock_timestamp())`,
        [
          freshBroker.requestId,
          freshBroker.replay,
          freshBroker.body,
          freshBroker.command,
          certificate.certificateId,
        ],
      );
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) select $1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:poll', moment,
          moment + interval '1 minute', moment
        from (select date_trunc('milliseconds', clock_timestamp()) as moment) times`,
        [freshPlayer.replay, freshPlayer.requestId, freshPlayer.body, certificate.certificateId],
      );
      const mirrors = await client.query<{
        broker_fingerprint: number;
        broker_full: number;
        player_fingerprint: number;
        player_full: number;
      }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid) as broker_fingerprint,
          (select count(*)::integer from app.routine_telebirr_broker_replay_keys
            where request_id=$1::uuid) as broker_full,
          (select count(*)::integer from app.telegram_player_validation_http_replay_fingerprints
            where request_id=$2) as player_fingerprint,
          (select count(*)::integer from app.telegram_player_validation_http_replay_keys
            where request_id=$2) as player_full`,
        [freshBroker.requestId, freshPlayer.requestId],
      );
      expect(mirrors.rows[0]).toEqual({
        broker_fingerprint: 1,
        broker_full: 0,
        player_fingerprint: 1,
        player_full: 0,
      });
      expect(
        (
          await client.query(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          )
        ).rows,
      ).toEqual(before.rows);
    });

    it('rejects each independent broker and Player replay identity through the live handlers', async () => {
      const client = getClient();
      const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const password = randomBytes(32).toString('hex');
      await client.query(
        `select app.activate_routine_telebirr_execution_transport(
          $1::uuid,$2::uuid,$3::uuid,$4::text)`,
        [getOwnerAuthUserId(), certificate.certificateId, randomUUID(), password],
      );
      const runtime = createBrokerRuntimeClient(password);
      try {
        await runtime.connect();
        const reserved = {
          requestId: randomUUID(),
          replay: digest(),
          body: digest(),
          command: digest(),
        };
        await client.query(
          `insert into app.routine_telebirr_broker_replay_fingerprints (
            request_id,http_replay_identity,http_request_body_digest,command_digest
          ) values ($1::uuid,substr($2,8,32)::uuid,
            substr($3,8,32)::uuid,substr($4,8,32)::uuid)`,
          [reserved.requestId, reserved.replay, reserved.body, reserved.command],
        );
        const before = await client.query<{ requests: string; claims: string; attempts: string }>(
          `select (select count(*)::text from app.routine_telebirr_broker_requests) as requests,
            (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        const cases = [
          {
            command: leaseCommand(policy.accountId, reserved.requestId),
            replay: digest(),
            body: digest(),
            digest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replay: sharedPrefix(reserved.replay),
            body: digest(),
            digest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replay: digest(),
            body: sharedPrefix(reserved.body),
            digest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replay: digest(),
            body: digest(),
            digest: sharedPrefix(reserved.command),
          },
        ];
        for (const candidate of cases) {
          await expect(
            execute(runtime, certificate, candidate.command, {
              replayIdentity: candidate.replay,
              bodyDigest: candidate.body,
              commandDigest: candidate.digest,
              httpRequestId: randomUUID(),
            }),
          ).rejects.toThrow(/replay identity is already bound/iu);
        }
        expect(
          (
            await client.query(
              `select (select count(*)::text from app.routine_telebirr_broker_requests) as requests,
            (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
            )
          ).rows,
        ).toEqual(before.rows);
        const player = { requestId: randomUUID(), replay: digest(), body: digest() };
        await client.query(
          `insert into app.telegram_player_validation_http_replay_fingerprints (
            replay_identity,request_id,request_body_digest
          ) values (substr($1,8,32)::uuid,$2,substr($3,8,32)::uuid)`,
          [player.replay, player.requestId, player.body],
        );
        const now = new Date(Math.floor(Date.now() / 1000) * 1000);
        for (const candidate of [
          { requestId: player.requestId, replay: digest(), body: digest() },
          { requestId: randomUUID(), replay: sharedPrefix(player.replay), body: digest() },
          { requestId: randomUUID(), replay: digest(), body: sharedPrefix(player.body) },
        ]) {
          const result = await client.query(
            `select * from app.claim_telegram_player_validation_assignment(
              $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
              $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`,
            [
              candidate.replay,
              candidate.body,
              candidate.requestId,
              certificate.certificateId,
              certificate.deviceId,
              certificate.deviceKeyId,
              now,
              new Date(now.getTime() + 60_000),
              now,
              certificate.signerKeyId,
            ],
          );
          expect(result.rows).toEqual([]);
        }
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid,'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('keeps phase-1-only rows until the atomic prune creates exact permanent fingerprints', async () => {
      const client = getClient();
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      const prior = await client.query<{
        broker_source: number;
        broker_full: number;
        broker_fingerprint: number;
        player_source: number;
        player_full: number;
        player_fingerprint: number;
      }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_requests
            where request_id=$1::uuid) as broker_source,
          (select count(*)::integer from app.routine_telebirr_broker_replay_keys
            where request_id=$1::uuid) as broker_full,
          (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid) as broker_fingerprint,
          (select count(*)::integer from app.telegram_player_validation_http_replays
            where request_id=$2) as player_source,
          (select count(*)::integer from app.telegram_player_validation_http_replay_keys
            where request_id=$2) as player_full,
          (select count(*)::integer from app.telegram_player_validation_http_replay_fingerprints
            where request_id=$2) as player_fingerprint`,
        [oldBroker.requestId, oldPlayer.requestId],
      );
      expect(prior.rows[0]).toEqual({
        broker_source: 1,
        broker_full: 1,
        broker_fingerprint: 0,
        player_source: 1,
        player_full: 1,
        player_fingerprint: 0,
      });
      await client.query(
        `update app.replay_payload_retention_progress
          set sweep_cutoff=null, last_broker_certificate_id=null,
            last_broker_completed_at=null, last_broker_request_id=null
          where source_name='broker'`,
      );
      await client.query(
        `update app.replay_payload_retention_progress
          set sweep_cutoff=null, last_player_received_at=null,
            last_player_request_id=null where source_name='player_validation'`,
      );
      await client.query('select * from app.prune_routine_telebirr_replay_payload_batch(250)');
      await client.query(
        'select * from app.prune_telegram_player_validation_poll_payload_batch(250)',
      );
      const after = await client.query<{
        broker_source: number;
        broker_full: number;
        broker_fingerprint: number;
        player_source: number;
        player_full: number;
        player_fingerprint: number;
      }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_requests
            where request_id=$1::uuid) as broker_source,
          (select count(*)::integer from app.routine_telebirr_broker_replay_keys
            where request_id=$1::uuid) as broker_full,
          (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid and http_replay_identity=substr($3,8,32)::uuid
              and http_request_body_digest=substr($4,8,32)::uuid
              and command_digest=substr($5,8,32)::uuid) as broker_fingerprint,
          (select count(*)::integer from app.telegram_player_validation_http_replays
            where request_id=$2) as player_source,
          (select count(*)::integer from app.telegram_player_validation_http_replay_keys
            where request_id=$2) as player_full,
          (select count(*)::integer from app.telegram_player_validation_http_replay_fingerprints
            where request_id=$2 and replay_identity=substr($6,8,32)::uuid
              and request_body_digest=substr($7,8,32)::uuid) as player_fingerprint`,
        [
          oldBroker.requestId,
          oldPlayer.requestId,
          oldBroker.replay,
          oldBroker.body,
          oldBroker.command,
          oldPlayer.replay,
          oldPlayer.body,
        ],
      );
      expect(after.rows[0]).toEqual({
        broker_source: 0,
        broker_full: 1,
        broker_fingerprint: 1,
        player_source: 0,
        player_full: 1,
        player_fingerprint: 1,
      });
      expect(
        (
          await client.query(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          )
        ).rows,
      ).toEqual(before.rows);
    });
  });
}
