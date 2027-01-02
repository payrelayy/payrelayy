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

async function one<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T> {
  const rows = (await client.query<T>(sql, [...values])).rows;
  expect(rows).toHaveLength(1);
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

    it('returns a delivered, globally claimed duplicate to KemerBet but keeps other holds', async () => {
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
          state: 'blocked_payment_session',
          platform_code: 'onewin',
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
          state: 'blocked_payment_session',
          platform_code: 'onewin',
        });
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
