import { createHash, randomUUID } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';
import {
  stubPostCutoverPauseHistory,
  walletFixture,
} from './onewin-receiver-sms-settlement.suite.js';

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

let updateId = 89919210000;
async function inbound(client: Client, telegramUserId: string): Promise<string> {
  updateId += 1;
  return (
    await one<{ inbound_event_id: string }>(
      client,
      `select inbound_event_id from app.record_public_telegram_action_inbound_event(
      $1::bigint,$2::bigint,$2::bigint,$3::text,'en')`,
      [String(updateId), telegramUserId, `hmac-sha256-v1:${fingerprint()}`],
    )
  ).inbound_event_id;
}

type Work = {
  deposit_intent_id: string;
  payment_claim_id: string;
  target_id: string;
  attempt_id: string;
  lease_token: string;
  user_id: string;
  amount_minor: string;
  final_action_fenced: boolean;
};

async function fencedClaimedPayment(client: Client) {
  const fixture = await walletFixture(client, 0);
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
  await fixturePaymentEvent(
    client,
    fixture.paymentFingerprint,
    new Date(Date.now() - 20_000).toISOString(),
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
  ).toBe('settled');
  await client.query(`update app.onewin_credit_transport_control
    set enabled=true,profile_ready=true where singleton`);
  const work = await one<Work>(
    client,
    'select * from app.claim_next_onewin_credit_work($1::text)',
    [randomUUID()],
  );
  expect(work).toMatchObject({ amount_minor: '12500', final_action_fenced: false });
  const fenced = await one<Work>(
    client,
    'select * from app.fence_onewin_credit_attempt($1::uuid,$2::uuid)',
    [work.attempt_id, work.lease_token],
  );
  expect(fenced).toMatchObject({
    attempt_id: work.attempt_id,
    payment_claim_id: work.payment_claim_id,
    final_action_fenced: true,
  });
  return { fixture, work };
}

