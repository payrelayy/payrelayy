import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import {
  ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL,
  createOnewinReceiverSmsSettlementRuntime,
  loadOnewinReceiverSmsSettlementConfig,
  type OnewinReceiverSmsSettlementClient,
} from './onewin-receiver-sms-settlement-runtime.js';

const connection = {
  host: 'db.xzztugbgtulptnbpoelr.supabase.co',
  user: 'fetanagent_onewin_receiver_sms_settlement_runtime',
  password: 'synthetic-runtime-password',
  ca: '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n',
};

function fakeClient(outcome = 'empty', preflight = true) {
  const events = new EventEmitter();
  const query = vi.fn(async (sql: string) => ({
    rows:
      sql === ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL ? [{ safe: preflight }] : [{ outcome }],
  }));
  const end = vi.fn(async () => undefined);
  const client: OnewinReceiverSmsSettlementClient = {
    query,
    connect: async () => undefined,
    end,
    on: (event, listener) => {
      events.on(event, listener);
    },
    removeListener: (event, listener) => {
      events.removeListener(event, listener);
    },
  };
  return { client, query, end, events };
}

describe('1win signed receiver SMS settlement boundary', () => {
  it('remains off by default and rejects an incomplete activation', () => {
    expect(loadOnewinReceiverSmsSettlementConfig({})).toBeUndefined();
    expect(
      loadOnewinReceiverSmsSettlementConfig({
        ONEWIN_RECEIVER_SMS_SETTLEMENT_ENABLED: 'false',
      }),
    ).toBeUndefined();
    expect(() =>
      loadOnewinReceiverSmsSettlementConfig({
        ONEWIN_RECEIVER_SMS_SETTLEMENT_ENABLED: 'true',
      }),
    ).toThrow('unavailable');
  });

  it('serializes polls through the dedicated one-function SQL role', async () => {
    const fake = fakeClient('settled');
    const runtime = await createOnewinReceiverSmsSettlementRuntime(connection, () => fake.client);
    expect(await Promise.all([runtime.poll(), runtime.poll()])).toEqual(['settled', 'settled']);
    expect(
      fake.query.mock.calls.filter(
        ([sql]) => sql === 'select app.settle_next_onewin_receiver_sms_match() as outcome',
      ),
    ).toHaveLength(2);
    expect(
      fake.query.mock.calls.some(([sql]) =>
        sql.includes('settle_next_receiver_sms_match() as outcome'),
      ),
    ).toBe(false);
    expect(ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL).toContain(
      'pg_catalog.has_table_privilege',
    );
    expect(ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL).toContain(
      'pg_catalog.has_any_column_privilege',
    );
    expect(ONEWIN_RECEIVER_SMS_SETTLEMENT_PREFLIGHT_SQL).toContain('pg_catalog.count(*)');
    expect(await runtime.ready()).toBe(true);
    await runtime.close();
    expect(fake.end).toHaveBeenCalledOnce();
    await expect(runtime.poll()).rejects.toThrow('unavailable');
  });

  it('fails closed on missing grants, unknown outcomes, and connection loss', async () => {
    const invalidGrant = fakeClient('settled', false);
    await expect(
      createOnewinReceiverSmsSettlementRuntime(connection, () => invalidGrant.client),
    ).rejects.toThrow('unavailable');
    expect(invalidGrant.end).toHaveBeenCalledOnce();
    const unknown = fakeClient('credited');
    const runtime = await createOnewinReceiverSmsSettlementRuntime(
      connection,
      () => unknown.client,
    );
    await expect(runtime.poll()).rejects.toThrow('unavailable');
    expect(await runtime.ready()).toBe(false);
    await runtime.close();
    const lost = fakeClient('empty');
    const second = await createOnewinReceiverSmsSettlementRuntime(connection, () => lost.client);
    lost.events.emit('error');
    await expect(second.poll()).rejects.toThrow('unavailable');
    await second.close();
  });
});
