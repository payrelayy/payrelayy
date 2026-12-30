import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { paidJob, persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';
import {
  fixtureEligiblePlayer,
  fixtureInboundEvent,
  fixtureTelegramActor,
} from './routine-telebirr-untrusted-proof.suite.js';
import { fixtureCandidate, fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';
import { registerCbeBankV2LeasedFollowupSqlTests } from './cbe-bank-v2-leased-followup.suite.js';

const digest = () => createHash('sha256').update(randomUUID()).digest('hex');
const referenceCiphertext = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`;
const receiverCiphertext = `receiver-v1.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(18)}`;

async function receiver(client: Client, ownerAuthUserId: string) {
  const result = await client.query<{
    receiver_revision_id: string;
    revision: number;
  }>(
    `select receiver_revision_id, revision from app.rotate_owner_cbe_bank_receiver(
    $1::uuid,$2::uuid,'Synthetic Bank Receiver',$3::text,$4::text,'***6789',
    'initial_configuration')`,
    [ownerAuthUserId, randomUUID(), receiverCiphertext, digest()],
  );
  expect(result.rows).toHaveLength(1);
  return result.rows[0]!;
}

async function candidate(
  client: Client,
  ownerAdminId: string,
  fingerprint: string,
  existingActor?: { customerId: string; identityId: string },
  beneficiaryCustomerId?: string,
) {
  const actor = existingActor ?? (await fixtureTelegramActor(client, ownerAdminId, false));
  const playerId = await fixtureEligiblePlayer(client, beneficiaryCustomerId ?? actor.customerId);
  const inboundId = await fixtureInboundEvent(client, actor.identityId);
  const result = await client.query<{
    candidate_id: string;
    proof_status: string;
    duplicate_state: string;
  }>(
    `select candidate_id,proof_status,duplicate_state from app.capture_telegram_cbe_bank_candidate(
      $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
    [inboundId, playerId, referenceCiphertext, fingerprint, `hmac-sha256-v1:${digest()}`],
  );
  expect(result.rows).toHaveLength(1);
  return result.rows[0]!;
}

