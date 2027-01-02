const GROUP_ROLE = 'fetanagent_player_actions';
const RUNTIME_ROLE = 'fetanagent_player_actions_runtime';
// During the release handoff the predecessor needs this private grant revoked
// to preserve its exact catalog surface. The successor accepts either grant
// state, but still requires the migrated, hardened function to exist.
const OWNER_PAYMENT_METHOD_FUNCTION = 'app.telegram_payment_method_owner_enabled(text)';

const ALLOWED_FUNCTIONS = [
  'app.reserve_telegram_private_action_nonce(text,timestamptz)',
  'app.record_public_telegram_action_inbound_event(bigint,bigint,bigint,text,text)',
  'app.issue_telegram_player_registration_capability(uuid,uuid,text,text)',
  'app.start_telegram_player_registration_action(uuid,uuid,text,text)',
  'app.submit_telegram_player_registration_input(uuid,text,text)',
  'app.prepare_telegram_telebirr_destination(uuid,text,text)',
  'app.prepare_telegram_live_telebirr_destination(uuid,text,text)',
  'app.prepare_telegram_live_cbe_sms_destination(uuid,text)',
  'app.expire_telegram_player_registration_action(uuid,text)',
  'app.open_telegram_dry_run_deposit_intent(uuid,text,bigint,text)',
  'app.capture_telegram_dry_run_deposit_reference(uuid,uuid,text,text,text,smallint,text)',
  'app.capture_telegram_dry_run_deposit_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
  'app.capture_telegram_telebirr_shadow_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
  'app.capture_telegram_live_telebirr_proof(uuid,text,text,text,text,text,smallint,smallint,text)',
  'app.get_telegram_customer_deposit(uuid,uuid)',
  'app.get_telegram_customer_deposit_proof(uuid,uuid)',
  'app.get_telegram_customer_live_telebirr_proof(uuid,uuid)',
  'app.claim_telegram_deposit_outcome_notification()',
  'app.complete_telegram_deposit_outcome_notification(uuid,uuid,text,bigint)',
  'app.claim_telegram_player_validation_notification()',
  'app.complete_telegram_player_validation_notification(uuid,uuid,text,bigint)',
  'app.get_telegram_saved_player_selection(uuid)',
  'app.save_telegram_player_selection(uuid,text)',
  'app.request_telegram_player_validation(uuid,text)',
  'app.record_telegram_deposit_temporary_message(bigint,bigint,bigint)',
  'app.cancel_telegram_deposit_temporary_message(bigint,bigint,bigint)',
  'app.claim_telegram_deposit_temporary_deletion()',
  'app.complete_telegram_deposit_temporary_deletion(bigint,uuid,text)',
  'app.record_telegram_payment_instruction_message(bigint,bigint,bigint)',
  'app.claim_telegram_payment_instruction_expiry()',
  'app.complete_telegram_payment_instruction_expiry(uuid,uuid,text)',
  'app.capture_telegram_referral(uuid,text)',
  'app.get_telegram_referral_snapshot(uuid)',
  'app.preview_telegram_referral_payout(uuid)',
  'app.request_telegram_referral_payout(uuid,text)',
] as const;

// Accept the new private notification procedures before and after their atomic
// database grant. This lets the running API stay ready while SQL is applied.
const OPTIONAL_REFERRAL_NOTIFICATION_FUNCTIONS = [
  'app.claim_telegram_referral_notification()',
  'app.complete_telegram_referral_notification(uuid,uuid,text,bigint)',
] as const;
// The API accepts absent functions and staged ungranted functions. The bot enables
// queued intake only after all three are granted to the runtime role.
const OPTIONAL_MEDIA_QUEUE_FUNCTIONS = [
  'app.enqueue_telegram_deposit_media(bigint,bigint,text,text,integer,text,text)',
  'app.claim_telegram_deposit_media()',
  'app.complete_telegram_deposit_media(bigint,uuid,text)',
] as const;
// A future KemerBet-specific enqueue can be staged and granted to the runtime
// independently. Keep the existing three-function queue grant parity unchanged.
const OPTIONAL_KEMERBET_MEDIA_ENQUEUE_FUNCTION =
  'app.enqueue_telegram_kemerbet_deposit_media(bigint,bigint,text,text,integer,text,text)';

