import { randomBytes, randomUUID } from 'node:crypto';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import {
  activeCertificate,
  digest,
  execute,
  leaseCommand,
} from './routine-telebirr-execution-broker.suite.js';
import { paidJob, persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';

const eightDaysAgo = (): Date => new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000);

export function registerReplayPayloadRetentionProofSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  createBrokerRuntimeClient: (password: string) => Client,
): void {
  describe('disabled replay-payload retention proof', () => {
    it('selects only aged, covered, no-work payloads and excludes audit and uncovered rows', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const aged = eightDaysAgo();
      const brokerIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      const playerIds = [randomUUID(), randomUUID(), randomUUID()];
      const playerReplays = [digest(), digest(), digest()];

      await client.query('begin');
      try {
        const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
        for (const [index, id] of brokerIds.entries()) {
          await client.query(
            `insert into app.routine_telebirr_broker_requests (
              request_id, http_replay_identity, http_request_body_digest, command_digest,
              certificate_id, operation, command_body, result_body, assessed_at, completed_at
            ) values ($1::uuid,$2,$3,$4,$5::uuid,$6,'{}'::jsonb,$7::jsonb,$8,$8)`,
            [
              id,
              digest(),
              digest(),
              digest(),
              certificate.certificateId,
              index === 2 ? 'fence' : 'lease',
              index === 1 ? JSON.stringify({ phase: 'reconcile' }) : 'null',
              aged,
            ],
          );
        }
        await client.query(
          `insert into app.routine_telebirr_runtime_pauses (
            authorization_event_sequence, broker_request_id, reason_code, certificate_id
          ) select event.event_sequence, $1::uuid, 'operator_stopped', $2::uuid
            from app.routine_telebirr_processing_events event
            where event.authorization_id = $3::uuid`,
          [brokerIds[3], certificate.certificateId, policy.authorityId],
        );

        for (const [index, id] of playerIds.entries()) {
          if (index === 2) {
            await client.query(
              'alter table app.telegram_player_validation_http_replays disable trigger telegram_player_validation_http_replays_mirror_fingerprint',
            );
          }
          await client.query(
            `insert into app.telegram_player_validation_http_replays (
              replay_identity, request_id, request_body_digest, certificate_id,
              canonical_path, issued_at, expires_at, received_at
            ) values ($1,$2,$3,$4::uuid,$5,$6,$6::timestamptz + interval '1 minute',$6)`,
            [
              playerReplays[index],
              id,
              digest(),
              certificate.certificateId,
              index === 1
                ? '/v1/companion/device/player-validations:submit'
                : '/v1/companion/device/player-validations:poll',
              aged,
            ],
          );
          if (index === 2) {
            await client.query(
              'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_mirror_fingerprint',
            );
          }
        }

        const candidates = await client.query<{ source: string; identity: string }>(
          `select 'broker' as source, request.request_id::text as identity
            from app.routine_telebirr_broker_requests request
            join app.routine_telebirr_broker_replay_fingerprints fingerprint
              on fingerprint.request_id = request.request_id
              and fingerprint.http_replay_identity =
                substr(request.http_replay_identity,8,32)::uuid
              and fingerprint.http_request_body_digest =
                substr(request.http_request_body_digest,8,32)::uuid
              and fingerprint.command_digest = substr(request.command_digest,8,32)::uuid
            where request.request_id = any($1::uuid[])
              and request.completed_at < clock_timestamp() - interval '7 days'
              and request.operation = 'lease' and request.result_body = 'null'::jsonb
              and not exists (select 1 from app.routine_telebirr_dispatch_evidence evidence
                where evidence.broker_request_id = request.request_id)
              and not exists (select 1 from app.routine_telebirr_modal_confirmations modal
                where modal.dispatch_broker_request_id = request.request_id)
              and not exists (select 1 from app.routine_telebirr_runtime_pauses pause
                where pause.broker_request_id = request.request_id)
          union all
          select 'player' as source, request.replay_identity as identity
            from app.telegram_player_validation_http_replays request
            join app.telegram_player_validation_http_replay_fingerprints fingerprint
              on fingerprint.replay_identity = substr(request.replay_identity,8,32)::uuid
              and fingerprint.request_id = request.request_id
              and fingerprint.request_body_digest =
                substr(request.request_body_digest,8,32)::uuid
            where request.replay_identity = any($2::text[])
              and request.received_at < clock_timestamp() - interval '7 days'
              and request.canonical_path = '/v1/companion/device/player-validations:poll'
          order by source, identity`,
          [brokerIds, playerReplays],
        );
        expect(candidates.rows).toEqual([
          { source: 'broker', identity: brokerIds[0] },
          { source: 'player', identity: playerReplays[0] },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('cannot create another credit attempt when an old no-work broker row is pruned', async () => {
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
      try {
        await runtime.connect();
        const requestId = randomUUID();
        const replayIdentity = digest();
        const bodyDigest = digest();
        const commandDigest = digest();
        const command = leaseCommand(policy.accountId, requestId);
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
            JSON.stringify(command),
            eightDaysAgo(),
          ],
        );
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_immutable',
        );
        try {
          await client.query('begin');
          try {
            const deleted = await client.query(
              `delete from app.routine_telebirr_broker_requests request
              where request.request_id=$1::uuid and request.operation='lease'
                and request.result_body='null'::jsonb
              returning request.request_id`,
              [requestId],
            );
            expect(deleted.rowCount).toBe(1);
            await client.query('commit');
          } catch (error) {
            await client.query('rollback');
            throw error;
          }
        } finally {
          await client.query(
            'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_immutable',
          );
        }
        const before = await client.query<{ claims: string; attempts: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        const cases = [
          { command, replayIdentity: digest(), bodyDigest: digest(), commandDigest: digest() },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity,
            bodyDigest: digest(),
            commandDigest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity: digest(),
            bodyDigest,
            commandDigest: digest(),
          },
          {
            command: leaseCommand(policy.accountId),
            replayIdentity: digest(),
            bodyDigest: digest(),
            commandDigest,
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
            await client.query<{ claims: string; attempts: string }>(
              `select (select count(*)::text from app.deposit_payment_claims) as claims,
                (select count(*)::text from app.deposit_execution_attempts) as attempts`,
            )
          ).rows,
        ).toEqual(before.rows);
        const preservedKey = await client.query<{ count: number }>(
          `select count(*)::integer as count
            from app.routine_telebirr_broker_replay_fingerprints
            where request_id=$1::uuid and http_replay_identity=substr($2,8,32)::uuid
              and http_request_body_digest=substr($3,8,32)::uuid
              and command_digest=substr($4,8,32)::uuid`,
          [requestId, replayIdentity, bodyDigest, commandDigest],
        );
        expect(preservedKey.rows[0]?.count).toBe(1);
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid,'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('serializes a concurrent real broker replay with atomic mirror and prune', async () => {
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
      const requestId = randomUUID();
      const replayIdentity = digest();
      const bodyDigest = digest();
      const commandDigest = digest();
      const mirrorTriggers = [
        'routine_telebirr_broker_requests_mirror_replay_key',
        'routine_telebirr_broker_requests_mirror_replay_fingerprint',
      ];
      let retentionTransactionOpen = false;
      let replayAttempt: Promise<unknown> | undefined;
      try {
        await runtime.connect();
        await runtime.query("set statement_timeout = '12s'");
        const runtimePid = await runtime.query<{ pid: number }>('select pg_backend_pid() as pid');

        // Model an old source row that predates both mirrors. This trigger
        // bypass is limited to the disposable database and ends before racing.
        try {
          for (const trigger of mirrorTriggers) {
            await client.query(
              `alter table app.routine_telebirr_broker_requests disable trigger ${trigger}`,
            );
          }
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
              eightDaysAgo(),
            ],
          );
        } finally {
          for (const trigger of mirrorTriggers) {
            await client.query(
              `alter table app.routine_telebirr_broker_requests enable trigger ${trigger}`,
            );
          }
        }
        await client.query(
          'alter table app.routine_telebirr_broker_requests disable trigger routine_telebirr_broker_requests_immutable',
        );
        try {
          const before = await client.query<{ claims: string; attempts: string }>(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
              (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          );
          await client.query('begin');
          retentionTransactionOpen = true;
          await client.query(
            `select request_id from app.routine_telebirr_broker_requests
              where request_id=$1::uuid for update`,
            [requestId],
          );
          await client.query(
            `insert into app.routine_telebirr_broker_replay_fingerprints (
              request_id, http_replay_identity, http_request_body_digest, command_digest
            ) values ($1::uuid,substr($2,8,32)::uuid,substr($3,8,32)::uuid,substr($4,8,32)::uuid)`,
            [requestId, replayIdentity, bodyDigest, commandDigest],
          );
          await client.query(
            `delete from app.routine_telebirr_broker_requests
              where request_id=$1::uuid and operation='lease' and result_body='null'::jsonb`,
            [requestId],
          );

          // The request has a fresh ID but reuses one independent old digest.
          // It must wait on the uncommitted source deletion, then fail closed.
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
              `select exists (
                select 1 from pg_stat_activity
                where pid=$1::integer and wait_event_type='Lock'
              ) as waiting`,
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
          retentionTransactionOpen = false;
          await expect(replayAttempt).rejects.toThrow(/replay identity is already bound/iu);
          replayAttempt = undefined;
          const after = await client.query<{ claims: string; attempts: string }>(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
              (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          );
          expect(after.rows).toEqual(before.rows);
          const surviving = await client.query<{ source: string; keys: string }>(
            `select
              (select count(*)::text from app.routine_telebirr_broker_requests
                where http_replay_identity=$1) as source,
              (select count(*)::text from app.routine_telebirr_broker_replay_fingerprints
                where http_replay_identity=substr($1,8,32)::uuid) as keys`,
            [replayIdentity],
          );
          expect(surviving.rows).toEqual([{ source: '0', keys: '1' }]);
        } finally {
          if (retentionTransactionOpen) {
            await client.query('rollback');
          }
          if (replayAttempt !== undefined) {
            await Promise.allSettled([replayAttempt]);
          }
          await client.query(
            'alter table app.routine_telebirr_broker_requests enable trigger routine_telebirr_broker_requests_immutable',
          );
        }
      } finally {
        await runtime.end().catch(() => undefined);
        await client.query(
          `select app.disable_routine_telebirr_execution_transport($1::uuid,'operator_requested')`,
          [randomUUID()],
        );
      }
    });

    it('still refuses a Player poll replay after its covered payload is pruned', async () => {
      const client = getClient();
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const replayIdentity = digest();
      const requestId = randomUUID();
      const bodyDigest = digest();
      const aged = eightDaysAgo();
      await client.query(
        `insert into app.telegram_player_validation_http_replays (
          replay_identity, request_id, request_body_digest, certificate_id,
          canonical_path, issued_at, expires_at, received_at
        ) values ($1,$2,$3,$4::uuid,
          '/v1/companion/device/player-validations:poll',
          $5,$5::timestamptz + interval '1 minute',$5)`,
        [replayIdentity, requestId, bodyDigest, certificate.certificateId, aged],
      );
      await client.query(
        'alter table app.telegram_player_validation_http_replays disable trigger telegram_player_validation_http_replays_immutable',
      );
      try {
        await client.query('begin');
        try {
          const deleted = await client.query(
            `delete from app.telegram_player_validation_http_replays request
            where request.replay_identity=$1
              and request.canonical_path='/v1/companion/device/player-validations:poll'
            returning request.replay_identity`,
            [replayIdentity],
          );
          expect(deleted.rowCount).toBe(1);
          await client.query('commit');
        } catch (error) {
          await client.query('rollback');
          throw error;
        }
      } finally {
        await client.query(
          'alter table app.telegram_player_validation_http_replays enable trigger telegram_player_validation_http_replays_immutable',
        );
      }
      const now = new Date(Math.floor(Date.now() / 1_000) * 1_000);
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
          now,
          new Date(now.getTime() + 60_000),
          now,
          certificate.signerKeyId,
        ],
      );
      expect(replay.rows).toEqual([]);
      const preservedKey = await client.query<{ count: number }>(
        `select count(*)::integer as count
          from app.telegram_player_validation_http_replay_fingerprints
          where replay_identity=substr($1,8,32)::uuid and request_id=$2
            and request_body_digest=substr($3,8,32)::uuid`,
        [replayIdentity, requestId, bodyDigest],
      );
      expect(preservedKey.rows[0]?.count).toBe(1);
    });
  });
}
