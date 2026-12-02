import { randomUUID } from 'node:crypto';

import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { createPilotPrerequisites } from './private-live-money-pilot.suite.js';

let nextUpdate = 0n;
function telegramNumber(prefix: bigint): string {
  nextUpdate += 1n;
  return String(prefix + BigInt(`0x${randomUUID().replaceAll('-', '').slice(0, 10)}`) + nextUpdate);
}

async function asPlayer<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly string[],
): Promise<readonly T[]> {
  await client.query('set local role fetanagent_player_actions');
  try {
    return (await client.query<T>(sql, [...values])).rows;
  } finally {
    await client.query('reset role');
  }
}

async function inbound(client: Client, telegramId: string): Promise<string> {
  const rows = await asPlayer<{ inbound_event_id: string }>(
    client,
    `select inbound_event_id from app.record_public_telegram_action_inbound_event(
      $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
    [telegramNumber(700000000000n), telegramId, `hmac-sha256-v1:${'a'.repeat(64)}`],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.inbound_event_id;
}

async function customerForEvent(client: Client, eventId: string): Promise<string> {
  const result = await client.query<{ customer_id: string }>(
    `select identity.customer_id from app.inbound_events event
       join app.customer_identities identity on identity.id = event.customer_identity_id
      where event.id = $1::uuid`,
    [eventId],
  );
  return result.rows[0]!.customer_id;
}

async function grantStagedReferralFunctions(client: Client): Promise<void> {
  // This grant rolls back with each test transaction. The live predecessor keeps
  // it absent until the replacement API is healthy.
  await client.query(`grant execute on function app.capture_telegram_referral(uuid,text),
    app.get_telegram_referral_snapshot(uuid),
    app.preview_telegram_referral_payout(uuid),
    app.request_telegram_referral_payout(uuid,text)
    to fetanagent_player_actions`);
}

export function registerReferralRewardsSqlTests(
  getClient: () => Client,
  getOwnerAuthUserId: () => string,
): void {
  describe('referral rewards', () => {
    it('keeps the customer grant absent during the predecessor handoff', async () => {
      const result = await getClient().query<{ granted: boolean }>(
        `select pg_catalog.has_function_privilege('fetanagent_player_actions',
          'app.capture_telegram_referral(uuid,text)','EXECUTE') as granted`,
      );
      expect(result.rows[0]?.granted).toBe(false);
    });

    it('stops new captures and rewards while off without retroactively earning after reactivation', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await grantStagedReferralFunctions(client);
        await createPilotPrerequisites(client);
        const inviterEvent = await inbound(client, telegramNumber(800000000000n));
        const inviterCustomer = await customerForEvent(client, inviterEvent);
        const snapshot = await asPlayer<{ result: { code: string; enabled: boolean } }>(
          client,
          'select app.get_telegram_referral_snapshot($1::uuid) as result',
          [inviterEvent],
        );
        expect(snapshot[0]!.result.enabled).toBe(true);
        const code = snapshot[0]!.result.code;
        const firstEvent = await inbound(client, telegramNumber(900000000000n));
        const first = await asPlayer<{ accepted: boolean }>(
          client,
          'select app.capture_telegram_referral($1::uuid,$2::text) as accepted',
          [firstEvent, code],
        );
        expect(first[0]!.accepted).toBe(true);
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          await client.query('select app.set_owner_referral_enabled($1::uuid,false)', [
            getOwnerAuthUserId(),
          ]);
        } finally {
          await client.query('reset session authorization');
        }
        const pausedSnapshot = await asPlayer<{ result: { enabled: boolean } }>(
          client,
          'select app.get_telegram_referral_snapshot($1::uuid) as result',
          [inviterEvent],
        );
        expect(pausedSnapshot[0]!.result.enabled).toBe(false);
        const secondEvent = await inbound(client, telegramNumber(900000000000n));
        const blocked = await asPlayer<{ accepted: boolean }>(
          client,
          'select app.capture_telegram_referral($1::uuid,$2::text) as accepted',
          [secondEvent, code],
        );
        expect(blocked[0]!.accepted).toBe(false);
        const firstCustomer = await customerForEvent(client, firstEvent);
        await client.query(
          "select app.record_referral_first_deposit($1::uuid,'automatic',$2::uuid,2500,clock_timestamp())",
          [firstCustomer, randomUUID()],
        );
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          await client.query('select app.set_owner_referral_enabled($1::uuid,true)', [
            getOwnerAuthUserId(),
          ]);
        } finally {
          await client.query('reset session authorization');
        }
        await client.query(
          "select app.record_referral_first_deposit($1::uuid,'automatic',$2::uuid,2500,clock_timestamp())",
          [firstCustomer, randomUUID()],
        );
        const accepted = await asPlayer<{ accepted: boolean }>(
          client,
          'select app.capture_telegram_referral($1::uuid,$2::text) as accepted',
          [secondEvent, code],
        );
        expect(accepted[0]!.accepted).toBe(true);
        await client.query(
          "select app.record_referral_first_deposit($1::uuid,'automatic',$2::uuid,2500,clock_timestamp())",
          [await customerForEvent(client, secondEvent), randomUUID()],
        );
        const earned = await client.query<{ count: string }>(
          'select count(*)::text from app.referral_rewards where inviter_customer_id = $1::uuid',
          [inviterCustomer],
        );
        expect(earned.rows[0]!.count).toBe('1');
      } finally {
        await client.query('rollback');
        await client.query('reset session authorization');
      }
    });

    it('uses only the first confirmed deposit, snapshots future reward changes, and reserves manual payout once', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        await grantStagedReferralFunctions(client);
        const fixture = await createPilotPrerequisites(client);
        const privacy = await client.query<{
          player_table_denied: boolean;
          owner_table_denied: boolean;
          recorder_denied: boolean;
        }>(`select
          not pg_catalog.has_table_privilege('fetanagent_player_actions',
            'app.referral_rewards','SELECT') as player_table_denied,
          not pg_catalog.has_table_privilege('fetanagent_owner_control',
            'app.referral_rewards','SELECT') as owner_table_denied,
          not pg_catalog.has_function_privilege('fetanagent_player_actions',
            'app.record_referral_first_deposit(uuid,text,uuid,bigint,timestamptz)',
            'EXECUTE') as recorder_denied`);
        expect(privacy.rows[0]).toEqual({
          player_table_denied: true,
          owner_table_denied: true,
          recorder_denied: true,
        });
        const creditTablesBefore = await client.query<{ claims: string; jobs: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        const existingInviteeEvent = await inbound(client, telegramNumber(900000000000n));
        const inviterTelegramId = telegramNumber(800000000000n);
        const inviterEvent = await inbound(client, inviterTelegramId);
        const inviterCustomer = await customerForEvent(client, inviterEvent);
        const link = await asPlayer<{ result: { code: string } }>(
          client,
          'select app.get_telegram_referral_snapshot($1::uuid) as result',
          [inviterEvent],
        );
        const code = link[0]!.result.code;
        expect(code).toMatch(/^[0-9a-f]{32}$/u);
        const self = await asPlayer<{ accepted: boolean }>(
          client,
          'select app.capture_telegram_referral($1::uuid,$2::text) as accepted',
          [inviterEvent, code],
        );
        expect(self[0]!.accepted).toBe(false);

        const invitees: { customer: string; event: string }[] = [];
        for (let i = 0; i < 4; i += 1) {
          const event =
            i === 0 ? existingInviteeEvent : await inbound(client, telegramNumber(900000000000n));
          const capture = await asPlayer<{ accepted: boolean }>(
            client,
            'select app.capture_telegram_referral($1::uuid,$2::text) as accepted',
            [event, code],
          );
          expect(capture[0]!.accepted).toBe(true);
          invitees.push({ customer: await customerForEvent(client, event), event });
        }

        const record = (index: number, amount: number) =>
          client.query(
            'select app.record_referral_first_deposit($1::uuid,$2::text,$3::uuid,$4::bigint,clock_timestamp())',
            [invitees[index]!.customer, 'automatic', randomUUID(), amount],
          );
        await record(0, 2499);
        await record(0, 2500);
        await record(1, 2500);
        await client.query(
          "update app.referral_settings set reward_amount_minor = 1200 where key = 'default'",
        );
        await record(2, 2500);
        await record(3, 2500);
        const earned = await client.query<{ amount: string; count: string }>(
          `select coalesce(sum(amount_minor),0)::text as amount,count(*)::text as count
             from app.referral_rewards where inviter_customer_id = $1::uuid`,
          [inviterCustomer],
        );
        expect(earned.rows).toEqual([{ amount: '3400', count: '3' }]);

        const identity = await client.query<{ customer_identity_id: string }>(
          'select customer_identity_id from app.inbound_events where id = $1::uuid',
          [inviterEvent],
        );
        await client.query(
          `insert into app.telegram_player_selections(
             telegram_identity_id,player_account_id,origin_inbound_event_id,selected_at)
           values($1::uuid,$2::uuid,$3::uuid,clock_timestamp())`,
          [identity.rows[0]!.customer_identity_id, fixture.playerAccountIds[0], inviterEvent],
        );
        const preview = await asPlayer<{
          result: {
            status: string;
            amountMinor: string;
            playerId: string;
            confirmationToken: string;
          };
        }>(client, 'select app.preview_telegram_referral_payout($1::uuid) as result', [
          inviterEvent,
        ]);
        expect(preview[0]!.result).toMatchObject({
          status: 'ready',
          amountMinor: '3400',
          playerId: fixture.playerIds[0],
        });
        const requestEvent = await inbound(client, inviterTelegramId);
        const request = await asPlayer<{ result: { status: string; playerId: string } }>(
          client,
          'select app.request_telegram_referral_payout($1::uuid,$2::text) as result',
          [requestEvent, preview[0]!.result.confirmationToken],
        );
        expect(request[0]!.result).toMatchObject({
          status: 'pending',
          playerId: fixture.playerIds[0],
        });
        const repeatedEvent = await inbound(client, inviterTelegramId);
        const repeated = await asPlayer<{
          result: { status: string; amountMinor: string; playerId: string };
        }>(client, 'select app.request_telegram_referral_payout($1::uuid,$2::text) as result', [
          repeatedEvent,
          preview[0]!.result.confirmationToken,
        ]);
        expect(repeated[0]!.result).toMatchObject({
          status: 'pending',
          amountMinor: '3400',
          playerId: fixture.playerIds[0],
        });
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          const ownerQueue = await client.query<{
            result: { requests: { telegramId: string; playerId: string; amountMinor: string }[] };
          }>('select app.get_owner_referral_dashboard($1::uuid) as result', [getOwnerAuthUserId()]);
          expect(ownerQueue.rows[0]!.result.requests).toContainEqual(
            expect.objectContaining({
              telegramId: inviterTelegramId,
              playerId: fixture.playerIds[0],
              amountMinor: '3400',
            }),
          );
        } finally {
          await client.query('reset session authorization');
        }

        await client.query(
          `update app.telegram_player_selections set player_account_id = $2::uuid,
             origin_inbound_event_id = $3::uuid,selected_at = clock_timestamp()
           where telegram_identity_id = $1::uuid`,
          [identity.rows[0]!.customer_identity_id, fixture.playerAccountIds[1], requestEvent],
        );
        const pending = await asPlayer<{
          result: { pendingPlayerId: string; pendingMinor: string };
        }>(client, 'select app.get_telegram_referral_snapshot($1::uuid) as result', [requestEvent]);
        expect(pending[0]!.result).toMatchObject({
          pendingPlayerId: fixture.playerIds[0],
          pendingMinor: '3400',
        });
        const requestId = (
          await client.query<{ id: string }>(
            'select id from app.referral_payout_requests where origin_inbound_event_id = $1::uuid',
            [requestEvent],
          )
        ).rows[0]!.id;
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          const disabled = await client.query<{ result: { enabled: boolean } }>(
            'select app.set_owner_referral_enabled($1::uuid,false) as result',
            [getOwnerAuthUserId()],
          );
          expect(disabled.rows[0]!.result.enabled).toBe(false);
          const decided = await client.query<{ result: { status: string } }>(
            `select app.decide_owner_referral_payout(
              $1::uuid,$2::uuid,'rejected'::text,true) as result`,
            [getOwnerAuthUserId(), requestId],
          );
          expect(decided.rows[0]!.result.status).toBe('rejected');
        } finally {
          await client.query('reset session authorization');
        }
        const balance = await client.query<{ available_minor: string }>(
          'select available_minor::text from app.referral_balance($1::uuid)',
          [inviterCustomer],
        );
        expect(balance.rows[0]!.available_minor).toBe('3400');
        const paused = await asPlayer<{ result: { status: string } }>(
          client,
          'select app.preview_telegram_referral_payout($1::uuid) as result',
          [requestEvent],
        );
        expect(paused[0]!.result.status).toBe('paused');
        const pausedRequest = await asPlayer<{ result: { status: string } }>(
          client,
          'select app.request_telegram_referral_payout($1::uuid,$2::text) as result',
          [await inbound(client, inviterTelegramId), preview[0]!.result.confirmationToken],
        );
        expect(pausedRequest[0]!.result.status).toBe('paused');
        await client.query('set session authorization fetanagent_owner_control_runtime');
        try {
          const enabled = await client.query<{ result: { enabled: boolean } }>(
            'select app.set_owner_referral_enabled($1::uuid,true) as result',
            [getOwnerAuthUserId()],
          );
          expect(enabled.rows[0]!.result.enabled).toBe(true);
        } finally {
          await client.query('reset session authorization');
        }
        await client.query(
          `update app.telegram_player_selections set player_account_id = $2::uuid
           where telegram_identity_id = $1::uuid`,
          [identity.rows[0]!.customer_identity_id, fixture.playerAccountIds[0]],
        );
        const staleEvent = await inbound(client, inviterTelegramId);
        const stale = await asPlayer<{ result: { status: string } }>(
          client,
          'select app.request_telegram_referral_payout($1::uuid,$2::text) as result',
          [staleEvent, preview[0]!.result.confirmationToken],
        );
        expect(stale[0]!.result.status).toBe('changed');
        await client.query(
          `update app.telegram_player_selections set player_account_id = $2::uuid,
             origin_inbound_event_id = $3::uuid,selected_at = clock_timestamp()
           where telegram_identity_id = $1::uuid`,
          [identity.rows[0]!.customer_identity_id, fixture.playerAccountIds[1], staleEvent],
        );
        const retry = await asPlayer<{ result: { playerId: string; status: string } }>(
          client,
          'select app.preview_telegram_referral_payout($1::uuid) as result',
          [requestEvent],
        );
        expect(retry[0]!.result).toMatchObject({ status: 'ready', playerId: fixture.playerIds[1] });
        const creditTables = await client.query<{ claims: string; jobs: string }>(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
                  (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(creditTables.rows).toEqual(creditTablesBefore.rows);
      } finally {
        await client.query('rollback');
        await client.query('reset session authorization');
      }
    });
  });
}
