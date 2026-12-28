import type { ApiConfig } from '@fetanagent/config/api';
import { describe, expect, it } from 'vitest';

import {
  CAPTURE_TELEGRAM_CBE_BANK_CANDIDATE_SQL,
  CAPTURE_TELEGRAM_CBE_BANK_EXPLICIT_RETRY_SQL,
  CAPTURE_TELEGRAM_CBE_BANK_V2_CANDIDATE_SQL,
  CAPTURE_TELEGRAM_CBE_BANK_V2_EXPLICIT_RETRY_SQL,
  CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL,
  captureTelegramCbeBankCandidate,
} from './telegram-cbe-bank-candidate-intake.js';

const inboundId = '11111111-1111-4111-8111-111111111111';
const candidateId = '22222222-2222-4222-8222-222222222222';
const action = {
  version: 1,
  kind: 'deposit_proof_command',
  updateId: '100',
  telegramUserId: '200',
  privateChatId: '200',
  preferredLocale: 'en',
  providerCode: 'cbe_bank',
  playerId: 'PLAYER-DEMO-42',
  transactionReference: 'FT26001ABCDE',
} as const;
const config = {
  financialActionsMode: 'live',
  telegramActionCapability: { enabled: true, semanticHmacSecret: '3'.repeat(64) },
  telegramPlayerActionRuntime: {
    enabled: true,
    receiverSmsCandidateProductionEnabled: true,
    cbeBankCandidateEnabled: true,
    deploymentTarget: 'production',
    depositProofReferenceProfileVersion: 2,
    depositProofReferenceEncryptionMasterSecret: '1'.repeat(64),
    depositProofReferenceFingerprintMasterSecret: '2'.repeat(64),
  },
} as unknown as ApiConfig;

