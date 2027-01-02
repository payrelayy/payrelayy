import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client, type QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { fixturePaymentEvent } from './receiver-sms-payment-ledger.suite.js';
import {
  stubPostCutoverPauseHistory,
  walletFixture,
} from './onewin-receiver-sms-settlement.suite.js';
import { createPilotPrerequisites } from './private-live-money-pilot.suite.js';

async function one<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T> {
  const rows = (await client.query<T>(sql, [...values])).rows;
  expect(rows, sql).toHaveLength(1);
  return rows[0]!;
}

let nextUpdateId = 89919190000;
async function menuEvent(client: Client, telegramUserId: string): Promise<string> {
  nextUpdateId += 1;
  return (
    await one<{ inbound_event_id: string }>(
      client,
      `select inbound_event_id from app.record_public_telegram_action_inbound_event(
      $1::bigint,$2::bigint,$2::bigint,$3::text,'en')`,
      [
        String(nextUpdateId),
        telegramUserId,
        `hmac-sha256-v1:${randomUUID().replaceAll('-', '').repeat(2)}`,
      ],
    )
  ).inbound_event_id;
}

async function ensureProtectedReceiver(
  client: Client,
  code: string,
  marker: string,
): Promise<void> {
  await client.query(
    `insert into app.payment_providers(code,display_name,adapter_key)
    values($1::text,$1::text,$1::text)
    on conflict(code) do update set status='active'`,
    [code],
  );
  await client.query(
    `with target as (
      select id from app.payment_providers where code=$1::text
    ), fresh as (
      select target.id,coalesce(max(receiver.version),0)+1 as version
        from target left join app.receiver_accounts receiver
          on receiver.provider_id=target.id group by target.id
    ) insert into app.receiver_accounts(
      provider_id,version,account_holder_name,account_reference_ciphertext,
      account_reference_masked,instructions,rotation_request_id,
      account_reference_fingerprint,protection_profile_version,
      encryption_key_version,fingerprint_key_version)
    select fresh.id,fresh.version,'Synthetic Receiver',
      'receiver-v1.'||$1::text||'.fixture','***9001','{}'::jsonb,
      gen_random_uuid(),$2::text,1,1,1 from fresh
     where not exists (select 1 from app.receiver_accounts existing
       where existing.provider_id=fresh.id and existing.status='active')`,
    [code, marker.repeat(64)],
  );
  await client.query(
    `update app.receiver_accounts receiver set
      account_reference_ciphertext='receiver-v1.'||$1::text||'.fixture',
      account_reference_fingerprint=$2::text,
      account_reference_masked='***9001',
      rotation_request_id=coalesce(receiver.rotation_request_id,gen_random_uuid()),
      protection_profile_version=1,encryption_key_version=1,
      fingerprint_key_version=1
    from app.payment_providers provider
    where receiver.provider_id=provider.id and provider.code=$1::text
      and receiver.status='active'`,
    [code, marker.repeat(64)],
  );
}

async function provisionDisposableCredentials(client: Client): Promise<void> {
  for (const role of [
    'fetanagent_onewin_receiver_sms_settlement_runtime',
    'fetanagent_onewin_cbe_bank_lookup_runtime',
    'fetanagent_onewin_cbe_bank_settlement_runtime',
    'fetanagent_onewin_credit_runtime',
  ]) {
    // Transaction-scoped synthetic passwords, never production credentials.
    await client.query(`alter role ${role} password '${randomUUID()}-fixture'`);
  }
}

