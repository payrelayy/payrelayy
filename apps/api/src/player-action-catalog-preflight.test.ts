import { describe, expect, it } from 'vitest';

import {
  PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL,
  PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL,
  PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL,
  PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
  PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL,
  playerActionCatalogPreflightPassed,
} from './player-action-catalog-preflight.js';

const passingRow = {
  runtime_login_identity_allowed: true,
  runtime_login_is_safe: true,
  only_expected_direct_membership: true,
  group_usage_allowed_set_denied: true,
  group_only_expected_members: true,
  app_schema_boundary_allowed: true,
  no_app_base_object_access: true,
  exact_function_surface_allowed: true,
  allowed_functions_hardened: true,
  allowed_functions_execution_private: true,
  nonce_table_forced_rls_no_policies: true,
  default_function_execution_private: true,
} as const;

describe('Player-ID action catalog preflight', () => {
  it('accepts only the old or new bounded runtime connection limit during rollout', () => {
    for (const sql of [
      PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL,
    ]) {
      expect(sql).toContain('role.rolconnlimit in (2, 4)');
      expect(sql).not.toContain('role.rolconnlimit = 2');
    }
  });

  it('accepts either Owner-switch grant state but requires its hardened function', () => {
    const signature = 'app.telegram_payment_method_owner_enabled(text)';
    for (const sql of [
      PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL,
    ]) {
      expect(sql).toContain(
        `has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE')`,
      );
      expect(sql).toContain(`(pg_catalog.to_regprocedure('${signature}') is not null)::integer`);
      expect(sql).toContain(`pg_catalog.to_regprocedure('${signature}') is not null`);
      expect(sql).toContain(`routine.oid not in (`);
      expect(sql).toContain(`pg_catalog.to_regprocedure('${signature}')`);
      expect(sql).toContain("then array['search_path=pg_catalog, pg_temp']::text[]");
    }
  });
  it('accepts staged CBE Bank receipt and retry intakes before and after their private grants', async () => {
    const queries: string[] = [];
    await expect(
      playerActionCatalogPreflightPassed(
        {
          async query(query) {
            queries.push(query);
            return { rows: [passingRow] };
          },
        },
        false,
        false,
        false,
        true,
        false,
        true,
      ),
    ).resolves.toBe(true);
    const sql = queries[0] ?? '';
    for (const signature of [
      'app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)',
      'app.capture_telegram_cbe_bank_v2_candidate_with_followup(uuid,text,text,text,text,smallint,smallint,text,text,text)',
      'app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)',
      'app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text,text,text)',
      'app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)',
    ]) {
      expect(sql).toContain(`(pg_catalog.to_regprocedure('${signature}') is not null)::integer`);
      expect(sql).toContain(
        `has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE')`,
      );
    }
    expect(sql).toContain(
      "pg_catalog.to_regprocedure('app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)')::oid, 'EXECUTE'), false) = coalesce",
    );
  });
  it('accepts only staged, hardened 1win action and outcome grants', () => {
    const sql = PLAYER_ACTION_CATALOG_PREFLIGHT_SQL;
    for (const signature of [
      'app.probe_telegram_deposit_platform_mode(bigint,bigint)',
      'app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)',
      'app.select_telegram_onewin_platform_mode(uuid)',
      'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)',
      'app.get_telegram_onewin_menu(uuid)',
      'app.admit_telegram_onewin_payment_method(uuid,text)',
      'app.capture_telegram_onewin_payment_candidate(uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)',
      'app.claim_telegram_onewin_deposit_media()',
      'app.claim_telegram_onewin_outcome()',
      'app.claim_telegram_onewin_sms_source_unavailable()',
      'app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)',
      'app.begin_telegram_onewin_saved_user_id_change(uuid)',
      'app.reserve_telegram_onewin_combined_v2_followup(uuid,text)',
      'app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)',
      'app.admit_telegram_onewin_combined_request(uuid)',
      'app.describe_active_telegram_onewin_combined_request(bigint,bigint)',
      'app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text)',
      'app.enqueue_telegram_onewin_combined_media(uuid,uuid,text,text,integer,text)',
      'app.get_leased_telegram_onewin_combined_media_binding(bigint,uuid)',
      'app.capture_leased_telegram_onewin_combined_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    ]) {
      expect(sql).toContain(`(pg_catalog.to_regprocedure('${signature}') is not null)::integer`);
      expect(sql).toContain(
        `has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE')`,
      );
      expect(sql).toContain(`pg_catalog.to_regprocedure('${signature}')`);
    }
    expect(sql).toContain("then array['search_path=pg_catalog, pg_temp']::text[]");
    const hardening = sql.split('and routine.proconfig = case')[1] ?? '';
    const [catalogBranch = '', tempBranch = ''] = hardening.split(
      "then array['search_path=pg_catalog']::text[]",
    );
    expect(catalogBranch).toContain('app.claim_telegram_onewin_deposit_media()');
    expect(tempBranch).toContain('app.get_telegram_onewin_menu(uuid)');
    expect(tempBranch).toContain('app.claim_telegram_onewin_outcome()');
    expect(tempBranch).toContain('app.claim_telegram_onewin_sms_source_unavailable()');
    expect(tempBranch).toContain('app.probe_telegram_deposit_platform_mode(bigint,bigint)');
    expect(tempBranch).toContain(
      'app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)',
    );
    expect(tempBranch).toContain('app.select_telegram_onewin_platform_mode(uuid)');
    expect(tempBranch).toContain('app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)');
    expect(tempBranch).toContain('app.begin_telegram_onewin_saved_user_id_change(uuid)');
    expect(tempBranch).toContain('app.reserve_telegram_onewin_combined_v2_followup(uuid,text)');
    expect(tempBranch).toContain(
      'app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)',
    );
    expect(tempBranch).toContain('app.admit_telegram_onewin_combined_request(uuid)');
    expect(tempBranch).toContain(
      'app.capture_leased_telegram_onewin_combined_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)',
    );
    expect(sql).toContain('select count(*) = 35');
  });
  it('passes only one complete all-true catalog row', async () => {
    await expect(
      playerActionCatalogPreflightPassed({
        query: async () => ({ rows: [passingRow] }),
      }),
    ).resolves.toBe(true);
  });

  it.each(Object.keys(passingRow))('fails closed when %s is false', async (field) => {
    await expect(
      playerActionCatalogPreflightPassed({
        query: async () => ({ rows: [{ ...passingRow, [field]: false }] }),
      }),
    ).resolves.toBe(false);
  });

  it('fails malformed or multiple rows and contains no DML', async () => {
    await expect(
      playerActionCatalogPreflightPassed({ query: async () => ({ rows: [] }) }),
    ).resolves.toBe(false);
    await expect(
      playerActionCatalogPreflightPassed({
        query: async () => ({ rows: [passingRow, passingRow] }),
      }),
    ).resolves.toBe(false);
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL.trimStart()).toMatch(/^select\b/iu);
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).not.toMatch(
      /^\s*(?:insert|update|delete|truncate|alter|create|drop|grant|revoke)\b/imu,
    );
  });

  it('checks the CBE SMS destination against its pg_temp-hardened function setting', () => {
    for (const sql of [
      PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL,
    ]) {
      const hardeningCase = sql
        .split('and routine.proconfig = case')[1]
        ?.split('end\n        and owner.rolname')[0];
      expect(hardeningCase).toBeDefined();
      const [catalogOnly = '', pgTempAndFallback = ''] = hardeningCase!.split(
        "then array['search_path=pg_catalog']::text[]",
      );
      expect(catalogOnly).not.toContain('app.prepare_telegram_live_cbe_sms_destination(uuid,text)');
      expect(
        pgTempAndFallback.split("then array['search_path=pg_catalog, pg_temp']::text[]")[0],
      ).toContain('app.prepare_telegram_live_cbe_sms_destination(uuid,text)');
    }
  });

  it('accepts only the private duplicate-disposition grant during its staged handoff', () => {
    const sql = PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL;
    expect(sql).toMatch(
      /routine\.oid not in \([\s\S]*?\)\s+and routine\.oid <> pg_catalog\.to_regprocedure\('app\.telegram_receiver_sms_duplicate_state\(uuid,uuid\)'\)/u,
    );
    expect(sql).toContain("routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]");
    expect(sql).toContain("owner.rolname = 'postgres'");
    expect(sql).toContain("where privilege.privilege_type = 'EXECUTE'");
    expect(sql).toContain("where rolname = 'fetanagent_player_actions_runtime'");
  });

  it('permits only the hardened optional screenshot probe during the staged API handoff', () => {
    const sql = PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL;
    expect(sql).toContain('app.probe_receiver_sms_screenshot_reference(text,text[])');
    expect(sql).toContain('routine.oid is distinct from pg_catalog.to_regprocedure(');
    expect(sql).toContain("routine.proconfig <> array['search_path=pg_catalog, pg_temp']::text[]");
    expect(sql).toContain("rolname = 'fetanagent_player_actions'");
  });

  it('requires onboarding, proof, notification, instruction, and referral functions in the exact surface', () => {
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.record_public_telegram_action_inbound_event(bigint,bigint,bigint,text,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      'app.record_admitted_telegram_private_inbound_event(bigint,bigint,bigint,text,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.open_telegram_dry_run_deposit_intent(uuid,text,bigint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_dry_run_deposit_reference(uuid,uuid,text,text,text,smallint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_dry_run_deposit_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_telebirr_shadow_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.prepare_telegram_telebirr_destination(uuid,text,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.prepare_telegram_live_telebirr_destination(uuid,text,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_live_telebirr_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.get_telegram_customer_live_telebirr_proof(uuid,uuid)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toMatch(
      /when routine\.oid in \([\s\S]*?app\.prepare_telegram_live_telebirr_destination\(uuid,text,text\)[\s\S]*?then array\['search_path=pg_catalog'\]/u,
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      "then array['search_path=pg_catalog']::text[]",
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      "else array['search_path=pg_catalog, app, pg_temp']::text[]",
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      'app.open_telegram_live_deposit_intent(uuid,text,bigint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      'app.capture_telegram_live_deposit_reference(uuid,uuid,text,text,text,smallint,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.get_telegram_customer_deposit(uuid,uuid)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.get_telegram_customer_deposit_proof(uuid,uuid)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain('select count(*) = 35');
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_referral(uuid,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.request_telegram_referral_payout(uuid,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.get_telegram_saved_player_selection(uuid)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.save_telegram_player_selection(uuid,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.request_telegram_player_validation(uuid,text)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.claim_telegram_deposit_outcome_notification()',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.complete_telegram_deposit_outcome_notification(uuid,uuid,text,bigint)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.claim_telegram_player_validation_notification()',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.complete_telegram_player_validation_notification(uuid,uuid,text,bigint)',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.claim_telegram_referral_notification()',
    );
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
      'app.complete_telegram_referral_notification(uuid,uuid,text,bigint)',
    );
    for (const signature of [
      'app.claim_telegram_referral_notification()',
      'app.complete_telegram_referral_notification(uuid,uuid,text,bigint)',
      'app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text)',
      'app.claim_telegram_deposit_media()',
      'app.complete_telegram_deposit_media(bigint,uuid,text)',
    ]) {
      expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(
        `coalesce(pg_catalog.has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE'), false)::integer`,
      );
    }
    for (const signature of [
      'app.record_telegram_deposit_temporary_message(bigint,bigint,bigint)',
      'app.cancel_telegram_deposit_temporary_message(bigint,bigint,bigint)',
      'app.claim_telegram_deposit_temporary_deletion()',
      'app.complete_telegram_deposit_temporary_deletion(bigint,uuid,text)',
      'app.record_telegram_payment_instruction_message(bigint,bigint,bigint)',
      'app.claim_telegram_payment_instruction_expiry()',
      'app.complete_telegram_payment_instruction_expiry(uuid,uuid,text)',
    ]) {
      expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).toContain(signature);
    }
    expect(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL).not.toContain(
      'app.capture_telegram_routine_telebirr_untrusted_proof',
    );
  });

  it('accepts hardened media functions staged without their runtime grants', () => {
    const sql = PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL;
    const hardening = sql
      .split('as exact_function_surface_allowed,')[1]
      ?.split('as allowed_functions_hardened')[0];
    expect(hardening).toBeDefined();
    for (const signature of [
      'app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text)',
      'app.claim_telegram_deposit_media()',
      'app.complete_telegram_deposit_media(bigint,uuid,text)',
    ]) {
      expect(hardening).toContain(
        `(pg_catalog.to_regprocedure('${signature}') is not null)::integer`,
      );
      expect(hardening).not.toContain(
        `has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')`,
      );
    }
  });

  it('accepts the staged KemerBet enqueue independently of the existing media queue grants', () => {
    const sql = PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL;
    const signature =
      'app.enqueue_telegram_kemerbet_deposit_media(bigint,bigint,text,text,integer,text,text)';
    const exactSurface = sql
      .split('as no_app_base_object_access,')[1]
      ?.split('as exact_function_surface_allowed')[0];
    const hardening = sql
      .split('as exact_function_surface_allowed,')[1]
      ?.split('as allowed_functions_hardened')[0];
    const privateExecution = sql
      .split('as allowed_functions_hardened,')[1]
      ?.split('as allowed_functions_execution_private')[0];
    expect(exactSurface).toBeDefined();
    expect(hardening).toBeDefined();
    expect(privateExecution).toBeDefined();
    expect(exactSurface).toContain(`pg_catalog.to_regprocedure('${signature}')`);
    expect(exactSurface).toContain(
      `coalesce(pg_catalog.has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE'), false)::integer`,
    );
    expect(exactSurface).toContain('in (0, 3)');
    expect(hardening).toContain(
      `(pg_catalog.to_regprocedure('${signature}') is not null)::integer`,
    );
    expect(hardening).toContain(`pg_catalog.to_regprocedure('${signature}')`);
    expect(hardening).toContain("then array['search_path=pg_catalog, pg_temp']::text[]");
    expect(privateExecution).toContain(`pg_catalog.to_regprocedure('${signature}')`);
    expect(privateExecution).toContain("rolname = 'fetanagent_player_actions_runtime'");
  });

  it('requires the exact private candidate RPC only when the staging route is selected', async () => {
    const queries: string[] = [];
    await expect(
      playerActionCatalogPreflightPassed(
        {
          async query(query) {
            queries.push(query);
            return { rows: [passingRow] };
          },
        },
        true,
      ),
    ).resolves.toBe(true);
    expect(queries).toEqual([PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL]);
    expect(PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_routine_telebirr_untrusted_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
    );
    expect(PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL).toContain('select count(*) = 36');
    expect(PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL).toContain(
      "then array['search_path=pg_catalog']::text[]",
    );
  });

  it('accepts only the exact optional candidate grant while the route remains off', async () => {
    const queries: string[] = [];
    const database = {
      async query(query: string) {
        queries.push(query);
        return {
          rows: [
            query === PLAYER_ACTION_CATALOG_PREFLIGHT_SQL
              ? { ...passingRow, exact_function_surface_allowed: false }
              : passingRow,
          ],
        };
      },
    };
    await expect(playerActionCatalogPreflightPassed(database, false, true)).resolves.toBe(true);
    expect(queries).toEqual([
      PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL,
    ]);
    queries.length = 0;
    await expect(playerActionCatalogPreflightPassed(database)).resolves.toBe(false);
    expect(queries).toEqual([PLAYER_ACTION_CATALOG_PREFLIGHT_SQL]);
  });

  it('requires an active candidate and checks only exact optional grant shapes', async () => {
    const queries: string[] = [];
    const database = {
      async query(query: string) {
        queries.push(query);
        return { rows: [{ ...passingRow, exact_function_surface_allowed: false }] };
      },
    };
    await expect(playerActionCatalogPreflightPassed(database, true, true)).resolves.toBe(false);
    expect(queries).toEqual([
      PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL,
    ]);
    queries.length = 0;
    await expect(playerActionCatalogPreflightPassed(database, false, true)).resolves.toBe(false);
    expect(queries).toEqual([
      PLAYER_ACTION_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL,
      PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL,
    ]);
  });

  it('requires both CBE Birr RPC grants only when the staging gate is on', async () => {
    const queries: string[] = [];
    await expect(
      playerActionCatalogPreflightPassed(
        {
          async query(query) {
            queries.push(query);
            return { rows: [passingRow] };
          },
        },
        false,
        true,
        true,
      ),
    ).resolves.toBe(true);
    expect(queries).toEqual([PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL]);
    expect(PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL).toContain('select count(*) = 37');
    expect(PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL).toContain(
      'app.issue_telegram_cbe_birr_dry_run_instruction(uuid,text,text)',
    );
    expect(PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL).toContain(
      'app.capture_telegram_cbe_birr_bound_dry_run_proof(uuid,uuid,text,text,text,text,smallint,smallint,text)',
    );
    expect(PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL).toContain(
      "then array['search_path=pg_catalog, pg_temp']::text[]",
    );
  });

  it('accepts the exact ungranted CBE Bank surface during the guarded runtime handoff', async () => {
    const queries: string[] = [];
    const database = {
      async query(query: string) {
        queries.push(query);
        return {
          rows: [
            query === PLAYER_ACTION_CATALOG_PREFLIGHT_SQL
              ? passingRow
              : { ...passingRow, exact_function_surface_allowed: false },
          ],
        };
      },
    };
    await expect(
      playerActionCatalogPreflightPassed(database, false, false, false, false, false, true, true),
    ).resolves.toBe(true);
    expect(queries).toEqual([PLAYER_ACTION_CATALOG_PREFLIGHT_SQL]);
    queries.length = 0;
    await expect(
      playerActionCatalogPreflightPassed(database, false, false, false, false, false, true, false),
    ).resolves.toBe(false);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries).not.toContain(PLAYER_ACTION_CATALOG_PREFLIGHT_SQL);

    queries.length = 0;
    await expect(
      playerActionCatalogPreflightPassed(
        {
          async query(query) {
            queries.push(query);
            return {
              rows: [
                query.includes(
                  'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)',
                )
                  ? passingRow
                  : { ...passingRow, exact_function_surface_allowed: false },
              ],
            };
          },
        },
        false,
        false,
        false,
        false,
        false,
        true,
        true,
      ),
    ).resolves.toBe(true);
    expect(queries).toHaveLength(2);
  });
});