// Stage 1win protocols before granting them. The existing API must accept both
// an ungranted migration and the later exact private grants without relaxing the
// remaining Player-action surface.
const OPTIONAL_ONEWIN_CATALOG_FUNCTIONS = [
  'app.begin_telegram_onewin_user_id_capture(uuid)',
  'app.submit_telegram_onewin_user_id(uuid,text,text)',
  'app.probe_telegram_onewin_capture(bigint,bigint)',
  'app.probe_telegram_onewin_payment_session(bigint,bigint)',
  'app.describe_active_telegram_onewin_payment_session(bigint,bigint)',
  'app.admit_telegram_onewin_payment_method(uuid,text)',
  'app.bind_telegram_onewin_proof_event(uuid,uuid,text,text)',
  'app.capture_telegram_onewin_payment_candidate(uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)',
  'app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text)',
  'app.get_leased_telegram_onewin_media_binding(bigint,uuid)',
  'app.claim_telegram_onewin_deposit_media()',
  'app.capture_leased_telegram_onewin_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)',
] as const;
const OPTIONAL_ONEWIN_TEMP_FUNCTIONS = [
  'app.get_telegram_onewin_menu(uuid)',
  'app.probe_telegram_deposit_platform_mode(bigint,bigint)',
  'app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)',
  'app.select_telegram_onewin_platform_mode(uuid)',
  'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)',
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
] as const;
const OPTIONAL_ONEWIN_FUNCTIONS = [
  ...OPTIONAL_ONEWIN_CATALOG_FUNCTIONS,
  ...OPTIONAL_ONEWIN_TEMP_FUNCTIONS,
] as const;

const ROUTINE_CANDIDATE_FUNCTION =
  'app.capture_telegram_routine_telebirr_untrusted_proof(uuid,text,text,text,text,text,smallint,smallint,text)';
const RECEIVER_SMS_CANDIDATE_FUNCTION =
  'app.capture_telegram_receiver_sms_candidate(uuid,text,text,text,text,text,smallint,smallint,text)';
const CBE_BANK_CANDIDATE_FUNCTION =
  'app.capture_telegram_cbe_bank_candidate(uuid,text,text,text,text,smallint,smallint,text)';
// Stage the API before granting the new v2 source intake. Both catalog states
// must pass readiness while the existing FT route remains live.
const CBE_BANK_V2_CANDIDATE_FUNCTION =
  'app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)';
// Accept the staged ungranted function while the old runtime is live. Its
// grant is activated only after this preflight is running in production.
const CBE_BANK_V2_FOLLOWUP_FUNCTION =
  'app.capture_telegram_cbe_bank_v2_candidate_with_followup(uuid,text,text,text,text,smallint,smallint,text,text,text)';
// Staged without runtime grants until the API and bank worker can safely
// handle explicit two-attempt resubmission and its interim notifications.
const CBE_BANK_EXPLICIT_FT_RETRY_FUNCTION =
  'app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)';
const CBE_BANK_EXPLICIT_V2_RETRY_FUNCTION =
  'app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text,text,text)';
const CBE_BANK_V2_UNAVAILABLE_SESSION_FUNCTION =
  'app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)';
const CBE_BANK_DESTINATION_FUNCTION = 'app.prepare_telegram_cbe_bank_destination(uuid,text)';
// The runtime grant is added after the replacement API is healthy. During the
// handoff this one function may exist with or without that direct grant.
const DUPLICATE_DISPOSITION_FUNCTION = 'app.telegram_receiver_sms_duplicate_state(uuid,uuid)';
// This read-only function is staged without a grant, then granted after the new API
// release is active. Both catalog states must pass during that handoff.
const SCREENSHOT_REFERENCE_PROBE_FUNCTION =
  'app.probe_receiver_sms_screenshot_reference(text,text[])';
const CBE_BIRR_CANDIDATE_FUNCTIONS = [
  'app.issue_telegram_cbe_birr_dry_run_instruction(uuid,text,text)',
  'app.capture_telegram_cbe_birr_bound_dry_run_proof(uuid,uuid,text,text,text,text,smallint,smallint,text)',
] as const;

