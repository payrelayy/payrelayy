import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';

import { createPilotPrerequisites } from './private-live-money-pilot.suite.js';

type CaptureRow = {
  readonly capture_id: string;
  readonly purpose: string;
  readonly state: string;
  readonly already_processed: boolean;
};

type SubmitRow = CaptureRow & {
  readonly selection_id: string | null;
  readonly user_id: string | null;
  readonly correction_intent_id: string | null;
};

let eventNumber = 89919000000;

async function recordInbound(client: Client, telegramUserId: string): Promise<string> {
  eventNumber += 1;
  const event = await client.query<{ readonly inbound_event_id: string }>(
    `select inbound_event_id from app.record_public_telegram_action_inbound_event(
       $1::bigint, $2::bigint, $2::bigint, $3::text, 'en'::text
     )`,
    [String(eventNumber), telegramUserId, `hmac-sha256-v1:${'a'.repeat(64)}`],
  );
  expect(event.rows).toHaveLength(1);
  return event.rows[0]!.inbound_event_id;
}

async function queryOne<T extends QueryResultRow>(
  client: Client,
  query: string,
  values: readonly string[],
): Promise<T> {
  const rows = (await client.query<T>(query, [...values])).rows;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

export function registerOneWinInertUserIdCaptureSqlTests(getClient: () => Client): void {
  describe('dormant 1win provisional User ID capture', () => {
    it('confirms only matching IDs from two distinct private events and never opens money', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await createPilotPrerequisites(client);
        const telegramUserId = '89919123456';
        const beginEvent = await recordInbound(client, telegramUserId);
        const firstEvent = await recordInbound(client, telegramUserId);
        const secondEvent = await recordInbound(client, telegramUserId);
        const before = await queryOne<{
          readonly intents: string;
          readonly claims: string;
          readonly jobs: string;
        }>(
          client,
          `select (select count(*)::text from app.deposit_intents) as intents,
                  (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
          [],
        );
        const beforeProbe = await queryOne<{ readonly active: boolean }>(
          client,
          'select app.probe_telegram_onewin_capture($1::bigint,$1::bigint) as active',
          [telegramUserId],
        );
        expect(beforeProbe.active).toBe(false);
        const paymentSessionProbe = await queryOne<{ readonly active: boolean }>(
          client,
          'select app.probe_telegram_onewin_payment_session($1::bigint,$1::bigint) as active',
          [telegramUserId],
        );
        expect(paymentSessionProbe.active).toBe(false);
        const absentSession = await queryOne<{
          readonly payment_session_id: string | null;
          readonly provider_code: string | null;
          readonly payment_deadline_at: Date | null;
          readonly status: string;
          readonly platform_code: string;
        }>(
          client,
          'select * from app.describe_active_telegram_onewin_payment_session($1::bigint,$1::bigint)',
          [telegramUserId],
        );
        expect(absentSession).toEqual({
          payment_session_id: null,
          provider_code: null,
          payment_deadline_at: null,
          status: 'none',
          platform_code: 'kemerbet',
        });
        const begun = await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [beginEvent],
        );
        expect(begun).toMatchObject({
          purpose: 'selection',
          state: 'awaiting_first',
          already_processed: false,
        });
        const activeProbe = await queryOne<{ readonly active: boolean }>(
          client,
          'select app.probe_telegram_onewin_capture($1::bigint,$1::bigint) as active',
          [telegramUserId],
        );
        expect(activeProbe.active).toBe(true);
        const digest = `hmac-sha256-v1:${'b'.repeat(64)}`;
        const first = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [firstEvent, '123456789', digest],
        );
        expect(first).toMatchObject({
          capture_id: begun.capture_id,
          purpose: 'selection',
          state: 'awaiting_confirmation',
          selection_id: null,
          user_id: '123456789',
          already_processed: false,
        });
        const second = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [secondEvent, '123456789', digest],
        );
        expect(second).toMatchObject({
          capture_id: begun.capture_id,
          purpose: 'selection',
          state: 'confirmed',
          user_id: '123456789',
          already_processed: false,
        });
        expect(second.selection_id).toMatch(/^[0-9a-f-]{36}$/u);
        await client.query('savepoint forged_onewin_selection');
        await expect(
          client.query(
            `insert into app.onewin_confirmed_user_ids(
               capture_id,customer_id,customer_identity_id,purpose,user_id,
               first_inbound_event_id,confirmation_inbound_event_id
             ) select capture.id,capture.customer_id,capture.customer_identity_id,
                 capture.purpose,'987654321',$1::uuid,$2::uuid
                 from app.onewin_user_id_capture_sessions capture
                 where capture.id=$3::uuid`,
            [firstEvent, secondEvent, begun.capture_id],
          ),
        ).rejects.toThrow();
        await client.query('rollback to savepoint forged_onewin_selection');
        await client.query('release savepoint forged_onewin_selection');
        await client.query('savepoint inert_onewin_target');
        await expect(
          client.query(
            `insert into app.onewin_credit_targets(
              deposit_intent_id,payment_claim_id,selection_id,target_version
            ) values ($1::uuid,$2::uuid,$3::uuid,1)`,
            [randomUUID(), randomUUID(), second.selection_id],
          ),
        ).rejects.toThrow('The 1win credit target lacks a verified one-use payment.');
        await client.query('rollback to savepoint inert_onewin_target');
        await client.query('release savepoint inert_onewin_target');
        const afterProbe = await queryOne<{ readonly active: boolean }>(
          client,
          'select app.probe_telegram_onewin_capture($1::bigint,$1::bigint) as active',
          [telegramUserId],
        );
        expect(afterProbe.active).toBe(false);
        const replay = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [secondEvent, '123456789', digest],
        );
        expect(replay).toMatchObject({
          state: 'confirmed',
          selection_id: second.selection_id,
          already_processed: true,
        });
        const menuEvent = await recordInbound(client, telegramUserId);
        const menu = await queryOne<{
          readonly selection_id: string;
          readonly user_id: string;
          readonly available_provider_codes: readonly string[];
        }>(client, 'select * from app.get_telegram_onewin_menu($1::uuid)', [menuEvent]);
        expect(menu).toEqual({
          selection_id: second.selection_id,
          user_id: '123456789',
          available_provider_codes: [],
        });
        const admissionEvent = await recordInbound(client, telegramUserId);
        const admission = await queryOne<{
          readonly admitted: boolean;
          readonly reason_code: string;
          readonly payment_session_id: string | null;
          readonly receiver_reference_ciphertext: string | null;
          readonly receiver_reference_fingerprint: string | null;
          readonly minimum_amount_minor: string | null;
          readonly already_processed: boolean;
        }>(
          client,
          `select admitted,reason_code,payment_session_id,
                  receiver_reference_ciphertext,receiver_reference_fingerprint,
                  minimum_amount_minor,already_processed
             from app.admit_telegram_onewin_payment_method($1::uuid,$2::text)`,
          [admissionEvent, 'telebirr'],
        );
        expect(admission).toEqual({
          admitted: false,
          reason_code: 'route_off',
          payment_session_id: null,
          receiver_reference_ciphertext: null,
          receiver_reference_fingerprint: null,
          minimum_amount_minor: null,
          already_processed: false,
        });
        const admissionReplay = await queryOne<typeof admission>(
          client,
          `select admitted,reason_code,payment_session_id,
                  receiver_reference_ciphertext,receiver_reference_fingerprint,
                  minimum_amount_minor,already_processed
             from app.admit_telegram_onewin_payment_method($1::uuid,$2::text)`,
          [admissionEvent, 'telebirr'],
        );
        expect(admissionReplay).toEqual({ ...admission, already_processed: true });
        const after = await queryOne<typeof before>(
          client,
          `select (select count(*)::text from app.deposit_intents) as intents,
                  (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
          [],
        );
        expect(after).toEqual(before);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps overlapping numeric input scoped by explicit platform and accepts 1–15 digits', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await createPilotPrerequisites(client);
        const telegramUserId = '89919124457';
        const modeBefore = await queryOne<{ readonly mode: string }>(
          client,
          'select app.probe_telegram_deposit_platform_mode($1::bigint,$1::bigint) as mode',
          [telegramUserId],
        );
        expect(modeBefore.mode).toBe('kemerbet');
        const oneWinEvent = await recordInbound(client, telegramUserId);
        const selected = await queryOne<{
          readonly platform_code: string;
          readonly already_processed: boolean;
        }>(client, 'select * from app.select_telegram_onewin_platform_mode($1::uuid)', [
          oneWinEvent,
        ]);
        expect(selected).toEqual({ platform_code: 'onewin', already_processed: false });
        const replaySelected = await queryOne<typeof selected>(
          client,
          'select * from app.select_telegram_onewin_platform_mode($1::uuid)',
          [oneWinEvent],
        );
        expect(replaySelected).toEqual({ ...selected, already_processed: true });
        await client.query('savepoint onewin_mode_reused_as_legacy');
        await expect(
          client.query(
            `update app.inbound_events
          set processed_at=clock_timestamp() where id=$1::uuid`,
            [oneWinEvent],
          ),
        ).rejects.toThrow('reserved for 1win platform selection');
        await client.query('rollback to savepoint onewin_mode_reused_as_legacy');
        await client.query('release savepoint onewin_mode_reused_as_legacy');
        const beginEvent = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [beginEvent],
        );
        const modeOneWin = await queryOne<{ readonly mode: string }>(
          client,
          'select app.probe_telegram_deposit_platform_mode($1::bigint,$1::bigint) as mode',
          [telegramUserId],
        );
        expect(modeOneWin.mode).toBe('onewin');
        const descriptorOneWin = await queryOne<{
          readonly status: string;
          readonly platform_code: string;
        }>(
          client,
          `select status,platform_code
          from app.describe_active_telegram_onewin_payment_session($1::bigint,$1::bigint)`,
          [telegramUserId],
        );
        expect(descriptorOneWin).toEqual({ status: 'none', platform_code: 'onewin' });
        const kemerbetEvent = await recordInbound(client, telegramUserId);
        const switched = await queryOne<{
          readonly state: string;
          readonly platform_code: string;
          readonly already_processed: boolean;
        }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [kemerbetEvent],
        );
        expect(switched).toEqual({
          state: 'cancelled',
          platform_code: 'kemerbet',
          already_processed: false,
        });
        const sameKemerbetEvent = await queryOne<{
          readonly state: string;
          readonly platform_code: string;
          readonly already_processed: boolean;
        }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [kemerbetEvent],
        );
        expect(sameKemerbetEvent).toEqual({ ...switched, already_processed: true });
        const remainsUnconsumed = await queryOne<{ readonly processed_at: Date | null }>(
          client,
          'select processed_at from app.inbound_events where id=$1::uuid',
          [kemerbetEvent],
        );
        expect(remainsUnconsumed.processed_at).toBeNull();
        await client.query('savepoint kemerbet_mode_reused_as_onewin');
        await expect(
          client.query('select * from app.begin_telegram_onewin_user_id_capture($1::uuid)', [
            kemerbetEvent,
          ]),
        ).rejects.toThrow('reserved for KemerBet platform selection');
        await client.query('rollback to savepoint kemerbet_mode_reused_as_onewin');
        await client.query('release savepoint kemerbet_mode_reused_as_onewin');
        // The intentional same-update legacy action can still consume it.
        await client.query(
          `update app.inbound_events
          set processed_at=clock_timestamp() where id=$1::uuid`,
          [kemerbetEvent],
        );
        const modeKemerbet = await queryOne<{ readonly mode: string }>(
          client,
          'select app.probe_telegram_deposit_platform_mode($1::bigint,$1::bigint) as mode',
          [telegramUserId],
        );
        expect(modeKemerbet.mode).toBe('kemerbet');
        const descriptorKemerbet = await queryOne<{
          readonly status: string;
          readonly platform_code: string;
        }>(
          client,
          `select status,platform_code
          from app.describe_active_telegram_onewin_payment_session($1::bigint,$1::bigint)`,
          [telegramUserId],
        );
        expect(descriptorKemerbet).toEqual({ status: 'none', platform_code: 'kemerbet' });
        const nextBegin = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [nextBegin],
        );
        const singleDigitFirst = await recordInbound(client, telegramUserId);
        const singleDigitSecond = await recordInbound(client, telegramUserId);
        const digest = `hmac-sha256-v1:${'d'.repeat(64)}`;
        const staged = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [singleDigitFirst, '7', digest],
        );
        expect(staged.state).toBe('awaiting_confirmation');
        const confirmed = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [singleDigitSecond, '7', digest],
        );
        expect(confirmed).toMatchObject({ state: 'confirmed', user_id: '7' });
        const longBegin = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [longBegin],
        );
        const invalidEvent = await recordInbound(client, telegramUserId);
        await client.query('savepoint invalid_length');
        await expect(
          client.query(
            'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
            [invalidEvent, '1234567890123456', digest],
          ),
        ).rejects.toThrow('invalid');
        await client.query('rollback to savepoint invalid_length');
        await client.query('release savepoint invalid_length');
        await client.query('savepoint leading_zero');
        await expect(
          client.query(
            'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
            [invalidEvent, '0123', digest],
          ),
        ).rejects.toThrow('invalid');
        await client.query('rollback to savepoint leading_zero');
        await client.query('release savepoint leading_zero');
        const longFirst = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [invalidEvent, '123456789012345', digest],
        );
        expect(longFirst.state).toBe('awaiting_confirmation');
        const longSecondEvent = await recordInbound(client, telegramUserId);
        const longConfirmed = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [longSecondEvent, '123456789012345', digest],
        );
        expect(longConfirmed).toMatchObject({ state: 'confirmed', user_id: '123456789012345' });
      } finally {
        await client.query('rollback');
      }
    });

    it('restarts confirmation after a mismatch and keeps the financial route disabled', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await createPilotPrerequisites(client);
        const telegramUserId = '89919123457';
        const beginEvent = await recordInbound(client, telegramUserId);
        const firstEvent = await recordInbound(client, telegramUserId);
        const mismatchEvent = await recordInbound(client, telegramUserId);
        const freshEvent = await recordInbound(client, telegramUserId);
        const confirmEvent = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [beginEvent],
        );
        const digest = `hmac-sha256-v1:${'c'.repeat(64)}`;
        await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [firstEvent, '456789012', digest],
        );
        const mismatch = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [mismatchEvent, '456789013', digest],
        );
        expect(mismatch).toMatchObject({
          state: 'mismatch',
          selection_id: null,
          user_id: null,
        });
        const restarted = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [freshEvent, '456789013', digest],
        );
        expect(restarted.state).toBe('awaiting_confirmation');
        const confirmed = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [confirmEvent, '456789013', digest],
        );
        expect(confirmed.state).toBe('confirmed');
        const gate = await queryOne<{ readonly enabled: boolean }>(
          client,
          'select enabled from app.onewin_route_control where singleton',
          [],
        );
        expect(gate.enabled).toBe(false);
        const platform = await queryOne<{
          readonly record_status: string;
          readonly accepting: boolean | null;
        }>(
          client,
          `select record_status,accepting from app.public_deposit_registry()
            where entry_kind='platform' and code='onewin'`,
          [],
        );
        expect(platform).toEqual({ record_status: 'active', accepting: null });
        const grants = await queryOne<{
          readonly begin_allowed: boolean;
          readonly submit_allowed: boolean;
          readonly menu_allowed: boolean;
          readonly probe_allowed: boolean;
          readonly attempts_allowed: boolean;
          readonly payment_session_probe_allowed: boolean;
          readonly admission_allowed: boolean;
        }>(
          client,
          `select has_function_privilege('fetanagent_player_actions_runtime',
                    'app.begin_telegram_onewin_user_id_capture(uuid)', 'EXECUTE')
                    as begin_allowed,
                  has_function_privilege('fetanagent_player_actions_runtime',
                    'app.submit_telegram_onewin_user_id(uuid,text,text)', 'EXECUTE')
                    as submit_allowed,
                  has_function_privilege('fetanagent_player_actions_runtime',
                    'app.get_telegram_onewin_menu(uuid)', 'EXECUTE') as menu_allowed,
                  has_function_privilege('fetanagent_player_actions_runtime',
                    'app.probe_telegram_onewin_capture(bigint,bigint)', 'EXECUTE') as probe_allowed,
                  has_table_privilege('fetanagent_player_actions_runtime',
                    'app.onewin_api_credit_attempts', 'INSERT,UPDATE') as attempts_allowed,
                  has_function_privilege('fetanagent_player_actions_runtime',
                    'app.probe_telegram_onewin_payment_session(bigint,bigint)', 'EXECUTE')
                    as payment_session_probe_allowed,
                  has_function_privilege('fetanagent_player_actions_runtime',
                    'app.admit_telegram_onewin_payment_method(uuid,text)', 'EXECUTE')
                    as admission_allowed`,
          [],
        );
        expect(grants).toEqual({
          begin_allowed: true,
          submit_allowed: true,
          menu_allowed: true,
          probe_allowed: true,
          attempts_allowed: false,
          payment_session_probe_allowed: true,
          admission_allowed: true,
        });
      } finally {
        await client.query('rollback');
      }
    });

    it('reserves one bound proof event, holds an expired session, and never rebinds media', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await createPilotPrerequisites(client);
        const telegramUserId = '89919123458';
        const beginEvent = await recordInbound(client, telegramUserId);
        const firstEvent = await recordInbound(client, telegramUserId);
        const confirmEvent = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [beginEvent],
        );
        const digest = `hmac-sha256-v1:${'d'.repeat(64)}`;
        await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [firstEvent, '234567890', digest],
        );
        const confirmed = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [confirmEvent, '234567890', digest],
        );
        await client.query(
          'alter table app.onewin_payment_sessions disable trigger onewin_payment_session_guard',
        );
        const session = await queryOne<{ readonly id: string }>(
          client,
          `
          with opened as (select clock_timestamp() as at)
          insert into app.onewin_payment_sessions (
            customer_id,customer_identity_id,selection_id,payment_provider_id,
            receiver_account_id,receiver_account_version,
            receiver_reference_ciphertext,receiver_reference_fingerprint,
            receiver_holder_name_snapshot,receiver_masked_snapshot,
            receiver_instructions_snapshot,amount_policy_id,amount_policy_version,
            freshness_window_seconds,opened_at,payment_deadline_at
          ) select selection.customer_id,selection.customer_identity_id,selection.id,
                   $2::uuid,$3::uuid,$4::integer,'receiver-v1.cbe_birr.fixture',
                   $5::text,'Synthetic Receiver','***9001','{}'::jsonb,
                   policy.id,policy.version,policy.freshness_window_seconds,
                   opened.at,opened.at+interval '1 hour'
              from app.onewin_confirmed_user_ids selection
              cross join app.onewin_deposit_amount_policies policy
              cross join opened
             where selection.id=$1::uuid and policy.version=1
          returning id`,
          [
            confirmed.selection_id!,
            fixture.paymentProviderId,
            fixture.receiverAccountId,
            String(fixture.receiverAccountVersion),
            'e'.repeat(64),
          ],
        );
        const described = await queryOne<{
          readonly payment_session_id: string;
          readonly provider_code: string;
          readonly status: string;
        }>(
          client,
          `select payment_session_id,provider_code,status
             from app.describe_active_telegram_onewin_payment_session($1::bigint,$1::bigint)`,
          [telegramUserId],
        );
        expect(described).toEqual({
          payment_session_id: session.id,
          provider_code: 'cbe_birr',
          status: 'active',
        });
        const changeIdEvent = await recordInbound(client, telegramUserId);
        await client.query('savepoint change_id_during_payment');
        const futureSelection = await queryOne<{ readonly purpose: string }>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [changeIdEvent],
        );
        expect(futureSelection.purpose).toBe('selection');
        await client.query('rollback to savepoint change_id_during_payment');
        await client.query('release savepoint change_id_during_payment');
        const proofEvent = await recordInbound(client, telegramUserId);
        const binding = await queryOne<{
          readonly payment_session_id: string;
          readonly provider_code: string;
          readonly late_review_required: boolean;
          readonly already_bound: boolean;
        }>(
          client,
          `select payment_session_id,provider_code,late_review_required,already_bound
             from app.bind_telegram_onewin_proof_event(
               $1::uuid,$2::uuid,'cbe_birr'::text,'text'::text)`,
          [proofEvent, session.id],
        );
        expect(binding).toEqual({
          payment_session_id: session.id,
          provider_code: 'cbe_birr',
          late_review_required: false,
          already_bound: false,
        });
        const processed = await queryOne<{ readonly consumed: boolean }>(
          client,
          `select processed_at is not null as consumed from app.inbound_events
             where id=$1::uuid`,
          [proofEvent],
        );
        expect(processed.consumed).toBe(true);
        const replayBinding = await queryOne<typeof binding>(
          client,
          `select payment_session_id,provider_code,late_review_required,already_bound
             from app.bind_telegram_onewin_proof_event(
               $1::uuid,$2::uuid,'cbe_birr'::text,'text'::text)`,
          [proofEvent, session.id],
        );
        expect(replayBinding).toEqual({ ...binding, already_bound: true });
        const reference = `v2.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(22)}`;
        const candidateArgs = [
          proofEvent,
          session.id,
          'cbe_birr',
          reference,
          'f'.repeat(64),
          '***AB12',
          '2',
          '2',
          digest,
        ];
        const candidateSql = `select * from app.capture_telegram_onewin_payment_candidate(
          $1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,
          $7::smallint,$8::smallint,$9::text)`;
        const candidate = await queryOne<{
          readonly candidate_id: string;
          readonly proof_status: string;
          readonly duplicate_state: string;
          readonly request_replayed: boolean;
        }>(client, candidateSql, candidateArgs);
        expect(candidate).toMatchObject({
          duplicate_state: 'none',
          request_replayed: false,
        });
        const candidateReplay = await queryOne<typeof candidate>(
          client,
          candidateSql,
          candidateArgs,
        );
        expect(candidateReplay).toMatchObject({
          candidate_id: candidate.candidate_id,
          request_replayed: true,
        });
        const nonceChangedReplay = await queryOne<typeof candidate>(client, candidateSql, [
          proofEvent,
          session.id,
          'cbe_birr',
          `v2.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'D'.repeat(22)}`,
          'f'.repeat(64),
          '***AB12',
          '2',
          '2',
          digest,
        ]);
        expect(nonceChangedReplay).toMatchObject({
          candidate_id: candidate.candidate_id,
          request_replayed: true,
        });
        await client.query('savepoint changed_proof');
        await expect(
          client.query(candidateSql, [
            proofEvent,
            session.id,
            'cbe_birr',
            reference,
            'a'.repeat(64),
            '***AB12',
            '2',
            '2',
            digest,
          ]),
        ).rejects.toThrow('conflicts with its receipt');
        await client.query('rollback to savepoint changed_proof');
        await client.query('release savepoint changed_proof');
        const duplicateEvent = await recordInbound(client, telegramUserId);
        await queryOne<typeof binding>(
          client,
          `select payment_session_id,provider_code,late_review_required,already_bound
             from app.bind_telegram_onewin_proof_event(
               $1::uuid,$2::uuid,'cbe_birr'::text,'text'::text)`,
          [duplicateEvent, session.id],
        );
        const duplicateCandidate = await queryOne<typeof candidate>(client, candidateSql, [
          duplicateEvent,
          session.id,
          'cbe_birr',
          reference,
          'f'.repeat(64),
          '***AB12',
          '2',
          '2',
          `hmac-sha256-v1:${'e'.repeat(64)}`,
        ]);
        expect(duplicateCandidate).toMatchObject({
          candidate_id: candidate.candidate_id,
          duplicate_state: 'none',
          request_replayed: false,
        });
        const repeatedProof = await queryOne<typeof candidate>(client, candidateSql, [
          duplicateEvent,
          session.id,
          'cbe_birr',
          reference,
          'f'.repeat(64),
          '***AB12',
          '2',
          '2',
          `hmac-sha256-v1:${'e'.repeat(64)}`,
        ]);
        expect(repeatedProof).toMatchObject({
          candidate_id: candidate.candidate_id,
          request_replayed: true,
        });
        await client.query('savepoint changed_repeated_proof');
        await expect(
          client.query(candidateSql, [
            duplicateEvent,
            session.id,
            'cbe_birr',
            reference,
            'a'.repeat(64),
            '***AB12',
            '2',
            '2',
            `hmac-sha256-v1:${'e'.repeat(64)}`,
          ]),
        ).rejects.toThrow('conflicts with its receipt');
        await client.query('rollback to savepoint changed_repeated_proof');
        await client.query('release savepoint changed_repeated_proof');
        const mediaEvent = await recordInbound(client, telegramUserId);
        const queued = await queryOne<{
          readonly accepted: boolean;
          readonly newly_enqueued: boolean;
          readonly media_update_id: string;
          readonly payment_session_id: string;
        }>(
          client,
          `select accepted,newly_enqueued,media_update_id::text,payment_session_id
             from app.enqueue_telegram_onewin_deposit_media(
               $1::uuid,$2::uuid,'cbe_birr'::text,'file-id-1'::text,
               'photo'::text,1000::integer,null::text)`,
          [mediaEvent, session.id],
        );
        expect(queued).toMatchObject({
          accepted: true,
          newly_enqueued: true,
          payment_session_id: session.id,
        });
        const mediaDebug = await queryOne<{
          readonly session_user: string;
          readonly update_id: string;
          readonly queue_count: string;
          readonly binding_count: string;
          readonly event_update_id: string;
        }>(
          client,
          `select session_user,
          $2::text as update_id,
          (select count(*)::text from app.telegram_deposit_media_jobs
            where telegram_update_id=$2::bigint) as queue_count,
          (select count(*)::text from app.onewin_telegram_media_bindings
            where telegram_update_id=$2::bigint) as binding_count,
          (select telegram_update_id::text from app.inbound_events where id=$1::uuid)
            as event_update_id`,
          [mediaEvent, queued.media_update_id],
        );
        expect(mediaDebug).toMatchObject({
          queue_count: '1',
          binding_count: '1',
          event_update_id: queued.media_update_id,
        });
        const media = await queryOne<{
          readonly selected_player_id: string | null;
          readonly payment_session_id: string;
        }>(
          client,
          `select job.selected_player_id,binding.payment_session_id
             from app.telegram_deposit_media_jobs job
             join app.onewin_telegram_media_bindings binding
               on binding.telegram_update_id=job.telegram_update_id
            where binding.origin_inbound_event_id=$1::uuid`,
          [mediaEvent],
        );
        expect(media).toEqual({
          selected_player_id: null,
          payment_session_id: session.id,
        });
        await client.query(
          `update app.telegram_deposit_media_jobs
          set next_attempt_at=clock_timestamp()-interval '1 second'
          where telegram_update_id=$1::bigint`,
          [queued.media_update_id],
        );
        const legacyClaims = await client.query<{ readonly media_update_id: string }>(
          `select media_update_id::text from app.claim_telegram_deposit_media()`,
        );
        expect(
          legacyClaims.rows.every((row) => row.media_update_id !== queued.media_update_id),
        ).toBe(true);
        const leasedMedia = await queryOne<{
          readonly media_update_id: string;
          readonly media_lease_token: string;
        }>(
          client,
          `select media_update_id::text,media_lease_token
             from app.claim_telegram_onewin_deposit_media()`,
          [],
        );
        expect(leasedMedia.media_update_id).toBe(queued.media_update_id);
        const leasedBinding = await queryOne<{
          readonly origin_inbound_event_id: string;
          readonly payment_session_id: string;
          readonly provider_code: string;
        }>(
          client,
          `select * from app.get_leased_telegram_onewin_media_binding(
            $1::bigint,$2::uuid)`,
          [leasedMedia.media_update_id, leasedMedia.media_lease_token],
        );
        expect(leasedBinding).toEqual({
          origin_inbound_event_id: mediaEvent,
          payment_session_id: session.id,
          provider_code: 'cbe_birr',
        });
        const fromLeasedMedia = await queryOne<typeof candidate>(
          client,
          `select * from app.capture_leased_telegram_onewin_media_candidate(
            $1::bigint,$2::uuid,'cbe_birr'::text,$3::text,$4::text,
            '***AB12'::text,2::smallint,2::smallint,$5::text)`,
          [
            leasedMedia.media_update_id,
            leasedMedia.media_lease_token,
            reference,
            'f'.repeat(64),
            `hmac-sha256-v1:${'1'.repeat(64)}`,
          ],
        );
        expect(fromLeasedMedia).toMatchObject({
          candidate_id: candidate.candidate_id,
          duplicate_state: 'none',
          request_replayed: false,
        });
        const authoritative = await queryOne<{ readonly id: string }>(
          client,
          `
          insert into app.provider_payment_evidence(
            payment_provider_id,canonical_reference_ciphertext,
            canonical_reference_fingerprint,canonical_reference_masked,
            reference_encryption_key_version,evidence_source,amount_minor,
            occurred_at,matched_receiver_account_id,matched_receiver_account_version,
            evidence_digest,adapter_version,normalization_version,retrieved_at)
          values ($1::uuid,$2::text,$3::text,'***AB12',2,'receiver_sms',5000,
            clock_timestamp(),$4::uuid,$5::integer,
            'sha256:fixture','onewin-sql-fixture','fixture-v1',clock_timestamp())
          returning id`,
          [
            fixture.paymentProviderId,
            reference,
            'f'.repeat(64),
            fixture.receiverAccountId,
            String(fixture.receiverAccountVersion),
          ],
        );
        const review = await queryOne<{ readonly id: string }>(
          client,
          `
          insert into app.onewin_owner_review_cases(
            payment_session_id,candidate_id,provider_payment_evidence_id,
            reason_code,payment_amount_minor,payment_occurred_at,
            receiver_account_id,receiver_account_version)
          select $1::uuid,$2::uuid,evidence.id,'amount_out_of_range',
            evidence.amount_minor,evidence.occurred_at,
            evidence.matched_receiver_account_id,evidence.matched_receiver_account_version
          from app.provider_payment_evidence evidence where evidence.id=$3::uuid
          returning id`,
          [session.id, candidate.candidate_id, authoritative.id],
        );
        const reserved = await queryOne<{ readonly review_case_id: string }>(
          client,
          `select review_case_id from app.onewin_paid_review_evidence_reservations
            where provider_payment_evidence_id=$1::uuid`,
          [authoritative.id],
        );
        expect(reserved.review_case_id).toBe(review.id);
        const claimGuard = await queryOne<{ readonly installed: boolean }>(
          client,
          `select exists(select 1 from pg_catalog.pg_trigger
            where tgrelid='app.deposit_payment_claims'::regclass
              and tgname='deposit_payment_claims_block_onewin_paid_review'
              and not tgisinternal and tgenabled='O') as installed`,
          [],
        );
        expect(claimGuard.installed).toBe(true);
        await client.query('savepoint reserved_claim');
        await expect(
          client.query(
            `insert into app.deposit_payment_claims(
          deposit_intent_id,provider_payment_evidence_id,verification_attempt_id)
          values (gen_random_uuid(),$1::uuid,gen_random_uuid())`,
            [authoritative.id],
          ),
        ).rejects.toThrow('reserved for 1win Owner review');
        await client.query('rollback to savepoint reserved_claim');
        await client.query('release savepoint reserved_claim');
        await client.query('savepoint wrong_receiver_review');
        await expect(
          client.query(
            `insert into app.onewin_owner_review_cases(
          payment_session_id,candidate_id,provider_payment_evidence_id,
          reason_code,payment_amount_minor,payment_occurred_at)
          select $1::uuid,$2::uuid,evidence.id,'receiver_mismatch',
            evidence.amount_minor,evidence.occurred_at
          from app.provider_payment_evidence evidence where evidence.id=$3::uuid`,
            [session.id, duplicateCandidate.candidate_id, authoritative.id],
          ),
        ).rejects.toThrow('requires matching authoritative payment evidence');
        await client.query('rollback to savepoint wrong_receiver_review');
        await client.query('release savepoint wrong_receiver_review');
        const reviewNotice = await queryOne<{
          readonly notification_id: string;
          readonly lease_token: string;
          readonly platform_code: string;
          readonly outcome_code: string;
          readonly show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()', []);
        expect(reviewNotice).toMatchObject({
          platform_code: 'onewin',
          outcome_code: 'review_needed',
          show_support_button: true,
        });
        const reviewOwner = await queryOne<{ readonly id: string }>(
          client,
          `select id from app.admin_users where role='owner' and status='active'`,
          [],
        );
        await client.query(
          `update app.onewin_owner_review_cases
          set status='awaiting_manual_credit',approved_at=clock_timestamp(),
              approved_by_admin_id=$2::uuid
          where id=$1::uuid`,
          [review.id, reviewOwner.id],
        );
        const beforeManualCredit = await client.query(
          'select * from app.claim_telegram_onewin_outcome()',
        );
        expect(beforeManualCredit.rows).toHaveLength(0);
        await client.query(
          `update app.onewin_owner_review_cases
          set status='resolved',resolution_code='manually_credited',
              resolved_at=clock_timestamp(),resolved_by_admin_id=$2::uuid
          where id=$1::uuid`,
          [review.id, reviewOwner.id],
        );
        const creditedNotice = await queryOne<{
          readonly notification_id: string;
          readonly lease_token: string;
          readonly outcome_code: string;
          readonly amount_minor: string;
          readonly show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()', []);
        expect(creditedNotice).toMatchObject({
          outcome_code: 'credited',
          amount_minor: '5000',
          show_support_button: false,
        });
        const noticeCompleted = await queryOne<{ readonly completed: boolean }>(
          client,
          `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent'::text,123::bigint) as completed`,
          [creditedNotice.notification_id, creditedNotice.lease_token],
        );
        expect(noticeCompleted.completed).toBe(true);
        const claimedEvent = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_birr'::text,'text'::text)`,
          [claimedEvent, session.id],
        );
        const claimedReference = `v2.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'E'.repeat(22)}`;
        const claimedCandidate = await queryOne<typeof candidate>(client, candidateSql, [
          claimedEvent,
          session.id,
          'cbe_birr',
          claimedReference,
          '1'.repeat(64),
          '***AB12',
          '2',
          '2',
          `hmac-sha256-v1:${'3'.repeat(64)}`,
        ]);
        const claimedEvidence = await queryOne<{ readonly id: string }>(
          client,
          `
          insert into app.provider_payment_evidence(
            payment_provider_id,canonical_reference_ciphertext,
            canonical_reference_fingerprint,canonical_reference_masked,
            reference_encryption_key_version,evidence_source,amount_minor,
            occurred_at,matched_receiver_account_id,matched_receiver_account_version,
            evidence_digest,adapter_version,normalization_version,retrieved_at)
          values ($1::uuid,$2::text,$3::text,'***AB12',2,'receiver_sms',5000,
            clock_timestamp(),$4::uuid,$5::integer,
            'sha256:claimed-fixture','onewin-sql-fixture','fixture-v1',clock_timestamp())
          returning id`,
          [
            fixture.paymentProviderId,
            claimedReference,
            '1'.repeat(64),
            fixture.receiverAccountId,
            String(fixture.receiverAccountVersion),
          ],
        );
        // Simulate an already-existing legacy claim without constructing a
        // whole KemerBet deposit. The next insertion runs with guards active.
        await client.query('set local session_replication_role=replica');
        await client.query(
          `insert into app.deposit_payment_claims(
          deposit_intent_id,provider_payment_evidence_id,verification_attempt_id)
          values (gen_random_uuid(),$1::uuid,gen_random_uuid())`,
          [claimedEvidence.id],
        );
        await client.query('set local session_replication_role=origin');
        await client.query('savepoint already_claimed_review');
        await expect(
          client.query(
            `insert into app.onewin_owner_review_cases(
          payment_session_id,candidate_id,provider_payment_evidence_id,
          reason_code,payment_amount_minor,payment_occurred_at,
          receiver_account_id,receiver_account_version)
          select $1::uuid,$2::uuid,evidence.id,'duplicate_payment',
            evidence.amount_minor,evidence.occurred_at,
            evidence.matched_receiver_account_id,evidence.matched_receiver_account_version
          from app.provider_payment_evidence evidence where evidence.id=$3::uuid`,
            [session.id, claimedCandidate.candidate_id, claimedEvidence.id],
          ),
        ).rejects.toThrow('onewin_owner_review_cases_payment_session_id_key');
        await client.query('rollback to savepoint already_claimed_review');
        await client.query('release savepoint already_claimed_review');
        // Simulate ready provider controls inside this rolled-back test. The
        // production readiness function also depends on live phone/Companion
        // leases, which are outside this admission state-machine fixture.
        await client.query(`create or replace function app.public_provider_deposit_controls()
          returns table(provider_code text,accepting boolean)
          language sql security definer set search_path=pg_catalog as $$
            select control.provider_code,control.enabled
              from app.owner_provider_deposit_controls control
          $$`);
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code in ('cbe_birr','telebirr')`);
        await client.query(`alter table app.onewin_deposit_amount_policies
          disable trigger onewin_deposit_amount_policies_no_mutation`);
        await client.query(`update app.onewin_deposit_amount_policies
          set status='retired' where version=2 and status='active'`);
        await client.query(`update app.onewin_deposit_amount_policies
          set status='active' where version=1`);
        await client.query(
          'alter table app.onewin_route_control drop constraint if exists onewin_route_control_preparation_only',
        );
        await client.query(
          'alter table app.onewin_payment_source_controls drop constraint if exists onewin_payment_source_controls_ready_check',
        );
        await client.query(`update app.onewin_route_control set enabled=true,cutover_at=clock_timestamp()
          where singleton`);
        await client.query(`update app.onewin_payment_source_controls set ready=true
          where provider_code in ('cbe_birr','telebirr')`);
        const sameMethodEvent = await recordInbound(client, telegramUserId);
        const sameMethod = await queryOne<{
          readonly admitted: boolean;
          readonly payment_session_id: string;
        }>(
          client,
          `select admitted,payment_session_id
             from app.admit_telegram_onewin_payment_method(
               $1::uuid,'cbe_birr'::text)`,
          [sameMethodEvent],
        );
        // A proof releases the active slot. This fixture has no protected
        // receiver revision, so another instruction remains unavailable.
        expect(sameMethod).toEqual({ admitted: false, payment_session_id: null });
        const sameMethodReceipt = await queryOne<{
          readonly outcome_code: string;
          readonly payment_session_id: string;
        }>(
          client,
          `select outcome_code,payment_session_id
             from app.onewin_payment_method_action_receipts
            where origin_inbound_event_id=$1::uuid`,
          [sameMethodEvent],
        );
        expect(sameMethodReceipt).toEqual({
          outcome_code: 'receiver_unavailable',
          payment_session_id: null,
        });
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=false where provider_code='cbe_birr'`);
        const offMethodEvent = await recordInbound(client, telegramUserId);
        const offMethod = await queryOne<{
          readonly admitted: boolean;
          readonly reason_code: string;
        }>(
          client,
          `select admitted,reason_code from app.admit_telegram_onewin_payment_method(
            $1::uuid,'cbe_birr'::text)`,
          [offMethodEvent],
        );
        expect(offMethod).toEqual({ admitted: false, reason_code: 'method_unavailable' });
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=true where provider_code='cbe_birr'`);
        const oldOffClick = await queryOne<typeof offMethod>(
          client,
          `select admitted,reason_code from app.admit_telegram_onewin_payment_method(
            $1::uuid,'cbe_birr'::text)`,
          [offMethodEvent],
        );
        expect(oldOffClick).toEqual(offMethod);
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        const stoppedReplay = await queryOne<{
          readonly admitted: boolean;
          readonly reason_code: string;
          readonly payment_session_id: string | null;
        }>(
          client,
          `select admitted,reason_code,payment_session_id
             from app.admit_telegram_onewin_payment_method(
               $1::uuid,'cbe_birr'::text)`,
          [sameMethodEvent],
        );
        expect(stoppedReplay).toEqual({
          admitted: false,
          reason_code: 'receiver_unavailable',
          payment_session_id: null,
        });
        await client.query(`update app.onewin_route_control
          set enabled=true,cutover_at=clock_timestamp() where singleton`);
        await client.query('savepoint next_payment_method');
        const otherMethodEvent = await recordInbound(client, telegramUserId);
        const otherMethod = await queryOne<{
          readonly admitted: boolean;
          readonly reason_code: string | null;
          readonly payment_session_id: string;
        }>(
          client,
          `select admitted,reason_code,payment_session_id
             from app.admit_telegram_onewin_payment_method(
            $1::uuid,'telebirr'::text)`,
          [otherMethodEvent],
        );
        expect(otherMethod.admitted).toBe(true);
        expect(otherMethod.reason_code).toBeNull();
        expect(otherMethod.payment_session_id).not.toBe(session.id);
        await client.query('rollback to savepoint next_payment_method');
        await client.query(
          `with opened as (
            select clock_timestamp()-interval '70 minutes' as at
          ) update app.onewin_payment_sessions session
          set opened_at=opened.at,
              payment_deadline_at=opened.at+interval '1 hour'
          from opened where session.id=$1::uuid`,
          [session.id],
        );
        const expiredEvent = await recordInbound(client, telegramUserId);
        const expired = await queryOne<{ readonly reason_code: string }>(
          client,
          `select reason_code from app.admit_telegram_onewin_payment_method(
            $1::uuid,'cbe_birr'::text)`,
          [expiredEvent],
        );
        expect(expired.reason_code).toBe('receiver_unavailable');
        const expiredState = await queryOne<{ readonly status: string }>(
          client,
          'select status from app.onewin_payment_sessions where id=$1::uuid',
          [session.id],
        );
        // Once proof was submitted, its bound session stays proof_pending;
        // a later stale method click cannot rewrite its source lineage.
        expect(expiredState.status).toBe('proof_pending');
        const timelyQueuedEvent = await recordInbound(client, telegramUserId);
        await client.query(
          `update app.inbound_events
          set received_at=clock_timestamp()-interval '30 minutes'
          where id=$1::uuid`,
          [timelyQueuedEvent],
        );
        const timelyBound = await queryOne<{
          readonly late_review_required: boolean;
          readonly submission_review_required: boolean;
        }>(
          client,
          `select late_review_required,submission_review_required
            from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_birr'::text,'text'::text)`,
          [timelyQueuedEvent, session.id],
        );
        expect(timelyBound.late_review_required).toBe(false);
        expect(timelyBound.submission_review_required).toBe(true);
        const routeHistory = await queryOne<{ readonly count: string }>(
          client,
          'select count(*)::text from app.onewin_route_control_history',
          [],
        );
        expect(Number(routeHistory.count)).toBeGreaterThanOrEqual(4);
        const correction = await queryOne<{ readonly active: boolean }>(
          client,
          'select app.probe_telegram_onewin_payment_session($1::bigint,$1::bigint) as active',
          [telegramUserId],
        );
        expect(correction.active).toBe(true);
        // A source becoming unavailable after a new session insert but before
        // the method response must cancel that unseen session atomically.
        await client.query(
          `update app.onewin_payment_sessions
          set status='completed' where id=$1::uuid`,
          [session.id],
        );
        // The older synthetic receiver is intentionally unprotected. Make it
        // pass the admission precheck so this fixture reaches the after-insert
        // readiness race, then roll the entire fixture back.
        await client.query(`alter table app.receiver_accounts
          drop constraint receiver_accounts_protection_version_shape`);
        await client.query('set local session_replication_role=replica');
        await client.query(
          `update app.receiver_accounts set
          account_reference_ciphertext='receiver-v1.cbe_birr.fixture',
          account_reference_fingerprint=$2::text,
          account_reference_masked='***9001',
          account_holder_name='Synthetic Receiver',instructions='{}'::jsonb,
          protection_profile_version=1,encryption_key_version=1,
          fingerprint_key_version=1
          where id=$1::uuid`,
          [fixture.receiverAccountId, 'a'.repeat(64)],
        );
        await client.query('set local session_replication_role=origin');
        await client.query(`create function app.test_onewin_source_off_after_insert()
          returns trigger language plpgsql as $$ begin
            update app.onewin_payment_source_controls set ready=false
              where provider_code='cbe_birr';
            return new;
          end $$`);
        await client.query(`create trigger test_onewin_source_off_after_insert
          after insert on app.onewin_payment_sessions for each row
          execute function app.test_onewin_source_off_after_insert()`);
        const racedEvent = await recordInbound(client, telegramUserId);
        const raced = await queryOne<{
          readonly admitted: boolean;
          readonly reason_code: string;
          readonly payment_session_id: string | null;
        }>(
          client,
          `select admitted,reason_code,payment_session_id
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_birr')`,
          [racedEvent],
        );
        expect(raced).toEqual({
          admitted: false,
          reason_code: 'method_unavailable',
          payment_session_id: null,
        });
        const invisibleSession = await queryOne<{
          readonly active: string;
          readonly cancelled: string;
        }>(
          client,
          `select
            count(*) filter(where status='active')::text as active,
            count(*) filter(where status='cancelled')::text as cancelled
            from app.onewin_payment_sessions where customer_identity_id=(
              select customer_identity_id from app.inbound_events where id=$1::uuid)`,
          [racedEvent],
        );
        expect(invisibleSession).toEqual({ active: '0', cancelled: '1' });
        await client.query(`update app.onewin_payment_source_controls
          set ready=true where provider_code='cbe_birr'`);
        const racedReplay = await queryOne<typeof raced>(
          client,
          `select admitted,reason_code,payment_session_id
            from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_birr')`,
          [racedEvent],
        );
        expect(racedReplay).toEqual(raced);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a later official CBE Bank v2 link on the original FT and session', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const telegramUserId = '89919123459';
        const beginEvent = await recordInbound(client, telegramUserId);
        const firstEvent = await recordInbound(client, telegramUserId);
        const confirmationEvent = await recordInbound(client, telegramUserId);
        await queryOne<CaptureRow>(
          client,
          'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
          [beginEvent],
        );
        const digest = `hmac-sha256-v1:${'d'.repeat(64)}`;
        await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [firstEvent, '345678901', digest],
        );
        const selection = await queryOne<SubmitRow>(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [confirmationEvent, '345678901', digest],
        );
        const provider = await queryOne<{ readonly id: string }>(
          client,
          `
          with existing as (select id from app.payment_providers where code='cbe_bank'),
          inserted as (insert into app.payment_providers(code,display_name,adapter_key)
            select 'cbe_bank','CBE Bank','cbe_bank_fixture'
             where not exists (select 1 from existing) returning id)
          select id from existing union all select id from inserted`,
          [],
        );
        const receiver = await queryOne<{ readonly id: string; readonly version: number }>(
          client,
          `
          with existing as (select id,version from app.receiver_accounts
            where provider_id=$1::uuid and status='active'),
          inserted as (insert into app.receiver_accounts(
            provider_id,version,account_holder_name,account_reference_ciphertext,
            account_reference_masked,instructions)
            select $1::uuid,1,'Synthetic Bank Receiver','synthetic-bank-cipher',
              '***9001','{}'::jsonb
             where not exists (select 1 from existing)
            returning id,version)
          select id,version from existing union all select id,version from inserted`,
          [provider.id],
        );
        await client.query(`create table if not exists app.cbe_bank_deposit_candidates(
          reference_fingerprint text)`);
        await client.query(`alter table app.onewin_payment_sessions
          disable trigger onewin_payment_session_guard`);
        const session = await queryOne<{ readonly id: string }>(
          client,
          `
          with opened as (select clock_timestamp() as at)
          insert into app.onewin_payment_sessions(
            customer_id,customer_identity_id,selection_id,payment_provider_id,
            receiver_account_id,receiver_account_version,
            receiver_reference_ciphertext,receiver_reference_fingerprint,
            receiver_holder_name_snapshot,receiver_masked_snapshot,
            receiver_instructions_snapshot,amount_policy_id,amount_policy_version,
            freshness_window_seconds,opened_at,payment_deadline_at)
          select selection.customer_id,selection.customer_identity_id,selection.id,
            $2::uuid,$3::uuid,$4::integer,'receiver-v1.cbe_bank.fixture',$5::text,
            'Synthetic Bank Receiver','***9001','{}'::jsonb,
            policy.id,policy.version,policy.freshness_window_seconds,
            opened.at,opened.at+interval '1 hour'
          from app.onewin_confirmed_user_ids selection
          cross join app.onewin_deposit_amount_policies policy cross join opened
          where selection.id=$1::uuid and policy.version=1 returning id`,
          [
            selection.selection_id!,
            provider.id,
            receiver.id,
            String(receiver.version),
            'e'.repeat(64),
          ],
        );
        const reference = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(11)}`;
        const v2Token = `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`;
        const referenceFingerprint = 'a'.repeat(64);
        const ftEvent = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'text'::text)`,
          [ftEvent, session.id],
        );
        const captureSql = `select * from app.capture_telegram_onewin_payment_candidate(
          $1::uuid,$2::uuid,'cbe_bank'::text,$3::text,$4::text,'***AB12'::text,
          2::smallint,2::smallint,$5::text,$6::text,$7::text)`;
        const first = await queryOne<{
          readonly candidate_id: string;
          readonly duplicate_state: string;
          readonly request_replayed: boolean;
        }>(client, captureSql, [
          ftEvent,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'1'.repeat(64)}`,
          null!,
          null!,
        ]);
        expect(first).toMatchObject({ duplicate_state: 'none', request_replayed: false });
        const queued = await queryOne<{ readonly status: string; readonly source_kind: string }>(
          client,
          `select status,source_kind from app.onewin_cbe_bank_lookup_jobs
            where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(queued).toEqual({ status: 'queued', source_kind: 'pdf' });
        // The source reader must drain an already admitted proof during Off.
        // It has no payment claim or credit authority, and remains ungranted.
        const bankRoute = await queryOne<{ readonly enabled: boolean }>(
          client,
          'select enabled from app.onewin_route_control where singleton',
          [],
        );
        expect(bankRoute.enabled).toBe(false);
        const pdfClaim = await queryOne<{
          readonly candidate_id: string;
          readonly lease_token: string;
          readonly source_kind: string;
          readonly v2_token_ciphertext: string | null;
          readonly v2_token_fingerprint: string | null;
        }>(
          client,
          'select candidate_id,lease_token,source_kind,v2_token_ciphertext,v2_token_fingerprint from app.claim_onewin_cbe_bank_lookup_job()',
          [],
        );
        expect(pdfClaim).toMatchObject({
          candidate_id: first.candidate_id,
          source_kind: 'pdf',
          v2_token_ciphertext: null,
          v2_token_fingerprint: null,
        });
        const pdfFailure = await queryOne<{ readonly outcome: string }>(
          client,
          `select app.complete_onewin_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'unavailable',null,null,null,null,null,null) as outcome`,
          [first.candidate_id, pdfClaim.lease_token],
        );
        expect(pdfFailure.outcome).toBe('retry_wait');
        await client.query(
          `update app.onewin_cbe_bank_lookup_jobs
          set status='held_review',last_reason='source_unavailable'
          where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        const sourceNotice = await queryOne<{
          readonly notification_id: string;
          readonly outcome_code: string;
          readonly amount_minor: string | null;
          readonly show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()', []);
        expect(sourceNotice).toMatchObject({
          outcome_code: 'source_unavailable',
          amount_minor: null,
          show_support_button: true,
        });
        const firstFailure = await queryOne<{
          readonly failure_generation: string;
          readonly source_generation: string;
        }>(
          client,
          `
          select job.failure_generation::text,delivery.source_generation::text
          from app.onewin_cbe_bank_lookup_jobs job
          join app.onewin_telegram_outcome_deliveries delivery
            on delivery.candidate_id=job.candidate_id
          where delivery.id=$1::uuid`,
          [sourceNotice.notification_id],
        );
        expect(firstFailure).toEqual({ failure_generation: '1', source_generation: '1' });
        const heldRepeatEvent = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'text'::text)`,
          [heldRepeatEvent, session.id],
        );
        const heldRepeat = await queryOne<typeof first & { readonly proof_status: string }>(
          client,
          captureSql,
          [
            heldRepeatEvent,
            session.id,
            reference,
            referenceFingerprint,
            `hmac-sha256-v1:${'6'.repeat(64)}`,
            null!,
            null!,
          ],
        );
        expect(heldRepeat).toMatchObject({
          candidate_id: first.candidate_id,
          proof_status: 'source_unavailable',
          duplicate_state: 'none',
        });
        const v2Event = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'v2_link'::text)`,
          [v2Event, session.id],
        );
        const followup = await queryOne<typeof first>(client, captureSql, [
          v2Event,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'2'.repeat(64)}`,
          v2Token,
          'b'.repeat(64),
        ]);
        expect(followup).toMatchObject({
          candidate_id: first.candidate_id,
          duplicate_state: 'none',
          request_replayed: false,
        });
        await client.query('select * from app.claim_telegram_onewin_outcome()');
        const staleNotice = await queryOne<{ readonly status: string }>(
          client,
          'select status from app.onewin_telegram_outcome_deliveries where id=$1::uuid',
          [sourceNotice.notification_id],
        );
        expect(staleNotice.status).toBe('cancelled');
        const v2Claim = await queryOne<{
          readonly candidate_id: string;
          readonly lease_token: string;
          readonly source_kind: string;
          readonly v2_token_ciphertext: string | null;
          readonly v2_token_fingerprint: string | null;
        }>(
          client,
          'select candidate_id,lease_token,source_kind,v2_token_ciphertext,v2_token_fingerprint from app.claim_onewin_cbe_bank_lookup_job()',
          [],
        );
        expect(v2Claim).toMatchObject({
          candidate_id: first.candidate_id,
          source_kind: 'v2',
          v2_token_ciphertext: v2Token,
          v2_token_fingerprint: 'b'.repeat(64),
        });
        const repeatTokenEvent = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'v2_link'::text)`,
          [repeatTokenEvent, session.id],
        );
        const repeatedToken = await queryOne<typeof first>(client, captureSql, [
          repeatTokenEvent,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'5'.repeat(64)}`,
          v2Token,
          'b'.repeat(64),
        ]);
        expect(repeatedToken).toMatchObject({
          candidate_id: first.candidate_id,
          duplicate_state: 'none',
          request_replayed: false,
        });
        const sameTokenPayloads = await queryOne<{ readonly count: string }>(
          client,
          `select count(*)::text from app.onewin_cbe_bank_v2_followups
            where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(sameTokenPayloads.count).toBe('1');
        const repeatedTokenReplay = await queryOne<typeof first>(client, captureSql, [
          repeatTokenEvent,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'5'.repeat(64)}`,
          v2Token,
          'b'.repeat(64),
        ]);
        expect(repeatedTokenReplay).toMatchObject({
          candidate_id: first.candidate_id,
          duplicate_state: 'none',
          request_replayed: true,
        });
        const nextV2Event = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'v2_link'::text)`,
          [nextV2Event, session.id],
        );
        const nextV2Token = `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(26)}`;
        const nextFollowup = await queryOne<typeof first>(client, captureSql, [
          nextV2Event,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'3'.repeat(64)}`,
          nextV2Token,
          'd'.repeat(64),
        ]);
        expect(nextFollowup.candidate_id).toBe(first.candidate_id);
        const oldV2Failed = await queryOne<{ readonly outcome: string }>(
          client,
          `select app.complete_onewin_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'unavailable',null,null,null,null,null,null) as outcome`,
          [first.candidate_id, v2Claim.lease_token],
        );
        expect(oldV2Failed.outcome).toBe('retry_wait');
        const latestClaim = await queryOne<{
          readonly candidate_id: string;
          readonly lease_token: string;
          readonly source_kind: string;
          readonly v2_token_ciphertext: string;
          readonly v2_token_fingerprint: string;
        }>(
          client,
          'select candidate_id,lease_token,source_kind,v2_token_ciphertext,v2_token_fingerprint from app.claim_onewin_cbe_bank_lookup_job()',
          [],
        );
        expect(latestClaim).toMatchObject({
          candidate_id: first.candidate_id,
          source_kind: 'v2',
          v2_token_ciphertext: nextV2Token,
          v2_token_fingerprint: 'd'.repeat(64),
        });
        const sourceVerified = await queryOne<{ readonly outcome: string }>(
          client,
          `select app.complete_onewin_cbe_bank_lookup_job(
            $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,2700::bigint,
            clock_timestamp(),$5::text,null) as outcome`,
          [
            first.candidate_id,
            latestClaim.lease_token,
            receiver.id,
            String(receiver.version),
            'c'.repeat(64),
          ],
        );
        expect(sourceVerified.outcome).toBe('verified');
        const observation = await queryOne<{
          readonly source_kind: string;
          readonly amount_minor: string;
        }>(
          client,
          `select source_kind,amount_minor::text as amount_minor
          from app.onewin_cbe_bank_receipt_observations
          where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(observation).toEqual({ source_kind: 'v2', amount_minor: '2700' });
        const replay = await queryOne<typeof first>(client, captureSql, [
          v2Event,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'2'.repeat(64)}`,
          `cbe-bank-v2-token-v1.${'D'.repeat(16)}.${'E'.repeat(22)}.${'F'.repeat(26)}`,
          'b'.repeat(64),
        ]);
        expect(replay).toMatchObject({
          candidate_id: first.candidate_id,
          duplicate_state: 'none',
          request_replayed: true,
        });
        const durable = await queryOne<{ readonly count: string }>(
          client,
          `select count(*)::text from app.onewin_cbe_bank_v2_followups
            where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(durable.count).toBe('2');
        const noMoreLookup = await client.query(
          'select * from app.claim_onewin_cbe_bank_lookup_job()',
        );
        expect(noMoreLookup.rows).toHaveLength(0);
        const evidence = await queryOne<{ readonly id: string }>(
          client,
          `
          insert into app.provider_payment_evidence(
            payment_provider_id,canonical_reference_ciphertext,
            canonical_reference_fingerprint,canonical_reference_masked,
            reference_encryption_key_version,evidence_source,amount_minor,
            occurred_at,matched_receiver_account_id,matched_receiver_account_version,
            evidence_digest,adapter_version,normalization_version,retrieved_at)
          select $1::uuid,$2::text,$3::text,'***AB12',2,
            'provider_receipt_lookup',observation.amount_minor,
            observation.occurred_at,observation.receiver_account_id,
            observation.receiver_account_version,'sha256:onewin-bank-fixture',
            'onewin-sql-fixture','fixture-v1',clock_timestamp()
          from app.onewin_cbe_bank_receipt_observations observation
          where observation.candidate_id=$4::uuid returning id`,
          [provider.id, reference, referenceFingerprint, first.candidate_id],
        );
        await client.query(
          `insert into app.onewin_owner_review_cases(
          payment_session_id,candidate_id,provider_payment_evidence_id,
          reason_code,payment_amount_minor,payment_occurred_at,
          receiver_account_id,receiver_account_version)
          select $1::uuid,$2::uuid,evidence.id,'payment_too_old',
            evidence.amount_minor,evidence.occurred_at,
            evidence.matched_receiver_account_id,evidence.matched_receiver_account_version
          from app.provider_payment_evidence evidence where evidence.id=$3::uuid`,
          [session.id, first.candidate_id, evidence.id],
        );
        const afterReviewEvent = await recordInbound(client, telegramUserId);
        await queryOne<{ readonly payment_session_id: string }>(
          client,
          `select payment_session_id from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_bank'::text,'v2_link'::text)`,
          [afterReviewEvent, session.id],
        );
        const afterReview = await queryOne<typeof first>(client, captureSql, [
          afterReviewEvent,
          session.id,
          reference,
          referenceFingerprint,
          `hmac-sha256-v1:${'4'.repeat(64)}`,
          nextV2Token,
          'e'.repeat(64),
        ]);
        expect(afterReview).toMatchObject({
          candidate_id: first.candidate_id,
          duplicate_state: 'none',
          request_replayed: false,
        });
        const noNewFollowup = await queryOne<{ readonly count: string }>(
          client,
          `select count(*)::text from app.onewin_cbe_bank_v2_followups
             where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(noNewFollowup.count).toBe('2');
        const originalLookup = await queryOne<{ readonly status: string }>(
          client,
          `select status from app.onewin_cbe_bank_lookup_jobs
             where candidate_id=$1::uuid`,
          [first.candidate_id],
        );
        expect(originalLookup.status).toBe('verified');
      } finally {
        await client.query('rollback');
      }
    });
  });
}
