import { createHash, createHmac } from 'node:crypto';

import { loadApiConfig } from '@fetanagent/config/api';
import type { TelegramPrivateActionEnvelope } from '@fetanagent/contracts';
import { protectReceiverAccountReference } from '@fetanagent/deposit-reference-protection';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPostgresTelegramPlayerActionRuntime as createPostgresTelegramPlayerActionRuntimeCore,
  TelegramPlayerActionRuntimeUnavailableError,
  type TelegramPlayerActionDatabase,
} from './postgres-telegram-player-action-runtime.js';
import { encodeTelegramCapabilityId } from './telegram-action-capability.js';

const inboundEventId = '64b27169-c249-4d2e-b312-d2ed9d6661ea';
const depositIntentId = '3d8af16e-87e0-4a17-9098-b0907defd95f';
const depositSubmissionId = 'a7cfdc2e-360f-47f1-836f-e65c9239e57b';
const depositProofRequestId = '6e41f167-b917-4417-92f1-38b1951d6ce3';
const referenceKeyProfile = JSON.stringify({
  encryptionKeyFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from('e'.repeat(64), 'hex'))
    .digest('hex')}`,
  fingerprintKeyFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from('f'.repeat(64), 'hex'))
    .digest('hex')}`,
  version: 1,
});

describe('separate 1win customer outcome delivery', () => {
  const notificationId = '7e868cac-6ef2-4203-ad6e-449043111937';
  const leaseToken = '03618c2d-47d4-44ea-b681-9c4a0a4d1fab';

  it('does not claim without the separate database grants', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('claim_telegram_onewin_outcome()')) return { rows: [{ ready: false }] };
        throw new Error('Unexpected 1win outcome SQL');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'onewin_outcome_none',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('record_public_telegram_action_inbound_event');
  });

  it('delivers only a strict 1win review notice and acknowledges its exact lease', async () => {
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (query.includes('from app.claim_telegram_onewin_outcome()'))
          return {
            rows: [
              {
                notification_id: notificationId,
                lease_token: leaseToken,
                private_chat_id: '123456789',
                platform_code: 'onewin',
                outcome_code: 'review_needed',
                amount_minor: null,
                show_support_button: true,
              },
            ],
          };
        if (query.includes('complete_telegram_onewin_outcome'))
          return { rows: [{ accepted: true }] };
        throw new Error('Unexpected 1win outcome SQL');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    await expect(runtime.handle(claim, Buffer.from(JSON.stringify(claim)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_outcome_delivery',
      notificationId,
      leaseToken,
      privateChatId: '123456789',
      platformCode: 'onewin',
      outcomeCode: 'review_needed',
      amountMinor: null,
      showSupportButton: true,
    });
    const complete: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'onewin_outcome_complete',
      notificationId,
      leaseToken,
      deliveryResult: 'sent',
      telegramMessageId: 42,
    };
    await expect(runtime.handle(complete, Buffer.from(JSON.stringify(complete)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_outcome_completed',
      accepted: true,
    });
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
    expect(calls.at(-1)?.values).toEqual([notificationId, leaseToken, 'sent', 42]);
  });

  it('claims an unmatched signed-SMS notice only after the main 1win outbox is empty', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (query.includes('from app.claim_telegram_onewin_outcome()')) return { rows: [] };
        if (query.includes('from app.claim_telegram_onewin_sms_source_unavailable()'))
          return {
            rows: [
              {
                notification_id: notificationId,
                lease_token: leaseToken,
                private_chat_id: '123456789',
                platform_code: 'onewin',
                outcome_code: 'sms_source_unavailable',
                amount_minor: null,
                show_support_button: true,
              },
            ],
          };
        throw new Error('Unexpected 1win outcome SQL');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toMatchObject({
      outcome: 'onewin_outcome_delivery',
      outcomeCode: 'sms_source_unavailable',
      amountMinor: null,
      showSupportButton: true,
    });
    expect(
      calls.findIndex((query) => query.includes('from app.claim_telegram_onewin_outcome()')),
    ).toBeLessThan(
      calls.findIndex((query) =>
        query.includes('from app.claim_telegram_onewin_sms_source_unavailable()'),
      ),
    );
  });

  it.each([
    'correction_needed',
    'source_unavailable',
    'sms_source_unavailable',
    'bank_settlement_unavailable',
    'duplicate_payment',
    'rejected',
  ] as const)('projects the durable %s Support notice without an amount', async (outcomeCode) => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (query.includes('from app.claim_telegram_onewin_outcome()'))
          return {
            rows: [
              {
                notification_id: notificationId,
                lease_token: leaseToken,
                private_chat_id: '123456789',
                platform_code: 'onewin',
                outcome_code: outcomeCode,
                amount_minor: null,
                show_support_button: true,
              },
            ],
          };
        throw new Error('Unexpected 1win outcome SQL');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toMatchObject({
      outcome: 'onewin_outcome_delivery',
      outcomeCode,
      amountMinor: null,
      showSupportButton: true,
    });
  });

  it('rejects a cross-platform or unsupported outcome tuple', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        return {
          rows: [
            {
              notification_id: notificationId,
              lease_token: leaseToken,
              private_chat_id: '123456789',
              platform_code: 'kemerbet',
              outcome_code: 'credited',
              amount_minor: '10000',
              show_support_button: false,
            },
          ],
        };
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = { version: 1, kind: 'onewin_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).rejects.toBeInstanceOf(TelegramPlayerActionRuntimeUnavailableError);
  });
});
const proofReferenceProfile = JSON.stringify({
  encryptionMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from('1'.repeat(64), 'hex'))
    .digest('hex')}`,
  fingerprintMasterFingerprint: `sha256:${createHash('sha256')
    .update(Buffer.from('2'.repeat(64), 'hex'))
    .digest('hex')}`,
  version: 2,
});
const actionConfig = loadApiConfig({
  NODE_ENV: 'test',
  INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
  INTERNAL_TELEGRAM_ACTION_CAPABILITY_CONTRACT_ENABLED: 'true',
  INTERNAL_TELEGRAM_PLAYER_ACTION_RUNTIME_ENABLED: 'true',
  PLAYER_ACTION_DEPLOYMENT_TARGET: 'production',
  BOT_TO_API_ACTION_HMAC_SECRET: 'a'.repeat(64),
  API_TELEGRAM_CAPABILITY_HMAC_SECRET: 'b'.repeat(64),
  API_TELEGRAM_ACTION_SEMANTIC_HMAC_SECRET: 'c'.repeat(64),
  API_TELEGRAM_PLAYER_ACTION_PAYLOAD_HMAC_SECRET: 'd'.repeat(64),
  CBE_DEPOSIT_REFERENCE_ENCRYPTION_SECRET: 'e'.repeat(64),
  CBE_DEPOSIT_REFERENCE_FINGERPRINT_SECRET: 'f'.repeat(64),
  CBE_DEPOSIT_REFERENCE_KEY_PROFILE: referenceKeyProfile,
  DEPOSIT_PROOF_REFERENCE_ENCRYPTION_MASTER_SECRET: '1'.repeat(64),
  DEPOSIT_PROOF_REFERENCE_FINGERPRINT_MASTER_SECRET: '2'.repeat(64),
  DEPOSIT_PROOF_REFERENCE_PROFILE: proofReferenceProfile,
  PLAYER_ACTION_DATABASE_URL:
    'postgres://fetanagent_player_actions_runtime:password@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full',
});
if (!actionConfig.telegramPlayerActionRuntime.enabled) {
  throw new Error('The Player-action test runtime must be enabled.');
}
const enabledActionRuntime = actionConfig.telegramPlayerActionRuntime;
const receiverReviewActionConfig = {
  ...actionConfig,
  telegramPlayerActionRuntime: {
    ...actionConfig.telegramPlayerActionRuntime,
    deploymentTarget: 'production' as const,
    projectReference: 'xzztugbgtulptnbpoelr' as const,
    connection: {
      ...actionConfig.telegramPlayerActionRuntime.connection,
      host: 'db.xzztugbgtulptnbpoelr.supabase.co',
    },
    telebirrReceiverReviewEnabled: true,
  },
};

const rootAction: TelegramPrivateActionEnvelope = {
  version: 1,
  kind: 'root_menu',
  updateId: '10',
  telegramUserId: '20',
  privateChatId: '20',
  preferredLocale: 'en',
};

describe('default-off 1win account boundary', () => {
  const enabledConfig = {
    ...actionConfig,
    telegramPlayerActionRuntime: {
      ...enabledActionRuntime,
      onewinCustomerFlowEnabled: true,
    },
  };

  it('cannot write an inbound event or select a payment while the customer flag is off', async () => {
    const query = vi.fn(async () => {
      throw new Error('1win action must not reach SQL while inert');
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      query,
      end: async () => undefined,
    });
    for (const action of [
      { ...rootAction, kind: 'onewin_menu_command' },
      { ...rootAction, kind: 'onewin_user_id_begin_command' },
      { ...rootAction, kind: 'onewin_saved_user_id_change_begin_command' },
      { ...rootAction, kind: 'onewin_user_id_text_command', userId: '123456789' },
      { ...rootAction, kind: 'onewin_payment_method_command', providerCode: 'telebirr' },
      { ...rootAction, kind: 'deposit_platform_mode_probe_command' },
      { ...rootAction, kind: 'onewin_platform_select_command' },
    ] as const) {
      expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
        version: 1,
        outcome: 'onewin_unavailable',
      });
    }
    expect(query).not.toHaveBeenCalled();
    await runtime.close();
  });

  it('reads an existing 1win session while new customer actions are off without recording an inbound event', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      async query(sql) {
        queries.push(sql);
        if (sql.includes('sessions_present'))
          return {
            rows: [{ sessions_present: true, descriptor_ready: true, kemerbet_select_ready: true }],
          };
        if (sql.includes('describe_active_telegram_onewin_payment_session'))
          return {
            rows: [
              {
                payment_session_id: '33333333-3333-4333-8333-333333333333',
                provider_code: 'telebirr',
                payment_deadline_at: new Date('2027-01-02T00:00:00Z'),
                status: 'proof_pending',
                platform_code: 'onewin',
              },
            ],
          };
        throw new Error('Unexpected SQL');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toMatchObject({
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'onewin',
      providerCode: 'telebirr',
    });
    expect(queries).toHaveLength(2);
    expect(queries.join('\n')).not.toContain('record_public_telegram_action_inbound_event');
    await runtime.close();
  });

  it('fails closed when an existing 1win schema has no descriptor grant while the customer flow is off', async () => {
    const query = vi.fn(async () => ({
      rows: [{ sessions_present: true, descriptor_ready: false, kemerbet_select_ready: true }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(query).toHaveBeenCalledOnce();
    await runtime.close();
  });

  it('reports the selected KemerBet menu while preserving an older 1win payment session', async () => {
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      async query(sql) {
        if (sql.includes('sessions_present'))
          return {
            rows: [{ sessions_present: true, descriptor_ready: true, kemerbet_select_ready: true }],
          };
        if (sql.includes('describe_active_telegram_onewin_payment_session'))
          return {
            rows: [
              {
                payment_session_id: '33333333-3333-4333-8333-333333333333',
                provider_code: 'telebirr',
                payment_deadline_at: new Date('2027-01-02T00:00:00Z'),
                status: 'proof_pending',
                platform_code: 'kemerbet',
              },
            ],
          };
        throw new Error('Unexpected SQL');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toMatchObject({
      outcome: 'onewin_payment_session_descriptor',
      status: 'proof_pending',
      platformCode: 'kemerbet',
      providerCode: 'telebirr',
    });
    await runtime.close();
  });

  it('keeps a pre-1win KemerBet database available when no 1win session table exists', async () => {
    const query = vi.fn(async () => ({
      rows: [{ sessions_present: false, descriptor_ready: false, kemerbet_select_ready: false }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'kemerbet',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    });
    expect(query).toHaveBeenCalledOnce();
    await runtime.close();
  });

  it('uses a signed guarded KemerBet selection while 1win admission is off', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      async query(sql) {
        queries.push(sql);
        if (sql.includes('sessions_present'))
          return {
            rows: [{ sessions_present: true, descriptor_ready: true, kemerbet_select_ready: true }],
          };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('cancel_telegram_onewin_user_id_capture_for_kemerbet'))
          return {
            rows: [{ state: 'cancelled', platform_code: 'kemerbet', already_processed: false }],
          };
        throw new Error('Unexpected SQL');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'kemerbet_platform_select_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'cancelled',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    });
    expect(
      queries.filter((sql) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toHaveLength(1);
    await runtime.close();
  });

  it('returns the saved KemerBet Player menu state after selecting with an older 1win payment', async () => {
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      async query(sql) {
        if (sql.includes('sessions_present'))
          return {
            rows: [{ sessions_present: true, descriptor_ready: true, kemerbet_select_ready: true }],
          };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('cancel_telegram_onewin_user_id_capture_for_kemerbet'))
          return {
            rows: [
              {
                state: 'selected_with_pending_onewin',
                platform_code: 'kemerbet',
                already_processed: false,
              },
            ],
          };
        if (sql.includes('get_telegram_saved_player_selection'))
          return { rows: [{ selected_player_id: '12345678' }] };
        throw new Error('Unexpected SQL');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'kemerbet_platform_select_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'selected_with_pending_onewin',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    });
    await runtime.close();
  });

  it('does not record a KemerBet selection without its protected SQL grant', async () => {
    const query = vi.fn(async () => ({
      rows: [{ sessions_present: true, descriptor_ready: true, kemerbet_select_ready: false }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(actionConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'kemerbet_platform_select_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(query).toHaveBeenCalledOnce();
    await runtime.close();
  });

  it('fails closed before recording an inbound event when SQL capture grants are absent', async () => {
    const query = vi.fn(async (_sql: string, _values: readonly unknown[]) => ({
      rows: [{ ready: false }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_user_id_begin_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[0]).toContain('has_function_privilege');
    await runtime.close();
  });

  it('probes pending capture without consuming the Telegram update', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('has_function_privilege') ? [{ ready: true }] : [{ active: true }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_capture_probe_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_capture_probe',
      active: true,
    });
    expect(query).toHaveBeenLastCalledWith(
      'select app.probe_telegram_onewin_capture($1::bigint, $2::bigint) as active',
      ['20', '20'],
    );
    expect(query).toHaveBeenCalledTimes(2);
    await runtime.close();
  });

  it('probes the durable selected platform without recording an inbound event', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        queries.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('probe_telegram_deposit_platform_mode'))
          return { rows: [{ platform_code: 'onewin' }] };
        throw new Error('Unexpected platform-mode SQL');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'deposit_platform_mode_probe_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'deposit_platform_mode',
      platformCode: 'onewin',
    });
    expect(queries).toHaveLength(2);
    expect(queries.join('\n')).not.toContain('record_public_telegram_action_inbound_event');
    await runtime.close();
  });

  it('binds explicit platform selection to the update without consuming its later action', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        queries.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('select_telegram_onewin_platform_mode'))
          return {
            rows: [{ platform_code: 'onewin', already_processed: false }],
          };
        if (sql.includes('get_telegram_onewin_menu'))
          return {
            rows: [{ selection_id: null, user_id: null, available_provider_codes: [] }],
          };
        if (sql.includes('cancel_telegram_onewin_user_id_capture_for_kemerbet'))
          return {
            rows: [{ state: 'cancelled', platform_code: 'kemerbet', already_processed: false }],
          };
        throw new Error('Unexpected platform-selection SQL');
      },
      end: async () => undefined,
    });
    const onewin = { ...rootAction, kind: 'onewin_platform_select_command' } as const;
    expect(await runtime.handle(onewin, Buffer.from(JSON.stringify(onewin)))).toEqual({
      version: 1,
      outcome: 'onewin_menu',
      selectedUserId: null,
      availableProviderCodes: [],
    });
    const kemerbet = {
      ...rootAction,
      updateId: '11',
      kind: 'kemerbet_platform_select_command',
    } as const;
    expect(await runtime.handle(kemerbet, Buffer.from(JSON.stringify(kemerbet)))).toEqual({
      version: 1,
      outcome: 'kemerbet_platform_selected',
      state: 'cancelled',
      platformCode: 'kemerbet',
      alreadyProcessed: false,
    });
    expect(
      queries.filter((sql) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toHaveLength(2);
    expect(queries.join('\n')).not.toContain('deposit_payment_claims');
    await runtime.close();
  });

  it('probes an active 1win payment session without recording the Telegram update', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('has_function_privilege') ? [{ ready: true }] : [{ active: false }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_probe_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_session_probe',
      active: false,
    });
    expect(query).toHaveBeenLastCalledWith(
      'select app.probe_telegram_onewin_payment_session($1::bigint, $2::bigint) as active',
      ['20', '20'],
    );
    expect(query).toHaveBeenCalledTimes(2);
    await runtime.close();
  });

  it('describes an unresolved 1win session without recording the Telegram update', async () => {
    const sessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const deadline = new Date('2027-01-01T23:00:00.000Z');
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('as installed')
        ? [{ installed: false, ready: false }]
        : sql.includes('has_function_privilege')
          ? [{ ready: true }]
          : [
              {
                payment_session_id: sessionId,
                provider_code: 'cbe_bank',
                payment_deadline_at: deadline,
                status: 'expired_review',
                platform_code: 'onewin',
              },
            ],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'expired_review',
      platformCode: 'onewin',
      sessionToken: encodeTelegramCapabilityId(sessionId),
      providerCode: 'cbe_bank',
      paymentDeadline: deadline.toISOString(),
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('probe_telegram_deposit_platform_for_update'),
      ['20', '20', '10'],
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('keeps a selected 1win platform in a descriptor even without an active payment session', async () => {
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        if (sql.includes('as installed')) return { rows: [{ installed: false, ready: false }] };
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        return {
          rows: [
            {
              payment_session_id: null,
              provider_code: null,
              payment_deadline_at: null,
              status: 'none',
              platform_code: 'onewin',
            },
          ],
        };
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'none',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      paymentDeadline: null,
    });
    await runtime.close();
  });

  it('prefers the combined parent request over its selected one-method child', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const deadline = new Date('2027-01-03T12:00:00.000Z');
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('as installed')) return { rows: [{ installed: true, ready: true }] };
      if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
      if (sql.includes('describe_active_telegram_onewin_combined_request'))
        return {
          rows: [
            {
              request_id: requestId,
              payment_deadline_at: deadline,
              status: 'proof_pending',
              platform_code: 'kemerbet',
            },
          ],
        };
      return {
        rows: [
          {
            payment_session_id: 'bd33c306-7d7a-44a1-a124-73458f0e901f',
            provider_code: 'telebirr',
            payment_deadline_at: deadline,
            status: 'proof_pending',
            platform_code: 'onewin',
          },
        ],
      };
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_payment_session_descriptor',
      status: 'combined_proof_pending',
      platformCode: 'onewin',
      sessionToken: null,
      providerCode: null,
      requestToken: encodeTelegramCapabilityId(requestId),
      paymentDeadline: deadline.toISOString(),
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.some(([sql]) => sql.includes('combined_media'))).toBe(false);
    await runtime.close();
  });

  it('fails closed on a missing combined descriptor grant instead of using its selected child', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('as installed')) return { rows: [{ installed: true, ready: false }] };
      if (sql.includes('describe_active_telegram_onewin_payment_session'))
        return {
          rows: [
            {
              payment_session_id: 'bd33c306-7d7a-44a1-a124-73458f0e901f',
              provider_code: 'telebirr',
              payment_deadline_at: new Date('2027-01-03T12:00:00Z'),
              status: 'proof_pending',
              platform_code: 'onewin',
            },
          ],
        };
      throw new Error('Unexpected query');
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_payment_session_descriptor_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('from app.describe_active_telegram_onewin_combined_request'),
      ),
    ).toBe(false);
    await runtime.close();
  });

  it('begins an ordinary saved User ID change without correction authority', async () => {
    const captureId = '54df53a8-af4b-4c78-b5b3-a55df997e89f';
    const calls: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        calls.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('from app.begin_telegram_onewin_saved_user_id_change'))
          return {
            rows: [
              {
                capture_id: captureId,
                purpose: 'selection',
                state: 'awaiting_first',
                already_processed: false,
              },
            ],
          };
        throw new Error('Unexpected query');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_saved_user_id_change_begin_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_user_id_prompt',
      purpose: 'selection',
    });
    expect(
      calls.some((sql) => sql.includes('from app.begin_telegram_onewin_user_id_capture')),
    ).toBe(false);
    await runtime.close();
  });

  it('does not record Change User ID before its separate SQL grant exists', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: [{ ready: !sql.includes('app.begin_telegram_onewin_saved_user_id_change(uuid)') }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_saved_user_id_change_begin_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('refuses a saved User ID change if SQL reports a correction capture', async () => {
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('from app.begin_telegram_onewin_saved_user_id_change'))
          return {
            rows: [
              {
                capture_id: '54df53a8-af4b-4c78-b5b3-a55df997e89f',
                purpose: 'correction',
                state: 'awaiting_first',
                already_processed: false,
              },
            ],
          };
        throw new Error('Unexpected query');
      },
      end: async () => undefined,
    });
    const action = { ...rootAction, kind: 'onewin_saved_user_id_change_begin_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).rejects.toThrow(
      'The Telegram Player-ID action runtime is unavailable.',
    );
    await runtime.close();
  });

  it('records a private event and projects a provisional confirmed User ID without payment authority', async () => {
    const captureId = '54df53a8-af4b-4c78-b5b3-a55df997e89f';
    const selectionId = 'aac8e2e7-0971-4815-a984-e4118980e631';
    const queries: string[] = [];
    const query = vi.fn(async (sql: string, values: readonly unknown[]) => {
      queries.push(sql);
      if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
      if (sql.includes('record_public_telegram_action_inbound_event'))
        return {
          rows: [
            {
              inbound_event_id: inboundEventId,
              received_at: new Date('2027-01-01T00:00:00Z'),
              inbound_event_already_recorded: false,
            },
          ],
        };
      if (sql.includes('get_telegram_onewin_menu'))
        return {
          rows: [
            {
              selection_id: selectionId,
              user_id: '123456789',
              available_provider_codes: [],
            },
          ],
        };
      if (sql.includes('begin_telegram_onewin_user_id_capture'))
        return {
          rows: [
            {
              capture_id: captureId,
              purpose: 'selection',
              state: 'awaiting_first',
              already_processed: false,
            },
          ],
        };
      if (sql.includes('submit_telegram_onewin_user_id')) {
        expect(values[0]).toBe(inboundEventId);
        expect(values[1]).toBe('123456789');
        expect(values[2]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
        return {
          rows: [
            {
              capture_id: captureId,
              purpose: 'selection',
              state: 'confirmed',
              selection_id: selectionId,
              user_id: '123456789',
              correction_intent_id: null,
              already_processed: false,
            },
          ],
        };
      }
      throw new Error('Unexpected query');
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const begin = { ...rootAction, kind: 'onewin_user_id_begin_command' } as const;
    expect(await runtime.handle(begin, Buffer.from(JSON.stringify(begin)))).toEqual({
      version: 1,
      outcome: 'onewin_user_id_prompt',
      purpose: 'selection',
    });
    const submit = {
      ...rootAction,
      updateId: '11',
      kind: 'onewin_user_id_text_command',
      userId: '123456789',
    } as const;
    expect(await runtime.handle(submit, Buffer.from(JSON.stringify(submit)))).toEqual({
      version: 1,
      outcome: 'onewin_user_id_received',
      purpose: 'selection',
      userId: '123456789',
      availableProviderCodes: [],
    });
    expect(
      queries.filter((sql) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toHaveLength(2);
    expect(queries.some((sql) => sql.includes('deposit_payment_claims'))).toBe(false);
    await runtime.close();
  });

  it('opens a 1win receiver only from an admitted, immutable SQL session', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const selectionId = 'aac8e2e7-0971-4815-a984-e4118980e631';
    const receiverId = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const deadline = new Date(Date.now() + 10 * 60_000);
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: '0000000042',
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const queries: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(sql, values) {
        queries.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('admit_telegram_onewin_payment_method')) {
          expect(values).toEqual([inboundEventId, 'telebirr']);
          return {
            rows: [
              {
                admitted: true,
                reason_code: null,
                payment_session_id: paymentSessionId,
                selection_id: selectionId,
                user_id: '123456789',
                provider_code: 'telebirr',
                receiver_account_id: receiverId,
                receiver_account_version: 1,
                receiver_holder_name: 'Demo Receiver',
                receiver_masked: protectedReceiver.masked,
                receiver_reference_ciphertext: protectedReceiver.ciphertext,
                receiver_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_instructions: {},
                minimum_amount_minor: '10000',
                maximum_amount_minor: '2500000',
                payment_deadline_at: deadline,
                already_processed: false,
              },
            ],
          };
        }
        throw new Error('Unexpected query');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      database,
    );
    const action = {
      ...rootAction,
      kind: 'onewin_payment_method_command',
      providerCode: 'telebirr',
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_destination',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
      selectedUserId: '123456789',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountReference: '0000000042',
      receiverAccountMasked: '***0042',
      minimumAmountMinor: '10000',
      maximumAmountMinor: '2500000',
      paymentDeadline: deadline.toISOString(),
      acceptsPayments: true,
    });
    expect(queries.some((sql) => sql.includes('deposit_payment_claims'))).toBe(false);
    await runtime.close();
  });

  it('never displays a 1win receiver without the protected admission grant', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('has_function_privilege'))
        return { rows: [{ ready: !sql.includes('admit_telegram_onewin_payment_method') }] };
      throw new Error('A protected 1win admission must not run without its grant.');
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      { query, end: async () => undefined },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_payment_method_command',
      providerCode: 'telebirr',
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('from app.admit_telegram_onewin_payment_method'),
      ),
    ).toBe(false);
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('does not consume a 1win proof before its exact SQL grants are available', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: [{ ready: !sql.includes('bind_telegram_onewin_proof_event') }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      { query, end: async () => undefined },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_payment_reference_command',
      sessionToken: encodeTelegramCapabilityId('bd33c306-7d7a-44a1-a124-73458f0e901f'),
      providerCode: 'telebirr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('binds a 1win proof to its session before persisting only a protected candidate', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const queries: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(sql, values) {
        queries.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (sql.includes('from app.bind_telegram_onewin_proof_event')) {
          expect(values).toEqual([inboundEventId, paymentSessionId, 'telebirr', 'text']);
          return {
            rows: [
              {
                payment_session_id: paymentSessionId,
                provider_code: 'telebirr',
                late_review_required: false,
                submission_review_required: false,
                already_bound: false,
              },
            ],
          };
        }
        if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
          expect(values[0]).toBe(inboundEventId);
          expect(values[1]).toBe(paymentSessionId);
          expect(values[2]).toBe('telebirr');
          expect(values[3]).not.toContain('ABCDEF1234');
          expect(values[4]).toMatch(/^[0-9a-f]{64}$/u);
          expect(values[8]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
          expect(values.slice(9)).toEqual([null, null]);
          return {
            rows: [
              {
                candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                proof_status: 'pending_source',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        }
        throw new Error('Unexpected query');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      database,
    );
    const action = {
      ...rootAction,
      kind: 'onewin_payment_reference_command',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
      providerCode: 'telebirr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'telebirr',
      status: 'pending_source',
      duplicateState: 'none',
      requestReplayed: false,
    });
    expect(
      queries.findIndex((sql) => sql.includes('from app.bind_telegram_onewin_proof_event')),
    ).toBeLessThan(
      queries.findIndex((sql) =>
        sql.includes('from app.capture_telegram_onewin_payment_candidate'),
      ),
    );
    await runtime.close();
  });

  it('reserves the detected method on a combined request before protected text capture', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const childId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege'))
            return { rows: [{ ready: !sql.includes('media(') && !sql.includes('media_binding') }] };
          if (sql.includes('record_public_telegram_action_inbound_event')) {
            expect(values?.[0]).toBe('123450');
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          if (sql.includes('from app.reserve_telegram_onewin_combined_reference_followup')) {
            expect(values?.[0]).toBe(inboundEventId);
            expect(values?.[1]).toBe('cbe_birr');
            expect(values?.[2]).toMatch(/^[0-9a-f]{64}$/u);
            return { rows: [] };
          }
          if (sql.includes('from app.reserve_telegram_onewin_combined_proof_event')) {
            expect(values).toEqual([inboundEventId, requestId, 'cbe_birr', 'text']);
            return {
              rows: [
                {
                  payment_session_id: childId,
                  provider_code: 'cbe_birr',
                  late_review_required: false,
                  submission_review_required: false,
                  already_bound: false,
                },
              ],
            };
          }
          if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
            expect(values[1]).toBe(childId);
            expect(values[2]).toBe('cbe_birr');
            expect(values[3]).not.toContain('ABCDEF1234');
            return {
              rows: [
                {
                  candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  proof_status: 'pending_source',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        async end() {},
      },
    );
    const action = {
      ...rootAction,
      updateId: '123450',
      kind: 'onewin_combined_reference_command',
      requestToken: encodeTelegramCapabilityId(requestId),
      providerCode: 'cbe_birr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    await expect(
      runtime.handle(action, Buffer.from(JSON.stringify(action))),
    ).resolves.toMatchObject({
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'cbe_birr',
      status: 'pending_source',
    });
    expect(
      queries.findIndex((sql) => sql.includes('reserve_telegram_onewin_combined_proof_event')),
    ).toBeLessThan(
      queries.findIndex((sql) => sql.includes('capture_telegram_onewin_payment_candidate')),
    );
    expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_combined_media'))).toBe(
      false,
    );
    expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_deposit_media'))).toBe(
      false,
    );
    await runtime.close();
  });

  it('sends a bound-method conflict to Support without claiming a second payment', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_reference_followup'))
            return { rows: [] };
          if (sql.includes('from app.reserve_telegram_onewin_combined_proof_event'))
            throw Object.assign(
              new Error('This 1win request is already bound to another payment method.'),
              {
                code: 'P0001',
              },
            );
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_reference_command',
      requestToken: encodeTelegramCapabilityId(requestId),
      providerCode: 'cbe_birr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_payment_proof_invalid',
    });
    expect(
      queries.some((sql) => sql.includes('from app.capture_telegram_onewin_payment_candidate')),
    ).toBe(false);
    await runtime.close();
  });

  it('keeps a repeated typed reference on its earlier 1win payment after a new card', async () => {
    const newerCardHint = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const originalPaymentSession = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_reference_followup')) {
            expect(values?.[0]).toBe(inboundEventId);
            expect(values?.[1]).toBe('cbe_bank');
            expect(values?.[2]).toMatch(/^[0-9a-f]{64}$/u);
            return {
              rows: [
                {
                  payment_session_id: originalPaymentSession,
                  provider_code: 'cbe_bank',
                  late_review_required: false,
                  submission_review_required: false,
                  already_bound: false,
                },
              ],
            };
          }
          if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
            expect(values?.[1]).toBe(originalPaymentSession);
            return {
              rows: [
                {
                  candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  proof_status: 'duplicate_review',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'candidate_conflict',
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_reference_command',
      requestToken: encodeTelegramCapabilityId(newerCardHint),
      providerCode: 'cbe_bank',
      proofKind: 'text',
      transactionReference: 'FT26361ABCDE',
    } as const;
    await expect(
      runtime.handle(action, Buffer.from(JSON.stringify(action))),
    ).resolves.toMatchObject({
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'cbe_bank',
      status: 'duplicate_review',
    });
    expect(
      queries.some((sql) => sql.includes('from app.reserve_telegram_onewin_combined_proof_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('sends an unsafe repeated typed reference to Support before a new claim', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_reference_followup'))
            throw Object.assign(
              new Error('This payment needs Support review. Keep your receipt.'),
              {
                code: 'P0001',
              },
            );
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_reference_command',
      requestToken: encodeTelegramCapabilityId('f923315a-57af-4434-8174-2f89c8d5b201'),
      providerCode: 'cbe_birr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_payment_proof_invalid',
    });
    expect(
      queries.some((sql) => sql.includes('from app.reserve_telegram_onewin_combined_proof_event')),
    ).toBe(false);
    expect(
      queries.some((sql) => sql.includes('from app.capture_telegram_onewin_payment_candidate')),
    ).toBe(false);
    await runtime.close();
  });

  it('does not intake typed combined proof without its reference-follow-up grant', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege'))
            return {
              rows: [
                { ready: !sql.includes('reserve_telegram_onewin_combined_reference_followup') },
              ],
            };
          throw new Error('A missing follow-up grant must block proof before intake.');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_reference_command',
      requestToken: encodeTelegramCapabilityId('f923315a-57af-4434-8174-2f89c8d5b201'),
      providerCode: 'telebirr',
      proofKind: 'text',
      transactionReference: 'ABCDEF1234',
    } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(queries.some((sql) => sql.includes('record_public_telegram_action_inbound_event'))).toBe(
      false,
    );
    await runtime.close();
  });

  it('admits a combined card when the media lane grants are unavailable', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const receiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: '0000000042',
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const deadline = new Date(Date.now() + 10 * 60_000);
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege'))
            return { rows: [{ ready: !sql.includes('media(') && !sql.includes('media_binding') }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.admit_telegram_onewin_combined_request'))
            return {
              rows: [
                {
                  admitted: true,
                  reason_code: null,
                  request_id: requestId,
                  selection_id: 'aac8e2e7-0971-4815-a984-e4118980e631',
                  user_id: '123456789',
                  provider_code: 'telebirr',
                  receiver_holder_name: 'Demo Receiver',
                  receiver_masked: receiver.masked,
                  receiver_reference_ciphertext: receiver.ciphertext,
                  receiver_reference_fingerprint: receiver.fingerprint,
                  minimum_amount_minor: '10000',
                  maximum_amount_minor: '2500000',
                  payment_deadline_at: deadline,
                  already_processed: false,
                },
              ],
            };
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = { ...rootAction, kind: 'onewin_combined_start_command' } as const;
    await expect(
      runtime.handle(action, Buffer.from(JSON.stringify(action))),
    ).resolves.toMatchObject({
      outcome: 'onewin_combined_destination',
      requestToken: encodeTelegramCapabilityId(requestId),
      selectedUserId: '123456789',
      receivers: [{ providerCode: 'telebirr', receiverAccountReference: '0000000042' }],
    });
    expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_combined_media'))).toBe(
      false,
    );
    expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_deposit_media'))).toBe(
      false,
    );
    await runtime.close();
  });

  it('accepts a combined CBE Bank receipt link without media grants', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const childId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const events: string[] = [];
    vi.stubGlobal('fetch', async () => {
      events.push('bank_fetch');
      return new Response(
        JSON.stringify({
          payment: {
            referenceNo: 'FT26361ABCDE',
            receiver: 'Example Receiver',
            receiverAccount: '1****8468',
            dateTime: 'Dec 27, 2026, 6:04 PM',
            amount: '200.00 ETB',
            status: 'COMPLETED',
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege'))
            return { rows: [{ ready: !sql.includes('media(') && !sql.includes('media_binding') }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_v2_followup')) {
            events.push('followup_check');
            expect(values?.[0]).toBe(inboundEventId);
            expect(values?.[1]).toMatch(/^[0-9a-f]{64}$/u);
            return { rows: [] };
          }
          if (sql.includes('from app.reserve_telegram_onewin_combined_proof_event')) {
            events.push('reserve');
            expect(values).toEqual([inboundEventId, requestId, 'cbe_bank', 'v2_link']);
            return {
              rows: [
                {
                  payment_session_id: childId,
                  provider_code: 'cbe_bank',
                  late_review_required: false,
                  submission_review_required: false,
                  already_bound: false,
                },
              ],
            };
          }
          if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
            events.push('capture');
            expect(values[1]).toBe(childId);
            expect(values[2]).toBe('cbe_bank');
            expect(values[9]).toMatch(/^cbe-bank-v2-token-v1\./u);
            return {
              rows: [
                {
                  candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  proof_status: 'pending_source',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_cbe_bank_v2_command',
      requestToken: encodeTelegramCapabilityId(requestId),
      proofKind: 'v2_link',
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
    } as const;
    try {
      await expect(
        runtime.handle(action, Buffer.from(JSON.stringify(action))),
      ).resolves.toMatchObject({
        outcome: 'onewin_payment_candidate_received',
        providerCode: 'cbe_bank',
        status: 'pending_source',
      });
      expect(events).toEqual(['bank_fetch', 'followup_check', 'reserve', 'capture']);
      expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_combined_media'))).toBe(
        false,
      );
      expect(queries.some((sql) => sql.includes('enqueue_telegram_onewin_deposit_media'))).toBe(
        false,
      );
    } finally {
      vi.unstubAllGlobals();
      await runtime.close();
    }
  });

  it('keeps an FT receipt-link follow-up on the original submitted User ID', async () => {
    const newerCardHint = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const originalPaymentSession = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const queries: string[] = [];
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            payment: {
              referenceNo: 'FT26361ABCDE',
              receiver: 'Example Receiver',
              receiverAccount: '1****8468',
              dateTime: 'Dec 27, 2026, 6:04 PM',
              amount: '200.00 ETB',
              status: 'COMPLETED',
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_v2_followup')) {
            expect(values?.[0]).toBe(inboundEventId);
            expect(values?.[1]).toMatch(/^[0-9a-f]{64}$/u);
            return {
              rows: [
                {
                  payment_session_id: originalPaymentSession,
                  provider_code: 'cbe_bank',
                  late_review_required: false,
                  submission_review_required: false,
                  already_bound: false,
                },
              ],
            };
          }
          if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
            expect(values?.[1]).toBe(originalPaymentSession);
            return {
              rows: [
                {
                  candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  proof_status: 'pending_source',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_cbe_bank_v2_command',
      requestToken: encodeTelegramCapabilityId(newerCardHint),
      proofKind: 'v2_link',
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
    } as const;
    try {
      await expect(
        runtime.handle(action, Buffer.from(JSON.stringify(action))),
      ).resolves.toMatchObject({
        outcome: 'onewin_payment_candidate_received',
        providerCode: 'cbe_bank',
      });
      expect(
        queries.some((sql) =>
          sql.includes('from app.reserve_telegram_onewin_combined_proof_event'),
        ),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      await runtime.close();
    }
  });

  it('rejects a bank link before intake if its follow-up reservation grant is missing', async () => {
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege'))
            return {
              rows: [{ ready: !sql.includes('reserve_telegram_onewin_combined_v2_followup') }],
            };
          throw new Error('A missing follow-up grant must block this link before intake.');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_cbe_bank_v2_command',
      requestToken: encodeTelegramCapabilityId('f923315a-57af-4434-8174-2f89c8d5b201'),
      proofKind: 'v2_link',
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
    } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(queries.some((sql) => sql.includes('record_public_telegram_action_inbound_event'))).toBe(
      false,
    );
    await runtime.close();
  });

  it('does not attach a terminal FT follow-up to a newer User ID', async () => {
    const queries: string[] = [];
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            payment: {
              referenceNo: 'FT26361ABCDE',
              receiver: 'Example Receiver',
              receiverAccount: '1****8468',
              dateTime: 'Dec 27, 2026, 6:04 PM',
              amount: '200.00 ETB',
              status: 'COMPLETED',
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.reserve_telegram_onewin_combined_v2_followup'))
            throw Object.assign(
              new Error('This payment needs Support review. Keep your receipt.'),
              {
                code: 'P0001',
              },
            );
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_cbe_bank_v2_command',
      requestToken: encodeTelegramCapabilityId('f923315a-57af-4434-8174-2f89c8d5b201'),
      proofKind: 'v2_link',
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
    } as const;
    try {
      await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
        version: 1,
        outcome: 'onewin_payment_proof_invalid',
      });
      expect(
        queries.some((sql) =>
          sql.includes('from app.reserve_telegram_onewin_combined_proof_event'),
        ),
      ).toBe(false);
      expect(
        queries.some((sql) => sql.includes('from app.capture_telegram_onewin_payment_candidate')),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      await runtime.close();
    }
  });

  it('accepts the event-time parent selected by combined media enqueue', async () => {
    const newerHint = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const olderEventParent = 'c28d7d1e-02fd-4984-b971-85bdb2933f3d';
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.enqueue_telegram_onewin_combined_media')) {
            expect(values[1]).toBe(newerHint);
            return {
              rows: [
                {
                  accepted: true,
                  newly_enqueued: true,
                  media_update_id: '10',
                  request_id: olderEventParent,
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_combined_media_enqueue',
      requestToken: encodeTelegramCapabilityId(newerHint),
      fileId: 'photo-id',
      fileKind: 'photo',
      fileSize: 500,
      caption: null,
    } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_combined_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    });
    await runtime.close();
  });

  it('keeps the staged combined request inert without its exact SQL grants', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: [{ ready: !sql.includes('app.admit_telegram_onewin_combined_request(uuid)') }],
    }));
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      { query, end: async () => undefined },
    );
    const action = { ...rootAction, kind: 'onewin_combined_start_command' } as const;
    await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_unavailable',
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('checks the durable media lease without recording a second Telegram event', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const leaseToken = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const query = vi.fn(async (sql: string, values: readonly unknown[]) => {
      if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
      if (sql.includes('get_leased_telegram_onewin_media_binding')) {
        expect(values).toEqual(['10', leaseToken]);
        return {
          rows: [
            {
              origin_inbound_event_id: inboundEventId,
              payment_session_id: paymentSessionId,
              provider_code: 'cbe_birr',
            },
          ],
        };
      }
      throw new Error('Unexpected media binding query');
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      query,
      end: async () => undefined,
    });
    const action = {
      version: 1,
      kind: 'onewin_media_binding_lookup',
      updateId: '10',
      leaseToken,
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_media_binding',
      providerCode: 'cbe_birr',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('record_public_telegram_action_inbound_event')),
    ).toBe(false);
    await runtime.close();
  });

  it('reserves a 1win media event through the atomic queue wrapper', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.enqueue_telegram_onewin_deposit_media')) {
            expect(values).toEqual([
              inboundEventId,
              paymentSessionId,
              'cbe_birr',
              'file-id',
              'photo',
              500,
              null,
            ]);
            return {
              rows: [
                {
                  accepted: true,
                  newly_enqueued: true,
                  media_update_id: '10',
                  payment_session_id: paymentSessionId,
                },
              ],
            };
          }
          throw new Error('Unexpected media enqueue query');
        },
        async end() {},
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_media_enqueue',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
      providerCode: 'cbe_birr',
      fileId: 'file-id',
      fileKind: 'photo',
      fileSize: 500,
      caption: null,
    } as const;
    expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
      version: 1,
      outcome: 'onewin_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    });
    expect(queries.some((sql) => sql.includes('app.enqueue_telegram_deposit_media('))).toBe(false);
    await runtime.close();
  });

  it('claims queued 1win media only through its dedicated lane and verifies the lease binding', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const leaseToken = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        queries.push(sql);
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('from app.claim_telegram_onewin_deposit_media'))
          return {
            rows: [
              {
                media_update_id: '10',
                media_lease_token: leaseToken,
                media_private_chat_id: '20',
                media_file_id: 'file-id',
                media_file_kind: 'photo',
                media_file_size: 500,
                media_caption: null,
                media_selected_player_id: null,
              },
            ],
          };
        if (sql.includes('from app.get_leased_telegram_onewin_media_binding'))
          return {
            rows: [
              {
                origin_inbound_event_id: inboundEventId,
                payment_session_id: paymentSessionId,
                provider_code: 'telebirr',
              },
            ],
          };
        throw new Error('Unexpected 1win media claim query');
      },
      async end() {},
    });
    expect(
      await runtime.handle({ version: 1, kind: 'onewin_media_claim' }, Buffer.alloc(0)),
    ).toEqual({
      version: 1,
      outcome: 'onewin_media_delivery',
      updateId: '10',
      leaseToken,
      privateChatId: '20',
      fileId: 'file-id',
      fileKind: 'photo',
      fileSize: 500,
      caption: null,
      providerCode: 'telebirr',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
    });
    expect(queries.some((sql) => sql.includes('from app.claim_telegram_deposit_media'))).toBe(
      false,
    );
    await runtime.close();
  });

  it('claims combined media with its original request binding, not a current menu choice', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const leaseToken = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(enabledConfig, {
      async query(sql) {
        if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('from app.claim_telegram_onewin_deposit_media'))
          return {
            rows: [
              {
                media_update_id: '10',
                media_lease_token: leaseToken,
                media_private_chat_id: '20',
                media_file_id: 'file-id',
                media_file_kind: 'photo',
                media_file_size: 500,
                media_caption: null,
                media_selected_player_id: null,
              },
            ],
          };
        if (sql.includes('from app.get_leased_telegram_onewin_media_binding')) return { rows: [] };
        if (sql.includes('from app.get_leased_telegram_onewin_combined_media_binding'))
          return { rows: [{ origin_inbound_event_id: inboundEventId, request_id: requestId }] };
        throw new Error('Unexpected query');
      },
      async end() {},
    });
    await expect(
      runtime.handle({ version: 1, kind: 'onewin_media_claim' }, Buffer.alloc(0)),
    ).resolves.toEqual({
      version: 1,
      outcome: 'onewin_combined_media_delivery',
      updateId: '10',
      leaseToken,
      privateChatId: '20',
      fileId: 'file-id',
      fileKind: 'photo',
      fileSize: 500,
      caption: null,
      requestToken: encodeTelegramCapabilityId(requestId),
    });
    await runtime.close();
  });

  it('captures combined leased media through the atomic bound SQL function', async () => {
    const requestId = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const leaseToken = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const queries: string[] = [];
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          queries.push(sql);
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('from app.get_leased_telegram_onewin_combined_media_binding'))
            return { rows: [{ origin_inbound_event_id: inboundEventId, request_id: requestId }] };
          if (sql.includes('from app.capture_leased_telegram_onewin_combined_media_candidate')) {
            expect(values[0]).toBe('10');
            expect(values[1]).toBe(leaseToken);
            expect(values[2]).toBe('telebirr');
            expect(values[3]).not.toContain('ABCDEF1234');
            expect(values[8]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
            return {
              rows: [
                {
                  candidate_id: 'bd33c306-7d7a-44a1-a124-73458f0e901f',
                  proof_status: 'pending_source',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          }
          throw new Error('Unexpected query');
        },
        async end() {},
      },
    );
    const action = {
      version: 1,
      kind: 'onewin_combined_media_reference_candidate',
      updateId: '10',
      leaseToken,
      providerCode: 'telebirr',
      transactionReference: 'ABCDEF1234',
    } as const;
    await expect(runtime.handle(action, Buffer.alloc(0))).resolves.toMatchObject({
      outcome: 'onewin_payment_candidate_received',
      providerCode: 'telebirr',
    });
    expect(
      queries.some((sql) => sql.includes('from app.capture_telegram_onewin_payment_candidate')),
    ).toBe(false);
    await runtime.close();
  });

  it('does not attach an earlier bank payment from leased media to a newer 1win card', async () => {
    const newerCard = 'f923315a-57af-4434-8174-2f89c8d5b201';
    const leaseToken = '58eeef22-21eb-4fe6-9f64-8637daed6874';
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql) {
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('from app.get_leased_telegram_onewin_combined_media_binding'))
            return { rows: [{ origin_inbound_event_id: inboundEventId, request_id: newerCard }] };
          if (sql.includes('from app.capture_leased_telegram_onewin_combined_media_candidate'))
            throw Object.assign(
              new Error('This payment needs Support review. Keep your receipt.'),
              {
                code: 'P0001',
              },
            );
          throw new Error('Unexpected query');
        },
        end: async () => undefined,
      },
    );
    const action = {
      version: 1,
      kind: 'onewin_combined_media_reference_candidate',
      updateId: '10',
      leaseToken,
      providerCode: 'cbe_bank',
      transactionReference: 'FT26361ABCDE',
    } as const;
    await expect(runtime.handle(action, Buffer.alloc(0))).resolves.toEqual({
      version: 1,
      outcome: 'onewin_payment_proof_invalid',
    });
    await runtime.close();
  });

  it('binds a 1win CBE v2 submission before reading the bank and stores only its canonical FT', async () => {
    const paymentSessionId = 'bd33c306-7d7a-44a1-a124-73458f0e901f';
    const events: string[] = [];
    vi.stubGlobal('fetch', async () => {
      events.push('bank_fetch');
      return new Response(
        JSON.stringify({
          payment: {
            referenceNo: 'FT26361ABCDE',
            receiver: 'Example Receiver',
            receiverAccount: '1****8468',
            dateTime: 'Dec 27, 2026, 6:04 PM',
            amount: '200.00 ETB',
            status: 'COMPLETED',
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    const runtime = createPostgresTelegramPlayerActionRuntimeCore(
      { ...enabledConfig, financialActionsMode: 'live' },
      {
        async query(sql, values) {
          if (sql.includes('has_function_privilege')) return { rows: [{ ready: true }] };
          if (sql.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (sql.includes('from app.bind_telegram_onewin_proof_event')) {
            events.push('bind');
            expect(values).toEqual([inboundEventId, paymentSessionId, 'cbe_bank', 'v2_link']);
            return {
              rows: [
                {
                  payment_session_id: paymentSessionId,
                  provider_code: 'cbe_bank',
                  late_review_required: false,
                  submission_review_required: false,
                  already_bound: false,
                },
              ],
            };
          }
          if (sql.includes('from app.capture_telegram_onewin_payment_candidate')) {
            events.push('capture');
            expect(values[2]).toBe('cbe_bank');
            expect(values[3]).not.toContain('FT26361ABCDE');
            expect(values[9]).toMatch(/^cbe-bank-v2-token-v1\./u);
            expect(values[10]).toMatch(/^[0-9a-f]{64}$/u);
            return {
              rows: [
                {
                  candidate_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  proof_status: 'pending_source',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          }
          throw new Error('Unexpected 1win v2 query');
        },
        async end() {},
      },
    );
    const action = {
      ...rootAction,
      kind: 'onewin_cbe_bank_v2_command',
      sessionToken: encodeTelegramCapabilityId(paymentSessionId),
      proofKind: 'v2_link',
      receiptUrl: 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp',
    } as const;
    try {
      expect(await runtime.handle(action, Buffer.from(JSON.stringify(action)))).toEqual({
        version: 1,
        outcome: 'onewin_payment_candidate_received',
        providerCode: 'cbe_bank',
        status: 'pending_source',
        duplicateState: 'none',
        requestReplayed: false,
      });
      expect(events).toEqual(['bind', 'bank_fetch', 'capture']);
    } finally {
      vi.unstubAllGlobals();
      await runtime.close();
    }
  });
});

// Legacy fixtures assert the exact SQL sequence from before the Owner Off
// snapshot. Keep those assertions focused on their original behavior, and
// exercise the real snapshot query through the dedicated tests below.
function createPostgresTelegramPlayerActionRuntime(
  config: Parameters<typeof createPostgresTelegramPlayerActionRuntimeCore>[0],
  database?: TelegramPlayerActionDatabase,
) {
  if (!database) return createPostgresTelegramPlayerActionRuntimeCore(config);
  return createPostgresTelegramPlayerActionRuntimeCore(config, {
    async query(query, values) {
      if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled('))
        return { rows: [{ owner_enabled: true }] };
      return database.query(query, values);
    },
    end: () => database.end(),
  });
}

describe('CBE Bank v2 bank-source intake', () => {
  afterEach(() => vi.unstubAllGlobals());

  const receiptUrl = 'https://mbreciept.cbe.com.et/v2-AbCdEfGhIjKlMnOp';
  const reference = 'FT26361ABCDE';
  const config = {
    ...actionConfig,
    financialActionsMode: 'live' as const,
    telegramPlayerActionRuntime: {
      ...enabledActionRuntime,
      deploymentTarget: 'production' as const,
      cbeBankCandidateEnabled: true,
      receiverSmsCandidateProductionEnabled: true,
    },
  };

  function response(referenceNo = reference, status = 'COMPLETED'): Response {
    return new Response(
      JSON.stringify({
        company: { vatReceiptNo: 'FT26361ZZZZZ' },
        payment: {
          referenceNo,
          receiver: 'Example Receiver',
          receiverAccount: '1****8468',
          dateTime: 'Dec 27, 2026, 6:04 PM',
          amount: '200.00 ETB',
          status,
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  }

  it('stops an Owner Off v2 submission before bank I/O or a temporary session', async () => {
    const fetchReceipt = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push(query);
        if (
          query
            .trimStart()
            .startsWith('select inbound_event_id, received_at, inbound_event_already_recorded')
        )
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled(')) {
          expect(values).toEqual(['cbe_bank']);
          return { rows: [{ owner_enabled: false }] };
        }
        throw new Error('Owner Off must stop v2 intake before another query');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntimeCore(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(2);
    expect(fetchReceipt).not.toHaveBeenCalled();
    expect(calls.join(' ')).not.toContain('record_telegram_cbe_bank_v2_unavailable_session');
  });

  it('keeps readiness healthy for Owner Off but fails without the private preflight function', async () => {
    const catalog = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`catalog_${index}`, true]),
    );
    for (const preflightAvailable of [true, false]) {
      const calls: string[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          calls.push(query);
          if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled(')) {
            if (!preflightAvailable)
              throw Object.assign(new Error('function does not exist'), { code: '42883' });
            return { rows: [{ owner_enabled: false }] };
          }
          return { rows: [catalog] };
        },
        async end() {},
      };
      await expect(
        createPostgresTelegramPlayerActionRuntimeCore(config, database).ready(),
      ).resolves.toBe(preflightAvailable);
      expect(calls.at(-1)).toContain('app.telegram_payment_method_owner_enabled');
    }
  });

  it.each(['telebirr', 'cbe_birr', 'cbe_bank'] as const)(
    'stays ready during a revoked Owner-switch grant and closes %s proof intake',
    async (providerCode) => {
      const catalog = Object.fromEntries(
        Array.from({ length: 12 }, (_, index) => [`catalog_${index}`, true]),
      );
      const calls: string[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          calls.push(query);
          if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled('))
            throw Object.assign(
              new Error('permission denied for function telegram_payment_method_owner_enabled'),
              { code: '42501' },
            );
          if (
            query
              .trimStart()
              .startsWith('select inbound_event_id, received_at, inbound_event_already_recorded')
          )
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          return { rows: [catalog] };
        },
        async end() {},
      };
      const runtime = createPostgresTelegramPlayerActionRuntimeCore(config, database);
      await expect(runtime.ready()).resolves.toBe(true);
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'deposit_proof_command',
        providerCode,
        playerId: 'PLAYER-DEMO-42',
        transactionReference: providerCode === 'cbe_bank' ? reference : 'TESTREFERENCE42',
      };
      await expect(runtime.handle(action, Buffer.from(JSON.stringify(action)))).resolves.toEqual({
        version: 1,
        outcome: 'deposit_unavailable',
      });
      expect(
        calls.slice(
          calls.findIndex((query) =>
            query
              .trimStart()
              .startsWith('select inbound_event_id, received_at, inbound_event_already_recorded'),
          ) + 1,
        ),
      ).toHaveLength(1);
    },
  );

  it('stops CBE Bank v2 before HTTP when the Owner-switch grant is revoked', async () => {
    const fetchReceipt = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (
          query
            .trimStart()
            .startsWith('select inbound_event_id, received_at, inbound_event_already_recorded')
        )
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled('))
          throw Object.assign(
            new Error('permission denied for function telegram_payment_method_owner_enabled'),
            { code: '42501' },
          );
        throw new Error('The revoked grant must stop v2 before bank I/O or capture.');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntimeCore(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(2);
    expect(fetchReceipt).not.toHaveBeenCalled();
  });

  it('does not hide unrelated permission errors from readiness', async () => {
    const catalog = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`catalog_${index}`, true]),
    );
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled('))
          throw Object.assign(new Error('permission denied for table owner_deposit_availability'), {
            code: '42501',
          });
        return { rows: [catalog] };
      },
      async end() {},
    };
    await expect(
      createPostgresTelegramPlayerActionRuntimeCore(config, database).ready(),
    ).resolves.toBe(false);
  });

  it.each(['cbe_bank', 'cbe_birr', 'telebirr'] as const)(
    'stops an Owner Off %s FT or wallet submission before candidate capture',
    async (providerCode) => {
      const calls: string[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query, values) {
          calls.push(query);
          if (query.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled(')) {
            expect(values).toEqual([providerCode]);
            return { rows: [{ owner_enabled: false }] };
          }
          throw new Error('Owner Off must stop proof capture before another query');
        },
        async end() {},
      };
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'deposit_proof_command',
        providerCode,
        playerId: 'PLAYER-DEMO-42',
        transactionReference: providerCode === 'cbe_bank' ? reference : 'TEST-REFERENCE-42',
      };
      await expect(
        createPostgresTelegramPlayerActionRuntimeCore(config, database).handle(
          action,
          Buffer.from(JSON.stringify(action)),
        ),
      ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
      expect(calls).toHaveLength(2);
    },
  );

  it('maps a method switched Off after admission to the same unavailable outcome', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled(')) {
          expect(values).toEqual(['cbe_birr']);
          return { rows: [{ owner_enabled: true }] };
        }
        if (query.includes('capture_telegram_receiver_sms_candidate'))
          throw Object.assign(new Error('This payment method is paused by the Owner.'), {
            code: 'P0001',
          });
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'cbe_birr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference: 'TESTREFERENCE42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntimeCore(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(3);
  });

  it('stops an unavailable-v2 session if Bank turns Off during the bank read', async () => {
    const fetchReceipt = vi.fn(async () => new Response(null, { status: 502 }));
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.trimStart().startsWith('select app.telegram_payment_method_owner_enabled('))
          return { rows: [{ owner_enabled: true }] };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as session_ready')) return { rows: [{ session_ready: true }] };
        if (query.includes('record_telegram_cbe_bank_v2_unavailable_session'))
          throw Object.assign(new Error('This payment method is paused by the Owner.'), {
            code: 'P0001',
          });
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntimeCore(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
    expect(calls.at(-1)).toContain('record_telegram_cbe_bank_v2_unavailable_session');
  });

  it('resolves the bank FT and stores the FT plus v2 token only in protected form', async () => {
    const fetchReceipt = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as ft_ready')) return { rows: [{ ft_ready: true, v2_ready: true }] };
        if (query.includes('capture_telegram_cbe_bank_v2_candidate'))
          return {
            rows: [
              {
                candidate_id: '22222222-2222-4222-8222-222222222222',
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toMatchObject({ outcome: 'cbe_bank_candidate_received' });
    expect(fetchReceipt).toHaveBeenCalledWith(
      'https://mbreciept.cbe.com.et/api/receipt/v2-AbCdEfGhIjKlMnOp',
      expect.any(Object),
    );
    expect(calls[3]?.query).toContain('capture_telegram_cbe_bank_v2_candidate_with_explicit_retry');
    expect(calls[3]?.values).toHaveLength(10);
    expect(JSON.stringify(calls)).not.toContain(reference);
    expect(JSON.stringify(calls)).not.toContain('v2-AbCdEfGhIjKlMnOp');
  });

  it.each([
    {
      description: 'asks to correct a conflicting FT',
      bankStatus: 'COMPLETED',
      claimedReference: 'FT26361XXXXX',
      outcome: 'cbe_bank_v2_reference_conflict',
    },
    {
      description: 'reports a readable non-completed bank receipt',
      bankStatus: 'PENDING',
      claimedReference: undefined,
      outcome: 'cbe_bank_v2_not_completed',
    },
  ])('$description before candidate intake', async ({ bankStatus, claimedReference, outcome }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response(reference, bankStatus)),
    );
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('capture_telegram_cbe_bank_v2_candidate'))
          return { rows: [{ ready: true, followup_ready: false }] };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
      ...(claimedReference ? { claimedReference } : {}),
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome });
    expect(calls).toHaveLength(2);
  });

  it.each([404, 502])('asks for the FT when the bank v2 endpoint returns %i', async (status) => {
    const fetchReceipt = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as session_ready')) return { rows: [{ session_ready: true }] };
        if (query.includes('record_telegram_cbe_bank_v2_unavailable_session'))
          return { rows: [{ recorded: true, support_required: false }] };
        if (query.includes('capture_telegram_cbe_bank_v2_candidate'))
          return { rows: [{ ready: true, followup_ready: false }] };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'cbe_bank_v2_reference_needed' });
    expect(calls).toHaveLength(status === 502 ? 4 : 2);
    expect(fetchReceipt).toHaveBeenCalledTimes(status === 502 ? 2 : 1);
    expect(JSON.stringify(calls)).not.toContain('v2-AbCdEfGhIjKlMnOp');
    if (status === 502) {
      expect(calls[3]?.query).toContain('record_telegram_cbe_bank_v2_unavailable_session');
      expect(calls[3]?.values).toEqual([
        inboundEventId,
        'PLAYER-DEMO-42',
        expect.stringMatching(/^[0-9a-f]{64}$/u),
        null,
      ]);
    }
  });

  it('lets a durable support notice replace the FT prompt for a prior PDF failure', async () => {
    const fetchReceipt = vi.fn(async () => new Response(null, { status: 502 }));
    vi.stubGlobal('fetch', fetchReceipt);
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as session_ready')) return { rows: [{ session_ready: true }] };
        if (query.includes('record_telegram_cbe_bank_v2_unavailable_session'))
          return { rows: [{ recorded: true, support_required: true }] };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
      claimedReference: reference,
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'cbe_bank_v2_support_queued' });
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
    expect(calls[3]?.values[3]).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/u));
    expect(JSON.stringify(calls)).not.toContain(reference);
    expect(JSON.stringify(calls)).not.toContain('v2-AbCdEfGhIjKlMnOp');
  });

  it.each(['55P03', '40P01', '40001'])(
    'asks for the FT after a rolled-back v2 session contention (%s)',
    async (code) => {
      const fetchReceipt = vi.fn(async () => new Response(null, { status: 502 }));
      vi.stubGlobal('fetch', fetchReceipt);
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          if (query.includes('record_public_telegram_action_inbound_event'))
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date(),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
          if (query.includes('as session_ready')) return { rows: [{ session_ready: true }] };
          if (query.includes('record_telegram_cbe_bank_v2_unavailable_session'))
            throw Object.assign(new Error('transaction rolled back'), { code });
          throw new Error('unexpected statement');
        },
        async end() {},
      };
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'cbe_bank_v2_proof_command',
        receiptUrl,
        playerId: 'PLAYER-DEMO-42',
      };
      await expect(
        createPostgresTelegramPlayerActionRuntime(config, database).handle(
          action,
          Buffer.from(JSON.stringify(action)),
        ),
      ).resolves.toEqual({ version: 1, outcome: 'cbe_bank_v2_reference_needed' });
      expect(fetchReceipt).toHaveBeenCalledTimes(2);
    },
  );

  it('does not add an FT prompt when the v2 session outcome is uncertain', async () => {
    const fetchReceipt = vi.fn(async () => new Response(null, { status: 502 }));
    vi.stubGlobal('fetch', fetchReceipt);
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as session_ready')) return { rows: [{ session_ready: true }] };
        if (query.includes('record_telegram_cbe_bank_v2_unavailable_session'))
          throw new Error('connection lost before the response');
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).rejects.toMatchObject({ name: 'TelegramPlayerActionRuntimeUnavailableError' });
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
  });

  it('captures a verified v2 receipt recovered on the second technical read', async () => {
    const fetchReceipt = vi
      .fn<(...args: Parameters<typeof fetch>) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(response());
    vi.stubGlobal('fetch', fetchReceipt);
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as ft_ready')) return { rows: [{ ft_ready: true, v2_ready: true }] };
        if (query.includes('capture_telegram_cbe_bank_v2_candidate'))
          return {
            rows: [
              {
                candidate_id: '22222222-2222-4222-8222-222222222222',
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toMatchObject({ outcome: 'cbe_bank_candidate_received' });
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
  });

  it('fails closed if the explicit FT and v2 retry grants are only partly active', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response()),
    );
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: true, followup_ready: true }] };
        if (query.includes('as ft_ready')) return { rows: [{ ft_ready: true, v2_ready: false }] };
        throw new Error('capture must not run with partial grants');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).rejects.toThrow('The Telegram Player-ID action runtime is unavailable.');
    expect(calls).toHaveLength(3);
  });

  it('asks for the FT before the v2 database grant is installed', async () => {
    const fetchReceipt = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetchReceipt);
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('as ready')) return { rows: [{ ready: false, followup_ready: false }] };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'cbe_bank_v2_proof_command',
      receiptUrl,
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'cbe_bank_v2_reference_needed' });
    expect(fetchReceipt).not.toHaveBeenCalled();
  });
});

describe('CBE Birr instruction-bound no-money intake', () => {
  const instructionId = '17830f40-ef8f-4fe4-ab6b-57187c93e81e';
  const reference = 'SYNTHCBE0001';
  const instruction: TelegramPrivateActionEnvelope = {
    ...rootAction,
    kind: 'cbe_birr_dry_run_instruction_command',
    playerId: 'PLAYER-DEMO-42',
  };
  const proof: TelegramPrivateActionEnvelope = {
    ...rootAction,
    kind: 'cbe_birr_bound_dry_run_proof_command',
    instructionToken: encodeTelegramCapabilityId(instructionId),
    playerId: 'PLAYER-DEMO-42',
    transactionReference: reference,
  };

  const productionNoMoneyConfig = {
    ...actionConfig,
    financialActionsMode: 'live' as const,
    telegramPlayerActionRuntime: {
      ...enabledActionRuntime,
      deploymentTarget: 'production' as const,
      projectReference: 'xzztugbgtulptnbpoelr' as const,
      connection: {
        ...enabledActionRuntime.connection,
        host: 'db.xzztugbgtulptnbpoelr.supabase.co',
      },
      cbeBirrBoundNoMoneyProductionEnabled: true,
    },
  };

  it.each([instruction, proof])('rejects %s while the production gate is off', async (action) => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(0);
  });

  it('issues an opaque instruction and records only a bound synthetic proof in production', async () => {
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-18T00:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('issue_telegram_cbe_birr_dry_run_instruction')) {
          return {
            rows: [
              {
                instruction_id: instructionId,
                issued_at: new Date('2026-10-18T00:00:00.000Z'),
                expires_at: new Date('2026-10-18T01:00:00.000Z'),
                request_replayed: false,
              },
            ],
          };
        }
        if (query.includes('capture_telegram_cbe_birr_bound_dry_run_proof')) {
          return {
            rows: [
              {
                deposit_proof_request_id: depositProofRequestId,
                provider_code: 'cbe_birr',
                proof_status: 'proof_received',
                submitted_at: new Date('2026-10-18T00:01:00.000Z'),
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(productionNoMoneyConfig, database);
    await expect(
      runtime.handle(instruction, Buffer.from(JSON.stringify(instruction))),
    ).resolves.toEqual({
      version: 1,
      outcome: 'cbe_birr_dry_run_instruction_preview',
      instructionToken: encodeTelegramCapabilityId(instructionId),
      expiresAt: '2026-10-18T01:00:00.000Z',
      acceptsPayments: false,
    });
    await expect(runtime.handle(proof, Buffer.from(JSON.stringify(proof)))).resolves.toMatchObject({
      version: 1,
      outcome: 'deposit_proof_received',
      providerCode: 'cbe_birr',
      financialMode: 'dry_run',
    });
    expect(
      calls.map(({ query }) => query).filter((query) => query.includes('cbe_birr')),
    ).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain(reference);
  });

  it('rejects a real reference before recording an inbound event in production no-money mode', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action = { ...proof, transactionReference: 'REALREF1234' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(productionNoMoneyConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(0);
  });
});

describe('bot-only Telegram deposit outcome runtime', () => {
  it.each([
    'cbe_bank_pdf_alternate',
    'cbe_bank_v2_alternate',
    'cbe_bank_support_unavailable',
    'review_needed',
    'review_correction',
  ] as const)('projects the %s interim notice without an amount', async (outcomeCode) => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_deposit_outcome_notification');
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: outcomeCode,
              notification_amount_minor: null,
              notification_reference_masked: '***1A2B',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).resolves.toMatchObject({
      outcome: 'deposit_outcome_delivery',
      outcomeCode,
      amountMinor: null,
      referenceMasked: '***1A2B',
    });
  });

  it('projects a verified-waiting message without an amount or inbound mutation', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_deposit_outcome_notification');
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: 'verified_waiting',
              notification_amount_minor: null,
              notification_reference_masked: '***1A2B',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).resolves.toMatchObject({
      outcome: 'deposit_outcome_delivery',
      outcomeCode: 'verified_waiting',
      amountMinor: null,
      referenceMasked: '***1A2B',
    });
  });

  it('projects a same-customer already-used final outcome without an amount', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_deposit_outcome_notification');
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: 'already_used',
              notification_amount_minor: null,
              notification_reference_masked: '***1A2B',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).resolves.toMatchObject({
      outcome: 'deposit_outcome_delivery',
      outcomeCode: 'already_used',
      amountMinor: null,
    });
  });

  it('projects an explicit invalid-reference final outcome for immediate bot delivery', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_deposit_outcome_notification');
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: 'invalid_reference',
              notification_amount_minor: null,
              notification_reference_masked: '***1A2B',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).resolves.toMatchObject({
      outcome: 'deposit_outcome_delivery',
      outcomeCode: 'invalid_reference',
      amountMinor: null,
      referenceMasked: '***1A2B',
    });
  });

  it('projects a receiver-change review without inventing a credited amount', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_deposit_outcome_notification');
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: 'manual_review',
              notification_amount_minor: null,
              notification_reference_masked: '***1A2B',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).resolves.toMatchObject({
      outcome: 'deposit_outcome_delivery',
      outcomeCode: 'manual_review',
      amountMinor: null,
    });
  });

  it('claims and completes a final outcome without recording a customer inbound event', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('claim_telegram_deposit_outcome_notification')) {
          return {
            rows: [
              {
                notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
                notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
                notification_private_chat_id: '123456789',
                notification_outcome_code: 'credited',
                notification_amount_minor: '3000',
                notification_reference_masked: '***1A2B',
              },
            ],
          };
        }
        if (query.includes('complete_telegram_deposit_outcome_notification')) {
          return { rows: [{ accepted: true }] };
        }
        throw new Error('Unexpected customer-action statement.');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const claim: TelegramPrivateActionEnvelope = { version: 1, kind: 'deposit_outcome_claim' };
    expect(await runtime.handle(claim, Buffer.from(JSON.stringify(claim)))).toMatchObject({
      outcome: 'deposit_outcome_delivery',
      amountMinor: '3000',
      privateChatId: '123456789',
    });
    const complete: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'deposit_outcome_complete',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      deliveryResult: 'sent',
      telegramMessageId: 42,
    };
    expect(await runtime.handle(complete, Buffer.from(JSON.stringify(complete)))).toEqual({
      version: 1,
      outcome: 'deposit_outcome_completed',
      accepted: true,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.values).toEqual([complete.notificationId, complete.leaseToken, 'sent', 42]);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
  });
});

describe('bot-only Telegram Player validation outcome runtime', () => {
  it('claims and completes only a bounded private notification without an inbound event', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('claim_telegram_player_validation_notification')) {
          return {
            rows: [
              {
                notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
                notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
                notification_private_chat_id: '123456789',
                notification_outcome_code: 'selected',
              },
            ],
          };
        }
        if (query.includes('complete_telegram_player_validation_notification')) {
          return { rows: [{ accepted: true }] };
        }
        throw new Error('Unexpected customer-action statement.');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'player_validation_outcome_claim',
    };
    expect(await runtime.handle(claim, Buffer.from(JSON.stringify(claim)))).toEqual({
      version: 1,
      outcome: 'player_validation_outcome_delivery',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      outcomeCode: 'selected',
    });
    const complete: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'player_validation_outcome_complete',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      deliveryResult: 'sent',
      telegramMessageId: 42,
    };
    expect(await runtime.handle(complete, Buffer.from(JSON.stringify(complete)))).toEqual({
      version: 1,
      outcome: 'player_validation_outcome_completed',
      accepted: true,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.values).toEqual([complete.notificationId, complete.leaseToken, 'sent', 42]);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
  });

  it('rejects a malformed or invented approval outcome', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query() {
        return {
          rows: [
            {
              notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
              notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              notification_private_chat_id: '123456789',
              notification_outcome_code: 'approved_without_find',
            },
          ],
        };
      },
      async end() {},
    };
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'player_validation_outcome_claim',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        claim,
        Buffer.from(JSON.stringify(claim)),
      ),
    ).rejects.toThrow('unavailable');
  });
});

describe('bot-only referral notification runtime', () => {
  it('claims and completes a bounded reward message without customer input', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('claim_telegram_referral_notification'))
          return {
            rows: [
              {
                notification_id: '7e868cac-6ef2-4203-ad6e-449043111937',
                notification_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
                notification_private_chat_id: '123456789',
                notification_outcome_code: 'earned',
                notification_amount_minor: '1000',
                notification_available_minor: '3000',
                notification_can_request_credit: true,
              },
            ],
          };
        if (query.includes('complete_telegram_referral_notification'))
          return { rows: [{ accepted: true }] };
        throw new Error('Unexpected customer-action statement.');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const claim: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'referral_notification_claim',
    };
    expect(await runtime.handle(claim, Buffer.from(JSON.stringify(claim)))).toMatchObject({
      outcome: 'referral_notification_delivery',
      amountMinor: '1000',
      availableMinor: '3000',
      canRequestCredit: true,
    });
    const complete: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'referral_notification_complete',
      notificationId: '7e868cac-6ef2-4203-ad6e-449043111937',
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      deliveryResult: 'sent',
      telegramMessageId: 42,
    };
    expect(await runtime.handle(complete, Buffer.from(JSON.stringify(complete)))).toEqual({
      version: 1,
      outcome: 'referral_notification_completed',
      accepted: true,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.values).toEqual([complete.notificationId, complete.leaseToken, 'sent', 42]);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
  });
});

describe('bot-only Telegram temporary deposit message runtime', () => {
  it('records, claims, and completes a deletion without recording a customer inbound event', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('claim_telegram_deposit_temporary_deletion')) {
          return {
            rows: [
              {
                cleanup_update_id: '123',
                cleanup_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
                cleanup_private_chat_id: '123456789',
                cleanup_message_id: '42',
              },
            ],
          };
        }
        return { rows: [{ accepted: true }] };
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const actions: TelegramPrivateActionEnvelope[] = [
      {
        version: 1,
        kind: 'deposit_temporary_record',
        updateId: '123',
        privateChatId: '123456789',
        telegramMessageId: 42,
      },
      { version: 1, kind: 'deposit_temporary_cleanup_claim' },
      {
        version: 1,
        kind: 'deposit_temporary_cleanup_complete',
        updateId: '123',
        leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
        deletionResult: 'deleted',
      },
    ];
    expect(await runtime.handle(actions[0]!, Buffer.from(JSON.stringify(actions[0])))).toEqual({
      version: 1,
      outcome: 'deposit_temporary_recorded',
      accepted: true,
    });
    expect(
      await runtime.handle(actions[1]!, Buffer.from(JSON.stringify(actions[1]))),
    ).toMatchObject({
      outcome: 'deposit_temporary_cleanup_delivery',
      updateId: '123',
      privateChatId: '123456789',
      telegramMessageId: 42,
    });
    expect(await runtime.handle(actions[2]!, Buffer.from(JSON.stringify(actions[2])))).toEqual({
      version: 1,
      outcome: 'deposit_temporary_cleanup_completed',
      accepted: true,
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.values).toEqual(['123', '123456789', 42]);
    expect(calls[2]?.values).toEqual(['123', '03618c2d-47d4-44ea-b681-9c4a0a4d1fab', 'deleted']);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
  });
});

describe('bot-only durable Telegram media queue runtime', () => {
  it('enqueues, claims, and completes without consuming the original Telegram update', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('enqueue_telegram_kemerbet_deposit_media'))
          return { rows: [{ accepted: true, newly_enqueued: true }] };
        if (query.includes('claim_telegram_deposit_media'))
          return {
            rows: [
              {
                media_update_id: '123',
                media_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
                media_private_chat_id: '456',
                media_file_id: 'AgAC_safe',
                media_file_kind: 'pdf',
                media_file_size: 1024,
                media_caption: null,
                media_selected_player_id: 'PLAYER-1',
              },
            ],
          };
        return { rows: [{ accepted: true }] };
      },
      async end() {},
    };
    const config = {
      ...actionConfig,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        receiverSmsCandidateProductionEnabled: true,
      },
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(config, database);
    const enqueue: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'deposit_media_enqueue',
      updateId: '123',
      privateChatId: '456',
      fileId: 'AgAC_safe',
      fileKind: 'pdf',
      fileSize: 1024,
      caption: null,
      promptPlayerId: null,
    };
    expect(await runtime.handle(enqueue, Buffer.from(JSON.stringify(enqueue)))).toEqual({
      version: 1,
      outcome: 'deposit_media_enqueued',
      accepted: true,
      newlyEnqueued: true,
    });
    expect(
      await runtime.handle({ version: 1, kind: 'deposit_media_claim' }, Buffer.alloc(0)),
    ).toMatchObject({
      outcome: 'deposit_media_delivery',
      updateId: '123',
      selectedPlayerId: 'PLAYER-1',
    });
    expect(
      await runtime.handle(
        {
          version: 1,
          kind: 'deposit_media_complete',
          updateId: '123',
          leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
          processingResult: 'complete',
        },
        Buffer.alloc(0),
      ),
    ).toEqual({
      version: 1,
      outcome: 'deposit_media_completed',
      accepted: true,
    });
    expect(calls).toHaveLength(3);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(
      'record_public_telegram_action_inbound_event',
    );
  });
});

describe('bot-only one-hour instruction expiry runtime', () => {
  it('projects whether a final result has already shown the main menu', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        expect(query).toContain('claim_telegram_payment_instruction_expiry');
        return {
          rows: [
            {
              instruction_event_id: inboundEventId,
              instruction_lease_token: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
              instruction_private_chat_id: '123456789',
              instruction_message_id: '42',
              instruction_suppress_menu: true,
            },
          ],
        };
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'payment_instruction_expiry_claim',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'payment_instruction_expiry_delivery',
      instructionEventId: inboundEventId,
      leaseToken: '03618c2d-47d4-44ea-b681-9c4a0a4d1fab',
      privateChatId: '123456789',
      telegramMessageId: 42,
      suppressMenu: true,
    });
  });
});

describe('Postgres Telegram Player-ID action runtime', () => {
  it('probes screenshot SMS before creating any Telegram inbound event', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        return { rows: [{ correction_index: 1 }] };
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      version: 1,
      kind: 'receiver_sms_screenshot_reference_probe',
      providerCode: 'telebirr',
      transactionReference: 'DK0S123456',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(
        {
          ...actionConfig,
          financialActionsMode: 'live',
          telegramPlayerActionRuntime: {
            ...enabledActionRuntime,
            deploymentTarget: 'production',
            receiverSmsCandidateProductionEnabled: true,
          },
        },
        database,
      ).handle(action, Buffer.from(JSON.stringify(action))),
    ).resolves.toMatchObject({
      outcome: 'receiver_sms_screenshot_reference_probe',
      correctionIndex: 1,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('probe_receiver_sms_screenshot_reference');
  });

  it('publicly onboards the action update before issuing a deterministic non-financial menu', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('issue_telegram_player_registration_capability')) {
          return {
            rows: [
              {
                result_capability_id: values[1],
                capability_expires_at: new Date('2026-08-11T12:05:00.000Z'),
                expected_conversation_version: '1',
                origin_inbound_event_already_consumed: false,
              },
            ],
          };
        }
        if (query.includes('get_telegram_saved_player_selection')) {
          return { rows: [] };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
    const rawBody = Buffer.from(JSON.stringify(rootAction), 'utf8');
    const result = await runtime.handle(rootAction, rawBody);

    expect(result.outcome).toBe('menu');
    expect(calls).toHaveLength(3);
    expect(calls[0]?.values.slice(0, 3)).toEqual(['10', '20', '20']);
    expect(calls[0]?.values[3]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(calls[0]?.query).toContain('record_public_telegram_action_inbound_event');
    expect(calls[0]?.query).not.toContain('record_admitted_telegram_private_inbound_event');
    expect(calls[1]?.values[0]).toBe(inboundEventId);
    expect(calls.map((call) => call.query).join('\n')).not.toContain(rawBody.toString('utf8'));
  });

  it('saves an eligible Player selection without preparing a payment', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('save_telegram_player_selection')) {
          return { rows: [{ selected_player_id: 'PLAYER-DEMO-42', request_replayed: false }] };
        }
        throw new Error('unexpected payment query');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'save_player_selection_command',
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'player_selection_saved',
      playerId: 'PLAYER-DEMO-42',
    });
    expect(calls).toHaveLength(2);
    expect(calls.join('\n')).not.toMatch(/prepare_telegram|capture_telegram/u);
  });

  it('queues a Player Find without selecting a beneficiary or preparing a payment', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('save_telegram_player_selection')) {
          throw Object.assign(new Error('The Player ID has no reusable signed verification.'), {
            code: 'P0001',
          });
        }
        if (query.includes('request_telegram_player_validation')) {
          return {
            rows: [{ request_id: 'c9a28bac-1e81-4b87-b225-872e63f1d0c5', request_replayed: false }],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'player_validation_request_command',
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'player_validation_queued' });
    expect(calls).toHaveLength(3);
    expect(calls[1]?.query).toContain('save_telegram_player_selection');
    expect(calls[2]?.values).toEqual([inboundEventId, 'PLAYER-DEMO-42']);
    expect(calls.map((call) => call.query).join('\n')).not.toMatch(
      /prepare_telegram|capture_telegram|transfer/u,
    );
  });

  it('reuses a signed eligible Player without queuing another Companion Find', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date(),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('save_telegram_player_selection')) {
          return { rows: [{ selected_player_id: '28379330', request_replayed: false }] };
        }
        throw new Error('Unexpected query.');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'player_validation_request_command',
      playerId: '28379330',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'player_selection_saved', playerId: '28379330' });
    expect(calls).toHaveLength(2);
    expect(calls.join('\n')).not.toContain('request_telegram_player_validation');
  });

  it('fails closed when Player validation intake does not return a request identity', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('save_telegram_player_selection')) {
          throw Object.assign(new Error('The Player ID has no reusable signed verification.'), {
            code: 'P0001',
          });
        }
        if (query.includes('request_telegram_player_validation')) {
          return { rows: [{ request_id: null, request_replayed: false }] };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'player_validation_request_command',
      playerId: 'PLAYER-DEMO-42',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).rejects.toThrow('unavailable');
  });

  it('does not prepare a payment when the Telegram identity has no saved Player', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('get_telegram_saved_player_selection')) return { rows: [] };
        throw new Error('unexpected payment query');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'saved_telebirr_destination_command',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action)),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'player_selection_missing' });
    expect(calls).toHaveLength(2);
    expect(calls.join('\n')).not.toMatch(/prepare_telegram|capture_telegram/u);
  });

  it('expires an already-stale Player-ID prompt before asking the root menu caller to restart', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('issue_telegram_player_registration_capability')) {
          throw { code: 'P0001' };
        }
        if (query.includes('expire_telegram_player_registration_action')) {
          return {
            rows: [
              {
                player_registration_action_id: '8392154c-85b2-47b2-b84d-2aee97cd468f',
                action_status: 'expired',
                conversation_version: '2',
                origin_inbound_event_already_consumed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        rootAction,
        Buffer.from(JSON.stringify(rootAction), 'utf8'),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'restart_required' });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.query).toContain('expire_telegram_player_registration_action');
    expect(calls[2]?.values[0]).toBe(inboundEventId);
    expect(calls[2]?.values[1]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
  });

  it('keeps an unrelated root-menu database failure fail-closed without attempting expiry', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        throw new Error('synthetic database failure');
      },
      async end() {},
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        rootAction,
        Buffer.from(JSON.stringify(rootAction), 'utf8'),
      ),
    ).rejects.toMatchObject({ name: 'TelegramPlayerActionRuntimeUnavailableError' });
    expect(calls).toHaveLength(2);
    expect(calls.join('\n')).not.toContain('expire_telegram_player_registration_action');
  });

  it('creates only a pending validation request for publicly onboarded Player-ID text', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('submit_telegram_player_registration_input')) {
          expect(values[1]).toBe('KM12345');
          return {
            rows: [
              {
                result_outcome: 'completed',
                result_reason_code: 'accepted_pending_validation',
                request_status: 'pending_validation',
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'player_id_text',
      playerId: 'KM12345',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'player_id_pending' });
  });

  it('reports a previously validated Player ID as already registered', async () => {
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-11T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('submit_telegram_player_registration_input')) {
          expect(values[1]).toBe('KM12345');
          return {
            rows: [
              {
                result_outcome: 'completed',
                result_reason_code: 'player_registration_requested',
                request_status: 'exists',
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'player_id_text',
      playerId: 'KM12345',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'player_id_exists' });
  });

  it('returns only the receiver name and mask while the API financial gate is dry-run', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-12T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('prepare_telegram_telebirr_destination')) {
          expect(values).toEqual([
            inboundEventId,
            'PLAYER-DEMO-42',
            expect.stringMatching(/^hmac-sha256-v1:[0-9a-f]{64}$/u),
          ]);
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: 'must-not-be-opened',
                receiver_account_reference_fingerprint: 'must-not-be-opened',
                receiver_account_masked: '***0042',
                payments_enabled: true,
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const destinationAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'telebirr_deposit_destination_command',
      playerId: 'PLAYER-DEMO-42',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        destinationAction,
        Buffer.from(JSON.stringify(destinationAction), 'utf8'),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'telebirr_deposit_preview',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountMasked: '***0042',
      acceptsPayments: false,
    });
    expect(JSON.stringify(calls)).not.toContain('must-not-be-opened');
  });

  it('presents a payable TeleBirr destination only when routine production and SQL authority are live', async () => {
    const calls: string[] = [];
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: '0000000042',
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-07T19:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('prepare_telegram_live_telebirr_destination')) {
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: protectedReceiver.ciphertext,
                receiver_account_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_account_masked: protectedReceiver.masked,
                payments_enabled: true,
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const productionCandidateConfig = {
      ...actionConfig,
      financialActionsMode: 'live' as const,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        deploymentTarget: 'production' as const,
        routineTelebirrCandidateProductionEnabled: true,
      },
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'telebirr_deposit_destination_command',
      playerId: 'PLAYER-DEMO-42',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(productionCandidateConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toMatchObject({
      outcome: 'telebirr_deposit_destination',
      receiverAccountReference: '0000000042',
      acceptsPayments: true,
    });
    expect(calls[1]).toContain('prepare_telegram_live_telebirr_destination');
  });

  it('opens only the protected CBE SMS receiver for a saved eligible Player', async () => {
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'cbe_birr',
        reference: '0000000042',
        secrets: { encryptionSecret: '1'.repeat(64), fingerprintSecret: '2'.repeat(64) },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-22T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('get_telegram_saved_player_selection'))
          return {
            rows: [{ selected_player_id: 'PLAYER-DEMO-42' }],
          };
        if (query.includes('prepare_telegram_live_cbe_sms_destination'))
          return {
            rows: [
              {
                provider_code: 'cbe_birr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: protectedReceiver.ciphertext,
                receiver_account_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_account_masked: protectedReceiver.masked,
                payments_enabled: true,
              },
            ],
          };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const config = {
      ...actionConfig,
      financialActionsMode: 'live' as const,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        receiverSmsCandidateProductionEnabled: true,
      },
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'saved_cbe_sms_destination_command',
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toMatchObject({
      outcome: 'cbe_sms_deposit_destination',
      selectedPlayerId: 'PLAYER-DEMO-42',
      receiverAccountReference: '0000000042',
      acceptsPayments: true,
    });
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain('prepare_telegram_live_cbe_sms_destination');
  });

  it('uses each live Owner receiver for the combined card and supports CBE-only availability', async () => {
    const secrets = { encryptionSecret: '1'.repeat(64), fingerprintSecret: '2'.repeat(64) };
    const telebirr = protectReceiverAccountReference(
      { provider: 'telebirr', reference: '0000000042', secrets },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const cbe = protectReceiverAccountReference(
      { provider: 'cbe_birr', reference: '0000000043', secrets },
      { nonce: () => Buffer.alloc(12, 8) },
    );
    const bank = protectReceiverAccountReference(
      { provider: 'cbe_bank', reference: '1000000006789', secrets },
      { nonce: () => Buffer.alloc(12, 9) },
    );
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event'))
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-22T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        if (query.includes('get_telegram_saved_player_selection'))
          return { rows: [{ selected_player_id: 'PLAYER-DEMO-42' }] };
        if (query.includes('prepare_telegram_live_telebirr_destination'))
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'TeleBirr Owner Name',
                receiver_account_reference_ciphertext: telebirr.ciphertext,
                receiver_account_reference_fingerprint: telebirr.fingerprint,
                receiver_account_masked: telebirr.masked,
                payments_enabled: true,
                request_replayed: false,
              },
            ],
          };
        if (query.includes('prepare_telegram_live_cbe_sms_destination'))
          return {
            rows: [
              {
                provider_code: 'cbe_birr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'CBE Owner Name',
                receiver_account_reference_ciphertext: cbe.ciphertext,
                receiver_account_reference_fingerprint: cbe.fingerprint,
                receiver_account_masked: cbe.masked,
                payments_enabled: true,
              },
            ],
          };
        if (query.includes('prepare_telegram_cbe_bank_destination'))
          return {
            rows: [
              {
                provider_code: 'cbe_bank',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'CBE Bank Owner Name',
                receiver_account_reference_ciphertext: bank.ciphertext,
                receiver_account_reference_fingerprint: bank.fingerprint,
                receiver_account_masked: bank.masked,
                payments_enabled: true,
              },
            ],
          };
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const config = {
      ...actionConfig,
      financialActionsMode: 'live' as const,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        deploymentTarget: 'production' as const,
        routineTelebirrCandidateProductionEnabled: true,
        receiverSmsCandidateProductionEnabled: true,
        cbeBankCandidateEnabled: true,
      },
    };
    const both: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'saved_combined_destination_command',
      providerCodes: ['telebirr', 'cbe_birr'],
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        both,
        Buffer.from(JSON.stringify(both), 'utf8'),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'combined_deposit_destination',
      selectedPlayerId: 'PLAYER-DEMO-42',
      acceptsPayments: true,
      receivers: [
        {
          providerCode: 'telebirr',
          providerName: 'TeleBirr',
          receiverAccountHolderName: 'TeleBirr Owner Name',
          receiverAccountReference: '0000000042',
          receiverAccountMasked: '***0042',
        },
        {
          providerCode: 'cbe_birr',
          providerName: 'CBE Birr',
          receiverAccountHolderName: 'CBE Owner Name',
          receiverAccountReference: '0000000043',
          receiverAccountMasked: '***0043',
        },
      ],
    });
    expect(
      calls.some((query) => query.includes('prepare_telegram_live_telebirr_destination')),
    ).toBe(true);
    const three: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'saved_combined_destination_command',
      providerCodes: ['telebirr', 'cbe_birr', 'cbe_bank'],
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        three,
        Buffer.from(JSON.stringify(three), 'utf8'),
      ),
    ).resolves.toMatchObject({
      outcome: 'combined_deposit_destination',
      receivers: [
        { providerCode: 'telebirr' },
        { providerCode: 'cbe_birr' },
        { providerCode: 'cbe_bank', receiverAccountReference: '1000000006789' },
      ],
    });
    calls.length = 0;
    const cbeOnly: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'saved_combined_destination_command',
      providerCodes: ['cbe_birr'],
    };
    await expect(
      createPostgresTelegramPlayerActionRuntime(config, database).handle(
        cbeOnly,
        Buffer.from(JSON.stringify(cbeOnly), 'utf8'),
      ),
    ).resolves.toMatchObject({
      outcome: 'combined_deposit_destination',
      receivers: [{ providerCode: 'cbe_birr', receiverAccountHolderName: 'CBE Owner Name' }],
    });
    expect(
      calls.some((query) => query.includes('prepare_telegram_live_telebirr_destination')),
    ).toBe(false);
  });

  it('opens a non-submittable 25 ETB receiver review with payment authorization disabled', async () => {
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: '0000000042',
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-09-14T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('prepare_telegram_telebirr_destination')) {
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: protectedReceiver.ciphertext,
                receiver_account_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_account_masked: protectedReceiver.masked,
                payments_enabled: false,
                receiver_review_enabled: true,
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const destinationAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'telebirr_deposit_destination_command',
      playerId: 'PLAYER-DEMO-42',
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(receiverReviewActionConfig, database);

    await expect(
      runtime.handle(destinationAction, Buffer.from(JSON.stringify(destinationAction), 'utf8')),
    ).resolves.toEqual({
      version: 1,
      outcome: 'telebirr_deposit_destination_review',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountReference: '0000000042',
      receiverAccountMasked: '***0042',
      amountMinor: '2500',
      currencyCode: 'ETB',
      acceptsPayments: false,
    });
  });

  it.each([
    { payments_enabled: false, receiver_review_enabled: false },
    { payments_enabled: false, receiver_review_enabled: undefined },
    { payments_enabled: false, receiver_review_enabled: 'true' },
    { payments_enabled: true, receiver_review_enabled: true },
  ])(
    'keeps review masked when the no-money disclosure contract is not exact: %j',
    async (flags) => {
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          if (query.includes('record_public_telegram_action_inbound_event')) {
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date('2026-09-17T07:00:00.000Z'),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          if (query.includes('prepare_telegram_telebirr_destination')) {
            expect(query).toContain('as receiver_review_enabled');
            return {
              rows: [
                {
                  provider_code: 'telebirr',
                  receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                  receiver_account_holder_name: 'Demo Receiver',
                  receiver_account_reference_ciphertext: 'must-not-be-decrypted',
                  receiver_account_reference_fingerprint: 'must-not-be-decrypted',
                  receiver_account_masked: '***0042',
                  request_replayed: false,
                  ...flags,
                },
              ],
            };
          }
          throw new Error('unexpected statement');
        },
        async end() {},
      };
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'telebirr_deposit_destination_command',
        playerId: 'PLAYER-DEMO-42',
      };
      await expect(
        createPostgresTelegramPlayerActionRuntime(receiverReviewActionConfig, database).handle(
          action,
          Buffer.from(JSON.stringify(action)),
        ),
      ).resolves.toMatchObject({ outcome: 'telebirr_deposit_preview', acceptsPayments: false });
    },
  );

  it('opens the protected receiver only when both database and API gates are live', async () => {
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: '0000000042',
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-12T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('prepare_telegram_live_telebirr_destination')) {
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: protectedReceiver.ciphertext,
                receiver_account_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_account_masked: protectedReceiver.masked,
                payments_enabled: true,
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const destinationAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'telebirr_deposit_destination_command',
      playerId: 'PLAYER-DEMO-42',
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(
      { ...actionConfig, financialActionsMode: 'live' },
      database,
    );

    await expect(
      runtime.handle(destinationAction, Buffer.from(JSON.stringify(destinationAction), 'utf8')),
    ).resolves.toEqual({
      version: 1,
      outcome: 'telebirr_deposit_destination',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      receiverAccountHolderName: 'Demo Receiver',
      receiverAccountReference: '0000000042',
      receiverAccountMasked: '***0042',
      acceptsPayments: true,
    });
  });

  it('fails closed without exposing receiver material when a live destination is tampered', async () => {
    const receiverAccountReference = '0000000042';
    const protectedReceiver = protectReceiverAccountReference(
      {
        provider: 'telebirr',
        reference: receiverAccountReference,
        secrets: {
          encryptionSecret: '1'.repeat(64),
          fingerprintSecret: '2'.repeat(64),
        },
      },
      { nonce: () => Buffer.alloc(12, 7) },
    );
    const ciphertextParts = protectedReceiver.ciphertext.split('.');
    ciphertextParts[2] = `${ciphertextParts[2]?.slice(0, -1)}${
      ciphertextParts[2]?.endsWith('A') ? 'B' : 'A'
    }`;
    const tamperedCiphertext = ciphertextParts.join('.');
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-12T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('prepare_telegram_telebirr_destination')) {
          return {
            rows: [
              {
                provider_code: 'telebirr',
                receiver_revision_id: '58eeef22-21eb-4fe6-9f64-8637daed6874',
                receiver_account_holder_name: 'Demo Receiver',
                receiver_account_reference_ciphertext: tamperedCiphertext,
                receiver_account_reference_fingerprint: protectedReceiver.fingerprint,
                receiver_account_masked: protectedReceiver.masked,
                payments_enabled: true,
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const destinationAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'telebirr_deposit_destination_command',
      playerId: 'PLAYER-DEMO-42',
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(
      { ...actionConfig, financialActionsMode: 'live' },
      database,
    );

    let thrown: unknown;
    try {
      await runtime.handle(
        destinationAction,
        Buffer.from(JSON.stringify(destinationAction), 'utf8'),
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ name: 'TelegramPlayerActionRuntimeUnavailableError' });
    const serializedError =
      thrown instanceof Error
        ? `${thrown.name}\n${thrown.message}\n${thrown.stack ?? ''}`
        : String(thrown);
    expect(serializedError).not.toContain(receiverAccountReference);
    expect(serializedError).not.toContain(tamperedCiphertext);
    expect(serializedError).not.toContain(protectedReceiver.fingerprint);
  });

  it('opens only a CBE Birr dry-run intake for an inclusive in-range amount', async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-12T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('open_telegram_dry_run_deposit_intent')) {
          expect(values.slice(0, 3)).toEqual([inboundEventId, 'PLAYER-DEMO-42', '2500']);
          expect(values[3]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
          return {
            rows: [
              {
                deposit_intent_id: depositIntentId,
                provider_code: 'cbe_birr',
                receiver_account_holder_name: 'FetanAgent Staging',
                receiver_account_masked: '****1234',
                receiver_customer_instruction: 'Send only CBE Birr to the shown account.',
                expected_amount_minor: '2500',
                currency_code: 'ETB',
                payment_deadline_at: new Date('2026-08-12T13:00:00.000Z'),
                deposit_status: 'intake_received',
                origin_inbound_event_already_consumed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_intent_command',
      playerId: 'PLAYER-DEMO-42',
      amountEtb: '25',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'deposit_instructions',
      depositToken: encodeTelegramCapabilityId(depositIntentId),
      amountMinor: '2500',
      currencyCode: 'ETB',
      providerName: 'CBE Birr',
      receiverAccountHolderName: 'FetanAgent Staging',
      receiverAccountMasked: '****1234',
      customerInstruction: 'Send only CBE Birr to the shown account.',
      paymentDeadline: '2026-08-12T13:00:00.000Z',
      depositStatus: { label: 'Ready to start', tone: 'neutral' },
      financialMode: 'dry_run',
    });
    expect(calls).toHaveLength(2);
  });

  it.each(['24.99', '25000.01'])(
    'rejects the out-of-range amount %s before opening an intent',
    async (amountEtb) => {
      const calls: string[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          calls.push(query);
          if (query.includes('record_public_telegram_action_inbound_event')) {
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date('2026-08-12T12:00:00.000Z'),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          throw new Error('unexpected statement');
        },
        async end() {},
      };
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'deposit_intent_command',
        playerId: 'PLAYER-DEMO-42',
        amountEtb,
      };

      await expect(
        createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
          action,
          Buffer.from(JSON.stringify(action), 'utf8'),
        ),
      ).resolves.toEqual({ version: 1, outcome: 'deposit_input_invalid' });
      expect(calls.join('\n')).not.toContain('open_telegram_dry_run_deposit_intent');
    },
  );

  it.each(['cbe_birr'] as const)(
    'protects an amount-free %s proof before the dry-run database call',
    async (providerCode) => {
      const transactionReference = 'SYNTHETICREF7890';
      const fingerprintKey = createHmac('sha256', Buffer.from('2'.repeat(64), 'hex'))
        .update(
          `fetanagent:deposit-proof-reference:fingerprint-key:v2\nprovider:${providerCode}`,
          'utf8',
        )
        .digest();
      const expectedFingerprint = createHmac('sha256', fingerprintKey)
        .update(
          `fetanagent:deposit-proof-reference:fingerprint-input:v2\nprovider:${providerCode}\n`,
          'utf8',
        )
        .update(transactionReference, 'utf8')
        .digest('hex');
      const calls: { query: string; values: readonly unknown[] }[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query, values) {
          calls.push({ query, values });
          if (query.includes('record_public_telegram_action_inbound_event')) {
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date('2026-08-20T12:00:00.000Z'),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          if (query.includes('capture_telegram_dry_run_deposit_proof')) {
            expect(values[0]).toBe(inboundEventId);
            expect(values[1]).toBe('PLAYER-DEMO-42');
            expect(values[2]).toBe(providerCode);
            expect(values[3]).toMatch(
              new RegExp(
                `^v2\\.${providerCode}\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$`,
                'u',
              ),
            );
            expect(values[4]).toBe(expectedFingerprint);
            expect(values[5]).toBe('***7890');
            expect(values[6]).toBe(2);
            expect(values[7]).toBe(2);
            expect(values[8]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
            expect(JSON.stringify(values)).not.toContain(transactionReference);
            return {
              rows: [
                {
                  deposit_proof_request_id: depositProofRequestId,
                  provider_code: providerCode,
                  proof_status: 'proof_received',
                  submitted_at: new Date('2026-08-20T12:00:00.000Z'),
                  request_replayed: false,
                },
              ],
            };
          }
          throw new Error('unexpected statement');
        },
        async end() {},
      };
      const action: TelegramPrivateActionEnvelope = {
        ...rootAction,
        kind: 'deposit_proof_command',
        providerCode,
        playerId: 'PLAYER-DEMO-42',
        transactionReference,
      };

      await expect(
        createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
          action,
          Buffer.from(JSON.stringify(action), 'utf8'),
        ),
      ).resolves.toEqual({
        version: 1,
        outcome: 'deposit_proof_received',
        proofToken: encodeTelegramCapabilityId(depositProofRequestId),
        providerCode,
        providerName: providerCode === 'cbe_birr' ? 'CBE Birr' : 'TeleBirr',
        proofStatus: 'proof_received',
        financialMode: 'dry_run',
      });
      expect(calls).toHaveLength(2);
      expect(calls.map((call) => call.query).join('\n')).not.toContain(transactionReference);
    },
  );

  it('routes a TeleBirr proof only to the no-money shadow intake RPC', async () => {
    const transactionReference = 'SYNTHETICREF7890';
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-09-10T08:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('capture_telegram_telebirr_shadow_proof')) {
          return {
            rows: [
              {
                shadow_proof_request_id: depositProofRequestId,
                shadow_verification_job_id: 'b7de0dac-a890-4a31-9140-888a20f2089f',
                provider_code: 'telebirr',
                proof_status: 'verification_queued',
                submitted_at: new Date('2026-09-10T08:00:00.000Z'),
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference,
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'telebirr_shadow_verification_queued',
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      proofStatus: 'verification_queued',
      verificationMode: 'shadow_no_money',
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.query).toContain('capture_telegram_telebirr_shadow_proof');
    expect(calls[1]?.query).not.toContain('capture_telegram_dry_run_deposit_proof');
    expect(JSON.stringify(calls)).not.toContain(transactionReference);
  });

  it('routes a production real-format reference to the paid-pending candidate RPC before the retired pilot path', async () => {
    const transactionReference = 'AB12CD34EF';
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-07T19:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('capture_telegram_routine_telebirr_untrusted_proof')) {
          return {
            rows: [
              {
                proof_request_id: depositProofRequestId,
                provider_code: 'telebirr',
                proof_status: 'paid_pending',
                submitted_at: new Date('2026-10-07T19:00:00.000Z'),
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference,
    };
    const productionCandidateConfig = {
      ...actionConfig,
      financialActionsMode: 'live' as const,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        deploymentTarget: 'production' as const,
        routineTelebirrCandidateProductionEnabled: true,
      },
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(productionCandidateConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toMatchObject({
      outcome: 'telebirr_routine_candidate_recorded_paid_pending',
      verificationMode: 'phone_receipt_pending',
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.query).toContain('capture_telegram_routine_telebirr_untrusted_proof');
    expect(calls[1]!.query).not.toContain('capture_telegram_live_telebirr_proof');
    expect(JSON.stringify(calls)).not.toContain(transactionReference);
  });

  it('requires the candidate-specific catalog preflight for production routing', async () => {
    const queries: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        queries.push(query);
        return { rows: [] };
      },
      async end() {},
    };
    const productionCandidateConfig = {
      ...actionConfig,
      financialActionsMode: 'live' as const,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        deploymentTarget: 'production' as const,
        routineTelebirrCandidateProductionEnabled: true,
      },
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(productionCandidateConfig, database).ready(),
    ).resolves.toBe(false);
    expect(queries).toHaveLength(8);
    expect(queries[0]).toContain('app.capture_telegram_routine_telebirr_untrusted_proof');
    expect(queries[0]).toContain('select count(*) = 36');
    expect(queries[1]).toContain('app.capture_telegram_cbe_birr_bound_dry_run_proof');
    expect(queries[1]).toContain('select count(*) = 38');
    expect(queries[2]).toContain('app.capture_telegram_receiver_sms_candidate');
    expect(queries[3]).toContain('app.capture_telegram_receiver_sms_candidate');
    expect(queries[4]).toContain('app.capture_telegram_cbe_bank_candidate');
    expect(queries[4]).toContain('app.prepare_telegram_cbe_bank_destination');
  });

  it('keeps an inactive candidate route ready across only the exact grant handoff', async () => {
    const queries: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        queries.push(query);
        const row = Object.fromEntries(
          Array.from({ length: 12 }, (_, index) => [`catalog_${index}`, true]),
        );
        if (query.includes('select count(*) = 35')) row.catalog_7 = false;
        return { rows: [row] };
      },
      async end() {},
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).ready(),
    ).resolves.toBe(true);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain('select count(*) = 35');
    expect(queries[1]).toContain('select count(*) = 36');
  });

  it('does not fall back to shadow intake for a synthetic production candidate', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-10-05T19:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference: 'FETANTESTREF7890',
    };
    const productionCandidateConfig = {
      ...actionConfig,
      telegramPlayerActionRuntime: {
        ...enabledActionRuntime,
        routineTelebirrCandidateProductionEnabled: true,
      },
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(productionCandidateConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).rejects.toThrow('The Telegram Player-ID action runtime is unavailable.');
    expect(calls).toHaveLength(1);
    expect(calls.join('\n')).not.toContain('capture_telegram_telebirr_shadow_proof');
    expect(calls.join('\n')).not.toContain('capture_telegram_routine_telebirr_untrusted_proof');
  });

  it('disables payment-proof submission while receiver review is enabled', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-09-14T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference: 'SYNTHETICREF7890',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(receiverReviewActionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(1);
    expect(calls.join('\n')).not.toContain('capture_telegram_telebirr_shadow_proof');
  });

  it('routes a live TeleBirr reference only to the protected live proof boundary', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-20T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('capture_telegram_live_telebirr_proof')) {
          return {
            rows: [
              {
                live_proof_id: depositProofRequestId,
                live_verification_job_id: 'ccf4e0b1-3e56-4599-864e-c9a0f22fb9ed',
                provider_code: 'telebirr',
                proof_status: 'verification_pending',
                submitted_at: new Date('2026-08-20T12:00:00.000Z'),
                request_replayed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: 'PLAYER-DEMO-42',
      transactionReference: 'SYNTHETICREF7890',
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(
        { ...actionConfig, financialActionsMode: 'live' },
        database,
      ).handle(action, Buffer.from(JSON.stringify(action), 'utf8')),
    ).resolves.toEqual({
      version: 1,
      outcome: 'telebirr_live_verification_queued',
      proofToken: encodeTelegramCapabilityId(depositProofRequestId),
      providerCode: 'telebirr',
      providerName: 'TeleBirr',
      depositStatus: { label: 'Checking payment', tone: 'working' },
      financialMode: 'live',
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('capture_telegram_live_telebirr_proof');
    expect(calls.join('\n')).not.toContain('capture_telegram_dry_run_deposit_proof');
  });

  describe('customer proof status', () => {
    const proofToken = encodeTelegramCapabilityId(depositProofRequestId);
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_proof_status_command',
      proofToken,
    };
    const proofRow = {
      deposit_proof_request_id: depositProofRequestId,
      provider_code: 'telebirr',
      proof_status: 'proof_received',
      submitted_at: new Date('2026-08-20T12:00:00.000Z'),
    };

    function fixture(result: { rows: readonly unknown[] } | { error: unknown }) {
      const calls: { query: string; values: readonly unknown[] }[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query, values) {
          calls.push({ query, values });
          if (query.includes('record_public_telegram_action_inbound_event')) {
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date('2026-08-20T12:00:00.000Z'),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          if (query.includes('app.get_telegram_customer_live_telebirr_proof(')) {
            return { rows: [] };
          }
          if (query.includes('app.get_telegram_customer_deposit_proof(')) {
            if ('error' in result) throw result.error;
            return result;
          }
          throw new Error('Unexpected proof-status database call.');
        },
        async end() {},
      };
      return { calls, database };
    }

    it('reads a live TeleBirr verifier status before the historical dry-run lookup', async () => {
      const calls: string[] = [];
      const database: TelegramPlayerActionDatabase = {
        async query(query) {
          calls.push(query);
          if (query.includes('record_public_telegram_action_inbound_event')) {
            return {
              rows: [
                {
                  inbound_event_id: inboundEventId,
                  received_at: new Date('2026-09-15T12:00:00.000Z'),
                  inbound_event_already_recorded: false,
                },
              ],
            };
          }
          if (query.includes('app.get_telegram_customer_live_telebirr_proof(')) {
            return {
              rows: [
                {
                  live_proof_id: depositProofRequestId,
                  provider_code: 'telebirr',
                  deposit_status: 'verification_pending',
                  amount_minor: null,
                  currency_code: null,
                  submitted_at: new Date('2026-09-15T11:59:00.000Z'),
                },
              ],
            };
          }
          throw new Error('The dry-run status fallback must not run for a live proof.');
        },
        async end() {},
      };

      await expect(
        createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
          action,
          Buffer.from(JSON.stringify(action)),
        ),
      ).resolves.toEqual({
        version: 1,
        outcome: 'telebirr_live_deposit_status',
        proofToken,
        providerCode: 'telebirr',
        providerName: 'TeleBirr',
        amountMinor: null,
        currencyCode: null,
        depositStatus: { label: 'Checking payment', tone: 'working' },
        financialMode: 'live',
      });
      expect(calls).toHaveLength(2);
    });

    it.each(['telebirr', 'cbe_birr'] as const)(
      'reads the same %s proof with a recreated runtime without calling deposit-intent or financial commands',
      async (providerCode) => {
        const { database, calls } = fixture({
          rows: [{ ...proofRow, provider_code: providerCode }],
        });
        const expected = {
          version: 1,
          outcome: 'deposit_proof_status',
          proofToken,
          providerCode,
          providerName: providerCode === 'telebirr' ? 'TeleBirr' : 'CBE Birr',
          proofStatus: 'proof_received',
          financialMode: 'dry_run',
        };
        for (const updateId of ['11', '12']) {
          const request = { ...action, updateId };
          const runtime = createPostgresTelegramPlayerActionRuntime(actionConfig, database);
          await expect(
            runtime.handle(request, Buffer.from(JSON.stringify(request))),
          ).resolves.toEqual(expected);
          await runtime.close();
        }
        expect(calls).toHaveLength(6);
        for (const call of [calls[2], calls[5]]) {
          expect(call?.values).toEqual([inboundEventId, depositProofRequestId]);
          expect(call?.query).toContain('app.get_telegram_customer_deposit_proof(');
          expect(call?.query).not.toContain('app.get_telegram_customer_deposit(');
        }
        expect(JSON.stringify(expected)).not.toContain(depositProofRequestId);
        expect(expected).not.toHaveProperty('amountMinor');
      },
    );

    it('retains the dry-run status of historical proof when runtime mode later becomes live', async () => {
      const { database } = fixture({ rows: [proofRow] });
      const runtime = createPostgresTelegramPlayerActionRuntime(
        { ...actionConfig, financialActionsMode: 'live' },
        database,
      );
      await expect(
        runtime.handle(action, Buffer.from(JSON.stringify(action))),
      ).resolves.toMatchObject({
        outcome: 'deposit_proof_status',
        proofStatus: 'proof_received',
        financialMode: 'dry_run',
      });
    });

    it.each([
      { rows: [] },
      { error: { code: 'P0001', message: 'Private actor details must not escape.' } },
    ])(
      'returns one generic unavailable result for missing/foreign proofs or rejected actors',
      async (result) => {
        const { database } = fixture(result);
        await expect(
          createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
            action,
            Buffer.from(JSON.stringify(action)),
          ),
        ).resolves.toEqual({ version: 1, outcome: 'deposit_status_unavailable' });
      },
    );

    it.each([
      [{ ...proofRow, deposit_proof_request_id: depositIntentId }],
      [{ ...proofRow, provider_code: 'unknown' }],
      [{ ...proofRow, proof_status: 'verified' }],
      [{ ...proofRow, proof_status: 'executed' }],
      [{ ...proofRow, submitted_at: '2026-08-20T12:00:00.000Z' }],
      [{ ...proofRow, submitted_at: new Date(Number.NaN) }],
      [{ ...proofRow, candidate_reference_ciphertext: 'private material' }],
      [proofRow, proofRow],
      [null],
    ])(
      'rejects malformed or overbroad database observations without inventing payment status',
      async (...rows) => {
        const { database } = fixture({ rows });
        await expect(
          createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
            action,
            Buffer.from(JSON.stringify(action)),
          ),
        ).rejects.toThrow('The Telegram Player-ID action runtime is unavailable.');
      },
    );

    it('does not turn database transport failure into proof-not-found or expose database details', async () => {
      const { database } = fixture({ error: new Error('private transport details') });
      await expect(
        createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
          action,
          Buffer.from(JSON.stringify(action)),
        ),
      ).rejects.toThrow('The Telegram Player-ID action runtime is unavailable.');
    });

    it('rejects a noncanonical proof token before querying the proof getter', async () => {
      const { database, calls } = fixture({ rows: [proofRow] });
      const malformed = { ...action, proofToken: 'B'.repeat(22) };
      await expect(
        createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
          malformed,
          Buffer.from(JSON.stringify(malformed)),
        ),
      ).resolves.toEqual({ version: 1, outcome: 'deposit_input_invalid' });
      expect(calls).toHaveLength(1);
    });
  });

  it('protects a raw reference before the database call and returns no reference material', async () => {
    const transactionReference = 'tx-abc-7890';
    const fingerprintKey = createHmac('sha256', Buffer.from('f'.repeat(64), 'hex'))
      .update('fetanagent:deposit-reference:fingerprint-key:v1', 'utf8')
      .digest();
    const expectedFingerprint = createHmac('sha256', fingerprintKey)
      .update('fetanagent:deposit-reference:fingerprint-input:v1\n', 'utf8')
      .update('provider:cbe_birr\n', 'utf8')
      .update(transactionReference.toUpperCase(), 'utf8')
      .digest('hex');
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query, values) {
        calls.push({ query, values });
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2026-08-12T12:05:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        if (query.includes('capture_telegram_dry_run_deposit_reference')) {
          expect(values[0]).toBe(inboundEventId);
          expect(values[1]).toBe(depositIntentId);
          expect(values[2]).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
          expect(values[3]).toBe(expectedFingerprint);
          expect(values[4]).toBe('***7890');
          expect(values[5]).toBe(1);
          expect(values[6]).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
          expect(JSON.stringify(values)).not.toContain(transactionReference);
          return {
            rows: [
              {
                deposit_submission_id: depositSubmissionId,
                result_deposit_intent_id: depositIntentId,
                submission_status: 'received',
                submitted_at: new Date('2026-08-12T12:05:00.000Z'),
                origin_inbound_event_already_consumed: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const action: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_reference_command',
      depositToken: encodeTelegramCapabilityId(depositIntentId),
      transactionReference,
    };

    await expect(
      createPostgresTelegramPlayerActionRuntime(actionConfig, database).handle(
        action,
        Buffer.from(JSON.stringify(action), 'utf8'),
      ),
    ).resolves.toEqual({
      version: 1,
      outcome: 'deposit_reference_received',
      depositStatus: { label: 'Ready to start', tone: 'neutral' },
      financialMode: 'dry_run',
    });
    expect(calls.map((call) => call.query).join('\n')).not.toContain(transactionReference);
  });

  it('blocks legacy amount and reference commands from every live financial path', async () => {
    const calls: string[] = [];
    const database: TelegramPlayerActionDatabase = {
      async query(query) {
        calls.push(query);
        if (query.includes('record_public_telegram_action_inbound_event')) {
          return {
            rows: [
              {
                inbound_event_id: inboundEventId,
                received_at: new Date('2030-01-01T12:00:00.000Z'),
                inbound_event_already_recorded: false,
              },
            ],
          };
        }
        throw new Error('unexpected statement');
      },
      async end() {},
    };
    const runtime = createPostgresTelegramPlayerActionRuntime(
      { ...actionConfig, financialActionsMode: 'live' },
      database,
    );
    const openAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      kind: 'deposit_intent_command',
      playerId: 'PLAYER-DEMO-42',
      amountEtb: '25',
    };
    await expect(
      runtime.handle(openAction, Buffer.from(JSON.stringify(openAction), 'utf8')),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    const referenceAction: TelegramPrivateActionEnvelope = {
      ...rootAction,
      updateId: '11',
      kind: 'deposit_reference_command',
      depositToken: encodeTelegramCapabilityId(depositIntentId),
      transactionReference: 'LEGACYREF7890',
    };
    await expect(
      runtime.handle(referenceAction, Buffer.from(JSON.stringify(referenceAction), 'utf8')),
    ).resolves.toEqual({ version: 1, outcome: 'deposit_unavailable' });
    expect(calls).toHaveLength(2);
    expect(calls.join('\n')).not.toMatch(
      /open_telegram_(?:dry_run|live)_deposit_intent|capture_telegram_(?:dry_run|live)_deposit_reference/u,
    );
  });
});