function buildPlayerActionCatalogPreflightSql(
  routineCandidateEnabled: boolean,
  cbeBirrCandidateEnabled = false,
  receiverSmsCandidateEnabled = false,
  cbeBankCandidateEnabled = false,
): string {
  const allowedFunctions = [
    ...ALLOWED_FUNCTIONS,
    OWNER_PAYMENT_METHOD_FUNCTION,
    ...OPTIONAL_REFERRAL_NOTIFICATION_FUNCTIONS,
    ...OPTIONAL_MEDIA_QUEUE_FUNCTIONS,
    OPTIONAL_KEMERBET_MEDIA_ENQUEUE_FUNCTION,
    ...OPTIONAL_ONEWIN_FUNCTIONS,
    ...(routineCandidateEnabled ? [ROUTINE_CANDIDATE_FUNCTION] : []),
    ...(cbeBirrCandidateEnabled ? CBE_BIRR_CANDIDATE_FUNCTIONS : []),
    ...(receiverSmsCandidateEnabled ? [RECEIVER_SMS_CANDIDATE_FUNCTION] : []),
    ...(cbeBankCandidateEnabled
      ? [
          CBE_BANK_CANDIDATE_FUNCTION,
          CBE_BANK_V2_CANDIDATE_FUNCTION,
          CBE_BANK_V2_FOLLOWUP_FUNCTION,
          CBE_BANK_EXPLICIT_FT_RETRY_FUNCTION,
          CBE_BANK_EXPLICIT_V2_RETRY_FUNCTION,
          CBE_BANK_V2_UNAVAILABLE_SESSION_FUNCTION,
          CBE_BANK_DESTINATION_FUNCTION,
        ]
      : []),
  ];
  const optionalFunctions = [
    OWNER_PAYMENT_METHOD_FUNCTION,
    ...OPTIONAL_REFERRAL_NOTIFICATION_FUNCTIONS,
    ...OPTIONAL_MEDIA_QUEUE_FUNCTIONS,
    OPTIONAL_KEMERBET_MEDIA_ENQUEUE_FUNCTION,
    ...OPTIONAL_ONEWIN_FUNCTIONS,
    ...(cbeBankCandidateEnabled
      ? [
          CBE_BANK_V2_CANDIDATE_FUNCTION,
          CBE_BANK_V2_FOLLOWUP_FUNCTION,
          CBE_BANK_EXPLICIT_FT_RETRY_FUNCTION,
          CBE_BANK_EXPLICIT_V2_RETRY_FUNCTION,
          CBE_BANK_V2_UNAVAILABLE_SESSION_FUNCTION,
        ]
      : []),
  ];
  const allowedFunctionSql = allowedFunctions
    .map((signature) => `pg_catalog.to_regprocedure('${signature}')`)
    .join(',\n        ');
  // COALESCE is SQL syntax, so it cannot be qualified with pg_catalog.
  const optionalGrantCountSql = [...optionalFunctions]
    .map(
      (signature) =>
        ` + coalesce(pg_catalog.has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE'), false)::integer`,
    )
    .join('');
  // A staged function may exist before its runtime grant. Hardening must
  // inspect every function that exists, while the exact surface counts grants.
  const optionalPresentCountSql = [...optionalFunctions]
    .map((signature) => ` + (pg_catalog.to_regprocedure('${signature}') is not null)::integer`)
    .join('');
  const mediaGrantCountSql = OPTIONAL_MEDIA_QUEUE_FUNCTIONS.map(
    (signature) =>
      `coalesce(pg_catalog.has_function_privilege(current_user,
        pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE'), false)::integer`,
  ).join(' + ');
  const requiredFunctionCount = allowedFunctions.length - optionalFunctions.length;
  const bankRetryGrantParitySql = cbeBankCandidateEnabled
    ? ` and ${[CBE_BANK_EXPLICIT_V2_RETRY_FUNCTION, CBE_BANK_V2_UNAVAILABLE_SESSION_FUNCTION]
        .map(
          (signature) =>
            `coalesce(pg_catalog.has_function_privilege(current_user, pg_catalog.to_regprocedure('${CBE_BANK_EXPLICIT_FT_RETRY_FUNCTION}')::oid, 'EXECUTE'), false) = coalesce(pg_catalog.has_function_privilege(current_user, pg_catalog.to_regprocedure('${signature}')::oid, 'EXECUTE'), false)`,
        )
        .join(' and ')}`
    : '';

  /** Catalog-only and row-data-free. Every boolean must be true or readiness fails closed. */
  return `
  select
    current_user = '${RUNTIME_ROLE}' and session_user = current_user
      as runtime_login_identity_allowed,
    exists (
      select 1 from pg_catalog.pg_roles as role
      where role.rolname = current_user
        and role.rolcanlogin and not role.rolinherit and not role.rolsuper
        and not role.rolcreatedb and not role.rolcreaterole
        and not role.rolreplication and not role.rolbypassrls
        and role.rolconnlimit in (2, 4)
    ) as runtime_login_is_safe,
    (
      select count(*) = 1 and pg_catalog.bool_and(
        granted.rolname = '${GROUP_ROLE}' and membership.inherit_option
        and not membership.set_option and not membership.admin_option
      )
      from pg_catalog.pg_auth_members as membership
      join pg_catalog.pg_roles as granted on granted.oid = membership.roleid
      join pg_catalog.pg_roles as member on member.oid = membership.member
      where member.rolname = current_user
    ) as only_expected_direct_membership,
    pg_catalog.pg_has_role(current_user, '${GROUP_ROLE}', 'USAGE')
      and not pg_catalog.pg_has_role(current_user, '${GROUP_ROLE}', 'SET')
      as group_usage_allowed_set_denied,
    (
      select count(*) = 2 and pg_catalog.bool_and(
        case member.rolname
          when '${RUNTIME_ROLE}' then membership.inherit_option
            and not membership.set_option and not membership.admin_option
          when 'postgres' then not membership.inherit_option
            and not membership.set_option and membership.admin_option
          else false
        end
      )
      from pg_catalog.pg_auth_members as membership
      join pg_catalog.pg_roles as granted on granted.oid = membership.roleid
      join pg_catalog.pg_roles as member on member.oid = membership.member
      where granted.rolname = '${GROUP_ROLE}'
    ) as group_only_expected_members,
    pg_catalog.has_schema_privilege(current_user, 'app', 'USAGE')
      and not pg_catalog.has_schema_privilege(current_user, 'app', 'CREATE')
      as app_schema_boundary_allowed,
    not exists (
      select 1
      from pg_catalog.pg_class as relation
      join pg_catalog.pg_namespace as namespace on namespace.oid = relation.relnamespace
      where namespace.nspname = 'app' and (
        (relation.relkind = 'S' and pg_catalog.has_sequence_privilege(
          current_user, relation.oid, 'USAGE,SELECT,UPDATE'
        )) or
        (relation.relkind in ('r','p','v','m','f') and (
          pg_catalog.has_table_privilege(
            current_user, relation.oid,
            'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
          ) or pg_catalog.has_any_column_privilege(
            current_user, relation.oid, 'SELECT,INSERT,UPDATE,REFERENCES'
          )
        ))
      )
    ) as no_app_base_object_access,
    (
      select count(*) = ${requiredFunctionCount}${optionalGrantCountSql}
      from pg_catalog.pg_proc as routine
      join pg_catalog.pg_namespace as namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app'
        and pg_catalog.has_function_privilege(current_user, routine.oid, 'EXECUTE')
        and routine.oid in (${allowedFunctionSql})
    ) and not exists (
      select 1
      from pg_catalog.pg_proc as routine
      join pg_catalog.pg_namespace as namespace on namespace.oid = routine.pronamespace
      where namespace.nspname = 'app'
        and pg_catalog.has_function_privilege(current_user, routine.oid, 'EXECUTE')
        and routine.oid not in (${allowedFunctionSql})
        and routine.oid <> pg_catalog.to_regprocedure('${DUPLICATE_DISPOSITION_FUNCTION}')
        and routine.oid is distinct from pg_catalog.to_regprocedure(
          '${SCREENSHOT_REFERENCE_PROBE_FUNCTION}'
        )
    ) and (${mediaGrantCountSql}) in (0, ${OPTIONAL_MEDIA_QUEUE_FUNCTIONS.length})
      and coalesce(pg_catalog.has_function_privilege(
      current_user, pg_catalog.to_regprocedure('app.claim_telegram_referral_notification()')::oid,
      'EXECUTE'), false) = coalesce(pg_catalog.has_function_privilege(
      current_user, pg_catalog.to_regprocedure(
        'app.complete_telegram_referral_notification(uuid,uuid,text,bigint)')::oid,
      'EXECUTE'), false)${bankRetryGrantParitySql} as exact_function_surface_allowed,
    (
      select count(*) = ${requiredFunctionCount}${optionalPresentCountSql} and pg_catalog.bool_and(
        routine.prosecdef and routine.prokind = 'f'
        and routine.proconfig = case
          when routine.oid in (
            pg_catalog.to_regprocedure(
              'app.prepare_telegram_live_telebirr_destination(uuid,text,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.capture_telegram_telebirr_shadow_proof(uuid,text,text,text,text,text,smallint,smallint,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.capture_telegram_live_telebirr_proof(uuid,text,text,text,text,text,smallint,smallint,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.get_telegram_customer_live_telebirr_proof(uuid,uuid)'
            ),
            pg_catalog.to_regprocedure(
              'app.claim_telegram_deposit_outcome_notification()'
            ),
            pg_catalog.to_regprocedure(
              'app.complete_telegram_deposit_outcome_notification(uuid,uuid,text,bigint)'
            ),
            pg_catalog.to_regprocedure(
              'app.claim_telegram_player_validation_notification()'
            ),
            pg_catalog.to_regprocedure(
              'app.complete_telegram_player_validation_notification(uuid,uuid,text,bigint)'
            ),
            pg_catalog.to_regprocedure(
              'app.get_telegram_saved_player_selection(uuid)'
            ),
            pg_catalog.to_regprocedure(
              'app.save_telegram_player_selection(uuid,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.request_telegram_player_validation(uuid,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.record_telegram_deposit_temporary_message(bigint,bigint,bigint)'
            ),
            pg_catalog.to_regprocedure(
              'app.cancel_telegram_deposit_temporary_message(bigint,bigint,bigint)'
            ),
            pg_catalog.to_regprocedure(
              'app.claim_telegram_deposit_temporary_deletion()'
            ),
            pg_catalog.to_regprocedure(
              'app.complete_telegram_deposit_temporary_deletion(bigint,uuid,text)'
            ),
            pg_catalog.to_regprocedure(
              'app.record_telegram_payment_instruction_message(bigint,bigint,bigint)'
            ),
            pg_catalog.to_regprocedure(
              'app.claim_telegram_payment_instruction_expiry()'
            ),
            pg_catalog.to_regprocedure(
              'app.complete_telegram_payment_instruction_expiry(uuid,uuid,text)'
            ),
            ${OPTIONAL_MEDIA_QUEUE_FUNCTIONS.map(
              (signature) => `pg_catalog.to_regprocedure('${signature}')`,
            ).join(',\n            ')},
            ${OPTIONAL_ONEWIN_CATALOG_FUNCTIONS.map(
              (signature) => `pg_catalog.to_regprocedure('${signature}')`,
            ).join(',\n            ')}${
              routineCandidateEnabled
                ? `,
            pg_catalog.to_regprocedure(
              '${ROUTINE_CANDIDATE_FUNCTION}'
            )`
                : ''
            }
          ) then array['search_path=pg_catalog']::text[]
          when routine.oid in (
            ${[
              'app.prepare_telegram_live_cbe_sms_destination(uuid,text)',
              'app.capture_telegram_referral(uuid,text)',
              'app.get_telegram_referral_snapshot(uuid)',
              'app.preview_telegram_referral_payout(uuid)',
              'app.request_telegram_referral_payout(uuid,text)',
              'app.claim_telegram_referral_notification()',
              'app.complete_telegram_referral_notification(uuid,uuid,text,bigint)',
              OWNER_PAYMENT_METHOD_FUNCTION,
              OPTIONAL_KEMERBET_MEDIA_ENQUEUE_FUNCTION,
              ...OPTIONAL_ONEWIN_TEMP_FUNCTIONS,
              ...(cbeBirrCandidateEnabled ? CBE_BIRR_CANDIDATE_FUNCTIONS : []),
              ...(receiverSmsCandidateEnabled ? [RECEIVER_SMS_CANDIDATE_FUNCTION] : []),
              ...(cbeBankCandidateEnabled
                ? [
                    CBE_BANK_CANDIDATE_FUNCTION,
                    CBE_BANK_V2_CANDIDATE_FUNCTION,
                    CBE_BANK_V2_FOLLOWUP_FUNCTION,
                    CBE_BANK_EXPLICIT_FT_RETRY_FUNCTION,
                    CBE_BANK_EXPLICIT_V2_RETRY_FUNCTION,
                    CBE_BANK_V2_UNAVAILABLE_SESSION_FUNCTION,
                    CBE_BANK_DESTINATION_FUNCTION,
                  ]
                : []),
            ]
              .map((signature) => `pg_catalog.to_regprocedure('${signature}')`)
              .join(',\n            ')}
          ) then array['search_path=pg_catalog, pg_temp']::text[]
          else array['search_path=pg_catalog, app, pg_temp']::text[]
        end
        and owner.rolname = 'postgres'
      )
      from pg_catalog.pg_proc as routine
      join pg_catalog.pg_roles as owner on owner.oid = routine.proowner
      where routine.oid in (${allowedFunctionSql})
    ) and pg_catalog.to_regprocedure('${OWNER_PAYMENT_METHOD_FUNCTION}') is not null
      as allowed_functions_hardened,
    not exists (
      select 1
      from pg_catalog.pg_proc as routine
      cross join lateral pg_catalog.aclexplode(
        coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
      ) as privilege
      where routine.oid in (${allowedFunctionSql})
        and privilege.privilege_type = 'EXECUTE'
        and privilege.grantee not in (
          routine.proowner,
          (select oid from pg_catalog.pg_roles where rolname = '${GROUP_ROLE}')
        )
        and not (
          routine.oid in (
            ${[...OPTIONAL_ONEWIN_FUNCTIONS, OPTIONAL_KEMERBET_MEDIA_ENQUEUE_FUNCTION]
              .map((signature) => `pg_catalog.to_regprocedure('${signature}')`)
              .join(',\n            ')}
          )
          and privilege.grantee = (
            select oid from pg_catalog.pg_roles where rolname = '${RUNTIME_ROLE}'
          )
        )
    ) and exists (
      select 1
      from pg_catalog.pg_proc as routine
      join pg_catalog.pg_roles as owner on owner.oid = routine.proowner
      where routine.oid = pg_catalog.to_regprocedure('${DUPLICATE_DISPOSITION_FUNCTION}')
        and routine.prosecdef and routine.prokind = 'f'
        and routine.proconfig = array['search_path=pg_catalog, pg_temp']::text[]
        and owner.rolname = 'postgres'
        and not exists (
          select 1
          from pg_catalog.aclexplode(
            coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
          ) as privilege
          where privilege.privilege_type = 'EXECUTE'
            and privilege.grantee not in (
              routine.proowner,
              (select oid from pg_catalog.pg_roles where rolname = '${RUNTIME_ROLE}')
            )
        )
    ) and not exists (
      select 1
      from pg_catalog.pg_proc as routine
      join pg_catalog.pg_roles as owner on owner.oid = routine.proowner
      where routine.oid = pg_catalog.to_regprocedure(
        '${SCREENSHOT_REFERENCE_PROBE_FUNCTION}'
      ) and (
        not routine.prosecdef or routine.prokind <> 'f'
        or routine.proconfig <> array['search_path=pg_catalog, pg_temp']::text[]
        or owner.rolname <> 'postgres'
        or exists (
          select 1 from pg_catalog.aclexplode(
            coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
          ) as privilege
          where privilege.privilege_type = 'EXECUTE'
            and privilege.grantee not in (
              routine.proowner,
              (select oid from pg_catalog.pg_roles where rolname = '${GROUP_ROLE}')
            )
        )
      )
    ) as allowed_functions_execution_private,
    exists (
      select 1
      from pg_catalog.pg_class as relation
      join pg_catalog.pg_namespace as namespace on namespace.oid = relation.relnamespace
      where namespace.nspname = 'app'
        and relation.relname = 'telegram_private_action_nonce_reservations'
        and relation.relkind = 'r'
        and relation.relrowsecurity and relation.relforcerowsecurity
    ) and not exists (
      select 1 from pg_catalog.pg_policy as policy
      where policy.polrelid = pg_catalog.to_regclass(
        'app.telegram_private_action_nonce_reservations'
      )
    ) as nonce_table_forced_rls_no_policies,
    exists (
      select 1
      from pg_catalog.pg_default_acl as defaults
      join pg_catalog.pg_roles as owner on owner.oid = defaults.defaclrole
      where owner.rolname = 'postgres' and defaults.defaclnamespace = 0
        and defaults.defaclobjtype = 'f'
        and not exists (
          select 1 from pg_catalog.aclexplode(defaults.defaclacl) as privilege
          where privilege.grantee = 0 and privilege.privilege_type = 'EXECUTE'
        )
    ) as default_function_execution_private
`;
}

