import { createHash, randomUUID } from 'node:crypto';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import { persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';
import {
  fixtureEligiblePlayer,
  fixtureInboundEvent,
  fixtureTelegramActor,
} from './routine-telebirr-untrusted-proof.suite.js';

const digest = () => createHash('sha256').update(randomUUID()).digest('hex');
const referenceCiphertext = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`;
const receiverCiphertext = `receiver-v1.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(18)}`;
const v2Token = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(28)}`;

async function leasedFt(client: Client, ownerAdminId: string, ownerAuthUserId: string) {
  const bankReceiver = await client.query<{
    receiver_revision_id: string;
    revision: number;
  }>(
    `select receiver_revision_id,revision from app.rotate_owner_cbe_bank_receiver(
      $1::uuid,$2::uuid,'Synthetic Bank Receiver',$3::text,$4::text,
      '***6789','initial_configuration')`,
    [ownerAuthUserId, randomUUID(), receiverCiphertext, digest()],
  );
  await client.query(`update app.owner_provider_deposit_controls
    set enabled=true,receiver_rotation_pending=false where provider_code='cbe_bank'`);
  await client.query(`update app.cbe_bank_route_control set enabled=true,
    cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
  await client.query(`update app.feature_switches set mode='live'
    where feature_key in ('payment_verification','deposit_execution')`);
  await client.query(`grant execute on function
    app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text),
    app.capture_telegram_cbe_bank_v2_candidate_with_followup(
      uuid,text,text,text,text,smallint,smallint,text,text,text)
    to fetanagent_player_actions`);
  await persistentPolicyFixture(client, ownerAuthUserId);
  const actor = await fixtureTelegramActor(client, ownerAdminId, false);
  const playerId = await fixtureEligiblePlayer(client, actor.customerId);
  const firstInbound = await fixtureInboundEvent(client, actor.identityId);
  const laterInbound = await fixtureInboundEvent(client, actor.identityId);
  const fingerprint = digest();
  const first = await client.query<{ candidate_id: string }>(
    `select candidate_id from app.capture_telegram_cbe_bank_candidate(
      $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
      2::smallint,2::smallint,$5::text)`,
    [firstInbound, playerId, referenceCiphertext, fingerprint, `hmac-sha256-v1:${digest()}`],
  );
  const firstId = first.rows[0]!.candidate_id;
  const pdfLease = await client.query<{
    candidate_id: string;
    lease_token: string;
    v2_token_ciphertext: string | null;
  }>('select candidate_id,lease_token,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v2()');
  expect(pdfLease.rows).toHaveLength(1);
  expect(pdfLease.rows[0]).toMatchObject({
    candidate_id: firstId,
    v2_token_ciphertext: null,
  });
  const params = [
    laterInbound,
    playerId,
    referenceCiphertext,
    fingerprint,
    `hmac-sha256-v1:${digest()}`,
    v2Token,
    digest(),
  ];
  const followupSql = `select * from app.capture_telegram_cbe_bank_v2_candidate_with_followup(
    $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
    2::smallint,2::smallint,$5::text,$6::text,$7::text)`;
  const staged = await client.query<{
    candidate_id: string;
    duplicate_state: string;
    request_replayed: boolean;
  }>(followupSql, params);
  expect(staged.rows[0]).toMatchObject({
    candidate_id: firstId,
    duplicate_state: 'none',
    request_replayed: false,
  });
  const stagedState = await client.query<{
    candidate_count: string;
    staged_count: string;
    active_token_count: string;
    consumed: boolean;
  }>(
    `select
      (select count(*)::text from app.cbe_bank_deposit_candidates
        where reference_fingerprint=$1::text) as candidate_count,
      (select count(*)::text from app.cbe_bank_v2_leased_followups
        where candidate_id=$2::uuid) as staged_count,
      (select count(*)::text from app.cbe_bank_v2_source_tokens
        where candidate_id=$2::uuid) as active_token_count,
      (select processed_at is not null from app.inbound_events
        where id=$3::uuid) as consumed`,
    [fingerprint, firstId, laterInbound],
  );
  expect(stagedState.rows).toEqual([
    {
      candidate_count: '1',
      staged_count: '1',
      active_token_count: '0',
      consumed: true,
    },
  ]);
  return {
    firstId,
    pdfLease: pdfLease.rows[0]!,
    bankReceiver: bankReceiver.rows[0]!,
    followupSql,
    params,
    v2TokenFingerprint: params[6]!,
  };
}

export function registerCbeBankV2LeasedFollowupSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
) {
  describe('CBE Bank v2 receipt submitted during a PDF lease', () => {
    it('stages the link durably, then promotes and settles one original payment', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const state = await leasedFt(client, getOwnerAdminId(), getOwnerAuthUserId());
        const replay = await client.query<{ request_replayed: boolean }>(
          state.followupSql,
          state.params,
        );
        expect(replay.rows[0]?.request_replayed).toBe(true);
        const completePdf = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'unavailable',null,null,null,null,null,null) as outcome`,
          [state.firstId, state.pdfLease.lease_token],
        );
        expect(completePdf.rows).toEqual([{ outcome: 'retry_wait' }]);
        await client.query(
          `update app.cbe_bank_lookup_jobs set run_after=clock_timestamp()-interval '1 second'
          where candidate_id=$1::uuid`,
          [state.firstId],
        );
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job()')).rows,
        ).toHaveLength(0);
        const v2Lease = await client.query<{
          candidate_id: string;
          lease_token: string;
          v2_token_ciphertext: string;
        }>(
          'select candidate_id,lease_token,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v2()',
        );
        expect(v2Lease.rows[0]).toMatchObject({
          candidate_id: state.firstId,
          v2_token_ciphertext: v2Token,
        });
        const promotion = await client.query<{
          disposition: string;
          token_count: string;
          followup_count: string;
        }>(
          `select
          (select disposition from app.cbe_bank_v2_leased_followup_outcomes
            where origin_inbound_event_id=$1::uuid) as disposition,
          (select count(*)::text from app.cbe_bank_v2_source_tokens
            where candidate_id=$2::uuid) as token_count,
          (select count(*)::text from app.cbe_bank_v2_followup_events
            where candidate_id=$2::uuid) as followup_count`,
          [state.params[0], state.firstId],
        );
        expect(promotion.rows).toEqual([
          {
            disposition: 'promoted',
            token_count: '1',
            followup_count: '1',
          },
        ]);
        await client.query(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,3000,
            clock_timestamp(),$5::text,null)`,
          [
            state.firstId,
            v2Lease.rows[0]!.lease_token,
            state.bankReceiver.receiver_revision_id,
            state.bankReceiver.revision,
            digest(),
          ],
        );
        const finalized = await client.query<{
          payment_claim_id: string;
          execution_job_id: string;
        }>(
          `select payment_claim_id,execution_job_id
          from app.finalize_cbe_bank_verified_candidate($1::uuid)`,
          [state.firstId],
        );
        const executable = await client.query<{ deposit_payment_claim_id: string }>(
          `select deposit_payment_claim_id
          from app.assess_cbe_bank_execution_job($1::uuid)`,
          [finalized.rows[0]!.execution_job_id],
        );
        expect(executable.rows).toEqual([
          {
            deposit_payment_claim_id: finalized.rows[0]!.payment_claim_id,
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a successful in-flight PDF as the sole receipt source', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const state = await leasedFt(client, getOwnerAdminId(), getOwnerAuthUserId());
        await client.query(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,3000,
            clock_timestamp(),$5::text,null)`,
          [
            state.firstId,
            state.pdfLease.lease_token,
            state.bankReceiver.receiver_revision_id,
            state.bankReceiver.revision,
            digest(),
          ],
        );
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job_v2()')).rows,
        ).toHaveLength(0);
        const result = await client.query<{
          disposition: string;
          token_count: string;
          adapter_version: string;
        }>(
          `select
          (select disposition from app.cbe_bank_v2_leased_followup_outcomes
            where origin_inbound_event_id=$1::uuid) as disposition,
          (select count(*)::text from app.cbe_bank_v2_source_tokens
            where candidate_id=$2::uuid) as token_count,
          (select adapter_version from app.cbe_bank_receipt_observations
            where candidate_id=$2::uuid) as adapter_version`,
          [state.params[0], state.firstId],
        );
        expect(result.rows).toEqual([
          {
            disposition: 'pdf_observed',
            token_count: '0',
            adapter_version: 'cbe-bank-vat-receipt-v1',
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('recovers a staged link after a crashed PDF lease expires', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const state = await leasedFt(client, getOwnerAdminId(), getOwnerAuthUserId());
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set lease_expires_at=clock_timestamp()-interval '1 second'
          where candidate_id=$1::uuid`,
          [state.firstId],
        );
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job()')).rows,
        ).toHaveLength(0);
        const promoted = await client.query<{
          candidate_id: string;
          v2_token_ciphertext: string;
        }>('select candidate_id,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v2()');
        expect(promoted.rows[0]).toMatchObject({
          candidate_id: state.firstId,
          v2_token_ciphertext: v2Token,
        });
        const source = await client.query<{ disposition: string }>(
          `select disposition from app.cbe_bank_v2_leased_followup_outcomes
          where origin_inbound_event_id=$1::uuid`,
          [state.params[0]],
        );
        expect(source.rows).toEqual([{ disposition: 'promoted' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('holds an expired PDF lease if the Owner paused after the FT submission', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const state = await leasedFt(client, getOwnerAdminId(), getOwnerAuthUserId());
        await client.query(
          `insert into app.owner_provider_deposit_control_requests
          (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
          values($1::uuid,'cbe_bank',false,$2::uuid,clock_timestamp())`,
          [randomUUID(), getOwnerAdminId()],
        );
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set lease_expires_at=clock_timestamp()-interval '1 second'
          where candidate_id=$1::uuid`,
          [state.firstId],
        );
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job_v2()')).rows,
        ).toHaveLength(0);
        const held = await client.query<{
          status: string;
          last_reason: string;
          lease_token: string | null;
          lease_expires_at: Date | null;
          disposition: string;
          token_count: string;
        }>(
          `select job.status,job.last_reason,job.lease_token,job.lease_expires_at,
          outcome.disposition,
          (select count(*)::text from app.cbe_bank_v2_source_tokens source
            where source.candidate_id=job.candidate_id) as token_count
          from app.cbe_bank_lookup_jobs job
          join app.cbe_bank_v2_leased_followups staged
            on staged.candidate_id=job.candidate_id
          join app.cbe_bank_v2_leased_followup_outcomes outcome
            on outcome.origin_inbound_event_id=staged.origin_inbound_event_id
          where job.candidate_id=$1::uuid`,
          [state.firstId],
        );
        expect(held.rows).toEqual([
          {
            status: 'held_review',
            last_reason: 'owner_pause',
            lease_token: null,
            lease_expires_at: null,
            disposition: 'owner_review',
            token_count: '0',
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a staged v2 receipt in Owner review after the second PDF 404', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const state = await leasedFt(client, getOwnerAdminId(), getOwnerAuthUserId());
        await client.query(
          `update app.cbe_bank_lookup_jobs set last_reason='not_found_yet',
          attempt_count=2 where candidate_id=$1::uuid`,
          [state.firstId],
        );
        const negative = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'not_found_yet',null,null,null,null,null,null) as outcome`,
          [state.firstId, state.pdfLease.lease_token],
        );
        expect(negative.rows).toEqual([{ outcome: 'held_review' }]);
        const held = await client.query<{ last_reason: string; reason_code: string }>(
          `select job.last_reason,hold.reason_code
          from app.cbe_bank_lookup_jobs job
          join app.cbe_bank_review_holds hold on hold.candidate_id=job.candidate_id
          where job.candidate_id=$1::uuid`,
          [state.firstId],
        );
        expect(held.rows).toEqual([
          {
            last_reason: 'payment_not_found_twice',
            reason_code: 'payment_not_found',
          },
        ]);
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job_v2()')).rows,
        ).toHaveLength(0);
        const promotion = await client.query<{
          disposition: string;
          source_count: string;
          job_status: string;
          last_reason: string;
        }>(
          `select
            (select disposition from app.cbe_bank_v2_leased_followup_outcomes
              where origin_inbound_event_id=$1::uuid) as disposition,
            (select count(*)::text from app.cbe_bank_v2_source_tokens
              where candidate_id=$2::uuid) as source_count,
            (select status from app.cbe_bank_lookup_jobs
              where candidate_id=$2::uuid) as job_status,
            (select last_reason from app.cbe_bank_lookup_jobs
              where candidate_id=$2::uuid) as last_reason`,
          [state.params[0], state.firstId],
        );
        expect(promotion.rows).toEqual([
          {
            disposition: 'owner_review',
            source_count: '0',
            job_status: 'held_review',
            last_reason: 'payment_not_found_twice',
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
