import { createHash, randomUUID } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { fixtureCandidate, fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';
import { bankFixture } from './onewin-cbe-bank-settlement.suite.js';
import {
  stubPostCutoverPauseHistory,
  walletFixture,
} from './onewin-receiver-sms-settlement.suite.js';

async function one<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T> {
  const rows = (await client.query<T>(sql, [...values])).rows;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function selectPriorOneWinPath(client: Client, priorEvent: string): Promise<void> {
  // These older settlement fixtures create a User ID and payment session
  // directly. Add the platform choice that the real Telegram path persists
  // before a 1win image reaches the shared media queue.
  await client.query(
    `insert into app.telegram_deposit_platform_selection_events(
      origin_inbound_event_id,customer_identity_id,selected_update_id,
      platform_code,selected_at)
      select earlier.id,earlier.customer_identity_id,earlier.telegram_update_id,
        'onewin',earlier.received_at
      from app.inbound_events proof
      join lateral (
        select event.* from app.inbound_events event
        where event.customer_identity_id=proof.customer_identity_id
          and event.telegram_update_id<proof.telegram_update_id
          and not exists (
            select 1 from app.telegram_deposit_platform_selection_events selection
            where selection.origin_inbound_event_id=event.id
          )
        order by event.telegram_update_id desc limit 1
      ) earlier on true
      where proof.id=$1::uuid`,
    [priorEvent],
  );
}

async function addPriorMedia(
  context: {
    client: Client;
    priorEvent: string;
    sessionId: string;
    telegramUserId: string;
  },
  provider: 'telebirr' | 'cbe_birr' | 'cbe_bank',
): Promise<number> {
  const { client, priorEvent, sessionId, telegramUserId } = context;
  const event = await one<{ telegram_update_id: string }>(
    client,
    'select telegram_update_id::text from app.inbound_events where id=$1::uuid',
    [priorEvent],
  );
  await selectPriorOneWinPath(client, priorEvent);
  await one(
    client,
    `select * from app.bind_telegram_onewin_proof_event(
      $1::uuid,$2::uuid,$3::text,'photo')`,
    [priorEvent, sessionId, provider],
  );
  await client.query(
    `insert into app.onewin_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id,provider_code)
      values($1::bigint,$2::uuid,$3::uuid,$4::text)`,
    [event.telegram_update_id, priorEvent, sessionId, provider],
  );
  await client.query(
    `insert into app.telegram_deposit_media_jobs(
      telegram_update_id,private_chat_id,file_id,file_kind,file_size)
      values($1::bigint,$2::bigint,'opaque-test-photo','photo',100)`,
    [event.telegram_update_id, telegramUserId],
  );
  return Number(event.telegram_update_id);
}

async function addPriorCombinedMedia(context: {
  client: Client;
  priorEvent: string;
  sessionId: string;
  telegramUserId: string;
}): Promise<number> {
  const { client, priorEvent, sessionId, telegramUserId } = context;
  const requestOrigin = await one<{
    origin_inbound_event_id: string;
    customer_identity_id: string;
    telegram_update_id: string;
    selection_id: string;
  }>(
    client,
    `select event.id as origin_inbound_event_id,event.customer_identity_id,
        proof.telegram_update_id::text as telegram_update_id,
        payment_session.selection_id
      from app.onewin_payment_sessions payment_session
      join app.inbound_events event
        on event.customer_identity_id=payment_session.customer_identity_id
      join app.inbound_events proof on proof.id=$2::uuid
      where payment_session.id=$1::uuid
        and event.telegram_update_id<proof.telegram_update_id
      order by event.telegram_update_id limit 1`,
    [sessionId, priorEvent],
  );
  await selectPriorOneWinPath(client, priorEvent);
  await client.query(
    `insert into app.onewin_combined_requests(
      payment_session_id,origin_inbound_event_id,customer_identity_id)
      values($1::uuid,$2::uuid,$3::uuid)`,
    [sessionId, requestOrigin.origin_inbound_event_id, requestOrigin.customer_identity_id],
  );
  await client.query(
    `insert into app.onewin_combined_telegram_media_bindings(
      telegram_update_id,origin_inbound_event_id,payment_session_id,saved_selection_id)
      values($1::bigint,$2::uuid,$3::uuid,$4::uuid)`,
    [requestOrigin.telegram_update_id, priorEvent, sessionId, requestOrigin.selection_id],
  );
  await client.query(
    `insert into app.telegram_deposit_media_jobs(
      telegram_update_id,private_chat_id,file_id,file_kind,file_size)
      values($1::bigint,$2::bigint,'opaque-combined-photo','photo',100)`,
    [requestOrigin.telegram_update_id, telegramUserId],
  );
  return Number(requestOrigin.telegram_update_id);
}

async function openSecondCard(client: Client, originalSessionId: string): Promise<string> {
  const newer = await one<{ id: string }>(
    client,
    `with opened as (select clock_timestamp() as at)
      insert into app.onewin_payment_sessions(
        customer_id,customer_identity_id,selection_id,payment_provider_id,
        receiver_account_id,receiver_account_version,
        receiver_reference_ciphertext,receiver_reference_fingerprint,
        receiver_holder_name_snapshot,receiver_masked_snapshot,
        receiver_instructions_snapshot,amount_policy_id,
        amount_policy_version,freshness_window_seconds,
        opened_at,payment_deadline_at,status)
      select original.customer_id,original.customer_identity_id,original.selection_id,
        original.payment_provider_id,original.receiver_account_id,
        original.receiver_account_version,original.receiver_reference_ciphertext,
        original.receiver_reference_fingerprint,original.receiver_holder_name_snapshot,
        original.receiver_masked_snapshot,original.receiver_instructions_snapshot,
        original.amount_policy_id,original.amount_policy_version,
        original.freshness_window_seconds,opened.at,
        opened.at+make_interval(secs=>original.freshness_window_seconds),'active'
      from app.onewin_payment_sessions original cross join opened
      where original.id=$1::uuid returning id`,
    [originalSessionId],
  );
  return newer.id;
}

async function priorProofSession(client: Client, activeSessionId: string): Promise<string> {
  const old = await one<{ id: string }>(
    client,
    `insert into app.onewin_payment_sessions(
      customer_id,customer_identity_id,selection_id,payment_provider_id,
      receiver_account_id,receiver_account_version,
      receiver_reference_ciphertext,receiver_reference_fingerprint,
      receiver_holder_name_snapshot,receiver_masked_snapshot,
      receiver_instructions_snapshot,amount_policy_id,
      amount_policy_version,freshness_window_seconds,
      opened_at,payment_deadline_at,status)
      select customer_id,customer_identity_id,selection_id,payment_provider_id,
        receiver_account_id,receiver_account_version,
        receiver_reference_ciphertext,receiver_reference_fingerprint,
        receiver_holder_name_snapshot,receiver_masked_snapshot,
        receiver_instructions_snapshot,amount_policy_id,
        amount_policy_version,freshness_window_seconds,
        opened_at,payment_deadline_at,'proof_pending'
      from app.onewin_payment_sessions where id=$1::uuid
      returning id`,
    [activeSessionId],
  );
  return old.id;
}

async function nextInbound(
  client: Client,
  candidateId: string,
  telegramUserId: string,
  offset = 1,
): Promise<string> {
  const event = await one<{ telegram_update_id: string }>(
    client,
    `select event.telegram_update_id::text from app.onewin_payment_proof_candidates candidate
      join app.inbound_events event on event.id=candidate.origin_inbound_event_id
      where candidate.id=$1::uuid`,
    [candidateId],
  );
  const digest = createHash('sha256').update(randomUUID()).digest('hex');
  const recorded = await one<{ inbound_event_id: string }>(
    client,
    `select inbound_event_id from app.record_public_telegram_action_inbound_event(
      $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
    [String(Number(event.telegram_update_id) + offset), telegramUserId, `hmac-sha256-v1:${digest}`],
  );
  return recorded.inbound_event_id;
}

export function registerOneWinPriorMediaSettlementSqlTests(getClient: () => Client): void {
  describe('1win older unread media settlement guard', () => {
    it('keeps each settlement runtime limited to its one public entry point', async () => {
      const client = getClient();
      for (const runtime of [
        'fetanagent_onewin_receiver_sms_settlement_runtime',
        'fetanagent_onewin_cbe_bank_settlement_runtime',
      ]) {
        const access = await one<{ function_count: string; helper_executable: boolean }>(
          client,
          `select (select count(*)::text from pg_catalog.pg_proc routine
            join pg_catalog.pg_namespace namespace on namespace.oid=routine.pronamespace
            where namespace.nspname='app' and pg_catalog.has_function_privilege(
              $1::text,routine.oid,'EXECUTE')) as function_count,
            pg_catalog.has_function_privilege($1::text,
              'app.onewin_prior_unresolved_media_state(uuid,timestamptz)',
              'EXECUTE') as helper_executable`,
          [runtime],
        );
        expect(access).toEqual({ function_count: '1', helper_executable: false });
      }
    });

    it('uses chat/update and provider/reference indexes for bounded lookups', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await client.query('set local enable_seqscan=off');
        const mediaPlan = await client.query<{ 'QUERY PLAN': string }>(
          `explain select job.telegram_update_id from app.telegram_deposit_media_jobs job
            where job.private_chat_id=89919140001
              and job.telegram_update_id<89919140005
              and job.status in ('pending','leased')`,
        );
        expect(mediaPlan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(
          'telegram_deposit_media_chat_idx',
        );
        const candidatePlan = await client.query<{ 'QUERY PLAN': string }>(
          `explain select candidate.id from app.onewin_payment_proof_candidates candidate
            where candidate.provider_code='cbe_birr'
              and candidate.reference_fingerprint=repeat('a',64)`,
        );
        expect(candidatePlan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(
          'onewin_payment_proof_candidates_reference_idx',
        );
      } finally {
        await client.query('rollback');
      }
    });

    for (const provider of ['telebirr', 'cbe_birr'] as const) {
      it(`waits for an older same-chat photo, then reviews ${provider} without a credit`, async () => {
        const client = getClient();
        await client.query('begin');
        try {
          let mediaUpdateId = 0;
          const fixture = await walletFixture(
            client,
            0,
            undefined,
            async (context) => {
              const oldSessionId = await priorProofSession(client, context.sessionId);
              mediaUpdateId = await addPriorMedia(
                { ...context, sessionId: oldSessionId },
                provider,
              );
            },
            provider,
          );
          const candidateId = fixture.candidate.candidate_id;
          const sourceTime = new Date(Date.now() - 20_000).toISOString();
          await fixturePaymentEvent(
            client,
            fixture.paymentFingerprint,
            sourceTime,
            provider,
            12500,
          );
          expect(
            (
              await one<{ state: string }>(
                client,
                'select app.onewin_prior_unresolved_media_state($1::uuid,$2::timestamptz) as state',
                [candidateId, sourceTime],
              )
            ).state,
          ).toBe('wait');
          expect(
            (
              await one<{ result: string }>(
                client,
                'select app.settle_next_onewin_receiver_sms_match() as result',
              )
            ).result,
          ).toBe('empty');
          expect(
            (
              await one<{ n: string }>(
                client,
                'select count(*)::text as n from app.deposit_payment_claims',
              )
            ).n,
          ).toBe('0');

          await client.query(
            `update app.telegram_deposit_media_jobs
            set created_at=clock_timestamp()-interval '4 minutes'
            where telegram_update_id=$1::bigint`,
            [mediaUpdateId],
          );
          expect(
            (
              await one<{ state: string }>(
                client,
                'select app.onewin_prior_unresolved_media_state($1::uuid,$2::timestamptz) as state',
                [candidateId, sourceTime],
              )
            ).state,
          ).toBe('review');
          expect(
            (
              await one<{ result: string }>(
                client,
                'select app.settle_next_onewin_receiver_sms_match() as result',
              )
            ).result,
          ).toBe('held_review');
          const held = await one<{ reason_code: string; claims: string }>(
            client,
            `select review.reason_code,
            (select count(*)::text from app.deposit_payment_claims) as claims
            from app.onewin_owner_review_cases review
            where review.candidate_id=$1::uuid`,
            [candidateId],
          );
          expect(held).toEqual({ reason_code: 'source_ambiguity', claims: '0' });
          expect(
            (
              await one<{ n: string }>(
                client,
                'select count(*)::text as n from app.onewin_credit_targets',
              )
            ).n,
          ).toBe('0');
          const notice = await one<{
            outcome_code: string;
            show_support_button: boolean;
          }>(client, 'select * from app.claim_telegram_onewin_outcome()');
          expect(notice).toMatchObject({
            outcome_code: 'review_needed',
            show_support_button: true,
          });
        } finally {
          await client.query('rollback');
        }
      });
    }

    it('keeps a verified bank job idle during the bounded wait, then reviews it', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        let mediaUpdateId = 0;
        const fixture = await bankFixture(client, 'pdf', 12500, async (context) => {
          const oldSessionId = await priorProofSession(client, context.sessionId);
          mediaUpdateId = await addPriorMedia({ ...context, sessionId: oldSessionId }, 'cbe_bank');
        });
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,$2::timestamptz) as state',
              [fixture.candidateId, fixture.occurredAt],
            )
          ).state,
        ).toBe('wait');
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('idle');
        await client.query(
          `update app.telegram_deposit_media_jobs
            set created_at=clock_timestamp()-interval '4 minutes'
            where telegram_update_id=$1::bigint`,
          [mediaUpdateId],
        );
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        expect(
          (
            await one<{ reason_code: string }>(
              client,
              `select reason_code from app.onewin_owner_review_cases
            where candidate_id=$1::uuid`,
              [fixture.candidateId],
            )
          ).reason_code,
        ).toBe('source_ambiguity');
        expect(
          (
            await one<{ n: string }>(
              client,
              'select count(*)::text as n from app.deposit_payment_claims',
            )
          ).n,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('lets a later authoritative payment and another chat proceed', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        let priorEvent = '';
        const first = await walletFixture(client, 0, undefined, async (context) => {
          priorEvent = context.priorEvent;
          const oldSessionId = await priorProofSession(client, context.sessionId);
          await addPriorMedia({ ...context, sessionId: oldSessionId }, 'cbe_birr');
        });
        // The disposable catalog has no receiving-phone readiness. Give only
        // this test's newer proof the same admitted state as the ordinary
        // in-range settlement fixture, inside this rolled-back transaction.
        await client.query(`alter table app.onewin_payment_proof_event_bindings
          disable trigger onewin_payment_proof_bindings_immutable`);
        await client.query(
          `update app.onewin_payment_proof_event_bindings
          set submission_review_required=false,late_review_required=false
          where origin_inbound_event_id=$1::uuid`,
          [first.candidateArgs[0]],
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
        await client.query(
          `update app.inbound_events set received_at=clock_timestamp()-interval '8 minutes'
            where id=$1::uuid`,
          [priorEvent],
        );
        const sourceTime = new Date(Date.now() - 60_000).toISOString();
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,$2::timestamptz) as state',
              [first.candidate.candidate_id, sourceTime],
            )
          ).state,
        ).toBe('none');
        await fixturePaymentEvent(client, first.paymentFingerprint, sourceTime, 'cbe_birr', 12500);
        expect(
          (
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('settled');
        expect(
          (
            await one<{ n: string }>(
              client,
              'select count(*)::text as n from app.deposit_payment_claims',
            )
          ).n,
        ).toBe('1');
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,null) as state',
              [first.candidate.candidate_id],
            )
          ).state,
        ).toBe('wait');
        const second = await walletFixture(client, 0);
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,null) as state',
              [second.candidate.candidate_id],
            )
          ).state,
        ).toBe('none');
      } finally {
        await client.query('rollback');
      }
    });

    it('also recognizes an older combined-card image before OCR', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0, undefined, async (context) => {
          const oldSessionId = await priorProofSession(client, context.sessionId);
          await addPriorCombinedMedia({ ...context, sessionId: oldSessionId });
        });
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,null) as state',
              [fixture.candidate.candidate_id],
            )
          ).state,
        ).toBe('wait');
      } finally {
        await client.query('rollback');
      }
    });

    it('reuses an earlier wallet candidate after a new card and rejects a terminal retry', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const old = await walletFixture(client, 0);
        const newCardId = await openSecondCard(client, old.session.id);
        const retryEvent = await nextInbound(
          client,
          old.candidate.candidate_id,
          old.telegramUserId,
        );
        expect(
          (
            await client.query(
              `select * from app.reserve_telegram_onewin_combined_reference_followup(
            $1::uuid,'cbe_birr',$2::text)`,
              [retryEvent, createHash('sha256').update(randomUUID()).digest('hex')],
            )
          ).rows,
        ).toHaveLength(0);
        const reserved = await one<{
          payment_session_id: string;
          provider_code: string;
          already_bound: boolean;
        }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_reference_followup(
            $1::uuid,'cbe_birr',$2::text)`,
          [retryEvent, old.paymentFingerprint],
        );
        expect(reserved).toMatchObject({
          payment_session_id: old.session.id,
          provider_code: 'cbe_birr',
          already_bound: false,
        });
        const reused = await one<{ candidate_id: string; duplicate_state: string }>(
          client,
          old.candidateSql,
          [retryEvent, old.session.id, ...old.candidateArgs.slice(2)],
        );
        expect(reused).toMatchObject({
          candidate_id: old.candidate.candidate_id,
          duplicate_state: 'none',
        });
        expect(
          (
            await one<{ status: string }>(
              client,
              'select status from app.onewin_payment_sessions where id=$1::uuid',
              [newCardId],
            )
          ).status,
        ).toBe('active');
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_payment_proof_candidates
            where reference_fingerprint=$1::text`,
              [old.paymentFingerprint],
            )
          ).n,
        ).toBe('1');
        await client.query(
          `update app.onewin_payment_sessions set status='review'
          where id=$1::uuid`,
          [old.session.id],
        );
        const terminalEvent = await nextInbound(
          client,
          old.candidate.candidate_id,
          old.telegramUserId,
          2,
        );
        await client.query('savepoint terminal_retry');
        let sqlstate = '';
        try {
          await client.query(
            `select * from app.reserve_telegram_onewin_combined_reference_followup(
              $1::uuid,'cbe_birr',$2::text)`,
            [terminalEvent, old.paymentFingerprint],
          );
        } catch (error) {
          sqlstate = (error as { code?: string }).code ?? '';
        }
        await client.query('rollback to savepoint terminal_retry');
        expect(sqlstate).toBe('P0001');
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a typed CBE Bank FT with its earlier candidate', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const old = await bankFixture(client, 'pdf');
        await openSecondCard(client, old.sessionId);
        const retryEvent = await nextInbound(client, old.candidateId, old.telegramUserId);
        const reserved = await one<{ payment_session_id: string; provider_code: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_reference_followup(
            $1::uuid,'cbe_bank',$2::text)`,
          [retryEvent, old.referenceFingerprint],
        );
        expect(reserved).toMatchObject({
          payment_session_id: old.sessionId,
          provider_code: 'cbe_bank',
        });
        const reused = await one<{ candidate_id: string }>(
          client,
          `select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text)`,
          [
            retryEvent,
            old.sessionId,
            old.referenceCiphertext,
            old.referenceFingerprint,
            `hmac-sha256-v1:${createHash('sha256').update(randomUUID()).digest('hex')}`,
          ],
        );
        expect(reused.candidate_id).toBe(old.candidateId);
        expect(
          (
            await one<{ n: string }>(
              client,
              `select count(*)::text as n from app.onewin_payment_proof_candidates
            where reference_fingerprint=$1::text`,
              [old.referenceFingerprint],
            )
          ).n,
        ).toBe('1');
      } finally {
        await client.query('rollback');
      }
    });

    it('never rebinds a KemerBet candidate to a new 1win card', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const referenceFingerprint = createHash('sha256').update(randomUUID()).digest('hex');
        await fixtureCandidate(client, referenceFingerprint, new Date().toISOString(), 'cbe_birr');
        const oneWin = await walletFixture(client, 0, referenceFingerprint);
        expect(
          (
            await one<{ duplicate_state: string }>(
              client,
              `select duplicate_state from app.onewin_payment_proof_candidates
            where id=$1::uuid`,
              [oneWin.candidate.candidate_id],
            )
          ).duplicate_state,
        ).toBe('candidate_conflict');
        await fixturePaymentEvent(
          client,
          referenceFingerprint,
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
        ).toBe('held_review');
        expect(
          await one<{ claims: string; targets: string }>(
            client,
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
                (select count(*)::text from app.onewin_credit_targets) as targets`,
          ),
        ).toEqual({ claims: '0', targets: '0' });
        await openSecondCard(client, oneWin.session.id);
        const retryEvent = await nextInbound(
          client,
          oneWin.candidate.candidate_id,
          oneWin.telegramUserId,
        );
        await client.query('savepoint cross_platform_retry');
        let sqlstate = '';
        try {
          await client.query(
            `select * from app.reserve_telegram_onewin_combined_reference_followup(
              $1::uuid,'cbe_birr',$2::text)`,
            [retryEvent, referenceFingerprint],
          );
        } catch (error) {
          sqlstate = (error as { code?: string }).code ?? '';
        }
        await client.query('rollback to savepoint cross_platform_retry');
        expect(sqlstate).toBe('P0001');
        expect(
          (
            await one<{ n: string }>(
              client,
              'select count(*)::text as n from app.deposit_payment_claims',
            )
          ).n,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('holds a newer proof when older OCR later captures the same reference', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        let priorEvent = '';
        let priorSessionId = '';
        let mediaUpdateId = 0;
        const newer = await walletFixture(client, 0, undefined, async (context) => {
          priorEvent = context.priorEvent;
          priorSessionId = await priorProofSession(client, context.sessionId);
          mediaUpdateId = await addPriorMedia(
            { ...context, sessionId: priorSessionId },
            'cbe_birr',
          );
        });
        const older = await one<{ candidate_id: string; duplicate_state: string }>(
          client,
          `select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_birr',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text)`,
          [
            priorEvent,
            priorSessionId,
            newer.proofCiphertext,
            newer.paymentFingerprint,
            newer.digest,
          ],
        );
        expect(older.duplicate_state).toBe('candidate_conflict');
        await client.query(
          `update app.telegram_deposit_media_jobs
            set status='completed',lease_token=gen_random_uuid(),
              lease_expires_at=null,completed_at=clock_timestamp()
            where telegram_update_id=$1::bigint`,
          [mediaUpdateId],
        );
        const sourceTime = new Date(Date.now() - 20_000).toISOString();
        expect(
          (
            await one<{ state: string }>(
              client,
              'select app.onewin_prior_unresolved_media_state($1::uuid,$2::timestamptz) as state',
              [newer.candidate.candidate_id, sourceTime],
            )
          ).state,
        ).toBe('review');
        await fixturePaymentEvent(client, newer.paymentFingerprint, sourceTime, 'cbe_birr', 12500);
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
            await one<{ result: string }>(
              client,
              'select app.settle_next_onewin_receiver_sms_match() as result',
            )
          ).result,
        ).toBe('held_review');
        expect(
          (
            await one<{ reason_code: string }>(
              client,
              `select reason_code from app.onewin_owner_review_cases
            where candidate_id=$1::uuid`,
              [newer.candidate.candidate_id],
            )
          ).reason_code,
        ).toBe('source_ambiguity');
        expect(
          (
            await one<{ n: string }>(
              client,
              'select count(*)::text as n from app.deposit_payment_claims',
            )
          ).n,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });
  });
}
