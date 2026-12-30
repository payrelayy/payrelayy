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

const forcedPrefixCollision = (value: string): string =>
  `${value.slice(0, 39)}${value.slice(39) === '0'.repeat(32) ? '1' : '0'.repeat(32)}`;

export function registerCompactReplayFingerprintsSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
  createBrokerRuntimeClient: (password: string) => Client,
): void {
  describe('fail-closed compact replay fingerprints', () => {
    beforeAll(async () => {
      const migrationName = '20261230020000_compact_replay_fingerprints.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
    });

    it('mirrors every independent key without changing a payment claim', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      const brokerId = randomUUID();
      const brokerReplay = digest();
      const brokerBody = digest();
      const brokerCommand = digest();
      await client.query(
        `insert into app.routine_telebirr_broker_requests (
          request_id, http_replay_identity, http_request_body_digest, command_digest,
          certificate_id, operation, command_body, result_body, assessed_at
        ) values ($1::uuid,$2,$3,$4,$5::uuid,'lease','{}'::jsonb,'null'::jsonb,
          clock_timestamp())`,
        [brokerId, brokerReplay, brokerBody, brokerCommand, certificate.certificateId],
      );
      const playerReplay = digest();
      const playerBody = digest();
      const playerId = randomUUID();
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) select $1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:poll', moment,
          moment + interval '1 minute', moment
        from (select date_trunc('milliseconds', clock_timestamp()) as moment) times`,
        [playerReplay, playerId, playerBody, certificate.certificateId],
      );
      const mirrored = await client.query<{ broker: number; player: number }>(
        `select
          (select count(*)::integer from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid and http_replay_identity=substr($2,8,32)::uuid
              and http_request_body_digest=substr($3,8,32)::uuid
              and command_digest=substr($4,8,32)::uuid) as broker,
          (select count(*)::integer from app.telegram_player_validation_http_replay_fingerprints
            where request_id=$5 and replay_identity=substr($6,8,32)::uuid
              and request_body_digest=substr($7,8,32)::uuid) as player`,
        [brokerId, brokerReplay, brokerBody, brokerCommand, playerId, playerReplay, playerBody],
      );
      expect(mirrored.rows[0]).toEqual({ broker: 1, player: 1 });
      expect(
        (
          await client.query<{ claims: string; attempts: string }>(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
              (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          )
        ).rows,
      ).toEqual(before.rows);
    });

    it('rejects a deliberately shared 128-bit prefix before a broker lease', async () => {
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
        const reservedId = randomUUID();
        const reservedReplay = digest();
        const reservedBody = digest();
        const reservedCommand = digest();
        await client.query(
          `insert into app.routine_telebirr_broker_replay_fingerprints (
            request_id,http_replay_identity,http_request_body_digest,command_digest
          ) values ($1::uuid,substr($2,8,32)::uuid,
            substr($3,8,32)::uuid,substr($4,8,32)::uuid)`,
          [reservedId, reservedReplay, reservedBody, reservedCommand],
        );
        const before = await client.query<{ requests: string; claims: string; attempts: string }>(
          `select (select count(*)::text from app.routine_telebirr_broker_requests) as requests,
            (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        const cases = [
          {
            command: leaseCommand(policy.accountId, reservedId),
            replayIdentity: digest(),
            bodyDigest: digest(),
            commandDigest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity: forcedPrefixCollision(reservedReplay),
            bodyDigest: digest(),
            commandDigest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity: digest(),
            bodyDigest: forcedPrefixCollision(reservedBody),
            commandDigest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity: digest(),
            bodyDigest: digest(),
            commandDigest: forcedPrefixCollision(reservedCommand),
          },
        ];
        for (const candidate of cases) {
          await expect(
            execute(runtime, certificate, candidate.command, {
              replayIdentity: candidate.replayIdentity,
              bodyDigest: candidate.bodyDigest,
              commandDigest: candidate.commandDigest,
              httpRequestId: randomUUID(),
            }),
          ).rejects.toThrow(/replay identity is already bound/iu);
        }
        expect(
          (
            await client.query<{ requests: string; claims: string; attempts: string }>(
              `select (select count(*)::text from app.routine_telebirr_broker_requests) as requests,
                (select count(*)::text from app.deposit_payment_claims) as claims,
                (select count(*)::text from app.deposit_execution_attempts) as attempts`,
            )
          ).rows,
        ).toEqual(before.rows);
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid,'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('rejects a Player HTTP prefix collision before recording a poll', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const reservedId = randomUUID();
      const reservedReplay = digest();
      const reservedBody = digest();
      await client.query(
        `insert into app.telegram_player_validation_http_replay_fingerprints (
          replay_identity,request_id,request_body_digest
        ) values (substr($1,8,32)::uuid,$2,substr($3,8,32)::uuid)`,
        [reservedReplay, reservedId, reservedBody],
      );
      const now = new Date(Math.floor(Date.now() / 1000) * 1000);
      const cases = [
        { requestId: reservedId, replay: digest(), body: digest() },
        {
          requestId: randomUUID(),
          replay: forcedPrefixCollision(reservedReplay),
          body: digest(),
        },
        {
          requestId: randomUUID(),
          replay: digest(),
          body: forcedPrefixCollision(reservedBody),
        },
      ];
      for (const candidate of cases) {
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
        expect(
          (
            await client.query<{ count: number }>(
              `select count(*)::integer as count from app.telegram_player_validation_http_replays
                where request_id=$1`,
              [candidate.requestId],
            )
          ).rows[0]?.count,
        ).toBe(0);
      }
    });

    it('keeps fingerprints private, immutable, and outside runtime role grants', async () => {
      const client = getClient();
      const result = await client.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
        service_read: boolean;
        broker_write: boolean;
        bridge_write: boolean;
      }>(
        `select relrowsecurity, relforcerowsecurity,
          has_table_privilege('service_role',oid,'select') as service_read,
          has_table_privilege('fetanagent_routine_deposit_broker_runtime',oid,'insert')
            as broker_write,
          has_table_privilege('fetanagent_companion_device_bridge_runtime',oid,'insert')
            as bridge_write
        from pg_class where relnamespace='app'::regnamespace
          and relname in ('routine_telebirr_broker_replay_fingerprints',
            'telegram_player_validation_http_replay_fingerprints')`,
      );
      expect(result.rows).toHaveLength(2);
      for (const row of result.rows) {
        expect(row).toEqual({
          relrowsecurity: true,
          relforcerowsecurity: true,
          service_read: false,
          broker_write: false,
          bridge_write: false,
        });
      }
      await expect(
        client.query('delete from app.routine_telebirr_broker_replay_fingerprints'),
      ).rejects.toThrow(/must be retained/iu);
    });
  });
}
