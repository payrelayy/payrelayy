import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import {
  claimSql,
  createPairedDevice,
  idlePollValues,
  retireLegacyProfiles,
} from './companion-exact-five-lookup.suite.js';

const draftSql = new URL(
  '../../../infra/operations/draft-companion-poll-replay-retention.sql',
  import.meta.url,
);
const pollPath = '/v1/companion/device/lookup-assignments:poll';
const submitPath = '/v1/companion/device/lookup-results:submit';
const digest = (): string => `sha256:${createHash('sha256').update(randomUUID()).digest('hex')}`;

type Replay = {
  replayIdentity: string;
  bodyDigest: string;
  requestId: string;
  path: string;
  receivedAt: Date;
};

async function insertReplay(client: Client, certificateId: string, replay: Replay): Promise<void> {
  await client.query(
    `insert into app.agent_platform_companion_http_request_replays
       (replay_identity, http_request_body_digest, request_id, certificate_id,
        canonical_path, issued_at, expires_at, received_at)
     values ($1, $2, $3, $4::uuid, $5, $6,
       $6::timestamptz + interval '1 minute', $6)`,
    [
      replay.replayIdentity,
      replay.bodyDigest,
      replay.requestId,
      certificateId,
      replay.path,
      replay.receivedAt,
    ],
  );
}

function replay(path: string, receivedAt: Date): Replay {
  return {
    replayIdentity: digest(),
    bodyDigest: digest(),
    requestId: randomUUID(),
    path,
    receivedAt,
  };
}

async function disablePairingSwitchesInDisposableTransaction(client: Client): Promise<void> {
  await client.query(`
    update app.feature_switches
       set mode = 'disabled', settings = '{}'::jsonb
     where feature_key in (
       'cbe_birr_authoritative_verification', 'deposit_execution',
       'payment_verification', 'private_live_deposit_pilot',
       'telebirr_authoritative_verification', 'withdrawal_collection',
       'withdrawal_validation'
     )
  `);
}

async function expectRejectedInsert(client: Client, certificateId: string, candidate: Replay) {
  const savepoint = `companion_poll_reject_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await client.query(`savepoint ${savepoint}`);
  try {
    await expect(insertReplay(client, certificateId, candidate)).rejects.toThrow();
  } finally {
    await client.query(`rollback to savepoint ${savepoint}`);
    await client.query(`release savepoint ${savepoint}`);
  }
}

async function ownerLastSeen(client: Client, ownerAuthUserId: string): Promise<Date | null> {
  const savepoint = `companion_poll_owner_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await client.query(`savepoint ${savepoint}`);
  try {
    await client.query('set local role fetanagent_owner_control');
    const result = await client.query<{ last_seen_at: Date | null }>(
      `select last_seen_at from app.get_owner_companion_connection_status($1::uuid)`,
      [ownerAuthUserId],
    );
    await client.query('reset role');
    await client.query(`release savepoint ${savepoint}`);
    return result.rows[0]!.last_seen_at;
  } catch (error) {
    await client.query(`rollback to savepoint ${savepoint}`);
    await client.query(`release savepoint ${savepoint}`);
    throw error;
  }
}

export function registerCompanionPollReplayRetentionProofSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  createPeerClient: () => Client,
): void {
  describe('disabled Companion poll replay retention proof', () => {
    it('preserves Owner last-seen and all three keys while deleting only old polls', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await disablePairingSwitchesInDisposableTransaction(client);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const certificateId = String(paired.certificateBody.certificateId);
        const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
        old.setMilliseconds(0);
        const oldPoll = replay(pollPath, old);
        const oldSubmit = replay(submitPath, old);
        const recentPoll = replay(pollPath, new Date());
        await insertReplay(client, certificateId, oldPoll);
        await insertReplay(client, certificateId, oldSubmit);
        await client.query(await readFile(draftSql, 'utf8'));

        const status = () => ownerLastSeen(client, getOwnerAuthUserId());
        expect((await status())?.getTime()).toBe(old.getTime());
        expect(
          (
            await client.query(`select count(*)::integer as count
            from app.agent_platform_companion_poll_last_seen`)
          ).rows,
        ).toEqual([{ count: 0 }]);

        const pruned = await client.query<{ count: number }>(
          `select app.prune_agent_platform_companion_poll_replay_batch(250) as count`,
        );
        expect(pruned.rows).toEqual([{ count: 1 }]);
        expect((await status())?.getTime()).toBe(old.getTime());
        expect(
          (
            await client.query(
              `select replay_identity from
            app.agent_platform_companion_http_request_replays
            where replay_identity = any($1::text[])`,
              [[oldPoll.replayIdentity, oldSubmit.replayIdentity]],
            )
          ).rows,
        ).toEqual([{ replay_identity: oldSubmit.replayIdentity }]);

        const submitGuard = `companion_submit_guard_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await client.query(`savepoint ${submitGuard}`);
        try {
          await client.query(`select set_config('app.companion_poll_retention_batch', 'on', true)`);
          await expect(
            client.query(
              `delete from app.agent_platform_companion_http_request_replays
                where replay_identity = $1`,
              [oldSubmit.replayIdentity],
            ),
          ).rejects.toThrow('immutable outside a guarded old-poll batch');
        } finally {
          await client.query(`rollback to savepoint ${submitGuard}`);
          await client.query(`release savepoint ${submitGuard}`);
        }

        for (const duplicate of [
          { ...replay(pollPath, new Date()), replayIdentity: oldPoll.replayIdentity },
          { ...replay(pollPath, new Date()), bodyDigest: oldPoll.bodyDigest },
          { ...replay(pollPath, new Date()), requestId: oldPoll.requestId },
        ]) {
          await expectRejectedInsert(client, certificateId, duplicate);
        }
        await insertReplay(client, certificateId, recentPoll);
        expect((await status())?.getTime()).toBe(recentPoll.receivedAt.getTime());
        expect(
          (
            await client.query(
              `select last_seen_at from app.agent_platform_companion_poll_last_seen
            where certificate_id = $1::uuid`,
              [certificateId],
            )
          ).rows[0]!.last_seen_at.getTime(),
        ).toBe(recentPoll.receivedAt.getTime());
        expect(
          (
            await client.query(`select app.prune_agent_platform_companion_poll_replay_batch(250)
            as count`)
          ).rows,
        ).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('fails closed on uncovered key conflicts, direct deletes, and oversized batches', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await disablePairingSwitchesInDisposableTransaction(client);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const certificateId = String(paired.certificateBody.certificateId);
        const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
        old.setMilliseconds(0);
        const oldPoll = replay(pollPath, old);
        await insertReplay(client, certificateId, oldPoll);
        await client.query(await readFile(draftSql, 'utf8'));

        const runtimeGuard = `companion_runtime_guard_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await client.query(`savepoint ${runtimeGuard}`);
        try {
          await client.query('set local role fetanagent_companion_device_bridge_runtime');
          await expect(
            client.query(`select app.prune_agent_platform_companion_poll_replay_batch(1)`),
          ).rejects.toThrow();
        } finally {
          await client.query(`rollback to savepoint ${runtimeGuard}`);
          await client.query(`release savepoint ${runtimeGuard}`);
        }
        await expectRejectedInsert(client, certificateId, {
          ...replay(pollPath, new Date()),
          replayIdentity: oldPoll.replayIdentity,
        });

        const savepoint = `companion_poll_guard_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await client.query(`savepoint ${savepoint}`);
        try {
          await expect(
            client.query(
              `delete from app.agent_platform_companion_http_request_replays
              where replay_identity = $1`,
              [oldPoll.replayIdentity],
            ),
          ).rejects.toThrow('immutable outside a guarded old-poll batch');
        } finally {
          await client.query(`rollback to savepoint ${savepoint}`);
          await client.query(`release savepoint ${savepoint}`);
        }

        await client.query(
          `insert into app.agent_platform_companion_http_replay_fingerprints
            (replay_identity, http_request_body_digest, request_id)
           values ($1::uuid, $2::uuid, $3)`,
          [oldPoll.replayIdentity.slice(7, 39), digest().slice(7, 39), oldPoll.requestId],
        );
        await client.query(`savepoint ${savepoint}`);
        try {
          await expect(
            client.query(`select app.prune_agent_platform_companion_poll_replay_batch(250)`),
          ).rejects.toThrow('mapping does not match');
        } finally {
          await client.query(`rollback to savepoint ${savepoint}`);
          await client.query(`release savepoint ${savepoint}`);
        }
        expect(
          (
            await client.query(
              `select count(*)::integer as count
            from app.agent_platform_companion_http_request_replays
            where replay_identity = $1`,
              [oldPoll.replayIdentity],
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
        await expect(
          client.query(`select app.prune_agent_platform_companion_poll_replay_batch(251)`),
        ).rejects.toThrow('unavailable');
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a future-dated poll out of Owner status until its timestamp arrives', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await disablePairingSwitchesInDisposableTransaction(client);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const certificateId = String(paired.certificateBody.certificateId);
        await client.query(await readFile(draftSql, 'utf8'));
        const futureAt = new Date(Date.now() + 5_000);
        const futurePoll = replay(pollPath, futureAt);
        await insertReplay(client, certificateId, futurePoll);

        expect(await ownerLastSeen(client, getOwnerAuthUserId())).toBeNull();
        expect(
          (
            await client.query(
              `select count(*)::integer as count
                from app.agent_platform_companion_poll_last_seen
                where certificate_id = $1::uuid`,
              [certificateId],
            )
          ).rows,
        ).toEqual([{ count: 0 }]);

        await delay(Math.max(0, futureAt.getTime() - Date.now() + 100));
        expect((await ownerLastSeen(client, getOwnerAuthUserId()))?.getTime()).toBe(
          futureAt.getTime(),
        );
        expect(
          (
            await client.query(
              `select count(*)::integer as count
                from app.agent_platform_companion_poll_last_seen
                where certificate_id = $1::uuid`,
              [certificateId],
            )
          ).rows,
        ).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }
    }, 15_000);

    it('rejects a real signed-poll SQL handler racing an uncommitted old-poll prune', async () => {
      const client = getClient();
      let paired!: Awaited<ReturnType<typeof createPairedDevice>>;
      let oldPoll!: Replay;
      await client.query('begin');
      try {
        await disablePairingSwitchesInDisposableTransaction(client);
        paired = await createPairedDevice(client, getOwnerAdminId());
        await retireLegacyProfiles(client);
        const certificateId = String(paired.certificateBody.certificateId);
        const originalRequest = idlePollValues(paired);
        oldPoll = {
          replayIdentity: String(originalRequest[0]),
          bodyDigest: String(originalRequest[1]),
          requestId: String(originalRequest[2]),
          path: pollPath,
          receivedAt: new Date(Date.now() - 8 * 24 * 60 * 60_000),
        };
        oldPoll.receivedAt.setMilliseconds(0);
        await insertReplay(client, certificateId, oldPoll);
        await client.query(await readFile(draftSql, 'utf8'));
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }

      const peer = createPeerClient();
      await peer.connect();
      let pruneTransactionOpen = false;
      try {
        const peerPid = (await peer.query<{ pid: number }>('select pg_backend_pid() as pid'))
          .rows[0]!.pid;
        await client.query('begin');
        pruneTransactionOpen = true;
        expect(
          (
            await client.query(`select app.prune_agent_platform_companion_poll_replay_batch(1)
                as count`)
          ).rows,
        ).toEqual([{ count: 1 }]);

        const repeatedReplayIdentity = idlePollValues(paired);
        repeatedReplayIdentity[0] = oldPoll.replayIdentity;
        const pending = peer.query(claimSql, repeatedReplayIdentity).then(
          (result) => ({ result, error: null }),
          (error: unknown) => ({ result: null, error }),
        );
        let waitedForUncommittedDelete = false;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const activity = await client.query<{ wait_event_type: string | null }>(
            `select wait_event_type from pg_stat_activity where pid = $1::integer`,
            [peerPid],
          );
          if (activity.rows[0]?.wait_event_type === 'Lock') {
            waitedForUncommittedDelete = true;
            break;
          }
          await delay(50);
        }
        expect(waitedForUncommittedDelete).toBe(true);
        await client.query('commit');
        pruneTransactionOpen = false;
        const raced = await pending;
        expect(raced.error).toBeNull();
        expect(raced.result?.rows).toEqual([]);

        for (const [index, reusedValue] of [
          [1, oldPoll.bodyDigest],
          [2, oldPoll.requestId],
        ] as const) {
          const repeated = idlePollValues(paired);
          repeated[index] = reusedValue;
          expect((await peer.query(claimSql, repeated)).rows).toEqual([]);
        }
        expect((await peer.query(claimSql, idlePollValues(paired))).rows[0]).toMatchObject({
          claim_state: 'none',
        });
        expect(
          (
            await client.query(
              `select count(*)::integer as count
                from app.agent_platform_companion_http_request_replays
                where replay_identity = $1`,
              [oldPoll.replayIdentity],
            )
          ).rows,
        ).toEqual([{ count: 0 }]);
        expect(
          (
            await client.query(
              `select count(*)::integer as count
                from app.agent_platform_companion_http_replay_fingerprints
                where replay_identity = $1::uuid`,
              [oldPoll.replayIdentity.slice(7, 39)],
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
      } finally {
        if (pruneTransactionOpen) await client.query('rollback');
        await peer.end();
      }
    }, 15_000);
  });
}