export function registerOneWinActivationControlsSqlTests(getClient: () => Client): void {
  describe('1win guarded activation and exact method menu', () => {
    it('keeps queued and delayed proof on the saved ID at each Telegram update while opening the next card', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await createPilotPrerequisites(client);
        await client.query(
          'alter table app.onewin_route_control drop constraint if exists onewin_route_control_preparation_only',
        );
        await client.query(
          'alter table app.onewin_payment_source_controls drop constraint if exists onewin_payment_source_controls_ready_check',
        );
        await client.query(`update app.onewin_route_control
          set enabled=true,cutover_at=clock_timestamp() where singleton`);
        await client.query(`update app.onewin_payment_source_controls
          set ready=true where provider_code in ('telebirr','cbe_birr','cbe_bank')`);
        await client.query(`create temp table onewin_event_test_controls(
          provider_code text primary key,accepting boolean not null) on commit drop`);
        await client.query(`insert into pg_temp.onewin_event_test_controls values
          ('telebirr',true),('cbe_birr',true),('cbe_bank',true)`);
        await client.query(`create or replace function app.public_provider_deposit_controls()
          returns table(provider_code text,accepting boolean)
          language sql security definer set search_path=pg_catalog as $$
            select control.provider_code,control.accepting
              from pg_temp.onewin_event_test_controls control
          $$`);
        await client.query('set local session_replication_role=replica');
        for (const [code, marker] of [
          ['telebirr', 'a'],
          ['cbe_birr', 'b'],
          ['cbe_bank', 'c'],
        ] as const) {
          await ensureProtectedReceiver(client, code, marker);
        }
        await client.query('set local session_replication_role=origin');
        const saveId = async (chat: string, userId: string, change = false): Promise<string> => {
          const begin = await menuEvent(client, chat);
          const first = await menuEvent(client, chat);
          const confirm = await menuEvent(client, chat);
          await one(
            client,
            change
              ? 'select * from app.begin_telegram_onewin_saved_user_id_change($1::uuid)'
              : 'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)',
            [begin],
          );
          const digest = `hmac-sha256-v1:${'d'.repeat(64)}`;
          await one(
            client,
            'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
            [first, userId, digest],
          );
          await one(
            client,
            'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
            [confirm, userId, digest],
          );
          return (
            await one<{ id: string }>(
              client,
              `select selection.id from app.onewin_confirmed_user_ids selection
                join app.inbound_events event
                  on event.id=selection.confirmation_inbound_event_id
               where event.id=$1::uuid`,
              [confirm],
            )
          ).id;
        };
        const chat = '899191999996';
        await one(
          client,
          `select app.set_telegram_deposit_platform_mode_for_event(
            $1::uuid,'onewin') as mode`,
          [await menuEvent(client, chat)],
        );
        const oldId = await saveId(chat, '234567890');
        const oldCardRows = await client.query<{ request_id: string }>(
          'select * from app.admit_telegram_onewin_combined_request($1::uuid)',
          [await menuEvent(client, chat)],
        );
        const oldCard = oldCardRows.rows[0]!.request_id;
        const oldImageEvent = await menuEvent(client, chat);
        const queued = await one<{ request_id: string; media_update_id: string }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'old-id-photo','photo',100,null)`,
          [oldImageEvent, oldCard],
        );
        expect(queued.request_id).toBe(oldCard);
        expect(
          (
            await one<{ status: string }>(
              client,
              'select status from app.onewin_payment_sessions where id=$1::uuid',
              [oldCard],
            )
          ).status,
        ).toBe('proof_pending');
        const newId = await saveId(chat, '345678901', true);
        const newCard = await one<{ request_id: string; selection_id: string }>(
          client,
          'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
          [await menuEvent(client, chat)],
        );
        expect(newCard.request_id).not.toBe(oldCard);
        expect(newCard.selection_id).toBe(newId);
        const newProof = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [await menuEvent(client, chat), newCard.request_id],
        );
        expect(
          (
            await one<{ selection_id: string }>(
              client,
              'select selection_id from app.onewin_payment_sessions where id=$1::uuid',
              [newProof.payment_session_id],
            )
          ).selection_id,
        ).toBe(newId);
        await client.query(
          `update app.telegram_deposit_media_jobs set next_attempt_at=clock_timestamp()
            where telegram_update_id=$1::bigint`,
          [queued.media_update_id],
        );
        const lease = await one<{
          media_update_id: string;
          media_lease_token: string;
        }>(client, 'select * from app.claim_telegram_onewin_deposit_media()');
        expect(lease.media_update_id).toBe(queued.media_update_id);
        const oldCandidate = await one<{ candidate_id: string }>(
          client,
          `select * from app.capture_leased_telegram_onewin_combined_media_candidate(
            $1::bigint,$2::uuid,'telebirr',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text,null,null)`,
          [
            lease.media_update_id,
            lease.media_lease_token,
            `v2.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
            '8'.repeat(64),
            `hmac-sha256-v1:${'f'.repeat(64)}`,
          ],
        );
        const oldBound = await one<{ selection_id: string; request_id: string }>(
          client,
          `select session.selection_id,media.payment_session_id as request_id
             from app.onewin_payment_proof_candidates candidate
             join app.onewin_payment_sessions session
               on session.id=candidate.payment_session_id
             join app.onewin_combined_telegram_media_bindings media
               on media.origin_inbound_event_id=candidate.origin_inbound_event_id
            where candidate.id=$1::uuid`,
          [oldCandidate.candidate_id],
        );
        expect(oldBound).toEqual({ selection_id: oldId, request_id: oldCard });

        const delayedChat = '899191999995';
        await one(
          client,
          `select app.set_telegram_deposit_platform_mode_for_event(
            $1::uuid,'onewin') as mode`,
          [await menuEvent(client, delayedChat)],
        );
        const delayedOldId = await saveId(delayedChat, '456789012');
        const delayedCard = (
          await one<{ request_id: string }>(
            client,
            'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
            [await menuEvent(client, delayedChat)],
          )
        ).request_id;
        const delayedText = await menuEvent(client, delayedChat);
        const delayedNewId = await saveId(delayedChat, '567890123', true);
        const laterCard = (
          await one<{ request_id: string }>(
            client,
            'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
            [await menuEvent(client, delayedChat)],
          )
        ).request_id;
        const laterProof = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [await menuEvent(client, delayedChat), laterCard],
        );
        const earlierProof = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [delayedText, laterCard],
        );
        expect(earlierProof.payment_session_id).toBe(delayedCard);
        expect(laterProof.payment_session_id).toBe(laterCard);
        expect(
          (
            await one<{ selection_id: string }>(
              client,
              'select selection_id from app.onewin_payment_sessions where id=$1::uuid',
              [earlierProof.payment_session_id],
            )
          ).selection_id,
        ).toBe(delayedOldId);
        expect(
          (
            await one<{ selection_id: string }>(
              client,
              'select selection_id from app.onewin_payment_sessions where id=$1::uuid',
              [laterProof.payment_session_id],
            )
          ).selection_id,
        ).toBe(delayedNewId);
        expect(
          (
            await one<{ claims: string }>(
              client,
              'select count(*)::text as claims from app.deposit_payment_claims',
            )
          ).claims,
        ).toBe('0');

        const refreshChat = '899191999994';
        await one(
          client,
          `select app.set_telegram_deposit_platform_mode_for_event(
            $1::uuid,'onewin') as mode`,
          [await menuEvent(client, refreshChat)],
        );
        const refreshOldId = await saveId(refreshChat, '678901234');
        const refreshCard = (
          await one<{ request_id: string }>(
            client,
            'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
            [await menuEvent(client, refreshChat)],
          )
        ).request_id;
        const refreshDelayedProof = await menuEvent(client, refreshChat);
        const refreshNewId = await saveId(refreshChat, '789012345', true);
        const refreshProofEvent = await menuEvent(client, refreshChat);
        const refreshProof = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [refreshProofEvent, refreshCard],
        );
        const derived = await one<{
          selection_id: string;
          derived_from_request_id: string;
          same_opening: boolean;
          same_receiver: boolean;
        }>(
          client,
          `select session.selection_id,session.derived_from_request_id,
             session.opened_at=original.opened_at
               and session.payment_deadline_at=original.payment_deadline_at
               as same_opening,
             session.receiver_account_id=original.receiver_account_id
               and session.receiver_account_version=original.receiver_account_version
               as same_receiver
           from app.onewin_payment_sessions session
           join app.onewin_payment_sessions original
             on original.id=session.derived_from_request_id
          where session.id=$1::uuid`,
          [refreshProof.payment_session_id],
        );
        expect(derived).toEqual({
          selection_id: refreshNewId,
          derived_from_request_id: refreshCard,
          same_opening: true,
          same_receiver: true,
        });
        const derivedRequest = (
          await one<{ payment_session_id: string }>(
            client,
            `select request.payment_session_id
              from app.onewin_combined_requests request
              join app.onewin_payment_sessions session
                on session.id=request.payment_session_id
             where session.derived_from_request_id=$1::uuid`,
            [refreshCard],
          )
        ).payment_session_id;
        const refreshReplay = await one<{
          payment_session_id: string;
          already_bound: boolean;
        }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [refreshProofEvent, derivedRequest],
        );
        expect(refreshReplay).toMatchObject({
          payment_session_id: refreshProof.payment_session_id,
          already_bound: true,
        });
        const refreshOlder = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'telebirr','text')`,
          [refreshDelayedProof, derivedRequest],
        );
        expect(refreshOlder.payment_session_id).toBe(refreshCard);
        expect(
          (
            await one<{ selection_id: string }>(
              client,
              'select selection_id from app.onewin_payment_sessions where id=$1::uuid',
              [refreshOlder.payment_session_id],
            )
          ).selection_id,
        ).toBe(refreshOldId);
        const derivedMediaEvent = await menuEvent(client, refreshChat);
        const derivedMedia = await one<{
          request_id: string;
          newly_enqueued: boolean;
        }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'derived-id-photo','photo',100,null)`,
          [derivedMediaEvent, derivedRequest],
        );
        expect(derivedMedia.request_id).not.toBe(refreshCard);
        expect(derivedMedia.newly_enqueued).toBe(true);
        const derivedMediaReplay = await one<{
          request_id: string;
          newly_enqueued: boolean;
        }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'derived-id-photo','photo',100,null)`,
          [derivedMediaEvent, derivedMedia.request_id],
        );
        expect(derivedMediaReplay).toMatchObject({
          request_id: derivedMedia.request_id,
          newly_enqueued: false,
        });

        const bankChat = '899191999993';
        await one(
          client,
          `select app.set_telegram_deposit_platform_mode_for_event(
            $1::uuid,'onewin') as mode`,
          [await menuEvent(client, bankChat)],
        );
        const bankOldId = await saveId(bankChat, '890123456');
        const bankOldCard = (
          await one<{ request_id: string }>(
            client,
            'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
            [await menuEvent(client, bankChat)],
          )
        ).request_id;
        const bankReference = '9'.repeat(64);
        const bankProofEvent = await menuEvent(client, bankChat);
        const bankReserved = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'cbe_bank','text')`,
          [bankProofEvent, bankOldCard],
        );
        const bankCiphertext = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`;
        const bankHmac = `hmac-sha256-v1:${'e'.repeat(64)}`;
        // The disposable post-cutover fixture omits the older Bank intake
        // relation; the real production migration already created it.
        await client.query(`create table if not exists app.cbe_bank_deposit_candidates(
          reference_fingerprint text)`);
        const bankCandidate = await one<{ candidate_id: string }>(
          client,
          `select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text,null,null)`,
          [
            bankProofEvent,
            bankReserved.payment_session_id,
            bankCiphertext,
            bankReference,
            bankHmac,
          ],
        );
        expect(bankReserved.payment_session_id).not.toBe(bankOldCard);
        expect(
          await one<{ combined_parent_session_id: string; selection_id: string }>(
            client,
            `select combined_parent_session_id,selection_id
                 from app.onewin_payment_sessions where id=$1::uuid`,
            [bankReserved.payment_session_id],
          ),
        ).toEqual({ combined_parent_session_id: bankOldCard, selection_id: bankOldId });
        const bankNewId = await saveId(bankChat, '901234567', true);
        const bankNewCard = await one<{ request_id: string; selection_id: string }>(
          client,
          'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
          [await menuEvent(client, bankChat)],
        );
        expect(bankNewCard.selection_id).toBe(bankNewId);
        expect(bankNewCard.request_id).not.toBe(bankOldCard);
        const v2Event = await menuEvent(client, bankChat);
        const followup = await one<{ payment_session_id: string; provider_code: string }>(
          client,
          'select * from app.reserve_telegram_onewin_combined_v2_followup($1::uuid,$2::text)',
          [v2Event, bankReference],
        );
        expect(followup).toMatchObject({
          payment_session_id: bankReserved.payment_session_id,
          provider_code: 'cbe_bank',
        });
        const v2Captured = await one<{ candidate_id: string }>(
          client,
          `select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            v2Event,
            followup.payment_session_id,
            bankCiphertext,
            bankReference,
            bankHmac,
            `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(32)}`,
            'f'.repeat(64),
          ],
        );
        expect(v2Captured.candidate_id).toBe(bankCandidate.candidate_id);
        expect(
          (
            await one<{ selection_id: string }>(
              client,
              'select selection_id from app.onewin_payment_sessions where id=$1::uuid',
              [followup.payment_session_id],
            )
          ).selection_id,
        ).toBe(bankOldId);
        const noPrior = await client.query(
          'select * from app.reserve_telegram_onewin_combined_v2_followup($1::uuid,$2::text)',
          [await menuEvent(client, bankChat), '7'.repeat(64)],
        );
        expect(noPrior.rows).toHaveLength(0);
        await client.query('savepoint terminal_bank_followup');
        await client.query(
          `update app.onewin_payment_sessions set status='review',
            status_changed_at=clock_timestamp(),updated_at=clock_timestamp()
            where id=$1::uuid`,
          [bankReserved.payment_session_id],
        );
        await expect(
          client.query(
            'select * from app.reserve_telegram_onewin_combined_v2_followup($1::uuid,$2::text)',
            [await menuEvent(client, bankChat), bankReference],
          ),
        ).rejects.toThrow('Support review');
        await client.query('rollback to savepoint terminal_bank_followup');
        const bankImageEvent = await menuEvent(client, bankChat);
        const bankImage = await one<{ media_update_id: string }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'bank-v2-photo','photo',100,null)`,
          [bankImageEvent, bankNewCard.request_id],
        );
        await client.query(
          `update app.telegram_deposit_media_jobs set next_attempt_at=clock_timestamp()
            where telegram_update_id=$1::bigint`,
          [bankImage.media_update_id],
        );
        const bankLease = await one<{
          media_update_id: string;
          media_lease_token: string;
        }>(client, 'select * from app.claim_telegram_onewin_deposit_media()');
        expect(bankLease.media_update_id).toBe(bankImage.media_update_id);
        await client.query('savepoint bank_media_followup');
        await expect(
          client.query(
            `select * from app.capture_leased_telegram_onewin_combined_media_candidate(
              $1::bigint,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
              2::smallint,2::smallint,$5::text,null,null)`,
            [
              bankLease.media_update_id,
              bankLease.media_lease_token,
              bankCiphertext,
              bankReference,
              bankHmac,
            ],
          ),
        ).rejects.toThrow('Support review');
        await client.query('rollback to savepoint bank_media_followup');
        await client.query(
          `update app.onewin_payment_sessions set status='review',
            status_changed_at=clock_timestamp(),updated_at=clock_timestamp()
            where id=$1::uuid`,
          [bankReserved.payment_session_id],
        );
        const nextAfterReview = await one<{ request_id: string; selection_id: string }>(
          client,
          'select * from app.admit_telegram_onewin_combined_request($1::uuid) limit 1',
          [await menuEvent(client, bankChat)],
        );
        expect(nextAfterReview.request_id).not.toBe(bankNewCard.request_id);
        expect(nextAfterReview.selection_id).toBe(bankNewId);
        expect(
          (
            await one<{ claims: string }>(
              client,
              'select count(*)::text as claims from app.deposit_payment_claims',
            )
          ).claims,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });
    it('freezes a combined card, binds an alternate source after Off, and keeps leased media on the original route', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await createPilotPrerequisites(client);
        await client.query(
          'alter table app.onewin_route_control drop constraint if exists onewin_route_control_preparation_only',
        );
        await client.query(
          'alter table app.onewin_payment_source_controls drop constraint if exists onewin_payment_source_controls_ready_check',
        );
        await client.query(`update app.onewin_route_control
          set enabled=true,cutover_at=clock_timestamp() where singleton`);
        await client.query(`update app.onewin_payment_source_controls
          set ready=true where provider_code in ('telebirr','cbe_birr','cbe_bank')`);
        await client.query(`create temp table onewin_combined_test_controls(
          provider_code text primary key,accepting boolean not null) on commit drop`);
        await client.query(`insert into pg_temp.onewin_combined_test_controls values
          ('telebirr',true),('cbe_birr',true),('cbe_bank',true)`);
        await client.query(`create or replace function app.public_provider_deposit_controls()
          returns table(provider_code text,accepting boolean)
          language sql security definer set search_path=pg_catalog as $$
            select control.provider_code,control.accepting
              from pg_temp.onewin_combined_test_controls control
          $$`);
        await client.query('set local session_replication_role=replica');
        for (const [code, marker] of [
          ['telebirr', 'a'],
          ['cbe_birr', 'b'],
          ['cbe_bank', 'c'],
        ] as const) {
          await ensureProtectedReceiver(client, code, marker);
        }
        await client.query('set local session_replication_role=origin');
        const telegramUserId = '899191999997';
        const choice = await menuEvent(client, telegramUserId);
        expect(
          (
            await one<{ mode: string }>(
              client,
              `select app.set_telegram_deposit_platform_mode_for_event(
                $1::uuid,'onewin') as mode`,
              [choice],
            )
          ).mode,
        ).toBe('onewin');
        const begin = await menuEvent(client, telegramUserId);
        const first = await menuEvent(client, telegramUserId);
        const confirm = await menuEvent(client, telegramUserId);
        await one(client, 'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)', [
          begin,
        ]);
        const digest = `hmac-sha256-v1:${'d'.repeat(64)}`;
        await one(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [first, '234567890', digest],
        );
        await one(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [confirm, '234567890', digest],
        );
        const beforeCardEvent = await menuEvent(client, telegramUserId);
        const cardEvent = await menuEvent(client, telegramUserId);
        const card = await client.query<{
          admitted: boolean;
          request_id: string;
          provider_code: string;
          already_processed: boolean;
        }>('select * from app.admit_telegram_onewin_combined_request($1::uuid)', [cardEvent]);
        expect(card.rows.map((row) => row.provider_code)).toEqual([
          'telebirr',
          'cbe_birr',
          'cbe_bank',
        ]);
        expect(card.rows.every((row) => row.admitted && !row.already_processed)).toBe(true);
        const requestId = card.rows[0]!.request_id;
        expect(card.rows.every((row) => row.request_id === requestId)).toBe(true);
        await client.query('savepoint before_card_proof');
        await expect(
          client.query(
            `select * from app.reserve_telegram_onewin_combined_proof_event(
              $1::uuid,$2::uuid,'telebirr','text')`,
            [beforeCardEvent, requestId],
          ),
        ).rejects.toThrow('Open a new 1win Deposit');
        await client.query('rollback to savepoint before_card_proof');
        await client.query('savepoint before_card_media');
        await expect(
          client.query(
            `select * from app.enqueue_telegram_onewin_combined_media(
              $1::uuid,$2::uuid,'old-photo','photo',100,null)`,
            [beforeCardEvent, requestId],
          ),
        ).rejects.toThrow('Open a new 1win Deposit');
        await client.query('rollback to savepoint before_card_media');
        const replay = await client.query<{ already_processed: boolean; request_id: string }>(
          'select * from app.admit_telegram_onewin_combined_request($1::uuid)',
          [cardEvent],
        );
        expect(replay.rows).toHaveLength(3);
        expect(
          replay.rows.every((row) => row.already_processed && row.request_id === requestId),
        ).toBe(true);
        const before = await one<{ claims: string; intents: string }>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_intents) as intents`,
        );
        await client.query(`update pg_temp.onewin_combined_test_controls
          set accepting=false where provider_code='cbe_birr'`);
        await client.query(`update app.onewin_payment_source_controls
          set ready=false where provider_code='cbe_birr'`);
        const proofEvent = await menuEvent(client, telegramUserId);
        const proof = await one<{
          payment_session_id: string;
          provider_code: string;
          submission_review_required: boolean;
          already_bound: boolean;
        }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','text')`,
          [proofEvent, requestId],
        );
        expect(proof.provider_code).toBe('cbe_birr');
        expect(proof.payment_session_id).not.toBe(requestId);
        expect(proof.submission_review_required).toBe(true);
        expect(proof.already_bound).toBe(false);
        const repeated = await one<typeof proof>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','text')`,
          [proofEvent, requestId],
        );
        expect(repeated.payment_session_id).toBe(proof.payment_session_id);
        expect(repeated.already_bound).toBe(true);
        const descriptor = await one<{
          request_id: string;
          status: string;
        }>(
          client,
          `select * from app.describe_active_telegram_onewin_combined_request(
            $1::bigint,$1::bigint)`,
          [telegramUserId],
        );
        expect(descriptor).toMatchObject({ request_id: requestId, status: 'proof_pending' });
        const followup = await one<{ payment_session_id: string }>(
          client,
          `select * from app.reserve_telegram_onewin_combined_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','text')`,
          [await menuEvent(client, telegramUserId), requestId],
        );
        expect(followup.payment_session_id).toBe(proof.payment_session_id);
        const mediaEvent = await menuEvent(client, telegramUserId);
        const queued = await one<{
          accepted: boolean;
          newly_enqueued: boolean;
          media_update_id: string;
        }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'combined-test-photo','photo',100,null)`,
          [mediaEvent, requestId],
        );
        expect(queued).toMatchObject({ accepted: true, newly_enqueued: true });
        await client.query(
          `update app.telegram_deposit_media_jobs
            set next_attempt_at=clock_timestamp()
            where telegram_update_id=$1::bigint`,
          [queued.media_update_id],
        );
        const queuedState = await one<{
          status: string;
          due: boolean;
          combined_bound: boolean;
          earlier_onewin: string;
        }>(
          client,
          `select job.status,job.next_attempt_at<=clock_timestamp() as due,
            exists (select 1 from app.onewin_combined_telegram_media_bindings binding
              where binding.telegram_update_id=job.telegram_update_id) as combined_bound,
            (select count(*)::text from app.telegram_deposit_media_jobs earlier
              where earlier.private_chat_id=job.private_chat_id
                and earlier.telegram_update_id<job.telegram_update_id
                and earlier.status in ('pending','leased')) as earlier_onewin
          from app.telegram_deposit_media_jobs job
          where job.telegram_update_id=$1::bigint`,
          [queued.media_update_id],
        );
        expect(queuedState).toEqual({
          status: 'pending',
          due: true,
          combined_bound: true,
          earlier_onewin: '0',
        });
        expect(
          (await client.query('select * from app.claim_telegram_deposit_media()')).rows,
        ).toHaveLength(0);
        const changed = await one<{ platform_code: string }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [await menuEvent(client, telegramUserId)],
        );
        expect(changed.platform_code).toBe('kemerbet');
        const lease = await one<{
          media_update_id: string;
          media_lease_token: string;
        }>(client, 'select * from app.claim_telegram_onewin_deposit_media()');
        expect(lease.media_update_id).toBe(queued.media_update_id);
        const replayedMedia = await one<{
          accepted: boolean;
          newly_enqueued: boolean;
          media_update_id: string;
        }>(
          client,
          `select * from app.enqueue_telegram_onewin_combined_media(
            $1::uuid,$2::uuid,'combined-test-photo','photo',100,null)`,
          [mediaEvent, requestId],
        );
        expect(replayedMedia).toMatchObject({
          accepted: true,
          newly_enqueued: false,
          media_update_id: lease.media_update_id,
        });
        const candidate = await one<{ candidate_id: string; proof_status: string }>(
          client,
          `select * from app.capture_leased_telegram_onewin_combined_media_candidate(
            $1::bigint,$2::uuid,'cbe_birr',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text,null,null)`,
          [
            lease.media_update_id,
            lease.media_lease_token,
            `v2.cbe_birr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
            'e'.repeat(64),
            `hmac-sha256-v1:${'f'.repeat(64)}`,
          ],
        );
        expect(candidate.candidate_id).toMatch(/^[0-9a-f-]{36}$/u);
        expect(candidate.proof_status).toBe('review_pending');
        const after = await one<typeof before>(
          client,
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_intents) as intents`,
        );
        expect(after).toEqual(before);
      } finally {
        await client.query('rollback');
      }
    });
    it('installs the shared one-use guard while route and credentials remain Off', async () => {
      const client = getClient();
      const row = await one<{
        route_on: boolean;
        profile_ready: boolean;
        credentials_ready: boolean;
        claim_guard: boolean;
        active_policy: string;
        catalog_available: boolean;
      }>(
        client,
        `select
        (select enabled from app.onewin_route_control where singleton) as route_on,
        (select profile_ready from app.onewin_credit_transport_control
          where singleton) as profile_ready,
        app.onewin_runtime_credentials_ready() as credentials_ready,
        exists(select 1 from pg_catalog.pg_trigger
          where tgrelid='app.deposit_payment_claims'::regclass
            and tgname='deposit_payment_claims_block_onewin_paid_review'
            and tgenabled='O') as claim_guard,
        (select count(*)::text from app.onewin_deposit_amount_policies
          where status='active' and minimum_amount_minor=10000
            and maximum_amount_minor=2500000) as active_policy,
        (select accepting from app.public_deposit_registry_onewin_v2()
          where entry_kind='platform' and code='onewin') as catalog_available`,
      );
      expect(row).toEqual({
        route_on: false,
        profile_ready: false,
        credentials_ready: false,
        claim_guard: true,
        active_policy: '1',
        catalog_available: false,
      });
      await client.query('begin');
      try {
        await client.query('savepoint no_credentials');
        await expect(
          client.query('select app.set_onewin_profile_ready($1::uuid,true)', [randomUUID()]),
        ).rejects.toThrow('not granted');
        await client.query('rollback to savepoint no_credentials');
      } finally {
        await client.query('rollback');
      }
    });

    it('round-trips Owner CAS and shows only the currently safe 1, 2, then 3 methods', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        await client.query(
          `update app.onewin_payment_sessions set status='completed'
          where id=$1::uuid`,
          [fixture.session.id],
        );
        await client.query(`create temp table onewin_method_test_controls(
          provider_code text primary key,accepting boolean not null) on commit drop`);
        await client.query(`insert into pg_temp.onewin_method_test_controls
          values ('telebirr',false),('cbe_birr',true),('cbe_bank',false)`);
        await client.query(`create or replace function app.public_provider_deposit_controls()
          returns table(provider_code text,accepting boolean)
          language sql security definer set search_path=pg_catalog as $$
            select control.provider_code,control.accepting
              from pg_temp.onewin_method_test_controls control
          $$`);
        await client.query('set local session_replication_role=replica');
        await ensureProtectedReceiver(client, 'cbe_birr', 'a');
        await client.query('set local session_replication_role=origin');
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        await provisionDisposableCredentials(client);
        expect(
          (
            await one<{ ready: boolean }>(
              client,
              'select app.set_onewin_profile_ready($1::uuid,true) as ready',
              [randomUUID()],
            )
          ).ready,
        ).toBe(true);
        const owner = await one<{ auth_user_id: string }>(
          client,
          `select auth_user_id from app.admin_users
            where role='owner' and status='active' limit 1`,
        );
        const initial = await one<{
          enabled: boolean;
          changed_at: Date;
          readiness_code: string;
        }>(client, 'select * from app.get_owner_onewin_route_control($1::uuid)', [
          owner.auth_user_id,
        ]);
        expect(initial).toMatchObject({ enabled: false, readiness_code: 'ready' });
        const catalogBefore = await one<{ accepting: boolean }>(
          client,
          `select accepting from app.public_deposit_registry_onewin_v2()
            where entry_kind='platform' and code='onewin'`,
        );
        expect(catalogBefore.accepting).toBe(false);
        const onRequest = randomUUID();
        const expected = initial.changed_at.toISOString();
        expect(
          (
            await one<{ enabled: boolean }>(
              client,
              `select app.set_owner_onewin_route_control(
            $1::uuid,$2::uuid,true,$3::timestamptz) as enabled`,
              [owner.auth_user_id, onRequest, expected],
            )
          ).enabled,
        ).toBe(true);
        const catalogOn = await one<{ accepting: boolean }>(
          client,
          `select accepting from app.public_deposit_registry_onewin_v2()
            where entry_kind='platform' and code='onewin'`,
        );
        expect(catalogOn.accepting).toBe(true);
        expect(
          (
            await one<{ enabled: boolean }>(
              client,
              `select app.set_owner_onewin_route_control(
            $1::uuid,$2::uuid,true,$3::timestamptz) as enabled`,
              [owner.auth_user_id, onRequest, expected],
            )
          ).enabled,
        ).toBe(true);
        await client.query('savepoint stale_owner');
        await expect(
          client.query(
            `select app.set_owner_onewin_route_control(
          $1::uuid,$2::uuid,false,$3::timestamptz)`,
            [owner.auth_user_id, randomUUID(), expected],
          ),
        ).rejects.toThrow('refresh before saving');
        await client.query('rollback to savepoint stale_owner');
        const first = await one<{ available_provider_codes: string[] }>(
          client,
          'select available_provider_codes from app.get_telegram_onewin_menu($1::uuid)',
          [await menuEvent(client, fixture.telegramUserId)],
        );
        expect(first.available_provider_codes).toEqual(['cbe_birr']);
        await client.query('set local session_replication_role=replica');
        await ensureProtectedReceiver(client, 'telebirr', 'b');
        await ensureProtectedReceiver(client, 'cbe_bank', 'c');
        await client.query('set local session_replication_role=origin');
        const second = await one<{ available_provider_codes: string[] }>(
          client,
          'select available_provider_codes from app.get_telegram_onewin_menu($1::uuid)',
          [await menuEvent(client, fixture.telegramUserId)],
        );
        expect(second.available_provider_codes).toEqual(['cbe_birr']);
        await client.query(`update pg_temp.onewin_method_test_controls
          set accepting=true where provider_code='telebirr'`);
        const third = await one<{ available_provider_codes: string[] }>(
          client,
          'select available_provider_codes from app.get_telegram_onewin_menu($1::uuid)',
          [await menuEvent(client, fixture.telegramUserId)],
        );
        expect(third.available_provider_codes).toEqual(['telebirr', 'cbe_birr']);
        await client.query(`update pg_temp.onewin_method_test_controls
          set accepting=true where provider_code='cbe_bank'`);
        const fourth = await one<{ available_provider_codes: string[] }>(
          client,
          'select available_provider_codes from app.get_telegram_onewin_menu($1::uuid)',
          [await menuEvent(client, fixture.telegramUserId)],
        );
        expect(fourth.available_provider_codes).toEqual(['telebirr', 'cbe_birr', 'cbe_bank']);
        const current = await one<{ changed_at: Date }>(
          client,
          'select changed_at from app.get_owner_onewin_route_control($1::uuid)',
          [owner.auth_user_id],
        );
        expect(
          (
            await one<{ enabled: boolean }>(
              client,
              `select app.set_owner_onewin_route_control(
            $1::uuid,$2::uuid,false,$3::timestamptz) as enabled`,
              [owner.auth_user_id, randomUUID(), current.changed_at.toISOString()],
            )
          ).enabled,
        ).toBe(false);
        const stopped = await one<{ available_provider_codes: string[] }>(
          client,
          'select available_provider_codes from app.get_telegram_onewin_menu($1::uuid)',
          [await menuEvent(client, fixture.telegramUserId)],
        );
        expect(stopped.available_provider_codes).toEqual([]);
        const catalogAfter = await one<{ accepting: boolean }>(
          client,
          `select accepting from app.public_deposit_registry_onewin_v2()
            where entry_kind='platform' and code='onewin'`,
        );
        expect(catalogAfter.accepting).toBe(false);
      } finally {
        await client.query('rollback');
      }
    });

    it('selects KemerBet without changing an unresolved 1win session or its claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const privileges = await one<{
          runtime_execute: boolean;
          public_execute: boolean;
          service_execute: boolean;
        }>(
          client,
          `select has_function_privilege('fetanagent_player_actions_runtime',
            'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)', 'EXECUTE') as runtime_execute,
            exists(select 1 from pg_proc proc
              cross join lateral aclexplode(proc.proacl) acl
              where proc.oid='app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)'::regprocedure
                and acl.grantee=0 and acl.privilege_type='EXECUTE') as public_execute,
            has_function_privilege('service_role',
            'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)', 'EXECUTE') as service_execute`,
        );
        expect(privileges).toEqual({
          runtime_execute: true,
          public_execute: false,
          service_execute: false,
        });
        const first = await walletFixture(client, 0);
        const paymentEventId = await fixturePaymentEvent(
          client,
          first.paymentFingerprint,
          new Date(Date.now() - 20_000).toISOString(),
          'cbe_birr',
          9900,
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
          'select payment_provider_id,receiver_account_id,receiver_account_version,occurred_at,amount_minor,event_body_digest from app.receiver_sms_payment_events where id=$1::uuid',
          [paymentEventId],
        );
        const evidence = await one<{ id: string }>(
          client,
          "insert into app.provider_payment_evidence(payment_provider_id,canonical_reference_ciphertext,canonical_reference_fingerprint,canonical_reference_masked,reference_encryption_key_version,evidence_source,provider_final_status,amount_minor,currency_code,occurred_at,matched_receiver_account_id,matched_receiver_account_version,evidence_digest,adapter_version,normalization_version,retrieved_at) values($1::uuid,$2::text,$3::text,'***AB12',2,'receiver_sms','completed',$4::bigint,'ETB',$5::timestamptz,$6::uuid,$7::integer,$8::text,'receiver-sms-paired-phone-v1','receiver-sms-v1',clock_timestamp()) returning id",
          [
            event.payment_provider_id,
            first.proofCiphertext,
            first.paymentFingerprint,
            event.amount_minor,
            event.occurred_at,
            event.receiver_account_id,
            event.receiver_account_version,
            event.event_body_digest,
          ],
        );
        // A rolled-back fixture for a prior KemerBet one-use claim.
        await client.query('set local session_replication_role=replica');
        await client.query(
          'insert into app.deposit_payment_claims(deposit_intent_id,provider_payment_evidence_id,verification_attempt_id) values(gen_random_uuid(),$1::uuid,gen_random_uuid())',
          [evidence.id],
        );
        await client.query('set local session_replication_role=origin');

        const duplicate = await walletFixture(client, 0, first.paymentFingerprint);
        expect(duplicate.candidate.proof_status).toBe('duplicate_review');
        const candidate = await one<{ duplicate_state: string }>(
          client,
          'select duplicate_state from app.onewin_payment_proof_candidates where id=$1::uuid',
          [duplicate.candidate.candidate_id],
        );
        expect(candidate.duplicate_state).toBe('already_claimed');
        await client.query(
          'alter table app.onewin_payment_sessions enable trigger onewin_payment_session_guard',
        );
        const before = await one<{ claims: string; reviews: string }>(
          client,
          'select (select count(*)::text from app.deposit_payment_claims) as claims,(select count(*)::text from app.onewin_owner_review_cases) as reviews',
        );
        expect(
          (
            await one<{ eligible: boolean }>(
              client,
              'select app.onewin_duplicate_session_return_eligible($1::uuid) as eligible',
              [duplicate.session.id],
            )
          ).eligible,
        ).toBe(false);
        const blocked = await one<{ state: string; platform_code: string }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [await menuEvent(client, duplicate.telegramUserId)],
        );
        expect(blocked).toMatchObject({
          state: 'selected_with_pending_onewin',
          platform_code: 'kemerbet',
        });

        const notice = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(notice.outcome_code).toBe('duplicate_payment');
        await one<{ completed: boolean }>(
          client,
          "select app.complete_telegram_onewin_outcome($1::uuid,$2::uuid,'sent',177::bigint) as completed",
          [notice.notification_id, notice.lease_token],
        );
        expect(
          (
            await one<{ eligible: boolean }>(
              client,
              'select app.onewin_duplicate_session_return_eligible($1::uuid) as eligible',
              [duplicate.session.id],
            )
          ).eligible,
        ).toBe(true);
        const selectionEventId = await menuEvent(client, duplicate.telegramUserId);
        const selected = await one<{
          state: string;
          platform_code: string;
          already_processed: boolean;
        }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [selectionEventId],
        );
        expect(selected).toMatchObject({
          state: 'cancelled',
          platform_code: 'kemerbet',
          already_processed: false,
        });
        const replay = await one<{
          state: string;
          platform_code: string;
          already_processed: boolean;
        }>(
          client,
          'select * from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [selectionEventId],
        );
        expect(replay).toMatchObject({
          state: 'cancelled',
          platform_code: 'kemerbet',
          already_processed: true,
        });
        const after = await one<{
          duplicate_status: string;
          first_status: string;
          claims: string;
          reviews: string;
        }>(
          client,
          'select (select status from app.onewin_payment_sessions where id=$1::uuid) as duplicate_status,(select status from app.onewin_payment_sessions where id=$2::uuid) as first_status,(select count(*)::text from app.deposit_payment_claims) as claims,(select count(*)::text from app.onewin_owner_review_cases) as reviews',
          [duplicate.session.id, first.session.id],
        );
        expect(after).toEqual({
          duplicate_status: 'cancelled',
          first_status: 'proof_pending',
          claims: before.claims,
          reviews: before.reviews,
        });
        const firstChoice = await one<{ state: string; platform_code: string }>(
          client,
          'select state,platform_code from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [await menuEvent(client, first.telegramUserId)],
        );
        expect(firstChoice).toMatchObject({
          state: 'selected_with_pending_onewin',
          platform_code: 'kemerbet',
        });
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps a first-contact KemerBet photo on its original route after a later choice', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const telegramUserId = '899191999991';
        const firstContactUpdateId = String(++nextUpdateId);
        const noIdentity = await one<{ count: string }>(
          client,
          `select count(*)::text as count from app.telegram_identities
            where telegram_user_id=$1::bigint`,
          [telegramUserId],
        );
        expect(noIdentity.count).toBe('0');
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [telegramUserId, firstContactUpdateId],
            )
          ).mode,
        ).toBe('kemerbet');
        const firstMedia = await one<{ accepted: boolean; newly_enqueued: boolean }>(
          client,
          `select * from app.enqueue_telegram_kemerbet_deposit_media(
            $1::bigint,$2::bigint,'first-contact-photo','photo',100,null,null)`,
          [firstContactUpdateId, telegramUserId],
        );
        expect(firstMedia).toEqual({ accepted: true, newly_enqueued: true });
        const binding = await one<{ customer_identity_id: string | null }>(
          client,
          `select customer_identity_id from app.telegram_kemerbet_media_bindings
            where telegram_update_id=$1::bigint`,
          [firstContactUpdateId],
        );
        expect(binding.customer_identity_id).toBeNull();

        await client.query('savepoint delayed_older_selection');
        const delayedChoice = await one<{ inbound_event_id: string }>(
          client,
          `select inbound_event_id from app.record_public_telegram_action_inbound_event(
            $1::bigint,$2::bigint,$2::bigint,$3::text,'en')`,
          [
            String(BigInt(firstContactUpdateId) - 1n),
            telegramUserId,
            `hmac-sha256-v1:${randomUUID().replaceAll('-', '').repeat(2)}`,
          ],
        );
        await client.query(
          `select app.set_telegram_deposit_platform_mode_for_event($1::uuid,'onewin')`,
          [delayedChoice.inbound_event_id],
        );
        await expect(
          client.query(
            'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint)',
            [telegramUserId, firstContactUpdateId],
          ),
        ).rejects.toThrow('first-contact Telegram proof platform conflicts');
        await client.query('rollback to savepoint delayed_older_selection');
        await client.query('release savepoint delayed_older_selection');

        const delayedMediaUpdateId = String(++nextUpdateId);
        const laterChoice = await menuEvent(client, telegramUserId);
        expect(
          (
            await one<{ mode: string }>(
              client,
              `select app.set_telegram_deposit_platform_mode_for_event(
                $1::uuid,'onewin') as mode`,
              [laterChoice],
            )
          ).mode,
        ).toBe('onewin');
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [telegramUserId, firstContactUpdateId],
            )
          ).mode,
        ).toBe('kemerbet');
        const replay = await one<{ accepted: boolean; newly_enqueued: boolean }>(
          client,
          `select * from app.enqueue_telegram_kemerbet_deposit_media(
            $1::bigint,$2::bigint,'first-contact-photo','photo',100,null,null)`,
          [firstContactUpdateId, telegramUserId],
        );
        expect(replay).toEqual({ accepted: true, newly_enqueued: false });
        const delayedMedia = await one<{ accepted: boolean; newly_enqueued: boolean }>(
          client,
          `select * from app.enqueue_telegram_kemerbet_deposit_media(
            $1::bigint,$2::bigint,'delayed-first-photo','photo',100,null,null)`,
          [delayedMediaUpdateId, telegramUserId],
        );
        expect(delayedMedia).toEqual({ accepted: true, newly_enqueued: true });
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [telegramUserId, delayedMediaUpdateId],
            )
          ).mode,
        ).toBe('kemerbet');

        await client.query(
          `update app.telegram_deposit_media_jobs
             set next_attempt_at=pg_catalog.clock_timestamp()-interval '1 second'
           where telegram_update_id=$1::bigint`,
          [firstContactUpdateId],
        );
        const leased = await one<{ media_update_id: string; media_lease_token: string }>(
          client,
          'select media_update_id::text,media_lease_token::text from app.claim_telegram_deposit_media()',
        );
        expect(leased.media_update_id).toBe(firstContactUpdateId);
        expect(
          (
            await one<{ accepted: boolean }>(
              client,
              `select app.complete_telegram_deposit_media(
                $1::bigint,$2::uuid,'complete') as accepted`,
              [firstContactUpdateId, leased.media_lease_token],
            )
          ).accepted,
        ).toBe(true);
        await client.query(
          `update app.telegram_deposit_media_jobs
             set completed_at=pg_catalog.clock_timestamp()-interval '8 days'
           where telegram_update_id=$1::bigint`,
          [firstContactUpdateId],
        );
        await client.query('select * from app.claim_telegram_deposit_media()');
        expect(
          (
            await one<{ count: string }>(
              client,
              `select count(*)::text as count from app.telegram_deposit_media_jobs
                 where telegram_update_id=$1::bigint`,
              [firstContactUpdateId],
            )
          ).count,
        ).toBe('0');
        expect(
          (
            await one<{ count: string }>(
              client,
              `select count(*)::text as count from app.telegram_kemerbet_media_bindings
                 where telegram_update_id=$1::bigint`,
              [firstContactUpdateId],
            )
          ).count,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('accepts a delayed typed KemerBet proof before a newly recorded first 1win choice', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const telegramUserId = '899191999992';
        const olderProofEvent = await menuEvent(client, telegramUserId);
        const olderProof = await one<{ telegram_update_id: string; customer_identity_id: string }>(
          client,
          `select telegram_update_id::text,customer_identity_id
             from app.inbound_events where id=$1::uuid`,
          [olderProofEvent],
        );
        const laterChoice = await menuEvent(client, telegramUserId);
        await client.query(
          `select app.set_telegram_deposit_platform_mode_for_event($1::uuid,'onewin')`,
          [laterChoice],
        );
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [telegramUserId, olderProof.telegram_update_id],
            )
          ).mode,
        ).toBe('kemerbet');
        await client.query(`create table app.test_first_choice_typed_candidate (
          origin_inbound_event_id uuid not null,
          origin_identity_id uuid not null,
          platform_id uuid not null,
          provider_code text not null,
          reference_fingerprint text not null
        )`);
        await client.query(`create trigger test_first_choice_typed_platform_guard
          before insert on app.test_first_choice_typed_candidate
          for each row execute function app.guard_telegram_proof_platform_at_submission()`);
        const platform = await one<{ id: string }>(
          client,
          `select id from app.platforms where code='kemerbet'`,
        );
        await client.query(
          `insert into app.test_first_choice_typed_candidate(
            origin_inbound_event_id,origin_identity_id,platform_id,
            provider_code,reference_fingerprint)
            values($1::uuid,$2::uuid,$3::uuid,'cbe_birr',$4::text)`,
          [
            olderProofEvent,
            olderProof.customer_identity_id,
            platform.id,
            randomUUID().replaceAll('-', '').repeat(2),
          ],
        );
        expect(
          (
            await one<{ count: string }>(
              client,
              'select count(*)::text as count from app.test_first_choice_typed_candidate',
            )
          ).count,
        ).toBe('1');
      } finally {
        await client.query('rollback');
      }
    });

    it('binds old and new Telegram proof updates to their own selected platform', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const newCustomerTelegramId = '899191999991';
        const existingIdentity = await one<{ count: string }>(
          client,
          `select count(*)::text as count from app.telegram_identities
            where telegram_user_id=$1::bigint`,
          [newCustomerTelegramId],
        );
        expect(existingIdentity.count).toBe('0');
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [newCustomerTelegramId, String(nextUpdateId + 1)],
            )
          ).mode,
        ).toBe('kemerbet');
        const fixture = await walletFixture(client, 0);
        const identity = await one<{ id: string }>(
          client,
          `select identity.id from app.customer_identities identity
             join app.telegram_identities telegram_identity
               on telegram_identity.customer_identity_id=identity.id
            where telegram_identity.telegram_user_id=$1::bigint`,
          [fixture.telegramUserId],
        );
        const oldUpdate = await menuEvent(client, fixture.telegramUserId);
        const oldUpdateId = await one<{ telegram_update_id: string }>(
          client,
          'select telegram_update_id::text from app.inbound_events where id=$1::uuid',
          [oldUpdate],
        );
        const firstMode = await one<{ selected_update_id: string }>(
          client,
          `select selected_update_id::text from app.telegram_deposit_platform_modes
            where customer_identity_id=$1::uuid`,
          [identity.id],
        );
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.telegram_deposit_platform_at_update($1::uuid,$2::bigint) as mode',
              [identity.id, oldUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('onewin');
        const routeProbePrivileges = await one<{
          runtime_execute: boolean;
          public_execute: boolean;
        }>(
          client,
          `select has_function_privilege('fetanagent_player_actions_runtime',
              'app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)','EXECUTE')
              as runtime_execute,
              has_function_privilege('anon',
              'app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)','EXECUTE')
              as public_execute`,
        );
        expect(routeProbePrivileges).toEqual({ runtime_execute: true, public_execute: false });
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [fixture.telegramUserId, oldUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('onewin');
        // This disposable fixture creates its first choice after migration;
        // model the production backfill to check ambiguous earlier history.
        await client.query(`alter table app.telegram_deposit_platform_selection_events
          disable trigger telegram_deposit_platform_selection_events_immutable`);
        await client.query(
          `update app.telegram_deposit_platform_selection_events
             set is_backfilled=true where customer_identity_id=$1::uuid`,
          [identity.id],
        );
        await client.query(`alter table app.telegram_deposit_platform_selection_events
          enable trigger telegram_deposit_platform_selection_events_immutable`);
        await client.query('savepoint prehistory_unknown');
        await expect(
          client.query(
            'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint)',
            [fixture.telegramUserId, String(BigInt(firstMode.selected_update_id) - 1n)],
          ),
        ).rejects.toThrow('earlier Telegram proof platform cannot be established');
        await client.query('rollback to savepoint prehistory_unknown');
        await client.query('release savepoint prehistory_unknown');

        const choice = await menuEvent(client, fixture.telegramUserId);
        const switched = await one<{ state: string; platform_code: string }>(
          client,
          'select state,platform_code from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)',
          [choice],
        );
        expect(switched).toEqual({
          state: 'selected_with_pending_onewin',
          platform_code: 'kemerbet',
        });
        const descriptor = await one<{ status: string; platform_code: string }>(
          client,
          'select status,platform_code from app.describe_active_telegram_onewin_payment_session($1::bigint,$1::bigint)',
          [fixture.telegramUserId],
        );
        expect(descriptor).toEqual({ status: 'proof_pending', platform_code: 'kemerbet' });
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.telegram_deposit_platform_at_update($1::uuid,$2::bigint) as mode',
              [identity.id, oldUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('onewin');

        const newUpdate = await menuEvent(client, fixture.telegramUserId);
        const newUpdateId = await one<{ telegram_update_id: string }>(
          client,
          'select telegram_update_id::text from app.inbound_events where id=$1::uuid',
          [newUpdate],
        );
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.telegram_deposit_platform_at_update($1::uuid,$2::bigint) as mode',
              [identity.id, newUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('kemerbet');
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [fixture.telegramUserId, oldUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('onewin');
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [fixture.telegramUserId, newUpdateId.telegram_update_id],
            )
          ).mode,
        ).toBe('kemerbet');
        const unsavedNextUpdateId = String(BigInt(newUpdateId.telegram_update_id) + 1n);
        expect(
          (
            await one<{ mode: string }>(
              client,
              'select app.probe_telegram_deposit_platform_for_update($1::bigint,$1::bigint,$2::bigint) as mode',
              [fixture.telegramUserId, unsavedNextUpdateId],
            )
          ).mode,
        ).toBe('kemerbet');
        expect(
          (
            await one<{ count: string }>(
              client,
              `select count(*)::text as count from app.inbound_events
            where telegram_update_id=$1::bigint`,
              [unsavedNextUpdateId],
            )
          ).count,
        ).toBe('0');
        await client.query('savepoint wrong_onewin_proof');
        await expect(
          client.query(
            `select * from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','text')`,
            [newUpdate, fixture.session.id],
          ),
        ).rejects.toThrow('does not belong to 1win');
        await client.query('rollback to savepoint wrong_onewin_proof');
        await client.query('release savepoint wrong_onewin_proof');

        await client.query('savepoint unbound_kemerbet_media');
        await expect(
          client.query(
            `select * from app.enqueue_telegram_deposit_media(
            $1::bigint,$2::bigint,'fixture-file-a','photo',100,null,null)`,
            [newUpdateId.telegram_update_id, fixture.telegramUserId],
          ),
        ).rejects.toThrow('does not match its platform');
        await client.query('rollback to savepoint unbound_kemerbet_media');
        await client.query('release savepoint unbound_kemerbet_media');
        const queued = await one<{ accepted: boolean; newly_enqueued: boolean }>(
          client,
          `select * from app.enqueue_telegram_kemerbet_deposit_media(
            $1::bigint,$2::bigint,'fixture-file-a','photo',100,null,null)`,
          [newUpdateId.telegram_update_id, fixture.telegramUserId],
        );
        expect(queued).toEqual({ accepted: true, newly_enqueued: true });
        const replay = await one<typeof queued>(
          client,
          `select * from app.enqueue_telegram_kemerbet_deposit_media(
            $1::bigint,$2::bigint,'fixture-file-a','photo',100,null,null)`,
          [newUpdateId.telegram_update_id, fixture.telegramUserId],
        );
        expect(replay).toEqual({ accepted: true, newly_enqueued: false });
        const bindings = await one<{ kemerbet: string; onewin: string }>(
          client,
          `select (select count(*)::text from app.telegram_kemerbet_media_bindings
              where telegram_update_id=$1::bigint) as kemerbet,
                  (select count(*)::text from app.onewin_telegram_media_bindings
              where telegram_update_id=$1::bigint) as onewin`,
          [newUpdateId.telegram_update_id],
        );
        expect(bindings).toEqual({ kemerbet: '1', onewin: '0' });

        // The post-cutover fixture omits the older CBE Bank table. Exercise
        // the same guard against its column shape (which has no provider_code).
        await client.query(`create table app.cbe_bank_deposit_candidates (
          origin_inbound_event_id uuid not null,
          origin_identity_id uuid not null,
          platform_id uuid not null,
          reference_fingerprint text not null
        )`);
        await client.query(`create trigger cbe_bank_candidate_platform_at_submission
          before insert on app.cbe_bank_deposit_candidates
          for each row execute function app.guard_telegram_proof_platform_at_submission()`);
        const bankEvent = await menuEvent(client, fixture.telegramUserId);
        await client.query(
          `insert into app.cbe_bank_deposit_candidates(
          origin_inbound_event_id,origin_identity_id,platform_id,reference_fingerprint
        ) values($1::uuid,$2::uuid,$3::uuid,$4::text)`,
          [
            bankEvent,
            identity.id,
            fixture.prerequisite.platformId,
            randomUUID().replaceAll('-', '').repeat(2),
          ],
        );
        const bankGuarded = await one<{ count: string }>(
          client,
          'select count(*)::text as count from app.cbe_bank_deposit_candidates',
        );
        expect(bankGuarded.count).toBe('1');

        await client.query(`create table app.test_switch_receiver_candidate (
          origin_inbound_event_id uuid not null,
          origin_identity_id uuid not null,
          platform_id uuid not null,
          provider_code text not null,
          reference_fingerprint text not null
        )`);
        await client.query(`create trigger test_receiver_platform_at_submission
          before insert on app.test_switch_receiver_candidate
          for each row execute function app.guard_telegram_proof_platform_at_submission()`);
        const duplicateEvent = await menuEvent(client, fixture.telegramUserId);
        await client.query('savepoint cross_platform_reference');
        await expect(
          client.query(
            `insert into app.test_switch_receiver_candidate(
              origin_inbound_event_id,origin_identity_id,platform_id,
              provider_code,reference_fingerprint
            ) values($1::uuid,$2::uuid,$3::uuid,'cbe_birr',$4::text)`,
            [
              duplicateEvent,
              identity.id,
              fixture.prerequisite.platformId,
              fixture.paymentFingerprint,
            ],
          ),
        ).rejects.toThrow('already has a 1win proof');
        await client.query('rollback to savepoint cross_platform_reference');
        await client.query('release savepoint cross_platform_reference');
      } finally {
        await client.query('rollback');
      }
    });

    it('requires a durable 1win media binding before the shared queue insert', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        const proofOnly = await menuEvent(client, fixture.telegramUserId);
        const proofOnlyId = await one<{ telegram_update_id: string }>(
          client,
          'select telegram_update_id::text from app.inbound_events where id=$1::uuid',
          [proofOnly],
        );
        await one(
          client,
          `select * from app.bind_telegram_onewin_proof_event(
            $1::uuid,$2::uuid,'cbe_birr','photo')`,
          [proofOnly, fixture.session.id],
        );
        await client.query('savepoint proof_only_legacy_enqueue');
        await expect(
          client.query(
            `select * from app.enqueue_telegram_deposit_media(
            $1::bigint,$2::bigint,'fixture-file-b','photo',100,null,null)`,
            [proofOnlyId.telegram_update_id, fixture.telegramUserId],
          ),
        ).rejects.toThrow('does not match its platform');
        await client.query('rollback to savepoint proof_only_legacy_enqueue');
        await client.query('release savepoint proof_only_legacy_enqueue');

        const mediaEvent = await menuEvent(client, fixture.telegramUserId);
        const mediaId = await one<{ telegram_update_id: string }>(
          client,
          'select telegram_update_id::text from app.inbound_events where id=$1::uuid',
          [mediaEvent],
        );
        const queued = await one<{
          accepted: boolean;
          newly_enqueued: boolean;
          payment_session_id: string;
        }>(
          client,
          `select accepted,newly_enqueued,payment_session_id
             from app.enqueue_telegram_onewin_deposit_media(
               $1::uuid,$2::uuid,'cbe_birr','fixture-file-c','photo',100,null)`,
          [mediaEvent, fixture.session.id],
        );
        expect(queued).toEqual({
          accepted: true,
          newly_enqueued: true,
          payment_session_id: fixture.session.id,
        });
        const replay = await one<typeof queued>(
          client,
          `select accepted,newly_enqueued,payment_session_id
             from app.enqueue_telegram_onewin_deposit_media(
               $1::uuid,$2::uuid,'cbe_birr','fixture-file-c','photo',100,null)`,
          [mediaEvent, fixture.session.id],
        );
        expect(replay).toEqual({ ...queued, newly_enqueued: false });
        const boundJob = await one<{ bound: string; job: string }>(
          client,
          `select (select count(*)::text from app.onewin_telegram_media_bindings
              where telegram_update_id=$1::bigint) as bound,
                  (select count(*)::text from app.telegram_deposit_media_jobs
              where telegram_update_id=$1::bigint) as job`,
          [mediaId.telegram_update_id],
        );
        expect(boundJob).toEqual({ bound: '1', job: '1' });
        await client.query(
          `update app.telegram_deposit_media_jobs
             set next_attempt_at=pg_catalog.clock_timestamp()-interval '1 second'
           where telegram_update_id=$1::bigint`,
          [mediaId.telegram_update_id],
        );
        const leased = await one<{ media_update_id: string; media_lease_token: string }>(
          client,
          'select media_update_id::text,media_lease_token::text from app.claim_telegram_onewin_deposit_media()',
        );
        expect(leased.media_update_id).toBe(mediaId.telegram_update_id);
        expect(
          (
            await one<{ accepted: boolean }>(
              client,
              `select app.complete_telegram_deposit_media(
                $1::bigint,$2::uuid,'complete') as accepted`,
              [mediaId.telegram_update_id, leased.media_lease_token],
            )
          ).accepted,
        ).toBe(true);
        await client.query(
          `update app.telegram_deposit_media_jobs
             set completed_at=pg_catalog.clock_timestamp()-interval '8 days'
           where telegram_update_id=$1::bigint`,
          [mediaId.telegram_update_id],
        );
        await client.query('select * from app.claim_telegram_deposit_media()');
        const afterRetention = await one<{ bound: string; job: string }>(
          client,
          `select (select count(*)::text from app.onewin_telegram_media_bindings
              where telegram_update_id=$1::bigint) as bound,
                  (select count(*)::text from app.telegram_deposit_media_jobs
              where telegram_update_id=$1::bigint) as job`,
          [mediaId.telegram_update_id],
        );
        expect(afterRetention).toEqual({ bound: '0', job: '0' });
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps the profile and notifier until a paid Owner case has its final notice', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 0);
        await stubPostCutoverPauseHistory(client);
        await fixturePaymentEvent(
          client,
          fixture.paymentFingerprint,
          new Date(Date.now() - 4 * 60_000).toISOString(),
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
        const review = await one<{ id: string; status: string }>(
          client,
          `select id,status from app.onewin_owner_review_cases
            where candidate_id=$1::uuid`,
          [fixture.candidate.candidate_id],
        );
        expect(review.status).toBe('open');
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        await provisionDisposableCredentials(client);
        expect(
          (
            await one<{ ready: boolean }>(
              client,
              'select app.set_onewin_profile_ready($1::uuid,true) as ready',
              [randomUUID()],
            )
          ).ready,
        ).toBe(true);
        const drainRequest = randomUUID();
        await one<{ armed: boolean }>(
          client,
          'select app.arm_onewin_credit_release_drain($1::uuid) as armed',
          [drainRequest],
        );
        const stopSql = await readFile(
          new URL('../../../infra/sql/production-onewin-profile-stop-drained.sql', import.meta.url),
          'utf8',
        );
        async function stopGate(): Promise<string> {
          const row = await one<QueryResultRow>(client, stopSql);
          return String(Object.values(row)[0]);
        }
        expect(await stopGate()).toBe('blocked');
        await client.query('savepoint open_case_stop');
        await expect(
          client.query('select app.set_onewin_profile_ready($1::uuid,false)', [randomUUID()]),
        ).rejects.toThrow('still has work');
        await client.query('rollback to savepoint open_case_stop');
        const first = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(first.outcome_code).toBe('review_needed');
        expect(
          (
            await one<{ completed: boolean }>(
              client,
              `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',171::bigint) as completed`,
              [first.notification_id, first.lease_token],
            )
          ).completed,
        ).toBe(true);
        const actor = await one<{ id: string }>(
          client,
          `select id from app.admin_users where role='owner' and status='active'
            limit 1`,
        );
        await client.query(
          `update app.onewin_owner_review_cases
          set status='resolved',resolution_code='rejected',
              resolved_at=clock_timestamp(),resolved_by_admin_id=$2::uuid,
              rejection_reason='Payment held after Owner review'
          where id=$1::uuid`,
          [review.id, actor.id],
        );
        expect(await stopGate()).toBe('blocked');
        await client.query('savepoint final_notice_missing');
        await expect(
          client.query('select app.set_onewin_profile_ready($1::uuid,false)', [randomUUID()]),
        ).rejects.toThrow('still has work');
        await client.query('rollback to savepoint final_notice_missing');
        const finalNotice = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(finalNotice.outcome_code).toBe('rejected');
        expect(
          (
            await one<{ completed: boolean }>(
              client,
              `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',172::bigint) as completed`,
              [finalNotice.notification_id, finalNotice.lease_token],
            )
          ).completed,
        ).toBe(true);
        expect(await stopGate()).toBe('ready');
        expect(
          (
            await one<{ ready: boolean }>(
              client,
              'select app.set_onewin_profile_ready($1::uuid,false) as ready',
              [randomUUID()],
            )
          ).ready,
        ).toBe(false);
        expect(
          (
            await one<{ status: string }>(
              client,
              'select status from app.onewin_payment_sessions where id=$1::uuid',
              [fixture.session.id],
            )
          ).status,
        ).toBe('review');
        expect(
          (
            await one<{ disarmed: boolean }>(
              client,
              'select app.disarm_onewin_credit_release_drain($1::uuid) as disarmed',
              [drainRequest],
            )
          ).disarmed,
        ).toBe(true);
        // A later protected release uses a new request ID. It must perform
        // the transition again, never replay the prior ready=true receipt.
        expect(
          (
            await one<{ ready: boolean }>(
              client,
              'select app.set_onewin_profile_ready($1::uuid,true) as ready',
              [randomUUID()],
            )
          ).ready,
        ).toBe(true);
        expect(
          (
            await one<{ profile_ready: boolean }>(
              client,
              `select profile_ready from app.onewin_credit_transport_control
            where singleton`,
            )
          ).profile_ready,
        ).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });

    it('stops an unverified missing-source session only after its exact Support notice', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await walletFixture(client, 7);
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
            await one<{ terminal: boolean }>(
              client,
              `select app.onewin_unverified_session_terminal_for_stop(
            $1::uuid) as terminal`,
              [fixture.session.id],
            )
          ).terminal,
        ).toBe(false);
        const support = await one<{
          notification_id: string;
          lease_token: string;
          outcome_code: string;
        }>(client, 'select * from app.claim_telegram_onewin_sms_source_unavailable()');
        expect(support.outcome_code).toBe('sms_source_unavailable');
        expect(
          (
            await one<{ completed: boolean }>(
              client,
              `select app.complete_telegram_onewin_outcome(
            $1::uuid,$2::uuid,'sent',173::bigint) as completed`,
              [support.notification_id, support.lease_token],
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
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        await provisionDisposableCredentials(client);
        await one<{ ready: boolean }>(
          client,
          'select app.set_onewin_profile_ready($1::uuid,true) as ready',
          [randomUUID()],
        );
        await one<{ armed: boolean }>(
          client,
          'select app.arm_onewin_credit_release_drain($1::uuid) as armed',
          [randomUUID()],
        );
        expect(
          (
            await one<{ ready: boolean }>(
              client,
              'select app.set_onewin_profile_ready($1::uuid,false) as ready',
              [randomUUID()],
            )
          ).ready,
        ).toBe(false);
        expect(
          (
            await one<{ status: string }>(
              client,
              'select status from app.onewin_payment_sessions where id=$1::uuid',
              [fixture.session.id],
            )
          ).status,
        ).toBe('proof_pending');
      } finally {
        await client.query('rollback');
      }
    });

    it('retires active dedicated logins, then reprovisions them on a guarded restart', async () => {
      const client = getClient();
      const host = process.env.SQL_INTEGRATION_POST_CUTOVER_POSTGRES_HOST;
      const administratorPassword = process.env.SQL_INTEGRATION_POSTGRES_PASSWORD;
      expect(host).toBeTruthy();
      expect(administratorPassword).toBeTruthy();
      const passwords = {
        lookup: randomUUID().replaceAll('-', '').repeat(2),
        bank_settlement: randomUUID().replaceAll('-', '').repeat(2),
        sms_settlement: randomUUID().replaceAll('-', '').repeat(2),
        credit: randomUUID().replaceAll('-', '').repeat(2),
      };
      const enable = fileURLToPath(
        new URL(
          '../../../infra/sql/production-onewin-worker-credentials-enable.sql',
          import.meta.url,
        ),
      );
      const retire = fileURLToPath(
        new URL(
          '../../../infra/sql/production-onewin-worker-credentials-retire.sql',
          import.meta.url,
        ),
      );
      function runProtectedSql(path: string, variables: Record<string, string> = {}): void {
        const result = spawnSync(
          'psql',
          [
            '-X',
            '--quiet',
            '--set=ON_ERROR_STOP=1',
            ...Object.entries(variables).map(([name, value]) => `--set=${name}_password=${value}`),
            `--file=${path}`,
          ],
          {
            encoding: 'utf8',
            timeout: 20_000,
            env: {
              ...process.env,
              PGHOST: host!,
              PGPORT: '5432',
              PGDATABASE: 'postgres',
              PGUSER: 'postgres',
              PGPASSWORD: administratorPassword!,
              PGSSLMODE: 'disable',
              PGAPPNAME: 'onewin_credential_lifecycle_fixture',
            },
          },
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
      }
      const workerRole = 'fetanagent_onewin_credit_runtime';
      const worker = () =>
        new Client({
          application_name: 'onewin_retirement_test_worker',
          database: 'postgres',
          host: host!,
          password: passwords.credit,
          port: 5432,
          ssl: false,
          user: workerRole,
        });
      let liveWorker: Client | undefined;
      let restartedWorker: Client | undefined;
      try {
        runProtectedSql(enable, passwords);
        liveWorker = worker();
        liveWorker.on('error', () => {});
        await liveWorker.connect();
        expect(
          (await one<{ role_name: string }>(liveWorker, 'select current_user as role_name'))
            .role_name,
        ).toBe(workerRole);
        expect(
          (
            await one<{ sessions: string }>(
              client,
              `select count(*)::text as sessions from pg_catalog.pg_stat_activity
            where usename=$1::text`,
              [workerRole],
            )
          ).sessions,
        ).toBe('1');
        runProtectedSql(retire);
        expect(
          (
            await one<{ retired: string }>(
              client,
              `select count(*)::text as retired from pg_catalog.pg_roles role
            join pg_catalog.pg_authid secret on secret.oid=role.oid
            where role.rolname like 'fetanagent_onewin_%_runtime'
              and role.rolname in (
                'fetanagent_onewin_cbe_bank_lookup_runtime',
                'fetanagent_onewin_cbe_bank_settlement_runtime',
                'fetanagent_onewin_receiver_sms_settlement_runtime',
                'fetanagent_onewin_credit_runtime')
              and not role.rolcanlogin and secret.rolpassword is null`,
            )
          ).retired,
        ).toBe('4');
        expect(
          (
            await one<{ sessions: string }>(
              client,
              `select count(*)::text as sessions from pg_catalog.pg_stat_activity
            where usename=$1::text`,
              [workerRole],
            )
          ).sessions,
        ).toBe('0');
        runProtectedSql(enable, passwords);
        restartedWorker = worker();
        restartedWorker.on('error', () => {});
        await restartedWorker.connect();
        expect(
          (await one<{ role_name: string }>(restartedWorker, 'select current_user as role_name'))
            .role_name,
        ).toBe(workerRole);
      } finally {
        await liveWorker?.end().catch(() => {});
        await restartedWorker?.end().catch(() => {});
        await client.query(
          `select pg_catalog.pg_terminate_backend(pid,5000)
          from pg_catalog.pg_stat_activity where usename=$1::text`,
          [workerRole],
        );
        for (const role of [
          'fetanagent_onewin_cbe_bank_lookup_runtime',
          'fetanagent_onewin_cbe_bank_settlement_runtime',
          'fetanagent_onewin_receiver_sms_settlement_runtime',
          'fetanagent_onewin_credit_runtime',
        ]) {
          await client.query(`alter role ${role} login password null valid until 'infinity'`);
        }
      }
    }, 30_000);
  });
}
