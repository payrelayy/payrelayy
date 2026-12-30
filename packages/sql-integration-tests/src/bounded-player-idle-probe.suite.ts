import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { activeCertificate } from './routine-telebirr-execution-broker.suite.js';

const sha = (value: string): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const encodeBoundedPlayerPollRequestId = (issuedAt: string, entropy: Buffer): string =>
  `pv2_${String(Date.parse(issuedAt)).padStart(13, '0')}_${entropy.toString('base64url')}`;

export function registerBoundedPlayerIdleProbeSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getRepositoryRoot: () => string,
  createSecondClient: () => Client,
): void {
  describe('review-draft bounded Player idle probe SQL', () => {
    beforeAll(async () => {
      const sql = await readFile(
        join(getRepositoryRoot(), 'infra/sql/draft-player-validation-idle-probe-v2.sql'),
        'utf8',
      );
      await getClient().query(sql);
    });

    it('keeps the v2 SQL ungranted and admits only an idle issuance-bound key', async () => {
      const client = getClient();
      const financialBefore = (
        await client.query(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        )
      ).rows;
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const now = new Date();
      const issuedAt = new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
      const requestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16))!;
      const replayIdentity = sha(randomUUID());
      const bodyDigest = sha(randomUUID());
      const values = [
        replayIdentity,
        bodyDigest,
        requestId,
        certificate.certificateId,
        certificate.deviceId,
        certificate.deviceKeyId,
        issuedAt,
        new Date(Date.parse(issuedAt) + 60_000).toISOString(),
        new Date().toISOString(),
        certificate.signerKeyId,
      ];
      const sql = `select probe_state from app.probe_telegram_player_validation_idle_v2(
        $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
        $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`;
      expect((await client.query(sql, values)).rows).toEqual([{ probe_state: 'none' }]);
      expect((await client.query(sql, values)).rows).toEqual([]);
      const freshTime = new Date(Date.parse(issuedAt) + 1000).toISOString();
      expect(
        (
          await client.query(sql, [
            replayIdentity,
            sha(randomUUID()),
            requestId,
            certificate.certificateId,
            certificate.deviceId,
            certificate.deviceKeyId,
            freshTime,
            new Date(Date.parse(freshTime) + 60_000).toISOString(),
            new Date().toISOString(),
            certificate.signerKeyId,
          ])
        ).rows,
      ).toEqual([]);
      expect(
        (
          await client.query(
            `select has_function_privilege('fetanagent_companion_device_bridge_runtime',
          'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
          'EXECUTE') as allowed`,
          )
        ).rows,
      ).toEqual([{ allowed: false }]);

      await client.query('begin');
      try {
        const updateId = BigInt(Date.now()) + 900000000000n;
        const telegramUserId = updateId + 1n;
        const inbound = await client.query<{ inbound_event_id: string }>(
          `select inbound_event_id from app.record_public_telegram_action_inbound_event(
            $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
          [updateId.toString(), telegramUserId.toString(), `hmac-sha256-v1:${'d'.repeat(64)}`],
        );
        await client.query(
          'select * from app.request_telegram_player_validation($1::uuid,$2::text)',
          [inbound.rows[0]!.inbound_event_id, 'IDLE-PROBE-TEST'],
        );
        expect((await client.query(sql, values)).rows).toEqual([]);
        const freshRequestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16))!;
        expect(
          (
            await client.query(sql, [
              sha(randomUUID()),
              sha(randomUUID()),
              freshRequestId,
              certificate.certificateId,
              certificate.deviceId,
              certificate.deviceKeyId,
              issuedAt,
              new Date(Date.parse(issuedAt) + 60_000).toISOString(),
              new Date().toISOString(),
              certificate.signerKeyId,
            ])
          ).rows,
        ).toEqual([{ probe_state: 'work_available' }]);
        expect(
          (
            await client.query(
              'select count(*)::int as count from app.telegram_player_validation_idle_probe_v2_replays where request_id=$1',
              [freshRequestId],
            )
          ).rows,
        ).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }

      const legacy = await client.query(
        `select claim_state from app.claim_telegram_player_validation_assignment(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`,
        [
          sha(randomUUID()),
          sha(randomUUID()),
          requestId,
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          issuedAt,
          new Date(Date.parse(issuedAt) + 60_000).toISOString(),
          new Date().toISOString(),
          certificate.signerKeyId,
        ],
      );
      expect(legacy.rows).toEqual([]);
      expect(
        (
          await client.query(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          )
        ).rows,
      ).toEqual(financialBefore);
    });

    it('serializes two identical probes to one no-work reservation', async () => {
      const primary = getClient();
      const secondary = createSecondClient();
      await secondary.connect();
      try {
        const certificate = await activeCertificate(primary, getOwnerAdminId());
        const issuedAt = new Date().toISOString();
        const requestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16));
        const values = [
          sha(randomUUID()),
          sha(randomUUID()),
          requestId,
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          issuedAt,
          new Date(Date.parse(issuedAt) + 60_000).toISOString(),
          new Date().toISOString(),
          certificate.signerKeyId,
        ];
        const sql = `select probe_state from app.probe_telegram_player_validation_idle_v2(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`;
        const outcomes = await Promise.all([
          primary.query(sql, values),
          secondary.query(sql, values),
        ]);
        expect(outcomes.flatMap(({ rows }) => rows)).toEqual([{ probe_state: 'none' }]);
        expect(
          (
            await primary.query(
              'select count(*)::int as count from app.telegram_player_validation_idle_probe_v2_replays where request_id=$1',
              [requestId],
            )
          ).rows,
        ).toEqual([{ count: 1 }]);
      } finally {
        await secondary.end();
      }
    });
  });
}