export function registerOneWinCreditLedgerSqlTests(getClient: () => Client): void {
  describe('1win claimed one-shot credit and Owner reconciliation', () => {
    it('uses exact CASH01 to confirm a distinct corrected User ID under the same payment claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { fixture, work } = await fencedClaimedPayment(client);
        expect(
          (
            await one<{ result: string }>(
              client,
              `
          select app.record_onewin_credit_result(
            $1::uuid,$2::uuid,'invalid_user_id',400,null,null,null,null,
            'CASH01','Wrong user id, user not found',$3::text,null) as result`,
              [work.attempt_id, work.lease_token, fingerprint()],
            )
          ).result,
        ).toBe('invalid_user_id');
        const correction = await one<{ status: string; capture_state: string }>(
          client,
          `
          select payment_session.status,capture.state as capture_state
            from app.onewin_payment_sessions payment_session
            join app.onewin_user_id_capture_sessions capture
              on capture.correction_deposit_intent_id=payment_session.deposit_intent_id
           where payment_session.id=$1::uuid`,
          [fixture.session.id],
        );
        expect(correction).toEqual({
          status: 'correction_pending',
          capture_state: 'awaiting_first',
        });
        const prompt = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
          show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(prompt).toMatchObject({
          outcome_code: 'correction_needed',
          show_support_button: true,
        });
        await one<{ completed: boolean }>(
          client,
          `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',175::bigint) as completed`,
          [prompt.notification_id, prompt.lease_token],
        );
        const first = await inbound(client, fixture.telegramUserId);
        const second = await inbound(client, fixture.telegramUserId);
        const digest = `hmac-sha256-v1:${fingerprint()}`;
        const staged = await one<{ purpose: string; state: string }>(
          client,
          `select * from app.submit_telegram_onewin_user_id(
            $1::uuid,'987654321'::text,$2::text)`,
          [first, digest],
        );
        expect(staged).toMatchObject({ purpose: 'correction', state: 'awaiting_confirmation' });
        const confirmed = await one<{ purpose: string; state: string; user_id: string }>(
          client,
          `select * from app.submit_telegram_onewin_user_id(
            $1::uuid,'987654321'::text,$2::text)`,
          [second, digest],
        );
        expect(confirmed).toMatchObject({
          purpose: 'correction',
          state: 'confirmed',
          user_id: '987654321',
        });
        const next = await one<Work>(
          client,
          'select * from app.claim_next_onewin_credit_work($1::text)',
          [randomUUID()],
        );
        expect(next).toMatchObject({
          payment_claim_id: work.payment_claim_id,
          deposit_intent_id: work.deposit_intent_id,
          user_id: '987654321',
          amount_minor: '12500',
          final_action_fenced: false,
        });
        expect(next.target_id).not.toBe(work.target_id);
        const nextFenced = await one<Work>(
          client,
          'select * from app.fence_onewin_credit_attempt($1::uuid,$2::uuid)',
          [next.attempt_id, next.lease_token],
        );
        expect(nextFenced.final_action_fenced).toBe(true);
        expect(
          (
            await one<{ result: string }>(
              client,
              `
          select app.record_onewin_credit_result(
            $1::uuid,$2::uuid,'confirmed',201,201::bigint,301::bigint,
            $3::text,$4::bigint,null,null,$5::text,null) as result`,
              [next.attempt_id, next.lease_token, next.user_id, next.amount_minor, fingerprint()],
            )
          ).result,
        ).toBe('confirmed');
        const ledger = await one<{
          claims: string;
          invalid: string;
          confirmed: string;
          status: string;
        }>(
          client,
          `select
            (select count(*)::text from app.deposit_payment_claims
              where id=$1::uuid) as claims,
            (select count(*)::text from app.onewin_api_credit_attempts
              where payment_claim_id=$1::uuid and status='invalid_user_id') as invalid,
            (select count(*)::text from app.onewin_api_credit_attempts
              where payment_claim_id=$1::uuid and status='confirmed') as confirmed,
            (select status from app.onewin_payment_sessions
              where id=$2::uuid) as status`,
          [work.payment_claim_id, fixture.session.id],
        );
        expect(ledger).toEqual({ claims: '1', invalid: '1', confirmed: '1', status: 'completed' });
        expect(
          (
            await client.query('select * from app.claim_next_onewin_credit_work($1::text)', [
              randomUUID(),
            ])
          ).rows,
        ).toHaveLength(0);
      } finally {
        await client.query('rollback');
      }
    });

    it('holds fenced uncertainty for one reviewed-credit action without a retry', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const { fixture, work } = await fencedClaimedPayment(client);
        expect(
          (
            await one<{ result: string }>(
              client,
              `
          select app.record_onewin_credit_result(
            $1::uuid,$2::uuid,'uncertain',null,null,null,null,null,
            null,null,null,'timeout') as result`,
              [work.attempt_id, work.lease_token],
            )
          ).result,
        ).toBe('uncertain');
        const review = await one<{
          id: string;
          reason_code: string;
          status: string;
          attempt_status: string;
          final_action_fenced_at: Date;
        }>(
          client,
          `select review.id,review.reason_code,review.status,
          attempt.status as attempt_status,attempt.final_action_fenced_at
          from app.onewin_owner_review_cases review
          join app.onewin_api_credit_attempts attempt
            on attempt.id=review.credit_attempt_id
          where review.payment_session_id=$1::uuid`,
          [fixture.session.id],
        );
        expect(review).toMatchObject({
          reason_code: 'credit_uncertain',
          status: 'open',
          attempt_status: 'review_required',
        });
        expect(review.final_action_fenced_at).not.toBeNull();
        expect(
          (
            await client.query('select * from app.claim_next_onewin_credit_work($1::text)', [
              randomUUID(),
            ])
          ).rows,
        ).toHaveLength(0);
        const owner = await one<{ auth_user_id: string }>(
          client,
          `select auth_user_id from app.admin_users
            where role='owner' and status='active' limit 1`,
        );
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          for (const [decision, reason] of [
            ['approve', null],
            ['reject', 'History must be reconciled first'],
          ]) {
            await client.query('savepoint forbidden_decision');
            await expect(
              client.query(
                `select app.decide_owner_onewin_review_case(
                $1::uuid,$2::uuid,$3::text,$4::text)`,
                [owner.auth_user_id, review.id, decision, reason],
              ),
            ).rejects.toThrow('needs reconciliation');
            await client.query('rollback to savepoint forbidden_decision');
          }
          await client.query('savepoint missing_attestation');
          await expect(
            client.query(
              `select app.record_owner_onewin_fenced_outside_credit(
              $1::uuid,$2::uuid,false,true)`,
              [owner.auth_user_id, review.id],
            ),
          ).rejects.toThrow('An active Owner is required');
          await client.query('rollback to savepoint missing_attestation');
          const recorded = await one<{ recorded: { caseId: string; status: string } }>(
            client,
            `select app.record_owner_onewin_fenced_outside_credit(
              $1::uuid,$2::uuid,true,true) as recorded`,
            [owner.auth_user_id, review.id],
          );
          expect(recorded.recorded).toEqual({ caseId: review.id, status: 'resolved' });
          const replay = await one<typeof recorded>(
            client,
            `select app.record_owner_onewin_fenced_outside_credit(
              $1::uuid,$2::uuid,true,true) as recorded`,
            [owner.auth_user_id, review.id],
          );
          expect(replay).toEqual(recorded);
        } finally {
          await client.query('reset session authorization');
        }
        const terminal = await one<{
          resolution_code: string;
          reviewed: boolean;
          claim_count: string;
          attempt_count: string;
        }>(
          client,
          `select
          review.resolution_code,
          review.original_attempt_reviewed_at is not null as reviewed,
          (select count(*)::text from app.deposit_payment_claims claim
            where claim.id=review.payment_claim_id) as claim_count,
          (select count(*)::text from app.onewin_api_credit_attempts attempt
            where attempt.payment_claim_id=review.payment_claim_id) as attempt_count
          from app.onewin_owner_review_cases review where review.id=$1::uuid`,
          [review.id],
        );
        expect(terminal).toEqual({
          resolution_code: 'reconciled_credited',
          reviewed: true,
          claim_count: '1',
          attempt_count: '1',
        });
        expect(
          (
            await client.query('select * from app.claim_next_onewin_credit_work($1::text)', [
              randomUUID(),
            ])
          ).rows,
        ).toHaveLength(0);
        const notice = await one<{ outcome_code: string; amount_minor: string }>(
          client,
          'select * from app.claim_telegram_onewin_outcome()',
        );
        expect(notice).toMatchObject({ outcome_code: 'credited', amount_minor: '12500' });
      } finally {
        await client.query('rollback');
      }
    });
  });
}
