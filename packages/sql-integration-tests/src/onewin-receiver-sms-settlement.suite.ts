import { createHash, randomUUID } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import {
  createPilotPrerequisites,
  ensureTelebirrBoundary,
} from './private-live-money-pilot.suite.js';
import { fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';

let eventNumber = 89919140000;

function fingerprint(): string {
  return createHash('sha256').update(randomUUID()).digest('hex');
}

async function one<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T> {
  const rows = (await client.query<T>(sql, [...values])).rows;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function inbound(client: Client, telegramUserId: string): Promise<string> {
  eventNumber += 1;
  const result = await one<{ inbound_event_id: string }>(
    client,
    `select inbound_event_id from app.record_public_telegram_action_inbound_event(
       $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
    [String(eventNumber), telegramUserId, `hmac-sha256-v1:${fingerprint()}`],
  );
  return result.inbound_event_id;
}

export async function stubPostCutoverPauseHistory(client: Client): Promise<void> {
  // The post-cutover disposable catalog intentionally omits the historical
  // Owner pause migration. This stub applies only inside a rolled-back test.
  await client.query(`create or replace function app.owner_payment_has_pause_history(
    text,timestamptz,timestamptz) returns boolean language sql stable as $$
      select false
    $$`);
}

export async function walletFixture(
  client: Client,
  ageMinutes: number,
  existingFingerprint?: string,
  beforeProofEvent?: (context: {
    client: Client;
    priorEvent: string;
    sessionId: string;
    telegramUserId: string;
  }) => Promise<void>,
  providerCode: 'telebirr' | 'cbe_birr' = 'cbe_birr',
) {
  const prerequisite = await createPilotPrerequisites(client);
  const boundary =
    providerCode === 'telebirr' ? await ensureTelebirrBoundary(client) : prerequisite;
  // These changes live only inside the rolled-back disposable test transaction.
  await client.query(
    'alter table app.onewin_route_control drop constraint if exists onewin_route_control_preparation_only',
  );
  await client.query(
    'alter table app.onewin_payment_source_controls drop constraint if exists onewin_payment_source_controls_ready_check',
  );
  // The real Owner switch records current time. This rolled-back fixture
  // models an already-On route before the synthetic payment was made.
  await client.query(`alter table app.onewin_route_control
    disable trigger onewin_route_control_records_changes`);
  await client.query(
    `insert into app.onewin_route_control_history(enabled,changed_at)
       values(true,clock_timestamp()-interval '15 minutes')`,
  );
  await client.query(
    `update app.onewin_route_control set enabled=true,
       cutover_at=clock_timestamp()-interval '15 minutes' where singleton`,
  );
  await client.query(
    `update app.onewin_payment_source_controls set ready=true
       where provider_code=$1::text`,
    [providerCode],
  );
  await client.query(
    `update app.owner_provider_deposit_controls
    set enabled=true,receiver_rotation_pending=false where provider_code=$1::text`,
    [providerCode],
  );
  await client.query(`update app.owner_deposit_availability
    set enabled=true where singleton`);
  await client.query(
    'alter table app.onewin_payment_sessions disable trigger onewin_payment_session_guard',
  );

  const telegramUserId = String(89919141000 + (eventNumber % 50000));
  const beginEvent = await inbound(client, telegramUserId);
  const firstEvent = await inbound(client, telegramUserId);
  const confirmEvent = await inbound(client, telegramUserId);
  await one(client, 'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)', [
    beginEvent,
  ]);
  const digest = `hmac-sha256-v1:${fingerprint()}`;
  await one(
    client,
    'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
    [firstEvent, '234567890', digest],
  );
  const confirmed = await one<{ selection_id: string }>(
    client,
    'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
    [confirmEvent, '234567890', digest],
  );
  const session = await one<{ id: string }>(
    client,
    `
    with opened as (select clock_timestamp()-interval '10 minutes' as at)
    insert into app.onewin_payment_sessions(
      customer_id,customer_identity_id,selection_id,payment_provider_id,
      receiver_account_id,receiver_account_version,receiver_reference_ciphertext,
      receiver_reference_fingerprint,receiver_holder_name_snapshot,
      receiver_masked_snapshot,receiver_instructions_snapshot,amount_policy_id,
      amount_policy_version,freshness_window_seconds,opened_at,payment_deadline_at
    ) select selection.customer_id,selection.customer_identity_id,selection.id,
      $2::uuid,$3::uuid,$4::integer,$6::text,
      $5::text,'Synthetic Receiver','***9001','{}'::jsonb,
      policy.id,policy.version,policy.freshness_window_seconds,
      opened.at,opened.at+interval '1 hour'
    from app.onewin_confirmed_user_ids selection
    cross join app.onewin_deposit_amount_policies policy
    cross join opened where selection.id=$1::uuid and policy.version=1
    returning id`,
    [
      confirmed.selection_id,
      boundary.paymentProviderId,
      boundary.receiverAccountId,
      boundary.receiverAccountVersion,
      fingerprint(),
      `receiver-v1.${providerCode}.fixture`,
    ],
  );

  if (beforeProofEvent) {
    const priorEvent = await inbound(client, telegramUserId);
    await beforeProofEvent({ client, priorEvent, sessionId: session.id, telegramUserId });
  }
  const proofEvent = await inbound(client, telegramUserId);
  if (ageMinutes > 0) {
    await client.query(
      `update app.inbound_events
      set received_at=clock_timestamp()-make_interval(mins=>$2::integer)
      where id=$1::uuid`,
      [proofEvent, ageMinutes],
    );
  }
  await one(
    client,
    `select * from app.bind_telegram_onewin_proof_event(
      $1::uuid,$2::uuid,$3::text,'text')`,
    [proofEvent, session.id, providerCode],
  );
  const paymentFingerprint = existingFingerprint ?? fingerprint();
  const proofCiphertext = `v2.${providerCode}.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(22)}`;
  const candidateArgs = [
    proofEvent,
    session.id,
    providerCode,
    proofCiphertext,
    paymentFingerprint,
    '***AB12',
    2,
    2,
    digest,
  ];
  const candidateSql = `select * from app.capture_telegram_onewin_payment_candidate(
    $1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,
    $7::smallint,$8::smallint,$9::text)`;
  const candidate = await one<{
    candidate_id: string;
    proof_status: string;
    request_replayed: boolean;
  }>(client, candidateSql, candidateArgs);
  return {
    candidate,
    candidateArgs,
    candidateSql,
    paymentFingerprint,
    proofCiphertext,
    session,
    telegramUserId,
    digest,
    prerequisite,
  };
}

export function registerOneWinReceiverSmsSettlementSqlTests(getClient: () => Client): void {
  describe('1win signed receiver SMS settlement and source notice', () => {
    it('is dormant by default and has no public execution or source-table read grant', async () => {
      const client = getClient();
      const access = await one<{
        result: string;
        public_execute: boolean;
        api_base_read: boolean;
      }>(
        client,
        `select app.settle_next_onewin_receiver_sms_match() as result,
        has_function_privilege('anon','app.settle_next_onewin_receiver_sms_match()',
          'EXECUTE') as public_execute,
        has_table_privilege('fetanagent_player_actions_runtime',
          'app.receiver_sms_payment_events','SELECT') as api_base_read`,
      );
      expect(access).toEqual({ result: 'disabled', public_execute: false, api_base_read: false });
      const walletOrderIndex = await one<{ index_definition: string }>(
        client,
        `
        select pg_catalog.pg_get_indexdef(indexrelid) as index_definition
          from pg_catalog.pg_index
          where indexrelid='app.onewin_wallet_candidate_settlement_order_idx'::regclass`,
      );
      expect(walletOrderIndex.index_definition).toContain('(submitted_at, id)');
      expect(walletOrderIndex.index_definition).toContain("'telebirr'");
      expect(walletOrderIndex.index_definition).toContain("'cbe_birr'");
    });

    it('holds absent SMS without a claim, dedupes Support, then routes a late exact SMS to paid review', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 7);
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        const held = await one<{ result: string }>(
          client,
          'select app.settle_next_onewin_receiver_sms_match() as result',
        );
        expect(held.result).toBe('held_review');
        const hold = await one<{ reason_code: string }>(
          client,
          `select reason_code from app.onewin_receiver_sms_source_holds
            where candidate_id=$1::uuid`,
          [fixture.candidate.candidate_id],
        );
        expect(hold.reason_code).toBe('no_receiver_sms_after_5m');
        const stillUnclaimed = await one<typeof before>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(stillUnclaimed).toEqual(before);
        expect(
          (
            await one<{ visible: string }>(
              client,
              'select app.onewin_payment_candidate_visible_status($1::uuid) as visible',
              [fixture.candidate.candidate_id],
            )
          ).visible,
        ).toBe('source_unavailable');
        const repeated = await one<{
          candidate_id: string;
          proof_status: string;
          request_replayed: boolean;
        }>(client, fixture.candidateSql, fixture.candidateArgs);
        expect(repeated).toMatchObject({
          candidate_id: fixture.candidate.candidate_id,
          proof_status: 'source_unavailable',
          request_replayed: true,
        });
        const secondProofEvent = await inbound(client, fixture.telegramUserId);
        await one(
          client,
          `select * from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','text')`,
          [secondProofEvent, fixture.session.id],
        );
        const repeatedNewEvent = await one<typeof repeated>(client, fixture.candidateSql, [
          secondProofEvent,
          ...fixture.candidateArgs.slice(1, 8),
          `hmac-sha256-v1:${fingerprint()}`,
        ]);
        expect(repeatedNewEvent).toMatchObject({
          candidate_id: fixture.candidate.candidate_id,
          proof_status: 'source_unavailable',
          request_replayed: false,
        });
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_payment_proof_candidates
             where payment_session_id=$1::uuid`,
              [fixture.session.id],
            )
          ).n,
        ).toBe('1');

        const notice = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
          show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_sms_source_unavailable()');
        expect(notice).toMatchObject({
          outcome_code: 'sms_source_unavailable',
          show_support_button: true,
        });
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_telegram_outcome_deliveries
            where candidate_id=$1::uuid and outcome_code='sms_source_unavailable'`,
              [fixture.candidate.candidate_id],
            )
          ).n,
        ).toBe('1');

        await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          new Date(Date.now() - 4 * 60_000).toISOString(),
          'cbe_birr',
          12500,
        );
        // The source hold is durable. A later signed payment cannot silently
        // become a routine credit even though the same candidate is reused.
        const later = await one<{ result: string }>(
          client,
          'select app.settle_next_onewin_receiver_sms_match() as result',
        );
        expect(later.result).toBe('held_review');
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_owner_review_cases
             where candidate_id=$1::uuid`,
              [fixture.candidate.candidate_id],
            )
          ).n,
        ).toBe('1');
        await client.query('select * from app.claim_telegram_onewin_sms_source_unavailable()');
        expect(
          (
            await one<{ status: string }>(
              client,
              `select status from app.onewin_telegram_outcome_deliveries
             where id=$1::uuid`,
              [notice.notification_id],
            )
          ).status,
        ).toBe('cancelled');
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_receiver_sms_settlement_results
             where candidate_id=$1::uuid and outcome='held_review'`,
              [fixture.candidate.candidate_id],
            )
          ).n,
        ).toBe('1');
        expect(
          (await one<{ n: string }>(client, `select count(*)::text as n from app.deposit_jobs`, []))
            .n,
        ).toBe(before.jobs);
      } finally {
        await client.query('rollback');
      }
    });

    it('uses the shared one-use claim for an ordinary in-range SMS without a KemerBet job', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        // The disposable bootstrap has no live receiving-phone readiness;
        // set only this bound test proof to the already-admitted On state.
        await client.query(`alter table app.onewin_payment_proof_event_bindings
          disable trigger onewin_payment_proof_bindings_immutable`);
        await client.query(
          `update app.onewin_payment_proof_event_bindings
          set submission_review_required=false,late_review_required=false
          where origin_inbound_event_id=$1::uuid`,
          [fixture.candidateArgs[0]],
        );
        await client.query(`alter table app.onewin_deposit_amount_policies
          disable trigger onewin_deposit_amount_policies_no_mutation`);
        await client.query(`update app.onewin_deposit_amount_policies
          set status='retired' where version=2 and status='active'`);
        await client.query(`update app.onewin_deposit_amount_policies
          set status='active' where version=1`);
        await stubPostCutoverPauseHistory(client);
        await client.query(`update app.feature_switches
          set mode='live' where feature_key='payment_verification'`);
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          new Date(Date.now() - 20_000).toISOString(),
          'cbe_birr',
          12500,
        );
        const routed = await one<{ result: string }>(
          client,
          'select app.settle_next_onewin_receiver_sms_match() as result',
        );
        expect(routed.result).toBe('settled');
        const state = await one<{
          claims: string;
          targets: string;
          lineages: string;
          jobs: string;
        }>(
          client,
          `select
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.onewin_credit_targets) as targets,
          (select count(*)::text from app.onewin_verified_payment_lineages) as lineages,
          (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(Number(state.claims)).toBe(Number(before.claims) + 1);
        expect(state.targets).toBe('1');
        expect(state.lineages).toBe('1');
        expect(state.jobs).toBe(before.jobs);
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('empty');

        // Rehearse the exact one-shot credit boundary without a network call.
        // The attempt guard and all final-action correspondence stay enabled.
        await client.query(`alter table app.onewin_credit_transport_control
          drop constraint if exists onewin_credit_transport_preparation_only`);
        await client.query(`update app.onewin_credit_transport_control
          set enabled=true,profile_ready=true where singleton`);
        const work = await one<{
          payment_claim_id: string;
          attempt_id: string;
          lease_token: string;
          user_id: string;
          amount_minor: string;
          final_action_fenced: boolean;
        }>(client, 'select * from app.claim_next_onewin_credit_work($1::text)', [randomUUID()]);
        expect(work.final_action_fenced).toBe(false);
        expect(work.amount_minor).toBe('12500');
        const fenced = await one<typeof work>(
          client,
          'select * from app.fence_onewin_credit_attempt($1::uuid,$2::uuid)',
          [work.attempt_id, work.lease_token],
        );
        expect(fenced).toMatchObject({
          payment_claim_id: work.payment_claim_id,
          attempt_id: work.attempt_id,
          final_action_fenced: true,
        });
        const recorded = await one<{ result: string }>(
          client,
          `
          select app.record_onewin_credit_result(
            $1::uuid,$2::uuid,'confirmed',201,101::bigint,202::bigint,
            $3::text,$4::bigint,null,null,$5::text,null) as result`,
          [work.attempt_id, work.lease_token, work.user_id, work.amount_minor, fingerprint()],
        );
        expect(recorded.result).toBe('confirmed');
        const creditedNotice = await one<{
          outcome_code: string;
          amount_minor: string;
          show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(creditedNotice).toMatchObject({
          outcome_code: 'credited',
          amount_minor: '12500',
          show_support_button: false,
        });
        expect(
          (
            await one<{ n: string }>(
              client,
              `
          select count(*)::text as n from app.deposit_payment_claims
          where id=$1::uuid`,
              [work.payment_claim_id],
            )
          ).n,
        ).toBe('1');
        expect(
          (await one<{ n: string }>(client, `select count(*)::text as n from app.deposit_jobs`)).n,
        ).toBe(before.jobs);
      } finally {
        await client.query('rollback');
      }
    });

    it('reserves an authoritative under-100 ETB payment for Owner review without credit', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        await stubPostCutoverPauseHistory(client);
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          new Date(Date.now() - 20_000).toISOString(),
          'cbe_birr',
          9900,
        );
        const routed = await one<{ result: string }>(
          client,
          'select app.settle_next_onewin_receiver_sms_match() as result',
        );
        expect(routed.result).toBe('held_review');
        const state = await one<{
          reason_code: string;
          reservation_count: string;
          claims: string;
          jobs: string;
        }>(
          client,
          `select review.reason_code,
          (select count(*)::text from app.onewin_paid_review_evidence_reservations r
            where r.review_case_id=review.id) as reservation_count,
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_jobs) as jobs
          from app.onewin_owner_review_cases review
          where review.candidate_id=$1::uuid`,
          [fixture.candidate.candidate_id],
        );
        expect(state).toEqual({
          reason_code: 'amount_out_of_range',
          reservation_count: '1',
          claims: before.claims,
          jobs: before.jobs,
        });
      } finally {
        await client.query('rollback');
      }
    });

    it('drains an already-bound signed SMS to paid review after route Off and never credits on resume', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        await client.query(`alter table app.onewin_route_control
          enable trigger onewin_route_control_records_changes`);
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        const paymentAt = await one<{ at: Date }>(client, 'select clock_timestamp() as at');
        await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          paymentAt.at.toISOString(),
          'cbe_birr',
          12500,
        );
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        const review = await one<{ reason_code: string; reservations: string }>(
          client,
          `
          select review.reason_code,
            (select count(*)::text from app.onewin_paid_review_evidence_reservations r
              where r.review_case_id=review.id) as reservations
          from app.onewin_owner_review_cases review
          where review.candidate_id=$1::uuid`,
          [fixture.candidate.candidate_id],
        );
        expect(review).toEqual({ reason_code: 'platform_off_at_payment', reservations: '1' });
        await client.query(`update app.onewin_route_control
          set enabled=true,cutover_at=clock_timestamp() where singleton`);
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('empty');
        const after = await one<typeof before>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(after).toEqual(before);
      } finally {
        await client.query('rollback');
      }
    });

    it('gives a capture-time duplicate one durable Support notice without a second paid case', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const first = await walletFixture(client, 0);
        await fixturePaymentEvent(
          client,
          first.paymentFingerprint,
          new Date(Date.now() - 20_000).toISOString(),
          'cbe_birr',
          9900,
        );
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        const second = await walletFixture(client, 0, first.paymentFingerprint);
        expect(second.candidate.proof_status).toBe('duplicate_review');
        expect(second.candidate.request_replayed).toBe(false);
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        const terminal = await one<{ outcome: string }>(
          client,
          `select outcome from app.onewin_receiver_sms_settlement_results
             where candidate_id=$1::uuid`,
          [second.candidate.candidate_id],
        );
        expect(terminal.outcome).toBe('duplicate');
        expect(
          (
            await one<{ visible: string }>(
              client,
              `select app.onewin_payment_candidate_visible_status($1::uuid) as visible`,
              [second.candidate.candidate_id],
            )
          ).visible,
        ).toBe('duplicate_payment');
        const repeated = await one<{
          candidate_id: string;
          proof_status: string;
          request_replayed: boolean;
        }>(client, second.candidateSql, second.candidateArgs);
        expect(repeated).toMatchObject({
          candidate_id: second.candidate.candidate_id,
          proof_status: 'duplicate_payment',
          request_replayed: true,
        });
        for (let replayIndex = 0; replayIndex < 3; replayIndex += 1) {
          const replayEvent = await inbound(client, second.telegramUserId);
          await one(
            client,
            `select * from app.bind_telegram_onewin_proof_event(
              $1::uuid,$2::uuid,'cbe_birr','text')`,
            [replayEvent, second.session.id],
          );
          const replay = await one<typeof repeated>(client, second.candidateSql, [
            replayEvent,
            ...second.candidateArgs.slice(1, 8),
            `hmac-sha256-v1:${fingerprint()}`,
          ]);
          expect(replay).toMatchObject({
            candidate_id: second.candidate.candidate_id,
            proof_status: 'duplicate_payment',
            request_replayed: true,
          });
        }
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_payment_proof_candidates
             where payment_session_id=$1::uuid`,
              [second.session.id],
            )
          ).n,
        ).toBe('1');
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_owner_review_cases
             where candidate_id=$1::uuid`,
              [second.candidate.candidate_id],
            )
          ).n,
        ).toBe('0');
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_telegram_outcome_deliveries
             where candidate_id=$1::uuid and outcome_code='duplicate_payment'`,
              [second.candidate.candidate_id],
            )
          ).n,
        ).toBe('1');
        expect(
          (
            await one<{ terminal: boolean }>(
              client,
              `select app.onewin_unverified_session_terminal_for_stop(
            $1::uuid) as terminal`,
              [second.session.id],
            )
          ).terminal,
        ).toBe(false);
        const firstNotice = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        if (firstNotice.outcome_code === 'review_needed') {
          await one<{ completed: boolean }>(
            client,
            `select app.complete_telegram_onewin_outcome(
              $1::uuid,$2::uuid,'sent',176::bigint) as completed`,
            [firstNotice.notification_id, firstNotice.lease_token],
          );
        }
        const support =
          firstNotice.outcome_code === 'duplicate_payment'
            ? firstNotice
            : await one<typeof firstNotice>(
                client,
                'select * from app.claim_telegram_onewin_outcome()',
              );
        expect(support.outcome_code).toBe('duplicate_payment');
        await one<{ completed: boolean }>(
          client,
          `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',177::bigint) as completed`,
          [support.notification_id, support.lease_token],
        );
        expect(
          (
            await one<{ terminal: boolean }>(
              client,
              `select app.onewin_unverified_session_terminal_for_stop(
            $1::uuid) as terminal`,
              [second.session.id],
            )
          ).terminal,
        ).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });

    it('queues one Support notice if KemerBet claims a clean candidate after capture', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 7);
        expect(fixture.candidate.proof_status).toBe('review_pending');
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        const staleNotice = await one<{ notification_id: string }>(
          client,
          'select * from app.claim_telegram_onewin_sms_source_unavailable()',
        );
        const paymentEventId = await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          new Date(Date.now() - 4 * 60_000).toISOString(),
          'cbe_birr',
          12500,
        );
        const event = await one<{
          payment_provider_id: string;
          receiver_account_id: string;
          receiver_account_version: number;
          occurred_at: Date;
          amount_minor: string;
          event_body_digest: string;
        }>(
          client,
          `select payment_provider_id,receiver_account_id,
          receiver_account_version,occurred_at,amount_minor,event_body_digest
          from app.receiver_sms_payment_events where id=$1::uuid`,
          [paymentEventId],
        );
        const evidence = await one<{ id: string }>(
          client,
          `
          insert into app.provider_payment_evidence(
            payment_provider_id,canonical_reference_ciphertext,
            canonical_reference_fingerprint,canonical_reference_masked,
            reference_encryption_key_version,evidence_source,provider_final_status,
            amount_minor,currency_code,occurred_at,matched_receiver_account_id,
            matched_receiver_account_version,evidence_digest,adapter_version,
            normalization_version,retrieved_at)
          values($1::uuid,$2::text,$3::text,'***AB12',2,'receiver_sms','completed',
            $4::bigint,'ETB',$5::timestamptz,$6::uuid,$7::integer,$8::text,
            'receiver-sms-paired-phone-v1','receiver-sms-v1',clock_timestamp())
          returning id`,
          [
            event.payment_provider_id,
            fixture.proofCiphertext,
            fixture.paymentFingerprint,
            event.amount_minor,
            event.occurred_at,
            event.receiver_account_id,
            event.receiver_account_version,
            event.event_body_digest,
          ],
        );
        const intent = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_intents(
            customer_id,platform_id,player_account_id,payment_provider_id,
            receiver_account_id,expected_amount_minor)
          values($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint)
          returning id`,
          [
            fixture.prerequisite.ownerCustomerId,
            fixture.prerequisite.platformId,
            fixture.prerequisite.playerAccountIds[0],
            event.payment_provider_id,
            event.receiver_account_id,
            event.amount_minor,
          ],
        );
        const submission = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_submissions(
            deposit_intent_id,submission_number,submitted_reference_ciphertext,
            submitted_reference_fingerprint,submitted_reference_masked,
            reference_encryption_key_version,status)
          values($1::uuid,1,$2::text,$3::text,'***AB12',2,
            'verification_enqueued') returning id`,
          [intent.id, fixture.proofCiphertext, fixture.paymentFingerprint],
        );
        const attempt = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_verification_attempts(
            deposit_intent_id,deposit_submission_id,attempt_number,outcome,
            provider_payment_evidence_id,adapter_version,response_digest,
            started_at,completed_at)
          values($1::uuid,$2::uuid,1,'verified',$3::uuid,
            'signed-sms-fixture-v1',$4::text,
            clock_timestamp()-interval '1 second',clock_timestamp())
          returning id`,
          [intent.id, submission.id, evidence.id, fingerprint()],
        );
        await one(
          client,
          `insert into app.deposit_payment_claims(
          deposit_intent_id,provider_payment_evidence_id,verification_attempt_id)
          values($1::uuid,$2::uuid,$3::uuid) returning id`,
          [intent.id, evidence.id, attempt.id],
        );

        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        expect(
          (
            await one<{ outcome: string }>(
              client,
              `
          select outcome from app.onewin_receiver_sms_settlement_results
          where candidate_id=$1::uuid`,
              [fixture.candidate.candidate_id],
            )
          ).outcome,
        ).toBe('duplicate');
        expect(
          (
            await one<{ n: string }>(
              client,
              `
          select count(*)::text as n from app.deposit_payment_claims
          where provider_payment_evidence_id=$1::uuid`,
              [evidence.id],
            )
          ).n,
        ).toBe('1');
        expect(
          (
            await one<{ n: string }>(
              client,
              `
          select count(*)::text as n from app.deposit_payment_claims`,
              [],
            )
          ).n,
        ).toBe(String(Number(before.claims) + 1));
        expect(
          (
            await one<{ n: string }>(
              client,
              `
          select count(*)::text as n from app.onewin_owner_review_cases
          where candidate_id=$1::uuid`,
              [fixture.candidate.candidate_id],
            )
          ).n,
        ).toBe('0');
        expect(
          (
            await one<{ n: string }>(
              client,
              `
          select count(*)::text as n from app.onewin_telegram_outcome_deliveries
          where candidate_id=$1::uuid and outcome_code='duplicate_payment'`,
              [fixture.candidate.candidate_id],
            )
          ).n,
        ).toBe('1');
        expect(
          (
            await one<{ status: string }>(
              client,
              `
          select status from app.onewin_telegram_outcome_deliveries
          where id=$1::uuid`,
              [staleNotice.notification_id],
            )
          ).status,
        ).toBe('cancelled');
        expect(
          (await one<{ n: string }>(client, `select count(*)::text as n from app.deposit_jobs`)).n,
        ).toBe(before.jobs);
        expect(
          (
            await one<{ terminal: boolean }>(
              client,
              `select app.onewin_unverified_session_terminal_for_stop(
            $1::uuid) as terminal`,
              [fixture.session.id],
            )
          ).terminal,
        ).toBe(false);
        const duplicateNotice = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(duplicateNotice.outcome_code).toBe('duplicate_payment');
        expect(
          (
            await one<{ completed: boolean }>(
              client,
              `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',174::bigint) as completed`,
              [duplicateNotice.notification_id, duplicateNotice.lease_token],
            )
          ).completed,
        ).toBe(true);
        expect(
          (
            await one<{ terminal: boolean }>(
              client,
              `select app.onewin_unverified_session_terminal_for_stop(
            $1::uuid) as terminal`,
              [fixture.session.id],
            )
          ).terminal,
        ).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });
  });
}
