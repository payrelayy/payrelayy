import type { OwnerControlRuntimeConfig } from '@fetanagent/config/owner-control';
import { Pool, type PoolConfig } from 'pg';

import { PostgresOwnerKemerbetAgentProfiles } from './owner-kemerbet-agent-profile.js';
import { PostgresOwnerKemerbetReadinessCohortClaims } from './owner-kemerbet-readiness-cohort.js';
import { PostgresOwnerPlayerDepositEligibility } from './owner-player-deposit-eligibility.js';
import { PostgresOwnerDryRunDepositIntake } from './owner-deposit-intake.js';
import { PostgresOwnerDryRunFixtureAssessments } from './owner-dry-run-fixture-assessments.js';
import { PostgresOwnerPlayerRegistrationReviews } from './owner-player-registration-reviews.js';
import { PostgresOwnerPrivateLivePilotControl } from './owner-private-live-pilot.js';
import { PostgresOwnerReceiverAccounts } from './owner-receiver-accounts.js';
import { PostgresOwnerPaymentMethods } from './owner-payment-methods.js';
import { PostgresOwnerCompanionDevicePairing } from './owner-companion-device-pairing.js';
import { PostgresOwnerCompanionConnection } from './owner-companion-connection.js';
import { PostgresOwnerDeviceHealth } from './owner-device-health.js';
import { PostgresOwnerCompanionExecutionReadiness } from './owner-companion-execution-readiness.js';
import { PostgresOwnerTelebirrExecutionApprovals } from './owner-telebirr-execution-approvals.js';
import { PostgresOwnerRoutineTelebirrProcessing } from './owner-routine-telebirr-processing.js';
import { PostgresOwnerRoutineTelebirrReceiverReviews } from './owner-routine-telebirr-receiver-reviews.js';
import { PostgresOwnerTelebirrFastAlerts } from './owner-telebirr-fast-alerts.js';
import { PostgresOwnerTelebirrOldPayments } from './owner-telebirr-old-payments.js';
import { PostgresOwnerReceiverSmsOldPayments } from './owner-receiver-sms-old-payments.js';
import { PostgresOwnerManualPayments } from './owner-manual-payments.js';
import { PostgresOwnerOnewinPaymentReviews } from './owner-onewin-payment-reviews.js';
import { PostgresOwnerOnewinRouteControl } from './owner-onewin-route-control.js';
import { PostgresOwnerKemerbetRouteControl } from './owner-kemerbet-route-control.js';
import { PostgresOwnerTelebirrTransactions } from './owner-telebirr-transactions.js';
import { PostgresOwnerSupportContact } from './owner-support-contact.js';
import { PostgresOwnerKemerbetSignin } from './owner-kemerbet-signin.js';
import { PostgresOwnerWithdrawalContact } from './owner-withdrawal-contact.js';
import { PostgresOwnerPlatformPlayDestinations } from './owner-platform-play-destinations.js';
import { PostgresOwnerCompanionLookup } from './owner-companion-exact-five-lookup.js';
import { PostgresOwnerTelebirrDevicePairing } from './owner-telebirr-device-pairing.js';
import { PostgresOwnerRoutineTelebirrPairing } from './owner-routine-telebirr-pairing.js';
import { PostgresOwnerReceiverSmsSimplePairing } from './owner-receiver-sms-simple-pairing.js';
import { PostgresOwnerRoutineTelebirrReceipt } from './owner-routine-telebirr-receipt.js';
import { PostgresOwnerTelebirrShadowVerificationStatus } from './owner-telebirr-shadow-verification-status.js';
import { PostgresOwnerBrowserSessions } from './owner-browser-session.js';
import { PostgresOwnerBusinessAnalytics } from './owner-business-analytics.js';
import { PostgresOwnerReferrals } from './owner-referrals.js';

export interface OwnerControlPostgresRuntime {
  readonly browserSessions: Pick<PostgresOwnerBrowserSessions, 'run'>;
  readonly businessAnalytics?: Pick<PostgresOwnerBusinessAnalytics, 'metrics' | 'listUsers'>;
  readonly referrals?: Pick<
    PostgresOwnerReferrals,
    'dashboard' | 'history' | 'setReward' | 'setEnabled' | 'decide'
  >;
  readonly assessments: Pick<PostgresOwnerDryRunFixtureAssessments, 'assess' | 'list' | 'review'>;
  readonly companionDevicePairing?: Pick<PostgresOwnerCompanionDevicePairing, 'issue'> | undefined;
  readonly companionConnection?: Pick<PostgresOwnerCompanionConnection, 'status'> | undefined;
  readonly deviceHealth?: Pick<PostgresOwnerDeviceHealth, 'status'> | undefined;
  readonly companionExecutionReadiness?:
    Pick<PostgresOwnerCompanionExecutionReadiness, 'status'> | undefined;
  readonly executionApprovals?:
    Pick<PostgresOwnerTelebirrExecutionApprovals, 'list' | 'approve'> | undefined;
  readonly routineProcessing?:
    Pick<PostgresOwnerRoutineTelebirrProcessing, 'get' | 'save' | 'stop'> | undefined;
  readonly receiverChangeReviews?:
    Pick<PostgresOwnerRoutineTelebirrReceiverReviews, 'list'> | undefined;
  readonly telebirrFastAlerts?: Pick<PostgresOwnerTelebirrFastAlerts, 'status'> | undefined;
  readonly telebirrOldPayments?: Pick<PostgresOwnerTelebirrOldPayments, 'list'> | undefined;
  readonly receiverSmsOldPayments?: Pick<PostgresOwnerReceiverSmsOldPayments, 'list'> | undefined;
  readonly manualPayments?:
    | (Pick<PostgresOwnerManualPayments, 'listCases' | 'listSms' | 'decide' | 'complete'> &
        Partial<
          Pick<
            PostgresOwnerManualPayments,
            | 'systemOverview'
            | 'listSubmittedPayments'
            | 'listCbeBankReviewCases'
            | 'listCbeBankSubmittedPayments'
            | 'resolveCbeBankStoppedPayment'
            | 'resolveCbeBankUnavailablePayment'
            | 'recordCbeBankManualCredit'
            | 'listCbeBankManualCredits'
            | 'approveForImmediateCredit'
            | 'recordStoppedCredit'
            | 'recordFencedOutsideCredit'
            | 'isPauseReview'
            | 'recordPausedWalletCredit'
            | 'rejectPausedStoppedWalletPayment'
          >
        >)
    | undefined;
  readonly onewinPaymentReviews?:
    | (Pick<PostgresOwnerOnewinPaymentReviews, 'list'> &
        Partial<
          Pick<
            PostgresOwnerOnewinPaymentReviews,
            'decide' | 'complete' | 'recordFencedOutsideCredit'
          >
        >)
    | undefined;
  readonly onewinRouteControl?: Pick<PostgresOwnerOnewinRouteControl, 'get' | 'set'> | undefined;
  readonly kemerbetRouteControl?:
    Pick<PostgresOwnerKemerbetRouteControl, 'get' | 'set'> | undefined;
  readonly telebirrTransactions?: Pick<PostgresOwnerTelebirrTransactions, 'list'> | undefined;
  readonly supportContact?:
    Pick<PostgresOwnerSupportContact, 'get' | 'set' | 'publicContact'> | undefined;
  readonly kemerbetSignin?: Pick<PostgresOwnerKemerbetSignin, 'get' | 'set'> | undefined;
  readonly withdrawalContact?:
    Pick<PostgresOwnerWithdrawalContact, 'get' | 'set' | 'publicContact'> | undefined;
  readonly platformPlayDestinations?:
    Pick<PostgresOwnerPlatformPlayDestinations, 'get' | 'set' | 'publicDestination'> | undefined;
  readonly companionLookup?: Pick<PostgresOwnerCompanionLookup, 'issue' | 'status'> | undefined;
  readonly deposits: Pick<PostgresOwnerDryRunDepositIntake, 'list'>;
  readonly eligibility: Pick<PostgresOwnerPlayerDepositEligibility, 'decide' | 'list'>;
  readonly kemerbetAgentProfiles: Pick<PostgresOwnerKemerbetAgentProfiles, 'list' | 'prepare'> &
    Partial<Pick<PostgresOwnerKemerbetAgentProfiles, 'recover'>>;
  readonly kemerbetReadinessCohorts: Pick<
    PostgresOwnerKemerbetReadinessCohortClaims,
    'claim' | 'markExported' | 'recordRootReceipt'
  >;
  readonly playerRegistrations: Pick<
    PostgresOwnerPlayerRegistrationReviews,
    'associate' | 'list' | 'listAssociationCandidates' | 'review'
  >;
  readonly privateLivePilot: Pick<
    PostgresOwnerPrivateLivePilotControl,
    'arm' | 'current' | 'prepare' | 'status' | 'stop'
  >;
  readonly receivers: Pick<PostgresOwnerReceiverAccounts, 'list' | 'rotate'> &
    Partial<
      Pick<
        PostgresOwnerReceiverAccounts,
        'readCbeBirrProvisioningSnapshot' | 'upgradeCbeBirrProtection' | 'setCustomerDisplayName'
      >
    >;
  readonly paymentMethods?: Pick<PostgresOwnerPaymentMethods, 'list' | 'set' | 'publicStatus'> &
    Partial<
      Pick<PostgresOwnerPaymentMethods, 'publicCatalog' | 'availability' | 'setAvailability'>
    >;
  readonly telebirrDevicePairing: Pick<PostgresOwnerTelebirrDevicePairing, 'issue'> | undefined;
  readonly routineTelebirrPairing?:
    | (Pick<PostgresOwnerRoutineTelebirrPairing, 'issue' | 'enroll'> &
        Partial<Pick<PostgresOwnerRoutineTelebirrPairing, 'revoke' | 'listActivePhones'>>)
    | undefined;
  readonly receiverSmsSimplePairing?: Pick<
    PostgresOwnerReceiverSmsSimplePairing,
    'issue' | 'activate'
  >;
  readonly routineTelebirrReceipt?: Pick<PostgresOwnerRoutineTelebirrReceipt, 'issue'> | undefined;
  readonly telebirrShadowVerification: Pick<
    PostgresOwnerTelebirrShadowVerificationStatus,
    'status'
  >;
  close(): Promise<void>;
  ready(): Promise<boolean>;
}

