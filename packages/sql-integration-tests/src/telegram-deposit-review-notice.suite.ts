import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { fixtureCandidate, fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';
import { persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';
import {
  fixtureEligiblePlayer,
  fixtureInboundEvent,
  fixtureRoutineLookupTrust,
  fixtureTelebirrReceiver,
  fixtureTelegramActor,
} from './routine-telebirr-untrusted-proof.suite.js';

const digest = () => createHash('sha256').update(randomUUID()).digest('hex');
const receiverCiphertext = `receiver-v1.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(18)}`;
const referenceCiphertext = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`;

async function verifiedStaleBankHold(
  client: Client,
  ownerAdminId: string,
  ownerAuthUserId: string,
  reason:
    | 'payment_stale'
    | 'owner_pause'
    | 'old_receiver'
    | 'settlement_failed'
    | 'source_unavailable' = 'payment_stale',
  ageMinutes = 71,
  withObservation = true,
): Promise<string> {
  await client.query(
    `select * from app.rotate_owner_cbe_bank_receiver(
      $1::uuid,$2::uuid,'Synthetic Bank Receiver',$3::text,$4::text,
      '***6789','initial_configuration')`,
    [ownerAuthUserId, randomUUID(), receiverCiphertext, digest()],
  );
  await client.query(
    'alter table app.receiver_accounts disable trigger receiver_accounts_immutable_revision',
  );
  await client.query(`update app.receiver_accounts receiver
    set active_from=clock_timestamp()-interval '3 hours'
    from app.payment_providers provider
    where provider.id=receiver.provider_id and provider.code='cbe_bank'
      and receiver.status='active' and receiver.retired_at is null`);
  await client.query(
    'alter table app.receiver_accounts enable trigger receiver_accounts_immutable_revision',
  );
  await client.query(`update app.cbe_bank_route_control set enabled=true,
    cutover_at=clock_timestamp()-interval '2 hours' where singleton`);

  const actor = await fixtureTelegramActor(client, ownerAdminId, false);
  const playerId = await fixtureEligiblePlayer(client, actor.customerId);
  const inboundId = await fixtureInboundEvent(client, actor.identityId);
  const fingerprint = digest();
  const candidate = await client.query<{ id: string }>(
    `insert into app.cbe_bank_deposit_candidates (
      origin_inbound_event_id,origin_identity_id,submitting_customer_id,
      beneficiary_customer_id,platform_id,player_account_id,
      player_deposit_eligibility_decision_id,payment_provider_id,
      receiver_account_id,receiver_account_version,reference_ciphertext,
      reference_fingerprint,reference_masked,reference_key_version,
      reference_profile_version,semantic_input_hmac,submitted_at)
    select $1::uuid,$2::uuid,$3::uuid,player.customer_id,player.platform_id,
      player.id,eligibility.id,provider.id,receiver.id,receiver.version,
      $5::text,$6::text,'***ABCD',2,2,$7::text,
      clock_timestamp()-make_interval(mins=>$8::integer)
    from app.customer_platform_players player
    join app.player_deposit_eligibility_decisions eligibility
      on eligibility.player_account_id=player.id
    join app.payment_providers provider on provider.code='cbe_bank'
    join app.receiver_accounts receiver on receiver.provider_id=provider.id
      and receiver.status='active' and receiver.retired_at is null
    where player.player_id=$4::text
    returning id`,
    [
      inboundId,
      actor.identityId,
      actor.customerId,
      playerId,
      referenceCiphertext,
      fingerprint,
      `hmac-sha256-v1:${digest()}`,
      ageMinutes,
    ],
  );
  expect(candidate.rows).toHaveLength(1);
  const candidateId = candidate.rows[0]!.id;
  await client.query(
    `insert into app.cbe_bank_lookup_jobs(candidate_id,status,last_reason)
     values ($1::uuid,'held_review',$2::text)`,
    [candidateId, reason],
  );
  await client.query(
    `insert into app.cbe_bank_review_holds(candidate_id,reason_code)
     values ($1::uuid,$2::text)`,
    [candidateId, reason],
  );
  if (reason === 'owner_pause') {
    await client.query(
      `insert into app.owner_provider_deposit_control_requests
         (request_id,provider_code,requested_enabled,actor_admin_id,recorded_at)
       values ($1::uuid,'cbe_bank',false,$2::uuid,clock_timestamp())`,
      [randomUUID(), ownerAdminId],
    );
  }
  if (withObservation) {
    await client.query(
      `insert into app.cbe_bank_receipt_observations
      (candidate_id,reference_fingerprint,receiver_account_id,
       receiver_account_version,amount_minor,currency_code,occurred_at,
       retrieved_at,pdf_sha256,adapter_version)
    select id,reference_fingerprint,receiver_account_id,
      receiver_account_version,3000,'ETB',
      clock_timestamp()-make_interval(mins=>$3::integer),clock_timestamp(),
      $2::text,'cbe-bank-vat-receipt-v1'
    from app.cbe_bank_deposit_candidates where id=$1::uuid`,
      [candidateId, digest(), ageMinutes + 1],
    );
  }
  return candidateId;
}

export function registerTelegramDepositReviewNoticeSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getOwnerAuthUserId: () => string,
  getMigrationsDirectory: () => string,
): void {
  describe('Telegram deposit review notice', () => {
    beforeAll(async () => {
      const migrationName = '20261229220000_telegram_deposit_review_notices.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), migrationName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [migrationName],
      );
      const hotfixName = '20261229223000_bound_telegram_review_notice_scan.sql';
      await getClient().query(
        await readFile(join(getMigrationsDirectory(), hotfixName), 'utf8'),
      );
      await getClient().query(
        'insert into sql_integration.applied_migrations(filename) values($1)',
        [hotfixName],
      );
    });

    it('keeps the private scan gate and Bank predicate inaccessible to public roles', async () => {
      const grants = await getClient().query<{
        role_name: string;
        scan_execute: boolean;
        bank_execute: boolean;
        scan_read: boolean;
      }>(`
        select role_name,
          pg_catalog.has_function_privilege(role_name,
            'app.claim_telegram_deposit_review_notice_scan(timestamptz)',
            'EXECUTE') as scan_execute,
          pg_catalog.has_function_privilege(role_name,
            'app.telegram_cbe_bank_verified_hold_notice_eligible(uuid)',
            'EXECUTE') as bank_execute,
          pg_catalog.has_table_privilege(role_name,
            'app.telegram_deposit_review_notice_scan_state',
            'SELECT') as scan_read
        from (values ('public'),('anon'),('authenticated'),('service_role'))
          as roles(role_name)
        order by role_name
      `);
      expect(grants.rows).toEqual([
        { role_name: 'anon', scan_execute: false, bank_execute: false, scan_read: false },
        { role_name: 'authenticated', scan_execute: false, bank_execute: false, scan_read: false },
        { role_name: 'public', scan_execute: false, bank_execute: false, scan_read: false },
        { role_name: 'service_role', scan_execute: false, bank_execute: false, scan_read: false },
      ]);
    });

    it('scans for new review notices within ten seconds without creating a false Bank final', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query(`update app.telegram_deposit_review_notice_scan_state
          set next_scan_at=clock_timestamp()+interval '10 seconds' where singleton`);
        await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
        const before = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(before.rows).toEqual([{ total: '0' }]);
        await client.query(`update app.telegram_deposit_review_notice_scan_state
          set next_scan_at=clock_timestamp()-interval '1 second' where singleton`);
        await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
        const after = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage,outcome_code
           from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(after.rows).toEqual([
          { notification_stage: 'review_notice', outcome_code: 'review_needed' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps the indexed Bank predicate and Owner list aligned with verified review eligibility', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const verifiedId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        const comparison = await client.query<{ indexed: boolean; original: boolean }>(
          `select app.telegram_cbe_bank_verified_hold_notice_eligible($1::uuid) as indexed,
            exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
              where eligible.bank_candidate_id=$1::uuid) as original`,
          [verifiedId],
        );
        expect(comparison.rows).toEqual([{ indexed: true, original: true }]);
        const listed = await client.query<{ payment_status: string; status_detail: string }>(
          `select payment_status,status_detail
           from app.list_owner_cbe_bank_submitted_payments($1::uuid,'pending',50,0)
           where candidate_id=$2::uuid`,
          [getOwnerAuthUserId(), verifiedId],
        );
        expect(listed.rows).toEqual([
          { payment_status: 'pending', status_detail: 'Owner review: verified payment' },
        ]);
        const unverifiedId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
          'source_unavailable',
          2,
          false,
        );
        const unverified = await client.query<{ indexed: boolean; original: boolean }>(
          `select app.telegram_cbe_bank_verified_hold_notice_eligible($1::uuid) as indexed,
            exists (select 1 from app.telegram_deposit_review_notice_eligible() eligible
              where eligible.bank_candidate_id=$1::uuid) as original`,
          [unverifiedId],
        );
        expect(unverified.rows).toEqual([{ indexed: false, original: false }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a verified 71-minute CBE Bank payment open and emits one review notice, not a false final', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const claimsBefore = await client.query<{ total: string }>(
          'select count(*)::text as total from app.deposit_payment_claims',
        );
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const claimed = await client.query<{ notification_outcome_code: string }>(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(claimed.rows).toMatchObject([{ notification_outcome_code: 'review_needed' }]);
        const deliveries = await client.query<{
          notification_stage: string;
          outcome_code: string;
          status: string;
        }>(
          `select notification_stage,outcome_code,status
           from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid order by notification_stage`,
          [candidateId],
        );
        expect(deliveries.rows).toEqual([
          { notification_stage: 'review_notice', outcome_code: 'review_needed', status: 'leased' },
        ]);
        const state = await client.query<{ claims: string; jobs: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
             (select count(*)::text from app.cbe_bank_settlement_lineages
               where candidate_id=$1::uuid) as jobs`,
          [candidateId],
        );
        expect(state.rows).toEqual([{ claims: claimsBefore.rows[0]!.total, jobs: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('corrects an already sent false Bank rejection while the verified stale payment is still open', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries
             (bank_candidate_id,notification_stage,private_chat_id,reference_masked,
              outcome_code,amount_minor,next_attempt_at,status,lease_token,
              telegram_message_id,sent_at,created_at,updated_at)
           select candidate.id,'final',identity.private_chat_id,candidate.reference_masked,
             'not_verified',null,clock_timestamp(),'sent',gen_random_uuid(),
             123,clock_timestamp(),clock_timestamp(),clock_timestamp()
           from app.cbe_bank_deposit_candidates candidate
           join app.telegram_identities identity
             on identity.customer_identity_id=candidate.origin_identity_id
           where candidate.id=$1::uuid`,
          [candidateId],
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const deliveries = await client.query<{
          notification_stage: string;
          outcome_code: string;
          status: string;
        }>(
          `select notification_stage,outcome_code,status
           from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid order by notification_stage`,
          [candidateId],
        );
        expect(deliveries.rows).toEqual([
          { notification_stage: 'final', outcome_code: 'not_verified', status: 'sent' },
          {
            notification_stage: 'review_correction',
            outcome_code: 'review_correction',
            status: 'pending',
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('cancels an unsent false Bank rejection and sends the review notice instead', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
        );
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries
             (bank_candidate_id,notification_stage,private_chat_id,reference_masked,
              outcome_code,amount_minor,next_attempt_at)
           select candidate.id,'final',identity.private_chat_id,candidate.reference_masked,
             'not_verified',null,clock_timestamp()
           from app.cbe_bank_deposit_candidates candidate
           join app.telegram_identities identity
             on identity.customer_identity_id=candidate.origin_identity_id
           where candidate.id=$1::uuid`,
          [candidateId],
        );
        await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
        const claimed = await client.query<{ notification_outcome_code: string }>(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(claimed.rows).toMatchObject([{ notification_outcome_code: 'review_needed' }]);
        const deliveries = await client.query<{
          notification_stage: string;
          status: string;
        }>(
          `select notification_stage,status
           from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid order by notification_stage`,
          [candidateId],
        );
        expect(deliveries.rows).toEqual([
          { notification_stage: 'final', status: 'unavailable' },
          { notification_stage: 'review_notice', status: 'leased' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it.each(['owner_pause', 'settlement_failed'] as const)(
      'notifies a verified fresh Bank payment held for %s without creating a credit',
      async (reason) => {
        const client = getClient();
        await client.query('begin');
        try {
          const candidateId = await verifiedStaleBankHold(
            client,
            getOwnerAdminId(),
            getOwnerAuthUserId(),
            reason,
            2,
          );
          await client.query('select app.materialize_telegram_deposit_review_notices()');
          const notices = await client.query<{ notification_stage: string; outcome_code: string }>(
            `select notification_stage,outcome_code
             from app.telegram_deposit_outcome_deliveries
             where bank_candidate_id=$1::uuid`,
            [candidateId],
          );
          expect(notices.rows).toEqual([
            { notification_stage: 'review_notice', outcome_code: 'review_needed' },
          ]);
          const lineages = await client.query<{ total: string }>(
            `select count(*)::text as total from app.cbe_bank_settlement_lineages
             where candidate_id=$1::uuid`,
            [candidateId],
          );
          expect(lineages.rows).toEqual([{ total: '0' }]);
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('notifies a verified payment to the previous CBE Bank receiver without crediting it', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
          'old_receiver',
          2,
        );
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='cbe_bank'`);
        await client.query(
          `select * from app.rotate_owner_cbe_bank_receiver(
            $1::uuid,$2::uuid,'Replacement Bank Receiver',$3::text,$4::text,
            '***9876','account_rotation')`,
          [
            getOwnerAuthUserId(),
            randomUUID(),
            `receiver-v1.cbe_bank.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(18)}`,
            digest(),
          ],
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const state = await client.query<{
          receiver_status: string;
          notification_stage: string;
          outcome_code: string;
          lineages: string;
        }>(
          `select receiver.status as receiver_status,delivery.notification_stage,
             delivery.outcome_code,
             (select count(*)::text from app.cbe_bank_settlement_lineages lineage
               where lineage.candidate_id=candidate.id) as lineages
           from app.cbe_bank_deposit_candidates candidate
           join app.receiver_accounts receiver on receiver.id=candidate.receiver_account_id
           join app.telegram_deposit_outcome_deliveries delivery
             on delivery.bank_candidate_id=candidate.id
           where candidate.id=$1::uuid`,
          [candidateId],
        );
        expect(state.rows).toEqual([
          {
            receiver_status: 'inactive',
            notification_stage: 'review_notice',
            outcome_code: 'review_needed',
            lineages: '0',
          },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('does not notify an unverified Bank source-unavailable hold', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const candidateId = await verifiedStaleBankHold(
          client,
          getOwnerAdminId(),
          getOwnerAuthUserId(),
          'source_unavailable',
          2,
          false,
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const notices = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where bank_candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notices.rows).toEqual([{ total: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it.each(['telebirr', 'cbe_birr'] as const)(
      'notifies one signed %s payment older than one hour, then suppresses an unsent notice after Owner rejection',
      async (provider) => {
        const client = getClient();
        await client.query('begin');
        try {
          await client.query(`update app.receiver_sms_route_control set enabled=true,
            cutover_at=clock_timestamp()-interval '1 day' where singleton`);
          if (provider === 'cbe_birr') {
            await client.query(`update app.feature_switches set mode='live'
              where feature_key='cbe_birr_authoritative_verification'`);
          }
          if (provider === 'cbe_birr') {
            await client.query(
              `insert into app.receiver_accounts (
                provider_id,version,account_holder_name,account_reference_ciphertext,
                account_reference_masked,account_reference_fingerprint,
                protection_profile_version,encryption_key_version,fingerprint_key_version,
                rotation_request_id,rotation_reason)
              select provider.id,coalesce((select max(receiver.version)+1
                from app.receiver_accounts receiver where receiver.provider_id=provider.id),1),
                'Synthetic CBE Birr Receiver',$1::text,'***7002',$2::text,
                1,1,1,$3::uuid,'initial_configuration'
              from app.payment_providers provider where provider.code='cbe_birr'
                and not exists (select 1 from app.receiver_accounts receiver
                  where receiver.provider_id=provider.id and receiver.status='active'
                    and receiver.retired_at is null)`,
              [
                `receiver-v1.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
                digest(),
                randomUUID(),
              ],
            );
            await client.query(`alter table app.receiver_accounts
              disable trigger receiver_accounts_immutable_revision`);
            await client.query(`update app.receiver_accounts receiver
              set active_from=clock_timestamp()-interval '1 day'
              from app.payment_providers provider
              where provider.id=receiver.provider_id and provider.code='cbe_birr'
                and receiver.status='active' and receiver.retired_at is null`);
            await client.query(`alter table app.receiver_accounts
              enable trigger receiver_accounts_immutable_revision`);
          }
          const fingerprint = digest();
          const candidateId = await fixtureCandidate(
            client,
            fingerprint,
            new Date().toISOString(),
            provider,
          );
          await fixturePaymentEvent(
            client,
            fingerprint,
            new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
            provider,
          );
          await client.query('select app.materialize_telegram_deposit_review_notices()');
          await client.query('select app.materialize_telegram_deposit_review_notices()');
          const before = await client.query<{
            notification_stage: string;
            outcome_code: string;
          }>(
            `select notification_stage,outcome_code
             from app.telegram_deposit_outcome_deliveries
             where candidate_id=$1::uuid and notification_stage='review_notice'`,
            [candidateId],
          );
          expect(before.rows).toEqual([
            { notification_stage: 'review_notice', outcome_code: 'review_needed' },
          ]);
          const match = await client.query<{ payment_event_id: string }>(
            `select payment_event_id from app.receiver_sms_payment_matches
             where candidate_id=$1::uuid and disposition='older_review'`,
            [candidateId],
          );
          expect(match.rows).toHaveLength(1);
          await client.query(
            `insert into app.receiver_sms_owner_decisions
               (candidate_id,payment_event_id,decision,actor_admin_id)
             values ($1::uuid,$2::uuid,'rejected',$3::uuid)`,
            [candidateId, match.rows[0]!.payment_event_id, getOwnerAdminId()],
          );
          await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
          const after = await client.query<{ status: string }>(
            `select status from app.telegram_deposit_outcome_deliveries
             where candidate_id=$1::uuid and notification_stage='review_notice'`,
            [candidateId],
          );
          expect(after.rows).toEqual([{ status: 'unavailable' }]);
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('waits for a fenced uncertain credit to enter durable Owner review before notifying', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`update app.receiver_sms_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '1 day' where singleton`);
        const fingerprint = digest();
        const candidateId = await fixtureCandidate(client, fingerprint, new Date().toISOString());
        await client.query(
          `update app.inbound_events inbound set processed_at=candidate.submitted_at
           from app.receiver_sms_deposit_candidates candidate
           where inbound.id=candidate.origin_inbound_event_id and candidate.id=$1::uuid`,
          [candidateId],
        );
        await fixturePaymentEvent(client, fingerprint, new Date().toISOString(), 'telebirr', 2500);
        const settled = await client.query<{ outcome: string }>(
          'select app.settle_next_receiver_sms_match() as outcome',
        );
        expect(settled.rows).toEqual([{ outcome: 'queued' }]);
        await client.query('select * from app.finalize_receiver_sms_match($1::uuid)', [
          candidateId,
        ]);
        const workerId = randomUUID();
        await client.query(`alter table app.deposit_jobs
          disable trigger deposit_jobs_require_owner_approved_telebirr_execution`);
        const lease = await client.query<{ execution_attempt_id: string; lease_token: string }>(
          'select * from app.lease_next_deposit_execution($1::uuid,300)',
          [workerId],
        );
        await client.query(`alter table app.deposit_jobs
          enable trigger deposit_jobs_require_owner_approved_telebirr_execution`);
        expect(lease.rows).toHaveLength(1);
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        let notices = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notices.rows).toEqual([{ total: '0' }]);
        const attemptId = lease.rows[0]!.execution_attempt_id;
        await client.query(
          'select * from app.fence_deposit_execution_final_action($1::uuid,$2::uuid)',
          [attemptId, lease.rows[0]!.lease_token],
        );
        const routed = await client.query<{ outcome: string }>(
          `select app.route_routine_deposit_uncertainty_to_review(
             $1::uuid,$2::uuid,'execution_uncertain') as outcome`,
          [attemptId, workerId],
        );
        expect(routed.rows).toEqual([{ outcome: 'owner_review' }]);
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        notices = await client.query<{ total: string }>(
          `select count(*)::text as total from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notices.rows).toEqual([{ total: '1' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('notifies a claimed payment paused before any KemerBet action, with no execution attempt', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await persistentPolicyFixture(client, getOwnerAuthUserId());
        await client.query(`update app.feature_switches set mode='live'
          where feature_key in ('payment_verification','deposit_execution')`);
        await client.query(`update app.receiver_sms_route_control set enabled=true,
          cutover_at=clock_timestamp()-interval '1 day' where singleton`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='telebirr'`);
        const fingerprint = digest();
        const candidateId = await fixtureCandidate(client, fingerprint, new Date().toISOString());
        await client.query(
          `update app.inbound_events inbound set processed_at=candidate.submitted_at
           from app.receiver_sms_deposit_candidates candidate
           where inbound.id=candidate.origin_inbound_event_id and candidate.id=$1::uuid`,
          [candidateId],
        );
        await fixturePaymentEvent(client, fingerprint, new Date().toISOString(), 'telebirr', 2500);
        expect(
          (
            await client.query<{ outcome: string }>(
              'select app.settle_next_receiver_sms_match() as outcome',
            )
          ).rows,
        ).toEqual([{ outcome: 'queued' }]);
        await client.query('select * from app.finalize_receiver_sms_match($1::uuid)', [
          candidateId,
        ]);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=false where provider_code='telebirr'`);
        const state = await client.query<{
          intent_status: string;
          job_status: string;
          reason_code: string;
          claims: string;
          attempts: string;
        }>(
          `select intent.status::text as intent_status,job.status::text as job_status,
            review.reason_code,
            (select count(*)::text from app.deposit_payment_claims claim
              where claim.deposit_intent_id=intent.id) as claims,
            (select count(*)::text from app.deposit_execution_attempts attempt
              where attempt.deposit_intent_id=intent.id) as attempts
           from app.receiver_sms_intent_openings opening
           join app.deposit_intents intent on intent.id=opening.deposit_intent_id
           join app.deposit_jobs job on job.deposit_intent_id=intent.id
           join app.deposit_review_cases review on review.deposit_intent_id=intent.id
           where opening.candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(state.rows).toEqual([
          {
            intent_status: 'execution_review',
            job_status: 'cancelled',
            reason_code: 'owner_pause_before_action',
            claims: '1',
            attempts: '0',
          },
        ]);
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const notices = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage,outcome_code
           from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notices.rows).toEqual([
          { notification_stage: 'review_notice', outcome_code: 'review_needed' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });

    it('notifies a fresh signed wallet match held for Owner review without a credit claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query(
          `update app.receiver_sms_route_control set enabled=false where singleton`,
        );
        const fingerprint = digest();
        const candidateId = await fixtureCandidate(client, fingerprint, new Date().toISOString());
        const eventId = await fixturePaymentEvent(client, fingerprint, new Date().toISOString());
        const existing = await client.query<{ total: string }>(
          `select count(*)::text as total from app.receiver_sms_payment_matches
           where candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(existing.rows).toEqual([{ total: '0' }]);
        await client.query(
          `insert into app.receiver_sms_payment_matches
             (candidate_id,payment_event_id,disposition)
           values ($1::uuid,$2::uuid,'held_review')`,
          [candidateId, eventId],
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const notice = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage,outcome_code
           from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='review_notice'`,
          [candidateId],
        );
        expect(notice.rows).toEqual([
          { notification_stage: 'review_notice', outcome_code: 'review_needed' },
        ]);
        const claims = await client.query<{ total: string }>(
          `select count(*)::text as total from app.receiver_sms_settlement_lineages
           where candidate_id=$1::uuid`,
          [candidateId],
        );
        expect(claims.rows).toEqual([{ total: '0' }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps an old signed TeleBirr observation open at 70 minutes and corrects a sent false final', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const receiver = await fixtureTelebirrReceiver(
          client,
          new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        );
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const playerId = await fixtureEligiblePlayer(client, actor.customerId);
        const inboundId = await fixtureInboundEvent(client, actor.identityId);
        const fingerprint = digest();
        const candidate = await client.query<{ id: string; submitted_at: Date }>(
          `insert into app.routine_telebirr_untrusted_proof_requests (
            submitting_customer_id,origin_identity_id,origin_channel,
            origin_request_key,semantic_input_hmac,platform_id,player_account_id,
            player_deposit_eligibility_decision_id,payment_provider_id,provider_code,
            candidate_reference_ciphertext,candidate_reference_fingerprint,
            candidate_reference_masked,reference_encryption_key_version,
            reference_profile_version,receiver_account_id,receiver_account_version,
            intake_mode,submitted_at)
          select $1::uuid,$2::uuid,'telegram',$3::uuid,$4::text,
            player.platform_id,player.id,eligibility.id,provider.id,'telebirr',
            $6::text,$7::text,'***ABCD',2,2,$8::uuid,$9::integer,
            'paid',clock_timestamp()-interval '71 minutes'
          from app.customer_platform_players player
          join app.player_deposit_eligibility_decisions eligibility
            on eligibility.player_account_id=player.id
          join app.payment_providers provider on provider.code='telebirr'
          where player.player_id=$5::text returning id,submitted_at`,
          [
            actor.customerId,
            actor.identityId,
            inboundId,
            `hmac-sha256-v1:${digest()}`,
            playerId,
            `v2.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
            fingerprint,
            receiver.id,
            receiver.version,
          ],
        );
        expect(candidate.rows).toHaveLength(1);
        const candidateId = candidate.rows[0]!.id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const challengeId = randomUUID();
        const documentDigest = `sha256:${digest()}`;
        const bodyDigest = `sha256:${digest()}`;
        const challenge = await client.query<{ challenge_id: string }>(
          `insert into app.routine_telebirr_lookup_challenges (
            challenge_id,candidate_id,receiver_account_id,receiver_account_version,
            candidate_reference_fingerprint,candidate_submitted_at,device_id,
            device_key_id,device_public_key_spki_sha256,challenge_digest,
            device_enrollment_id,assignment_signer_id,receiver_profile_digest,
            expected_receiver_name_digest,
            issuance_mode,issued_at,expires_at)
          select $1::uuid,candidate.id,candidate.receiver_account_id,
            candidate.receiver_account_version,candidate.candidate_reference_fingerprint,
            candidate.submitted_at,$3::text,$4::text,$5::text,$6::text,
            $7::uuid,$8::uuid,$9::text,$10::text,'paid',
            clock_timestamp()-interval '1 minute',clock_timestamp()+interval '3 minutes'
          from app.routine_telebirr_untrusted_proof_requests candidate
          where candidate.id=$2::uuid
          returning challenge_id`,
          [
            challengeId,
            candidateId,
            trust.deviceId,
            trust.deviceKeyId,
            trust.deviceKeyDigest,
            `sha256:${digest()}`,
            trust.enrollmentId,
            trust.signerId,
            trust.receiverProfileDigest,
            trust.expectedReceiverNameDigest,
          ],
        );
        expect(challenge.rows).toHaveLength(1);
        const signedObservation = {
          contractVersion: 2,
          providerCode: 'telebirr',
          protocolMode: 'routine_signed_observation_v2',
          transcriptVersion: 'telebirr-routine-observation-transcript-v2',
          bodyDigest,
          signature: 'A'.repeat(86),
          body: {
            contractVersion: 2,
            protocolMode: 'routine_signed_observation_v2',
            challengeId,
            candidateId,
            referenceFingerprint: fingerprint,
            sourceDocumentDigest: documentDigest,
            facts: { amountMinor: 2500, sourceOriginAttestation: 'official_tls_origin' },
          },
        };
        await client.query(
          `insert into app.routine_telebirr_old_payment_observations (
            challenge_id,candidate_id,payment_provider_id,reference_fingerprint,
            source_document_digest,assignment_body_digest,observation_body_digest,
            observation_signature_digest,replay_identity,signed_observation,
            observed_at,occurred_at,amount_minor)
          select $1::uuid,$2::uuid,provider.id,$3::text,$4::text,$5::text,
            $6::text,$7::text,$8::text,$9::jsonb,
            clock_timestamp(),clock_timestamp()-interval '133 minutes',2500
          from app.payment_providers provider where provider.code='telebirr'`,
          [
            challengeId,
            candidateId,
            fingerprint,
            documentDigest,
            `sha256:${digest()}`,
            bodyDigest,
            `sha256:${digest()}`,
            `sha256:${digest()}`,
            JSON.stringify(signedObservation),
          ],
        );
        await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
        const before = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage,outcome_code
           from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='final'`,
          [candidateId],
        );
        expect(before.rows).toEqual([]);
        await client.query(
          `insert into app.telegram_deposit_outcome_deliveries
             (candidate_id,notification_stage,private_chat_id,reference_masked,
              outcome_code,amount_minor,next_attempt_at,status,lease_token,
              telegram_message_id,sent_at,created_at,updated_at)
           select candidate.id,'final',identity.private_chat_id,
             candidate.candidate_reference_masked,'not_verified',null,
             clock_timestamp(),'sent',gen_random_uuid(),123,
             clock_timestamp(),clock_timestamp(),clock_timestamp()
           from app.routine_telebirr_untrusted_proof_requests candidate
           join app.telegram_identities identity
             on identity.customer_identity_id=candidate.origin_identity_id
           where candidate.id=$1::uuid`,
          [candidateId],
        );
        await client.query('select app.materialize_telegram_deposit_review_notices()');
        const correction = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage,outcome_code
           from app.telegram_deposit_outcome_deliveries
           where candidate_id=$1::uuid and notification_stage='review_correction'`,
          [candidateId],
        );
        expect(correction.rows).toEqual([
          { notification_stage: 'review_correction', outcome_code: 'review_correction' },
        ]);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
