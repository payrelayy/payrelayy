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

const hex = (value: string): string => value.slice('sha256:'.length);

export function registerCompactReplayKeyMirrorsSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
  createBrokerRuntimeClient: (password: string) => Client,
): void {
  describe('compact replay-key mirrors', () => {
    beforeAll(async () => {
      const migrationName = '20261230010000_compact_replay_key_mirrors.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
    });

    it('mirrors an idle lease issued by the live broker without creating a credit', async () => {
      const client = getClient();
      const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const password = randomBytes(32).toString('hex');
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      await client.query(
        `select app.activate_routine_telebirr_execution_transport(
          $1::uuid, $2::uuid, $3::uuid, $4::text)`,
        [getOwnerAuthUserId(), certificate.certificateId, randomUUID(), password],
      );
      const runtime = createBrokerRuntimeClient(password);
      try {
        await runtime.connect();
        const command = leaseCommand(policy.accountId);
        const first = await execute(runtime, certificate, command);
        expect(first.result).toBeNull();
        expect((await execute(runtime, certificate, command, first.identities)).result).toBeNull();
        const mirrored = await client.query<{ source_count: number; mirror_count: number }>(
          `select
            (select count(*)::integer from app.routine_telebirr_broker_requests
              where request_id = $1::uuid) as source_count,
            (select count(*)::integer from app.routine_telebirr_broker_replay_keys
              where request_id = $1::uuid
                and http_replay_identity = decode($2, 'hex')
                and http_request_body_digest = decode($3, 'hex')
                and command_digest = decode($4, 'hex')) as mirror_count`,
          [
            command.requestId,
            hex(first.identities.replayIdentity),
            hex(first.identities.bodyDigest),
            hex(first.identities.commandDigest),
          ],
        );
        expect(mirrored.rows).toEqual([{ source_count: 1, mirror_count: 1 }]);
        expect(
          (
            await client.query<{ claims: string; attempts: string }>(
              `select (select count(*)::text from app.deposit_payment_claims) as claims,
                (select count(*)::text from app.deposit_execution_attempts) as attempts`,
            )
          ).rows,
        ).toEqual(before.rows);
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid, 'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('mirrors a live Player validation poll without touching payment claims', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const certificate = await activeCertificate(client, getOwnerAdminId());
        const requestId = randomUUID();
        const replayIdentity = digest();
        const bodyDigest = digest();
        const now = new Date(Math.floor(Date.now() / 1000) * 1000);
        const before = await client.query<{ claims: string }>(
          'select count(*)::text as claims from app.deposit_payment_claims',
        );
        await client.query(
          `select * from app.claim_telegram_player_validation_assignment(
            $1::text, $2::text, $3::text, $4::text, $5::text, $6::text,
            $7::timestamptz, $8::timestamptz, $9::timestamptz, $10::text)`,
          [
            replayIdentity,
            bodyDigest,
            requestId,
            certificate.certificateId,
            certificate.deviceId,
            certificate.deviceKeyId,
            now,
            new Date(now.getTime() + 60_000),
            now,
            certificate.signerKeyId,
          ],
        );
        const mirrored = await client.query<{ source_count: number; mirror_count: number }>(
          `select
            (select count(*)::integer from app.telegram_player_validation_http_replays
              where request_id = $1) as source_count,
            (select count(*)::integer from app.telegram_player_validation_http_replay_keys
              where request_id = $1 and replay_identity = decode($2, 'hex')
                and request_body_digest = decode($3, 'hex')) as mirror_count`,
          [requestId, hex(replayIdentity), hex(bodyDigest)],
        );
        expect(mirrored.rows).toEqual([{ source_count: 1, mirror_count: 1 }]);
        expect(
          (
            await client.query<{ claims: string }>(
              'select count(*)::text as claims from app.deposit_payment_claims',
            )
          ).rows,
        ).toEqual(before.rows);
      } finally {
        await client.query('rollback');
      }
    });
    it('mirrors new broker requests atomically and keeps older keys reserved', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const requestId = randomUUID();
      const replayIdentity = digest();
      const bodyDigest = digest();
      const commandDigest = digest();
      await client.query(
        `insert into app.routine_telebirr_broker_requests (
          request_id, http_replay_identity, http_request_body_digest, command_digest,
          certificate_id, operation, command_body, result_body, assessed_at
        ) values ($1::uuid, $2, $3, $4, $5::uuid, 'lease', '{}'::jsonb,
          'null'::jsonb, clock_timestamp())`,
        [requestId, replayIdentity, bodyDigest, commandDigest, certificateId],
      );
      const mirrored = await client.query<{
        request_id: string;
        replay_hex: string;
        body_hex: string;
        command_hex: string;
        certificate_id: string;
        operation: string;
        same_time: boolean;
      }>(
        `select keys.request_id, encode(keys.http_replay_identity, 'hex') as replay_hex,
          encode(keys.http_request_body_digest, 'hex') as body_hex,
          encode(keys.command_digest, 'hex') as command_hex,
          keys.certificate_id, keys.operation,
          keys.completed_at = source.completed_at as same_time
        from app.routine_telebirr_broker_replay_keys keys
        join app.routine_telebirr_broker_requests source using (request_id)
        where keys.request_id = $1::uuid`,
        [requestId],
      );
      expect(mirrored.rows).toEqual([
        {
          request_id: requestId,
          replay_hex: hex(replayIdentity),
          body_hex: hex(bodyDigest),
          command_hex: hex(commandDigest),
          certificate_id: certificateId,
          operation: 'lease',
          same_time: true,
        },
      ]);

      const reservedRequestId = randomUUID();
      const reservedIdentity = digest();
      await client.query(
        `insert into app.routine_telebirr_broker_replay_keys (
          request_id, http_replay_identity, http_request_body_digest,
          command_digest, certificate_id, operation, completed_at
        ) values ($1::uuid, decode($2, 'hex'), decode($3, 'hex'),
          decode($4, 'hex'), $5::uuid, 'lease', clock_timestamp())`,
        [reservedRequestId, hex(reservedIdentity), hex(digest()), hex(digest()), certificateId],
      );
      const blockedRequestId = randomUUID();
      await expect(
        client.query(
          `insert into app.routine_telebirr_broker_requests (
            request_id, http_replay_identity, http_request_body_digest, command_digest,
            certificate_id, operation, command_body, result_body, assessed_at
          ) values ($1::uuid, $2, $3, $4, $5::uuid, 'lease', '{}'::jsonb,
            'null'::jsonb, clock_timestamp())`,
          [blockedRequestId, reservedIdentity, digest(), digest(), certificateId],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      expect(
        (
          await client.query<{ count: number }>(
            `select count(*)::integer as count from app.routine_telebirr_broker_requests
            where request_id = $1::uuid`,
            [blockedRequestId],
          )
        ).rows[0]?.count,
      ).toBe(0);
      await expect(
        client.query(
          `delete from app.routine_telebirr_broker_replay_keys where request_id = $1::uuid`,
          [requestId],
        ),
      ).rejects.toThrow(/must be retained/iu);
    });

    it('mirrors Player validation HTTP requests and rejects a reserved replay', async () => {
      const client = getClient();
      const { certificateId } = await activeCertificate(client, getOwnerAdminId());
      const requestId = randomUUID();
      const replayIdentity = digest();
      const bodyDigest = digest();
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) select $1, $2, $3, $4::uuid,
          '/v1/companion/device/player-validations:poll', moment,
          moment + interval '1 minute', moment
        from (select date_trunc('milliseconds', clock_timestamp()) as moment) times`,
        [replayIdentity, requestId, bodyDigest, certificateId],
      );
      const mirrored = await client.query<{
        replay_hex: string;
        request_id: string;
        body_hex: string;
        certificate_id: string;
        canonical_path: string;
        same_time: boolean;
      }>(
        `select encode(keys.replay_identity, 'hex') as replay_hex, keys.request_id,
          encode(keys.request_body_digest, 'hex') as body_hex,
          keys.certificate_id, keys.canonical_path,
          keys.received_at = source.received_at as same_time
        from app.telegram_player_validation_http_replay_keys keys
        join app.telegram_player_validation_http_replays source
          on keys.request_id = source.request_id
        where source.request_id = $1`,
        [requestId],
      );
      expect(mirrored.rows).toEqual([
        {
          replay_hex: hex(replayIdentity),
          request_id: requestId,
          body_hex: hex(bodyDigest),
          certificate_id: certificateId,
          canonical_path: '/v1/companion/device/player-validations:poll',
          same_time: true,
        },
      ]);

      const reservedIdentity = digest();
      await client.query(
        `insert into app.telegram_player_validation_http_replay_keys (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, received_at
        ) values (decode($1, 'hex'), $2, decode($3, 'hex'), $4::uuid,
          '/v1/companion/device/player-validations:submit', clock_timestamp())`,
        [hex(reservedIdentity), randomUUID(), hex(digest()), certificateId],
      );
      const blockedRequestId = randomUUID();
      await expect(
        client.query(
          `insert into app.telegram_player_validation_http_replays (
            replay_identity, request_id, request_body_digest, certificate_id,
            canonical_path, issued_at, expires_at, received_at
          ) select $1, $2, $3, $4::uuid,
            '/v1/companion/device/player-validations:submit', moment,
            moment + interval '1 minute', moment
          from (select date_trunc('milliseconds', clock_timestamp()) as moment) times`,
          [reservedIdentity, blockedRequestId, digest(), certificateId],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      expect(
        (
          await client.query<{ count: number }>(
            `select count(*)::integer as count from app.telegram_player_validation_http_replays
            where request_id = $1`,
            [blockedRequestId],
          )
        ).rows[0]?.count,
      ).toBe(0);
      await expect(
        client.query(
          `update app.telegram_player_validation_http_replay_keys set request_id = $1
          where request_id = $2`,
          [randomUUID(), requestId],
        ),
      ).rejects.toThrow(/append-only|cannot|mutation|immutable/iu);
    });

    it('keeps both mirrors private and append-only', async () => {
      const client = getClient();
      const relations = await client.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
        service_read: boolean;
        broker_write: boolean;
        bridge_write: boolean;
        mirror_trigger_enabled: boolean;
        immutable_trigger_enabled: boolean;
        truncate_trigger_enabled: boolean;
      }>(
        `select relation.relname, relation.relrowsecurity, relation.relforcerowsecurity,
          has_table_privilege('service_role', relation.oid, 'select') as service_read,
          has_table_privilege('fetanagent_routine_deposit_broker_runtime', relation.oid,
            'insert') as broker_write,
          has_table_privilege('fetanagent_companion_device_bridge_runtime', relation.oid,
            'insert') as bridge_write,
          exists (select 1 from pg_trigger trigger
            where trigger.tgrelid = source.oid and trigger.tgenabled = 'O'
              and trigger.tgname like '%mirror%') as mirror_trigger_enabled,
          exists (select 1 from pg_trigger trigger
            where trigger.tgrelid = relation.oid and trigger.tgenabled = 'O'
              and trigger.tgname like '%immutable') as immutable_trigger_enabled,
          exists (select 1 from pg_trigger trigger
            where trigger.tgrelid = relation.oid and trigger.tgenabled = 'O'
              and trigger.tgname like '%no_truncate') as truncate_trigger_enabled
        from pg_class relation
        join pg_class source on source.relname = case relation.relname
          when 'routine_telebirr_broker_replay_keys' then 'routine_telebirr_broker_requests'
          else 'telegram_player_validation_http_replays' end
          and source.relnamespace = relation.relnamespace
        where relation.relnamespace = 'app'::regnamespace
          and relation.relname in (
            'routine_telebirr_broker_replay_keys',
            'telegram_player_validation_http_replay_keys'
          ) order by relation.relname`,
      );
      expect(relations.rows).toHaveLength(2);
      for (const row of relations.rows) {
        expect(row).toMatchObject({
          relrowsecurity: true,
          relforcerowsecurity: true,
          service_read: false,
          broker_write: false,
          bridge_write: false,
          mirror_trigger_enabled: true,
          immutable_trigger_enabled: true,
          truncate_trigger_enabled: true,
        });
      }
      const functions = await client.query<{
        proname: string;
        owner_name: string;
        prosecdef: boolean;
        proconfig: string[] | null;
        public_execute: boolean;
        runtime_execute: boolean;
      }>(
        `select routine.proname, pg_get_userbyid(routine.proowner) as owner_name,
          routine.prosecdef, routine.proconfig,
          has_function_privilege('public', routine.oid, 'execute') as public_execute,
          has_function_privilege('fetanagent_routine_deposit_broker_runtime', routine.oid,
            'execute') as runtime_execute
        from pg_proc routine
        where routine.pronamespace = 'app'::regnamespace
          and routine.proname in (
            'mirror_routine_telebirr_broker_replay_key',
            'mirror_telegram_player_validation_http_replay_key'
          ) order by routine.proname`,
      );
      expect(functions.rows).toHaveLength(2);
      for (const row of functions.rows) {
        expect(row).toMatchObject({
          owner_name: 'postgres',
          prosecdef: true,
          proconfig: ['search_path=pg_catalog'],
          public_execute: false,
          runtime_execute: false,
        });
      }
    });
  });
}