export class OwnerControlPostgresRuntimeUnavailableError extends Error {
  constructor() {
    super('The Owner-control PostgreSQL runtime is unavailable.');
    this.name = 'OwnerControlPostgresRuntimeUnavailableError';
  }
}

export function ownerControlPoolConfig(
  config: Extract<OwnerControlRuntimeConfig, { readonly enabled: true }>,
): PoolConfig {
  if (config.tlsMode !== 'verify-full') {
    throw new OwnerControlPostgresRuntimeUnavailableError();
  }
  return {
    application_name: 'fetanagent-owner-control',
    database: config.connection.database,
    connectionTimeoutMillis: 5_000,
    host: config.connection.host,
    // Keep one active client even when the role has a second slot for a
    // replacement Supavisor session during a connection handoff.
    idleTimeoutMillis: 0,
    idle_in_transaction_session_timeout: 5_000,
    lock_timeout: 1_000,
    max: 1,
    min: 0,
    password: config.connection.password,
    port: config.connection.port,
    query_timeout: 5_000,
    ssl: { rejectUnauthorized: true },
    statement_timeout: 5_000,
    user: config.connection.user,
  };
}

export const OWNER_CONTROL_PREFLIGHT_SQL = `
  select
    current_user = 'fetanagent_owner_control_runtime' as exact_runtime,
    session_user = 'fetanagent_owner_control_runtime' as exact_session,
    has_schema_privilege(current_user, 'app', 'usage') as app_usage,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.owner_browser_session(uuid,uuid,text)')::oid,
      'execute'), true) as owner_browser_session_allowed,
    not has_schema_privilege(current_user, 'app', 'create') as app_create_denied,
    exists (
      select 1
      from pg_roles role
      where role.rolname = current_user
        and role.rolcanlogin
        and not role.rolinherit
        and not role.rolsuper
        and not role.rolcreatedb
        and not role.rolcreaterole
        and not role.rolreplication
        and not role.rolbypassrls
        and role.rolconnlimit between 1 and 2
    ) as runtime_role_is_narrow,
    (
      select count(*) = 1
      from pg_auth_members membership
      join pg_roles granted_role on granted_role.oid = membership.roleid
      join pg_roles member_role on member_role.oid = membership.member
      where member_role.rolname = current_user
        and granted_role.rolname = 'fetanagent_owner_control'
        and membership.inherit_option
        and not membership.set_option
        and not membership.admin_option
    ) as exact_runtime_membership,
    not exists (
      select 1
      from pg_auth_members membership
      join pg_roles granted_role on granted_role.oid = membership.roleid
      join pg_roles member_role on member_role.oid = membership.member
      where member_role.rolname = current_user
        and granted_role.rolname <> 'fetanagent_owner_control'
    ) as no_other_runtime_memberships,
    not exists (
      select 1
      from pg_auth_members membership
      join pg_roles member_role on member_role.oid = membership.member
      where member_role.rolname = 'fetanagent_owner_control'
    ) as owner_group_has_no_parent_roles,
    not exists (
      select 1
      from pg_auth_members membership
      join pg_roles granted_role on granted_role.oid = membership.roleid
      join pg_roles member_role on member_role.oid = membership.member
      where granted_role.rolname = 'fetanagent_owner_control'
        and member_role.rolname not in ('fetanagent_owner_control_runtime', 'postgres')
    ) as owner_group_members_are_private,
    (has_function_privilege(current_user, 'app.issue_telegram_beta_invite(uuid,text,timestamptz)', 'execute')
      = has_function_privilege(current_user, 'app.revoke_telegram_beta_invite(uuid,uuid,text)', 'execute')) as invite_control_grants_consistent,
    has_function_privilege(current_user, 'app.list_owner_player_registration_requests(uuid,integer)', 'execute') as player_request_list_allowed,
    has_function_privilege(current_user, 'app.review_owner_player_registration_request(uuid,uuid,text,text)', 'execute') as player_request_review_allowed,
    has_function_privilege(current_user, 'app.list_owner_player_registration_association_candidates(uuid,integer)', 'execute') as player_association_list_allowed,
    has_function_privilege(current_user, 'app.associate_owner_validated_player_registration_request(uuid,uuid,text)', 'execute') as player_association_allowed,
    has_function_privilege(current_user, 'app.list_owner_dry_run_deposit_intake(uuid,integer)', 'execute') as deposit_intake_list_allowed,
    has_function_privilege(current_user, 'app.record_owner_dry_run_fixture_assessment(uuid,uuid,text,text,text)', 'execute') as fixture_assessment_record_allowed,
    has_function_privilege(current_user, 'app.review_owner_dry_run_fixture_assessment(uuid,uuid,text)', 'execute') as fixture_assessment_review_allowed,
    has_function_privilege(current_user, 'app.list_owner_dry_run_fixture_assessments(uuid,integer)', 'execute') as fixture_assessment_list_allowed,
    has_function_privilege(current_user, 'app.enqueue_cbe_birr_shadow_verification(uuid,uuid,uuid)', 'execute') as shadow_enqueue_allowed,
    has_function_privilege(current_user, 'app.list_owner_cbe_birr_shadow_verifications(uuid,integer)', 'execute') as shadow_list_allowed,
    has_function_privilege(current_user, 'app.get_owner_telebirr_shadow_verification_status(uuid)', 'execute') as telebirr_shadow_status_allowed,
    has_function_privilege(current_user, 'app.list_owner_player_deposit_eligibility(uuid,integer)', 'execute') as player_eligibility_list_allowed,
    has_function_privilege(current_user, 'app.decide_owner_player_deposit_eligibility(uuid,uuid,text,text)', 'execute') as player_eligibility_decide_allowed,
    has_function_privilege(current_user, 'app.prepare_approved_private_live_telebirr_pilot(uuid,uuid,text[],timestamptz,timestamptz)', 'execute') as private_live_pilot_prepare_allowed,
    has_function_privilege(current_user, 'app.get_current_private_live_deposit_pilot_status(uuid)', 'execute') as private_live_pilot_current_status_allowed,
    has_function_privilege(current_user, 'app.arm_companion_verified_private_live_telebirr_pilot(uuid,uuid)', 'execute') as private_live_pilot_arm_allowed,
    not has_function_privilege(current_user, 'app.prepare_approved_private_live_telebirr_pilot_unverified(uuid,uuid,text[],timestamptz,timestamptz)', 'execute') as internal_unverified_private_live_pilot_prepare_denied,
    not has_function_privilege(current_user, 'app.arm_private_live_deposit_pilot(uuid,uuid)', 'execute') as internal_generic_private_live_pilot_arm_denied,
    not has_function_privilege(current_user, 'app.require_companion_verified_private_live_telebirr_pilot(uuid,uuid)', 'execute') as internal_private_live_pilot_companion_assertion_denied,
    has_function_privilege(current_user, 'app.stop_private_live_deposit_pilot(uuid,uuid,text)', 'execute') as private_live_pilot_stop_allowed,
    has_function_privilege(current_user, 'app.get_private_live_deposit_pilot_status(uuid,uuid)', 'execute') as private_live_pilot_status_allowed,
    has_function_privilege(current_user, 'app.request_private_trusted_telebirr_emergency_disable(uuid,bigint,uuid,text)', 'execute') as trusted_telebirr_emergency_disable_allowed,
    has_function_privilege(current_user, 'app.issue_agent_platform_companion_pairing(uuid,uuid,text,text)', 'execute') as companion_device_pairing_issue_allowed,
    has_function_privilege(current_user, 'app.revoke_agent_platform_companion_device(uuid,uuid,uuid,text)', 'execute') as companion_device_revoke_allowed,
    has_function_privilege(current_user, 'app.issue_agent_platform_companion_exact_five_lookup(uuid,uuid,text)', 'execute') as companion_lookup_issue_allowed,
    has_function_privilege(current_user, 'app.get_agent_platform_companion_exact_five_lookup_status(uuid)', 'execute') as companion_lookup_status_allowed,
    has_function_privilege(current_user, 'app.get_owner_companion_connection_status(uuid)', 'execute') as companion_connection_status_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_companion_kemerbet_session_status(uuid)')::oid, 'execute'), true) as companion_session_status_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_receiver_sms_device_status(uuid)')::oid, 'execute'), true) as receiver_phone_status_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_companion_execution_readiness(uuid)')::oid, 'execute'), true) as companion_execution_readiness_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_pending_telebirr_executions(uuid,integer)')::oid, 'execute'), true) as execution_approval_list_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.approve_owner_telebirr_execution(uuid,uuid,uuid)')::oid, 'execute'), true) as execution_approval_write_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_routine_telebirr_processing(uuid)')::oid, 'execute'), true) as routine_processing_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.save_owner_routine_telebirr_processing(uuid,uuid,uuid)')::oid, 'execute'), true) as routine_processing_save_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.stop_owner_routine_telebirr_processing(uuid,uuid)')::oid, 'execute'), true) as routine_processing_stop_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_routine_telebirr_receiver_change_reviews(uuid,integer,uuid)')::oid, 'execute'), true) as receiver_change_reviews_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_routine_telebirr_fast_alert_summary(uuid)')::oid, 'execute'), true) as telebirr_fast_alert_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_routine_telebirr_old_payments(uuid,integer)')::oid, 'execute'), true) as telebirr_old_payment_list_allowed,
    (
      coalesce(not has_function_privilege(current_user,
        to_regprocedure('app.decide_owner_routine_telebirr_old_payment(uuid,uuid,text)')::oid,
        'execute'), true)
      or (
        to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)') is null
        and to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)') is null
        and to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)') is null
        and to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)') is null
      )
    ) as obsolete_telebirr_old_approval_denied,
    (
      not has_function_privilege(current_user, 'app.finalize_routine_telebirr_paid_observation(uuid)', 'execute')
      or (
        to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)') is null
        and to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)') is null
        and to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)') is null
        and to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)') is null
      )
    ) as direct_telebirr_finalization_denied,
    coalesce((
      select routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (select 1 from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole))
      from pg_proc routine
      where routine.oid = to_regprocedure('app.list_owner_receiver_sms_old_payments(uuid,integer)')::oid
    ), true) as receiver_sms_old_payment_list_catalog_safe,
    coalesce((
      select routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (select 1 from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole))
      from pg_proc routine
      where routine.oid = to_regprocedure('app.decide_owner_receiver_sms_old_payment(uuid,uuid,text)')::oid
    ), true) as receiver_sms_old_payment_decide_catalog_safe,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)')::oid,
      'execute'), true) as manual_payment_cases_list_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)')::oid,
      'execute'), true) as receiver_sms_inbox_list_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.list_owner_receiver_sms_inbox_filtered(uuid,text,text,text,date,date,integer,integer)')::oid,
      'execute'), true) as receiver_sms_inbox_filtered_list_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.get_owner_system_overview(uuid)')::oid,
      'execute'), true) as system_overview_read_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.get_owner_business_metrics(uuid)')::oid,
      'execute'), true) as business_metrics_read_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.list_owner_telegram_users(uuid,text,integer,integer)')::oid,
      'execute'), true) as telegram_users_read_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)')::oid,
      'execute'), true) as manual_payment_decide_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)')::oid,
      'execute'), true) as manual_payment_complete_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.list_owner_submitted_payments(uuid,text,integer,integer)')::oid,
      'execute'), true) as submitted_payments_list_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.approve_owner_manual_payment_for_immediate_credit(uuid,uuid,bigint,uuid,boolean)')::oid,
      'execute'), true) as submitted_payment_approve_allowed,
    coalesce((
      select routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (select 1 from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole))
      from pg_proc routine
      where routine.oid = to_regprocedure('app.list_owner_submitted_payments(uuid,text,integer,integer)')::oid
    ), true) as submitted_payments_list_catalog_safe,
    coalesce((
      select routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (select 1 from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole))
      from pg_proc routine
      where routine.oid = to_regprocedure('app.approve_owner_manual_payment_for_immediate_credit(uuid,uuid,bigint,uuid,boolean)')::oid
    ), true) as submitted_payment_approve_catalog_safe,
    (
      coalesce(not has_function_privilege(current_user,
        to_regprocedure('app.decide_owner_receiver_sms_old_payment(uuid,uuid,text)')::oid,
        'execute'), true)
      or (
        to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)') is null
        and to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)') is null
        and to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)') is null
        and to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)') is null
      )
    ) as obsolete_auto_approval_denied,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_routine_telebirr_transactions(uuid,text,date,date,text,integer,integer)')::oid, 'execute'), true) as telebirr_transactions_list_allowed,
    -- This additive feature deploys before its migration. Missing functions keep only
    -- support unavailable; an existing function with incorrect privileges fails closed.
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_support_contact(uuid)')::oid, 'execute'), true) as support_contact_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.set_owner_support_contact(uuid,text,integer)')::oid, 'execute'), true) as support_contact_write_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_public_support_contact()')::oid, 'execute'), true) as support_contact_public_projection_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_kemerbet_signin_credentials(uuid)')::oid, 'execute'), true) as kemerbet_signin_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.set_owner_kemerbet_signin_credentials(uuid,uuid,text,text,integer)')::oid, 'execute'), true) as kemerbet_signin_write_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_withdrawal_contact(uuid)')::oid, 'execute'), true) as withdrawal_contact_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.set_owner_withdrawal_contact(uuid,text,integer)')::oid, 'execute'), true) as withdrawal_contact_write_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_public_withdrawal_contact()')::oid, 'execute'), true) as withdrawal_contact_public_projection_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_platform_play_destination(uuid,text)')::oid, 'execute'), true) as platform_play_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.set_owner_platform_play_destination(uuid,text,text,integer)')::oid, 'execute'), true) as platform_play_write_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_public_platform_play_destination(text)')::oid, 'execute'), true) as platform_play_public_projection_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_cbe_bank_review_cases(uuid,integer)')::oid, 'execute'), false) as cbe_bank_review_list_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_cbe_bank_manual_credits(uuid,integer)')::oid, 'execute'), false) as cbe_bank_manual_list_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)')::oid, 'execute'), false) as cbe_bank_manual_record_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)')::oid, 'execute'), false) as cbe_bank_receiver_rotate_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.customer_receiver_display_name(uuid)')::oid, 'execute'), true)
      as receiver_customer_name_read_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)')::oid,
      'execute'), true) as receiver_customer_name_write_allowed,
    (select count(*) in (0,4) and coalesce(bool_and(
        routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (select 1
          from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole))), true)
      from pg_proc routine where routine.oid in (
        to_regprocedure('app.list_owner_cbe_bank_review_cases(uuid,integer)')::oid,
        to_regprocedure('app.list_owner_cbe_bank_manual_credits(uuid,integer)')::oid,
        to_regprocedure('app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)')::oid,
        to_regprocedure('app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)')::oid
      )) as cbe_bank_owner_functions_catalog_safe,
    (select count(*) = 4 and bool_and(
        routine.prosecdef and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and has_function_privilege(current_user, routine.oid, 'execute')
        and not exists (select 1
          from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
          where acl.privilege_type = 'EXECUTE'
            and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole)))
      from pg_proc routine where routine.oid in (
        to_regprocedure('app.list_owner_submitted_payments_sensitive(uuid,text,integer,integer)')::oid,
        to_regprocedure('app.list_owner_receiver_sms_inbox_sensitive(uuid,text,text,text,date,date,integer,integer)')::oid,
        to_regprocedure('app.list_owner_provider_deposit_controls_sensitive(uuid)')::oid,
        to_regprocedure('app.list_owner_receiver_accounts_sensitive(uuid)')::oid
      )) as payment_display_functions_allowed,
    not has_function_privilege(current_user, 'app.claim_agent_platform_companion_pairing(uuid,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)', 'execute') as internal_companion_device_pairing_claim_denied,
    not has_function_privilege(current_user, 'app.complete_agent_platform_companion_pairing(text,text,text,text,jsonb)', 'execute') as internal_companion_device_pairing_complete_denied,
    not has_function_privilege(current_user, 'app.claim_agent_platform_companion_lookup_assignment(text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text)', 'execute') as internal_companion_lookup_claim_denied,
    not has_function_privilege(current_user, 'app.complete_agent_platform_companion_lookup_assignment(text,text,text,jsonb)', 'execute') as internal_companion_lookup_complete_denied,
    not has_function_privilege(current_user, 'app.release_agent_platform_companion_lookup_assignment(text)', 'execute') as internal_companion_lookup_release_denied,
    not has_function_privilege(current_user, 'app.accept_agent_platform_companion_lookup_result(text,text,text,text,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,jsonb,jsonb)', 'execute') as internal_companion_lookup_result_denied,
    has_function_privilege(current_user, 'app.issue_current_private_telebirr_device_pairing(uuid,uuid,text,text)', 'execute') as telebirr_device_pairing_issue_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.issue_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)')::oid, 'execute'), true) as routine_telebirr_pairing_issue_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)')::oid, 'execute'), true) as routine_telebirr_pairing_read_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.enroll_owner_routine_telebirr_device_pairing_proof(uuid,uuid,text,uuid,integer,text,text,text,text,text,text,timestamptz,timestamptz)')::oid, 'execute'), true) as routine_telebirr_pairing_enroll_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material(uuid,text,text)')::oid, 'execute'), true) as routine_telebirr_receipt_material_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material_exact(uuid,uuid,text,text)')::oid, 'execute'), true) as routine_telebirr_receipt_material_exact_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.revoke_owner_routine_telebirr_device_enrollment(uuid,uuid)')::oid, 'execute'), true) as routine_telebirr_enrollment_revoke_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.list_owner_routine_telebirr_active_phone_enrollments(uuid)')::oid, 'execute'), true) as routine_telebirr_phone_inventory_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.issue_owner_receiver_sms_pairing_code(uuid,text)')::oid, 'execute'), true) as receiver_sms_pairing_code_issue_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.consume_receiver_sms_pairing_code(text,text,text,text,text)')::oid, 'execute'), true) as receiver_sms_pairing_code_consume_allowed,
    coalesce(not has_function_privilege(current_user, to_regprocedure('app.consume_routine_telebirr_device_pairing_challenge(uuid,text)')::oid, 'execute'), true) as routine_telebirr_pairing_consume_denied,
    not has_function_privilege(current_user, 'app.issue_private_telebirr_device_pairing(uuid,uuid,uuid,uuid,uuid,uuid,text,text,timestamptz)', 'execute') as internal_telebirr_device_pairing_issue_denied,
    has_function_privilege(current_user, 'app.list_owner_receiver_accounts(uuid)', 'execute') as receiver_list_allowed,
    has_function_privilege(current_user, 'app.rotate_owner_receiver_account(uuid,uuid,text,text,text,text,text,smallint,smallint,smallint,text)', 'execute') as receiver_rotate_allowed,
    has_function_privilege(current_user, 'app.list_owner_provider_deposit_controls(uuid)', 'execute') as provider_controls_list_allowed,
    has_function_privilege(current_user, 'app.set_owner_provider_deposit_control(uuid,uuid,text,boolean)', 'execute') as provider_controls_set_allowed,
    has_function_privilege(current_user, 'app.public_provider_deposit_controls()', 'execute') as provider_controls_public_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.owner_can_record_fenced_outside_credit(uuid,uuid)')::oid,
      'execute'), true) as fenced_outside_credit_eligibility_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid,
      'execute'), true) as fenced_outside_credit_record_allowed,
    coalesce(has_function_privilege(current_user,
      to_regprocedure('app.public_deposit_registry()')::oid, 'execute'), true)
      as public_deposit_registry_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.get_owner_deposit_availability(uuid)')::oid, 'execute'), true) as deposit_availability_get_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.set_owner_deposit_availability(uuid,uuid,boolean)')::oid, 'execute'), true) as deposit_availability_set_allowed,
    coalesce(has_function_privilege(current_user, to_regprocedure('app.rotate_owner_cbe_birr_receiver_lookup_v2(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text)')::oid, 'execute'), false) as cbe_birr_receiver_v2_rotate_allowed,
    -- The metadata function may arrive before this app, and its Owner grant may arrive later.
    -- Either state is safe only while the function stays private and hardened.
    coalesce((
      select routine.prosecdef
        and routine.proowner = 'postgres'::regrole
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and not exists (
          select 1 from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
           where acl.privilege_type = 'EXECUTE'
             and acl.grantee not in ('postgres'::regrole, 'fetanagent_owner_control'::regrole)
        )
        from pg_proc routine
       where routine.oid = to_regprocedure('app.inspect_owner_cbe_birr_provisioning_snapshot(uuid)')::oid
    ), true) as cbe_birr_provisioning_snapshot_catalog_safe,
    has_function_privilege(current_user, 'app.list_owner_kemerbet_agent_profiles(uuid)', 'execute') as kemerbet_agent_profile_list_allowed,
    has_function_privilege(current_user, 'app.prepare_owner_kemerbet_agent_profile(uuid,uuid,text)', 'execute') as kemerbet_agent_profile_prepare_allowed,
    has_function_privilege(current_user, 'app.recover_owner_kemerbet_quarantined_agent_profile(uuid,uuid,uuid)', 'execute') as kemerbet_agent_profile_recover_allowed,
    has_function_privilege(current_user, 'app.prepare_owner_kemerbet_readiness_cohort_claim(uuid,uuid)', 'execute') as kemerbet_readiness_claim_prepare_allowed,
    has_function_privilege(current_user, 'app.advance_owner_kemerbet_readiness_cohort_claim(uuid,uuid,uuid,text)', 'execute') as kemerbet_readiness_claim_advance_allowed,
    has_function_privilege(current_user, 'app.record_owner_kemerbet_readiness_cohort_root_receipt(uuid,uuid,text,text)', 'execute') as kemerbet_readiness_root_receipt_allowed,
    not exists (
      select 1
      from pg_class relation
      join pg_namespace namespace on namespace.oid = relation.relnamespace
      where namespace.nspname = 'app'
        and relation.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
        and (
          (
            relation.relkind = 'S'
            and has_sequence_privilege(current_user, relation.oid, 'usage,select,update')
          ) or (
            relation.relkind <> 'S'
            and (
              has_table_privilege(
                current_user, relation.oid,
                'select,insert,update,delete,truncate,references,trigger'
              )
              or has_any_column_privilege(
                current_user, relation.oid, 'select,insert,update,references'
              )
            )
          )
        )
    ) as direct_table_access_denied,
    not has_function_privilege(current_user, 'app.redeem_telegram_beta_invite(bigint,bigint,bigint,text,text,text)', 'execute') as redemption_denied,
    not has_function_privilege(current_user, 'app.record_admitted_telegram_private_inbound_event(bigint,bigint,bigint,text,text)', 'execute') as recorder_denied,
    (
      select count(*) = 36
        + (to_regprocedure('app.owner_browser_session(uuid,uuid,text)') is not null)::integer
        + has_function_privilege(current_user, 'app.issue_telegram_beta_invite(uuid,text,timestamptz)', 'execute')::integer
        + has_function_privilege(current_user, 'app.revoke_telegram_beta_invite(uuid,uuid,text)', 'execute')::integer
        + coalesce(has_function_privilege(current_user, to_regprocedure('app.rotate_owner_cbe_birr_receiver_lookup_v2(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text)')::oid, 'execute'), false)::integer
        + coalesce(has_function_privilege(current_user, to_regprocedure('app.inspect_owner_cbe_birr_provisioning_snapshot(uuid)')::oid, 'execute'), false)::integer
        + (to_regprocedure('app.get_owner_companion_execution_readiness(uuid)') is not null)::integer
        + (to_regprocedure('app.list_owner_pending_telebirr_executions(uuid,integer)') is not null)::integer
        + (to_regprocedure('app.approve_owner_telebirr_execution(uuid,uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_routine_telebirr_processing(uuid)') is not null)::integer
        + (to_regprocedure('app.save_owner_routine_telebirr_processing(uuid,uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.stop_owner_routine_telebirr_processing(uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.list_owner_routine_telebirr_receiver_change_reviews(uuid,integer,uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_routine_telebirr_fast_alert_summary(uuid)') is not null)::integer
        + (to_regprocedure('app.list_owner_routine_telebirr_old_payments(uuid,integer)') is not null)::integer
        + (to_regprocedure('app.decide_owner_routine_telebirr_old_payment(uuid,uuid,text)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_receiver_sms_old_payments(uuid,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.decide_owner_receiver_sms_old_payment(uuid,uuid,text)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)') is not null)::integer
        + (to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)') is not null)::integer
        + (to_regprocedure('app.list_owner_receiver_sms_inbox_filtered(uuid,text,text,text,date,date,integer,integer)') is not null)::integer
        + (to_regprocedure('app.get_owner_system_overview(uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_business_metrics(uuid)') is not null)::integer
        + (to_regprocedure('app.list_owner_telegram_users(uuid,text,integer,integer)') is not null)::integer
        + (to_regprocedure('app.get_owner_referral_dashboard(uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer)') is not null)::integer
        + (to_regprocedure('app.set_owner_referral_reward(uuid,bigint)') is not null)::integer
        + (to_regprocedure('app.set_owner_referral_enabled(uuid,boolean)') is not null)::integer
        + (to_regprocedure('app.decide_owner_referral_payout(uuid,uuid,text,boolean)') is not null)::integer
        + (to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)') is not null)::integer
        + (to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)') is not null)::integer
        + (to_regprocedure('app.list_owner_submitted_payments(uuid,text,integer,integer)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_submitted_payments_sensitive(uuid,text,integer,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_receiver_sms_inbox_sensitive(uuid,text,text,text,date,date,integer,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_provider_deposit_controls_sensitive(uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_receiver_accounts_sensitive(uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_cbe_bank_review_cases(uuid,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_cbe_bank_manual_credits(uuid,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.resolve_owner_cbe_bank_stopped_payment(uuid,uuid,uuid,text,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.resolve_owner_cbe_bank_unavailable_payment(uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.customer_receiver_display_name(uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.approve_owner_manual_payment_for_immediate_credit(uuid,uuid,bigint,uuid,boolean)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.owner_can_record_stopped_credit(uuid,uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.record_owner_stopped_credit(uuid,uuid,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.owner_can_record_fenced_outside_credit(uuid,uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.list_owner_routine_telebirr_transactions(uuid,text,date,date,text,integer,integer)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.finalize_routine_telebirr_paid_observation(uuid)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.issue_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.enroll_owner_routine_telebirr_device_pairing_proof(uuid,uuid,text,uuid,integer,text,text,text,text,text,text,timestamptz,timestamptz)') is not null)::integer
        + (to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material(uuid,text,text)') is not null)::integer
        + (to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material_exact(uuid,uuid,text,text)') is not null)::integer
        + (to_regprocedure('app.revoke_owner_routine_telebirr_device_enrollment(uuid,uuid)') is not null)::integer
        + (to_regprocedure('app.list_owner_routine_telebirr_active_phone_enrollments(uuid)') is not null)::integer
        + (to_regprocedure('app.issue_owner_receiver_sms_pairing_code(uuid,text)') is not null)::integer
        + (to_regprocedure('app.consume_receiver_sms_pairing_code(text,text,text,text,text)') is not null)::integer
        + (to_regprocedure('app.get_owner_support_contact(uuid)') is not null)::integer
        + (to_regprocedure('app.set_owner_support_contact(uuid,text,integer)') is not null)::integer
        + (to_regprocedure('app.get_public_support_contact()') is not null)::integer
        + (to_regprocedure('app.get_owner_kemerbet_signin_credentials(uuid)') is not null)::integer
        + (to_regprocedure('app.set_owner_kemerbet_signin_credentials(uuid,uuid,text,text,integer)') is not null)::integer
        + (to_regprocedure('app.get_owner_withdrawal_contact(uuid)') is not null)::integer
        + (to_regprocedure('app.set_owner_withdrawal_contact(uuid,text,integer)') is not null)::integer
        + (to_regprocedure('app.get_public_withdrawal_contact()') is not null)::integer
        + (to_regprocedure('app.get_owner_platform_play_destination(uuid,text)') is not null)::integer
        + (to_regprocedure('app.set_owner_platform_play_destination(uuid,text,text,integer)') is not null)::integer
        + (to_regprocedure('app.get_public_platform_play_destination(text)') is not null)::integer
        + (to_regprocedure('app.get_owner_deposit_availability(uuid)') is not null)::integer
        + (to_regprocedure('app.set_owner_deposit_availability(uuid,uuid,boolean)') is not null)::integer
        + (to_regprocedure('app.get_owner_companion_kemerbet_session_status(uuid)') is not null)::integer
        + (to_regprocedure('app.get_owner_receiver_sms_device_status(uuid)') is not null)::integer
        + (to_regprocedure('app.public_deposit_registry()') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.public_deposit_registry_onewin_v2()')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.public_deposit_registry_platform_v3()')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.owner_candidate_requires_pause_review(uuid,text,uuid)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.owner_payment_has_pause_history(text,timestamptz,timestamptz)')::oid,
            'execute'), false)::integer
        + (to_regprocedure('app.reject_owner_paused_stopped_wallet_payment(uuid,uuid,uuid,boolean)') is not null)::integer
        + (to_regprocedure('app.record_owner_paused_wallet_credit(uuid,uuid,bigint,uuid,boolean,boolean)') is not null)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.get_owner_onewin_route_control(uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.get_owner_kemerbet_route_control(uuid)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.set_owner_kemerbet_route_control(uuid,uuid,boolean,timestamptz)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.list_owner_onewin_review_cases(integer,integer)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.decide_owner_onewin_review_case(uuid,uuid,text,text)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)')::oid,
            'execute'), false)::integer
        + coalesce(has_function_privilege(current_user,
            to_regprocedure('app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid,
            'execute'), false)::integer
      from pg_proc procedure
      join pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'app'
        and has_function_privilege(current_user, procedure.oid, 'execute')
    ) as exact_app_execute_count,
    not exists (
      select 1
      from pg_proc procedure
      join pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'app'
        and has_function_privilege(current_user, procedure.oid, 'execute')
        and procedure.oid not in (
          'app.issue_telegram_beta_invite(uuid,text,timestamptz)'::regprocedure,
          'app.revoke_telegram_beta_invite(uuid,uuid,text)'::regprocedure,
          'app.list_owner_player_registration_requests(uuid,integer)'::regprocedure,
          'app.review_owner_player_registration_request(uuid,uuid,text,text)'::regprocedure,
          'app.list_owner_player_registration_association_candidates(uuid,integer)'::regprocedure,
          'app.associate_owner_validated_player_registration_request(uuid,uuid,text)'::regprocedure,
          'app.list_owner_dry_run_deposit_intake(uuid,integer)'::regprocedure,
          'app.record_owner_dry_run_fixture_assessment(uuid,uuid,text,text,text)'::regprocedure,
          'app.review_owner_dry_run_fixture_assessment(uuid,uuid,text)'::regprocedure,
          'app.list_owner_dry_run_fixture_assessments(uuid,integer)'::regprocedure,
          'app.enqueue_cbe_birr_shadow_verification(uuid,uuid,uuid)'::regprocedure,
          'app.list_owner_cbe_birr_shadow_verifications(uuid,integer)'::regprocedure,
          'app.get_owner_telebirr_shadow_verification_status(uuid)'::regprocedure,
          'app.list_owner_player_deposit_eligibility(uuid,integer)'::regprocedure,
          'app.decide_owner_player_deposit_eligibility(uuid,uuid,text,text)'::regprocedure,
          'app.prepare_approved_private_live_telebirr_pilot(uuid,uuid,text[],timestamptz,timestamptz)'::regprocedure,
          'app.get_current_private_live_deposit_pilot_status(uuid)'::regprocedure,
          'app.arm_companion_verified_private_live_telebirr_pilot(uuid,uuid)'::regprocedure,
          'app.stop_private_live_deposit_pilot(uuid,uuid,text)'::regprocedure,
          'app.get_private_live_deposit_pilot_status(uuid,uuid)'::regprocedure
          ,'app.request_private_trusted_telebirr_emergency_disable(uuid,bigint,uuid,text)'::regprocedure
          ,'app.issue_agent_platform_companion_pairing(uuid,uuid,text,text)'::regprocedure
          ,'app.revoke_agent_platform_companion_device(uuid,uuid,uuid,text)'::regprocedure
          ,'app.issue_agent_platform_companion_exact_five_lookup(uuid,uuid,text)'::regprocedure
          ,'app.get_agent_platform_companion_exact_five_lookup_status(uuid)'::regprocedure
          ,'app.get_owner_companion_connection_status(uuid)'::regprocedure
          ,coalesce(to_regprocedure('app.get_owner_companion_kemerbet_session_status(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_receiver_sms_device_status(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_companion_execution_readiness(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_pending_telebirr_executions(uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.approve_owner_telebirr_execution(uuid,uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_routine_telebirr_processing(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.save_owner_routine_telebirr_processing(uuid,uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.stop_owner_routine_telebirr_processing(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_routine_telebirr_receiver_change_reviews(uuid,integer,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_routine_telebirr_fast_alert_summary(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_routine_telebirr_old_payments(uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.decide_owner_routine_telebirr_old_payment(uuid,uuid,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_receiver_sms_old_payments(uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.decide_owner_receiver_sms_old_payment(uuid,uuid,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_manual_payment_cases(uuid,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_receiver_sms_inbox(uuid,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_receiver_sms_inbox_filtered(uuid,text,text,text,date,date,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_system_overview(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_business_metrics(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_telegram_users(uuid,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_referral_dashboard(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_referral_history(uuid,text,timestamptz,uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_referral_reward(uuid,bigint)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_referral_enabled(uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.decide_owner_referral_payout(uuid,uuid,text,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.decide_owner_manual_payment_case(uuid,uuid,text,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.complete_owner_manual_payment_case(uuid,uuid,uuid,bigint,uuid,boolean,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_submitted_payments(uuid,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_submitted_payments_sensitive(uuid,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_receiver_sms_inbox_sensitive(uuid,text,text,text,date,date,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_provider_deposit_controls_sensitive(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_receiver_accounts_sensitive(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_cbe_bank_review_cases(uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_cbe_bank_submitted_payments(uuid,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_cbe_bank_manual_credits(uuid,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.record_owner_cbe_bank_manual_credit(uuid,uuid,text,text,text,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.resolve_owner_cbe_bank_stopped_payment(uuid,uuid,uuid,text,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.resolve_owner_cbe_bank_submitted_payment(uuid,uuid,uuid,text,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.resolve_owner_cbe_bank_unavailable_payment(uuid,uuid,uuid,text,bigint,uuid,boolean,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.owner_candidate_requires_pause_review(uuid,text,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.owner_payment_has_pause_history(text,timestamptz,timestamptz)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.reject_owner_paused_stopped_wallet_payment(uuid,uuid,uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.record_owner_paused_wallet_credit(uuid,uuid,bigint,uuid,boolean,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.rotate_owner_cbe_bank_receiver(uuid,uuid,text,text,text,text,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.customer_receiver_display_name(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_receiver_customer_display_name(uuid,uuid,uuid,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.approve_owner_manual_payment_for_immediate_credit(uuid,uuid,bigint,uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.owner_can_record_stopped_credit(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.record_owner_stopped_credit(uuid,uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.owner_can_record_fenced_outside_credit(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.record_owner_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_routine_telebirr_transactions(uuid,text,date,date,text,integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.finalize_routine_telebirr_paid_observation(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.issue_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_routine_telebirr_device_pairing_challenge(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.enroll_owner_routine_telebirr_device_pairing_proof(uuid,uuid,text,uuid,integer,text,text,text,text,text,text,timestamptz,timestamptz)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material(uuid,text,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_routine_telebirr_enrollment_receipt_material_exact(uuid,uuid,text,text)')::oid, 0::oid)
           ,coalesce(to_regprocedure('app.revoke_owner_routine_telebirr_device_enrollment(uuid,uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_routine_telebirr_active_phone_enrollments(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.issue_owner_receiver_sms_pairing_code(uuid,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.consume_receiver_sms_pairing_code(text,text,text,text,text)')::oid, 0::oid)
          -- Never allow NULL into NOT IN: that would neutralize this deny check.
          ,coalesce(to_regprocedure('app.get_owner_support_contact(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_support_contact(uuid,text,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_public_support_contact()')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_kemerbet_signin_credentials(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_kemerbet_signin_credentials(uuid,uuid,text,text,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_withdrawal_contact(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_withdrawal_contact(uuid,text,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_public_withdrawal_contact()')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_platform_play_destination(uuid,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_platform_play_destination(uuid,text,text,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_public_platform_play_destination(text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.owner_browser_session(uuid,uuid,text)')::oid, 0::oid)
          ,'app.issue_current_private_telebirr_device_pairing(uuid,uuid,text,text)'::regprocedure
          ,'app.list_owner_receiver_accounts(uuid)'::regprocedure
          ,'app.rotate_owner_receiver_account(uuid,uuid,text,text,text,text,text,smallint,smallint,smallint,text)'::regprocedure
          ,coalesce(to_regprocedure('app.rotate_owner_cbe_birr_receiver_lookup_v2(uuid,uuid,uuid,integer,text,text,text,text,text,text,text,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.inspect_owner_cbe_birr_provisioning_snapshot(uuid)')::oid, 0::oid)
          ,'app.list_owner_kemerbet_agent_profiles(uuid)'::regprocedure
          ,'app.prepare_owner_kemerbet_agent_profile(uuid,uuid,text)'::regprocedure
          ,'app.recover_owner_kemerbet_quarantined_agent_profile(uuid,uuid,uuid)'::regprocedure
          ,'app.prepare_owner_kemerbet_readiness_cohort_claim(uuid,uuid)'::regprocedure
          ,'app.advance_owner_kemerbet_readiness_cohort_claim(uuid,uuid,uuid,text)'::regprocedure
          ,'app.record_owner_kemerbet_readiness_cohort_root_receipt(uuid,uuid,text,text)'::regprocedure
          ,'app.list_owner_provider_deposit_controls(uuid)'::regprocedure
          ,'app.set_owner_provider_deposit_control(uuid,uuid,text,boolean)'::regprocedure
          ,'app.public_provider_deposit_controls()'::regprocedure
          ,coalesce(to_regprocedure('app.public_deposit_registry()')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.public_deposit_registry_onewin_v2()')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.public_deposit_registry_platform_v3()')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_deposit_availability(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_deposit_availability(uuid,uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_onewin_route_control(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_onewin_route_control(uuid,uuid,boolean,timestamptz)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.get_owner_kemerbet_route_control(uuid)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.set_owner_kemerbet_route_control(uuid,uuid,boolean,timestamptz)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.list_owner_onewin_review_cases(integer,integer)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.decide_owner_onewin_review_case(uuid,uuid,text,text)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.complete_owner_onewin_manual_credit(uuid,uuid,boolean)')::oid, 0::oid)
          ,coalesce(to_regprocedure('app.record_owner_onewin_fenced_outside_credit(uuid,uuid,boolean,boolean)')::oid, 0::oid)
        )
    ) as all_other_app_functions_denied
`;