describe('Telegram CBE Bank candidate intake', () => {
  it('stores a protected FT candidate without raw reference or payment facts', async () => {
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const result = await captureTelegramCbeBankCandidate(
      {
        async query(query, values) {
          calls.push({ query, values });
          return {
            rows: [
              {
                candidate_id: candidateId,
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        },
      },
      inboundId,
      action,
      config,
    );
    expect(result).toEqual({
      version: 1,
      outcome: 'cbe_bank_candidate_received',
      providerCode: 'cbe_bank',
      providerName: 'CBE Bank',
      matchStatus: 'pending_lookup',
    });
    expect(calls[0]?.query).toBe(CAPTURE_TELEGRAM_CBE_BANK_CANDIDATE_SQL);
    expect(JSON.stringify(calls)).not.toContain(action.transactionReference);
    expect(calls[0]?.values).toHaveLength(8);
  });

  it('attaches a case-sensitive v2 source token atomically without logging either secret', async () => {
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const token = 'v2-AbCdEfGhIjKlMnOp';
    const result = await captureTelegramCbeBankCandidate(
      {
        async query(query, values) {
          calls.push({ query, values });
          return {
            rows: [
              {
                candidate_id: candidateId,
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        },
      },
      inboundId,
      action,
      config,
      token,
    );
    expect(result.outcome).toBe('cbe_bank_candidate_received');
    expect(calls[0]?.query).toBe(CAPTURE_TELEGRAM_CBE_BANK_V2_CANDIDATE_SQL);
    expect(calls[0]?.values).toHaveLength(10);
    expect(JSON.stringify(calls)).not.toContain(action.transactionReference);
    expect(JSON.stringify(calls)).not.toContain(token);
    expect(String(calls[0]?.values[8])).toMatch(/^cbe-bank-v2-token-v1\./u);
    expect(String(calls[0]?.values[9])).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('uses the guarded follow-up intake only after its runtime grant is active', async () => {
    const calls: Array<{ query: string; values: readonly unknown[] }> = [];
    const token = 'v2-AbCdEfGhIjKlMnOp';
    const result = await captureTelegramCbeBankCandidate(
      {
        async query(query, values) {
          calls.push({ query, values });
          return {
            rows: [
              {
                candidate_id: candidateId,
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        },
      },
      inboundId,
      action,
      config,
      token,
      true,
    );
    expect(result).toMatchObject({
      outcome: 'cbe_bank_candidate_received',
      matchStatus: 'pending_lookup',
    });
    expect(calls[0]?.query).toBe(CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL);
    expect(calls[0]?.values).toHaveLength(10);
    expect(JSON.stringify(calls)).not.toContain(action.transactionReference);
    expect(JSON.stringify(calls)).not.toContain(token);
  });

  it('selects the guarded explicit-retry capture only after its grant preflight', async () => {
    for (const token of [undefined, 'v2-AbCdEfGhIjKlMnOp'] as const) {
      const calls: Array<{ query: string; values: readonly unknown[] }> = [];
      const result = await captureTelegramCbeBankCandidate(
        {
          async query(query, values) {
            calls.push({ query, values });
            return {
              rows: [
                {
                  candidate_id: candidateId,
                  proof_status: 'pending_lookup',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'none',
                },
              ],
            };
          },
        },
        inboundId,
        action,
        config,
        token,
        true,
        true,
      );
      expect(result).toMatchObject({ outcome: 'cbe_bank_candidate_received' });
      expect(calls[0]?.query).toBe(
        token
          ? CAPTURE_TELEGRAM_CBE_BANK_V2_EXPLICIT_RETRY_SQL
          : CAPTURE_TELEGRAM_CBE_BANK_EXPLICIT_RETRY_SQL,
      );
      expect(JSON.stringify(calls)).not.toContain(action.transactionReference);
      if (token) expect(JSON.stringify(calls)).not.toContain(token);
    }
  });

  it('retries a busy PDF lookup without creating a duplicate candidate', async () => {
    const calls: string[] = [];
    const result = await captureTelegramCbeBankCandidate(
      {
        async query(query) {
          calls.push(query);
          if (calls.length === 1) throw { code: '55P03' };
          return {
            rows: [
              {
                candidate_id: candidateId,
                proof_status: 'pending_lookup',
                submitted_at: new Date(),
                request_replayed: false,
                duplicate_state: 'none',
              },
            ],
          };
        },
      },
      inboundId,
      action,
      config,
      'v2-AbCdEfGhIjKlMnOp',
      true,
    );
    expect(calls).toEqual([
      CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL,
      CAPTURE_TELEGRAM_CBE_BANK_V2_FOLLOWUP_SQL,
    ]);
    expect(result).toMatchObject({ matchStatus: 'pending_lookup' });
  });

  it('passes bounded duplicate states to the bot without exposing the FT', async () => {
    for (const duplicateState of [
      'credited',
      'same_account_pending',
      'other_account_pending',
      'closed',
      'recorded_elsewhere',
    ] as const) {
      const result = await captureTelegramCbeBankCandidate(
        {
          async query() {
            return {
              rows: [
                {
                  candidate_id: candidateId,
                  proof_status: 'already_used',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: duplicateState,
                },
              ],
            };
          },
        },
        inboundId,
        action,
        config,
      );
      expect(result).toMatchObject({
        outcome: 'cbe_bank_candidate_received',
        duplicateState,
      });
      expect(JSON.stringify(result)).not.toContain(action.transactionReference);
    }
    await expect(
      captureTelegramCbeBankCandidate(
        {
          async query() {
            return {
              rows: [
                {
                  candidate_id: candidateId,
                  proof_status: 'already_used',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: 'unknown',
                },
              ],
            };
          },
        },
        inboundId,
        action,
        config,
      ),
    ).rejects.toThrow(/unavailable/u);
  });

  it.each(['pdf_alternate_needed', 'v2_alternate_needed', 'both_sources_unavailable'] as const)(
    'passes %s guidance without exposing payment details',
    async (duplicateState) => {
      const result = await captureTelegramCbeBankCandidate(
        {
          async query() {
            return {
              rows: [
                {
                  candidate_id: candidateId,
                  proof_status: 'pending_lookup',
                  submitted_at: new Date(),
                  request_replayed: false,
                  duplicate_state: duplicateState,
                },
              ],
            };
          },
        },
        inboundId,
        action,
        config,
        undefined,
        true,
        true,
      );
      expect(result).toMatchObject({
        outcome: 'cbe_bank_candidate_received',
        matchStatus: 'pending_lookup',
        duplicateState,
      });
      expect(JSON.stringify(result)).not.toContain(action.transactionReference);
    },
  );

  it('rejects a wrong-length FT or disabled bank route before storage', async () => {
    let called = false;
    const database = {
      async query() {
        called = true;
        return { rows: [] };
      },
    };
    await expect(
      captureTelegramCbeBankCandidate(
        database,
        inboundId,
        { ...action, transactionReference: 'FT26001ABCDEF' },
        config,
      ),
    ).rejects.toThrow(/unavailable/u);
    await expect(
      captureTelegramCbeBankCandidate(database, inboundId, action, {
        ...config,
        telegramPlayerActionRuntime: {
          ...config.telegramPlayerActionRuntime,
          cbeBankCandidateEnabled: false,
        },
      } as ApiConfig),
    ).rejects.toThrow(/unavailable/u);
    expect(called).toBe(false);
  });
});