export const PLAYER_ACTION_CATALOG_PREFLIGHT_SQL = buildPlayerActionCatalogPreflightSql(false);
export const PLAYER_ACTION_CANDIDATE_CATALOG_PREFLIGHT_SQL =
  buildPlayerActionCatalogPreflightSql(true);
export const PLAYER_ACTION_CBE_BIRR_CATALOG_PREFLIGHT_SQL = buildPlayerActionCatalogPreflightSql(
  false,
  true,
);
export const PLAYER_ACTION_ALL_CANDIDATES_CATALOG_PREFLIGHT_SQL =
  buildPlayerActionCatalogPreflightSql(true, true);
export const PLAYER_ACTION_RECEIVER_SMS_CATALOG_PREFLIGHT_SQL =
  buildPlayerActionCatalogPreflightSql(false, false, true);

export interface PlayerActionCatalogDatabase {
  query(query: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

function catalogRowPassed(rows: readonly unknown[]): boolean {
  if (rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object') return false;
  const values = Object.values(rows[0] as Record<string, unknown>);
  return values.length === 12 && values.every((value) => value === true);
}

export async function playerActionCatalogPreflightPassed(
  database: PlayerActionCatalogDatabase,
  routineCandidateEnabled = false,
  allowInactiveCandidateGrant = false,
  cbeBirrCandidateEnabled = false,
  receiverSmsCandidateEnabled = false,
  allowInactiveReceiverSmsGrant = false,
  cbeBankCandidateEnabled = false,
  allowInactiveCbeBankGrant = false,
): Promise<boolean> {
  const variants = [false, true].flatMap((bank) =>
    [false, true].flatMap((sms) => [
      {
        routine: false,
        cbe: false,
        sms,
        bank,
        sql: buildPlayerActionCatalogPreflightSql(false, false, sms, bank),
      },
      {
        routine: true,
        cbe: false,
        sms,
        bank,
        sql: buildPlayerActionCatalogPreflightSql(true, false, sms, bank),
      },
      {
        routine: false,
        cbe: true,
        sms,
        bank,
        sql: buildPlayerActionCatalogPreflightSql(false, true, sms, bank),
      },
      {
        routine: true,
        cbe: true,
        sms,
        bank,
        sql: buildPlayerActionCatalogPreflightSql(true, true, sms, bank),
      },
    ]),
  );
  for (const variant of variants) {
    if (
      variant.routine !== routineCandidateEnabled &&
      (routineCandidateEnabled || !allowInactiveCandidateGrant)
    )
      continue;
    if (
      variant.cbe !== cbeBirrCandidateEnabled &&
      (cbeBirrCandidateEnabled || !allowInactiveCandidateGrant)
    )
      continue;
    if (
      variant.sms !== receiverSmsCandidateEnabled &&
      (receiverSmsCandidateEnabled || !allowInactiveReceiverSmsGrant)
    )
      continue;
    // The bank route is still off while the new API replaces its predecessor.
    // Permit either exact grant state during that handoff. The route activation
    // transaction grants both bank functions before opening customer intake.
    if (variant.bank !== cbeBankCandidateEnabled && !allowInactiveCbeBankGrant) continue;
    const result = await database.query(variant.sql, []);
    if (catalogRowPassed(result.rows)) return true;
  }
  return false;
}