export function ownerControlCatalogReady(
  row: Record<string, unknown> | undefined,
  cbeBirrReceiverV2RotationEnabled: boolean,
  paymentDisplayEnabled = false,
): boolean {
  if (
    !row ||
    typeof row.cbe_birr_receiver_v2_rotate_allowed !== 'boolean' ||
    typeof row.cbe_birr_provisioning_snapshot_catalog_safe !== 'boolean' ||
    typeof row.payment_display_functions_allowed !== 'boolean'
  )
    return false;
  const bankGrants = [
    'cbe_bank_review_list_allowed',
    'cbe_bank_manual_list_allowed',
    'cbe_bank_manual_record_allowed',
    'cbe_bank_receiver_rotate_allowed',
  ] as const;
  const bankValues = bankGrants.map((check) => row[check]);
  if (!bankValues.every((value) => typeof value === 'boolean')) return false;
  if (!bankValues.every((value) => value === bankValues[0])) return false;
  return Object.entries(row).every(
    ([check, value]) =>
      (bankGrants.some((bankCheck) => bankCheck === check) && value === false) ||
      (check === 'cbe_birr_receiver_v2_rotate_allowed' &&
        !cbeBirrReceiverV2RotationEnabled &&
        value === false) ||
      (check === 'payment_display_functions_allowed' &&
        !paymentDisplayEnabled &&
        value === false) ||
      value === true,
  );
}

