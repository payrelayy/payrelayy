import type { OwnerControlRuntimeConfig } from '@fetanagent/config/owner-control';
import { describe, expect, it } from 'vitest';

import {
  OWNER_CONTROL_PREFLIGHT_SQL,
  OwnerControlPostgresRuntimeUnavailableError,
  ownerControlCatalogReady,
  ownerControlPoolConfig,
} from './postgres-runtime.js';

const pausedBankOwnerGrants = {
  cbe_bank_review_list_allowed: false,
  cbe_bank_manual_list_allowed: false,
  cbe_bank_manual_record_allowed: false,
  cbe_bank_receiver_rotate_allowed: false,
  cbe_bank_owner_functions_catalog_safe: true,
};

const config = {
  enabled: true,
  deploymentTarget: 'production',
  stage: 'production',
  projectReference: 'xzztugbgtulptnbpoelr',
  connection: {
    database: 'postgres',
    host: 'db.xzztugbgtulptnbpoelr.supabase.co',
    password: 'test-password',
    port: 5432,
    user: 'fetanagent_owner_control_runtime',
  },
  companionDevicePairing: { serverSignerKeyId: undefined, configured: false },
  cbeBirrLookupKeyMaterial: {
    configured: false,
    encryptionSecret: undefined,
    fingerprintSecret: undefined,
    masterProfile: undefined,
  },
  cbeBirrReceiverV2RotationEnabled: false,
  devicePairing: { assignmentSignerKeyId: undefined, configured: false },
  routineEnrollmentReceiptSigner: {
    signerKeyId: undefined,
    privateKeyPkcs8: undefined,
    configured: false,
  },
  publishableKey: 'sb_publishable_test_key_for_production_only',
  receiverReferenceProtection: {
    encryptionSecret: 'c'.repeat(64),
    fingerprintSecret: 'd'.repeat(64),
    masterProfile: {
      encryptionMasterFingerprint: `sha256:${'1'.repeat(64)}`,
      fingerprintMasterFingerprint: `sha256:${'2'.repeat(64)}`,
      version: 2,
    },
  },
  supabaseUrl: 'https://xzztugbgtulptnbpoelr.supabase.co',
  tlsMode: 'verify-full',
} satisfies Extract<OwnerControlRuntimeConfig, { readonly enabled: true }>;