export async function fixtureVerifiedBankSettlementFailure(
  client: Client,
  ownerAdminId: string,
  ownerAuthUserId: string,
  withPriorSourceUnavailableHold = false,
) {
  const bankReceiver = await receiver(client, ownerAuthUserId);
  await client.query(`update app.owner_provider_deposit_controls
    set enabled=true,receiver_rotation_pending=false where provider_code='cbe_bank'`);
  await client.query(`update app.cbe_bank_route_control set enabled=true,
    cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
  await client.query(`update app.feature_switches set mode='live'
    where feature_key in ('payment_verification','deposit_execution')`);
  const submitted = await candidate(client, ownerAdminId, digest());
  await client.query(
    `insert into app.cbe_bank_receipt_observations
    (candidate_id,reference_fingerprint,receiver_account_id,
      receiver_account_version,amount_minor,currency_code,occurred_at,
      retrieved_at,pdf_sha256,adapter_version)
    select candidate.id,candidate.reference_fingerprint,
      candidate.receiver_account_id,candidate.receiver_account_version,
      3000,'ETB',candidate.submitted_at,clock_timestamp(),$2::text,$3::text
    from app.cbe_bank_deposit_candidates candidate where candidate.id=$1::uuid`,
    [
      submitted.candidate_id,
      digest(),
      withPriorSourceUnavailableHold ? 'cbe-bank-v2-json-v1' : 'cbe-bank-vat-receipt-v1',
    ],
  );
  await client.query(
    `update app.cbe_bank_lookup_jobs
    set status='held_review',last_reason='settlement_failed'
    where candidate_id=$1::uuid`,
    [submitted.candidate_id],
  );
  await client.query(
    `insert into app.cbe_bank_review_holds(candidate_id,reason_code,recorded_at)
    values ($1::uuid,$2::text,clock_timestamp()-interval '1 minute')`,
    [
      submitted.candidate_id,
      withPriorSourceUnavailableHold ? 'source_unavailable' : 'settlement_failed',
    ],
  );
  if (withPriorSourceUnavailableHold) {
    const origin = await client.query<{ origin_identity_id: string }>(
      `select origin_identity_id from app.cbe_bank_deposit_candidates
        where id=$1::uuid`,
      [submitted.candidate_id],
    );
    const inboundId = await fixtureInboundEvent(client, origin.rows[0]!.origin_identity_id);
    const tokenFingerprint = digest();
    await client.query(
      `insert into app.cbe_bank_v2_source_tokens
        (candidate_id,token_ciphertext,token_fingerprint)
        values ($1::uuid,$2::text,$3::text)`,
      [
        submitted.candidate_id,
        `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`,
        tokenFingerprint,
      ],
    );
    await client.query(
      `insert into app.cbe_bank_v2_followup_events
        (origin_inbound_event_id,candidate_id,token_fingerprint)
        values ($1::uuid,$2::uuid,$3::text)`,
      [inboundId, submitted.candidate_id, tokenFingerprint],
    );
  }
  return { candidateId: submitted.candidate_id, receiver: bankReceiver };
}

export function registerCbeBankLocalSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
) {
  describe('CBE Bank local payment boundary', () => {
    beforeAll(async () => {
      for (const name of [
        '20261223124000_cbe_bank_receipt_foundation.sql',
        '20261223130000_cbe_bank_source_queue.sql',
        '20261223131000_cbe_bank_owner_receiver.sql',
        '20261223132000_cbe_bank_telegram_candidate.sql',
        '20261223133000_cbe_bank_atomic_settlement.sql',
        '20261223134000_cbe_bank_execution_admission.sql',
        '20261223135000_cbe_bank_owner_and_destination.sql',
        '20261223136000_cbe_bank_customer_grants.sql',
        '20261223137000_cbe_bank_telegram_outcomes.sql',
        '20261223138000_cbe_bank_owner_review.sql',
        '20261223139000_cbe_bank_owner_manual_credit.sql',
        '20261223162135_cbe_bank_customer_grant_pause_for_runtime_handoff_20261223.sql',
        '20261223164744_cbe_bank_owner_grant_pause_for_runtime_handoff_20261223.sql',
        '20261223165444_cbe_bank_settlement_entrypoint_only.sql',
        '20261223194500_cbe_bank_beneficiary_binding.sql',
        '20261223203554_cbe_bank_resolved_outside_credit_reply.sql',
        '20261223205336_cbe_bank_owner_submitted_payments.sql',
        '20261223211220_cbe_bank_transition_readiness.sql',
        '20261223213315_emergency_owner_bank_list_preflight_revoke.sql',
        '20261223213343_emergency_owner_bank_list_base_grant_revoke.sql',
        '20261223214700_cbe_bank_owner_submitted_grant_after_runtime.sql',
        '20261223222500_cbe_bank_fast_not_found.sql',
        '20261224121500_cbe_bank_bounded_source_retries.sql',
        '20261224144500_cbe_bank_stopped_owner_resolution.sql',
        '20261224223439_cbe_bank_terminal_duplicate_owner_status.sql',
        '20261226110000_cbe_bank_stale_owner_resolution.sql',
        '20261226205000_receiver_review_immediate_presentation.sql',
        '20261227110000_isolated_owner_review_receiver_rotation.sql',
        '20261227120000_cbe_bank_isolated_owner_review_receiver_rotation.sql',
        '20261227130000_cbe_bank_confirmed_wrong_receiver.sql',
        '20261227143000_cbe_bank_unavailable_owner_resolution.sql',
        '20261227160000_owner_pause_payment_review_guard.sql',
        '20261227161000_owner_pause_safe_resolution.sql',
        '20261227162000_method_pause_history_independent_of_global_resume.sql',
        '20261227163000_owner_pause_history_resume_and_list_grant.sql',
        '20261227183000_owner_global_wallet_resume_history.sql',
        '20261228100000_cbe_bank_v2_receipt_source.sql',
        '20261228103000_cbe_bank_v2_followup_same_ft.sql',
        '20261228103100_cbe_bank_v2_followup_leased_staging.sql',
      ]) {
        await getClient().query(await readFile(join(getMigrationsDirectory(), name), 'utf8'));
        await getClient().query(
          'insert into sql_integration.applied_migrations(filename) values($1)',
          [name],
        );
      }
    });
    registerCbeBankV2LeasedFollowupSqlTests(getClient, getOwnerAdminId, getOwnerAuthUserId);
    it('attaches a v2 source atomically and settles through the existing one-use claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        // The disposable baseline leaves customer bank intake grant paused for its
        // runtime handoff. Restore it only inside this transaction.
        await client.query(`grant execute on function
          app.capture_telegram_cbe_bank_candidate(
            uuid,text,text,text,text,smallint,smallint,text)
          to fetanagent_player_actions`);
        const permissions = await client.query<{
          old_claim: boolean;
          new_claim: boolean;
          completion: boolean;
          lookup_capture: boolean;
          old_capture: boolean;
          new_capture: boolean;
          action_claim: boolean;
          lookup_token_select: boolean;
          action_token_select: boolean;
        }>(`select
          has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
            'app.claim_cbe_bank_lookup_job()', 'EXECUTE') as old_claim,
          has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
            'app.claim_cbe_bank_lookup_job_v2()', 'EXECUTE') as new_claim,
          has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
            'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
            'EXECUTE') as completion,
          has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
            'app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)',
            'EXECUTE') as lookup_capture,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)',
            'EXECUTE') as old_capture,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)',
            'EXECUTE') as new_capture,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.claim_cbe_bank_lookup_job_v2()', 'EXECUTE') as action_claim,
          has_table_privilege('fetanagent_cbe_bank_lookup_runtime',
            'app.cbe_bank_v2_source_tokens', 'SELECT') as lookup_token_select,
          has_table_privilege('fetanagent_player_actions_runtime',
            'app.cbe_bank_v2_source_tokens', 'SELECT') as action_token_select`);
        expect(permissions.rows).toEqual([
          {
            old_claim: true,
            new_claim: true,
            completion: true,
            lookup_capture: false,
            old_capture: true,
            new_capture: true,
            action_claim: false,
            lookup_token_select: false,
            action_token_select: false,
          },
        ]);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const inboundId = await fixtureInboundEvent(client, actor.identityId);
        const fingerprint = digest();
        const tokenFingerprint = digest();
        const tokenCiphertext = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(28)}`;
        const semanticHmac = `hmac-sha256-v1:${digest()}`;
        const params = [
          inboundId,
          playerId,
          referenceCiphertext,
          fingerprint,
          semanticHmac,
          tokenCiphertext,
          tokenFingerprint,
        ];
        const captured = await client.query<{
          candidate_id: string;
          proof_status: string;
          request_replayed: boolean;
        }>(
          `select candidate_id,proof_status,request_replayed
            from app.capture_telegram_cbe_bank_v2_candidate(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
              2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          params,
        );
        expect(captured.rows[0]?.proof_status).toBe('pending_lookup');
        expect(captured.rows[0]?.request_replayed).toBe(false);
        const replay = await client.query<{ request_replayed: boolean }>(
          `select request_replayed from app.capture_telegram_cbe_bank_v2_candidate(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
              2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          params,
        );
        expect(replay.rows[0]?.request_replayed).toBe(true);
        const legacyClaim = await client.query('select * from app.claim_cbe_bank_lookup_job()');
        expect(legacyClaim.rows).toHaveLength(0);
        const v2Claim = await client.query<{
          candidate_id: string;
          lease_token: string;
          v2_token_ciphertext: string;
          v2_token_fingerprint: string;
        }>('select * from app.claim_cbe_bank_lookup_job_v2()');
        expect(v2Claim.rows).toHaveLength(1);
        expect(v2Claim.rows[0]?.candidate_id).toBe(captured.rows[0]?.candidate_id);
        expect(v2Claim.rows[0]?.v2_token_ciphertext).toBe(tokenCiphertext);
        expect(v2Claim.rows[0]?.v2_token_fingerprint).toBe(tokenFingerprint);
        const occurred = (await client.query<{ at: Date }>('select clock_timestamp() as at'))
          .rows[0]!.at;
        const bankDigest = digest();
        await client.query(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,2500,$5::timestamptz,$6::text,null)`,
          [
            captured.rows[0]!.candidate_id,
            v2Claim.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            occurred,
            bankDigest,
          ],
        );
        const observation = await client.query<{ adapter_version: string }>(
          `select adapter_version from app.cbe_bank_receipt_observations
            where candidate_id=$1::uuid`,
          [captured.rows[0]!.candidate_id],
        );
        expect(observation.rows[0]?.adapter_version).toBe('cbe-bank-v2-json-v1');
        const settled = await client.query<{ payment_claim_id: string }>(
          'select * from app.finalize_cbe_bank_verified_candidate($1::uuid)',
          [captured.rows[0]!.candidate_id],
        );
        expect(settled.rows[0]?.payment_claim_id).toBeTruthy();
        const evidence = await client.query<{
          adapter_version: string;
          evidence_digest: string;
        }>(
          `select evidence.adapter_version,evidence.evidence_digest
            from app.cbe_bank_settlement_lineages lineage
            join app.provider_payment_evidence evidence
              on evidence.id=lineage.provider_payment_evidence_id
            where lineage.candidate_id=$1::uuid`,
          [captured.rows[0]!.candidate_id],
        );
        expect(evidence.rows).toEqual([
          { adapter_version: 'cbe-bank-v2-json-v1', evidence_digest: bankDigest },
        ]);

        // A later v2 message must never turn a previously captured FT-only
        // candidate or its PDF observation into v2 evidence.
        const ftOnlyActor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const ftOnlyPlayerId = await fixtureEligiblePlayer(client, ftOnlyActor.customerId);
        const ftOnlyInboundId = await fixtureInboundEvent(client, ftOnlyActor.identityId);
        const ftOnlyFingerprint = digest();
        const ftOnlyHmac = `hmac-sha256-v1:${digest()}`;
        const ftOnlyParams = [
          ftOnlyInboundId,
          ftOnlyPlayerId,
          referenceCiphertext,
          ftOnlyFingerprint,
          ftOnlyHmac,
          `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(28)}`,
          digest(),
        ];
        const ftOnly = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_candidate(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
            2::smallint,2::smallint,$5::text)`,
          ftOnlyParams.slice(0, 5),
        );
        const legacyLease = await client.query<{ lease_token: string }>(
          'select lease_token from app.claim_cbe_bank_lookup_job()',
        );
        expect(legacyLease.rows).toHaveLength(1);
        const tryV2Replay = async () => {
          await client.query('savepoint ft_only_v2_replay');
          await expect(
            client.query(
              `select * from app.capture_telegram_cbe_bank_v2_candidate(
                $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
                2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
              ftOnlyParams,
            ),
          ).rejects.toThrow(/lacks source provenance/u);
          await client.query('rollback to savepoint ft_only_v2_replay');
        };
        await tryV2Replay();
        await client.query(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,2500,$5::timestamptz,$6::text,null)`,
          [
            ftOnly.rows[0]!.candidate_id,
            legacyLease.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            occurred,
            digest(),
          ],
        );
        await tryV2Replay();
        const ftOnlySource = await client.query<{
          token_count: string;
          adapter_version: string;
        }>(
          `select (select count(*) from app.cbe_bank_v2_source_tokens
            where candidate_id=$1::uuid)::text as token_count,
            observation.adapter_version
            from app.cbe_bank_receipt_observations observation
            where observation.candidate_id=$1::uuid`,
          [ftOnly.rows[0]!.candidate_id],
        );
        expect(ftOnlySource.rows).toEqual([
          { token_count: '0', adapter_version: 'cbe-bank-vat-receipt-v1' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
    it('uses a later same-player v2 receipt to replace an unleased FT PDF retry exactly once', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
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
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const firstInbound = await fixtureInboundEvent(client, actor.identityId);
        const laterInbound = await fixtureInboundEvent(client, actor.identityId);
        const fingerprint = digest();
        const oldProof = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_candidate(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
            2::smallint,2::smallint,$5::text)`,
          [firstInbound, playerId, referenceCiphertext, fingerprint, `hmac-sha256-v1:${digest()}`],
        );
        const firstId = oldProof.rows[0]!.candidate_id;
        await client.query(
          `update app.cbe_bank_lookup_jobs set status='retry_wait',
          last_reason='unavailable',attempt_count=5,
          run_after=clock_timestamp()+interval '1 minute'
          where candidate_id=$1::uuid`,
          [firstId],
        );
        const token = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(28)}`;
        const tokenFingerprint = digest();
        const params = [
          laterInbound,
          playerId,
          referenceCiphertext,
          fingerprint,
          `hmac-sha256-v1:${digest()}`,
          token,
          tokenFingerprint,
        ];
        const sql = `select * from app.capture_telegram_cbe_bank_v2_candidate_with_followup(
          $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
          2::smallint,2::smallint,$5::text,$6::text,$7::text)`;
        const upgraded = await client.query<{
          candidate_id: string;
          proof_status: string;
          request_replayed: boolean;
          duplicate_state: string;
        }>(sql, params);
        expect(upgraded.rows[0]).toMatchObject({
          candidate_id: firstId,
          proof_status: 'pending_lookup',
          request_replayed: false,
          duplicate_state: 'none',
        });
        const replay = await client.query<{ request_replayed: boolean }>(sql, params);
        expect(replay.rows[0]?.request_replayed).toBe(true);
        const state = await client.query<{
          candidates: string;
          tokens: string;
          followups: string;
          status: string;
          attempt_count: number;
          consumed: boolean;
        }>(
          `select
          (select count(*)::text from app.cbe_bank_deposit_candidates
            where reference_fingerprint=$1::text) as candidates,
          (select count(*)::text from app.cbe_bank_v2_source_tokens
            where candidate_id=$2::uuid) as tokens,
          (select count(*)::text from app.cbe_bank_v2_followup_events
            where candidate_id=$2::uuid) as followups,
          (select status from app.cbe_bank_lookup_jobs
            where candidate_id=$2::uuid) as status,
          (select attempt_count from app.cbe_bank_lookup_jobs
            where candidate_id=$2::uuid) as attempt_count,
          (select processed_at is not null from app.inbound_events
            where id=$3::uuid) as consumed`,
          [fingerprint, firstId, laterInbound],
        );
        expect(state.rows).toEqual([
          {
            candidates: '1',
            tokens: '1',
            followups: '1',
            status: 'queued',
            attempt_count: 0,
            consumed: true,
          },
        ]);
        expect(
          (await client.query('select * from app.claim_cbe_bank_lookup_job()')).rows,
        ).toHaveLength(0);
        const lease = await client.query<{ candidate_id: string; lease_token: string }>(
          'select candidate_id,lease_token from app.claim_cbe_bank_lookup_job_v2()',
        );
        expect(lease.rows[0]?.candidate_id).toBe(firstId);
        await client.query(
          `select app.complete_cbe_bank_lookup_job(
          $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,3000,
          clock_timestamp(),$5::text,null)`,
          [
            firstId,
            lease.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            digest(),
          ],
        );
        const settled = await client.query<{ payment_claim_id: string; execution_job_id: string }>(
          `select payment_claim_id,execution_job_id
            from app.finalize_cbe_bank_verified_candidate($1::uuid)`,
          [firstId],
        );
        expect(settled.rows[0]?.payment_claim_id).toBeTruthy();
        const executable = await client.query<{ deposit_payment_claim_id: string }>(
          `select deposit_payment_claim_id
            from app.assess_cbe_bank_execution_job($1::uuid)`,
          [settled.rows[0]!.execution_job_id],
        );
        expect(executable.rows).toEqual([
          { deposit_payment_claim_id: settled.rows[0]!.payment_claim_id },
        ]);
        const oneUse = await client.query<{ claims: string; jobs: string; adapter: string }>(
          `select
            (select count(*)::text from app.deposit_payment_claims claim
              join app.cbe_bank_settlement_lineages lineage
                on lineage.deposit_payment_claim_id=claim.id
              where lineage.candidate_id=$1::uuid) as claims,
            (select count(*)::text from app.deposit_jobs job
              join app.cbe_bank_settlement_lineages lineage
                on lineage.execution_job_id=job.id
              where lineage.candidate_id=$1::uuid) as jobs,
            (select adapter_version from app.cbe_bank_receipt_observations
              where candidate_id=$1::uuid) as adapter`,
          [firstId],
        );
        expect(oneUse.rows).toEqual([{ claims: '1', jobs: '1', adapter: 'cbe-bank-v2-json-v1' }]);
        const duplicateInbound = await fixtureInboundEvent(client, actor.identityId);
        const duplicateParams = [
          duplicateInbound,
          playerId,
          referenceCiphertext,
          fingerprint,
          `hmac-sha256-v1:${digest()}`,
          `cbe-bank-v2-token-v1.${'G'.repeat(16)}.${'H'.repeat(22)}.${'I'.repeat(28)}`,
          digest(),
        ];
        const duplicate = await client.query<{
          candidate_id: string;
          proof_status: string;
          request_replayed: boolean;
        }>(sql, duplicateParams);
        expect(duplicate.rows[0]?.candidate_id).not.toBe(firstId);
        expect(duplicate.rows[0]).toMatchObject({
          proof_status: 'already_used',
          request_replayed: false,
        });
        const duplicateReplay = await client.query<{ request_replayed: boolean }>(
          sql,
          duplicateParams,
        );
        expect(duplicateReplay.rows[0]?.request_replayed).toBe(true);
        const duplicateAudit = await client.query<{ consumed: boolean; reason_code: string }>(
          `select inbound.processed_at is not null as consumed,hold.reason_code
            from app.inbound_events inbound
            join app.cbe_bank_deposit_candidates candidate
              on candidate.origin_inbound_event_id=inbound.id
            join app.cbe_bank_review_holds hold on hold.candidate_id=candidate.id
            where inbound.id=$1::uuid`,
          [duplicateInbound],
        );
        expect(duplicateAudit.rows).toEqual([
          { consumed: true, reason_code: 'duplicate_reference' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
    it('continues an unresolved source-unavailable FT through later v2 evidence without a second claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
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
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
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
        await client.query(
          `update app.cbe_bank_lookup_jobs set status='held_review',
          last_reason='source_unavailable' where candidate_id=$1::uuid`,
          [firstId],
        );
        await client.query(
          `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
          values($1::uuid,'source_unavailable')`,
          [firstId],
        );
        const result = await client.query<{ proof_status: string; duplicate_state: string }>(
          `select proof_status,duplicate_state from
            app.capture_telegram_cbe_bank_v2_candidate_with_followup(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
              2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            laterInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(28)}`,
            digest(),
          ],
        );
        expect(result.rows).toEqual([{ proof_status: 'pending_lookup', duplicate_state: 'none' }]);
        const changed = await client.query<{
          candidates: string;
          tokens: string;
          consumed: boolean;
        }>(
          `select (select count(*)::text from app.cbe_bank_deposit_candidates
            where reference_fingerprint=$1::text) as candidates,
            (select count(*)::text from app.cbe_bank_v2_source_tokens
              where candidate_id=$2::uuid) as tokens,
            (select processed_at is not null from app.inbound_events
              where id=$3::uuid) as consumed`,
          [fingerprint, firstId, laterInbound],
        );
        expect(changed.rows).toEqual([{ candidates: '1', tokens: '1', consumed: true }]);
        const listed = await client.query<{ review_reason: string | null }>(
          `select review_reason from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'pending',50,0) where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), firstId],
        );
        expect(listed.rows).toEqual([{ review_reason: null }]);
        for (const decision of ['approve', 'reject'] as const) {
          await client.query('savepoint owner_v2_retry');
          await client.query(
            `update app.cbe_bank_lookup_jobs set status='retry_wait',
              last_reason='unavailable' where candidate_id=$1::uuid`,
            [firstId],
          );
          const ownerRetry = await client.query<{ review_reason: string }>(
            `select review_reason from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,'pending',50,0) where candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), firstId],
          );
          expect(ownerRetry.rows).toEqual([{ review_reason: 'source_unavailable' }]);
          await client.query(
            `select app.resolve_owner_cbe_bank_unavailable_payment(
              $1::uuid,$2::uuid,gen_random_uuid(),$3::text,
              $4::bigint,$5::uuid,true,true)`,
            [
              getOwnerAuthUserId(),
              firstId,
              decision,
              decision === 'approve' ? 3000 : null,
              decision === 'approve' ? bankReceiver.receiver_revision_id : null,
            ],
          );
          const resolved = await client.query<{ duplicate_state: string; claims: string }>(
            `select app.cbe_bank_duplicate_state($1::uuid) as duplicate_state,
              (select count(*)::text from app.cbe_bank_settlement_lineages
                where candidate_id=$1::uuid) as claims`,
            [firstId],
          );
          expect(resolved.rows).toEqual([
            { duplicate_state: decision === 'approve' ? 'credited' : 'closed', claims: '0' },
          ]);
          await client.query('rollback to savepoint owner_v2_retry');
          await client.query('release savepoint owner_v2_retry');
        }
        await client.query('savepoint stale_v2');
        const staleLease = await client.query<{ lease_token: string }>(
          'select lease_token from app.claim_cbe_bank_lookup_job_v2() where candidate_id=$1::uuid',
          [firstId],
        );
        await client.query(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,3000,
            clock_timestamp()-interval '2 hours',$5::text,null)`,
          [
            firstId,
            staleLease.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            digest(),
          ],
        );
        const staleReview = await client.query<{
          review_reason: string;
          allowed: boolean;
        }>(
          `select review_reason,
            app.owner_can_resolve_cbe_bank_stale_payment($1::uuid,$2::uuid) as allowed
            from app.list_owner_cbe_bank_submitted_payments($1::uuid,'pending',50,0)
            where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), firstId],
        );
        expect(staleReview.rows).toEqual([{ review_reason: 'payment_stale', allowed: true }]);
        await client.query('rollback to savepoint stale_v2');
        const lease = await client.query<{ lease_token: string }>(
          'select lease_token from app.claim_cbe_bank_lookup_job_v2() where candidate_id=$1::uuid',
          [firstId],
        );
        expect(lease.rows[0]?.lease_token).toBeTruthy();
        await client.query(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,3000,
            clock_timestamp(),$5::text,null)`,
          [
            firstId,
            lease.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            digest(),
          ],
        );
        const settled = await client.query<{ payment_claim_id: string; execution_job_id: string }>(
          `select payment_claim_id,execution_job_id
            from app.finalize_cbe_bank_verified_candidate($1::uuid)`,
          [firstId],
        );
        expect(settled.rows[0]?.payment_claim_id).toBeTruthy();
        const executable = await client.query<{ deposit_payment_claim_id: string }>(
          `select deposit_payment_claim_id
            from app.assess_cbe_bank_execution_job($1::uuid)`,
          [settled.rows[0]!.execution_job_id],
        );
        expect(executable.rows).toEqual([
          { deposit_payment_claim_id: settled.rows[0]!.payment_claim_id },
        ]);
        const claims = await client.query<{ count: string }>(
          `select count(*)::text from app.cbe_bank_settlement_lineages
            where candidate_id=$1::uuid`,
          [firstId],
        );
        expect(claims.rows).toEqual([{ count: '1' }]);
      } finally {
        await client.query('rollback');
      }
    });
    it.each([
      ['owner_approved', 'credited'],
      ['owner_rejected', 'closed'],
      ['method_paused', 'owner_review'],
      ['final_sent', 'closed'],
      ['final_sent_then_owner_approved', 'credited'],
    ] as const)('keeps a held FT blocked after %s', async (blocker, expectedState) => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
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
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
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
        await client.query(
          `update app.cbe_bank_lookup_jobs set status='held_review',
            last_reason='source_unavailable' where candidate_id=$1::uuid`,
          [firstId],
        );
        await client.query(
          `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
            values($1::uuid,'source_unavailable')`,
          [firstId],
        );
        if (blocker === 'owner_rejected' || blocker === 'owner_approved') {
          await client.query(
            `select app.resolve_owner_cbe_bank_unavailable_payment(
              $1::uuid,$2::uuid,gen_random_uuid(),$3::text,
              $4::bigint,$5::uuid,true,true)`,
            [
              getOwnerAuthUserId(),
              firstId,
              blocker === 'owner_approved' ? 'approve' : 'reject',
              blocker === 'owner_approved' ? 3000 : null,
              blocker === 'owner_approved' ? bankReceiver.receiver_revision_id : null,
            ],
          );
        } else if (blocker === 'method_paused') {
          await client.query(
            `insert into app.owner_provider_deposit_control_requests(
              request_id,provider_code,requested_enabled,actor_admin_id)
              values(gen_random_uuid(),'cbe_bank',false,$1::uuid)`,
            [getOwnerAdminId()],
          );
        } else {
          await client.query(
            `insert into app.telegram_deposit_outcome_deliveries(
              bank_candidate_id,notification_stage,private_chat_id,
              reference_masked,outcome_code,status,lease_token,
              telegram_message_id,sent_at)
              select $1::uuid,'final',telegram_identity.private_chat_id,
                '***BCDE','not_verified','sent',gen_random_uuid(),1,
                clock_timestamp()
              from app.telegram_identities telegram_identity
              where telegram_identity.customer_identity_id=$2::uuid`,
            [firstId, actor.identityId],
          );
          if (blocker === 'final_sent_then_owner_approved')
            await client.query(
              `select app.resolve_owner_cbe_bank_unavailable_payment(
                $1::uuid,$2::uuid,gen_random_uuid(),'approve',
                3000::bigint,$3::uuid,true,true)`,
              [getOwnerAuthUserId(), firstId, bankReceiver.receiver_revision_id],
            );
        }
        const result = await client.query<{ proof_status: string; duplicate_state: string }>(
          `select proof_status,duplicate_state from
            app.capture_telegram_cbe_bank_v2_candidate_with_followup(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
              2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            laterInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(28)}`,
            digest(),
          ],
        );
        expect(result.rows).toEqual([
          { proof_status: 'already_used', duplicate_state: expectedState },
        ]);
        const unchanged = await client.query<{ tokens: string; status: string; consumed: boolean }>(
          `select
            (select count(*)::text from app.cbe_bank_v2_source_tokens
              where candidate_id=$1::uuid) as tokens,
            (select status from app.cbe_bank_lookup_jobs
              where candidate_id=$1::uuid) as status,
            (select processed_at is not null from app.inbound_events
              where id=$2::uuid) as consumed`,
          [firstId, laterInbound],
        );
        expect(unchanged.rows).toEqual([
          { tokens: '0', status: 'held_review', consumed: blocker !== 'method_paused' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
    it('stages a later v2 receipt without preempting the active PDF lease', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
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
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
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
        const lease = await client.query<{ lease_token: string }>(
          'select lease_token from app.claim_cbe_bank_lookup_job()',
        );
        expect(lease.rows).toHaveLength(1);
        const staged = await client.query<{ candidate_id: string; proof_status: string }>(
          `select candidate_id,proof_status
            from app.capture_telegram_cbe_bank_v2_candidate_with_followup(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
            2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            laterInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(28)}`,
            digest(),
          ],
        );
        expect(staged.rows).toEqual([
          { candidate_id: first.rows[0]!.candidate_id, proof_status: 'pending_lookup' },
        ]);
        const unchanged = await client.query<{
          status: string;
          tokens: string;
          staged: string;
          consumed: boolean;
        }>(
          `select (select status from app.cbe_bank_lookup_jobs
            where candidate_id=$1::uuid) as status,
            (select count(*)::text from app.cbe_bank_v2_source_tokens
              where candidate_id=$1::uuid) as tokens,
            (select count(*)::text from app.cbe_bank_v2_leased_followups
              where candidate_id=$1::uuid) as staged,
            (select processed_at is not null from app.inbound_events
              where id=$2::uuid) as consumed`,
          [first.rows[0]!.candidate_id, laterInbound],
        );
        expect(unchanged.rows).toEqual([
          { status: 'leased', tokens: '0', staged: '1', consumed: true },
        ]);
        const completion = await client.query<{ result: string }>(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,
            'unavailable',null,null,null,null,null,null) as result`,
          [first.rows[0]!.candidate_id, lease.rows[0]!.lease_token],
        );
        expect(completion.rows[0]?.result).toBe('retry_wait');
        const promoted = await client.query<{
          candidate_id: string;
          v2_token_ciphertext: string;
        }>('select candidate_id,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v2()');
        expect(promoted.rows[0]?.candidate_id).toBe(first.rows[0]!.candidate_id);
        expect(promoted.rows[0]?.v2_token_ciphertext).toBeTruthy();
      } finally {
        await client.query('rollback');
      }
    });
    it('does not attach a v2 source when the later sender selects a different Player', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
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
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const originalPlayer = await fixtureEligiblePlayer(client, actor.customerId);
        const otherPlayer = await fixtureEligiblePlayer(client, actor.customerId);
        const firstInbound = await fixtureInboundEvent(client, actor.identityId);
        const laterInbound = await fixtureInboundEvent(client, actor.identityId);
        const fingerprint = digest();
        const first = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_candidate(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
            2::smallint,2::smallint,$5::text)`,
          [
            firstInbound,
            originalPlayer,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        const second = await client.query<{
          candidate_id: string;
          proof_status: string;
          duplicate_state: string;
        }>(
          `select candidate_id,proof_status,duplicate_state from
          app.capture_telegram_cbe_bank_v2_candidate_with_followup(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',
            2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            laterInbound,
            otherPlayer,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(28)}`,
            digest(),
          ],
        );
        expect(second.rows[0]?.candidate_id).not.toBe(first.rows[0]!.candidate_id);
        expect(second.rows[0]?.proof_status).toBe('already_used');
        expect(second.rows[0]?.duplicate_state).toBe('same_account_pending');
        const unchanged = await client.query<{ tokens: string; followups: string }>(
          `select (select count(*)::text from app.cbe_bank_v2_source_tokens
            where candidate_id=$1::uuid) as tokens,
            (select count(*)::text from app.cbe_bank_v2_followup_events
              where candidate_id=$1::uuid) as followups`,
          [first.rows[0]!.candidate_id],
        );
        expect(unchanged.rows).toEqual([{ tokens: '0', followups: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });
    it.each([
      ['approve', 'held_review'],
      ['reject', 'held_review'],
      ['approve', 'retry_wait'],
      ['reject', 'retry_wait'],
    ] as const)(
      'reserves a source-unavailable FT after Owner %s from %s without an automatic credit',
      async (decision, lookupState) => {
        const client = getClient();
        await client.query('begin');
        try {
          const bankReceiver = await receiver(client, getOwnerAuthUserId());
          await client.query(`update app.owner_provider_deposit_controls
            set enabled = true, receiver_rotation_pending = false
            where provider_code = 'cbe_bank'`);
          await client.query(`update app.cbe_bank_route_control set enabled = true,
            cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
          await client.query(`update app.feature_switches set mode = 'live'
            where feature_key in ('payment_verification','deposit_execution')`);
          const submitted = await candidate(client, getOwnerAdminId(), digest());
          await client.query(
            `update app.cbe_bank_lookup_jobs set status=$2::text,
              last_reason=$3::text,attempt_count=2
              where candidate_id=$1::uuid`,
            [
              submitted.candidate_id,
              lookupState,
              lookupState === 'held_review' ? 'source_unavailable' : 'unavailable',
            ],
          );
          if (lookupState === 'held_review')
            await client.query(
              `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
                values($1::uuid,'source_unavailable')`,
              [submitted.candidate_id],
            );
          const pending = await client.query<{ review_reason: string }>(
            `select review_reason from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,'pending',25,0) where candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), submitted.candidate_id],
          );
          expect(pending.rows[0]?.review_reason).toBe('source_unavailable');
          const amount = decision === 'approve' ? '30000' : null;
          const receiverId = decision === 'approve' ? bankReceiver.receiver_revision_id : null;
          const requestId = randomUUID();
          await client.query('savepoint unconfirmed');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_unavailable_payment(
              $1::uuid,$2::uuid,$3::uuid,$4::text,$5::bigint,$6::uuid,false,false)`,
              [
                getOwnerAuthUserId(),
                submitted.candidate_id,
                requestId,
                decision,
                amount,
                receiverId,
              ],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint unconfirmed');
          const result = await client.query<{
            resolution: {
              resolutionId: string;
              status: string;
              alreadyRecorded: boolean;
            };
          }>(
            `select app.resolve_owner_cbe_bank_unavailable_payment(
              $1::uuid,$2::uuid,$3::uuid,$4::text,$5::bigint,$6::uuid,$7::boolean,true)
              as resolution`,
            [
              getOwnerAuthUserId(),
              submitted.candidate_id,
              requestId,
              decision,
              amount,
              receiverId,
              true,
            ],
          );
          expect(result.rows[0]?.resolution.status).toBe(decision);
          expect(result.rows[0]?.resolution.alreadyRecorded).toBe(false);
          const replay = await client.query<{
            resolution: {
              alreadyRecorded: boolean;
            };
          }>(
            `select app.resolve_owner_cbe_bank_unavailable_payment(
              $1::uuid,$2::uuid,$3::uuid,$4::text,$5::bigint,$6::uuid,$7::boolean,true)
              as resolution`,
            [
              getOwnerAuthUserId(),
              submitted.candidate_id,
              requestId,
              decision,
              amount,
              receiverId,
              true,
            ],
          );
          expect(replay.rows[0]?.resolution.alreadyRecorded).toBe(true);
          const state = await client.query<{
            duplicate_state: string;
            evidence_count: string;
            claim_count: string;
            execution_count: string;
            delivery_count: string;
            outcome_code: string;
          }>(
            `select app.cbe_bank_duplicate_state($1::uuid) as duplicate_state,
              (select count(*)::text from app.provider_payment_evidence evidence
                join app.cbe_bank_deposit_candidates candidate
                  on candidate.payment_provider_id=evidence.payment_provider_id
                    and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
                where candidate.id=$1::uuid) as evidence_count,
              (select count(*)::text from app.cbe_bank_settlement_lineages
                where candidate_id=$1::uuid) as claim_count,
              (select count(*)::text from app.deposit_jobs job
                join app.cbe_bank_settlement_lineages lineage
                  on lineage.execution_job_id=job.id
                where lineage.candidate_id=$1::uuid) as execution_count,
              (select count(*)::text from app.telegram_deposit_outcome_deliveries
                where bank_candidate_id=$1::uuid and notification_stage='final') as delivery_count,
              (select outcome_code from app.telegram_deposit_outcome_deliveries
                where bank_candidate_id=$1::uuid and notification_stage='final') as outcome_code`,
            [submitted.candidate_id],
          );
          expect(state.rows[0]).toEqual({
            duplicate_state: decision === 'approve' ? 'credited' : 'closed',
            evidence_count: '0',
            claim_count: '0',
            execution_count: '0',
            delivery_count: '1',
            outcome_code: decision === 'approve' ? 'credited' : 'rejected',
          });
          const finalLookup = await client.query<{ status: string; reason: string; holds: string }>(
            `select job.status,job.last_reason as reason,
              (select count(*)::text from app.cbe_bank_review_holds
                where candidate_id=job.candidate_id) as holds
              from app.cbe_bank_lookup_jobs job where job.candidate_id=$1::uuid`,
            [submitted.candidate_id],
          );
          expect(finalLookup.rows[0]).toEqual({
            status: 'held_review',
            reason: 'source_unavailable',
            holds: '1',
          });
          await client.query('savepoint reserved_evidence');
          await expect(
            client.query(
              `insert into app.provider_payment_evidence(
              payment_provider_id,canonical_reference_ciphertext,
              canonical_reference_fingerprint,canonical_reference_masked,
              reference_encryption_key_version,evidence_source,provider_final_status,
              amount_minor,currency_code,occurred_at,matched_receiver_account_id,
              matched_receiver_account_version,evidence_digest,adapter_version,
              normalization_version,retrieved_at)
            select candidate.payment_provider_id,candidate.reference_ciphertext,
              candidate.reference_fingerprint,candidate.reference_masked,
              candidate.reference_key_version,'provider_receipt_lookup','completed',
              30000,'ETB',clock_timestamp(),receiver.id,receiver.version,
              $2::text,'cbe-bank-vat-receipt-v1','cbe-bank-ft-v1',clock_timestamp()
            from app.cbe_bank_deposit_candidates candidate
            join app.receiver_accounts receiver on receiver.id=candidate.receiver_account_id
            where candidate.id=$1::uuid`,
              [submitted.candidate_id, digest()],
            ),
          ).rejects.toThrow(/reserved for Owner resolution/u);
          await client.query('rollback to savepoint reserved_evidence');
          const ownerList = await client.query<{ amount_minor: string | null }>(
            `select amount_minor from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,$2::text,25,0) where candidate_id=$3::uuid`,
            [
              getOwnerAuthUserId(),
              decision === 'approve' ? 'approved' : 'rejected',
              submitted.candidate_id,
            ],
          );
          expect(ownerList.rows[0]?.amount_minor).toBe(amount);
        } finally {
          await client.query('rollback');
        }
      },
    );
    it('permits a wallet receiver change past an isolated review while preserving the claim and fence', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(
          `insert into app.receiver_accounts
          (provider_id,version,account_holder_name,account_reference_ciphertext,
           verification_reference_ciphertext,account_reference_masked,instructions,
           rotation_request_id,rotation_reason,account_reference_fingerprint,
           protection_profile_version,encryption_key_version,fingerprint_key_version)
          select provider.id,1,'Synthetic CBE Birr Receiver',
            $1::text,$1::text,'***7001',
            jsonb_build_object('customer_message','Disposable receiver fixture'),
            gen_random_uuid(),'initial_configuration',repeat('b',64),1,1,1
          from app.payment_providers provider where provider.code='cbe_birr'
            and not exists (select 1 from app.receiver_accounts receiver
              where receiver.provider_id=provider.id and receiver.status='active')`,
          [`receiver-v1.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`],
        );
        const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
        const deposit = await paidJob(client, 2500, 'cbe_birr', false);
        await client.query('savepoint active_job');
        await expect(
          client.query(`select app.require_owner_receiver_live_rotation('cbe_birr')`),
        ).rejects.toThrow(/in-flight credit/u);
        await client.query('rollback to savepoint active_job');

        await client.query(
          `update app.deposit_jobs
          set status='leased',attempt_count=1,lease_token=gen_random_uuid(),
              leased_by='synthetic-receiver-worker',
              lease_expires_at=clock_timestamp()+interval '5 minutes'
          where id=$1::uuid`,
          [deposit.jobId],
        );
        const attempt = await client.query<{ id: string }>(
          `
          insert into app.deposit_execution_attempts
            (deposit_intent_id,deposit_job_id,platform_agent_account_id,attempt_number)
          values ($1::uuid,$2::uuid,$3::uuid,1)
          returning id`,
          [deposit.depositIntentId, deposit.jobId, policy.accountId],
        );
        await client.query(
          `update app.deposit_execution_attempts set status='final_action_fenced'
            where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_in_progress'
            where id=$1::uuid`,
          [deposit.depositIntentId],
        );
        await client.query(
          `update app.deposit_execution_attempts
            set status='reconciliation_required',exact_player_credit_match=false
            where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_uncertain'
            where id=$1::uuid`,
          [deposit.depositIntentId],
        );
        await client.query(
          `update app.deposit_jobs set status='succeeded',lease_token=null,
              leased_by=null,lease_expires_at=null,last_error_code=null
            where id=$1::uuid`,
          [deposit.jobId],
        );
        const reconciliation = await client.query<{ id: string }>(
          `insert into app.deposit_jobs
            (deposit_intent_id,job_kind,job_key,max_attempts)
            values($1::uuid,'reconcile_execution',$2::text,1) returning id`,
          [deposit.depositIntentId, `receiver-review:${randomUUID()}`],
        );
        await client.query(
          `update app.deposit_intents set status='execution_reconciliation'
            where id=$1::uuid`,
          [deposit.depositIntentId],
        );
        await client.query('savepoint active_reconciliation');
        await expect(
          client.query(`select app.require_owner_receiver_live_rotation('cbe_birr')`),
        ).rejects.toThrow(/in-flight credit/u);
        await client.query('rollback to savepoint active_reconciliation');
        await client.query(
          `update app.deposit_jobs set status='leased',attempt_count=1,
            lease_token=gen_random_uuid(),leased_by='synthetic-review-worker',
            lease_expires_at=clock_timestamp()+interval '5 minutes'
            where id=$1::uuid`,
          [reconciliation.rows[0]!.id],
        );
        await client.query(
          `insert into app.execution_reconciliations
            (deposit_execution_attempt_id,deposit_intent_id,platform_agent_account_id,
             deposit_job_id,reconciliation_number,outcome,reason_code)
            values($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,
              'ambiguous','agent_history_ambiguous')`,
          [
            attempt.rows[0]!.id,
            deposit.depositIntentId,
            policy.accountId,
            reconciliation.rows[0]!.id,
          ],
        );
        await client.query(
          `update app.deposit_jobs set status='succeeded',lease_token=null,
              leased_by=null,lease_expires_at=null,last_error_code=null
            where id=$1::uuid`,
          [reconciliation.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_execution_attempts set status='review_required'
            where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_review'
            where id=$1::uuid`,
          [deposit.depositIntentId],
        );
        await client.query(
          `insert into app.deposit_review_cases
            (deposit_intent_id,review_kind,reason_code)
            values($1::uuid,'execution','execution_uncertain')`,
          [deposit.depositIntentId],
        );
        await client.query(
          `update app.deposit_execution_attempts
            set routine_review_isolated=true where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );

        await client.query(`select app.require_owner_receiver_live_rotation('cbe_birr')`);
        const preserved = await client.query<{
          claim_count: number;
          final_action_fenced: boolean;
          isolated: boolean;
        }>(
          `select (select count(*)::integer from app.deposit_payment_claims claim
                       where claim.deposit_intent_id=attempt.deposit_intent_id) as claim_count,
                  attempt.final_action_fenced_at is not null as final_action_fenced,
                  attempt.routine_review_isolated as isolated
           from app.deposit_execution_attempts attempt where attempt.id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        expect(preserved.rows).toEqual([
          { claim_count: 1, final_action_fenced: true, isolated: true },
        ]);

        await client.query('savepoint unisolated_review');
        await client.query(
          `update app.deposit_execution_attempts
          set routine_review_isolated=false where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await expect(
          client.query(`select app.require_owner_receiver_live_rotation('cbe_birr')`),
        ).rejects.toThrow(/in-flight credit/u);
        await client.query('rollback to savepoint unisolated_review');
      } finally {
        await client.query('rollback');
      }
    });
    it('shows a replacement wallet receiver while permanently holding pre-verification submissions', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(
          `update app.owner_deposit_availability set enabled=true where singleton`,
        );
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=true where provider_code='telebirr'`);
        await client.query(`update app.receiver_sms_route_control
          set enabled=true,cutover_at=pg_catalog.clock_timestamp()-interval '1 hour'
          where singleton`);
        await client.query(`create or replace function app.owner_provider_deposit_readiness(
          p_provider_code text) returns text language sql stable security definer
          set search_path=pg_catalog as $$
          select case when p_provider_code='telebirr'
            then 'new_receiver_sms_not_seen' else 'ready' end::text $$`);
        const active = await client.query<{ id: string }>(`
          select receiver.id from app.receiver_accounts receiver
          join app.payment_providers provider on provider.id=receiver.provider_id
          where provider.code='telebirr' and receiver.status='active'`);
        if (active.rows.length === 0) {
          await client.query(
            `insert into app.receiver_accounts
            (provider_id,version,account_holder_name,account_reference_ciphertext,
             verification_reference_ciphertext,account_reference_masked,status,
             rotation_request_id,rotation_reason,account_reference_fingerprint,
             protection_profile_version,encryption_key_version,fingerprint_key_version)
            select provider.id,1,'Synthetic Receiver',
              $1::text,$1::text,'***1234','active',$2::uuid,
              'initial_configuration',$3::text,1,1,1
            from app.payment_providers provider where provider.code='telebirr'`,
            [
              `receiver-v1.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
              randomUUID(),
              digest(),
            ],
          );
        }
        const publicMethod = await client.query<{ accepting: boolean }>(`
          select accepting from app.public_provider_deposit_controls()
          where provider_code='telebirr'`);
        expect(publicMethod.rows).toEqual([{ accepting: true }]);
        const providerId = (
          await client.query<{ id: string }>(`
          select id from app.payment_providers where code='telebirr'`)
        ).rows[0]!.id;
        await client.query('select app.require_owner_provider_deposit_intake_enabled($1::uuid)', [
          providerId,
        ]);
        await client.query('savepoint strict_execution');
        await expect(
          client.query('select app.require_owner_provider_deposit_enabled($1::uuid)', [providerId]),
        ).rejects.toThrow(/replacement receiver/u);
        await client.query('rollback to savepoint strict_execution');
        const fingerprint = digest();
        const submittedAt = (
          await client.query<{ now: string }>(`select pg_catalog.clock_timestamp()::text as now`)
        ).rows[0]!.now;
        const candidateId = await fixtureCandidate(client, fingerprint, submittedAt);
        const reviewFlag = await client.query<{ owner_receiver_review_hold: boolean }>(
          `select owner_receiver_review_hold from app.receiver_sms_deposit_candidates
            where id=$1::uuid`,
          [candidateId],
        );
        expect(reviewFlag.rows).toEqual([{ owner_receiver_review_hold: true }]);
        await client.query(`create or replace function app.owner_provider_deposit_readiness(
          p_provider_code text) returns text language sql stable security definer
          set search_path=pg_catalog as $$ select 'ready'::text $$`);
        await fixturePaymentEvent(client, fingerprint, submittedAt);
        const disposition = await client.query<{ disposition: string }>(
          `select disposition from app.receiver_sms_payment_matches
            where candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(disposition.rows).toEqual([{ disposition: 'held_review' }]);
        const jobs = await client.query<{ count: string }>(
          `select count(*) from app.deposit_jobs job
            join app.receiver_sms_intent_openings opening
              on opening.deposit_intent_id=job.deposit_intent_id
            where job.job_kind='execute_deposit' and opening.candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(jobs.rows).toEqual([{ count: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('changes the bot name without changing the official receiver identity', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const active = await client.query<{ id: string; account_holder_name: string }>(`
          select receiver.id,receiver.account_holder_name
          from app.receiver_accounts receiver
          join app.payment_providers provider on provider.id=receiver.provider_id
          where provider.code='cbe_bank' and receiver.status='active'`);
        let revision = active.rows[0];
        if (!revision) {
          const created = await receiver(client, getOwnerAuthUserId());
          revision = (
            await client.query<{ id: string; account_holder_name: string }>(
              `select id,account_holder_name from app.receiver_accounts where id=$1::uuid`,
              [created.receiver_revision_id],
            )
          ).rows[0]!;
        }
        const requestId = randomUUID();
        const saved = await client.query<{ customer_display_name: string }>(
          `
          select app.set_owner_receiver_customer_display_name(
            $1::uuid,$2::uuid,$3::uuid,'Customer Bot Name') as customer_display_name`,
          [getOwnerAuthUserId(), requestId, revision.id],
        );
        expect(saved.rows).toEqual([{ customer_display_name: 'Customer Bot Name' }]);
        const display = await client.query<{
          customer_display_name: string;
          account_holder_name: string;
        }>(
          `select app.customer_receiver_display_name($1::uuid) as customer_display_name,
          account_holder_name from app.receiver_accounts where id=$1::uuid`,
          [revision.id],
        );
        expect(display.rows).toEqual([
          {
            customer_display_name: 'Customer Bot Name',
            account_holder_name: revision.account_holder_name,
          },
        ]);
        const replay = await client.query<{ customer_display_name: string }>(
          `
          select app.set_owner_receiver_customer_display_name(
            $1::uuid,$2::uuid,$3::uuid,'Customer Bot Name') as customer_display_name`,
          [getOwnerAuthUserId(), requestId, revision.id],
        );
        expect(replay.rows).toEqual(saved.rows);
        const botBoundary = await client.query<{
          direct_grant: boolean;
          destinations_use_alias: boolean;
        }>(`select pg_catalog.has_function_privilege(
            'fetanagent_player_actions',
            'app.customer_receiver_display_name(uuid)','execute') as direct_grant,
          pg_catalog.bool_and(pg_catalog.strpos(
            pg_catalog.pg_get_functiondef(destination.signature::pg_catalog.regprocedure),
            'customer_receiver_display_name') > 0)
            as destinations_use_alias
          from (values
            ('app.prepare_telegram_live_telebirr_destination(uuid,text,text)'),
            ('app.prepare_telegram_live_cbe_sms_destination(uuid,text)'),
            ('app.prepare_telegram_cbe_bank_destination(uuid,text)')
          ) destination(signature)`);
        expect(botBoundary.rows).toEqual([
          {
            direct_grant: false,
            destinations_use_alias: true,
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
    it('keeps an enabled bank method enabled when its account is replaced', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const first = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='cbe_bank'`);
        const replacement = await client.query<{ receiver_revision_id: string }>(
          `
          select receiver_revision_id from app.rotate_owner_cbe_bank_receiver(
            $1::uuid,$2::uuid,'Second Bank Receiver',$3::text,$4::text,
            '***4321','account_rotation')`,
          [
            getOwnerAuthUserId(),
            randomUUID(),
            `receiver-v1.cbe_bank.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(18)}`,
            digest(),
          ],
        );
        expect(replacement.rows).toHaveLength(1);
        const state = await client.query<{
          enabled: boolean;
          receiver_rotation_pending: boolean;
        }>(`select enabled,receiver_rotation_pending
          from app.owner_provider_deposit_controls where provider_code='cbe_bank'`);
        expect(state.rows).toEqual([{ enabled: true, receiver_rotation_pending: true }]);
        const oldReceiver = await client.query<{ status: string }>(
          `select status::text from app.receiver_accounts where id=$1::uuid`,
          [first.receiver_revision_id],
        );
        expect(oldReceiver.rows).toEqual([{ status: 'inactive' }]);
      } finally {
        await client.query('rollback');
      }
    });
    it('rotates the bank receiver past an isolated credit review without losing its claim or fence', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const firstReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submission = await candidate(client, getOwnerAdminId(), digest());
        const lookup = await client.query<{ lease_token: string }>(
          `select lease_token from app.claim_cbe_bank_lookup_job()`,
        );
        const occurred = (await client.query<{ at: Date }>(`select clock_timestamp() as at`))
          .rows[0]!.at;
        await client.query(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,2500,$5::timestamptz,$6::text,null)`,
          [
            submission.candidate_id,
            lookup.rows[0]!.lease_token,
            firstReceiver.receiver_revision_id,
            firstReceiver.revision,
            occurred,
            digest(),
          ],
        );
        const settled = await client.query<{
          deposit_intent_id: string;
          execution_job_id: string;
        }>(`select * from app.finalize_cbe_bank_verified_candidate($1::uuid)`, [
          submission.candidate_id,
        ]);
        const rotateSql = `select receiver_revision_id from app.rotate_owner_cbe_bank_receiver(
          $1::uuid,$2::uuid,'Replacement Bank Receiver',$3::text,$4::text,
          '***4321','account_rotation')`;
        const rotateArgs = [
          getOwnerAuthUserId(),
          randomUUID(),
          `receiver-v1.cbe_bank.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(18)}`,
          digest(),
        ];
        await client.query('savepoint active_execution');
        await expect(client.query(rotateSql, rotateArgs)).rejects.toThrow(/in-flight/u);
        await client.query('rollback to savepoint active_execution');

        await client.query(
          `update app.deposit_jobs set status='leased',attempt_count=1,
            lease_token=gen_random_uuid(),leased_by='synthetic-bank-worker',
            lease_expires_at=clock_timestamp()+interval '5 minutes'
          where id=$1::uuid`,
          [settled.rows[0]!.execution_job_id],
        );
        const attempt = await client.query<{ id: string }>(
          `insert into app.deposit_execution_attempts
            (deposit_intent_id,deposit_job_id,platform_agent_account_id,attempt_number)
          values($1::uuid,$2::uuid,$3::uuid,1) returning id`,
          [settled.rows[0]!.deposit_intent_id, settled.rows[0]!.execution_job_id, policy.accountId],
        );
        await client.query(
          `update app.deposit_execution_attempts
          set status='final_action_fenced' where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_in_progress'
          where id=$1::uuid`,
          [settled.rows[0]!.deposit_intent_id],
        );
        await client.query(
          `update app.deposit_execution_attempts
          set status='reconciliation_required',exact_player_credit_match=false
          where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_uncertain'
          where id=$1::uuid`,
          [settled.rows[0]!.deposit_intent_id],
        );
        await client.query(
          `update app.deposit_jobs set status='succeeded',lease_token=null,
          leased_by=null,lease_expires_at=null,last_error_code=null
          where id=$1::uuid`,
          [settled.rows[0]!.execution_job_id],
        );
        const reconciliation = await client.query<{ id: string }>(
          `insert into app.deposit_jobs(deposit_intent_id,job_kind,job_key,max_attempts)
          values($1::uuid,'reconcile_execution',$2::text,1) returning id`,
          [settled.rows[0]!.deposit_intent_id, `bank-review:${randomUUID()}`],
        );
        await client.query(
          `update app.deposit_intents set status='execution_reconciliation'
          where id=$1::uuid`,
          [settled.rows[0]!.deposit_intent_id],
        );
        await client.query('savepoint active_reconciliation');
        await expect(client.query(rotateSql, rotateArgs)).rejects.toThrow(/in-flight/u);
        await client.query('rollback to savepoint active_reconciliation');
        await client.query(
          `update app.deposit_jobs set status='leased',attempt_count=1,
          lease_token=gen_random_uuid(),leased_by='synthetic-review-worker',
          lease_expires_at=clock_timestamp()+interval '5 minutes' where id=$1::uuid`,
          [reconciliation.rows[0]!.id],
        );
        await client.query(
          `insert into app.execution_reconciliations
          (deposit_execution_attempt_id,deposit_intent_id,platform_agent_account_id,
           deposit_job_id,reconciliation_number,outcome,reason_code)
          values($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'ambiguous','agent_history_ambiguous')`,
          [
            attempt.rows[0]!.id,
            settled.rows[0]!.deposit_intent_id,
            policy.accountId,
            reconciliation.rows[0]!.id,
          ],
        );
        await client.query(
          `update app.deposit_jobs set status='succeeded',lease_token=null,
          leased_by=null,lease_expires_at=null,last_error_code=null where id=$1::uuid`,
          [reconciliation.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_execution_attempts
          set status='review_required' where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_review'
          where id=$1::uuid`,
          [settled.rows[0]!.deposit_intent_id],
        );
        await client.query(
          `insert into app.deposit_review_cases
          (deposit_intent_id,review_kind,reason_code)
          values($1::uuid,'execution','execution_uncertain')`,
          [settled.rows[0]!.deposit_intent_id],
        );
        await client.query('savepoint unisolated_review');
        await expect(client.query(rotateSql, rotateArgs)).rejects.toThrow(/in-flight/u);
        await client.query('rollback to savepoint unisolated_review');
        await client.query(
          `update app.deposit_execution_attempts
          set routine_review_isolated=true where id=$1::uuid`,
          [attempt.rows[0]!.id],
        );

        const changed = await client.query<{ receiver_revision_id: string }>(rotateSql, rotateArgs);
        expect(changed.rows).toHaveLength(1);
        const preserved = await client.query<{
          claim_count: number;
          final_action_fenced: boolean;
          isolated: boolean;
          enabled: boolean;
        }>(
          `select (select count(*)::integer from app.deposit_payment_claims claim
            where claim.deposit_intent_id=attempt.deposit_intent_id) as claim_count,
            attempt.final_action_fenced_at is not null as final_action_fenced,
            attempt.routine_review_isolated as isolated,
            (select enabled from app.owner_provider_deposit_controls
              where provider_code='cbe_bank') as enabled
          from app.deposit_execution_attempts attempt where attempt.id=$1::uuid`,
          [attempt.rows[0]!.id],
        );
        expect(preserved.rows).toEqual([
          {
            claim_count: 1,
            final_action_fenced: true,
            isolated: true,
            enabled: true,
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
    it('starts disabled with separate lookup and settlement capabilities', async () => {
      const client = getClient();
      const state = await client.query<{ enabled: boolean; provider_exists: boolean }>(`
        select control.enabled, exists(select 1 from app.payment_providers provider
          where provider.code = 'cbe_bank') as provider_exists
        from app.cbe_bank_route_control control where control.singleton`);
      expect(state.rows).toEqual([{ enabled: false, provider_exists: false }]);
      const grants = await client.query<{
        lookup_can_settle: boolean;
        settlement_can_lookup: boolean;
        player_can_capture: boolean;
        player_can_classify_any_bank_candidate: boolean;
        player_can_record_manual_bank_credit: boolean;
        owner_can_record_manual_bank_credit: boolean;
        settlement_can_finalize_directly: boolean;
        settlement_can_poll: boolean;
      }>(`
        select has_function_privilege('fetanagent_cbe_bank_lookup',
            'app.settle_next_cbe_bank_verified()', 'EXECUTE') as lookup_can_settle,
          has_function_privilege('fetanagent_cbe_bank_settlement',
            'app.claim_cbe_bank_lookup_job()', 'EXECUTE') as settlement_can_lookup,
          has_function_privilege('fetanagent_player_actions',
            'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)',
            'EXECUTE') as player_can_capture,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.cbe_bank_duplicate_state(uuid)',
            'EXECUTE') as player_can_classify_any_bank_candidate,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)',
            'EXECUTE') as player_can_record_manual_bank_credit,
          has_function_privilege('fetanagent_owner_control',
            'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)',
            'EXECUTE') as owner_can_record_manual_bank_credit,
          has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
            'app.finalize_cbe_bank_verified_candidate(uuid)',
            'EXECUTE') as settlement_can_finalize_directly,
          has_function_privilege('fetanagent_cbe_bank_settlement_runtime',
            'app.settle_next_cbe_bank_verified()',
            'EXECUTE') as settlement_can_poll`);
      expect(grants.rows).toEqual([
        {
          lookup_can_settle: false,
          settlement_can_lookup: false,
          player_can_capture: false,
          player_can_classify_any_bank_candidate: false,
          player_can_record_manual_bank_credit: false,
          owner_can_record_manual_bank_credit: false,
          settlement_can_finalize_directly: false,
          settlement_can_poll: true,
        },
      ]);
    });

    it('keeps Owner startup catalog valid both before and after the Bank list grant', async () => {
      const source = await readFile('/workspace/apps/admin/src/postgres-runtime.ts', 'utf8');
      const preflight = source.match(
        /export const OWNER_CONTROL_PREFLIGHT_SQL = `([\s\S]*?)`;/u,
      )?.[1];
      expect(preflight).toBeDefined();
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(`revoke execute on function
          app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
          from fetanagent_owner_control_runtime`);
        await client.query('set session authorization fetanagent_owner_control_runtime');
        const beforeGrant = await client.query<Record<string, boolean>>(preflight!);
        expect(beforeGrant.rows[0]).toMatchObject({
          exact_app_execute_count: true,
          all_other_app_functions_denied: true,
        });
        await client.query('reset session authorization');
        await client.query(`grant execute on function
          app.owner_payment_has_pause_history(text,timestamptz,timestamptz)
          to fetanagent_owner_control_runtime`);
        for (const granted of [true, false]) {
          if (!granted) {
            await client.query(`revoke execute on function
              app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)
              from fetanagent_owner_control`);
          }
          await client.query('set session authorization fetanagent_owner_control_runtime');
          const result = await client.query<Record<string, boolean>>(preflight!);
          expect(result.rows).toHaveLength(1);
          expect(result.rows[0]).toMatchObject({
            exact_app_execute_count: true,
            all_other_app_functions_denied: true,
          });
          await client.query('reset session authorization');
        }
      } finally {
        await client.query('rollback');
        await client.query('reset session authorization');
      }
    });

    it('exposes only the submitted-payment wrapper for stale Owner decisions', async () => {
      const grants = await getClient().query<{
        wrapper_allowed: boolean;
        direct_stale_denied: boolean;
        stale_preflight_denied: boolean;
      }>(`select
        has_function_privilege('fetanagent_owner_control',
          'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)',
          'execute') as wrapper_allowed,
        not has_function_privilege('fetanagent_owner_control',
          'app.resolve_owner_cbe_bank_stale_payment(uuid,uuid,uuid,text,boolean)',
          'execute') as direct_stale_denied,
        not has_function_privilege('fetanagent_owner_control',
          'app.owner_can_resolve_cbe_bank_stale_payment(uuid,uuid)',
          'execute') as stale_preflight_denied`);
      expect(grants.rows).toEqual([
        {
          wrapper_allowed: true,
          direct_stale_denied: true,
          stale_preflight_denied: true,
        },
      ]);
    });

    it('grants only the four CBE Bank Owner operations after runtime handoff', async () => {
      const client = getClient();
      const migration = (
        await readFile(
          join(getMigrationsDirectory(), '20261223171500_cbe_bank_owner_grants_after_runtime.sql'),
          'utf8',
        )
      )
        .replace(/(^|\n)begin;\s*/u, '$1')
        .replace(/commit;\s*$/u, '');
      await client.query('begin');
      try {
        await client.query(migration);
        const grants = await client.query<{
          owner_count: number;
          player_can_record: boolean;
          route_enabled: boolean;
        }>(`
          select (select count(*)::integer from pg_proc routine
            join pg_namespace namespace on namespace.oid = routine.pronamespace
            where namespace.nspname = 'app'
              and routine.oid in (
                'app.list_owner_cbe_bank_review_cases(uuid,integer)'::regprocedure,
                'app.list_owner_cbe_bank_manual_credits(uuid,integer)'::regprocedure,
                'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)'::regprocedure,
                'app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)'::regprocedure)
              and has_function_privilege('fetanagent_owner_control_runtime',
                routine.oid, 'EXECUTE')) as owner_count,
            has_function_privilege('fetanagent_player_actions_runtime',
              'app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)',
              'EXECUTE') as player_can_record,
            (select enabled from app.cbe_bank_route_control where singleton) as route_enabled`);
        expect(grants.rows).toEqual([
          { owner_count: 4, player_can_record: false, route_enabled: false },
        ]);
      } finally {
        await client.query('rollback');
      }
      const afterRollback = await client.query<{ allowed: boolean }>(`
        select has_function_privilege('fetanagent_owner_control_runtime',
          'app.list_owner_cbe_bank_review_cases(uuid,integer)',
          'EXECUTE') as allowed`);
      expect(afterRollback.rows).toEqual([{ allowed: false }]);
    });

    it('records only a new outside credit and rejects its later bot submission as already credited', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        const fingerprint = digest();
        const requestId = randomUUID();
        const arguments_ = [
          getOwnerAuthUserId(),
          requestId,
          referenceCiphertext,
          fingerprint,
          '***BCDE',
        ];
        const recordSql = `select app.record_owner_cbe_bank_manual_credit(
          $1::uuid,$2::uuid,$3::text,$4::text,$5::text,true) as recorded`;
        const recorded = await client.query<{
          recorded: {
            creditId: string;
            status: string;
            alreadyRecorded: boolean;
          };
        }>(recordSql, arguments_);
        expect(recorded.rows[0]!.recorded).toMatchObject({
          status: 'manually_credited',
          alreadyRecorded: false,
        });
        const replay = await client.query<{ recorded: { alreadyRecorded: boolean } }>(
          recordSql,
          arguments_,
        );
        expect(replay.rows[0]!.recorded.alreadyRecorded).toBe(true);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const later = await candidate(client, getOwnerAdminId(), fingerprint);
        expect(later).toMatchObject({
          proof_status: 'already_used',
          duplicate_state: 'credited',
        });
        const state = await client.query<{
          status: string;
          claims: string;
          execution_jobs: string;
        }>(
          `select job.status,
          (select count(*)::text from app.deposit_payment_claims claim
            join app.provider_payment_evidence evidence
              on evidence.id = claim.provider_payment_evidence_id
            where evidence.canonical_reference_fingerprint = $2::text) as claims,
          (select count(*)::text from app.deposit_jobs job
            join app.deposit_intents intent on intent.id = job.deposit_intent_id
            where intent.payment_provider_id =
              (select provider.id from app.payment_providers provider
                where provider.code = 'cbe_bank')) as execution_jobs
          from app.cbe_bank_lookup_jobs job where job.candidate_id = $1::uuid`,
          [later.candidate_id, fingerprint],
        );
        expect(state.rows).toEqual([
          {
            status: 'manually_credited',
            claims: '0',
            execution_jobs: '0',
          },
        ]);
        const approved = await client.query<{ candidate_id: string; payment_status: string }>(
          `select candidate_id,payment_status from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'approved',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(approved.rows).toContainEqual({
          candidate_id: later.candidate_id,
          payment_status: 'approved',
        });
        await expect(
          client.query(recordSql, [
            getOwnerAuthUserId(),
            randomUUID(),
            referenceCiphertext,
            fingerprint,
            '***BCDE',
          ]),
        ).rejects.toThrow(/already submitted or used/u);
      } finally {
        await client.query('rollback');
      }
    });

    it('refuses to mark an FT that the bot already submitted', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const fingerprint = digest();
        const submitted = await candidate(client, getOwnerAdminId(), fingerprint);
        expect(submitted.proof_status).toBe('pending_lookup');
        const transition = await client.query<{ transition: string; customer: string }>(
          `select app.owner_provider_deposit_transition_readiness('cbe_bank') as transition,
            app.owner_provider_deposit_readiness('cbe_bank') as customer`,
        );
        expect(transition.rows).toEqual([
          { transition: 'ready', customer: 'credit_worker_offline' },
        ]);
        await expect(
          client.query(
            `select app.require_owner_provider_deposit_transition_enabled(
              (select id from app.payment_providers where code='cbe_bank'))`,
          ),
        ).resolves.toHaveProperty('rows');
        const pending = await client.query<{ candidate_id: string; payment_status: string }>(
          `select candidate_id,payment_status from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'pending',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(pending.rows).toContainEqual({
          candidate_id: submitted.candidate_id,
          payment_status: 'pending',
        });
        await client.query(
          `update app.cbe_bank_lookup_jobs set status='held_review'
           where candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        await client.query(
          `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
           values($1::uuid,'payment_not_found')`,
          [submitted.candidate_id],
        );
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries(
             bank_candidate_id,notification_stage,private_chat_id,
             reference_masked,outcome_code,status,lease_token,
             telegram_message_id,sent_at)
           select candidate.id,'final',telegram.private_chat_id,
             candidate.reference_masked,'not_verified','sent',
             pg_catalog.gen_random_uuid(),1,pg_catalog.clock_timestamp()
           from app.cbe_bank_deposit_candidates candidate
           join app.telegram_identities telegram
             on telegram.customer_identity_id=candidate.origin_identity_id
           where candidate.id=$1::uuid`,
          [submitted.candidate_id],
        );
        const rejected = await client.query<{ candidate_id: string; payment_status: string }>(
          `select candidate_id,payment_status from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'rejected',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(rejected.rows).toContainEqual({
          candidate_id: submitted.candidate_id,
          payment_status: 'rejected',
        });
        await expect(
          client.query(
            `select app.record_owner_cbe_bank_manual_credit(
          $1::uuid,$2::uuid,$3::text,$4::text,'***BCDE',true)`,
            [getOwnerAuthUserId(), randomUUID(), referenceCiphertext, fingerprint],
          ),
        ).rejects.toThrow(/already submitted or used/u);
      } finally {
        await client.query('rollback');
      }
    });

    it('closes a duplicate FT in Owner immediately without a later contradictory bot outcome', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 hours' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const originalActor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const fingerprint = digest();
        const first = await candidate(client, getOwnerAdminId(), fingerprint, originalActor);
        const duplicate = await candidate(client, getOwnerAdminId(), fingerprint);
        expect(first.proof_status).toBe('pending_lookup');
        expect(duplicate).toMatchObject({
          proof_status: 'already_used',
          duplicate_state: 'other_account_pending',
        });

        const pending = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'pending',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(pending.rows.map((row) => row.candidate_id)).toContain(first.candidate_id);
        expect(pending.rows.map((row) => row.candidate_id)).not.toContain(duplicate.candidate_id);
        const rejected = await client.query<{
          candidate_id: string;
          payment_status: string;
          status_detail: string;
        }>(
          `select candidate_id,payment_status,status_detail
            from app.list_owner_cbe_bank_submitted_payments($1::uuid,'rejected',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(rejected.rows).toContainEqual({
          candidate_id: duplicate.candidate_id,
          payment_status: 'rejected',
          status_detail: 'Reference already submitted; no separate credit',
        });
        const duplicateState = await client.query<{
          status: string;
          reason_code: string;
          attempt_count: number;
          claims: string;
          execution_jobs: string;
        }>(
          `select lookup.status,hold.reason_code,lookup.attempt_count,
            (select count(*)::text from app.cbe_bank_settlement_lineages lineage
              where lineage.candidate_id=$1::uuid) as claims,
            (select count(*)::text from app.deposit_jobs job
              join app.cbe_bank_settlement_lineages lineage
                on lineage.execution_job_id=job.id
              where lineage.candidate_id=$1::uuid) as execution_jobs
           from app.cbe_bank_lookup_jobs lookup
           join app.cbe_bank_review_holds hold on hold.candidate_id=lookup.candidate_id
           where lookup.candidate_id=$1::uuid`,
          [duplicate.candidate_id],
        );
        expect(duplicateState.rows).toEqual([
          {
            status: 'held_review',
            reason_code: 'duplicate_reference',
            attempt_count: 0,
            claims: '0',
            execution_jobs: '0',
          },
        ]);

        // The late-notification scan would pick up this synthetic aged duplicate
        // without the exclusion. Its immediate duplicate reply is the only reply.
        const oldInboundId = await fixtureInboundEvent(client, originalActor.identityId);
        const oldDuplicate = await client.query<{ id: string }>(
          `insert into app.cbe_bank_deposit_candidates (
             origin_inbound_event_id,origin_identity_id,submitting_customer_id,
             platform_id,player_account_id,player_deposit_eligibility_decision_id,
             payment_provider_id,receiver_account_id,receiver_account_version,
             reference_ciphertext,reference_fingerprint,reference_masked,
             reference_key_version,reference_profile_version,semantic_input_hmac,
             beneficiary_customer_id,submitted_at)
           select $2::uuid,origin_identity_id,submitting_customer_id,
             platform_id,player_account_id,player_deposit_eligibility_decision_id,
             payment_provider_id,receiver_account_id,receiver_account_version,
             reference_ciphertext,reference_fingerprint,reference_masked,
             reference_key_version,reference_profile_version,semantic_input_hmac,
             beneficiary_customer_id,
             clock_timestamp() - interval '71 minutes'
           from app.cbe_bank_deposit_candidates where id=$1::uuid returning id`,
          [first.candidate_id, oldInboundId],
        );
        await client.query(
          `insert into app.cbe_bank_lookup_jobs(candidate_id,status,last_reason)
           values($1::uuid,'held_review','duplicate_reference')`,
          [oldDuplicate.rows[0]!.id],
        );
        await client.query(
          `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
           values($1::uuid,'duplicate_reference')`,
          [oldDuplicate.rows[0]!.id],
        );
        const notification = await client.query(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(notification.rows).toHaveLength(0);
        const delivery = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid`,
          [oldDuplicate.rows[0]!.id],
        );
        expect(delivery.rows[0]!.total).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('closes a new FT after two consecutive negative bank reads and promptly delivers the existing reply', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const fingerprint = digest();
        const submitted = await candidate(client, getOwnerAdminId(), fingerprint);
        const complete = async () => {
          await client.query(
            `update app.cbe_bank_lookup_jobs
            set run_after = clock_timestamp() - interval '1 second'
            where candidate_id = $1::uuid`,
            [submitted.candidate_id],
          );
          const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
            `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
          );
          expect(claimed.rows[0]?.candidate_id).toBe(submitted.candidate_id);
          const result = await client.query<{ outcome: string }>(
            `select app.complete_cbe_bank_lookup_job(
              $1::uuid,$2::uuid,'not_found_yet',null,null,null,null,null,null) as outcome`,
            [submitted.candidate_id, claimed.rows[0]!.lease_token],
          );
          return result.rows[0]!.outcome;
        };
        expect(await complete()).toBe('retry_wait');
        expect(await complete()).toBe('held_review');
        const state = await client.query<{
          status: string;
          attempt_count: number;
          last_reason: string;
          hold_reason: string;
          duplicate_state: string;
          observations: string;
          claims: string;
          execution_jobs: string;
        }>(
          `select job.status,job.attempt_count,job.last_reason,
            hold.reason_code as hold_reason,
            app.cbe_bank_duplicate_state($1::uuid) as duplicate_state,
            (select count(*)::text from app.cbe_bank_receipt_observations observation
              where observation.candidate_id=$1::uuid) as observations,
            (select count(*)::text from app.cbe_bank_settlement_lineages lineage
              where lineage.candidate_id=$1::uuid) as claims,
            (select count(*)::text from app.deposit_jobs execution
              join app.cbe_bank_settlement_lineages lineage
                on lineage.execution_job_id=execution.id
              where lineage.candidate_id=$1::uuid) as execution_jobs
          from app.cbe_bank_lookup_jobs job
          join app.cbe_bank_review_holds hold on hold.candidate_id=job.candidate_id
          where job.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(state.rows).toEqual([
          {
            status: 'held_review',
            attempt_count: 2,
            last_reason: 'payment_not_found_twice',
            hold_reason: 'payment_not_found',
            duplicate_state: 'closed',
            observations: '0',
            claims: '0',
            execution_jobs: '0',
          },
        ]);
        const rejectedBeforeMessage = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'rejected',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(rejectedBeforeMessage.rows.map((row) => row.candidate_id)).toContain(
          submitted.candidate_id,
        );
        const claimedMessage = await client.query<{
          notification_id: string;
          notification_lease_token: string;
          notification_outcome_code: string;
        }>(`select notification_id,notification_lease_token,notification_outcome_code
          from app.claim_telegram_deposit_outcome_notification()`);
        expect(claimedMessage.rows).toHaveLength(1);
        expect(claimedMessage.rows[0]!.notification_outcome_code).toBe('not_verified');
        const delivered = await client.query<{ accepted: boolean }>(
          `select app.complete_telegram_deposit_outcome_notification(
            $1::uuid,$2::uuid,'sent',42) as accepted`,
          [
            claimedMessage.rows[0]!.notification_id,
            claimedMessage.rows[0]!.notification_lease_token,
          ],
        );
        expect(delivered.rows[0]!.accepted).toBe(true);
        const rejected = await client.query<{
          candidate_id: string;
          payment_status: string;
          status_detail: string;
        }>(
          `select candidate_id,payment_status,status_detail
          from app.list_owner_cbe_bank_submitted_payments($1::uuid,'rejected',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(rejected.rows).toContainEqual({
          candidate_id: submitted.candidate_id,
          payment_status: 'rejected',
          status_detail: 'Receipt not verified; no automatic credit',
        });
      } finally {
        await client.query('rollback');
      }
    });

    it('rejects a confirmed unrelated bank receiver once without a payment claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
          `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
        );
        expect(claimed.rows[0]?.candidate_id).toBe(submitted.candidate_id);
        const completed = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'review',null,null,null,null,null,
            'confirmed_wrong_receiver') as outcome`,
          [submitted.candidate_id, claimed.rows[0]!.lease_token],
        );
        expect(completed.rows[0]!.outcome).toBe('held_review');
        const state = await client.query<{
          status: string;
          hold_reason: string;
          duplicate_state: string;
          observations: string;
          claims: string;
        }>(
          `select job.status,hold.reason_code as hold_reason,
            app.cbe_bank_duplicate_state($1::uuid) as duplicate_state,
            (select count(*)::text from app.cbe_bank_receipt_observations observation
              where observation.candidate_id=$1::uuid) as observations,
            (select count(*)::text from app.cbe_bank_settlement_lineages lineage
              where lineage.candidate_id=$1::uuid) as claims
          from app.cbe_bank_lookup_jobs job
          join app.cbe_bank_review_holds hold on hold.candidate_id=job.candidate_id
          where job.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(state.rows).toEqual([
          {
            status: 'held_review',
            hold_reason: 'confirmed_wrong_receiver',
            duplicate_state: 'closed',
            observations: '0',
            claims: '0',
          },
        ]);
        const ownerList = await client.query<{
          candidate_id: string;
          payment_status: string;
          status_detail: string;
        }>(
          `select candidate_id,payment_status,status_detail
          from app.list_owner_cbe_bank_submitted_payments($1::uuid,'rejected',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(ownerList.rows).toContainEqual({
          candidate_id: submitted.candidate_id,
          payment_status: 'rejected',
          status_detail: 'Receipt paid to a different receiver; no automatic credit',
        });
        const delivery = await client.query<{
          notification_id: string;
          notification_lease_token: string;
          notification_outcome_code: string;
        }>(`select notification_id,notification_lease_token,notification_outcome_code
          from app.claim_telegram_deposit_outcome_notification()`);
        expect(delivery.rows).toHaveLength(1);
        expect(delivery.rows[0]!.notification_outcome_code).toBe('wrong_receiver');
        await client.query(
          `select app.complete_telegram_deposit_outcome_notification(
            $1::uuid,$2::uuid,'sent',42)`,
          [delivery.rows[0]!.notification_id, delivery.rows[0]!.notification_lease_token],
        );
        const repeat = await client.query(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(repeat.rows).toHaveLength(0);
      } finally {
        await client.query('rollback');
      }
    });

    it('requires consecutive negative reads and keeps a recovered receipt eligible', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        const complete = async (kind: 'not_found_yet' | 'unavailable' | 'found') => {
          await client.query(
            `update app.cbe_bank_lookup_jobs
            set run_after = clock_timestamp() - interval '1 second'
            where candidate_id = $1::uuid`,
            [submitted.candidate_id],
          );
          const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
            `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
          );
          expect(claimed.rows[0]?.candidate_id).toBe(submitted.candidate_id);
          const result = await client.query<{ outcome: string }>(
            `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,$3::text,
              $4::uuid,$5::integer,$6::bigint,$7::timestamptz,$8::text,null) as outcome`,
            [
              submitted.candidate_id,
              claimed.rows[0]!.lease_token,
              kind,
              kind === 'found' ? bankReceiver.receiver_revision_id : null,
              kind === 'found' ? bankReceiver.revision : null,
              kind === 'found' ? 2500 : null,
              kind === 'found' ? new Date() : null,
              kind === 'found' ? digest() : null,
            ],
          );
          return result.rows[0]!.outcome;
        };
        expect(await complete('not_found_yet')).toBe('retry_wait');
        expect(await complete('unavailable')).toBe('retry_wait');
        expect(await complete('not_found_yet')).toBe('retry_wait');
        expect(await complete('found')).toBe('verified');
        const state = await client.query<{ status: string; observations: string }>(
          `select job.status,(select count(*)::text
            from app.cbe_bank_receipt_observations observation
            where observation.candidate_id=job.candidate_id) as observations
          from app.cbe_bank_lookup_jobs job where job.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(state.rows).toEqual([{ status: 'verified', observations: '1' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a slow valid receipt eligible after twelve transient source failures', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set attempt_count = 12, last_reason = 'unavailable',
            run_after = clock_timestamp() - interval '1 second'
          where candidate_id = $1::uuid`,
          [submitted.candidate_id],
        );
        const firstClaim = await client.query<{ candidate_id: string; lease_token: string }>(
          'select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()',
        );
        expect(firstClaim.rows[0]?.candidate_id).toBe(submitted.candidate_id);
        const retry = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'unavailable',null,null,null,null,null,null) as outcome`,
          [submitted.candidate_id, firstClaim.rows[0]!.lease_token],
        );
        expect(retry.rows[0]?.outcome).toBe('retry_wait');
        const waiting = await client.query<{
          status: string;
          attempt_count: number;
          delay_seconds: number;
        }>(
          `select status,attempt_count,
            round(extract(epoch from (run_after - updated_at)))::integer as delay_seconds
          from app.cbe_bank_lookup_jobs where candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(waiting.rows).toEqual([
          {
            status: 'retry_wait',
            attempt_count: 13,
            delay_seconds: 20,
          },
        ]);
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set run_after = clock_timestamp() - interval '1 second'
          where candidate_id = $1::uuid`,
          [submitted.candidate_id],
        );
        const secondClaim = await client.query<{ candidate_id: string; lease_token: string }>(
          'select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()',
        );
        expect(secondClaim.rows[0]?.candidate_id).toBe(submitted.candidate_id);
        const recovered = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,2500,clock_timestamp(),$5::text,null) as outcome`,
          [
            submitted.candidate_id,
            secondClaim.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            digest(),
          ],
        );
        expect(recovered.rows[0]?.outcome).toBe('verified');
        const state = await client.query<{ observations: string; claims: string }>(
          `select (select count(*)::text from app.cbe_bank_receipt_observations
              where candidate_id=$1::uuid) as observations,
            (select count(*)::text from app.cbe_bank_settlement_lineages
              where candidate_id=$1::uuid) as claims`,
          [submitted.candidate_id],
        );
        expect(state.rows).toEqual([{ observations: '1', claims: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('does not fast reject when the final lookup follows an unavailable bank response', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set attempt_count = 19, last_reason = 'unavailable',
            run_after = clock_timestamp() - interval '1 second'
          where candidate_id = $1::uuid`,
          [submitted.candidate_id],
        );
        const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
          `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
        );
        expect(claimed.rows[0]?.candidate_id).toBe(submitted.candidate_id);
        const complete = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'not_found_yet',null,null,null,null,null,null) as outcome`,
          [submitted.candidate_id, claimed.rows[0]!.lease_token],
        );
        expect(complete.rows[0]!.outcome).toBe('held_review');
        const state = await client.query<{ last_reason: string; duplicate_state: string }>(
          `select job.last_reason,app.cbe_bank_duplicate_state(job.candidate_id) as duplicate_state
          from app.cbe_bank_lookup_jobs job where job.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(state.rows).toEqual([
          {
            last_reason: 'payment_not_found',
            duplicate_state: 'none',
          },
        ]);
        await client.query(`select * from app.claim_telegram_deposit_outcome_notification()`);
        const deliveries = await client.query<{ count: string }>(
          `select count(*)::text as count from app.telegram_deposit_outcome_deliveries
          where bank_candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(deliveries.rows[0]!.count).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('leaves earlier submissions on their existing lookup and notification timing', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        await client.query(`update app.cbe_bank_fast_not_found_cutover
          set enabled_at = clock_timestamp() + interval '1 hour' where singleton`);
        const complete = async () => {
          await client.query(
            `update app.cbe_bank_lookup_jobs
            set run_after = clock_timestamp() - interval '1 second'
            where candidate_id = $1::uuid`,
            [submitted.candidate_id],
          );
          const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
            `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
          );
          expect(claimed.rows[0]?.candidate_id).toBe(submitted.candidate_id);
          const result = await client.query<{ outcome: string }>(
            `select app.complete_cbe_bank_lookup_job(
              $1::uuid,$2::uuid,'not_found_yet',null,null,null,null,null,null) as outcome`,
            [submitted.candidate_id, claimed.rows[0]!.lease_token],
          );
          return result.rows[0]!.outcome;
        };
        expect(await complete()).toBe('retry_wait');
        expect(await complete()).toBe('retry_wait');
        await client.query(
          `update app.cbe_bank_lookup_jobs set attempt_count=19
          where candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(await complete()).toBe('held_review');
        const result = await client.query<{
          duplicate_state: string;
          deliveries: string;
          reason_code: string;
        }>(
          `select app.cbe_bank_duplicate_state($1::uuid) as duplicate_state,
            (select count(*)::text from app.telegram_deposit_outcome_deliveries delivery
              where delivery.bank_candidate_id=$1::uuid) as deliveries,
            hold.reason_code
          from app.cbe_bank_review_holds hold where hold.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(result.rows).toEqual([
          {
            duplicate_state: 'none',
            deliveries: '0',
            reason_code: 'payment_not_found',
          },
        ]);
        await client.query(`select * from app.claim_telegram_deposit_outcome_notification()`);
        const afterPoll = await client.query<{ deliveries: string }>(
          `select count(*)::text as deliveries
            from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(afterPoll.rows[0]!.deliveries).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('credits an eligible Player belonging to another customer through one claim and fenced job', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        const occurred = (await client.query<{ at: Date }>(`select clock_timestamp() as at`))
          .rows[0]!.at;
        const fingerprint = digest();
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const beneficiary = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const first = await candidate(
          client,
          getOwnerAdminId(),
          fingerprint,
          actor,
          beneficiary.customerId,
        );
        expect(first.proof_status).toBe('pending_lookup');
        expect(first.duplicate_state).toBe('none');
        const sameAccount = await candidate(client, getOwnerAdminId(), fingerprint, actor);
        expect(sameAccount.proof_status).toBe('already_used');
        expect(sameAccount.duplicate_state).toBe('same_account_pending');
        const otherAccount = await candidate(client, getOwnerAdminId(), fingerprint);
        expect(otherAccount.proof_status).toBe('already_used');
        expect(otherAccount.duplicate_state).toBe('other_account_pending');
        const claim = await client.query<{ candidate_id: string; lease_token: string }>(
          `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
        );
        expect(claim.rows).toHaveLength(1);
        expect(claim.rows[0]!.candidate_id).toBe(first.candidate_id);
        const completed = await client.query<{ outcome: string }>(
          `
          select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,23000,$5::timestamptz,$6::text,null) as outcome`,
          [
            first.candidate_id,
            claim.rows[0]!.lease_token,
            bankReceiver.receiver_revision_id,
            bankReceiver.revision,
            occurred,
            digest(),
          ],
        );
        expect(completed.rows[0]!.outcome).toBe('verified');
        const settled = await client.query<{
          deposit_intent_id: string;
          payment_claim_id: string;
          execution_job_id: string;
          already_finalized: boolean;
        }>(`select * from app.finalize_cbe_bank_verified_candidate($1::uuid)`, [
          first.candidate_id,
        ]);
        expect(settled.rows).toHaveLength(1);
        expect(settled.rows[0]!.already_finalized).toBe(false);
        const binding = await client.query<{
          submitting_customer_id: string;
          beneficiary_customer_id: string;
          intent_customer_id: string;
        }>(
          `select candidate.submitting_customer_id,
            candidate.beneficiary_customer_id,intent.customer_id as intent_customer_id
          from app.cbe_bank_deposit_candidates candidate
          join app.cbe_bank_settlement_lineages lineage on lineage.candidate_id = candidate.id
          join app.deposit_intents intent on intent.id = lineage.deposit_intent_id
          where candidate.id = $1::uuid`,
          [first.candidate_id],
        );
        expect(binding.rows).toEqual([
          {
            submitting_customer_id: actor.customerId,
            beneficiary_customer_id: beneficiary.customerId,
            intent_customer_id: beneficiary.customerId,
          },
        ]);
        const replay = await client.query<{ already_finalized: boolean }>(
          `select * from app.finalize_cbe_bank_verified_candidate($1::uuid)`,
          [first.candidate_id],
        );
        expect(replay.rows[0]!.already_finalized).toBe(true);
        const admitted = await client.query(
          `select * from app.assess_routine_telebirr_execution_job(
          $1::uuid)`,
          [settled.rows[0]!.execution_job_id],
        );
        expect(admitted.rows).toHaveLength(1);
        const lineage = await client.query<{
          source: string;
          max_attempts: number;
          claims: string;
          jobs: string;
        }>(
          `
          select evidence.evidence_source::text as source,job.max_attempts,
            (select count(*)::text from app.deposit_payment_claims claim
              where claim.provider_payment_evidence_id = evidence.id) as claims,
            (select count(*)::text from app.deposit_jobs jobs
              where jobs.deposit_intent_id = intent.id and jobs.job_kind = 'execute_deposit') as jobs
          from app.cbe_bank_settlement_lineages bank
          join app.deposit_intents intent on intent.id = bank.deposit_intent_id
          join app.provider_payment_evidence evidence on evidence.id = bank.provider_payment_evidence_id
          join app.deposit_jobs job on job.id = bank.execution_job_id
          where bank.candidate_id = $1::uuid`,
          [first.candidate_id],
        );
        expect(lineage.rows).toEqual([
          {
            source: 'provider_receipt_lookup',
            max_attempts: 1,
            claims: '1',
            jobs: '1',
          },
        ]);
        expect(
          (
            await client.query(
              `select status from app.cbe_bank_lookup_jobs
          where candidate_id = $1::uuid`,
              [sameAccount.candidate_id],
            )
          ).rows[0]?.status,
        ).toBe('held_review');
        // Owner-attested outside credit closes an unattempted execution job.
        // A later proof of the same FT must use the existing credited reply,
        // while the submitted-FT Owner form remains forbidden above.
        await client.query(
          `update app.deposit_jobs set status='cancelled',
            last_error_code='owner_attested_outside_credit_before_action'
          where id=$1::uuid`,
          [settled.rows[0]!.execution_job_id],
        );
        await client.query(
          `update app.deposit_intents set status='execution_review'
          where id=$1::uuid`,
          [settled.rows[0]!.deposit_intent_id],
        );
        const awaitingReview = await client.query<{ duplicate_state: string }>(
          `select app.cbe_bank_duplicate_state($1::uuid) as duplicate_state`,
          [first.candidate_id],
        );
        expect(awaitingReview.rows[0]!.duplicate_state).toBe('none');
        const review = await client.query<{ id: string }>(
          `insert into app.deposit_review_cases
            (deposit_intent_id,review_kind,reason_code)
          values($1::uuid,'execution','owner_attested_outside_credit_before_action')
          returning id`,
          [settled.rows[0]!.deposit_intent_id],
        );
        const openReview = await client.query<{ duplicate_state: string }>(
          `select app.cbe_bank_duplicate_state($1::uuid) as duplicate_state`,
          [first.candidate_id],
        );
        expect(openReview.rows[0]!.duplicate_state).toBe('none');
        await client.query(
          `update app.deposit_review_cases set status='resolved',
            resolution_code='owner_attested_outside_credit_before_action'
          where id=$1::uuid`,
          [review.rows[0]!.id],
        );
        const outside = await client.query<{
          first: string;
          repeated: string;
          attempts: string;
          job_status: string;
        }>(
          `select app.cbe_bank_duplicate_state($1::uuid) as first,
            app.cbe_bank_duplicate_state($2::uuid) as repeated,
            (select count(*)::text from app.deposit_execution_attempts
              where deposit_intent_id=$3::uuid) as attempts,
            (select status::text from app.deposit_jobs
              where id=$4::uuid) as job_status`,
          [
            first.candidate_id,
            sameAccount.candidate_id,
            settled.rows[0]!.deposit_intent_id,
            settled.rows[0]!.execution_job_id,
          ],
        );
        expect(outside.rows).toEqual([
          { first: 'credited', repeated: 'credited', attempts: '0', job_status: 'cancelled' },
        ]);
        const approved = await client.query<{
          candidate_id: string;
          payment_status: string;
          status_detail: string;
        }>(
          `select candidate_id,payment_status,status_detail
          from app.list_owner_cbe_bank_submitted_payments($1::uuid,'approved',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(approved.rows).toContainEqual({
          candidate_id: first.candidate_id,
          payment_status: 'approved',
          status_detail: 'Credited outside FetanAgent; Owner confirmed',
        });
      } finally {
        await client.query('rollback');
      }
    });

    it.each(['approve', 'manually_credited', 'reject'] as const)(
      'lets Owner %s one verified CBE Bank job stopped before action exactly once',
      async (decision) => {
        const client = getClient();
        await client.query('begin');
        try {
          const bankReceiver = await receiver(client, getOwnerAuthUserId());
          await client.query(`update app.owner_provider_deposit_controls
            set enabled = true, receiver_rotation_pending = false
            where provider_code = 'cbe_bank'`);
          await client.query(`update app.cbe_bank_route_control set enabled = true,
            cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
          await client.query(`update app.feature_switches set mode = 'live'
            where feature_key in ('payment_verification','deposit_execution')`);
          const policy = await persistentPolicyFixture(client, getOwnerAuthUserId());
          const fingerprint = digest();
          const submitted = await candidate(client, getOwnerAdminId(), fingerprint);
          const claim = await client.query<{ candidate_id: string; lease_token: string }>(
            `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
          );
          expect(claim.rows[0]?.candidate_id).toBe(submitted.candidate_id);
          const occurred = (await client.query<{ at: Date }>(`select clock_timestamp() as at`))
            .rows[0]!.at;
          await client.query(
            `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
              $3::uuid,$4::integer,500000,$5::timestamptz,$6::text,null)`,
            [
              submitted.candidate_id,
              claim.rows[0]!.lease_token,
              bankReceiver.receiver_revision_id,
              bankReceiver.revision,
              occurred,
              digest(),
            ],
          );
          const settled = (
            await client.query<{
              deposit_intent_id: string;
              execution_job_id: string;
            }>(`select * from app.finalize_cbe_bank_verified_candidate($1::uuid)`, [
              submitted.candidate_id,
            ])
          ).rows[0]!;
          const canResolve = async () =>
            (
              await client.query<{ allowed: boolean }>(
                `select app.owner_can_resolve_cbe_bank_stopped_payment($1::uuid,$2::uuid)
              as allowed`,
                [getOwnerAuthUserId(), submitted.candidate_id],
              )
            ).rows[0]!.allowed;
          expect(await canResolve()).toBe(false);
          await client.query(
            `update app.deposit_jobs set status='leased',attempt_count=1,
            lease_token=gen_random_uuid(),leased_by='synthetic-bank-worker',
            lease_expires_at=clock_timestamp()+interval '5 minutes'
            where id=$1::uuid`,
            [settled.execution_job_id],
          );
          await client.query(
            `insert into app.deposit_execution_attempts
            (deposit_intent_id,deposit_job_id,platform_agent_account_id,attempt_number)
            values($1::uuid,$2::uuid,$3::uuid,1)`,
            [settled.deposit_intent_id, settled.execution_job_id, policy.accountId],
          );
          if (decision === 'approve') {
            await client.query('savepoint fenced_action');
            await client.query(
              `update app.deposit_execution_attempts
              set status='final_action_fenced' where deposit_job_id=$1::uuid`,
              [settled.execution_job_id],
            );
            await expect(
              client.query(
                `update app.deposit_jobs set status='cancelled',
              lease_token=null,leased_by=null,lease_expires_at=null
              where id=$1::uuid`,
                [settled.execution_job_id],
              ),
            ).rejects.toThrow();
            await client.query('rollback to savepoint fenced_action');
          }
          await client.query(
            `update app.deposit_execution_attempts
            set status='cancelled_before_action' where deposit_job_id=$1::uuid`,
            [settled.execution_job_id],
          );
          await client.query(
            `update app.deposit_jobs set status='cancelled',
            lease_token=null,leased_by=null,lease_expires_at=null,
            last_error_code='preparation_failed' where id=$1::uuid`,
            [settled.execution_job_id],
          );
          await client.query(
            `update app.deposit_intents set status='execution_review'
            where id=$1::uuid`,
            [settled.deposit_intent_id],
          );
          await client.query(
            `insert into app.deposit_review_cases
            (deposit_intent_id,review_kind,reason_code)
            values($1::uuid,'execution','preparation_failed')`,
            [settled.deposit_intent_id],
          );
          expect(await canResolve()).toBe(true);
          const pending = await client.query<{ review_reason: string }>(
            `select review_reason from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,'pending',25,0) where candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), submitted.candidate_id],
          );
          expect(pending.rows[0]?.review_reason).toBe('credit_stopped_before_action');
          const requestId = randomUUID();
          const resolve = () =>
            client.query<{
              resolution: {
                resolutionId: string;
                status: string;
                alreadyRecorded: boolean;
              };
            }>(
              `select app.resolve_owner_cbe_bank_stopped_payment(
              $1::uuid,$2::uuid,$3::uuid,$4::text,true) as resolution`,
              [getOwnerAuthUserId(), submitted.candidate_id, requestId, decision],
            );
          const resolved = (await resolve()).rows[0]!.resolution;
          expect(resolved).toMatchObject({ status: decision, alreadyRecorded: false });
          expect((await resolve()).rows[0]!.resolution).toMatchObject({
            resolutionId: resolved.resolutionId,
            alreadyRecorded: true,
          });
          expect(await canResolve()).toBe(false);
          const final = await client.query<{
            payment_status: string;
            duplicate_state: string;
            outcome_code: string;
            amount_minor: string | null;
          }>(
            `select listed.payment_status,
              app.cbe_bank_duplicate_state($2::uuid) as duplicate_state,
              delivery.outcome_code,delivery.amount_minor::text
            from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,$3::text,25,0) listed
            join app.telegram_deposit_outcome_deliveries delivery
              on delivery.bank_candidate_id=listed.candidate_id
            where listed.candidate_id=$2::uuid`,
            [
              getOwnerAuthUserId(),
              submitted.candidate_id,
              decision === 'reject' ? 'rejected' : 'approved',
            ],
          );
          expect(final.rows).toEqual([
            {
              payment_status: decision === 'reject' ? 'rejected' : 'approved',
              duplicate_state: decision === 'reject' ? 'closed' : 'credited',
              outcome_code: decision === 'reject' ? 'rejected' : 'credited',
              amount_minor: decision === 'reject' ? null : '500000',
            },
          ]);
          await client.query('savepoint second_resolution');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_stopped_payment(
              $1::uuid,$2::uuid,$3::uuid,'reject',true)`,
              [getOwnerAuthUserId(), submitted.candidate_id, randomUUID()],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint second_resolution');
        } finally {
          await client.query('rollback');
        }
      },
    );

    it.each(['approve', 'manually_credited', 'reject'] as const)(
      'resolves a verified stale CBE Bank receipt as %s without an execution job',
      async (decision) => {
        const client = getClient();
        await client.query('begin');
        try {
          const bankReceiver = await receiver(client, getOwnerAuthUserId());
          await client.query(`update app.owner_provider_deposit_controls
            set enabled = true, receiver_rotation_pending = false
            where provider_code = 'cbe_bank'`);
          await client.query(`update app.cbe_bank_route_control set enabled = true,
            cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
          await client.query(`update app.feature_switches set mode = 'live'
            where feature_key in ('payment_verification','deposit_execution')`);
          const submitted = await candidate(client, getOwnerAdminId(), digest());
          const claim = await client.query<{ candidate_id: string; lease_token: string }>(
            `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
          );
          expect(claim.rows[0]?.candidate_id).toBe(submitted.candidate_id);
          const occurred = (
            await client.query<{ at: Date }>(
              `select clock_timestamp() - interval '61 minutes' as at`,
            )
          ).rows[0]!.at;
          const completed = await client.query<{ result: string }>(
            `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
              $3::uuid,$4::integer,1000000,$5::timestamptz,$6::text,null) as result`,
            [
              submitted.candidate_id,
              claim.rows[0]!.lease_token,
              bankReceiver.receiver_revision_id,
              bankReceiver.revision,
              occurred,
              digest(),
            ],
          );
          expect(completed.rows[0]?.result).toBe('held_review');
          const preflight = await client.query<{
            allowed: boolean;
            reason_code: string;
            lineage_count: string;
            execution_count: string;
          }>(
            `select app.owner_can_resolve_cbe_bank_stale_payment($1::uuid,$2::uuid) as allowed,
              hold.reason_code,
              (select count(*)::text from app.cbe_bank_settlement_lineages lineage
                where lineage.candidate_id=$2::uuid) as lineage_count,
              (select count(*)::text from app.deposit_jobs job
                join app.cbe_bank_settlement_lineages lineage
                  on lineage.execution_job_id=job.id
                where lineage.candidate_id=$2::uuid) as execution_count
            from app.cbe_bank_review_holds hold where hold.candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), submitted.candidate_id],
          );
          expect(preflight.rows).toEqual([
            {
              allowed: true,
              reason_code: 'payment_stale',
              lineage_count: '0',
              execution_count: '0',
            },
          ]);
          if (decision !== 'reject') {
            await client.query(
              `insert into app.telegram_deposit_outcome_deliveries
                (bank_candidate_id,notification_stage,private_chat_id,reference_masked,
                 outcome_code,amount_minor,next_attempt_at,status,lease_token,
                 telegram_message_id,sent_at,created_at,updated_at)
              select candidate.id,'final',identity.private_chat_id,candidate.reference_masked,
                $2::text,$3::bigint,clock_timestamp(),'sent',gen_random_uuid(),
                123,clock_timestamp(),clock_timestamp(),clock_timestamp()
              from app.cbe_bank_deposit_candidates candidate
              join app.telegram_identities identity
                on identity.customer_identity_id=candidate.origin_identity_id
              where candidate.id=$1::uuid`,
              [
                submitted.candidate_id,
                decision === 'approve' ? 'not_verified' : 'credited',
                decision === 'approve' ? null : 1000000,
              ],
            );
          }
          const requestId = randomUUID();
          const resolve = () =>
            client.query<{
              resolution: { resolutionId: string; status: string; alreadyRecorded: boolean };
            }>(
              `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,$4::text,true) as resolution`,
              [getOwnerAuthUserId(), submitted.candidate_id, requestId, decision],
            );
          const resolved = (await resolve()).rows[0]!.resolution;
          expect(resolved).toMatchObject({ status: decision, alreadyRecorded: false });
          expect((await resolve()).rows[0]!.resolution).toMatchObject({
            resolutionId: resolved.resolutionId,
            alreadyRecorded: true,
          });
          const final = await client.query<{
            payment_status: string;
            duplicate_state: string;
            delivery_count: string;
            correction_count: string;
            outcome_code: string;
          }>(
            `select listed.payment_status,
              app.cbe_bank_duplicate_state($2::uuid) as duplicate_state,
              (select count(*)::text from app.telegram_deposit_outcome_deliveries delivery
                where delivery.bank_candidate_id=$2::uuid) as delivery_count,
              (select count(*)::text from app.telegram_deposit_outcome_deliveries delivery
                where delivery.bank_candidate_id=$2::uuid
                  and delivery.notification_stage='manual_correction'
                  and delivery.outcome_code='credited') as correction_count,
              delivery.outcome_code
            from app.list_owner_cbe_bank_submitted_payments($1::uuid,$3::text,25,0) listed
            join app.telegram_deposit_outcome_deliveries delivery
              on delivery.bank_candidate_id=listed.candidate_id
              and delivery.notification_stage='final'
            where listed.candidate_id=$2::uuid`,
            [
              getOwnerAuthUserId(),
              submitted.candidate_id,
              decision === 'reject' ? 'rejected' : 'approved',
            ],
          );
          expect(final.rows).toEqual([
            {
              payment_status: decision === 'reject' ? 'rejected' : 'approved',
              duplicate_state: decision === 'reject' ? 'closed' : 'credited',
              delivery_count: decision === 'approve' ? '2' : '1',
              correction_count: decision === 'approve' ? '1' : '0',
              outcome_code:
                decision === 'approve'
                  ? 'not_verified'
                  : decision === 'reject'
                    ? 'rejected'
                    : 'credited',
            },
          ]);
          expect(
            (
              await client.query<{ allowed: boolean }>(
                `select app.owner_can_resolve_cbe_bank_stale_payment($1::uuid,$2::uuid)
              as allowed`,
                [getOwnerAuthUserId(), submitted.candidate_id],
              )
            ).rows[0]?.allowed,
          ).toBe(false);
          await client.query('savepoint conflicting_decision');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'reject',true)`,
              [getOwnerAuthUserId(), submitted.candidate_id, randomUUID()],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint conflicting_decision');
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('holds a receipt to the previous receiver without creating a credit claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const previousReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled = true, receiver_rotation_pending = false
          where provider_code = 'cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled = true,
          cutover_at = clock_timestamp() - interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification','deposit_execution')`);
        const first = await candidate(client, getOwnerAdminId(), digest());
        await client.query(
          `select * from app.rotate_owner_cbe_bank_receiver(
          $1::uuid,$2::uuid,'New Bank Receiver',$3::text,$4::text,'***9876',
          'account_rotation')`,
          [getOwnerAuthUserId(), randomUUID(), receiverCiphertext, digest()],
        );
        const claimed = await client.query<{ candidate_id: string; lease_token: string }>(
          `select candidate_id,lease_token from app.claim_cbe_bank_lookup_job()`,
        );
        expect(claimed.rows[0]?.candidate_id).toBe(first.candidate_id);
        const occurred = (await client.query<{ at: Date }>(`select clock_timestamp() as at`))
          .rows[0]!.at;
        const completion = await client.query<{ outcome: string }>(
          `
          select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'old_receiver',
            $3::uuid,$4::integer,23000,$5::timestamptz,$6::text,null) as outcome`,
          [
            first.candidate_id,
            claimed.rows[0]!.lease_token,
            previousReceiver.receiver_revision_id,
            previousReceiver.revision,
            occurred,
            digest(),
          ],
        );
        expect(completion.rows[0]?.outcome).toBe('held_review');
        const state = await client.query<{ reason_code: string; claim_count: string }>(
          `
          select hold.reason_code,
            (select count(*)::text from app.cbe_bank_settlement_lineages lineage
              where lineage.candidate_id = hold.candidate_id) as claim_count
          from app.cbe_bank_review_holds hold where hold.candidate_id = $1::uuid`,
          [first.candidate_id],
        );
        expect(state.rows).toEqual([{ reason_code: 'old_receiver', claim_count: '0' }]);
        const ownerReview = await client.query<{ candidate_id: string; reason_code: string }>(
          `select candidate_id,reason_code from app.list_owner_cbe_bank_review_cases($1::uuid,25)`,
          [getOwnerAuthUserId()],
        );
        expect(ownerReview.rows).toContainEqual({
          candidate_id: first.candidate_id,
          reason_code: 'old_receiver',
        });
        const pending = await client.query<{ candidate_id: string; payment_status: string }>(
          `select candidate_id,payment_status from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'pending',25,0)`,
          [getOwnerAuthUserId()],
        );
        expect(pending.rows).toContainEqual({
          candidate_id: first.candidate_id,
          payment_status: 'pending',
        });
      } finally {
        await client.query('rollback');
      }
    });

    it('holds a queued CBE Bank submission when Owner turns the method Off and keeps it held after On', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        const submitted = await candidate(client, getOwnerAdminId(), digest());
        await client.query(
          `select app.set_owner_provider_deposit_control(
            $1::uuid,$2::uuid,'cbe_bank',false)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        const held = await client.query<{ status: string; last_reason: string }>(
          `select status,last_reason from app.cbe_bank_lookup_jobs
            where candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(held.rows).toEqual([{ status: 'held_review', last_reason: 'owner_pause' }]);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='cbe_bank'`);
        const history = await client.query<{ held: boolean }>(
          `select app.owner_payment_has_pause_history(
            'cbe_bank',candidate.submitted_at,null) as held
            from app.cbe_bank_deposit_candidates candidate where id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(history.rows[0]?.held).toBe(true);
        const resolved = await client.query<{ result: { status: string } }>(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',30000,$4::uuid,true,true) as result`,
          [
            getOwnerAuthUserId(),
            submitted.candidate_id,
            randomUUID(),
            bankReceiver.receiver_revision_id,
          ],
        );
        expect(resolved.rows[0]?.result.status).toBe('approve');
        const outcome = await client.query<{ decision: string; claims: string }>(
          `select resolution.decision,
            (select count(*)::text from app.cbe_bank_settlement_lineages lineage
              where lineage.candidate_id=resolution.candidate_id) as claims
            from app.owner_cbe_bank_unavailable_resolutions resolution
            where resolution.candidate_id=$1::uuid`,
          [submitted.candidate_id],
        );
        expect(outcome.rows).toEqual([{ decision: 'approve', claims: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps CBE Bank Off when all deposits resume before the bank method does', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_deposit_availability set enabled=true
          where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code='cbe_bank'`);
        const now = (
          await client.query<{ at: Date }>('select clock_timestamp() as at')
        ).rows[0]!.at.getTime();
        for (const [enabled, offset] of [
          [false, -70_000],
          [true, -50_000],
        ] as const)
          await client.query(
            `insert into app.owner_deposit_availability_requests
            (request_id,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,$2::boolean,$3::uuid,$4::timestamptz)`,
            [randomUUID(), enabled, getOwnerAdminId(), new Date(now + offset)],
          );
        for (const [enabled, offset] of [
          [false, -60_000],
          [true, -30_000],
        ] as const)
          await client.query(
            `insert into app.owner_provider_deposit_control_requests
            (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,'cbe_bank',$2::boolean,$3::uuid,$4::timestamptz)`,
            [randomUUID(), enabled, getOwnerAdminId(), new Date(now + offset)],
          );
        const result = await client.query<{ held_during: boolean; held_after: boolean }>(
          `select
            app.owner_payment_has_pause_history('cbe_bank',$1,$2) as held_during,
            app.owner_payment_has_pause_history('cbe_bank',$1,$3) as held_after`,
          [new Date(now), new Date(now - 40_000), new Date(now - 20_000)],
        );
        expect(result.rows).toEqual([{ held_during: true, held_after: false }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('recognizes a method turned On by global resume and restores the Owner payment-list read', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const now = (
          await client.query<{ at: Date }>('select clock_timestamp() as at')
        ).rows[0]!.at.getTime();
        const offAt = new Date(now - 90_000);
        const resumeAt = new Date(now - 60_000);
        const paidDuringOff = new Date(now - 75_000);
        const paidAfterResume = new Date(now - 40_000);
        const submittedAt = new Date(now - 30_000);
        await client.query(
          `insert into app.owner_provider_deposit_control_requests
            (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,'cbe_birr',false,$2::uuid,$3::timestamptz)`,
          [randomUUID(), getOwnerAdminId(), offAt],
        );
        await client.query(
          `insert into app.owner_deposit_availability_requests
            (request_id,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,true,$2::uuid,$3::timestamptz)`,
          [randomUUID(), getOwnerAdminId(), resumeAt],
        );
        await client.query(
          `update app.owner_provider_deposit_controls
            set enabled=true,changed_at=$1::timestamptz
            where provider_code='cbe_birr'`,
          [resumeAt],
        );
        const released = await client.query<{
          held_during: boolean;
          held_after: boolean;
        }>(
          `select
             app.owner_payment_has_pause_history('cbe_birr',$1,$2) as held_during,
             app.owner_payment_has_pause_history('cbe_birr',$1,$3) as held_after`,
          [submittedAt, paidDuringOff, paidAfterResume],
        );
        expect(released.rows).toEqual([{ held_during: true, held_after: false }]);
        const laterOffAt = new Date(now - 20_000);
        await client.query(
          `insert into app.owner_provider_deposit_control_requests
            (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,'cbe_birr',false,$2::uuid,$3::timestamptz)`,
          [randomUUID(), getOwnerAdminId(), laterOffAt],
        );
        await client.query(
          `update app.owner_provider_deposit_controls
            set enabled=false,changed_at=$1::timestamptz
            where provider_code='cbe_birr'`,
          [laterOffAt],
        );
        const stillOff = await client.query<{ held: boolean }>(
          `select app.owner_payment_has_pause_history('cbe_birr',$1,$2) as held`,
          [submittedAt, paidAfterResume],
        );
        expect(stillOff.rows).toEqual([{ held: true }]);
        const access = await client.query<{ allowed: boolean; public_allowed: boolean }>(
          `select
            has_function_privilege('fetanagent_owner_control_runtime',
              'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)','EXECUTE') as allowed,
            has_function_privilege('authenticated',
              'app.owner_payment_has_pause_history(text,timestamptz,timestamptz)','EXECUTE') as public_allowed`,
        );
        expect(access.rows).toEqual([{ allowed: true, public_allowed: false }]);
        await client.query('set session authorization fetanagent_owner_control_runtime');
        const runtimeRead = await client.query<{ held: boolean }>(
          `select app.owner_payment_has_pause_history('cbe_birr',$1,$2) as held`,
          [submittedAt, paidAfterResume],
        );
        expect(runtimeRead.rows).toEqual([{ held: true }]);
      } finally {
        await client.query('reset session authorization').catch(() => undefined);
        await client.query('rollback');
      }
    });

    it.each(['telebirr', 'cbe_birr'] as const)(
      'keeps a historical %s global resume after a later method Off overwrites the control timestamp',
      async (providerCode) => {
        const client = getClient();
        await client.query('begin');
        try {
          const now = (
            await client.query<{ at: Date }>('select clock_timestamp() as at')
          ).rows[0]!.at.getTime();
          const initialOff = new Date(now - 90_000);
          const globalOn = new Date(now - 60_000);
          const laterOff = new Date(now - 30_000);
          for (const at of [initialOff, laterOff])
            await client.query(
              `insert into app.owner_provider_deposit_control_requests
                (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
                values($1::uuid,$2::text,false,$3::uuid,$4::timestamptz)`,
              [randomUUID(), providerCode, getOwnerAdminId(), at],
            );
          await client.query(
            `insert into app.owner_deposit_availability_requests
              (request_id,requested_enabled,actor_admin_id,recorded_at)
              values($1::uuid,true,$2::uuid,$3::timestamptz)`,
            [randomUUID(), getOwnerAdminId(), globalOn],
          );
          await client.query(
            `update app.owner_provider_deposit_controls
              set enabled=false,changed_at=$1::timestamptz
              where provider_code=$2::text`,
            [laterOff, providerCode],
          );
          const states = await client.query<{
            paid_before_resume: boolean;
            paid_after_resume: boolean;
            paid_after_later_off: boolean;
            accepted_before_later_off: boolean;
          }>(
            `select
              app.owner_payment_has_pause_history($1::text,$2,$3) as paid_before_resume,
              app.owner_payment_has_pause_history($1::text,$2,$4) as paid_after_resume,
              app.owner_payment_has_pause_history($1::text,$2,$5) as paid_after_later_off,
              app.owner_payment_has_pause_history($1::text,$4,$4) as accepted_before_later_off`,
            [
              providerCode,
              new Date(now),
              new Date(now - 75_000),
              new Date(now - 45_000),
              new Date(now - 15_000),
            ],
          );
          expect(states.rows).toEqual([
            {
              paid_before_resume: true,
              paid_after_resume: false,
              paid_after_later_off: true,
              accepted_before_later_off: true,
            },
          ]);
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('does not treat a global resume as a CBE Bank resume', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        const now = (
          await client.query<{ at: Date }>('select clock_timestamp() as at')
        ).rows[0]!.at.getTime();
        await client.query(
          `insert into app.owner_provider_deposit_control_requests
            (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,'cbe_bank',false,$2::uuid,$3::timestamptz)`,
          [randomUUID(), getOwnerAdminId(), new Date(now - 90_000)],
        );
        await client.query(
          `insert into app.owner_deposit_availability_requests
            (request_id,requested_enabled,actor_admin_id,recorded_at)
            values($1::uuid,true,$2::uuid,$3::timestamptz)`,
          [randomUUID(), getOwnerAdminId(), new Date(now - 60_000)],
        );
        const held = await client.query<{ held: boolean }>(
          `select app.owner_payment_has_pause_history('cbe_bank',$1,$2) as held`,
          [new Date(now), new Date(now - 45_000)],
        );
        expect(held.rows).toEqual([{ held: true }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('records wallet On transitions when the Owner resumes all methods', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_deposit_availability
          set enabled=false where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=false where provider_code in ('telebirr','cbe_birr')`);
        await client.query(`create or replace function
          app.owner_provider_deposit_readiness(p_provider_code text)
          returns text language sql security definer set search_path=pg_catalog
          as $$ select 'ready'::text $$`);
        const requestId = randomUUID();
        await client.query(`select app.set_owner_deposit_availability($1::uuid,$2::uuid,true)`, [
          getOwnerAuthUserId(),
          requestId,
        ]);
        const transitions = await client.query<{
          provider_code: string;
          enabled: boolean;
          request_count: string;
        }>(
          `select control.provider_code,control.enabled,
            (select count(*)::text from app.owner_provider_deposit_control_requests request
              where request.provider_code=control.provider_code
                and request.requested_enabled
                and request.recorded_at=control.changed_at) as request_count
            from app.owner_provider_deposit_controls control
            order by control.provider_code`,
        );
        expect(transitions.rows).toEqual([
          { provider_code: 'cbe_bank', enabled: false, request_count: '0' },
          { provider_code: 'cbe_birr', enabled: true, request_count: '1' },
          { provider_code: 'telebirr', enabled: true, request_count: '1' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it.each(['telebirr', 'cbe_birr'] as const)(
      'turns on a rotated %s receiver for review intake without enabling automatic credit',
      async (providerCode) => {
        const client = getClient();
        await client.query('begin');
        try {
          await client.query(
            `update app.owner_provider_deposit_controls
              set enabled=false,receiver_rotation_pending=true
              where provider_code=$1::text`,
            [providerCode],
          );
          await client.query(`create or replace function
            app.owner_provider_deposit_readiness(p_provider_code text)
            returns text language sql security definer set search_path=pg_catalog
            as $$ select case when p_provider_code in ('telebirr','cbe_birr')
              then 'new_receiver_sms_not_seen' else 'ready' end $$`);
          const enabled = await client.query<{ enabled: boolean }>(
            `select app.set_owner_provider_deposit_control(
              $1::uuid,$2::uuid,$3::text,true) as enabled`,
            [getOwnerAuthUserId(), randomUUID(), providerCode],
          );
          expect(enabled.rows).toEqual([{ enabled: true }]);
          const accepting = await client.query<{ accepting: boolean }>(
            `select accepting from app.public_provider_deposit_controls()
              where provider_code=$1::text`,
            [providerCode],
          );
          expect(accepting.rows).toEqual([{ accepting: true }]);
          const provider = await client.query<{ id: string }>(
            `select id from app.payment_providers where code=$1::text`,
            [providerCode],
          );
          await client.query('savepoint final_action_guard');
          await expect(
            client.query(`select app.require_owner_provider_deposit_enabled($1::uuid)`, [
              provider.rows[0]!.id,
            ]),
          ).rejects.toThrow();
          await client.query('rollback to savepoint final_action_guard');
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('resumes all wallets for receiver review while CBE Bank stays Off', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_deposit_availability
          set enabled=false where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=false,receiver_rotation_pending=true
          where provider_code in ('telebirr','cbe_birr')`);
        await client.query(`create or replace function
          app.owner_provider_deposit_readiness(p_provider_code text)
          returns text language sql security definer set search_path=pg_catalog
          as $$ select case when p_provider_code in ('telebirr','cbe_birr')
            then 'new_receiver_sms_not_seen' else 'ready' end $$`);
        const resumed = await client.query<{ enabled: boolean }>(
          `select app.set_owner_deposit_availability($1::uuid,$2::uuid,true) as enabled`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        expect(resumed.rows).toEqual([{ enabled: true }]);
        const controls = await client.query<{ provider_code: string; accepting: boolean }>(
          `select provider_code,accepting from app.public_provider_deposit_controls()
            order by provider_code`,
        );
        expect(controls.rows).toEqual([
          { provider_code: 'cbe_bank', accepting: false },
          { provider_code: 'cbe_birr', accepting: true },
          { provider_code: 'telebirr', accepting: true },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it.each([
      ['telebirr', 'method'],
      ['cbe_birr', 'global'],
    ] as const)(
      'holds a %s SMS paid during a recorded %s Off period after resumption',
      async (providerCode, pauseKind) => {
        const client = getClient();
        await client.query('begin');
        try {
          await client.query(`update app.owner_deposit_availability set enabled=true
            where singleton`);
          await client.query(
            `update app.owner_provider_deposit_controls
            set enabled=true,receiver_rotation_pending=false
            where provider_code=$1::text`,
            [providerCode],
          );
          await client.query(`update app.receiver_sms_route_control set enabled=true,
            cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
          await client.query(`update app.feature_switches set mode='live'
            where feature_key in ('payment_verification','deposit_execution',
              'cbe_birr_authoritative_verification')`);
          if (providerCode === 'cbe_birr') {
            await client.query(
              `insert into app.receiver_accounts (
                provider_id,version,account_holder_name,account_reference_ciphertext,
                account_reference_masked,account_reference_fingerprint,
                protection_profile_version,encryption_key_version,fingerprint_key_version,
                rotation_request_id,rotation_reason
              ) select provider.id,1,'Synthetic CBE Receiver',$1::text,
                  '***7002',$2::text,1,1,1,$3::uuid,'initial_configuration'
                from app.payment_providers provider where provider.code = 'cbe_birr'`,
              [
                `receiver-v1.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
                digest(),
                randomUUID(),
              ],
            );
          }
          const now = (
            await client.query<{ at: Date }>('select clock_timestamp() as at')
          ).rows[0]!.at.getTime();
          const offAt = new Date(now - 35_000);
          const paidAt = new Date(now - 25_000);
          const onAt = new Date(now - 15_000);
          if (pauseKind === 'method') {
            for (const [enabled, at] of [
              [false, offAt],
              [true, onAt],
            ] as const)
              await client.query(
                `insert into app.owner_provider_deposit_control_requests
                (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
                values($1::uuid,$2::text,$3::boolean,$4::uuid,$5::timestamptz)`,
                [randomUUID(), providerCode, enabled, getOwnerAdminId(), at],
              );
          } else {
            for (const [enabled, at] of [
              [false, offAt],
              [true, onAt],
            ] as const)
              await client.query(
                `insert into app.owner_deposit_availability_requests
                (request_id,requested_enabled,actor_admin_id,recorded_at)
                values($1::uuid,$2::boolean,$3::uuid,$4::timestamptz)`,
                [randomUUID(), enabled, getOwnerAdminId(), at],
              );
          }
          const fingerprint = digest();
          const candidateId = await fixtureCandidate(
            client,
            fingerprint,
            new Date(now).toISOString(),
            providerCode,
          );
          await fixturePaymentEvent(
            client,
            fingerprint,
            paidAt.toISOString(),
            providerCode,
            12500,
            new Date(now).toISOString(),
          );
          const matched = await client.query<{ disposition: string; held: boolean }>(
            `select matched.disposition,
              app.owner_payment_has_pause_history(
                candidate.provider_code,candidate.submitted_at,sms.occurred_at) as held
              from app.receiver_sms_payment_matches matched
              join app.receiver_sms_deposit_candidates candidate
                on candidate.id=matched.candidate_id
              join app.receiver_sms_payment_events sms
                on sms.id=matched.payment_event_id
              where matched.candidate_id=$1::uuid`,
            [candidateId],
          );
          expect(matched.rows).toEqual([{ disposition: 'held_review', held: true }]);
          const newFingerprint = digest();
          const newCandidateId = await fixtureCandidate(
            client,
            newFingerprint,
            new Date(now).toISOString(),
            providerCode,
          );
          await fixturePaymentEvent(
            client,
            newFingerprint,
            new Date(now).toISOString(),
            providerCode,
            12500,
            new Date(now).toISOString(),
          );
          const fresh = await client.query<{ disposition: string; held: boolean }>(
            `select matched.disposition,
              app.owner_payment_has_pause_history(
                candidate.provider_code,candidate.submitted_at,sms.occurred_at) as held
              from app.receiver_sms_payment_matches matched
              join app.receiver_sms_deposit_candidates candidate
                on candidate.id=matched.candidate_id
              join app.receiver_sms_payment_events sms
                on sms.id=matched.payment_event_id
              where matched.candidate_id=$1::uuid`,
            [newCandidateId],
          );
          expect(fresh.rows).toHaveLength(1);
          expect(fresh.rows[0]?.held).toBe(false);
          if (providerCode === 'telebirr') expect(fresh.rows[0]?.disposition).toBe('ready');
        } finally {
          await client.query('rollback');
        }
      },
    );

    it.each(['method', 'global'] as const)(
      'cancels a zero-attempt bank credit on %s Off and permits only a stopped Owner decision',
      async (pauseKind) => {
        const client = getClient();
        await client.query('begin');
        try {
          const bankReceiver = await receiver(client, getOwnerAuthUserId());
          await client.query(`update app.owner_provider_deposit_controls
            set enabled=true,receiver_rotation_pending=false
            where provider_code='cbe_bank'`);
          await client.query(`update app.cbe_bank_route_control set enabled=true,
            cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
          await client.query(`update app.feature_switches set mode='live'
            where feature_key in ('payment_verification','deposit_execution')`);
          await persistentPolicyFixture(client, getOwnerAuthUserId());
          const submitted = await candidate(client, getOwnerAdminId(), digest());
          const lookup = (
            await client.query<{ lease_token: string }>(
              `select lease_token from app.claim_cbe_bank_lookup_job()`,
            )
          ).rows[0]!;
          const occurred = (await client.query<{ at: Date }>(`select clock_timestamp() as at`))
            .rows[0]!.at;
          await client.query(
            `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
              $3::uuid,$4::integer,30000,$5::timestamptz,$6::text,null)`,
            [
              submitted.candidate_id,
              lookup.lease_token,
              bankReceiver.receiver_revision_id,
              bankReceiver.revision,
              occurred,
              digest(),
            ],
          );
          const settled = (
            await client.query<{
              deposit_intent_id: string;
              execution_job_id: string;
            }>(`select * from app.finalize_cbe_bank_verified_candidate($1::uuid)`, [
              submitted.candidate_id,
            ])
          ).rows[0]!;
          if (pauseKind === 'method')
            await client.query(
              `select app.set_owner_provider_deposit_control(
                $1::uuid,$2::uuid,'cbe_bank',false)`,
              [getOwnerAuthUserId(), randomUUID()],
            );
          else
            await client.query(
              `select app.set_owner_deposit_availability($1::uuid,$2::uuid,false)`,
              [getOwnerAuthUserId(), randomUUID()],
            );
          const stopped = await client.query<{
            job_status: string;
            attempt_count: number;
            intent_status: string;
            review_status: string;
          }>(
            `select job.status as job_status,job.attempt_count,
              intent.status as intent_status,review.status as review_status
              from app.deposit_jobs job
              join app.deposit_intents intent on intent.id=job.deposit_intent_id
              join app.deposit_review_cases review
                on review.deposit_intent_id=intent.id
              where job.id=$1::uuid`,
            [settled.execution_job_id],
          );
          expect(stopped.rows).toEqual([
            {
              job_status: 'cancelled',
              attempt_count: 0,
              intent_status: 'execution_review',
              review_status: 'open',
            },
          ]);
          const canResolve = await client.query<{ allowed: boolean }>(
            `select app.owner_can_resolve_cbe_bank_stopped_payment(
              $1::uuid,$2::uuid) as allowed`,
            [getOwnerAuthUserId(), submitted.candidate_id],
          );
          expect(canResolve.rows[0]?.allowed).toBe(true);
          const resolved = await client.query<{ resolution: { status: string } }>(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'manually_credited',true) as resolution`,
            [getOwnerAuthUserId(), submitted.candidate_id, randomUUID()],
          );
          expect(resolved.rows[0]?.resolution.status).toBe('manually_credited');
          const attempts = await client.query<{ count: string }>(
            `select count(*)::text as count from app.deposit_execution_attempts
              where deposit_intent_id=$1::uuid`,
            [settled.deposit_intent_id],
          );
          expect(attempts.rows[0]?.count).toBe('0');
        } finally {
          await client.query('rollback');
        }
      },
    );

    it.each(['approve', 'reject'] as const)(
      '%s resolves a paused wallet job without executing another credit',
      async (decision) => {
        const client = getClient();
        await client.query('begin');
        try {
          await persistentPolicyFixture(client, getOwnerAuthUserId());
          await client.query(`update app.owner_deposit_availability set enabled=true
          where singleton`);
          await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code='telebirr'`);
          await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
          await client.query(`update app.receiver_sms_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '1 day' where singleton`);
          const fingerprint = digest();
          const submitted = await fixtureCandidate(
            client,
            fingerprint,
            new Date().toISOString(),
            'telebirr',
          );
          await client.query(
            `update app.inbound_events inbound set processed_at=candidate.submitted_at
            from app.receiver_sms_deposit_candidates candidate
            where inbound.id=candidate.origin_inbound_event_id
              and candidate.id=$1::uuid`,
            [submitted],
          );
          await fixturePaymentEvent(client, fingerprint, new Date().toISOString());
          const match = await client.query<{ outcome: string }>(
            `select app.settle_next_receiver_sms_match() as outcome`,
          );
          expect(match.rows).toEqual([{ outcome: 'queued' }]);
          const settled = await client.query<{ execution_job_id: string }>(
            `select * from app.finalize_receiver_sms_match($1::uuid)`,
            [submitted],
          );
          expect(settled.rows).toHaveLength(1);
          await client.query(
            `select app.set_owner_provider_deposit_control(
            $1::uuid,$2::uuid,'telebirr',false)`,
            [getOwnerAuthUserId(), randomUUID()],
          );
          const stopped = await client.query<{ status: string; attempt_count: number }>(
            `select status,attempt_count from app.deposit_jobs where id=$1::uuid`,
            [settled.rows[0]!.execution_job_id],
          );
          expect(stopped.rows).toEqual([{ status: 'cancelled', attempt_count: 0 }]);
          await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='telebirr'`);
          await client.query('set session authorization fetanagent_owner_control_runtime');
          if (decision === 'approve') {
            await client.query('savepoint no_prior_credit');
            await expect(
              client.query(
                `select app.record_owner_paused_wallet_credit(
                $1::uuid,$2::uuid,null,null,true,false)`,
                [getOwnerAuthUserId(), submitted],
              ),
            ).rejects.toThrow();
            await client.query('rollback to savepoint no_prior_credit');
            const result = await client.query<{ decision: { status: string } }>(
              `select app.record_owner_paused_wallet_credit(
              $1::uuid,$2::uuid,null,null,true,true) as decision`,
              [getOwnerAuthUserId(), submitted],
            );
            expect(result.rows[0]?.decision.status).toBe('manually_credited');
          } else {
            const result = await client.query<{ decision: { status: string } }>(
              `select app.reject_owner_paused_stopped_wallet_payment(
              $1::uuid,$2::uuid,$3::uuid,true) as decision`,
              [getOwnerAuthUserId(), submitted, randomUUID()],
            );
            expect(result.rows[0]?.decision.status).toBe('rejected');
          }
          await client.query('reset session authorization');
          const attempts = await client.query<{ total: string }>(
            `select count(*)::text as total from app.deposit_execution_attempts
            where deposit_job_id=$1::uuid`,
            [settled.rows[0]!.execution_job_id],
          );
          expect(attempts.rows[0]?.total).toBe('0');
        } finally {
          await client.query('reset session authorization').catch(() => undefined);
          await client.query('rollback');
        }
      },
    );
  });

  describe('CBE Bank two-source technical cutover', () => {
    beforeAll(async () => {
      for (const name of [
        '20261228104000_cbe_bank_two_source_retry_prepare.sql',
        '20261228104100_cbe_bank_two_source_retry_activate.sql',
        '20261229100000_cbe_bank_retry_beneficiary_and_duplicate.sql',
        '20261229110000_cbe_bank_repeat_source_guidance.sql',
        '20261229120000_cbe_bank_unlimited_repeat_guidance.sql',
        '20261229130000_telegram_payment_owner_off_preflight.sql',
        '20261229131000_preserve_method_off_on_global_resume.sql',
        '20261229132000_keep_paused_cbe_bank_payments_pending.sql',
      ]) {
        await getClient().query(await readFile(join(getMigrationsDirectory(), name), 'utf8'));
        await getClient().query(
          'insert into sql_integration.applied_migrations(filename) values($1)',
          [name],
        );
        if (name === '20261228104000_cbe_bank_two_source_retry_prepare.sql') {
          const prepared = await getClient().query<{
            enabled: boolean;
            old_claim: boolean;
            v2_claim: boolean;
            v3_claim: boolean;
            explicit_capture: boolean;
          }>(`select control.enabled,
            has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
              'app.claim_cbe_bank_lookup_job()', 'EXECUTE') as old_claim,
            has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
              'app.claim_cbe_bank_lookup_job_v2()', 'EXECUTE') as v2_claim,
            has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
              'app.claim_cbe_bank_lookup_job_v3()', 'EXECUTE') as v3_claim,
            has_function_privilege('fetanagent_player_actions_runtime',
              'app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)',
              'EXECUTE') as explicit_capture
            from app.cbe_bank_two_source_retry_control control where control.singleton`);
          expect(prepared.rows).toEqual([
            {
              enabled: false,
              old_claim: true,
              v2_claim: true,
              v3_claim: false,
              explicit_capture: false,
            },
          ]);
        }
      }
    });

    it('exposes only Owner global and method Off to Telegram proof intake', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const before = await client.query<{ claims: string; attempts: string }>(
          `select
            (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        await client.query(
          `update app.owner_deposit_availability set enabled=true where singleton`,
        );
        await client.query(`insert into app.payment_providers
          (code,display_name,adapter_key,status)
          values ('cbe_bank','CBE Bank','cbe-bank-vat-receipt-v1','active')
          on conflict (code) do nothing`);
        await client.query(`insert into app.owner_provider_deposit_controls
          (provider_code,enabled) values ('cbe_bank',true)
          on conflict (provider_code) do update set enabled=excluded.enabled`);
        await client.query(`update app.owner_provider_deposit_controls set enabled=true
          where provider_code in ('telebirr','cbe_birr','cbe_bank')`);
        const availability = async () => {
          await client.query('set session authorization fetanagent_player_actions_runtime');
          try {
            const result = await client.query<{ bank: boolean; birr: boolean; telebirr: boolean }>(
              `select app.telegram_payment_method_owner_enabled('cbe_bank') as bank,
                app.telegram_payment_method_owner_enabled('cbe_birr') as birr,
                app.telegram_payment_method_owner_enabled('telebirr') as telebirr`,
            );
            return result.rows[0];
          } finally {
            await client.query('reset session authorization');
          }
        };
        expect(await availability()).toEqual({ bank: true, birr: true, telebirr: true });
        await client.query(`update app.owner_provider_deposit_controls set enabled=false
          where provider_code='cbe_bank'`);
        expect(await availability()).toEqual({ bank: false, birr: true, telebirr: true });
        await client.query(
          `update app.owner_deposit_availability set enabled=false where singleton`,
        );
        expect(await availability()).toEqual({ bank: false, birr: false, telebirr: false });
        const access = await client.query<{
          anon: boolean;
          authenticated: boolean;
          service_role: boolean;
          runtime: boolean;
        }>(`select
          has_function_privilege('anon',
            'app.telegram_payment_method_owner_enabled(text)','EXECUTE') as anon,
          has_function_privilege('authenticated',
            'app.telegram_payment_method_owner_enabled(text)','EXECUTE') as authenticated,
          has_function_privilege('service_role',
            'app.telegram_payment_method_owner_enabled(text)','EXECUTE') as service_role,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.telegram_payment_method_owner_enabled(text)','EXECUTE') as runtime`);
        expect(access.rows).toEqual([
          { anon: false, authenticated: false, service_role: false, runtime: true },
        ]);
        const after = await client.query<{ claims: string; attempts: string }>(
          `select
            (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        );
        expect(after.rows).toEqual(before.rows);
      } finally {
        await client.query('reset session authorization').catch(() => undefined);
        await client.query('rollback');
      }
    });

    it('pauses only the new Owner Off preflight grant for the API handoff', async () => {
      const client = getClient();
      const migrationName =
        '20261229140000_pause_telegram_owner_off_preflight_grant_for_api_handoff.sql';
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      await client.query(await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'));
      await client.query('insert into sql_integration.applied_migrations(filename) values($1)', [
        migrationName,
      ]);

      const access = await client.query<{
        exists: boolean;
        security_definer: boolean;
        group_execute: boolean;
        runtime_execute: boolean;
        public_execute: boolean;
      }>(`select
          to_regprocedure('app.telegram_payment_method_owner_enabled(text)') is not null as exists,
          routine.prosecdef as security_definer,
          has_function_privilege('fetanagent_player_actions',routine.oid,'EXECUTE') as group_execute,
          has_function_privilege('fetanagent_player_actions_runtime',routine.oid,'EXECUTE') as runtime_execute,
          has_function_privilege('public',routine.oid,'EXECUTE') as public_execute
        from pg_proc routine
        where routine.oid = 'app.telegram_payment_method_owner_enabled(text)'::regprocedure`);
      expect(access.rows).toEqual([
        {
          exists: true,
          security_definer: true,
          group_execute: false,
          runtime_execute: false,
          public_execute: false,
        },
      ]);

      // A later grant may safely activate the same function once the successor
      // API is live. Roll this rehearsal back so this suite stays in handoff state.
      await client.query('begin');
      try {
        await client.query(`grant execute on function
          app.telegram_payment_method_owner_enabled(text) to fetanagent_player_actions`);
        await client.query('set session authorization fetanagent_player_actions_runtime');
        const enabled = await client.query<{ enabled: boolean }>(
          `select app.telegram_payment_method_owner_enabled('cbe_bank') as enabled`,
        );
        expect(typeof enabled.rows[0]?.enabled).toBe('boolean');
      } finally {
        await client.query('reset session authorization').catch(() => undefined);
        await client.query('rollback');
      }
      const after = await client.query<{
        claims: string;
        attempts: string;
        runtime_execute: boolean;
      }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts,
          has_function_privilege('fetanagent_player_actions_runtime',
            'app.telegram_payment_method_owner_enabled(text)','EXECUTE') as runtime_execute`,
      );
      expect(after.rows).toEqual([{ ...before.rows[0], runtime_execute: false }]);
    });

    it('restores only the private Owner Off preflight grant after the API handoff', async () => {
      const client = getClient();
      const migrationName =
        '20261229150000_restore_telegram_owner_off_preflight_grant_after_api_handoff.sql';
      const before = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      await client.query(await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'));
      await client.query('insert into sql_integration.applied_migrations(filename) values($1)', [
        migrationName,
      ]);

      const access = await client.query<{
        group_execute: boolean;
        runtime_execute: boolean;
        public_execute: boolean;
        anon_execute: boolean;
        authenticated_execute: boolean;
        service_execute: boolean;
      }>(`select
          has_function_privilege('fetanagent_player_actions',routine.oid,'EXECUTE') as group_execute,
          has_function_privilege('fetanagent_player_actions_runtime',routine.oid,'EXECUTE') as runtime_execute,
          has_function_privilege('public',routine.oid,'EXECUTE') as public_execute,
          has_function_privilege('anon',routine.oid,'EXECUTE') as anon_execute,
          has_function_privilege('authenticated',routine.oid,'EXECUTE') as authenticated_execute,
          has_function_privilege('service_role',routine.oid,'EXECUTE') as service_execute
        from pg_proc routine
        where routine.oid = 'app.telegram_payment_method_owner_enabled(text)'::regprocedure`);
      expect(access.rows).toEqual([
        {
          group_execute: true,
          runtime_execute: true,
          public_execute: false,
          anon_execute: false,
          authenticated_execute: false,
          service_execute: false,
        },
      ]);

      await client.query('begin');
      try {
        await client.query('set session authorization fetanagent_player_actions_runtime');
        for (const providerCode of ['telebirr', 'cbe_birr', 'cbe_bank']) {
          const result = await client.query<{ enabled: boolean }>(
            'select app.telegram_payment_method_owner_enabled($1::text) as enabled',
            [providerCode],
          );
          expect(typeof result.rows[0]?.enabled).toBe('boolean');
        }
      } finally {
        await client.query('reset session authorization').catch(() => undefined);
        await client.query('rollback');
      }
      const after = await client.query<{ claims: string; attempts: string }>(
        `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
      );
      expect(after.rows).toEqual(before.rows);
    });

    it('does not record a CBE v2 unavailable-source session after Owner turns Bank Off', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const inboundId = await fixtureInboundEvent(client, actor.identityId);
        await client.query(`update app.owner_provider_deposit_controls set enabled=false
          where provider_code='cbe_bank'`);
        await client.query('savepoint before_off_session');
        await expect(
          client.query(
            `select recorded from app.record_telegram_cbe_bank_v2_unavailable_session(
              $1::uuid,$2::text,$3::text,null::text)`,
            [inboundId, playerId, digest()],
          ),
        ).rejects.toThrow();
        await client.query('rollback to savepoint before_off_session');
        const rows = await client.query<{ total: string }>(
          `select count(*)::text as total from app.cbe_bank_v2_unavailable_sessions
            where origin_inbound_event_id=$1::uuid`,
          [inboundId],
        );
        expect(rows.rows).toEqual([{ total: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('resumes the global gate without changing an individually Off method', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(`create or replace function
          app.owner_provider_deposit_readiness(p_provider_code text)
          returns text language sql security definer set search_path=pg_catalog
          as $$ select 'ready'::text $$`);
        await client.query(`update app.owner_deposit_availability set enabled=true
          where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code in ('telebirr','cbe_birr')`);
        await client.query(`insert into app.payment_providers
          (code,display_name,adapter_key,status)
          values ('cbe_bank','CBE Bank','cbe-bank-vat-receipt-v1','active')
          on conflict (code) do nothing`);
        await client.query(`insert into app.owner_provider_deposit_controls
          (provider_code,enabled) values ('cbe_bank',false)
          on conflict (provider_code) do update set enabled=excluded.enabled`);
        await client.query(
          `select app.set_owner_provider_deposit_control(
          $1::uuid,$2::uuid,'cbe_birr',false)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        const off = await client.query<{ changed_at: Date }>(
          `select changed_at from app.owner_provider_deposit_controls
           where provider_code='cbe_birr'`,
        );
        await client.query(
          `select app.set_owner_deposit_availability(
          $1::uuid,$2::uuid,false)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        await client.query(
          `select app.set_owner_deposit_availability(
          $1::uuid,$2::uuid,true)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        const states = await client.query<{
          provider_code: string;
          enabled: boolean;
          changed_at: Date;
        }>(`select provider_code,enabled,changed_at
          from app.owner_provider_deposit_controls
          where provider_code in ('telebirr','cbe_birr','cbe_bank')
          order by provider_code`);
        expect(states.rows.find((row) => row.provider_code === 'cbe_birr')).toMatchObject({
          enabled: false,
          changed_at: off.rows[0]!.changed_at,
        });
        expect(states.rows.find((row) => row.provider_code === 'telebirr')?.enabled).toBe(true);
        expect(states.rows.find((row) => row.provider_code === 'cbe_bank')?.enabled).toBe(false);
        const publicState = await client.query<{ provider_code: string; accepting: boolean }>(
          `select provider_code,accepting from app.public_provider_deposit_controls()
           where provider_code in ('telebirr','cbe_birr') order by provider_code`,
        );
        expect(publicState.rows).toEqual([
          { provider_code: 'cbe_birr', accepting: false },
          { provider_code: 'telebirr', accepting: true },
        ]);
        const implicitResumes = await client.query<{ total: string }>(
          `select count(*)::text as total from app.owner_provider_deposit_control_requests
           where provider_code='cbe_birr' and requested_enabled
             and recorded_at >= $1::timestamptz`,
          [off.rows[0]!.changed_at],
        );
        expect(implicitResumes.rows).toEqual([{ total: '0' }]);
        await client.query(
          `select app.set_owner_provider_deposit_control(
          $1::uuid,$2::uuid,'cbe_birr',true)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        const explicitResume = await client.query<{ enabled: boolean }>(
          `select enabled from app.owner_provider_deposit_controls
           where provider_code='cbe_birr'`,
        );
        expect(explicitResume.rows).toEqual([{ enabled: true }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps new wallet Off intervals after global Resume while preserving old history', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(`update app.owner_deposit_availability set enabled=true
          where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='cbe_birr'`);
        const boundary = (
          await client.query<{ enabled_at: Date }>(
            `select enabled_at from app.owner_global_resume_independence_cutover
             where singleton`,
          )
        ).rows[0]!.enabled_at.getTime();
        const at = (minutes: number) => new Date(boundary + minutes * 60_000);
        for (const [enabled, minute] of [
          [false, -3],
          [false, 1],
          [true, 4],
        ] as const) {
          await client.query(
            `insert into app.owner_provider_deposit_control_requests
              (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
              values($1::uuid,'cbe_birr',$2::boolean,$3::uuid,$4::timestamptz)`,
            [randomUUID(), enabled, getOwnerAdminId(), at(minute)],
          );
        }
        for (const minute of [-2, 2]) {
          await client.query(
            `insert into app.owner_deposit_availability_requests
              (request_id,requested_enabled,actor_admin_id,recorded_at)
              values($1::uuid,true,$2::uuid,$3::timestamptz)`,
            [randomUUID(), getOwnerAdminId(), at(minute)],
          );
        }
        const history = await client.query<{
          old_global_resume: boolean;
          new_global_resume: boolean;
          method_resume: boolean;
        }>(
          `select
          app.owner_payment_has_pause_history('cbe_birr',$1,$2) as old_global_resume,
          app.owner_payment_has_pause_history('cbe_birr',$1,$3) as new_global_resume,
          app.owner_payment_has_pause_history('cbe_birr',$1,$4) as method_resume`,
          [at(7), at(-1), at(3), at(5)],
        );
        expect(history.rows).toEqual([
          { old_global_resume: false, new_global_resume: true, method_resume: false },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    async function freshCutoverCandidate(client: Client, beneficiaryCustomerId?: string) {
      const bankReceiver = await receiver(client, getOwnerAuthUserId());
      await client.query(`update app.owner_provider_deposit_controls
        set enabled=true,receiver_rotation_pending=false
        where provider_code='cbe_bank'`);
      await client.query(`update app.cbe_bank_route_control set enabled=true,
        cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
      await client.query(`update app.feature_switches set mode='live'
        where feature_key in ('payment_verification','deposit_execution')`);
      await client.query(`grant execute on function
        app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)
        to fetanagent_player_actions`);
      const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
      const playerId = await fixtureEligiblePlayer(
        client,
        beneficiaryCustomerId ?? actor.customerId,
      );
      const fingerprint = digest();
      const inboundId = await fixtureInboundEvent(client, actor.identityId);
      const semanticHmac = `hmac-sha256-v1:${digest()}`;
      const captured = await client.query<{ candidate_id: string }>(
        `select candidate_id from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
          $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
        [inboundId, playerId, referenceCiphertext, fingerprint, semanticHmac],
      );
      expect(captured.rows).toHaveLength(1);
      return {
        actor,
        playerId,
        fingerprint,
        inboundId,
        semanticHmac,
        candidateId: captured.rows[0]!.candidate_id,
        bankReceiver,
      };
    }

    it('keeps a paused CBE Bank receipt pending beyond 70 minutes, even after an old false final', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await freshCutoverCandidate(client);
        await client.query(
          `select app.set_owner_provider_deposit_control(
          $1::uuid,$2::uuid,'cbe_bank',false)`,
          [getOwnerAuthUserId(), randomUUID()],
        );
        const held = await client.query<{ status: string; last_reason: string }>(
          `select status,last_reason from app.cbe_bank_lookup_jobs
           where candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(held.rows).toEqual([{ status: 'held_review', last_reason: 'owner_pause' }]);
        await client.query(`alter table app.cbe_bank_deposit_candidates
          disable trigger cbe_bank_candidates_immutable`);
        await client.query(
          `update app.cbe_bank_deposit_candidates
          set submitted_at=clock_timestamp()-interval '71 minutes'
          where id=$1::uuid`,
          [fixture.candidateId],
        );
        await client.query(`alter table app.cbe_bank_deposit_candidates
          enable trigger cbe_bank_candidates_immutable`);
        await client.query(`update app.cbe_bank_route_control
          set cutover_at=clock_timestamp()-interval '1 day' where singleton`);
        await client.query(`select * from app.claim_telegram_deposit_outcome_notification()`);
        const automaticFinal = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid and notification_stage='final'`,
          [fixture.candidateId],
        );
        expect(automaticFinal.rows).toEqual([{ total: '0' }]);
        const pending = await client.query<{
          payment_status: string;
          status_detail: string;
          review_reason: string;
        }>(
          `select payment_status,status_detail,review_reason
          from app.list_owner_cbe_bank_submitted_payments($1::uuid,'pending',50,0)
          where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), fixture.candidateId],
        );
        expect(pending.rows).toEqual([
          {
            payment_status: 'pending',
            status_detail: 'Owner review: payment method paused',
            review_reason: 'owner_pause',
          },
        ]);
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries(
            bank_candidate_id,notification_stage,private_chat_id,
            reference_masked,outcome_code,status,lease_token,
            telegram_message_id,sent_at)
            select $1::uuid,'final',telegram_identity.private_chat_id,
              '***BCDE','not_verified','sent',gen_random_uuid(),1,
              clock_timestamp()
            from app.telegram_identities telegram_identity
            where telegram_identity.customer_identity_id=$2::uuid`,
          [fixture.candidateId, fixture.actor.identityId],
        );
        const legacyPending = await client.query<{
          payment_status: string;
          review_reason: string;
        }>(
          `select payment_status,review_reason
          from app.list_owner_cbe_bank_submitted_payments($1::uuid,'pending',50,0)
          where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), fixture.candidateId],
        );
        expect(legacyPending.rows).toEqual([
          {
            payment_status: 'pending',
            review_reason: 'owner_pause',
          },
        ]);
        const rejected = await client.query<{ candidate_id: string }>(
          `select candidate_id
           from app.list_owner_cbe_bank_submitted_payments($1::uuid,'rejected',50,0)
           where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), fixture.candidateId],
        );
        expect(rejected.rows).toHaveLength(0);
        const decision = await client.query<{ result: { status: string } }>(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',3100,$4::uuid,true,true) as result`,
          [
            getOwnerAuthUserId(),
            fixture.candidateId,
            randomUUID(),
            fixture.bankReceiver.receiver_revision_id,
          ],
        );
        expect(decision.rows[0]?.result.status).toBe('approve');
        const correction = await client.query<{ stage: string; claims: string; jobs: string }>(
          `select delivery.notification_stage as stage,
            (select count(*)::text from app.cbe_bank_settlement_lineages
              where candidate_id=$1::uuid) as claims,
            (select count(*)::text from app.deposit_jobs job
              join app.cbe_bank_settlement_lineages lineage
                on lineage.execution_job_id=job.id
              where lineage.candidate_id=$1::uuid) as jobs
           from app.telegram_deposit_outcome_deliveries delivery
           where delivery.bank_candidate_id=$1::uuid
             and delivery.notification_stage='manual_correction'`,
          [fixture.candidateId],
        );
        expect(correction.rows).toEqual([
          {
            stage: 'manual_correction',
            claims: '0',
            jobs: '0',
          },
        ]);
        const approved = await client.query<{ payment_status: string }>(
          `select payment_status
           from app.list_owner_cbe_bank_submitted_payments($1::uuid,'approved',50,0)
           where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), fixture.candidateId],
        );
        expect(approved.rows).toEqual([{ payment_status: 'approved' }]);
      } finally {
        await client.query('rollback');
      }
    });

    async function completeBankRead(
      client: Client,
      candidateId: string,
      resultKind: 'unavailable' | 'not_found_yet',
    ) {
      await client.query(
        `update app.cbe_bank_lookup_jobs
        set run_after=clock_timestamp()-interval '1 second' where candidate_id=$1::uuid`,
        [candidateId],
      );
      const claimed = await client.query<{
        lease_token: string;
        source_kind: string;
        v2_token_ciphertext: string | null;
      }>(
        `select lease_token,source_kind,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v3()`,
      );
      expect(claimed.rows).toHaveLength(1);
      const completed = await client.query<{ outcome: string }>(
        `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,$3::text,
          null::uuid,null::integer,null::bigint,null::timestamptz,null::text,null::text) as outcome`,
        [candidateId, claimed.rows[0]!.lease_token, resultKind],
      );
      return { claimed: claimed.rows[0]!, outcome: completed.rows[0]!.outcome };
    }

    it('guides every fresh PDF repeat while a two-read retry is queued, leased, or waiting', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await freshCutoverCandidate(client);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const retryInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const repeated = await client.query<{
          candidate_id: string;
          proof_status: string;
          duplicate_state: string;
        }>(
          `select candidate_id,proof_status,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            retryInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(repeated.rows).toEqual([
          {
            candidate_id: fixture.candidateId,
            proof_status: 'pending_lookup',
            duplicate_state: 'pdf_alternate_needed',
          },
        ]);
        const repeatPdf = async () => {
          const inbound = await fixtureInboundEvent(client, fixture.actor.identityId);
          const result = await client.query<{ candidate_id: string; duplicate_state: string }>(
            `select candidate_id,duplicate_state
            from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
            [
              inbound,
              fixture.playerId,
              referenceCiphertext,
              fixture.fingerprint,
              `hmac-sha256-v1:${digest()}`,
            ],
          );
          expect(result.rows).toEqual([
            { candidate_id: fixture.candidateId, duplicate_state: 'pdf_alternate_needed' },
          ]);
        };
        await repeatPdf();
        await repeatPdf();
        const lease = await client.query<{ lease_token: string }>(
          `select lease_token from app.claim_cbe_bank_lookup_job_v3()`,
        );
        expect(lease.rows).toHaveLength(1);
        await repeatPdf();
        const firstRetryRead = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'unavailable',
            null::uuid,null::integer,null::bigint,null::timestamptz,null::text,null::text)
            as outcome`,
          [fixture.candidateId, lease.rows[0]!.lease_token],
        );
        expect(firstRetryRead.rows[0]?.outcome).toBe('retry_wait');
        await repeatPdf();
        const audit = await client.query<{ retries: string; candidates: string; claims: string }>(
          `select
            (select count(*)::text from app.cbe_bank_explicit_source_retries retry
              where retry.candidate_id=$1::uuid) as retries,
            (select count(*)::text from app.cbe_bank_deposit_candidates candidate
              where candidate.reference_fingerprint=$2::text) as candidates,
            (select count(*)::text from app.deposit_payment_claims claim
              join app.provider_payment_evidence evidence
                on evidence.id=claim.provider_payment_evidence_id
              where evidence.canonical_reference_fingerprint=$2::text) as claims`,
          [fixture.candidateId, fixture.fingerprint],
        );
        expect(audit.rows).toEqual([{ retries: '1', candidates: '1', claims: '0' }]);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        await repeatPdf();
        await repeatPdf();
        const unchanged = await client.query<{
          candidates: string;
          lookup_jobs: string;
          claims: string;
          status: string;
          source_kind: string;
        }>(
          `select
            (select count(*)::text from app.cbe_bank_deposit_candidates candidate
              where candidate.reference_fingerprint=$1::text) as candidates,
            (select count(*)::text from app.cbe_bank_lookup_jobs job
              where job.candidate_id=$2::uuid) as lookup_jobs,
            (select count(*)::text from app.deposit_payment_claims claim
              join app.provider_payment_evidence evidence
                on evidence.id=claim.provider_payment_evidence_id
              where evidence.canonical_reference_fingerprint=$1::text) as claims,
            job.status,job.source_kind
          from app.cbe_bank_lookup_jobs job where job.candidate_id=$2::uuid`,
          [fixture.fingerprint, fixture.candidateId],
        );
        expect(unchanged.rows).toEqual([
          { candidates: '1', lookup_jobs: '1', claims: '0', status: 'queued', source_kind: 'pdf' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps an aged unavailable payment in review without another bank read', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await freshCutoverCandidate(client);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        // Only the disposable fixture is aged; production candidate rows stay immutable.
        await client.query(
          `alter table app.cbe_bank_deposit_candidates
            disable trigger cbe_bank_candidates_immutable`,
        );
        await client.query(
          `update app.cbe_bank_deposit_candidates
            set submitted_at=clock_timestamp()-interval '61 minutes'
            where id=$1::uuid`,
          [fixture.candidateId],
        );
        await client.query(
          `alter table app.cbe_bank_deposit_candidates
            enable trigger cbe_bank_candidates_immutable`,
        );
        const inbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const result = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            inbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(result.rows).toEqual([
          { candidate_id: fixture.candidateId, duplicate_state: 'owner_review' },
        ]);
        const unchanged = await client.query<{ status: string; explicit_retries: string }>(
          `select job.status,
            (select count(*)::text from app.cbe_bank_explicit_source_retries retry
              where retry.candidate_id=job.candidate_id) as explicit_retries
          from app.cbe_bank_lookup_jobs job where job.candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(unchanged.rows).toEqual([{ status: 'held_review', explicit_retries: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('guides repeated v2, source switching, both unavailable, and a later Owner credit', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`grant execute on function
          app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)
          to fetanagent_player_actions`);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const fingerprint = digest();
        const tokenFingerprint = digest();
        const tokenCiphertext = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`;
        const firstInbound = await fixtureInboundEvent(client, actor.identityId);
        const first = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            firstInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        const candidateId = first.rows[0]!.candidate_id;
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const repeatV2Inbound = await fixtureInboundEvent(client, actor.identityId);
        const repeatV2 = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            repeatV2Inbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        expect(repeatV2.rows).toEqual([
          { candidate_id: candidateId, duplicate_state: 'v2_alternate_needed' },
        ]);
        const repeatV2Source = async (expectedState: string) => {
          const inbound = await fixtureInboundEvent(client, actor.identityId);
          const result = await client.query<{ candidate_id: string; duplicate_state: string }>(
            `select candidate_id,duplicate_state
            from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
              $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
              $6::text,$7::text)`,
            [
              inbound,
              playerId,
              referenceCiphertext,
              fingerprint,
              `hmac-sha256-v1:${digest()}`,
              tokenCiphertext,
              tokenFingerprint,
            ],
          );
          expect(result.rows).toEqual([
            { candidate_id: candidateId, duplicate_state: expectedState },
          ]);
        };
        await repeatV2Source('v2_alternate_needed');
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        await repeatV2Source('v2_alternate_needed');
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const switchToPdfInbound = await fixtureInboundEvent(client, actor.identityId);
        const switchToPdf = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            switchToPdfInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(switchToPdf.rows).toEqual([{ candidate_id: candidateId, duplicate_state: 'none' }]);
        await repeatV2Source('v2_alternate_needed');
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const bothFailedInbound = await fixtureInboundEvent(client, actor.identityId);
        const bothFailed = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            bothFailedInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        expect(bothFailed.rows).toEqual([
          { candidate_id: candidateId, duplicate_state: 'both_sources_unavailable' },
        ]);
        await repeatV2Source('both_sources_unavailable');
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        await client.query(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',3100::bigint,$4::uuid,true,true)`,
          [getOwnerAuthUserId(), candidateId, randomUUID(), bankReceiver.receiver_revision_id],
        );
        const creditedInbound = await fixtureInboundEvent(client, actor.identityId);
        const credited = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            creditedInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        expect(credited.rows).toEqual([{ candidate_id: candidateId, duplicate_state: 'credited' }]);
        const noExtraPayment = await client.query<{
          candidates: string;
          jobs: string;
          claims: string;
        }>(
          `select
            (select count(*)::text from app.cbe_bank_deposit_candidates candidate
              where candidate.reference_fingerprint=$1::text) as candidates,
            (select count(*)::text from app.cbe_bank_lookup_jobs job
              where job.candidate_id=$2::uuid) as jobs,
            (select count(*)::text from app.deposit_payment_claims claim
              join app.provider_payment_evidence evidence
                on evidence.id=claim.provider_payment_evidence_id
              where evidence.canonical_reference_fingerprint=$1::text) as claims`,
          [fingerprint, candidateId],
        );
        expect(noExtraPayment.rows).toEqual([{ candidates: '1', jobs: '1', claims: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('preserves a different beneficiary on technical fallback and classifies credited FT replays', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const beneficiary = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const fixture = await freshCutoverCandidate(client, beneficiary.customerId);
        const binding = await client.query<{
          submitting_customer_id: string;
          beneficiary_customer_id: string;
        }>(
          `select submitting_customer_id,beneficiary_customer_id
          from app.cbe_bank_deposit_candidates where id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(binding.rows).toEqual([
          {
            submitting_customer_id: fixture.actor.customerId,
            beneficiary_customer_id: beneficiary.customerId,
          },
        ]);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );

        // A support correlation event must retain the same Telegram sender and
        // selected Player even when the Player belongs to another customer.
        const v2UnavailableInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const v2Unavailable = await client.query<{ recorded: boolean; support_required: boolean }>(
          `select recorded,support_required from app.record_telegram_cbe_bank_v2_unavailable_session(
            $1::uuid,$2::text,$3::text,$4::text)`,
          [v2UnavailableInbound, fixture.playerId, digest(), fixture.fingerprint],
        );
        expect(v2Unavailable.rows).toEqual([{ recorded: true, support_required: true }]);

        await client.query(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',2900::bigint,$4::uuid,true,true)`,
          [
            getOwnerAuthUserId(),
            fixture.candidateId,
            randomUUID(),
            fixture.bankReceiver.receiver_revision_id,
          ],
        );
        expect(
          (
            await client.query<{ state: string }>(
              `select app.cbe_bank_duplicate_state($1::uuid) as state`,
              [fixture.candidateId],
            )
          ).rows[0]?.state,
        ).toBe('credited');

        const originalReplay = await client.query<{
          candidate_id: string;
          request_replayed: boolean;
          duplicate_state: string;
        }>(
          `select candidate_id,request_replayed,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            fixture.inboundId,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            fixture.semanticHmac,
          ],
        );
        expect(originalReplay.rows).toEqual([
          {
            candidate_id: fixture.candidateId,
            request_replayed: true,
            duplicate_state: 'credited',
          },
        ]);

        const sameSenderInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const sameSender = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            sameSenderInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(sameSender.rows).toEqual([
          {
            candidate_id: fixture.candidateId,
            duplicate_state: 'credited',
          },
        ]);

        const otherSelectedPlayer = await fixtureEligiblePlayer(client, beneficiary.customerId);
        const otherSelectedInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const otherSelection = await client.query<{
          candidate_id: string;
          proof_status: string;
          duplicate_state: string;
        }>(
          `select candidate_id,proof_status,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            otherSelectedInbound,
            otherSelectedPlayer,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(otherSelection.rows[0]?.candidate_id).not.toBe(fixture.candidateId);
        expect(otherSelection.rows[0]?.proof_status).toBe('already_used');
        expect(otherSelection.rows[0]?.duplicate_state).toBe('credited');

        const otherSender = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const otherPlayerId = await fixtureEligiblePlayer(client, otherSender.customerId);
        const otherInbound = await fixtureInboundEvent(client, otherSender.identityId);
        const duplicate = await client.query<{
          candidate_id: string;
          proof_status: string;
          duplicate_state: string;
        }>(
          `select candidate_id,proof_status,duplicate_state
          from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            otherInbound,
            otherPlayerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(duplicate.rows[0]?.candidate_id).not.toBe(fixture.candidateId);
        expect(duplicate.rows[0]?.proof_status).toBe('already_used');
        expect(duplicate.rows[0]?.duplicate_state).toBe('credited');
        const noSecondCredit = await client.query<{ claims: string; jobs: string }>(
          `select (select count(*)::text from app.provider_payment_evidence evidence
            join app.payment_providers provider on provider.id=evidence.payment_provider_id
            where provider.code='cbe_bank'
              and evidence.canonical_reference_fingerprint=$1::text) as claims,
            (select count(*)::text from app.cbe_bank_lookup_jobs job
              join app.cbe_bank_deposit_candidates candidate on candidate.id=job.candidate_id
              where candidate.reference_fingerprint=$1::text and job.status='queued') as jobs`,
          [fixture.fingerprint],
        );
        expect(noSecondCredit.rows).toEqual([{ claims: '0', jobs: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('routes a different sender of an already credited v2 FT through the duplicate ledger', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const beneficiary = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const bankReceiver = await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`grant execute on function
          app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)
          to fetanagent_player_actions`);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, beneficiary.customerId);
        const fingerprint = digest();
        const inboundId = await fixtureInboundEvent(client, actor.identityId);
        const tokenCiphertext = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`;
        const tokenFingerprint = digest();
        const semanticHmac = `hmac-sha256-v1:${digest()}`;
        const first = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            inboundId,
            playerId,
            referenceCiphertext,
            fingerprint,
            semanticHmac,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        const candidateId = first.rows[0]!.candidate_id;
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        await client.query(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',2900::bigint,$4::uuid,true,true)`,
          [getOwnerAuthUserId(), candidateId, randomUUID(), bankReceiver.receiver_revision_id],
        );
        const replay = await client.query<{ candidate_id: string; request_replayed: boolean }>(
          `select candidate_id,request_replayed
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            inboundId,
            playerId,
            referenceCiphertext,
            fingerprint,
            semanticHmac,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        expect(replay.rows).toEqual([{ candidate_id: candidateId, request_replayed: true }]);
        const sameSenderInbound = await fixtureInboundEvent(client, actor.identityId);
        const sameSender = await client.query<{
          candidate_id: string;
          duplicate_state: string;
        }>(
          `select candidate_id,duplicate_state
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            sameSenderInbound,
            playerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            tokenFingerprint,
          ],
        );
        expect(sameSender.rows).toEqual([
          {
            candidate_id: candidateId,
            duplicate_state: 'credited',
          },
        ]);
        const otherSender = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const otherPlayerId = await fixtureEligiblePlayer(client, otherSender.customerId);
        const otherInbound = await fixtureInboundEvent(client, otherSender.identityId);
        const duplicate = await client.query<{
          candidate_id: string;
          proof_status: string;
          duplicate_state: string;
        }>(
          `select candidate_id,proof_status,duplicate_state
          from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            otherInbound,
            otherPlayerId,
            referenceCiphertext,
            fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            digest(),
          ],
        );
        expect(duplicate.rows[0]?.candidate_id).not.toBe(candidateId);
        expect(duplicate.rows[0]?.proof_status).toBe('already_used');
        expect(duplicate.rows[0]?.duplicate_state).toBe('credited');
        const noSecondCredit = await client.query<{ claims: string; jobs: string }>(
          `select (select count(*)::text from app.provider_payment_evidence evidence
            join app.payment_providers provider on provider.id=evidence.payment_provider_id
            where provider.code='cbe_bank'
              and evidence.canonical_reference_fingerprint=$1::text) as claims,
            (select count(*)::text from app.cbe_bank_lookup_jobs job
              join app.cbe_bank_deposit_candidates candidate on candidate.id=job.candidate_id
              where candidate.reference_fingerprint=$1::text and job.status='queued') as jobs`,
          [fingerprint],
        );
        expect(noSecondCredit.rows).toEqual([{ claims: '0', jobs: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('cuts over claims atomically and holds two completed PDF failures for one support prompt', async () => {
      const client = getClient();
      const permissions = await client.query<{
        old_claim: boolean;
        v2_claim: boolean;
        v3_claim: boolean;
        completion: boolean;
        ft_capture: boolean;
        v2_capture: boolean;
        session: boolean;
      }>(`select
        has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
          'app.claim_cbe_bank_lookup_job()', 'EXECUTE') as old_claim,
        has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
          'app.claim_cbe_bank_lookup_job_v2()', 'EXECUTE') as v2_claim,
        has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
          'app.claim_cbe_bank_lookup_job_v3()', 'EXECUTE') as v3_claim,
        has_function_privilege('fetanagent_cbe_bank_lookup_runtime',
          'app.complete_cbe_bank_lookup_job(uuid,uuid,text,uuid,integer,bigint,timestamptz,text,text)',
          'EXECUTE') as completion,
        has_function_privilege('fetanagent_player_actions_runtime',
          'app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)',
          'EXECUTE') as ft_capture,
        has_function_privilege('fetanagent_player_actions_runtime',
          'app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text,text,text)',
          'EXECUTE') as v2_capture,
        has_function_privilege('fetanagent_player_actions_runtime',
          'app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)',
          'EXECUTE') as session`);
      expect(permissions.rows).toEqual([
        {
          old_claim: false,
          v2_claim: false,
          v3_claim: true,
          completion: true,
          ft_capture: true,
          v2_capture: true,
          session: true,
        },
      ]);

      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`grant execute on function
          app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)
          to fetanagent_player_actions`);
        const first = await candidate(client, getOwnerAdminId(), digest());
        const identity = await client.query<{ origin_identity_id: string; player_id: string }>(
          `select candidate.origin_identity_id,player.player_id
            from app.cbe_bank_deposit_candidates candidate
            join app.customer_platform_players player on player.id=candidate.player_account_id
            where candidate.id=$1::uuid`,
          [first.candidate_id],
        );
        for (let i = 0; i < 2; i += 1) {
          await client.query(
            `update app.cbe_bank_lookup_jobs set run_after=clock_timestamp()-interval '1 second'
            where candidate_id=$1::uuid`,
            [first.candidate_id],
          );
          const claimed = await client.query<{ lease_token: string; source_kind: string }>(
            `select lease_token,source_kind from app.claim_cbe_bank_lookup_job_v3()`,
          );
          expect(claimed.rows[0]?.source_kind).toBe('pdf');
          const finished = await client.query<{ outcome: string }>(
            `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'unavailable',
              null::uuid,null::integer,null::bigint,null::timestamptz,null::text,null::text) as outcome`,
            [first.candidate_id, claimed.rows[0]?.lease_token],
          );
          expect(finished.rows[0]?.outcome).toBe(i === 0 ? 'retry_wait' : 'held_review');
        }
        const held = await client.query<{
          status: string;
          technical_failures: number;
          pdf_exhausted: boolean;
        }>(
          `select status,technical_failures,pdf_exhausted from app.cbe_bank_lookup_jobs
            where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(held.rows).toEqual([
          { status: 'held_review', technical_failures: 2, pdf_exhausted: true },
        ]);
        const sessionInbound = await fixtureInboundEvent(
          client,
          identity.rows[0]!.origin_identity_id,
        );
        const sessionResult = await client.query<{ recorded: boolean; support_required: boolean }>(
          `select recorded,support_required from app.record_telegram_cbe_bank_v2_unavailable_session(
            $1::uuid,$2::text,$3::text,null::text)`,
          [sessionInbound, identity.rows[0]!.player_id, digest()],
        );
        expect(sessionResult.rows).toEqual([{ recorded: true, support_required: true }]);
        const notices = await client.query<{ notification_stage: string }>(
          `select notification_stage from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid and notification_stage like 'cbe_bank_%'
            order by notification_stage`,
          [first.candidate_id],
        );
        expect(notices.rows).toEqual([
          { notification_stage: 'cbe_bank_pdf_alternate' },
          { notification_stage: 'cbe_bank_support_unavailable' },
        ]);
        await client.query(
          `select app.resolve_owner_cbe_bank_unavailable_payment(
            $1::uuid,$2::uuid,$3::uuid,'reject',null::bigint,null::uuid,true,true)`,
          [getOwnerAuthUserId(), first.candidate_id, randomUUID()],
        );
        const reference = await client.query<{ reference_fingerprint: string }>(
          `select reference_fingerprint from app.cbe_bank_deposit_candidates
            where id=$1::uuid`,
          [first.candidate_id],
        );
        const afterOwnerInbound = await fixtureInboundEvent(
          client,
          identity.rows[0]!.origin_identity_id,
        );
        await client.query(
          `select * from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            afterOwnerInbound,
            identity.rows[0]!.player_id,
            referenceCiphertext,
            reference.rows[0]!.reference_fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        const ownerVeto = await client.query<{ total: string }>(
          `select count(*)::text as total from app.cbe_bank_explicit_source_retries
            where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(ownerVeto.rows[0]?.total).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('accepts valid v2 evidence after two PDF outages through the same candidate', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await freshCutoverCandidate(client);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const followupInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const tokenCiphertext = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`;
        const followed = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            followupInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            digest(),
          ],
        );
        expect(followed.rows).toEqual([
          { candidate_id: fixture.candidateId, duplicate_state: 'none' },
        ]);
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set run_after=clock_timestamp()-interval '1 second' where candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        const claimed = await client.query<{
          lease_token: string;
          source_kind: string;
          v2_token_ciphertext: string;
        }>(
          `select lease_token,source_kind,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v3()`,
        );
        expect(claimed.rows[0]?.source_kind).toBe('v2');
        expect(claimed.rows[0]?.v2_token_ciphertext).toBe(tokenCiphertext);
        const result = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,3000::bigint,clock_timestamp(),$5::text,null::text) as outcome`,
          [
            fixture.candidateId,
            claimed.rows[0]!.lease_token,
            fixture.bankReceiver.receiver_revision_id,
            fixture.bankReceiver.revision,
            digest(),
          ],
        );
        expect(result.rows[0]?.outcome).toBe('verified');
        const observation = await client.query<{ adapter_version: string; blocked: boolean }>(
          `select observation.adapter_version,
            app.cbe_bank_review_hold_blocks_auto($1::uuid) as blocked
            from app.cbe_bank_receipt_observations observation
            where observation.candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(observation.rows).toEqual([
          { adapter_version: 'cbe-bank-v2-json-v1', blocked: false },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('reads PDF and records PDF provenance after a v2 token has failed', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await freshCutoverCandidate(client);
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const tokenCiphertext = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`;
        const followupInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const followed = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text,
            $6::text,$7::text)`,
          [
            followupInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
            tokenCiphertext,
            digest(),
          ],
        );
        expect(followed.rows[0]?.candidate_id).toBe(fixture.candidateId);
        const v2First = await completeBankRead(client, fixture.candidateId, 'unavailable');
        expect(v2First.claimed.source_kind).toBe('v2');
        expect(v2First.outcome).toBe('retry_wait');
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const retryInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const resumed = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            retryInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(resumed.rows).toEqual([
          { candidate_id: fixture.candidateId, duplicate_state: 'both_sources_unavailable' },
        ]);
        await client.query(
          `update app.cbe_bank_lookup_jobs
          set run_after=clock_timestamp()-interval '1 second' where candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        const pdfClaim = await client.query<{
          lease_token: string;
          source_kind: string;
          v2_token_ciphertext: string | null;
        }>(
          `select lease_token,source_kind,v2_token_ciphertext from app.claim_cbe_bank_lookup_job_v3()`,
        );
        expect(pdfClaim.rows[0]?.source_kind).toBe('pdf');
        expect(pdfClaim.rows[0]?.v2_token_ciphertext).toBeNull();
        const completed = await client.query<{ outcome: string }>(
          `select app.complete_cbe_bank_lookup_job($1::uuid,$2::uuid,'found',
            $3::uuid,$4::integer,3000::bigint,clock_timestamp(),$5::text,null::text) as outcome`,
          [
            fixture.candidateId,
            pdfClaim.rows[0]!.lease_token,
            fixture.bankReceiver.receiver_revision_id,
            fixture.bankReceiver.revision,
            digest(),
          ],
        );
        expect(completed.rows[0]?.outcome).toBe('verified');
        const observation = await client.query<{ adapter_version: string; blocked: boolean }>(
          `select observation.adapter_version,
            app.cbe_bank_review_hold_blocks_auto($1::uuid) as blocked
            from app.cbe_bank_receipt_observations observation
            where observation.candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(observation.rows).toEqual([
          { adapter_version: 'cbe-bank-vat-receipt-v1', blocked: false },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('binds v2-first outage to a later FT, allows explicit retry, and keeps two PDF 404s terminal', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await receiver(client, getOwnerAuthUserId());
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true,receiver_rotation_pending=false
          where provider_code='cbe_bank'`);
        await client.query(`update app.cbe_bank_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '2 minutes' where singleton`);
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`grant execute on function
          app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)
          to fetanagent_player_actions`);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const fingerprint = digest();
        const v2SessionInbound = await fixtureInboundEvent(client, actor.identityId);
        const v2Session = await client.query<{ support_required: boolean }>(
          `select support_required from app.record_telegram_cbe_bank_v2_unavailable_session(
            $1::uuid,$2::text,$3::text,$4::text)`,
          [v2SessionInbound, playerId, digest(), fingerprint],
        );
        expect(v2Session.rows[0]?.support_required).toBe(false);
        const firstInbound = await fixtureInboundEvent(client, actor.identityId);
        const captured = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [firstInbound, playerId, referenceCiphertext, fingerprint, `hmac-sha256-v1:${digest()}`],
        );
        const fixture = {
          actor,
          playerId,
          fingerprint,
          candidateId: captured.rows[0]!.candidate_id,
        };
        const first = await completeBankRead(client, fixture.candidateId, 'unavailable');
        expect(first.outcome).toBe('retry_wait');
        expect((await completeBankRead(client, fixture.candidateId, 'unavailable')).outcome).toBe(
          'held_review',
        );
        const supported = await client.query<{ notification_stage: string }>(
          `select notification_stage from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid and notification_stage='cbe_bank_support_unavailable'`,
          [fixture.candidateId],
        );
        expect(supported.rows).toHaveLength(1);

        const retryInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        const retried = await client.query<{ candidate_id: string; duplicate_state: string }>(
          `select candidate_id,duplicate_state from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            retryInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        expect(retried.rows).toEqual([
          { candidate_id: fixture.candidateId, duplicate_state: 'both_sources_unavailable' },
        ]);
        const count = await client.query<{ total: string }>(
          `select count(*)::text as total from app.cbe_bank_deposit_candidates
            where reference_fingerprint=$1::text`,
          [fixture.fingerprint],
        );
        expect(count.rows[0]?.total).toBe('1');
        expect((await completeBankRead(client, fixture.candidateId, 'not_found_yet')).outcome).toBe(
          'retry_wait',
        );
        expect((await completeBankRead(client, fixture.candidateId, 'not_found_yet')).outcome).toBe(
          'held_review',
        );
        const terminal = await client.query<{ last_reason: string }>(
          `select last_reason from app.cbe_bank_lookup_jobs where candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(terminal.rows[0]?.last_reason).toBe('payment_not_found_twice');
        const afterFinalInbound = await fixtureInboundEvent(client, fixture.actor.identityId);
        await client.query(
          `select * from app.capture_telegram_cbe_bank_candidate_with_explicit_retry(
            $1::uuid,$2::text,$3::text,$4::text,'***BCDE',2::smallint,2::smallint,$5::text)`,
          [
            afterFinalInbound,
            fixture.playerId,
            referenceCiphertext,
            fixture.fingerprint,
            `hmac-sha256-v1:${digest()}`,
          ],
        );
        const stillTerminal = await client.query<{ status: string; last_reason: string }>(
          `select status,last_reason from app.cbe_bank_lookup_jobs where candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(stillTerminal.rows).toEqual([
          { status: 'held_review', last_reason: 'payment_not_found_twice' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
  });
}

export function registerCbeBankSettlementFailedOwnerResolutionSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
) {
  describe('CBE Bank verified settlement failure Owner resolution', () => {
    beforeAll(async () => {
      for (const name of [
        '20261230224628_emergency_restore_owner_control_function_allowlist_20261230.sql',
        '20261230234000_cbe_bank_verified_failed_owner_resolution.sql',
        '20261230235500_cbe_bank_failed_settlement_owner_compatible_route.sql',
      ]) {
        await getClient().query(await readFile(join(getMigrationsDirectory(), name), 'utf8'));
        await getClient().query(
          'insert into sql_integration.applied_migrations(filename) values($1)',
          [name],
        );
      }
    });

    it('keeps the prior Owner EXECUTE allowlist and private failed-settlement helpers', async () => {
      const roles = await getClient().query<{
        role_name: string;
        can_check: boolean;
        can_resolve: boolean;
        can_resolve_via_existing_route: boolean;
        can_resolve_directly: boolean;
      }>(`select role_name,
        has_function_privilege(role_name,
          'app.owner_can_resolve_cbe_bank_settlement_failed_payment(uuid,uuid)',
          'EXECUTE') as can_check,
        has_function_privilege(role_name,
          'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean,boolean)',
          'EXECUTE') as can_resolve,
        has_function_privilege(role_name,
          'app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)',
          'EXECUTE') as can_resolve_via_existing_route,
        has_function_privilege(role_name,
          'app.resolve_owner_cbe_bank_settlement_failed_payment(uuid,uuid,uuid,text,boolean,boolean)',
          'EXECUTE') as can_resolve_directly
        from (values ('public'),('anon'),('authenticated'),('service_role'),
          ('fetanagent_owner_control_runtime')) as roles(role_name)
        order by role_name`);
      expect(roles.rows).toEqual([
        {
          role_name: 'anon',
          can_check: false,
          can_resolve: false,
          can_resolve_via_existing_route: false,
          can_resolve_directly: false,
        },
        {
          role_name: 'authenticated',
          can_check: false,
          can_resolve: false,
          can_resolve_via_existing_route: false,
          can_resolve_directly: false,
        },
        {
          role_name: 'fetanagent_owner_control_runtime',
          can_check: false,
          can_resolve: false,
          can_resolve_via_existing_route: true,
          can_resolve_directly: false,
        },
        {
          role_name: 'public',
          can_check: false,
          can_resolve: false,
          can_resolve_via_existing_route: false,
          can_resolve_directly: false,
        },
        {
          role_name: 'service_role',
          can_check: false,
          can_resolve: false,
          can_resolve_via_existing_route: false,
          can_resolve_directly: false,
        },
      ]);
    });

    it('passes the unchanged Owner startup preflight under the runtime role', async () => {
      const source = await readFile('/workspace/apps/admin/src/postgres-runtime.ts', 'utf8');
      const preflight = source.match(
        /export const OWNER_CONTROL_PREFLIGHT_SQL = `([\s\S]*?)`;/u,
      )?.[1];
      expect(preflight).toBeDefined();
      const client = getClient();
      await client.query('begin read only');
      try {
        await client.query('set local search_path = pg_catalog');
        await client.query('set session authorization fetanagent_owner_control_runtime');
        const result = await client.query<Record<string, boolean>>(preflight!);
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
          exact_runtime: true,
          exact_app_execute_count: true,
          all_other_app_functions_denied: true,
        });
      } finally {
        await client.query('rollback');
        await client.query('reset session authorization');
      }
    });

    it.each(['approve', 'reject'] as const)(
      'reserves an unclaimed verified FT after Owner %s, without an execution job',
      async (decision) => {
        const client = getClient();
        await client.query('begin');
        try {
          const { candidateId } = await fixtureVerifiedBankSettlementFailure(
            client,
            getOwnerAdminId(),
            getOwnerAuthUserId(),
          );
          const eligible = await client.query<{ allowed: boolean }>(
            `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
              $1::uuid,$2::uuid) as allowed`,
            [getOwnerAuthUserId(), candidateId],
          );
          expect(eligible.rows[0]?.allowed).toBe(true);
          await client.query('set session authorization fetanagent_owner_control_runtime');
          const visible = await client.query<{ review_reason: string }>(
            `select review_reason
              from app.list_owner_cbe_bank_submitted_payments(
                $1::uuid,'pending',25,0) where candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), candidateId],
          );
          expect(visible.rows).toEqual([{ review_reason: 'settlement_failed_resolvable' }]);
          await client.query('reset session authorization');
          await client.query('savepoint unsupported_prior_credit_decision');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'manually_credited',true)`,
              [getOwnerAuthUserId(), candidateId, randomUUID()],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint unsupported_prior_credit_decision');
          await client.query('savepoint missing_confirmation');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'approve',false)`,
              [getOwnerAuthUserId(), candidateId, randomUUID()],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint missing_confirmation');
          const requestId = randomUUID();
          const resolve = () =>
            client.query<{
              resolution: { resolutionId: string; status: string; alreadyRecorded: boolean };
            }>(
              `select app.resolve_owner_cbe_bank_submitted_payment(
            $1::uuid,$2::uuid,$3::uuid,$4::text,true) as resolution`,
              [getOwnerAuthUserId(), candidateId, requestId, decision],
            );
          const first = (await resolve()).rows[0]!.resolution;
          expect(first).toMatchObject({ status: decision, alreadyRecorded: false });
          expect((await resolve()).rows[0]?.resolution).toMatchObject({
            resolutionId: first.resolutionId,
            alreadyRecorded: true,
          });
          const result = await client.query<{
            status: string;
            duplicate_state: string;
            origin: string;
            outcome_code: string;
            evidence: string;
            claims: string;
            openings: string;
            jobs: string;
            attempts: string;
          }>(
            `select listed.payment_status as status,
            app.cbe_bank_duplicate_state($2::uuid) as duplicate_state,
            resolution.resolution_origin as origin,delivery.outcome_code,
            (select count(*)::text from app.provider_payment_evidence evidence
              join app.cbe_bank_deposit_candidates candidate
                on candidate.payment_provider_id=evidence.payment_provider_id
                and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
              where candidate.id=$2::uuid) as evidence,
            (select count(*)::text from app.deposit_payment_claims claim
              join app.provider_payment_evidence evidence
                on evidence.id=claim.provider_payment_evidence_id
              join app.cbe_bank_deposit_candidates candidate
                on candidate.payment_provider_id=evidence.payment_provider_id
                and candidate.reference_fingerprint=evidence.canonical_reference_fingerprint
              where candidate.id=$2::uuid) as claims,
            (select count(*)::text from app.cbe_bank_intent_openings
              where candidate_id=$2::uuid) as openings,
            (select count(*)::text from app.deposit_jobs job
              join app.deposit_intents intent on intent.id=job.deposit_intent_id
              join app.cbe_bank_intent_openings opening
                on opening.id=intent.cbe_bank_opening_id
              where opening.candidate_id=$2::uuid) as jobs,
            (select count(*)::text from app.deposit_execution_attempts attempt
              join app.deposit_intents intent on intent.id=attempt.deposit_intent_id
              join app.cbe_bank_intent_openings opening
                on opening.id=intent.cbe_bank_opening_id
              where opening.candidate_id=$2::uuid) as attempts
            from app.list_owner_cbe_bank_submitted_payments($1::uuid,$3::text,25,0) listed
            join app.owner_cbe_bank_stale_resolutions resolution
              on resolution.candidate_id=listed.candidate_id
            join app.telegram_deposit_outcome_deliveries delivery
              on delivery.bank_candidate_id=listed.candidate_id
              and delivery.notification_stage='final'
            where listed.candidate_id=$2::uuid`,
            [getOwnerAuthUserId(), candidateId, decision === 'reject' ? 'rejected' : 'approved'],
          );
          expect(result.rows).toEqual([
            {
              status: decision === 'reject' ? 'rejected' : 'approved',
              duplicate_state: decision === 'reject' ? 'closed' : 'credited',
              origin: 'settlement_failed',
              outcome_code: decision === 'reject' ? 'rejected' : 'credited',
              evidence: '0',
              claims: '0',
              openings: '0',
              jobs: '0',
              attempts: '0',
            },
          ]);
          expect(
            (
              await client.query<{ allowed: boolean }>(
                `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
              $1::uuid,$2::uuid) as allowed`,
                [getOwnerAuthUserId(), candidateId],
              )
            ).rows[0]?.allowed,
          ).toBe(false);
          await client.query('savepoint changed_decision');
          await expect(
            client.query(
              `select app.resolve_owner_cbe_bank_submitted_payment(
            $1::uuid,$2::uuid,$3::uuid,'reject',true)`,
              [getOwnerAuthUserId(), candidateId, randomUUID()],
            ),
          ).rejects.toThrow();
          await client.query('rollback to savepoint changed_decision');
        } finally {
          await client.query('reset session authorization').catch(() => undefined);
          await client.query('rollback');
        }
      },
    );

    it('hides Owner actions if a claim path or Owner decision exists', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        const eligible = async () =>
          (
            await client.query<{ allowed: boolean }>(
              `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
            $1::uuid,$2::uuid) as allowed`,
              [getOwnerAuthUserId(), candidateId],
            )
          ).rows[0]?.allowed;
        expect(await eligible()).toBe(true);
        await client.query('savepoint opening_block');
        const authority = await persistentPolicyFixture(client, getOwnerAuthUserId());
        const opening = await client.query(
          `insert into app.cbe_bank_intent_openings
          (candidate_id,observation_id,deposit_intent_id,authorization_id)
          select candidate.id,observation.id,gen_random_uuid(),$2::uuid
          from app.cbe_bank_deposit_candidates candidate
          join app.cbe_bank_receipt_observations observation
            on observation.candidate_id=candidate.id
          where candidate.id=$1::uuid`,
          [candidateId, authority.authorityId],
        );
        expect(opening.rowCount).toBe(1);
        expect(await eligible()).toBe(false);
        const blocked = await client.query<{ review_reason: string }>(
          `select review_reason from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'pending',25,0) where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), candidateId],
        );
        expect(blocked.rows).toEqual([{ review_reason: 'settlement_failed_blocked' }]);
        await client.query('rollback to savepoint opening_block');
        expect(await eligible()).toBe(true);
        await client.query('savepoint evidence_block');
        await client.query(
          `insert into app.owner_cbe_bank_stale_resolutions
          (request_id,candidate_id,payment_provider_id,reference_fingerprint,
            decision,amount_minor,decided_by_admin_id)
          select gen_random_uuid(),candidate.id,candidate.payment_provider_id,
            candidate.reference_fingerprint,'reject',3000,$2::uuid
          from app.cbe_bank_deposit_candidates candidate
          where candidate.id=$1::uuid`,
          [candidateId, getOwnerAdminId()],
        );
        expect(await eligible()).toBe(false);
        await client.query('rollback to savepoint evidence_block');
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a pause-affected failed settlement in investigation without Approve', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query(
          `insert into app.owner_provider_deposit_control_requests
            (request_id,provider_code,requested_enabled,actor_admin_id)
            values($1::uuid,'cbe_bank',false,$2::uuid)`,
          [randomUUID(), getOwnerAdminId()],
        );
        await client.query('set session authorization fetanagent_owner_control_runtime');
        const listed = await client.query<{
          review_reason: string;
          pause_review: boolean;
        }>(
          `select review_reason,
            app.owner_payment_has_pause_history('cbe_bank',submitted_at,payment_at)
              as pause_review
            from app.list_owner_cbe_bank_submitted_payments(
              $1::uuid,'pending',25,0) where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), candidateId],
        );
        expect(listed.rows).toEqual([
          { review_reason: 'settlement_failed_blocked', pause_review: true },
        ]);
        await client.query('savepoint paused_approval');
        await expect(
          client.query(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'approve',true)`,
            [getOwnerAuthUserId(), candidateId, randomUUID()],
          ),
        ).rejects.toThrow('The verified payment is not ready for Owner resolution');
        await client.query('rollback to savepoint paused_approval');
        await client.query('reset session authorization');
      } finally {
        await client.query('rollback');
        await client.query('reset session authorization');
      }
    });

    it('fails closed through the Owner dispatcher if a failed hold loses eligibility', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query(
          `update app.customer_platform_players player
            set status='inactive'
            from app.cbe_bank_deposit_candidates candidate
            where candidate.id=$1::uuid and player.id=candidate.player_account_id`,
          [candidateId],
        );
        const eligible = await client.query<{ allowed: boolean }>(
          `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
            $1::uuid,$2::uuid) as allowed`,
          [getOwnerAuthUserId(), candidateId],
        );
        expect(eligible.rows).toEqual([{ allowed: false }]);
        await client.query('savepoint old_dispatcher');
        await expect(
          client.query(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'approve',true)`,
            [getOwnerAuthUserId(), candidateId, randomUUID()],
          ),
        ).rejects.toThrow('The verified payment is not ready for Owner resolution');
        await client.query('rollback to savepoint old_dispatcher');
        await client.query('savepoint unsupported_prior_credit');
        await expect(
          client.query(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'manually_credited',true)`,
            [getOwnerAuthUserId(), candidateId, randomUUID()],
          ),
        ).rejects.toThrow('The Owner decision is unavailable');
        await client.query('rollback to savepoint unsupported_prior_credit');
        const resolutions = await client.query<{ count: string }>(
          `select count(*)::text from app.owner_cbe_bank_stale_resolutions
            where candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(resolutions.rows).toEqual([{ count: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('shows a verified v2 failure after a source hold and old negative reply, then corrects it', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
          true,
        );
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries
            (bank_candidate_id,notification_stage,private_chat_id,reference_masked,
              outcome_code,status,lease_token,telegram_message_id,sent_at)
            select candidate.id,'final',telegram.private_chat_id,
              candidate.reference_masked,'not_verified','sent',
              gen_random_uuid(),42,clock_timestamp()
            from app.cbe_bank_deposit_candidates candidate
            join app.telegram_identities telegram
              on telegram.customer_identity_id=candidate.origin_identity_id
            where candidate.id=$1::uuid`,
          [candidateId],
        );
        const state = await client.query<{
          hold_reason: string;
          last_reason: string;
          eligible: boolean;
          notice_eligible: boolean;
          global_notice_eligible: boolean;
        }>(
          `select hold.reason_code as hold_reason,lookup.last_reason,
            app.owner_can_resolve_cbe_bank_settlement_failed_payment(
              $2::uuid,$1::uuid) as eligible,
            app.telegram_cbe_bank_verified_hold_notice_eligible($1::uuid)
              as notice_eligible,
            exists(select 1 from app.telegram_deposit_review_notice_eligible() notice
              where notice.bank_candidate_id=$1::uuid) as global_notice_eligible
            from app.cbe_bank_review_holds hold
            join app.cbe_bank_lookup_jobs lookup
              on lookup.candidate_id=hold.candidate_id
            where hold.candidate_id=$1::uuid`,
          [candidateId, getOwnerAuthUserId()],
        );
        expect(state.rows).toEqual([
          {
            hold_reason: 'source_unavailable',
            last_reason: 'settlement_failed',
            eligible: true,
            notice_eligible: true,
            global_notice_eligible: true,
          },
        ]);
        const pending = await client.query<{
          candidate_id: string;
          payment_status: string;
          review_reason: string;
        }>(
          `select candidate_id,payment_status,review_reason
            from app.list_owner_cbe_bank_submitted_payments($1::uuid,'pending',25,0)
            where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), candidateId],
        );
        expect(pending.rows).toEqual([
          {
            candidate_id: candidateId,
            payment_status: 'pending',
            review_reason: 'settlement_failed_resolvable',
          },
        ]);
        const rejected = await client.query<{ candidate_id: string }>(
          `select candidate_id from app.list_owner_cbe_bank_submitted_payments(
            $1::uuid,'rejected',25,0) where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), candidateId],
        );
        expect(rejected.rows).toEqual([]);
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const notices = await client.query<{
          notification_stage: string;
          outcome_code: string;
          status: string;
        }>(
          `select notification_stage,outcome_code,status
            from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid
              and notification_stage in ('review_notice','review_correction')`,
          [candidateId],
        );
        expect(notices.rows).toEqual([
          {
            notification_stage: 'review_correction',
            outcome_code: 'review_correction',
            status: 'pending',
          },
        ]);
        const resolved = await client.query<{ resolution: { status: string } }>(
          `select app.resolve_owner_cbe_bank_submitted_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',true) as resolution`,
          [getOwnerAuthUserId(), candidateId, randomUUID()],
        );
        expect(resolved.rows[0]?.resolution.status).toBe('approve');
        const correction = await client.query<{
          notification_stage: string;
          outcome_code: string;
          status: string;
        }>(
          `select notification_stage,outcome_code,status
            from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid
              and notification_stage='manual_correction'`,
          [candidateId],
        );
        expect(correction.rows).toEqual([
          {
            notification_stage: 'manual_correction',
            outcome_code: 'credited',
            status: 'pending',
          },
        ]);
        await client.query('select app.claim_telegram_deposit_outcome_notification()');
        const staleReview = await client.query<{ status: string }>(
          `select status from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid
              and notification_stage='review_correction'`,
          [candidateId],
        );
        expect(staleReview.rows).toEqual([{ status: 'unavailable' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('cancels a queued 70-minute false negative when an official v2 failure needs review', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
          true,
        );
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries
            (bank_candidate_id,notification_stage,private_chat_id,reference_masked,
              outcome_code,next_attempt_at,created_at)
            select candidate.id,'final',telegram.private_chat_id,
              candidate.reference_masked,'not_verified',
              clock_timestamp()-interval '71 minutes',
              clock_timestamp()-interval '71 minutes'
            from app.cbe_bank_deposit_candidates candidate
            join app.telegram_identities telegram
              on telegram.customer_identity_id=candidate.origin_identity_id
            where candidate.id=$1::uuid`,
          [candidateId],
        );
        await client.query('select app.claim_telegram_deposit_outcome_notification()');
        const outcome = await client.query<{
          notification_stage: string;
          outcome_code: string;
          status: string;
        }>(
          `select notification_stage,outcome_code,status
            from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid
              and notification_stage in ('final','review_notice')
            order by notification_stage`,
          [candidateId],
        );
        expect(outcome.rows).toContainEqual({
          notification_stage: 'final',
          outcome_code: 'not_verified',
          status: 'unavailable',
        });
        expect(outcome.rows.some((row) => row.notification_stage === 'review_notice')).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });

    it('rejects a later same-FT submission from another Telegram and Player', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        const reference = await client.query<{ reference_fingerprint: string }>(
          `select reference_fingerprint from app.cbe_bank_deposit_candidates
            where id=$1::uuid`,
          [candidateId],
        );
        const later = await candidate(
          client,
          getOwnerAdminId(),
          reference.rows[0]!.reference_fingerprint,
        );
        expect(later.candidate_id).not.toBe(candidateId);
        const laterState = await client.query<{ allowed: boolean }>(
          `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
            $1::uuid,$2::uuid) as allowed`,
          [getOwnerAuthUserId(), later.candidate_id],
        );
        expect(laterState.rows).toEqual([{ allowed: false }]);
        await client.query('savepoint later_decision');
        await expect(
          client.query(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'approve',true)`,
            [getOwnerAuthUserId(), later.candidate_id, randomUUID()],
          ),
        ).rejects.toThrow();
        await client.query('rollback to savepoint later_decision');
        expect(
          (
            await client.query<{ allowed: boolean }>(
              `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
                $1::uuid,$2::uuid) as allowed`,
              [getOwnerAuthUserId(), candidateId],
            )
          ).rows[0]?.allowed,
        ).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });

    it('waits for a leased review notice and cancels an unsent one after resolution', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { candidateId } = await fixtureVerifiedBankSettlementFailure(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const notice = await client.query<{ status: string }>(
          `select status from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notice.rows).toEqual([{ status: 'pending' }]);
        await client.query(
          `update app.telegram_deposit_outcome_deliveries
          set status='leased',lease_token=gen_random_uuid(),
            lease_expires_at=clock_timestamp()+interval '1 minute'
          where bank_candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(
          (
            await client.query<{ allowed: boolean }>(
              `select app.owner_can_resolve_cbe_bank_settlement_failed_payment(
                $1::uuid,$2::uuid) as allowed`,
              [getOwnerAuthUserId(), candidateId],
            )
          ).rows[0]?.allowed,
        ).toBe(false);
        await client.query('savepoint leased_notice');
        await expect(
          client.query(
            `select app.resolve_owner_cbe_bank_submitted_payment(
              $1::uuid,$2::uuid,$3::uuid,'approve',true)`,
            [getOwnerAuthUserId(), candidateId, randomUUID()],
          ),
        ).rejects.toThrow();
        await client.query('rollback to savepoint leased_notice');
        await client.query(
          `update app.telegram_deposit_outcome_deliveries
          set status='pending',lease_token=null,lease_expires_at=null
          where bank_candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        const resolved = await client.query<{ resolution: { status: string } }>(
          `select app.resolve_owner_cbe_bank_submitted_payment(
            $1::uuid,$2::uuid,$3::uuid,'approve',true) as resolution`,
          [getOwnerAuthUserId(), candidateId, randomUUID()],
        );
        expect(resolved.rows[0]?.resolution.status).toBe('approve');
        await client.query('select app.claim_telegram_deposit_outcome_notification()');
        const after = await client.query<{ notification_stage: string; status: string }>(
          `select notification_stage,status from app.telegram_deposit_outcome_deliveries
            where bank_candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(after.rows).toEqual([
          { notification_stage: 'review_notice', status: 'unavailable' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
