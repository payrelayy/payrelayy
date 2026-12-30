import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import { activeCertificate } from './routine-telebirr-execution-broker.suite.js';
import { COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL } from '../../../apps/companion-device-bridge/src/catalog-preflight.js';

const sha = (value: string): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const encodeBoundedPlayerPollRequestId = (issuedAt: string, entropy: Buffer): string =>
  `pv2_${String(Date.parse(issuedAt)).padStart(13, '0')}_${entropy.toString('base64url')}`;

export function registerBoundedPlayerIdleProbeSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
  getRepositoryRoot: () => string,
  createSecondClient: () => Client,
): void {
  describe('prepared bounded Player idle probe SQL', () => {
    const probeSignature =
      'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)';
    const runtimeRole = 'fetanagent_companion_device_bridge_runtime';
    const capabilityGroup = 'fetanagent_companion_device_bridge';
    const readPreflightAsRuntime = async (client: Client): Promise<Record<string, boolean>> => {
      await client.query(`set session authorization ${runtimeRole}`);
      try {
        const result = await client.query<Record<string, boolean>>(
          COMPANION_DEVICE_BRIDGE_CATALOG_PREFLIGHT_SQL,
        );
        expect(result.rows).toHaveLength(1);
        return result.rows[0]!;
      } finally {
        await client.query('reset session authorization');
      }
    };

    it('rejects an unexpected reachable Security Definer while optional v2 is absent', async () => {
      const client = getClient();
      expect(
        (
          await client.query('select pg_catalog.to_regprocedure($1) is null as absent', [
            probeSignature,
          ])
        ).rows,
      ).toEqual([{ absent: true }]);
      await client.query('begin');
      try {
        await client.query(`create function app.unexpected_companion_preflight_v2_test()
          returns integer language sql security definer set search_path = pg_catalog as $$ select 1 $$`);
        await client.query(
          `revoke all on function app.unexpected_companion_preflight_v2_test() from public`,
        );
        await client.query(`grant execute on function app.unexpected_companion_preflight_v2_test()
          to ${capabilityGroup}`);
        const checks = await readPreflightAsRuntime(client);
        expect(checks.exact_reachable_function_surface_allowed).toBe(false);
        expect(checks.no_reachable_unallowlisted_security_definer).toBe(false);
      } finally {
        await client.query('rollback');
      }
    });

    it('admits both exact catalog states while v2 is ungranted and then granted', async () => {
      const client = getClient();
      const baseline = await readPreflightAsRuntime(client);
      expect(baseline.exact_reachable_function_surface_allowed).toBe(true);
      expect(baseline.no_reachable_unallowlisted_security_definer).toBe(true);
      const sql = await readFile(
        join(
          getRepositoryRoot(),
          'supabase/migrations/20261230131410_prepare_player_idle_probe_v2.sql',
        ),
        'utf8',
      );
      await client.query(sql);
      await client.query(`insert into sql_integration.applied_migrations(filename) values($1)`, [
        '20261230131410_prepare_player_idle_probe_v2.sql',
      ]);
      expect(
        (
          await client.query('select pg_catalog.to_regprocedure($1) is not null as present', [
            probeSignature,
          ])
        ).rows,
      ).toEqual([{ present: true }]);
      expect(
        (
          await client.query(
            `select routine.pronargs = 10
           and routine.pronargdefaults = 0
           and routine.proretset
           and routine.prorettype = 'pg_catalog.text'::regtype::oid
           and pg_catalog.lower(pg_catalog.pg_get_function_result(routine.oid)) =
             'table(probe_state text)' as pinned_contract
         from pg_catalog.pg_proc routine
         where routine.oid = pg_catalog.to_regprocedure($1)`,
            [probeSignature],
          )
        ).rows,
      ).toEqual([{ pinned_contract: true }]);

      const ungranted = await readPreflightAsRuntime(client);
      expect(ungranted.exact_reachable_function_surface_allowed).toBe(true);
      expect(ungranted.no_reachable_unallowlisted_security_definer).toBe(true);
      expect(ungranted.allowed_functions_hardened).toBe(true);
      expect(ungranted.allowed_functions_execution_private).toBe(true);
      expect(ungranted.allowed_function_contracts_exact).toBe(true);
      await client.query('begin');
      try {
        await client.query(`grant execute on function ${probeSignature} to ${capabilityGroup}`);
        const granted = await readPreflightAsRuntime(client);
        expect(granted.exact_reachable_function_surface_allowed).toBe(true);
        expect(granted.no_reachable_unallowlisted_security_definer).toBe(true);
        expect(granted.allowed_functions_hardened).toBe(true);
        expect(granted.allowed_functions_execution_private).toBe(true);
        expect(granted.allowed_function_contracts_exact).toBe(true);
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps v2 ungranted and re-evaluates an idle signed probe without a write', async () => {
      const client = getClient();
      const replayRowsBefore = (
        await client.query(
          `select (select count(*)::text from app.telegram_player_validation_http_replays) as source,
          (select count(*)::text from app.telegram_player_validation_http_replay_keys) as compact,
          (select count(*)::text from app.telegram_player_validation_http_replay_fingerprints) as fingerprints`,
        )
      ).rows;
      const financialBefore = (
        await client.query(
          `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
        )
      ).rows;
      const certificate = await activeCertificate(client, getOwnerAdminId());
      const now = new Date();
      const issuedAt = new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
      const requestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16))!;
      const replayIdentity = sha(randomUUID());
      const bodyDigest = sha(randomUUID());
      const values = [
        replayIdentity,
        bodyDigest,
        requestId,
        certificate.certificateId,
        certificate.deviceId,
        certificate.deviceKeyId,
        issuedAt,
        new Date(Date.parse(issuedAt) + 60_000).toISOString(),
        new Date().toISOString(),
        certificate.signerKeyId,
      ];
      const sql = `select probe_state from app.probe_telegram_player_validation_idle_v2(
        $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
        $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`;
      expect((await client.query(sql, values)).rows).toEqual([{ probe_state: 'none' }]);
      expect((await client.query(sql, values)).rows).toEqual([{ probe_state: 'none' }]);
      const freshTime = new Date(Date.parse(issuedAt) + 1000).toISOString();
      expect(
        (
          await client.query(sql, [
            replayIdentity,
            sha(randomUUID()),
            requestId,
            certificate.certificateId,
            certificate.deviceId,
            certificate.deviceKeyId,
            freshTime,
            new Date(Date.parse(freshTime) + 60_000).toISOString(),
            new Date().toISOString(),
            certificate.signerKeyId,
          ])
        ).rows,
      ).toEqual([]);
      expect(
        (
          await client.query(
            `select (select count(*)::text from app.telegram_player_validation_http_replays) as source,
          (select count(*)::text from app.telegram_player_validation_http_replay_keys) as compact,
          (select count(*)::text from app.telegram_player_validation_http_replay_fingerprints) as fingerprints`,
          )
        ).rows,
      ).toEqual(replayRowsBefore);
      expect(
        (
          await client.query(
            `select pg_catalog.to_regclass('app.telegram_player_validation_idle_probe_v2_replays') is null as absent`,
          )
        ).rows,
      ).toEqual([{ absent: true }]);
      expect(
        (
          await client.query(
            `select has_function_privilege('fetanagent_companion_device_bridge_runtime',
          'app.probe_telegram_player_validation_idle_v2(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)',
          'EXECUTE') as allowed`,
          )
        ).rows,
      ).toEqual([{ allowed: false }]);

      await client.query('begin');
      try {
        const updateId = BigInt(Date.now()) + 900000000000n;
        const telegramUserId = updateId + 1n;
        const inbound = await client.query<{ inbound_event_id: string }>(
          `select inbound_event_id from app.record_public_telegram_action_inbound_event(
            $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
          [updateId.toString(), telegramUserId.toString(), `hmac-sha256-v1:${'d'.repeat(64)}`],
        );
        await client.query(
          'select * from app.request_telegram_player_validation($1::uuid,$2::text)',
          [inbound.rows[0]!.inbound_event_id, 'IDLE-PROBE-TEST'],
        );
        expect((await client.query(sql, values)).rows).toEqual([{ probe_state: 'work_possible' }]);
        const freshRequestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16))!;
        expect(
          (
            await client.query(sql, [
              sha(randomUUID()),
              sha(randomUUID()),
              freshRequestId,
              certificate.certificateId,
              certificate.deviceId,
              certificate.deviceKeyId,
              issuedAt,
              new Date(Date.parse(issuedAt) + 60_000).toISOString(),
              new Date().toISOString(),
              certificate.signerKeyId,
            ])
          ).rows,
        ).toEqual([{ probe_state: 'work_possible' }]);
      } finally {
        await client.query('rollback');
      }

      const legacy = await client.query(
        `select claim_state from app.claim_telegram_player_validation_assignment(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`,
        [
          sha(randomUUID()),
          sha(randomUUID()),
          requestId,
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          issuedAt,
          new Date(Date.parse(issuedAt) + 60_000).toISOString(),
          new Date().toISOString(),
          certificate.signerKeyId,
        ],
      );
      expect(legacy.rows).toEqual([]);
      expect(
        (
          await client.query(
            `select (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts`,
          )
        ).rows,
      ).toEqual(financialBefore);
    });

    it('answers duplicate concurrent probes without reserving an idle key', async () => {
      const primary = getClient();
      const secondary = createSecondClient();
      await secondary.connect();
      try {
        const certificate = await activeCertificate(primary, getOwnerAdminId());
        const issuedAt = new Date().toISOString();
        const requestId = encodeBoundedPlayerPollRequestId(issuedAt, randomBytes(16));
        const values = [
          sha(randomUUID()),
          sha(randomUUID()),
          requestId,
          certificate.certificateId,
          certificate.deviceId,
          certificate.deviceKeyId,
          issuedAt,
          new Date(Date.parse(issuedAt) + 60_000).toISOString(),
          new Date().toISOString(),
          certificate.signerKeyId,
        ];
        const sql = `select probe_state from app.probe_telegram_player_validation_idle_v2(
          $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,
          $7::timestamptz,$8::timestamptz,$9::timestamptz,$10::text)`;
        const outcomes = await Promise.all([
          primary.query(sql, values),
          secondary.query(sql, values),
        ]);
        expect(outcomes.flatMap(({ rows }) => rows)).toEqual([
          { probe_state: 'none' },
          { probe_state: 'none' },
        ]);
      } finally {
        await secondary.end();
      }
    });

    it('rejects an altered SECURITY DEFINER body before granting bridge access', async () => {
      const client = getClient();
      const migrationName = '20261230230000_activate_player_idle_probe_v2_bridge_grant.sql';
      const migration = await readFile(
        join(getRepositoryRoot(), 'supabase/migrations', migrationName),
        'utf8',
      );
      const original = await client.query<{ definition: string; digest: string }>(
        `select pg_catalog.pg_get_functiondef($1::regprocedure) as definition,
          pg_catalog.md5(pg_catalog.pg_get_functiondef($1::regprocedure)) as digest`,
        [probeSignature],
      );
      expect(original.rows[0]?.digest).toBe('ecbcc473081c470565a4216de896e771');
      const changed = original.rows[0]!.definition.replace("'none'::text", "'work_possible'::text");
      expect(changed).not.toBe(original.rows[0]!.definition);

      await client.query('begin');
      try {
        await client.query(changed);
        const drifted = await client.query<{ digest: string }>(
          `select pg_catalog.md5(pg_catalog.pg_get_functiondef($1::regprocedure)) as digest`,
          [probeSignature],
        );
        expect(drifted.rows[0]?.digest).not.toBe(original.rows[0]!.digest);
        await expect(client.query(migration)).rejects.toThrow(
          'The prepared Player idle probe contract or private ACL changed.',
        );
      } finally {
        await client.query('rollback');
      }
      const restored = await client.query<{ digest: string; runtime_allowed: boolean }>(
        `select pg_catalog.md5(pg_catalog.pg_get_functiondef($1::regprocedure)) as digest,
          pg_catalog.has_function_privilege($2::name, $1::text, 'EXECUTE') as runtime_allowed`,
        [probeSignature, runtimeRole],
      );
      expect(restored.rows).toEqual([{ digest: original.rows[0]!.digest, runtime_allowed: false }]);
    });

    it('applies the narrow bridge grant without touching replay or financial state', async () => {
      const client = getClient();
      const before = (
        await client.query(`select
          (select count(*)::text from app.telegram_player_validation_http_replays) as replays,
          (select count(*)::text from app.telegram_player_validation_http_replay_fingerprints)
            as fingerprints,
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts,
          (select pg_catalog.string_agg(feature_key || ':' || mode, ',' order by feature_key)
            from app.feature_switches) as switches`)
      ).rows;
      const migrationName = '20261230230000_activate_player_idle_probe_v2_bridge_grant.sql';
      await client.query(
        await readFile(join(getRepositoryRoot(), 'supabase/migrations', migrationName), 'utf8'),
      );
      await client.query('insert into sql_integration.applied_migrations(filename) values($1)', [
        migrationName,
      ]);

      const privileges = await client.query<{
        group_allowed: boolean;
        runtime_allowed: boolean;
        anon_allowed: boolean;
        authenticated_allowed: boolean;
        service_allowed: boolean;
        other_grantees: string;
      }>(
        `select
        pg_catalog.has_function_privilege($1::name, $2::text, 'EXECUTE') as group_allowed,
        pg_catalog.has_function_privilege($3::name, $2::text, 'EXECUTE') as runtime_allowed,
        pg_catalog.has_function_privilege('anon', $2::text, 'EXECUTE') as anon_allowed,
        pg_catalog.has_function_privilege('authenticated', $2::text, 'EXECUTE')
          as authenticated_allowed,
        pg_catalog.has_function_privilege('service_role', $2::text, 'EXECUTE') as service_allowed,
        (select count(*)::text from pg_catalog.pg_proc routine
          cross join lateral pg_catalog.aclexplode(routine.proacl) privilege
          where routine.oid = pg_catalog.to_regprocedure($2::text)
            and privilege.privilege_type = 'EXECUTE'
            and privilege.grantee <> routine.proowner
            and privilege.grantee <> $1::regrole) as other_grantees`,
        [capabilityGroup, probeSignature, runtimeRole],
      );
      expect(privileges.rows).toEqual([
        {
          group_allowed: true,
          runtime_allowed: true,
          anon_allowed: false,
          authenticated_allowed: false,
          service_allowed: false,
          other_grantees: '0',
        },
      ]);
      const catalog = await readPreflightAsRuntime(client);
      expect(catalog).toMatchObject({
        exact_reachable_function_surface_allowed: true,
        no_reachable_unallowlisted_security_definer: true,
        allowed_functions_hardened: true,
        allowed_functions_execution_private: true,
        allowed_function_contracts_exact: true,
      });
      const after = (
        await client.query(`select
          (select count(*)::text from app.telegram_player_validation_http_replays) as replays,
          (select count(*)::text from app.telegram_player_validation_http_replay_fingerprints)
            as fingerprints,
          (select count(*)::text from app.deposit_payment_claims) as claims,
          (select count(*)::text from app.deposit_execution_attempts) as attempts,
          (select pg_catalog.string_agg(feature_key || ':' || mode, ',' order by feature_key)
            from app.feature_switches) as switches`)
      ).rows;
      expect(after).toEqual(before);
    });
  });
}