describe('Owner-control bounded PostgreSQL pool', () => {
  it('accepts only the old schema before manual review migration, then denies obsolete auto approval', () => {
    const oldApproval = 'app.decide_owner_receiver_sms_old_payment(uuid,uuid,text)';
    const newFunctions = [
      'app.list_owner_manual_payment_cases(uuid,text,integer,integer)',
      'app.list_owner_receiver_sms_inbox(uuid,integer,integer)',
      'app.decide_owner_manual_payment_case(uuid,uuid,text,text)',
      'app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)',
    ];
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(`to_regprocedure('${oldApproval}')::oid,`);
    for (const signature of newFunctions) {
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(`to_regprocedure('${signature}') is null`);
    }
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('as obsolete_auto_approval_denied');
  });

  it('includes the filtered Owner SMS projection in the exact grant boundary', () => {
    const signature =
      'app.list_owner_receiver_sms_inbox_filtered(uuid,text,text,text,date,date,integer,integer)';
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(`to_regprocedure('${signature}')::oid,`);
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('as receiver_sms_inbox_filtered_list_allowed');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "to_regprocedure('app.get_owner_system_overview(uuid)')::oid,",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "coalesce(to_regprocedure('app.get_owner_system_overview(uuid)')::oid, 0::oid)",
    );
  });

  it('includes Owner analytics in the optional rollout grant boundary', () => {
    for (const signature of [
      'app.get_owner_business_metrics(uuid)',
      'app.list_owner_telegram_users(uuid,text,integer,integer)',
    ]) {
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(`to_regprocedure('${signature}')::oid,`);
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
        `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
      );
    }
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('as business_metrics_read_allowed');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('as telegram_users_read_allowed');
  });

  it('keeps referral history within the exact Owner read grant boundary', () => {
    const signature = 'app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer)';
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `+ (to_regprocedure('${signature}') is not null)::integer`,
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
    );
  });

  it('allows only three optional policy procedures, never routine admission or execution', () => {
    for (const signature of [
      'app.get_owner_routine_telebirr_processing(uuid)',
      'app.save_owner_routine_telebirr_processing(uuid,uuid,uuid)',
      'app.stop_owner_routine_telebirr_processing(uuid,uuid)',
    ]) {
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
        `to_regprocedure('${signature}')::oid, 'execute'), true)`,
      );
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
        `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
      );
    }
    expect(OWNER_CONTROL_PREFLIGHT_SQL).not.toContain('app.admit_routine_telebirr_execution_job');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).not.toContain('app.assess_routine_telebirr_execution_job');
  });
  it('retains one connection and enforces verify-full and strict timeouts', () => {
    expect(ownerControlPoolConfig(config)).toMatchObject({
      max: 1,
      min: 0,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 0,
      query_timeout: 5_000,
      statement_timeout: 5_000,
      lock_timeout: 1_000,
      idle_in_transaction_session_timeout: 5_000,
      ssl: { rejectUnauthorized: true },
    });
  });

  it('fails closed if an unsafe cast removes the verify-full promise', () => {
    expect(() =>
      ownerControlPoolConfig({
        ...config,
        tlsMode: 'require',
      } as unknown as typeof config),
    ).toThrow(OwnerControlPostgresRuntimeUnavailableError);
  });

  it('keeps the three additive support procedures optional before migration without weakening the deny list', () => {
    const executeCountSql = OWNER_CONTROL_PREFLIGHT_SQL.split(
      'as exact_app_execute_count',
    )[0]!.split('as recorder_denied,')[1]!;
    expect(executeCountSql).toMatch(/select count\(\*\) = 36\s*\+/u);
    expect(executeCountSql).toContain(
      "(to_regprocedure('app.owner_browser_session(uuid,uuid,text)') is not null)::integer",
    );
    expect(executeCountSql).toContain(
      "has_function_privilege(current_user, 'app.issue_telegram_beta_invite(uuid,text,timestamptz)', 'execute')::integer",
    );
    expect(executeCountSql).toContain(
      "has_function_privilege(current_user, 'app.revoke_telegram_beta_invite(uuid,uuid,text)', 'execute')::integer",
    );
    for (const signature of [
      'app.get_owner_routine_telebirr_enrollment_receipt_material_exact(uuid,uuid,text,text)',
      'app.get_owner_support_contact(uuid)',
      'app.set_owner_support_contact(uuid,text,integer)',
      'app.get_public_support_contact()',
    ]) {
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
        `to_regprocedure('${signature}')::oid, 'execute'), true)`,
      );
      expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
        `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
      );
      expect(executeCountSql).toContain(`to_regprocedure('${signature}')`);
    }
  });

  it('permits the v2 grant to arrive after a default-off deploy but requires it before activation', () => {
    const safeCatalog = {
      ...pausedBankOwnerGrants,
      receiver_list_allowed: true,
      exact_app_execute_count: true,
      all_other_app_functions_denied: true,
      cbe_birr_receiver_v2_rotate_allowed: false,
      cbe_birr_provisioning_snapshot_catalog_safe: true,
      payment_display_functions_allowed: false,
    };
    expect(ownerControlCatalogReady(safeCatalog, false)).toBe(true);
    expect(ownerControlCatalogReady(safeCatalog, true)).toBe(false);
    expect(ownerControlCatalogReady(safeCatalog, false, true)).toBe(false);
    expect(
      ownerControlCatalogReady(
        {
          ...safeCatalog,
          payment_display_functions_allowed: true,
        },
        false,
        true,
      ),
    ).toBe(true);
    expect(
      ownerControlCatalogReady({ ...safeCatalog, cbe_birr_receiver_v2_rotate_allowed: true }, true),
    ).toBe(true);
    expect(ownerControlCatalogReady({ ...safeCatalog, receiver_list_allowed: false }, false)).toBe(
      false,
    );
    expect(
      ownerControlCatalogReady(
        { ...safeCatalog, cbe_birr_provisioning_snapshot_catalog_safe: false },
        false,
      ),
    ).toBe(false);
    expect(
      ownerControlCatalogReady(
        { ...safeCatalog, cbe_birr_receiver_v2_rotate_allowed: null },
        false,
      ),
    ).toBe(false);
  });

  it('accepts only all or none of the four CBE Bank Owner grants during handoff', () => {
    const safeCatalog = {
      ...pausedBankOwnerGrants,
      cbe_birr_receiver_v2_rotate_allowed: false,
      cbe_birr_provisioning_snapshot_catalog_safe: true,
      payment_display_functions_allowed: false,
      exact_app_execute_count: true,
      all_other_app_functions_denied: true,
    };
    expect(ownerControlCatalogReady(safeCatalog, false)).toBe(true);
    expect(
      ownerControlCatalogReady(
        {
          ...safeCatalog,
          cbe_bank_review_list_allowed: true,
          cbe_bank_manual_list_allowed: true,
          cbe_bank_manual_record_allowed: true,
          cbe_bank_receiver_rotate_allowed: true,
        },
        false,
      ),
    ).toBe(true);
    expect(
      ownerControlCatalogReady(
        {
          ...safeCatalog,
          cbe_bank_manual_record_allowed: true,
        },
        false,
      ),
    ).toBe(false);
    expect(
      ownerControlCatalogReady(
        {
          ...safeCatalog,
          cbe_bank_owner_functions_catalog_safe: false,
        },
        false,
      ),
    ).toBe(false);
  });

  it('allows the brief invite grant transition only while both Owner grants agree', () => {
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('as invite_control_grants_consistent');
    expect(
      ownerControlCatalogReady(
        {
          ...pausedBankOwnerGrants,
          cbe_birr_receiver_v2_rotate_allowed: false,
          cbe_birr_provisioning_snapshot_catalog_safe: true,
          payment_display_functions_allowed: false,
          invite_control_grants_consistent: true,
        },
        false,
      ),
    ).toBe(true);
    expect(
      ownerControlCatalogReady(
        {
          ...pausedBankOwnerGrants,
          cbe_birr_receiver_v2_rotate_allowed: false,
          cbe_birr_provisioning_snapshot_catalog_safe: true,
          payment_display_functions_allowed: false,
          invite_control_grants_consistent: false,
        },
        false,
      ),
    ).toBe(false);
  });

  it('accepts the display-only readiness function before and after its migration, but no extra grants', () => {
    const signature = 'app.get_owner_companion_execution_readiness(uuid)';
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `to_regprocedure('${signature}')::oid, 'execute'), true)`,
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `coalesce(to_regprocedure('${signature}')::oid, 0::oid)`,
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      `+ (to_regprocedure('${signature}') is not null)::integer`,
    );
  });

  it('allows only the optional read-only TeleBirr receiver-change review procedure', () => {
    const signature = 'app.list_owner_routine_telebirr_receiver_change_reviews(uuid,integer,uuid)';
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "to_regprocedure('" + signature + "')::oid, 'execute'), true)",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "+ (to_regprocedure('" + signature + "') is not null)::integer",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "coalesce(to_regprocedure('" + signature + "')::oid, 0::oid)",
    );
  });

  it('allows only the reviewed Owner procedures including read-only connection status and support configuration', () => {
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_player_registration_requests(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.review_owner_player_registration_request(uuid,uuid,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_player_registration_association_candidates(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.associate_owner_validated_player_registration_request(uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('all_other_app_functions_denied');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_dry_run_deposit_intake(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.record_owner_dry_run_fixture_assessment(uuid,uuid,text,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.review_owner_dry_run_fixture_assessment(uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_dry_run_fixture_assessments(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.enqueue_cbe_birr_shadow_verification(uuid,uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_cbe_birr_shadow_verifications(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.list_owner_player_deposit_eligibility(uuid,integer)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.decide_owner_player_deposit_eligibility(uuid,uuid,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.prepare_approved_private_live_telebirr_pilot(uuid,uuid,text[],timestamptz,timestamptz)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.get_current_private_live_deposit_pilot_status(uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.issue_current_private_telebirr_device_pairing(uuid,uuid,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.issue_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.get_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.enroll_owner_routine_telebirr_device_pairing_proof(uuid,uuid,text,uuid,integer,text,text,text,text,text,text,timestamptz,timestamptz)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('routine_telebirr_pairing_consume_denied');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('internal_telebirr_device_pairing_issue_denied');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.arm_companion_verified_private_live_telebirr_pilot(uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('internal_generic_private_live_pilot_arm_denied');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'internal_unverified_private_live_pilot_prepare_denied',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'internal_private_live_pilot_companion_assertion_denied',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.stop_private_live_deposit_pilot(uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.get_private_live_deposit_pilot_status(uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "has_function_privilege(current_user, 'app.request_private_trusted_telebirr_emergency_disable(uuid,bigint,uuid,text)', 'execute') as trusted_telebirr_emergency_disable_allowed",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "'app.request_private_trusted_telebirr_emergency_disable(uuid,bigint,uuid,text)'::regprocedure",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('app.list_owner_receiver_accounts(uuid)');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.rotate_owner_receiver_account(uuid,uuid,text,text,text,text,text,smallint,smallint,smallint,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.rotate_owner_cbe_birr_receiver_lookup_v2(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('app.list_owner_kemerbet_agent_profiles(uuid)');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.prepare_owner_kemerbet_agent_profile(uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "has_function_privilege(current_user, 'app.recover_owner_kemerbet_quarantined_agent_profile(uuid,uuid,uuid)', 'execute') as kemerbet_agent_profile_recover_allowed",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      "'app.recover_owner_kemerbet_quarantined_agent_profile(uuid,uuid,uuid)'::regprocedure",
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.prepare_owner_kemerbet_readiness_cohort_claim(uuid,uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.advance_owner_kemerbet_readiness_cohort_claim(uuid,uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.record_owner_kemerbet_readiness_cohort_root_receipt(uuid,uuid,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.issue_agent_platform_companion_pairing(uuid,uuid,text,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.revoke_agent_platform_companion_device(uuid,uuid,uuid,text)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain(
      'app.get_owner_companion_connection_status(uuid)',
    );
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('exact_app_execute_count');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('direct_table_access_denied');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('has_any_column_privilege');
    expect(OWNER_CONTROL_PREFLIGHT_SQL).toContain('has_sequence_privilege');
  });
});