async function runOwnerControlCatalogPreflight(
  pool: Pool,
  cbeBirrReceiverV2RotationEnabled: boolean,
  paymentDisplayEnabled: boolean,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin read only');
    await client.query("set local search_path = 'pg_catalog'");
    const result = await client.query<Record<string, boolean>>(OWNER_CONTROL_PREFLIGHT_SQL);
    const row = result.rows.length === 1 ? result.rows[0] : undefined;
    if (!ownerControlCatalogReady(row, cbeBirrReceiverV2RotationEnabled, paymentDisplayEnabled)) {
      throw new Error('preflight failed');
    }
    await client.query('rollback');
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      // The caller receives only the generic unavailable error on rollback uncertainty.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function createOwnerControlPostgresRuntime(
  config: Extract<OwnerControlRuntimeConfig, { readonly enabled: true }>,
): Promise<OwnerControlPostgresRuntime> {
  const pool = new Pool(ownerControlPoolConfig(config));
  let poolHealthy = true;
  pool.on('error', () => {
    poolHealthy = false;
  });
  let routineReceiptAdapter: PostgresOwnerRoutineTelebirrReceipt | undefined;
  try {
    await runOwnerControlCatalogPreflight(
      pool,
      config.cbeBirrReceiverV2RotationEnabled,
      config.paymentDisplayProtection !== undefined,
    );
    if (config.routineEnrollmentReceiptSigner.configured) {
      routineReceiptAdapter = new PostgresOwnerRoutineTelebirrReceipt(
        { query: async (sql, values) => pool.query(sql, [...values]) },
        config.routineEnrollmentReceiptSigner.signerKeyId,
        config.routineEnrollmentReceiptSigner.privateKeyPkcs8,
      );
    }
  } catch {
    await pool.end();
    throw new OwnerControlPostgresRuntimeUnavailableError();
  }

  let closed = false;
  return {
    referrals: new PostgresOwnerReferrals({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    businessAnalytics: new PostgresOwnerBusinessAnalytics({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    browserSessions: new PostgresOwnerBrowserSessions({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    assessments: new PostgresOwnerDryRunFixtureAssessments({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    companionDevicePairing: config.companionDevicePairing.configured
      ? new PostgresOwnerCompanionDevicePairing(
          { query: async (sql, values) => pool.query(sql, [...values]) },
          config.companionDevicePairing.serverSignerKeyId,
        )
      : undefined,
    companionConnection: new PostgresOwnerCompanionConnection({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    deviceHealth: new PostgresOwnerDeviceHealth({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    companionExecutionReadiness: new PostgresOwnerCompanionExecutionReadiness({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    executionApprovals: new PostgresOwnerTelebirrExecutionApprovals({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    routineProcessing: new PostgresOwnerRoutineTelebirrProcessing({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    receiverChangeReviews: new PostgresOwnerRoutineTelebirrReceiverReviews({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    telebirrFastAlerts: new PostgresOwnerTelebirrFastAlerts({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    telebirrOldPayments: new PostgresOwnerTelebirrOldPayments({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    receiverSmsOldPayments: new PostgresOwnerReceiverSmsOldPayments({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    manualPayments: new PostgresOwnerManualPayments(
      {
        query: async (sql, values) => pool.query(sql, [...values]),
      },
      config.paymentDisplayProtection
        ? {
            receiverSecrets: {
              encryptionSecret: config.receiverReferenceProtection.encryptionSecret,
              fingerprintSecret: config.receiverReferenceProtection.fingerprintSecret,
            },
            proofSecrets: {
              encryptionSecret: config.receiverReferenceProtection.encryptionSecret,
              fingerprintSecret: config.receiverReferenceProtection.fingerprintSecret,
            },
            smsDisplayEncryptionSecret: config.paymentDisplayProtection.smsDisplayEncryptionSecret,
          }
        : undefined,
    ),
    onewinPaymentReviews: new PostgresOwnerOnewinPaymentReviews({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    onewinRouteControl: new PostgresOwnerOnewinRouteControl({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    kemerbetRouteControl: new PostgresOwnerKemerbetRouteControl({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    telebirrTransactions: new PostgresOwnerTelebirrTransactions({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    supportContact: new PostgresOwnerSupportContact({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    kemerbetSignin: new PostgresOwnerKemerbetSignin({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    withdrawalContact: new PostgresOwnerWithdrawalContact({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    platformPlayDestinations: new PostgresOwnerPlatformPlayDestinations({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    companionLookup: config.companionDevicePairing.configured
      ? new PostgresOwnerCompanionLookup(
          { query: async (sql, values) => pool.query(sql, [...values]) },
          config.companionDevicePairing.serverSignerKeyId,
        )
      : undefined,
    deposits: new PostgresOwnerDryRunDepositIntake({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    eligibility: new PostgresOwnerPlayerDepositEligibility({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    kemerbetAgentProfiles: new PostgresOwnerKemerbetAgentProfiles({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    kemerbetReadinessCohorts: new PostgresOwnerKemerbetReadinessCohortClaims({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    playerRegistrations: new PostgresOwnerPlayerRegistrationReviews({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    privateLivePilot: new PostgresOwnerPrivateLivePilotControl({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    receivers: new PostgresOwnerReceiverAccounts(
      { query: async (sql, values) => pool.query(sql, [...values]) },
      {
        encryptionSecret: config.receiverReferenceProtection.encryptionSecret,
        fingerprintSecret: config.receiverReferenceProtection.fingerprintSecret,
      },
      config.cbeBirrReceiverV2RotationEnabled && config.cbeBirrLookupKeyMaterial.configured
        ? {
            encryptionSecret: config.cbeBirrLookupKeyMaterial.encryptionSecret,
            fingerprintSecret: config.cbeBirrLookupKeyMaterial.fingerprintSecret,
          }
        : undefined,
      config.paymentDisplayProtection !== undefined,
    ),
    paymentMethods: new PostgresOwnerPaymentMethods(
      {
        query: async (sql, values) => pool.query(sql, [...values]),
      },
      config.paymentDisplayProtection
        ? {
            encryptionSecret: config.receiverReferenceProtection.encryptionSecret,
            fingerprintSecret: config.receiverReferenceProtection.fingerprintSecret,
          }
        : undefined,
    ),
    telebirrDevicePairing: config.devicePairing.configured
      ? new PostgresOwnerTelebirrDevicePairing(
          { query: async (sql, values) => pool.query(sql, [...values]) },
          config.devicePairing.assignmentSignerKeyId,
        )
      : undefined,
    routineTelebirrPairing: new PostgresOwnerRoutineTelebirrPairing({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    receiverSmsSimplePairing: new PostgresOwnerReceiverSmsSimplePairing({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    routineTelebirrReceipt: routineReceiptAdapter,
    telebirrShadowVerification: new PostgresOwnerTelebirrShadowVerificationStatus({
      query: async (sql, values) => pool.query(sql, [...values]),
    }),
    ready: async () => {
      if (closed) return false;
      try {
        const result = await pool.query<{ ready: boolean }>(
          "select current_user = 'fetanagent_owner_control_runtime' as ready",
        );
        const ready = result.rows.length === 1 && result.rows[0]?.ready === true;
        poolHealthy = ready;
        return poolHealthy;
      } catch {
        poolHealthy = false;
        return false;
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  };
}
