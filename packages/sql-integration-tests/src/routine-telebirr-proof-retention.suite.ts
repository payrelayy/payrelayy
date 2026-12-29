import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  fixtureEligiblePlayer,
  fixtureTelebirrReceiver,
  fixtureTelegramActor,
} from './routine-telebirr-untrusted-proof.suite.js';

const candidateTable = 'app.routine_telebirr_untrusted_proof_requests';

export function registerRoutineTelebirrProofRetentionSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getMigrationsDirectory: () => string,
): void {
  describe('post-cutover TeleBirr proof retention', () => {
    beforeAll(async () => {
      const migrationName = '20261229234500_keep_audited_telebirr_proofs_during_retention.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
    });

    it('purges unlinked aged proofs and preserves immutable audit parents and claims', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const receiver = await fixtureTelebirrReceiver(client);
        const old = await client.query<{ id: string }>(
          `insert into ${candidateTable} (
            submitting_customer_id, origin_identity_id, origin_channel,
            origin_request_key, semantic_input_hmac, platform_id, player_account_id,
            player_deposit_eligibility_decision_id, payment_provider_id, provider_code,
            candidate_reference_ciphertext, candidate_reference_fingerprint,
            candidate_reference_masked, reference_encryption_key_version,
            reference_profile_version, receiver_account_id, receiver_account_version,
            intake_mode, submitted_at
          ) select $1::uuid, $2::uuid, 'telegram', gen_random_uuid(),
            'hmac-sha256-v1:' || encode(sha256(gen_random_uuid()::text::bytea), 'hex'),
            player.platform_id, player.id, eligibility.id, provider.id, 'telebirr',
            $4::text, encode(sha256(gen_random_uuid()::text::bytea), 'hex'),
            '***ABCD', 2, 2, $5::uuid, $6::integer, 'paid',
            clock_timestamp() - interval '8 days'
          from app.customer_platform_players player
          join app.player_deposit_eligibility_decisions eligibility
            on eligibility.player_account_id = player.id
          join app.payment_providers provider on provider.code = 'telebirr'
          cross join generate_series(1, 3) series
          where player.player_id = $3::text returning id`,
          [
            actor.customerId,
            actor.identityId,
            playerId,
            `v2.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
            receiver.id,
            receiver.version,
          ],
        );
        expect(old.rows).toHaveLength(3);
        await client.query(
          `insert into app.routine_telebirr_fast_results
            (candidate_id, outcome_code, reason_code)
           values ($1::uuid, 'held_review', 'network_unavailable')`,
          [old.rows[0]!.id],
        );
        await client.query(
          `insert into app.routine_telebirr_fast_owner_alerts
            (alert_code, candidate_id) values ('held_review', $1::uuid)`,
          [old.rows[1]!.id],
        );
        const claimsBefore = await client.query<{ total: string }>(
          'select count(*)::text as total from app.deposit_payment_claims',
        );
        const first = await client.query<{ deleted_count: number }>(
          'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
        );
        expect(first.rows).toEqual([{ deleted_count: 1 }]);
        const remaining = await client.query<{ id: string }>(
          `select id from ${candidateTable} where id = any($1::uuid[]) order by id`,
          [old.rows.map((row) => row.id)],
        );
        expect(remaining.rows.map((row) => row.id)).toEqual(
          [old.rows[0]!.id, old.rows[1]!.id].sort(),
        );
        const second = await client.query<{ deleted_count: number }>(
          'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
        );
        expect(second.rows).toEqual([{ deleted_count: 0 }]);
        const audit = await client.query<{ fast_results: string; owner_alerts: string }>(
          `select
             (select count(*)::text from app.routine_telebirr_fast_results
               where candidate_id=$1::uuid) as fast_results,
             (select count(*)::text from app.routine_telebirr_fast_owner_alerts
               where candidate_id=$2::uuid) as owner_alerts`,
          [old.rows[0]!.id, old.rows[1]!.id],
        );
        expect(audit.rows).toEqual([{ fast_results: '1', owner_alerts: '1' }]);
        const claimsAfter = await client.query<{ total: string }>(
          'select count(*)::text as total from app.deposit_payment_claims',
        );
        expect(claimsAfter.rows).toEqual(claimsBefore.rows);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
