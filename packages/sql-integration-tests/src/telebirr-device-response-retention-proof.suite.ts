import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

const draftSql = new URL(
  '../../../infra/operations/draft-telebirr-device-command-response-retention.sql',
  import.meta.url,
);
const response = {
  acknowledgement: {
    body: {
      command: 'assignment_poll',
      outcome: 'no_assignment',
      assignmentBodyDigest: null,
      observationBodyDigest: null,
      reasonCode: null,
    },
  },
  assignment: null,
};
const assignedResponse = {
  acknowledgement: {
    body: {
      command: 'assignment_poll',
      outcome: 'assignment',
      assignmentBodyDigest: 'sha256:a',
      observationBodyDigest: null,
      reasonCode: null,
    },
  },
  assignment: { body: { assignmentId: 'assigned' } },
};
const identity = (): string => `sha256:${createHash('sha256').update(randomUUID()).digest('hex')}`;

async function expectRejected(
  client: Client,
  query: string,
  values: unknown[] = [],
): Promise<void> {
  const savepoint = `device_response_reject_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await client.query(`savepoint ${savepoint}`);
  try {
    await expect(client.query(query, values)).rejects.toThrow();
  } finally {
    await client.query(`rollback to savepoint ${savepoint}`);
    await client.query(`release savepoint ${savepoint}`);
  }
}

async function insertOldReplay(
  client: Client,
  replayIdentity: string,
  state: 'claimed' | 'completed',
  ageDays: number,
  storedResponse: object = response,
): Promise<void> {
  const claimedAt = new Date(Date.now() - ageDays * 24 * 60 * 60_000);
  const expiresAt = new Date(claimedAt.getTime() + 90_000);
  const completedAt = new Date(claimedAt.getTime() + 5_000);
  await client.query(
    `insert into app.private_live_telebirr_device_command_replays
       (replay_identity, request_expires_at, state, claim_lease_expires_at,
        response, claimed_at, last_claimed_at, completed_at, updated_at)
     values ($1, $2::timestamptz, $3,
       case when $3 = 'claimed' then $4::timestamptz else null end,
       case when $3 = 'completed' then $5::jsonb else null end,
       $6::timestamptz, $6::timestamptz,
       case when $3 = 'completed' then $7::timestamptz else null end,
       $6::timestamptz)`,
    [replayIdentity, expiresAt, state, expiresAt, storedResponse, claimedAt, completedAt],
  );
}

export function registerTelebirrDeviceResponseRetentionProofSqlTests(
  getClient: () => Client,
): void {
  describe('disabled TeleBirr device response retention proof', () => {
    it('keeps permanent completed identities while removing only old response payloads', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const oldCompleted = identity();
        const oldClaimed = identity();
        const oldAssigned = identity();
        const recentCompleted = identity();
        await insertOldReplay(client, oldCompleted, 'completed', 8);
        await insertOldReplay(client, oldClaimed, 'claimed', 8);
        await insertOldReplay(client, oldAssigned, 'completed', 8, assignedResponse);
        await insertOldReplay(client, recentCompleted, 'completed', 1);
        await client.query(await readFile(draftSql, 'utf8'));

        const freshIdentity = identity();
        const freshExpiry = new Date(Date.now() + 90_000);
        expect(
          (
            await client.query(
              `select * from app.claim_private_telebirr_device_replay($1::text, $2::timestamptz)`,
              [freshIdentity, freshExpiry],
            )
          ).rows,
        ).toEqual([{ claim_state: 'claimed', response: null }]);
        expect(
          (
            await client.query(
              `select app.complete_private_telebirr_device_replay(
              $1::text, $2::jsonb, $3::timestamptz) as completed`,
              [freshIdentity, response, freshExpiry],
            )
          ).rows,
        ).toEqual([{ completed: true }]);
        expect(
          (
            await client.query(
              `select * from app.claim_private_telebirr_device_replay($1::text, $2::timestamptz)`,
              [freshIdentity, freshExpiry],
            )
          ).rows,
        ).toEqual([{ claim_state: 'completed', response }]);
        const failedClaimIdentity = identity();
        await client.query(
          `select * from app.claim_private_telebirr_device_replay($1::text, $2::timestamptz)`,
          [failedClaimIdentity, freshExpiry],
        );
        await client.query(`select app.release_private_telebirr_device_replay($1::text)`, [
          failedClaimIdentity,
        ]);
        expect(
          (
            await client.query<{ count: string }>(
              `select count(*)::text as count
             from app.private_live_telebirr_device_command_replays
            where replay_identity = $1`,
              [failedClaimIdentity],
            )
          ).rows,
        ).toEqual([{ count: '0' }]);

        expect(
          (
            await client.query<{ count: number }>(
              `select app.prune_private_telebirr_device_response_batch(250) as count`,
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
        const stored = await client.query<{
          readonly replay_identity: string;
          readonly response: typeof response | null;
          readonly response_pruned_at: Date | null;
          readonly state: string;
        }>(
          `select replay_identity, state, response, response_pruned_at
             from app.private_live_telebirr_device_command_replays
            where replay_identity = any($1::text[])
            order by replay_identity`,
          [[oldCompleted, oldClaimed, oldAssigned, recentCompleted, freshIdentity]],
        );
        expect(stored.rows).toHaveLength(5);
        expect(stored.rows.find((row) => row.replay_identity === oldCompleted)).toMatchObject({
          state: 'completed',
          response: null,
          response_pruned_at: expect.any(Date),
        });
        expect(stored.rows.find((row) => row.replay_identity === oldClaimed)).toMatchObject({
          state: 'claimed',
          response: null,
          response_pruned_at: null,
        });
        expect(stored.rows.find((row) => row.replay_identity === oldAssigned)).toMatchObject({
          state: 'completed',
          response: assignedResponse,
          response_pruned_at: null,
        });
        for (const replayIdentity of [recentCompleted, freshIdentity]) {
          expect(stored.rows.find((row) => row.replay_identity === replayIdentity)).toMatchObject({
            state: 'completed',
            response,
            response_pruned_at: null,
          });
        }
        expect(
          (
            await client.query<{ count: number }>(
              `select app.prune_private_telebirr_device_response_batch(250) as count`,
            )
          ).rows,
        ).toEqual([{ count: 0 }]);

        // Direct completion of a pruned identity must fail closed with a
        // boolean. Unpruned completed responses keep their idempotent result.
        expect(
          (
            await client.query<{ completed: boolean | null }>(
              `select app.complete_private_telebirr_device_replay(
                 $1::text, $2::jsonb, replay.request_expires_at) as completed
                 from app.private_live_telebirr_device_command_replays replay
                where replay.replay_identity = $1`,
              [oldCompleted, response],
            )
          ).rows,
        ).toEqual([{ completed: false }]);
        expect(
          (
            await client.query<{ completed: boolean | null }>(
              `select app.complete_private_telebirr_device_replay(
                 $1::text, $2::jsonb, $3::timestamptz) as completed`,
              [freshIdentity, response, freshExpiry],
            )
          ).rows,
        ).toEqual([{ completed: true }]);
        expect(
          (
            await client.query<{ completed: boolean | null }>(
              `select app.complete_private_telebirr_device_replay(
                 $1::text, $2::jsonb, $3::timestamptz) as completed`,
              [freshIdentity, assignedResponse, freshExpiry],
            )
          ).rows,
        ).toEqual([{ completed: false }]);

        // The expired signed request is invalid, and a newly dated request
        // cannot reuse a completed identity even after response removal.
        await expectRejected(
          client,
          `select * from app.claim_private_telebirr_device_replay(
            $1::text, clock_timestamp() + interval '90 seconds')`,
          [oldCompleted],
        );
        await expectRejected(
          client,
          `delete from app.private_live_telebirr_device_command_replays
            where replay_identity = $1`,
          [oldCompleted],
        );
        await expectRejected(
          client,
          `update app.private_live_telebirr_device_command_replays
              set response = null where replay_identity = $1`,
          [recentCompleted],
        );
        await expectRejected(
          client,
          `update app.private_live_telebirr_device_command_replays
              set response = null,
                  response_pruned_at = clock_timestamp()
            where replay_identity = $1`,
          [oldAssigned],
        );
        await expectRejected(
          client,
          `select app.prune_private_telebirr_device_response_batch(251)`,
        );

        const roleSavepoint = `device_response_role_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await client.query(`savepoint ${roleSavepoint}`);
        try {
          await client.query('set local role fetanagent_telebirr_device_state');
          await expect(
            client.query(`select app.prune_private_telebirr_device_response_batch(1)`),
          ).rejects.toThrow();
        } finally {
          await client.query(`rollback to savepoint ${roleSavepoint}`);
          await client.query(`release savepoint ${roleSavepoint}`);
        }
      } finally {
        await client.query('rollback');
      }
    });

    it('caps each batch at 250 without touching the next old response', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(await readFile(draftSql, 'utf8'));
        for (let index = 0; index < 251; index += 1) {
          await insertOldReplay(client, identity(), 'completed', 8);
        }
        expect(
          (
            await client.query<{ count: number }>(
              `select app.prune_private_telebirr_device_response_batch(250) as count`,
            )
          ).rows,
        ).toEqual([{ count: 250 }]);
        expect(
          (
            await client.query<{ count: string }>(
              `select count(*)::text as count
             from app.private_live_telebirr_device_command_replays
            where state = 'completed' and response is not null`,
            )
          ).rows,
        ).toEqual([{ count: '1' }]);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
