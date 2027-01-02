import { createHmac } from 'node:crypto';

import type { ApiConfig } from '@fetanagent/config/api';
import { lookupCbeBankV2Receipt, parseCbeBankV2Url } from '@fetanagent/cbe-bank-receipt';
import {
  isTelegramDepositProofToken,
  projectCustomerDepositStatus,
  type TelegramPrivateActionEnvelope,
  type TelegramPrivateActionResult,
} from '@fetanagent/contracts';
import {
  protectCbeBirrDepositReference,
  protectDepositProofReference,
  unprotectReceiverAccountReference,
} from '@fetanagent/deposit-reference-protection';
import type { DepositStatus } from '@fetanagent/domain';
import { Pool, type PoolConfig } from 'pg';

import {
  createTelegramActionSemanticHmac,
  decodeTelegramCapabilityId,
  decodePlayerRegistrationCapabilityCallback,
  derivePlayerRegistrationCapabilityPresentation,
  encodeTelegramCapabilityId,
} from './telegram-action-capability.js';
import { PostgresTelegramPrivateActionNonceStore } from './postgres-telegram-private-action-nonce-store.js';
import { playerActionCatalogPreflightPassed } from './player-action-catalog-preflight.js';
import { captureTelegramCbeBirrBoundProof } from './telegram-cbe-birr-bound-proof-intake.js';
import { issueTelegramCbeBirrDryRunInstruction } from './telegram-cbe-birr-dry-run-instruction.js';
import { captureTelegramRoutineTelebirrCandidate } from './telegram-routine-telebirr-candidate-intake.js';
import { captureTelegramReceiverSmsCandidate } from './telegram-receiver-sms-candidate-intake.js';
import { captureTelegramCbeBankCandidate } from './telegram-cbe-bank-candidate-intake.js';
import { captureTelegramOnewinPaymentCandidate } from './telegram-onewin-payment-candidate-intake.js';
import { probeReceiverSmsScreenshotReference } from './telegram-receiver-sms-screenshot-reference-probe.js';
import { captureTelegramLiveTelebirrProof } from './telegram-telebirr-live-proof-intake.js';
import { captureTelegramTelebirrShadowProof } from './telegram-telebirr-shadow-proof-intake.js';
import type { TelegramPrivateActionNonceStore } from './telegram-private-action.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HMAC_VALUE_PATTERN = /^hmac-sha256-v1:[0-9a-f]{64}$/;
const CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS = 250;

const RECORD_INBOUND_SQL = `
  select inbound_event_id, received_at, inbound_event_already_recorded
  from app.record_public_telegram_action_inbound_event(
    $1::bigint, $2::bigint, $3::bigint, $4::text, $5::text
  )
`;
const ONEWIN_CAPTURE_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.probe_telegram_deposit_platform_mode(bigint,bigint)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.select_telegram_onewin_platform_mode(uuid)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)'), 'EXECUTE'), false)
    and
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.get_telegram_onewin_menu(uuid)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.begin_telegram_onewin_user_id_capture(uuid)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.submit_telegram_onewin_user_id(uuid,text,text)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.probe_telegram_onewin_capture(bigint,bigint)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.probe_telegram_onewin_payment_session(bigint,bigint)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.describe_active_telegram_onewin_payment_session(bigint,bigint)'), 'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.probe_telegram_deposit_platform_for_update(bigint,bigint,bigint)'), 'EXECUTE'), false)
  ) as ready
`;
const ONEWIN_MENU_SQL = `
  select selection_id, user_id, available_provider_codes
  from app.get_telegram_onewin_menu($1::uuid)
`;
const DEPOSIT_PLATFORM_MODE_PROBE_SQL =
  'select app.probe_telegram_deposit_platform_mode($1::bigint,$2::bigint) as platform_code';
const ONEWIN_SELECT_PLATFORM_SQL = `
  select platform_code,already_processed
  from app.select_telegram_onewin_platform_mode($1::uuid)
`;
const KEMERBET_SELECT_PLATFORM_SQL = `
  select state,platform_code,already_processed
  from app.cancel_telegram_onewin_user_id_capture_for_kemerbet($1::uuid)
`;
const ONEWIN_BEGIN_SQL = `
  select capture_id, purpose, state, already_processed
  from app.begin_telegram_onewin_user_id_capture($1::uuid)
`;
const ONEWIN_SAVED_USER_ID_CHANGE_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.begin_telegram_onewin_saved_user_id_change(uuid)'),
    'EXECUTE'), false) as ready
`;
const ONEWIN_SAVED_USER_ID_CHANGE_BEGIN_SQL = `
  select capture_id, purpose, state, already_processed
  from app.begin_telegram_onewin_saved_user_id_change($1::uuid)
`;
const ONEWIN_SUBMIT_SQL = `
  select capture_id, purpose, state, selection_id, user_id,
         correction_intent_id, already_processed
  from app.submit_telegram_onewin_user_id($1::uuid, $2::text, $3::text)
`;
const ONEWIN_PAYMENT_SESSION_PROBE_SQL =
  'select app.probe_telegram_onewin_payment_session($1::bigint, $2::bigint) as active';
const ONEWIN_PAYMENT_SESSION_DESCRIPTOR_SQL = `
  select payment_session_id, provider_code, payment_deadline_at, status, platform_code
  from app.describe_active_telegram_onewin_payment_session($1::bigint, $2::bigint)
`;
// The signed Telegram update determines the proof's platform even if a newer update switched
// the menu while this one waited in delivery. This read does not consume the inbound event.
const ONEWIN_EVENT_PAYMENT_SESSION_DESCRIPTOR_SQL = `
  select payment_session_id, provider_code, payment_deadline_at, status,
         app.probe_telegram_deposit_platform_for_update(
           $1::bigint, $2::bigint, $3::bigint
         ) as platform_code
  from app.describe_active_telegram_onewin_payment_session($1::bigint, $2::bigint)
`;
// A disabled customer flow must still detect sessions created before the stop. An older
// database with no 1win schema has no such sessions; a present schema without its guarded
// read grant is unavailable, never evidence that KemerBet may own the payment.
const ONEWIN_INERT_SESSION_GUARD_SQL = `
  select
    pg_catalog.to_regclass('app.onewin_payment_sessions') is not null as sessions_present,
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure(
        'app.describe_active_telegram_onewin_payment_session(bigint,bigint)'
      ), 'EXECUTE'), false) as descriptor_ready,
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure(
        'app.cancel_telegram_onewin_user_id_capture_for_kemerbet(uuid)'
      ), 'EXECUTE'), false) as kemerbet_select_ready
`;
const ONEWIN_ADMISSION_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.admit_telegram_onewin_payment_method(uuid,text)'),
    'EXECUTE'), false) as ready
`;
const ONEWIN_ADMIT_PAYMENT_METHOD_SQL = `
  select admitted, reason_code, payment_session_id, selection_id, user_id,
         provider_code, receiver_account_id, receiver_account_version,
         receiver_holder_name, receiver_masked, receiver_reference_ciphertext,
         receiver_reference_fingerprint, receiver_instructions,
         minimum_amount_minor, maximum_amount_minor, payment_deadline_at,
         already_processed
  from app.admit_telegram_onewin_payment_method($1::uuid, $2::text)
`;
// A card is safe to show when its descriptor and typed proof path are usable.
// Media intake is an independent lane and must not block text or bank links.
const ONEWIN_COMBINED_ADMISSION_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.admit_telegram_onewin_combined_request(uuid)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.describe_active_telegram_onewin_combined_request(bigint,bigint)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text)'),
      'EXECUTE'), false)
  ) as ready
`;
const ONEWIN_COMBINED_DESCRIPTOR_ACCESS_SQL = `
  select
    pg_catalog.to_regprocedure('app.describe_active_telegram_onewin_combined_request(bigint,bigint)')
      is not null as installed,
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.describe_active_telegram_onewin_combined_request(bigint,bigint)'),
      'EXECUTE'), false) as ready
`;
const ONEWIN_COMBINED_PROOF_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.reserve_telegram_onewin_combined_proof_event(uuid,uuid,text,text)'),
    'EXECUTE'), false) as ready
`;
const ONEWIN_COMBINED_V2_FOLLOWUP_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.reserve_telegram_onewin_combined_v2_followup(uuid,text)'),
    'EXECUTE'), false) as ready
`;
const ONEWIN_COMBINED_REFERENCE_FOLLOWUP_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.reserve_telegram_onewin_combined_reference_followup(uuid,text,text)'),
    'EXECUTE'), false) as ready
`;
const ONEWIN_COMBINED_MEDIA_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.enqueue_telegram_onewin_combined_media(uuid,uuid,text,text,integer,text)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.get_leased_telegram_onewin_combined_media_binding(bigint,uuid)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.capture_leased_telegram_onewin_combined_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)'),
      'EXECUTE'), false)
  ) as ready
`;
const ONEWIN_COMBINED_ADMIT_SQL = `
  select admitted, reason_code, request_id, selection_id, user_id,
         provider_code, receiver_holder_name, receiver_masked,
         receiver_reference_ciphertext, receiver_reference_fingerprint,
         minimum_amount_minor, maximum_amount_minor, payment_deadline_at,
         already_processed
  from app.admit_telegram_onewin_combined_request($1::uuid)
`;
const ONEWIN_COMBINED_DESCRIPTOR_SQL = `
  select request_id, payment_deadline_at, status, platform_code
  from app.describe_active_telegram_onewin_combined_request($1::bigint,$2::bigint)
`;
const ONEWIN_COMBINED_RESERVE_PROOF_SQL = `
  select payment_session_id,provider_code,late_review_required,submission_review_required,already_bound
  from app.reserve_telegram_onewin_combined_proof_event(
    $1::uuid,$2::uuid,$3::text,$4::text
  )
`;
const ONEWIN_COMBINED_V2_FOLLOWUP_SQL = `
  select payment_session_id,provider_code,late_review_required,submission_review_required,already_bound
  from app.reserve_telegram_onewin_combined_v2_followup($1::uuid,$2::text)
`;
const ONEWIN_COMBINED_REFERENCE_FOLLOWUP_SQL = `
  select payment_session_id,provider_code,late_review_required,submission_review_required,already_bound
  from app.reserve_telegram_onewin_combined_reference_followup($1::uuid,$2::text,$3::text)
`;
const ONEWIN_COMBINED_ENQUEUE_MEDIA_SQL = `
  select accepted,newly_enqueued,media_update_id,request_id
  from app.enqueue_telegram_onewin_combined_media(
    $1::uuid,$2::uuid,$3::text,$4::text,$5::integer,$6::text
  )
`;
const ONEWIN_COMBINED_LEASED_MEDIA_BINDING_SQL = `
  select origin_inbound_event_id,request_id
  from app.get_leased_telegram_onewin_combined_media_binding($1::bigint,$2::uuid)
`;
const ONEWIN_PROOF_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.bind_telegram_onewin_proof_event(uuid,uuid,text,text)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.capture_telegram_onewin_payment_candidate(uuid,uuid,text,text,text,text,smallint,smallint,text,text,text)'),
      'EXECUTE'), false)
  ) as ready
`;
const ONEWIN_BIND_PROOF_EVENT_SQL = `
  select payment_session_id, provider_code, late_review_required,
         submission_review_required, already_bound
  from app.bind_telegram_onewin_proof_event($1::uuid,$2::uuid,$3::text,$4::text)
`;
const ONEWIN_MEDIA_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.enqueue_telegram_onewin_deposit_media(uuid,uuid,text,text,text,integer,text)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.get_leased_telegram_onewin_media_binding(bigint,uuid)'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.claim_telegram_onewin_deposit_media()'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.capture_leased_telegram_onewin_media_candidate(bigint,uuid,text,text,text,text,smallint,smallint,text,text,text)'),
      'EXECUTE'), false)
  ) as ready
`;
const ONEWIN_ENQUEUE_MEDIA_SQL = `
  select accepted, newly_enqueued, media_update_id, payment_session_id
  from app.enqueue_telegram_onewin_deposit_media(
    $1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::integer,$7::text
  )
`;
const ONEWIN_LEASED_MEDIA_BINDING_SQL = `
  select origin_inbound_event_id,payment_session_id,provider_code
  from app.get_leased_telegram_onewin_media_binding($1::bigint,$2::uuid)
`;
const ISSUE_CAPABILITY_SQL = `
  select result_capability_id, capability_expires_at,
         expected_conversation_version, origin_inbound_event_already_consumed
  from app.issue_telegram_player_registration_capability(
    $1::uuid, $2::uuid, $3::text, $4::text
  )
`;
const START_ACTION_SQL = `
  select result_outcome, result_reason_code, player_registration_action_id,
         player_id_deadline_at, conversation_version, origin_inbound_event_already_consumed
  from app.start_telegram_player_registration_action($1::uuid, $2::uuid, $3::text, $4::text)
`;
const SUBMIT_INPUT_SQL = `
  select result_outcome, result_reason_code, player_registration_request_id,
         request_status, existing_request_reused, conversation_version,
         origin_inbound_event_already_consumed
  from app.submit_telegram_player_registration_input($1::uuid, $2::text, $3::text)
`;
const PREPARE_TELEBIRR_DESTINATION_SQL = `
  select provider_code, receiver_revision_id, receiver_account_holder_name,
         receiver_account_reference_ciphertext, receiver_account_reference_fingerprint,
         receiver_account_masked, payments_enabled, request_replayed,
         (not payments_enabled
           and receiver_account_reference_ciphertext is not null
           and receiver_account_reference_fingerprint is not null) as receiver_review_enabled
  from app.prepare_telegram_telebirr_destination($1::uuid, $2::text, $3::text)
`;
const EXPIRE_ACTION_SQL = `
  select player_registration_action_id, action_status, conversation_version,
         origin_inbound_event_already_consumed
  from app.expire_telegram_player_registration_action($1::uuid, $2::text)
`;
const OPEN_DRY_RUN_DEPOSIT_SQL = `
  select deposit_intent_id, provider_code, receiver_account_holder_name,
         receiver_account_masked, receiver_customer_instruction, expected_amount_minor,
         currency_code, payment_deadline_at, deposit_status,
         origin_inbound_event_already_consumed
  from app.open_telegram_dry_run_deposit_intent($1::uuid, $2::text, $3::bigint, $4::text)
`;
const CAPTURE_DRY_RUN_REFERENCE_SQL = `
  select deposit_submission_id, result_deposit_intent_id, submission_status, submitted_at,
         origin_inbound_event_already_consumed
  from app.capture_telegram_dry_run_deposit_reference(
    $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::smallint, $7::text
  )
`;
const CAPTURE_DRY_RUN_PROOF_SQL = `
  select deposit_proof_request_id, provider_code, proof_status, submitted_at, request_replayed
  from app.capture_telegram_dry_run_deposit_proof(
    $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
    $7::smallint, $8::smallint, $9::text
  )
`;
const GET_CUSTOMER_DEPOSIT_SQL = `
  select deposit_intent_id, expected_amount_minor, currency_code, deposit_status,
         created_at, updated_at
  from app.get_telegram_customer_deposit($1::uuid, $2::uuid)
`;
const GET_CUSTOMER_DEPOSIT_PROOF_SQL = `
  select deposit_proof_request_id, provider_code, proof_status, submitted_at
  from app.get_telegram_customer_deposit_proof($1::uuid, $2::uuid)
`;
const PREPARE_LIVE_TELEBIRR_DESTINATION_SQL = `
  select provider_code, receiver_revision_id, receiver_account_holder_name,
         receiver_account_reference_ciphertext, receiver_account_reference_fingerprint,
         receiver_account_masked, payments_enabled, request_replayed
  from app.prepare_telegram_live_telebirr_destination($1::uuid, $2::text, $3::text)
`;
const PREPARE_LIVE_CBE_SMS_DESTINATION_SQL = `
  select provider_code, receiver_revision_id, receiver_account_holder_name,
         receiver_account_reference_ciphertext, receiver_account_reference_fingerprint,
         receiver_account_masked, payments_enabled
  from app.prepare_telegram_live_cbe_sms_destination($1::uuid, $2::text)
`;
const PREPARE_CBE_BANK_DESTINATION_SQL = `
  select provider_code, receiver_revision_id, receiver_account_holder_name,
         receiver_account_reference_ciphertext, receiver_account_reference_fingerprint,
         receiver_account_masked, payments_enabled
  from app.prepare_telegram_cbe_bank_destination($1::uuid, $2::text)
`;
const GET_SAVED_PLAYER_SELECTION_SQL = `
  select selected_player_id
  from app.get_telegram_saved_player_selection($1::uuid)
`;
const OWNER_PAYMENT_METHOD_PREFLIGHT_SQL = `
  select app.telegram_payment_method_owner_enabled($1::text) as owner_enabled
`;
const CBE_BANK_V2_INTAKE_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.capture_telegram_cbe_bank_v2_candidate(uuid,text,text,text,text,smallint,smallint,text,text,text)'),
    'EXECUTE'),false) as ready,
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.capture_telegram_cbe_bank_v2_candidate_with_followup(uuid,text,text,text,text,smallint,smallint,text,text,text)'),
      'EXECUTE'),false) as followup_ready
`;
const CBE_BANK_EXPLICIT_RETRY_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.capture_telegram_cbe_bank_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text)'),
    'EXECUTE'),false) as ft_ready,
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.capture_telegram_cbe_bank_v2_candidate_with_explicit_retry(uuid,text,text,text,text,smallint,smallint,text,text,text)'),
      'EXECUTE'),false) as v2_ready
`;
const CBE_BANK_V2_UNAVAILABLE_SESSION_READY_SQL = `
  select coalesce(pg_catalog.has_function_privilege(current_user,
    pg_catalog.to_regprocedure('app.record_telegram_cbe_bank_v2_unavailable_session(uuid,text,text,text)'),
    'EXECUTE'),false) as session_ready
`;
const RECORD_CBE_BANK_V2_UNAVAILABLE_SESSION_SQL = `
  select recorded, support_required from app.record_telegram_cbe_bank_v2_unavailable_session(
    $1::uuid,$2::text,$3::text,$4::text
  )
`;
const SAVE_PLAYER_SELECTION_SQL = `
  select selected_player_id, request_replayed
  from app.save_telegram_player_selection($1::uuid, $2::text)
`;
const CAPTURE_REFERRAL_SQL = 'select app.capture_telegram_referral($1::uuid,$2::text) as accepted';
const REFERRAL_SNAPSHOT_SQL = 'select app.get_telegram_referral_snapshot($1::uuid) as result';
const REFERRAL_PREVIEW_SQL = 'select app.preview_telegram_referral_payout($1::uuid) as result';
const REFERRAL_REQUEST_SQL =
  'select app.request_telegram_referral_payout($1::uuid,$2::text) as result';
const REQUEST_PLAYER_VALIDATION_SQL = `
  select request_id, request_replayed
  from app.request_telegram_player_validation($1::uuid, $2::text)
`;
const GET_CUSTOMER_LIVE_TELEBIRR_PROOF_SQL = `
  select live_proof_id, provider_code, deposit_status, amount_minor, currency_code, submitted_at
  from app.get_telegram_customer_live_telebirr_proof($1::uuid, $2::uuid)
`;
const CLAIM_TELEGRAM_DEPOSIT_OUTCOME_SQL = `
  select notification_id, notification_lease_token, notification_private_chat_id,
         notification_outcome_code, notification_amount_minor, notification_reference_masked
  from app.claim_telegram_deposit_outcome_notification()
`;
const COMPLETE_TELEGRAM_DEPOSIT_OUTCOME_SQL = `
  select app.complete_telegram_deposit_outcome_notification(
    $1::uuid, $2::uuid, $3::text, $4::bigint
  ) as accepted
`;
const ONEWIN_OUTCOME_READY_SQL = `
  select (
    coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.claim_telegram_onewin_outcome()'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.claim_telegram_onewin_sms_source_unavailable()'),
      'EXECUTE'), false)
    and coalesce(pg_catalog.has_function_privilege(current_user,
      pg_catalog.to_regprocedure('app.complete_telegram_onewin_outcome(uuid,uuid,text,bigint)'),
      'EXECUTE'), false)
  ) as ready
`;
const CLAIM_TELEGRAM_ONEWIN_OUTCOME_SQL = `
  select notification_id,lease_token,private_chat_id,platform_code,
         outcome_code,amount_minor,show_support_button
  from app.claim_telegram_onewin_outcome()
`;
const CLAIM_TELEGRAM_ONEWIN_SMS_SOURCE_UNAVAILABLE_SQL = `
  select notification_id,lease_token,private_chat_id,platform_code,
         outcome_code,amount_minor,show_support_button
  from app.claim_telegram_onewin_sms_source_unavailable()
`;
const COMPLETE_TELEGRAM_ONEWIN_OUTCOME_SQL = `
  select app.complete_telegram_onewin_outcome(
    $1::uuid,$2::uuid,$3::text,$4::bigint
  ) as accepted
`;
const CLAIM_PLAYER_VALIDATION_OUTCOME_SQL = `
  select notification_id, notification_lease_token,
         notification_private_chat_id, notification_outcome_code
  from app.claim_telegram_player_validation_notification()
`;
const COMPLETE_PLAYER_VALIDATION_OUTCOME_SQL = `
  select app.complete_telegram_player_validation_notification(
    $1::uuid, $2::uuid, $3::text, $4::bigint
  ) as accepted
`;
const CLAIM_REFERRAL_NOTIFICATION_SQL = `
  select notification_id, notification_lease_token, notification_private_chat_id,
         notification_outcome_code, notification_amount_minor,
         notification_available_minor, notification_can_request_credit
  from app.claim_telegram_referral_notification()
`;
const COMPLETE_REFERRAL_NOTIFICATION_SQL = `
  select app.complete_telegram_referral_notification(
    $1::uuid, $2::uuid, $3::text, $4::bigint
  ) as accepted
`;
const RECORD_TELEGRAM_DEPOSIT_TEMPORARY_SQL = `
  select app.record_telegram_deposit_temporary_message(
    $1::bigint, $2::bigint, $3::bigint
  ) as accepted
`;
const CANCEL_TELEGRAM_DEPOSIT_TEMPORARY_SQL = `
  select app.cancel_telegram_deposit_temporary_message(
    $1::bigint, $2::bigint, $3::bigint
  ) as accepted
`;
const CLAIM_TELEGRAM_DEPOSIT_TEMPORARY_CLEANUP_SQL = `
  select cleanup_update_id, cleanup_lease_token,
         cleanup_private_chat_id, cleanup_message_id
  from app.claim_telegram_deposit_temporary_deletion()
`;
const COMPLETE_TELEGRAM_DEPOSIT_TEMPORARY_CLEANUP_SQL = `
  select app.complete_telegram_deposit_temporary_deletion(
    $1::bigint, $2::uuid, $3::text
  ) as accepted
`;
const ENQUEUE_TELEGRAM_MEDIA_SQL = `
  select accepted, newly_enqueued from app.enqueue_telegram_kemerbet_deposit_media(
    $1::bigint, $2::bigint, $3::text, $4::text, $5::integer, $6::text, $7::text
  )
`;
const CLAIM_TELEGRAM_MEDIA_SQL = `
  select media_update_id, media_lease_token, media_private_chat_id, media_file_id,
         media_file_kind, media_file_size, media_caption, media_selected_player_id
  from app.claim_telegram_deposit_media()
`;
const CLAIM_TELEGRAM_ONEWIN_MEDIA_SQL = `
  select media_update_id, media_lease_token, media_private_chat_id, media_file_id,
         media_file_kind, media_file_size, media_caption, media_selected_player_id
  from app.claim_telegram_onewin_deposit_media()
`;
const COMPLETE_TELEGRAM_MEDIA_SQL = `
  select app.complete_telegram_deposit_media($1::bigint, $2::uuid, $3::text) as accepted
`;
const RECORD_PAYMENT_INSTRUCTION_SQL = `
  select app.record_telegram_payment_instruction_message(
    $1::bigint, $2::bigint, $3::bigint
  ) as accepted
`;
const CLAIM_PAYMENT_INSTRUCTION_EXPIRY_SQL = `
  select instruction_event_id, instruction_lease_token,
         instruction_private_chat_id, instruction_message_id,
         instruction_suppress_menu
  from app.claim_telegram_payment_instruction_expiry()
`;
const COMPLETE_PAYMENT_INSTRUCTION_EXPIRY_SQL = `
  select app.complete_telegram_payment_instruction_expiry(
    $1::uuid, $2::uuid, $3::text
  ) as accepted
`;

const DEPOSIT_STATUSES = new Set<DepositStatus>([
  'intake_received',
  'verification_pending',
  'verification_review',
  'verified',
  'execution_pending',
  'execution_in_progress',
  'execution_review',
  'execution_reconciliation',
  'executed',
  'rejected',
  'expired',
  'cancelled',
  'execution_uncertain',
]);

type EnabledPlayerActionConfig = ApiConfig & {
  readonly telegramActionCapability: Extract<
    ApiConfig['telegramActionCapability'],
    { readonly enabled: true }
  >;
  readonly telegramActionChannel: Extract<
    ApiConfig['telegramActionChannel'],
    { readonly enabled: true }
  >;
  readonly telegramPlayerActionRuntime: Extract<
    ApiConfig['telegramPlayerActionRuntime'],
    { readonly enabled: true }
  >;
};

export interface TelegramPlayerActionDatabase {
  query(query: string, values: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
  end(): Promise<void>;
}

export interface PostgresTelegramPlayerActionRuntime {
  readonly nonceStore: TelegramPrivateActionNonceStore;
  handle(
    action: TelegramPrivateActionEnvelope,
    rawBody: Buffer,
  ): Promise<TelegramPrivateActionResult>;
  ready(): Promise<boolean>;
  close(): Promise<void>;
}

export class TelegramPlayerActionRuntimeUnavailableError extends Error {
  constructor() {
    super('The Telegram Player-ID action runtime is unavailable.');
    this.name = 'TelegramPlayerActionRuntimeUnavailableError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneRow(rows: readonly unknown[]): Record<string, unknown> {
  if (rows.length !== 1 || !isRecord(rows[0])) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return rows[0];
}

async function ownerPaymentMethodEnabled(
  database: TelegramPlayerActionDatabase,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
): Promise<boolean> {
  let rows: readonly unknown[];
  try {
    rows = (await database.query(OWNER_PAYMENT_METHOD_PREFLIGHT_SQL, [providerCode])).rows;
  } catch (error) {
    // The private function's grant is intentionally absent while the old API
    // drains during a release. No new proof may enter in that interval.
    if (
      isRecord(error) &&
      error.code === '42501' &&
      typeof error.message === 'string' &&
      error.message.includes('permission denied for function telegram_payment_method_owner_enabled')
    )
      return false;
    throw error;
  }
  const row = oneRow(rows);
  if (Object.keys(row).length !== 1 || typeof row.owner_enabled !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.owner_enabled;
}

function isPgRejection(error: unknown): boolean {
  return isRecord(error) && error.code === 'P0001';
}

function isOwnerDepositOffRejection(error: unknown): boolean {
  return (
    isRecord(error) &&
    error.code === 'P0001' &&
    (error.message === 'Deposits are paused by the Owner.' ||
      error.message === 'This payment method is paused by the Owner.')
  );
}

function isOnewinBoundMethodConflict(error: unknown): boolean {
  return (
    isPgRejection(error) &&
    isRecord(error) &&
    error.message === 'This 1win request is already bound to another payment method.'
  );
}

function isRolledBackPgContention(error: unknown): boolean {
  // PostgreSQL returned a transaction-aborting error, so the session RPC did
  // not commit a support notice. A transport error has an uncertain outcome.
  return (
    isRecord(error) && (error.code === '55P03' || error.code === '40P01' || error.code === '40001')
  );
}

function shouldQueueSignedPlayerFind(error: unknown): boolean {
  return (
    isPgRejection(error) &&
    isRecord(error) &&
    typeof error.message === 'string' &&
    [
      'The dry-run deposit proof destination is unavailable.',
      'The dry-run deposit proof destination is not currently eligible.',
      'The Player ID is not currently eligible.',
      'The Player ID has no reusable signed verification.',
      'The Telegram event already has another action.',
    ].includes(error.message)
  );
}

function payloadHmac(secret: string, rawBody: Buffer): string {
  return `hmac-sha256-v1:${createHmac('sha256', Buffer.from(secret, 'hex'))
    .update('fetanagent:telegram:private-action:payload:v1\n', 'utf8')
    .update(rawBody)
    .digest('hex')}`;
}

function amountEtbToMinor(value: string): string | undefined {
  const match = /^([1-9][0-9]{0,7})(?:\.([0-9]{1,2}))?$/u.exec(value);
  if (!match) return undefined;
  const major = match[1];
  if (!major) return undefined;
  const minor = `${match[2] ?? ''}00`.slice(0, 2);
  const amountMinor = BigInt(major) * 100n + BigInt(minor);
  if (amountMinor < 2_500n || amountMinor > 2_500_000n) return undefined;
  return amountMinor.toString();
}

async function handleDepositOutcomeClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const rows = (await database.query(CLAIM_TELEGRAM_DEPOSIT_OUTCOME_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'deposit_outcome_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 6 ||
    typeof row.notification_id !== 'string' ||
    !UUID_PATTERN.test(row.notification_id) ||
    typeof row.notification_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.notification_lease_token) ||
    typeof row.notification_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.notification_private_chat_id) ||
    BigInt(row.notification_private_chat_id) > 9007199254740991n ||
    ![
      'checking',
      'verified_waiting',
      'credited',
      'rejected',
      'wrong_receiver',
      'invalid_reference',
      'unrelated_receipt',
      'held_review',
      'older_pending',
      'old_rejected',
      'manual_review',
      'not_credited',
      'not_verified',
      'already_used',
      'cbe_bank_pdf_alternate',
      'cbe_bank_v2_alternate',
      'cbe_bank_support_unavailable',
      'review_needed',
      'review_correction',
    ].includes(row.notification_outcome_code as string) ||
    !(
      row.notification_amount_minor === null ||
      (typeof row.notification_amount_minor === 'string' &&
        /^[1-9][0-9]*$/u.test(row.notification_amount_minor))
    ) ||
    (row.notification_outcome_code === 'credited') !== (row.notification_amount_minor !== null) ||
    typeof row.notification_reference_masked !== 'string' ||
    !/^\*{3}[A-Z0-9]{4}$/u.test(row.notification_reference_masked)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'deposit_outcome_delivery',
    notificationId: row.notification_id,
    leaseToken: row.notification_lease_token,
    privateChatId: row.notification_private_chat_id,
    outcomeCode: row.notification_outcome_code as
      | 'checking'
      | 'verified_waiting'
      | 'credited'
      | 'rejected'
      | 'wrong_receiver'
      | 'invalid_reference'
      | 'unrelated_receipt'
      | 'held_review'
      | 'older_pending'
      | 'old_rejected'
      | 'manual_review'
      | 'not_credited'
      | 'not_verified'
      | 'already_used'
      | 'cbe_bank_pdf_alternate'
      | 'cbe_bank_v2_alternate'
      | 'cbe_bank_support_unavailable'
      | 'review_needed'
      | 'review_correction',
    amountMinor: row.notification_amount_minor as string | null,
    referenceMasked: row.notification_reference_masked,
  };
}

async function handleDepositOutcomeComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_outcome_complete' }>,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_TELEGRAM_DEPOSIT_OUTCOME_SQL, [
        action.notificationId,
        action.leaseToken,
        action.deliveryResult,
        action.telegramMessageId,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'deposit_outcome_completed', accepted: row.accepted };
}

async function onewinOutcomeReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_OUTCOME_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function handleOnewinOutcomeClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  let rows = (await database.query(CLAIM_TELEGRAM_ONEWIN_OUTCOME_SQL, [])).rows;
  if (rows.length === 0)
    rows = (await database.query(CLAIM_TELEGRAM_ONEWIN_SMS_SOURCE_UNAVAILABLE_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'onewin_outcome_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 7 ||
    typeof row.notification_id !== 'string' ||
    !UUID_PATTERN.test(row.notification_id) ||
    typeof row.lease_token !== 'string' ||
    !UUID_PATTERN.test(row.lease_token) ||
    typeof row.private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.private_chat_id) ||
    BigInt(row.private_chat_id) > 9007199254740991n ||
    row.platform_code !== 'onewin' ||
    (row.outcome_code !== 'source_unavailable' &&
      row.outcome_code !== 'sms_source_unavailable' &&
      row.outcome_code !== 'bank_settlement_unavailable' &&
      row.outcome_code !== 'duplicate_payment' &&
      row.outcome_code !== 'review_needed' &&
      row.outcome_code !== 'correction_needed' &&
      row.outcome_code !== 'rejected' &&
      row.outcome_code !== 'credited') ||
    !(
      row.amount_minor === null ||
      (typeof row.amount_minor === 'string' && /^[1-9][0-9]*$/u.test(row.amount_minor))
    ) ||
    (row.outcome_code === 'credited') !== (row.amount_minor !== null) ||
    typeof row.show_support_button !== 'boolean' ||
    row.show_support_button !== (row.outcome_code !== 'credited')
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'onewin_outcome_delivery',
    notificationId: row.notification_id,
    leaseToken: row.lease_token,
    privateChatId: row.private_chat_id,
    platformCode: 'onewin',
    outcomeCode: row.outcome_code,
    amountMinor: row.amount_minor as string | null,
    showSupportButton: row.show_support_button,
  };
}

async function handleOnewinOutcomeComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'onewin_outcome_complete' }>,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_TELEGRAM_ONEWIN_OUTCOME_SQL, [
        action.notificationId,
        action.leaseToken,
        action.deliveryResult,
        action.telegramMessageId,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { version: 1, outcome: 'onewin_outcome_completed', accepted: row.accepted };
}

async function handlePlayerValidationOutcomeClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const rows = (await database.query(CLAIM_PLAYER_VALIDATION_OUTCOME_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'player_validation_outcome_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 4 ||
    typeof row.notification_id !== 'string' ||
    !UUID_PATTERN.test(row.notification_id) ||
    typeof row.notification_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.notification_lease_token) ||
    typeof row.notification_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.notification_private_chat_id) ||
    BigInt(row.notification_private_chat_id) > 9007199254740991n ||
    (row.notification_outcome_code !== 'selected' &&
      row.notification_outcome_code !== 'review_required')
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome: 'player_validation_outcome_delivery',
    notificationId: row.notification_id,
    leaseToken: row.notification_lease_token,
    privateChatId: row.notification_private_chat_id,
    outcomeCode: row.notification_outcome_code,
  };
}

async function handlePlayerValidationOutcomeComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'player_validation_outcome_complete' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_PLAYER_VALIDATION_OUTCOME_SQL, [
        action.notificationId,
        action.leaseToken,
        action.deliveryResult,
        action.telegramMessageId,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'player_validation_outcome_completed', accepted: row.accepted };
}

async function handleReferralNotificationClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const rows = (await database.query(CLAIM_REFERRAL_NOTIFICATION_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'referral_notification_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 7 ||
    typeof row.notification_id !== 'string' ||
    !UUID_PATTERN.test(row.notification_id) ||
    typeof row.notification_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.notification_lease_token) ||
    typeof row.notification_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.notification_private_chat_id) ||
    BigInt(row.notification_private_chat_id) > 9007199254740991n ||
    !['earned', 'credited', 'declined'].includes(String(row.notification_outcome_code)) ||
    typeof row.notification_amount_minor !== 'string' ||
    !/^[1-9][0-9]{0,14}$/u.test(row.notification_amount_minor) ||
    typeof row.notification_available_minor !== 'string' ||
    !/^(0|[1-9][0-9]{0,14})$/u.test(row.notification_available_minor) ||
    typeof row.notification_can_request_credit !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'referral_notification_delivery',
    notificationId: row.notification_id,
    leaseToken: row.notification_lease_token,
    privateChatId: row.notification_private_chat_id,
    outcomeCode: row.notification_outcome_code as 'earned' | 'credited' | 'declined',
    amountMinor: row.notification_amount_minor,
    availableMinor: row.notification_available_minor,
    canRequestCredit: row.notification_can_request_credit,
  };
}

async function handleReferralNotificationComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'referral_notification_complete' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_REFERRAL_NOTIFICATION_SQL, [
        action.notificationId,
        action.leaseToken,
        action.deliveryResult,
        action.telegramMessageId,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { version: 1, outcome: 'referral_notification_completed', accepted: row.accepted };
}

async function handleDepositTemporaryRecord(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'deposit_temporary_record' | 'deposit_temporary_cancel' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(
        action.kind === 'deposit_temporary_record'
          ? RECORD_TELEGRAM_DEPOSIT_TEMPORARY_SQL
          : CANCEL_TELEGRAM_DEPOSIT_TEMPORARY_SQL,
        [action.updateId, action.privateChatId, action.telegramMessageId],
      )
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome:
      action.kind === 'deposit_temporary_record'
        ? 'deposit_temporary_recorded'
        : 'deposit_temporary_cancelled',
    accepted: row.accepted,
  };
}

async function handleDepositMediaEnqueue(
  database: TelegramPlayerActionDatabase,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_media_enqueue' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (!config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled)
    return { version: 1, outcome: 'deposit_media_enqueued', accepted: false, newlyEnqueued: false };
  const row = oneRow(
    (
      await database.query(ENQUEUE_TELEGRAM_MEDIA_SQL, [
        action.updateId,
        action.privateChatId,
        action.fileId,
        action.fileKind,
        action.fileSize,
        action.caption,
        action.promptPlayerId,
      ])
    ).rows,
  );
  if (
    Object.keys(row).length !== 2 ||
    typeof row.accepted !== 'boolean' ||
    typeof row.newly_enqueued !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'deposit_media_enqueued',
    accepted: row.accepted,
    newlyEnqueued: row.newly_enqueued,
  };
}

async function handleOnewinMediaEnqueue(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'onewin_media_enqueue' }>,
): Promise<TelegramPrivateActionResult> {
  const paymentSessionId = decodeTelegramCapabilityId(action.sessionToken);
  if (!paymentSessionId) throw new TelegramPlayerActionRuntimeUnavailableError();
  const row = oneRow(
    (
      await database.query(ONEWIN_ENQUEUE_MEDIA_SQL, [
        originInboundEventId,
        paymentSessionId,
        action.providerCode,
        action.fileId,
        action.fileKind,
        action.fileSize,
        action.caption,
      ])
    ).rows,
  );
  if (
    Object.keys(row).length !== 4 ||
    row.accepted !== true ||
    typeof row.newly_enqueued !== 'boolean' ||
    row.media_update_id !== action.updateId ||
    row.payment_session_id !== paymentSessionId
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'onewin_media_enqueued',
    accepted: true,
    newlyEnqueued: row.newly_enqueued,
  };
}

async function handleOnewinCombinedMediaEnqueue(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'onewin_combined_media_enqueue' }
  >,
): Promise<TelegramPrivateActionResult> {
  const requestId = decodeTelegramCapabilityId(action.requestToken);
  if (!requestId) throw new TelegramPlayerActionRuntimeUnavailableError();
  const row = oneRow(
    (
      await database.query(ONEWIN_COMBINED_ENQUEUE_MEDIA_SQL, [
        originInboundEventId,
        requestId,
        action.fileId,
        action.fileKind,
        action.fileSize,
        action.caption,
      ])
    ).rows,
  );
  if (
    Object.keys(row).length !== 4 ||
    row.accepted !== true ||
    typeof row.newly_enqueued !== 'boolean' ||
    row.media_update_id !== action.updateId ||
    typeof row.request_id !== 'string' ||
    !UUID_PATTERN.test(row.request_id)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'onewin_combined_media_enqueued',
    accepted: true,
    newlyEnqueued: row.newly_enqueued,
  };
}

async function handleDepositMediaClaim(
  database: TelegramPlayerActionDatabase,
  claimSql = CLAIM_TELEGRAM_MEDIA_SQL,
): Promise<
  Extract<TelegramPrivateActionResult, { outcome: 'deposit_media_none' | 'deposit_media_delivery' }>
> {
  const rows = (await database.query(claimSql, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'deposit_media_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 8 ||
    typeof row.media_update_id !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,15})$/u.test(row.media_update_id) ||
    BigInt(row.media_update_id) > 9007199254740991n ||
    typeof row.media_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.media_lease_token) ||
    typeof row.media_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.media_private_chat_id) ||
    BigInt(row.media_private_chat_id) > 9007199254740991n ||
    typeof row.media_file_id !== 'string' ||
    !/^[^\s\u0000-\u001F\u007F]{1,256}$/u.test(row.media_file_id) ||
    !['photo', 'image', 'pdf'].includes(String(row.media_file_kind)) ||
    !(
      row.media_file_size === null ||
      (typeof row.media_file_size === 'number' &&
        Number.isSafeInteger(row.media_file_size) &&
        row.media_file_size >= 0 &&
        row.media_file_size <= 5 * 1024 * 1024)
    ) ||
    !(
      row.media_caption === null ||
      (typeof row.media_caption === 'string' && Array.from(row.media_caption).length <= 1024)
    ) ||
    !(
      row.media_selected_player_id === null ||
      (typeof row.media_selected_player_id === 'string' &&
        row.media_selected_player_id.length > 0 &&
        Array.from(row.media_selected_player_id).length <= 64 &&
        !/\s/u.test(row.media_selected_player_id))
    )
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'deposit_media_delivery',
    updateId: row.media_update_id,
    leaseToken: row.media_lease_token,
    privateChatId: row.media_private_chat_id,
    fileId: row.media_file_id,
    fileKind: row.media_file_kind as 'photo' | 'image' | 'pdf',
    fileSize: row.media_file_size as number | null,
    caption: row.media_caption as string | null,
    selectedPlayerId: row.media_selected_player_id as string | null,
  };
}

async function handleOnewinMediaClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const claim = await handleDepositMediaClaim(database, CLAIM_TELEGRAM_ONEWIN_MEDIA_SQL);
  if (claim.outcome === 'deposit_media_none') return { version: 1, outcome: 'onewin_media_none' };
  if (claim.selectedPlayerId !== null) throw new TelegramPlayerActionRuntimeUnavailableError();
  const binding = await getLeasedOnewinMediaBinding(database, claim.updateId, claim.leaseToken);
  if (!binding) {
    const combined = await getLeasedOnewinCombinedMediaBinding(
      database,
      claim.updateId,
      claim.leaseToken,
    );
    if (!combined) throw new TelegramPlayerActionRuntimeUnavailableError();
    return {
      version: 1,
      outcome: 'onewin_combined_media_delivery',
      updateId: claim.updateId,
      leaseToken: claim.leaseToken,
      privateChatId: claim.privateChatId,
      fileId: claim.fileId,
      fileKind: claim.fileKind,
      fileSize: claim.fileSize,
      caption: claim.caption,
      requestToken: encodeTelegramCapabilityId(combined.requestId),
    };
  }
  return {
    version: 1,
    outcome: 'onewin_media_delivery',
    updateId: claim.updateId,
    leaseToken: claim.leaseToken,
    privateChatId: claim.privateChatId,
    fileId: claim.fileId,
    fileKind: claim.fileKind,
    fileSize: claim.fileSize,
    caption: claim.caption,
    providerCode: binding.providerCode,
    sessionToken: encodeTelegramCapabilityId(binding.paymentSessionId),
  };
}

async function handleDepositMediaComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_media_complete' }>,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_TELEGRAM_MEDIA_SQL, [
        action.updateId,
        action.leaseToken,
        action.processingResult,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { version: 1, outcome: 'deposit_media_completed', accepted: row.accepted };
}

async function handleDepositTemporaryCleanupClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const rows = (await database.query(CLAIM_TELEGRAM_DEPOSIT_TEMPORARY_CLEANUP_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'deposit_temporary_cleanup_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 4 ||
    typeof row.cleanup_update_id !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,15})$/u.test(row.cleanup_update_id) ||
    BigInt(row.cleanup_update_id) > 9007199254740991n ||
    typeof row.cleanup_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.cleanup_lease_token) ||
    typeof row.cleanup_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.cleanup_private_chat_id) ||
    BigInt(row.cleanup_private_chat_id) > 9007199254740991n ||
    typeof row.cleanup_message_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.cleanup_message_id) ||
    BigInt(row.cleanup_message_id) > 9007199254740991n
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome: 'deposit_temporary_cleanup_delivery',
    updateId: row.cleanup_update_id,
    leaseToken: row.cleanup_lease_token,
    privateChatId: row.cleanup_private_chat_id,
    telegramMessageId: Number(row.cleanup_message_id),
  };
}

async function handleDepositTemporaryCleanupComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'deposit_temporary_cleanup_complete' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_TELEGRAM_DEPOSIT_TEMPORARY_CLEANUP_SQL, [
        action.updateId,
        action.leaseToken,
        action.deletionResult,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'deposit_temporary_cleanup_completed', accepted: row.accepted };
}

async function handlePaymentInstructionRecord(
  database: TelegramPlayerActionDatabase,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'payment_instruction_record' }>,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(RECORD_PAYMENT_INSTRUCTION_SQL, [
        action.updateId,
        action.privateChatId,
        action.telegramMessageId,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'payment_instruction_recorded', accepted: row.accepted };
}

async function handlePaymentInstructionExpiryClaim(
  database: TelegramPlayerActionDatabase,
): Promise<TelegramPrivateActionResult> {
  const rows = (await database.query(CLAIM_PAYMENT_INSTRUCTION_EXPIRY_SQL, [])).rows;
  if (rows.length === 0) return { version: 1, outcome: 'payment_instruction_expiry_none' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 5 ||
    typeof row.instruction_event_id !== 'string' ||
    !UUID_PATTERN.test(row.instruction_event_id) ||
    typeof row.instruction_lease_token !== 'string' ||
    !UUID_PATTERN.test(row.instruction_lease_token) ||
    typeof row.instruction_private_chat_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.instruction_private_chat_id) ||
    BigInt(row.instruction_private_chat_id) > 9007199254740991n ||
    typeof row.instruction_message_id !== 'string' ||
    !/^[1-9][0-9]{0,15}$/u.test(row.instruction_message_id) ||
    BigInt(row.instruction_message_id) > 9007199254740991n ||
    typeof row.instruction_suppress_menu !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome: 'payment_instruction_expiry_delivery',
    instructionEventId: row.instruction_event_id,
    leaseToken: row.instruction_lease_token,
    privateChatId: row.instruction_private_chat_id,
    telegramMessageId: Number(row.instruction_message_id),
    suppressMenu: row.instruction_suppress_menu,
  };
}

async function handlePaymentInstructionExpiryComplete(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'payment_instruction_expiry_complete' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(COMPLETE_PAYMENT_INSTRUCTION_EXPIRY_SQL, [
        action.instructionEventId,
        action.leaseToken,
        action.expiryResult,
      ])
    ).rows,
  );
  if (Object.keys(row).length !== 1 || typeof row.accepted !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'payment_instruction_expiry_completed', accepted: row.accepted };
}

async function recordInbound(
  database: TelegramPlayerActionDatabase,
  action: Exclude<
    TelegramPrivateActionEnvelope,
    {
      readonly kind:
        | 'deposit_outcome_claim'
        | 'onewin_outcome_claim'
        | 'receiver_sms_screenshot_reference_probe'
        | 'deposit_outcome_complete'
        | 'onewin_outcome_complete'
        | 'player_validation_outcome_claim'
        | 'player_validation_outcome_complete'
        | 'referral_notification_claim'
        | 'referral_notification_complete'
        | 'deposit_temporary_record'
        | 'deposit_temporary_cancel'
        | 'deposit_temporary_cleanup_claim'
        | 'deposit_temporary_cleanup_complete'
        | 'deposit_media_enqueue'
        | 'onewin_media_binding_lookup'
        | 'onewin_media_reference_candidate'
        | 'onewin_media_cbe_bank_v2_candidate'
        | 'onewin_combined_media_reference_candidate'
        | 'onewin_combined_media_cbe_bank_v2_candidate'
        | 'onewin_media_claim'
        | 'deposit_media_claim'
        | 'deposit_media_complete'
        | 'payment_instruction_record'
        | 'payment_instruction_expiry_claim'
        | 'payment_instruction_expiry_complete';
    }
  >,
  rawBody: Buffer,
  secret: string,
): Promise<string> {
  const row = oneRow(
    (
      await database.query(RECORD_INBOUND_SQL, [
        action.updateId,
        action.telegramUserId,
        action.privateChatId,
        payloadHmac(secret, rawBody),
        action.preferredLocale,
      ])
    ).rows,
  );
  if (
    typeof row.inbound_event_id !== 'string' ||
    !UUID_PATTERN.test(row.inbound_event_id) ||
    !(row.received_at instanceof Date) ||
    Number.isNaN(row.received_at.getTime()) ||
    typeof row.inbound_event_already_recorded !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return row.inbound_event_id;
}

function validateSemanticHmac(value: string): string {
  if (!HMAC_VALUE_PATTERN.test(value)) throw new TelegramPlayerActionRuntimeUnavailableError();
  return value;
}

async function onewinCaptureReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_CAPTURE_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinAdmissionReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_ADMISSION_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinProofReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_PROOF_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinMediaReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_MEDIA_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinCombinedAdmissionReady(
  database: TelegramPlayerActionDatabase,
): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_COMBINED_ADMISSION_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinCombinedDescriptorAccess(
  database: TelegramPlayerActionDatabase,
): Promise<{ readonly installed: boolean; readonly ready: boolean }> {
  const row = oneRow((await database.query(ONEWIN_COMBINED_DESCRIPTOR_ACCESS_SQL, [])).rows);
  if (
    Object.keys(row).length !== 2 ||
    typeof row.installed !== 'boolean' ||
    typeof row.ready !== 'boolean' ||
    (row.ready && !row.installed)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { installed: row.installed, ready: row.ready };
}

async function onewinCombinedProofReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_COMBINED_PROOF_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function onewinCombinedMediaReady(database: TelegramPlayerActionDatabase): Promise<boolean> {
  const row = oneRow((await database.query(ONEWIN_COMBINED_MEDIA_READY_SQL, [])).rows);
  if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.ready;
}

async function getLeasedOnewinCombinedMediaBinding(
  database: TelegramPlayerActionDatabase,
  updateId: string,
  leaseToken: string,
): Promise<{ readonly originInboundEventId: string; readonly requestId: string } | null> {
  const rows = (
    await database.query(ONEWIN_COMBINED_LEASED_MEDIA_BINDING_SQL, [updateId, leaseToken])
  ).rows;
  if (rows.length === 0) return null;
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 2 ||
    typeof row.origin_inbound_event_id !== 'string' ||
    !UUID_PATTERN.test(row.origin_inbound_event_id) ||
    typeof row.request_id !== 'string' ||
    !UUID_PATTERN.test(row.request_id)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { originInboundEventId: row.origin_inbound_event_id, requestId: row.request_id };
}

async function reserveOnewinCombinedProofEvent(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  requestToken: string,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
  proofKind: 'text' | 'photo' | 'document' | 'v2_link',
): Promise<string> {
  const requestId = decodeTelegramCapabilityId(requestToken);
  if (!requestId) throw new TelegramPlayerActionRuntimeUnavailableError();
  const row = oneRow(
    (
      await database.query(ONEWIN_COMBINED_RESERVE_PROOF_SQL, [
        originInboundEventId,
        requestId,
        providerCode,
        proofKind,
      ])
    ).rows,
  );
  return parseOnewinCombinedProofReservation(row, providerCode);
}

function parseOnewinCombinedProofReservation(
  row: Record<string, unknown>,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
): string {
  if (
    Object.keys(row).length !== 5 ||
    typeof row.payment_session_id !== 'string' ||
    !UUID_PATTERN.test(row.payment_session_id) ||
    row.provider_code !== providerCode ||
    typeof row.late_review_required !== 'boolean' ||
    typeof row.submission_review_required !== 'boolean' ||
    typeof row.already_bound !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return row.payment_session_id;
}

async function reserveOnewinCombinedV2Followup(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  reference: string,
  config: EnabledPlayerActionConfig,
): Promise<string | null> {
  const fingerprint = protectDepositProofReference({
    provider: 'cbe_bank',
    reference,
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  }).fingerprint;
  const rows = (
    await database.query(ONEWIN_COMBINED_V2_FOLLOWUP_SQL, [originInboundEventId, fingerprint])
  ).rows;
  if (rows.length === 0) return null;
  return parseOnewinCombinedProofReservation(oneRow(rows), 'cbe_bank');
}

async function reserveOnewinCombinedReferenceFollowup(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
  reference: string,
  config: EnabledPlayerActionConfig,
): Promise<string | null> {
  const fingerprint = protectDepositProofReference({
    provider: providerCode,
    reference,
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  }).fingerprint;
  const rows = (
    await database.query(ONEWIN_COMBINED_REFERENCE_FOLLOWUP_SQL, [
      originInboundEventId,
      providerCode,
      fingerprint,
    ])
  ).rows;
  if (rows.length === 0) return null;
  return parseOnewinCombinedProofReservation(oneRow(rows), providerCode);
}

async function getLeasedOnewinMediaBinding(
  database: TelegramPlayerActionDatabase,
  updateId: string,
  leaseToken: string,
): Promise<{
  readonly originInboundEventId: string;
  readonly paymentSessionId: string;
  readonly providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank';
} | null> {
  const rows = (await database.query(ONEWIN_LEASED_MEDIA_BINDING_SQL, [updateId, leaseToken])).rows;
  if (rows.length === 0) return null;
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 3 ||
    typeof row.origin_inbound_event_id !== 'string' ||
    !UUID_PATTERN.test(row.origin_inbound_event_id) ||
    typeof row.payment_session_id !== 'string' ||
    !UUID_PATTERN.test(row.payment_session_id) ||
    (row.provider_code !== 'telebirr' &&
      row.provider_code !== 'cbe_birr' &&
      row.provider_code !== 'cbe_bank')
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    originInboundEventId: row.origin_inbound_event_id,
    paymentSessionId: row.payment_session_id,
    providerCode: row.provider_code,
  };
}

async function bindOnewinProofEvent(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  sessionToken: string,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
  proofKind: 'text' | 'photo' | 'document' | 'v2_link',
): Promise<string> {
  const paymentSessionId = decodeTelegramCapabilityId(sessionToken);
  if (!paymentSessionId) throw new TelegramPlayerActionRuntimeUnavailableError();
  const row = oneRow(
    (
      await database.query(ONEWIN_BIND_PROOF_EVENT_SQL, [
        originInboundEventId,
        paymentSessionId,
        providerCode,
        proofKind,
      ])
    ).rows,
  );
  if (
    Object.keys(row).length !== 5 ||
    row.payment_session_id !== paymentSessionId ||
    row.provider_code !== providerCode ||
    typeof row.late_review_required !== 'boolean' ||
    typeof row.submission_review_required !== 'boolean' ||
    typeof row.already_bound !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return paymentSessionId;
}

function onewinProviderCodes(value: unknown): Array<'telebirr' | 'cbe_birr' | 'cbe_bank'> {
  const order = ['telebirr', 'cbe_birr', 'cbe_bank'] as const;
  if (!Array.isArray(value) || value.length > order.length)
    throw new TelegramPlayerActionRuntimeUnavailableError();
  let previous = -1;
  for (const code of value) {
    const index = order.findIndex((item) => item === code);
    if (index <= previous) throw new TelegramPlayerActionRuntimeUnavailableError();
    previous = index;
  }
  return value as Array<'telebirr' | 'cbe_birr' | 'cbe_bank'>;
}

async function getOnewinMenu(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
): Promise<Extract<TelegramPrivateActionResult, { outcome: 'onewin_menu' }>> {
  const row = oneRow((await database.query(ONEWIN_MENU_SQL, [inboundEventId])).rows);
  if (
    Object.keys(row).length !== 3 ||
    (row.selection_id !== null &&
      (typeof row.selection_id !== 'string' || !UUID_PATTERN.test(row.selection_id))) ||
    (row.user_id !== null &&
      (typeof row.user_id !== 'string' || !/^[1-9][0-9]{0,14}$/u.test(row.user_id))) ||
    (row.selection_id === null) !== (row.user_id === null)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'onewin_menu',
    selectedUserId: row.user_id as string | null,
    availableProviderCodes: onewinProviderCodes(row.available_provider_codes),
  };
}

async function beginOnewinUserIdCapture(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
  savedChange = false,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (
      await database.query(savedChange ? ONEWIN_SAVED_USER_ID_CHANGE_BEGIN_SQL : ONEWIN_BEGIN_SQL, [
        inboundEventId,
      ])
    ).rows,
  );
  if (
    Object.keys(row).length !== 4 ||
    typeof row.capture_id !== 'string' ||
    !UUID_PATTERN.test(row.capture_id) ||
    (row.purpose !== 'selection' && row.purpose !== 'correction') ||
    (savedChange && row.purpose !== 'selection') ||
    (row.state !== 'awaiting_first' && row.state !== 'awaiting_confirmation') ||
    typeof row.already_processed !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome:
      row.state === 'awaiting_first'
        ? 'onewin_user_id_prompt'
        : 'onewin_user_id_confirmation_needed',
    purpose: row.purpose,
  };
}

async function submitOnewinUserId(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
  userId: string,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (!/^[1-9][0-9]{0,14}$/u.test(userId)) throw new TelegramPlayerActionRuntimeUnavailableError();
  const semanticHmac = validateSemanticHmac(
    createTelegramActionSemanticHmac({
      consumer: 'submit_telegram_onewin_user_id',
      originInboundEventId: inboundEventId,
      userId,
      semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
    }),
  );
  const row = oneRow(
    (await database.query(ONEWIN_SUBMIT_SQL, [inboundEventId, userId, semanticHmac])).rows,
  );
  if (
    Object.keys(row).length !== 7 ||
    typeof row.capture_id !== 'string' ||
    !UUID_PATTERN.test(row.capture_id) ||
    (row.purpose !== 'selection' && row.purpose !== 'correction') ||
    !['awaiting_confirmation', 'mismatch', 'confirmed'].includes(String(row.state)) ||
    typeof row.already_processed !== 'boolean' ||
    (row.selection_id !== null &&
      (typeof row.selection_id !== 'string' || !UUID_PATTERN.test(row.selection_id))) ||
    (row.correction_intent_id !== null &&
      (typeof row.correction_intent_id !== 'string' ||
        !UUID_PATTERN.test(row.correction_intent_id))) ||
    (row.purpose === 'correction') !== (row.correction_intent_id !== null) ||
    (row.state === 'confirmed') !== (row.selection_id !== null) ||
    (row.state === 'mismatch' ? row.user_id !== null : row.user_id !== userId)
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  if (row.state === 'awaiting_confirmation')
    return { version: 1, outcome: 'onewin_user_id_confirmation_needed', purpose: row.purpose };
  if (row.state === 'mismatch')
    return { version: 1, outcome: 'onewin_user_id_mismatch', purpose: row.purpose };
  const menu = await getOnewinMenu(database, inboundEventId);
  return {
    version: 1,
    outcome: 'onewin_user_id_received',
    purpose: row.purpose,
    userId,
    availableProviderCodes: menu.availableProviderCodes,
  };
}

async function admitOnewinPaymentMethod(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
  providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank',
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.financialActionsMode !== 'live' || !(await onewinAdmissionReady(database)))
    return { version: 1, outcome: 'onewin_unavailable' };
  const row = oneRow(
    (await database.query(ONEWIN_ADMIT_PAYMENT_METHOD_SQL, [inboundEventId, providerCode])).rows,
  );
  if (Object.keys(row).length !== 17 || typeof row.admitted !== 'boolean')
    throw new TelegramPlayerActionRuntimeUnavailableError();
  if (!row.admitted) {
    if (
      typeof row.reason_code !== 'string' ||
      row.reason_code.length < 1 ||
      Object.entries(row).some(
        ([key, value]) =>
          key !== 'admitted' &&
          key !== 'reason_code' &&
          key !== 'already_processed' &&
          value !== null,
      ) ||
      typeof row.already_processed !== 'boolean'
    )
      throw new TelegramPlayerActionRuntimeUnavailableError();
    return { version: 1, outcome: 'onewin_unavailable' };
  }
  if (
    row.reason_code !== null ||
    typeof row.payment_session_id !== 'string' ||
    !UUID_PATTERN.test(row.payment_session_id) ||
    typeof row.selection_id !== 'string' ||
    !UUID_PATTERN.test(row.selection_id) ||
    typeof row.user_id !== 'string' ||
    !/^[1-9][0-9]{0,14}$/u.test(row.user_id) ||
    row.provider_code !== providerCode ||
    typeof row.receiver_account_id !== 'string' ||
    !UUID_PATTERN.test(row.receiver_account_id) ||
    typeof row.receiver_account_version !== 'number' ||
    !Number.isSafeInteger(row.receiver_account_version) ||
    row.receiver_account_version <= 0 ||
    typeof row.receiver_holder_name !== 'string' ||
    row.receiver_holder_name !== row.receiver_holder_name.trim() ||
    Array.from(row.receiver_holder_name).length < 2 ||
    Array.from(row.receiver_holder_name).length > 160 ||
    /[\u0000-\u001f\u007f]/u.test(row.receiver_holder_name) ||
    typeof row.receiver_reference_ciphertext !== 'string' ||
    typeof row.receiver_reference_fingerprint !== 'string' ||
    typeof row.receiver_masked !== 'string' ||
    !/^\*{3}[0-9]{4}$/u.test(row.receiver_masked) ||
    row.minimum_amount_minor !== '10000' ||
    row.maximum_amount_minor !== '2500000' ||
    !(row.payment_deadline_at instanceof Date) ||
    Number.isNaN(row.payment_deadline_at.getTime()) ||
    row.payment_deadline_at.getTime() <= Date.now() ||
    typeof row.already_processed !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  const receiverAccountReference = unprotectReceiverAccountReference({
    ciphertext: row.receiver_reference_ciphertext,
    fingerprint: row.receiver_reference_fingerprint,
    masked: row.receiver_masked,
    provider: providerCode,
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  return {
    version: 1,
    outcome: 'onewin_payment_destination',
    sessionToken: encodeTelegramCapabilityId(row.payment_session_id),
    selectedUserId: row.user_id,
    providerCode,
    providerName:
      providerCode === 'telebirr'
        ? 'TeleBirr'
        : providerCode === 'cbe_birr'
          ? 'CBE Birr'
          : 'CBE Bank',
    receiverAccountHolderName: row.receiver_holder_name,
    receiverAccountReference,
    receiverAccountMasked: row.receiver_masked,
    minimumAmountMinor: '10000',
    maximumAmountMinor: '2500000',
    paymentDeadline: row.payment_deadline_at.toISOString(),
    acceptsPayments: true,
  };
}

async function admitOnewinCombinedRequest(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.financialActionsMode !== 'live' || !(await onewinCombinedAdmissionReady(database)))
    return { version: 1, outcome: 'onewin_unavailable' };
  const rows = (await database.query(ONEWIN_COMBINED_ADMIT_SQL, [inboundEventId])).rows;
  if (rows.length < 1 || rows.length > 3) throw new TelegramPlayerActionRuntimeUnavailableError();
  const first = oneRow([rows[0]]);
  if (typeof first.admitted !== 'boolean' || Object.keys(first).length !== 14)
    throw new TelegramPlayerActionRuntimeUnavailableError();
  if (!first.admitted) {
    if (
      rows.length !== 1 ||
      typeof first.reason_code !== 'string' ||
      first.reason_code.length === 0 ||
      typeof first.already_processed !== 'boolean' ||
      Object.entries(first).some(
        ([key, value]) =>
          key !== 'admitted' &&
          key !== 'reason_code' &&
          key !== 'already_processed' &&
          value !== null,
      )
    )
      throw new TelegramPlayerActionRuntimeUnavailableError();
    return { version: 1, outcome: 'onewin_unavailable' };
  }
  if (
    first.reason_code !== null ||
    typeof first.request_id !== 'string' ||
    !UUID_PATTERN.test(first.request_id) ||
    typeof first.selection_id !== 'string' ||
    !UUID_PATTERN.test(first.selection_id) ||
    typeof first.user_id !== 'string' ||
    !/^[1-9][0-9]{0,14}$/u.test(first.user_id) ||
    first.minimum_amount_minor !== '10000' ||
    first.maximum_amount_minor !== '2500000' ||
    !(first.payment_deadline_at instanceof Date) ||
    Number.isNaN(first.payment_deadline_at.getTime()) ||
    first.payment_deadline_at.getTime() <= Date.now() ||
    typeof first.already_processed !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  const order = ['telebirr', 'cbe_birr', 'cbe_bank'] as const;
  const receivers: Array<{
    providerCode: (typeof order)[number];
    providerName: 'TeleBirr' | 'CBE Birr' | 'CBE Bank';
    receiverAccountHolderName: string;
    receiverAccountReference: string;
    receiverAccountMasked: string;
  }> = [];
  const seen = new Set<string>();
  for (const item of rows) {
    const row = oneRow([item]);
    if (
      Object.keys(row).length !== 14 ||
      row.admitted !== true ||
      row.reason_code !== null ||
      row.request_id !== first.request_id ||
      row.selection_id !== first.selection_id ||
      row.user_id !== first.user_id ||
      row.minimum_amount_minor !== first.minimum_amount_minor ||
      row.maximum_amount_minor !== first.maximum_amount_minor ||
      !(row.payment_deadline_at instanceof Date) ||
      row.payment_deadline_at.getTime() !== first.payment_deadline_at.getTime() ||
      typeof row.already_processed !== 'boolean' ||
      row.already_processed !== first.already_processed ||
      !order.includes(row.provider_code as (typeof order)[number]) ||
      seen.has(String(row.provider_code)) ||
      typeof row.receiver_holder_name !== 'string' ||
      row.receiver_holder_name !== row.receiver_holder_name.trim() ||
      Array.from(row.receiver_holder_name).length < 2 ||
      Array.from(row.receiver_holder_name).length > 160 ||
      /[\u0000-\u001f\u007f]/u.test(row.receiver_holder_name) ||
      typeof row.receiver_reference_ciphertext !== 'string' ||
      typeof row.receiver_reference_fingerprint !== 'string' ||
      typeof row.receiver_masked !== 'string' ||
      !/^\*{3}[0-9]{4}$/u.test(row.receiver_masked)
    )
      throw new TelegramPlayerActionRuntimeUnavailableError();
    const providerCode = row.provider_code as (typeof order)[number];
    seen.add(providerCode);
    receivers.push({
      providerCode,
      providerName:
        providerCode === 'telebirr'
          ? 'TeleBirr'
          : providerCode === 'cbe_birr'
            ? 'CBE Birr'
            : 'CBE Bank',
      receiverAccountHolderName: row.receiver_holder_name,
      receiverAccountMasked: row.receiver_masked,
      receiverAccountReference: unprotectReceiverAccountReference({
        ciphertext: row.receiver_reference_ciphertext,
        fingerprint: row.receiver_reference_fingerprint,
        masked: row.receiver_masked,
        provider: providerCode,
        secrets: {
          encryptionSecret:
            config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
          fingerprintSecret:
            config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
        },
      }),
    });
  }
  receivers.sort((a, b) => order.indexOf(a.providerCode) - order.indexOf(b.providerCode));
  return {
    version: 1,
    outcome: 'onewin_combined_destination',
    requestToken: encodeTelegramCapabilityId(first.request_id),
    selectedUserId: first.user_id,
    receivers,
    minimumAmountMinor: '10000',
    maximumAmountMinor: '2500000',
    paymentDeadline: first.payment_deadline_at.toISOString(),
    acceptsPayments: true,
  };
}

async function handleRootMenu(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  config: EnabledPlayerActionConfig,
  referralCode?: string,
): Promise<TelegramPrivateActionResult> {
  if (referralCode) {
    const captured = oneRow(
      (await database.query(CAPTURE_REFERRAL_SQL, [originInboundEventId, referralCode])).rows,
    );
    if (typeof captured.accepted !== 'boolean')
      throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const presentation = derivePlayerRegistrationCapabilityPresentation({
    originInboundEventId,
    keys: config.telegramActionCapability,
  });
  let row: Record<string, unknown>;
  try {
    row = oneRow(
      (
        await database.query(ISSUE_CAPABILITY_SQL, [
          originInboundEventId,
          presentation.capabilityId,
          presentation.tokenFingerprint,
          presentation.issueSemanticInputHmac,
        ])
      ).rows,
    );
  } catch (error) {
    if (!isPgRejection(error)) throw error;
    const expiryHmac = validateSemanticHmac(
      createTelegramActionSemanticHmac({
        consumer: 'expire_player_registration_action',
        originInboundEventId,
        semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
      }),
    );
    try {
      oneRow((await database.query(EXPIRE_ACTION_SQL, [originInboundEventId, expiryHmac])).rows);
    } catch {
      throw error;
    }
    return { version: 1, outcome: 'restart_required' };
  }
  if (
    row.result_capability_id !== presentation.capabilityId ||
    !(row.capability_expires_at instanceof Date) ||
    Number.isNaN(row.capability_expires_at.getTime()) ||
    typeof row.expected_conversation_version !== 'string' ||
    typeof row.origin_inbound_event_already_consumed !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  return {
    version: 1,
    outcome: 'menu',
    callbackData: presentation.callbackData,
    selectedPlayerId,
  };
}

function referralPayload(rows: readonly unknown[]): Record<string, unknown> {
  const result = oneRow(rows).result;
  if (!isRecord(result)) throw new TelegramPlayerActionRuntimeUnavailableError();
  return result;
}

function referralMinor(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,14})$/u.test(value);
}

async function handleReferralOverview(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
): Promise<TelegramPrivateActionResult> {
  const value = referralPayload(
    (await database.query(REFERRAL_SNAPSHOT_SQL, [inboundEventId])).rows,
  );
  if (
    typeof value.code !== 'string' ||
    !/^[0-9a-f]{32}$/u.test(value.code) ||
    typeof value.enabled !== 'boolean' ||
    !referralMinor(value.rewardMinor) ||
    !referralMinor(value.minimumFirstDepositMinor) ||
    !referralMinor(value.minimumPayoutMinor) ||
    !referralMinor(value.earnedMinor) ||
    !referralMinor(value.availableMinor) ||
    !referralMinor(value.pendingMinor) ||
    typeof value.invitedCount !== 'number' ||
    !Number.isSafeInteger(value.invitedCount) ||
    typeof value.qualifiedCount !== 'number' ||
    !Number.isSafeInteger(value.qualifiedCount) ||
    (value.pendingPlayerId !== null && typeof value.pendingPlayerId !== 'string') ||
    (value.latestPayoutStatus !== null &&
      !['pending', 'paid', 'rejected'].includes(String(value.latestPayoutStatus)))
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'referral_overview',
    enabled: value.enabled,
    code: value.code,
    rewardMinor: value.rewardMinor,
    minimumFirstDepositMinor: value.minimumFirstDepositMinor,
    minimumPayoutMinor: value.minimumPayoutMinor,
    invitedCount: value.invitedCount,
    qualifiedCount: value.qualifiedCount,
    earnedMinor: value.earnedMinor,
    availableMinor: value.availableMinor,
    pendingMinor: value.pendingMinor,
    pendingPlayerId: value.pendingPlayerId as string | null,
    latestPayoutStatus: value.latestPayoutStatus as 'pending' | 'paid' | 'rejected' | null,
  };
}

async function handleReferralPreview(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
): Promise<TelegramPrivateActionResult> {
  const value = referralPayload(
    (await database.query(REFERRAL_PREVIEW_SQL, [inboundEventId])).rows,
  );
  if (
    value.status === 'ready' &&
    referralMinor(value.amountMinor) &&
    typeof value.playerId === 'string' &&
    /^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(value.playerId) &&
    typeof value.confirmationToken === 'string' &&
    /^[0-9a-f]{32}$/u.test(value.confirmationToken)
  )
    return {
      version: 1,
      outcome: 'referral_payout_preview',
      status: 'ready',
      amountMinor: value.amountMinor,
      playerId: value.playerId,
      confirmationToken: value.confirmationToken,
    };
  if (
    value.status === 'pending' ||
    value.status === 'paused' ||
    value.status === 'paused' ||
    value.status === 'below_minimum' ||
    value.status === 'player_missing'
  )
    return { version: 1, outcome: 'referral_payout_preview', status: value.status };
  throw new TelegramPlayerActionRuntimeUnavailableError();
}

async function handleReferralRequest(
  database: TelegramPlayerActionDatabase,
  inboundEventId: string,
  token: string,
): Promise<TelegramPrivateActionResult> {
  const value = referralPayload(
    (await database.query(REFERRAL_REQUEST_SQL, [inboundEventId, token])).rows,
  );
  if (
    (value.status === 'pending' || value.status === 'paid' || value.status === 'rejected') &&
    referralMinor(value.amountMinor) &&
    typeof value.playerId === 'string' &&
    /^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(value.playerId)
  )
    return {
      version: 1,
      outcome: 'referral_payout_request',
      status: value.status,
      amountMinor: value.amountMinor,
      playerId: value.playerId,
    };
  if (
    value.status === 'below_minimum' ||
    value.status === 'player_missing' ||
    value.status === 'changed'
  )
    return { version: 1, outcome: 'referral_payout_request', status: value.status };
  throw new TelegramPlayerActionRuntimeUnavailableError();
}

async function getSavedPlayerSelection(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
): Promise<string | null> {
  const rows = (await database.query(GET_SAVED_PLAYER_SELECTION_SQL, [originInboundEventId])).rows;
  if (rows.length === 0) return null;
  const row = oneRow(rows);
  if (
    typeof row.selected_player_id !== 'string' ||
    row.selected_player_id !== row.selected_player_id.trim() ||
    Array.from(row.selected_player_id).length < 1 ||
    Array.from(row.selected_player_id).length > 64 ||
    /[\s\u0000-\u001f\u007f]/u.test(row.selected_player_id)
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return row.selected_player_id;
}

async function getCbeBankExplicitRetryReadiness(
  database: TelegramPlayerActionDatabase,
): Promise<{ readonly ft: boolean; readonly v2: boolean }> {
  const row = oneRow((await database.query(CBE_BANK_EXPLICIT_RETRY_READY_SQL, [])).rows);
  if (
    typeof row.ft_ready !== 'boolean' ||
    typeof row.v2_ready !== 'boolean' ||
    row.ft_ready !== row.v2_ready
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return { ft: row.ft_ready, v2: row.v2_ready };
}

async function handleSavePlayerSelection(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'save_player_selection_command' }
  >,
): Promise<TelegramPrivateActionResult> {
  const row = oneRow(
    (await database.query(SAVE_PLAYER_SELECTION_SQL, [originInboundEventId, action.playerId])).rows,
  );
  if (row.selected_player_id !== action.playerId || typeof row.request_replayed !== 'boolean') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'player_selection_saved', playerId: action.playerId };
}

async function handlePlayerValidationRequest(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'player_validation_request_command' }
  >,
): Promise<TelegramPrivateActionResult> {
  try {
    const selected = oneRow(
      (await database.query(SAVE_PLAYER_SELECTION_SQL, [originInboundEventId, action.playerId]))
        .rows,
    );
    if (
      selected.selected_player_id !== action.playerId ||
      typeof selected.request_replayed !== 'boolean'
    ) {
      throw new TelegramPlayerActionRuntimeUnavailableError();
    }
    return { version: 1, outcome: 'player_selection_saved', playerId: action.playerId };
  } catch (error) {
    if (!shouldQueueSignedPlayerFind(error)) throw error;
  }
  const row = oneRow(
    (await database.query(REQUEST_PLAYER_VALIDATION_SQL, [originInboundEventId, action.playerId]))
      .rows,
  );
  if (
    typeof row.request_id !== 'string' ||
    !UUID_PATTERN.test(row.request_id) ||
    typeof row.request_replayed !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return { version: 1, outcome: 'player_validation_queued' };
}

async function handleSavedTelebirrDestination(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'saved_telebirr_destination_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  const result = await handleTelebirrDestination(
    database,
    originInboundEventId,
    { ...action, kind: 'telebirr_deposit_destination_command', playerId: selectedPlayerId },
    config,
  );
  if (
    result.outcome === 'telebirr_deposit_destination' ||
    result.outcome === 'telebirr_deposit_destination_review' ||
    result.outcome === 'telebirr_deposit_preview'
  ) {
    return { ...result, selectedPlayerId };
  }
  return result;
}

async function handleSavedCbeSmsDestination(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (
    !config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled ||
    config.financialActionsMode !== 'live'
  ) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  const row = oneRow(
    (
      await database.query(PREPARE_LIVE_CBE_SMS_DESTINATION_SQL, [
        originInboundEventId,
        selectedPlayerId,
      ])
    ).rows,
  );
  if (
    row.provider_code !== 'cbe_birr' ||
    typeof row.receiver_revision_id !== 'string' ||
    !UUID_PATTERN.test(row.receiver_revision_id) ||
    typeof row.receiver_account_holder_name !== 'string' ||
    row.receiver_account_holder_name !== row.receiver_account_holder_name.trim() ||
    Array.from(row.receiver_account_holder_name).length < 2 ||
    Array.from(row.receiver_account_holder_name).length > 160 ||
    /[\u0000-\u001f\u007f]/u.test(row.receiver_account_holder_name) ||
    typeof row.receiver_account_reference_ciphertext !== 'string' ||
    typeof row.receiver_account_reference_fingerprint !== 'string' ||
    typeof row.receiver_account_masked !== 'string' ||
    !/^\*{3}[0-9]{4}$/u.test(row.receiver_account_masked) ||
    row.payments_enabled !== true
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const receiverAccountReference = unprotectReceiverAccountReference({
    ciphertext: row.receiver_account_reference_ciphertext,
    fingerprint: row.receiver_account_reference_fingerprint,
    masked: row.receiver_account_masked,
    provider: 'cbe_birr',
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  return {
    version: 1,
    outcome: 'cbe_sms_deposit_destination',
    providerCode: 'cbe_birr',
    providerName: 'CBE Birr',
    receiverAccountHolderName: row.receiver_account_holder_name,
    receiverAccountReference,
    receiverAccountMasked: row.receiver_account_masked,
    acceptsPayments: true,
    selectedPlayerId,
  };
}

async function handleSavedCbeBankDestination(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (
    !config.telegramPlayerActionRuntime.cbeBankCandidateEnabled ||
    config.financialActionsMode !== 'live'
  ) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  const row = oneRow(
    (
      await database.query(PREPARE_CBE_BANK_DESTINATION_SQL, [
        originInboundEventId,
        selectedPlayerId,
      ])
    ).rows,
  );
  if (
    row.provider_code !== 'cbe_bank' ||
    typeof row.receiver_revision_id !== 'string' ||
    !UUID_PATTERN.test(row.receiver_revision_id) ||
    typeof row.receiver_account_holder_name !== 'string' ||
    row.receiver_account_holder_name !== row.receiver_account_holder_name.trim() ||
    Array.from(row.receiver_account_holder_name).length < 3 ||
    Array.from(row.receiver_account_holder_name).length > 160 ||
    /[\u0000-\u001f\u007f]/u.test(row.receiver_account_holder_name) ||
    typeof row.receiver_account_reference_ciphertext !== 'string' ||
    typeof row.receiver_account_reference_fingerprint !== 'string' ||
    typeof row.receiver_account_masked !== 'string' ||
    !/^\*{3}[0-9]{4}$/u.test(row.receiver_account_masked) ||
    row.payments_enabled !== true
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const receiverAccountReference = unprotectReceiverAccountReference({
    ciphertext: row.receiver_account_reference_ciphertext,
    fingerprint: row.receiver_account_reference_fingerprint,
    masked: row.receiver_account_masked,
    provider: 'cbe_bank',
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  return {
    version: 1,
    outcome: 'cbe_bank_deposit_destination',
    providerCode: 'cbe_bank',
    providerName: 'CBE Bank',
    receiverAccountHolderName: row.receiver_account_holder_name,
    receiverAccountReference,
    receiverAccountMasked: row.receiver_account_masked,
    acceptsPayments: true,
    selectedPlayerId,
  };
}

async function handleSavedCombinedDestination(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'saved_combined_destination_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.financialActionsMode !== 'live') return { version: 1, outcome: 'deposit_unavailable' };
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  const receivers: Array<{
    providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank';
    providerName: 'TeleBirr' | 'CBE Birr' | 'CBE Bank';
    receiverAccountHolderName: string;
    receiverAccountReference: string;
    receiverAccountMasked: string;
  }> = [];
  for (const providerCode of action.providerCodes) {
    if (providerCode === 'telebirr') {
      const result = await handleTelebirrDestination(
        database,
        originInboundEventId,
        { ...action, kind: 'telebirr_deposit_destination_command', playerId: selectedPlayerId },
        config,
      );
      if (result.outcome !== 'telebirr_deposit_destination' || !result.acceptsPayments)
        return { version: 1, outcome: 'deposit_unavailable' };
      receivers.push({
        providerCode: result.providerCode,
        providerName: result.providerName,
        receiverAccountHolderName: result.receiverAccountHolderName,
        receiverAccountReference: result.receiverAccountReference,
        receiverAccountMasked: result.receiverAccountMasked,
      });
    } else if (providerCode === 'cbe_birr') {
      const result = await handleSavedCbeSmsDestination(database, originInboundEventId, config);
      if (
        result.outcome !== 'cbe_sms_deposit_destination' ||
        result.selectedPlayerId !== selectedPlayerId ||
        !result.acceptsPayments
      )
        return { version: 1, outcome: 'deposit_unavailable' };
      receivers.push({
        providerCode: result.providerCode,
        providerName: result.providerName,
        receiverAccountHolderName: result.receiverAccountHolderName,
        receiverAccountReference: result.receiverAccountReference,
        receiverAccountMasked: result.receiverAccountMasked,
      });
    } else {
      const result = await handleSavedCbeBankDestination(database, originInboundEventId, config);
      if (
        result.outcome !== 'cbe_bank_deposit_destination' ||
        result.selectedPlayerId !== selectedPlayerId ||
        !result.acceptsPayments
      )
        return { version: 1, outcome: 'deposit_unavailable' };
      receivers.push({
        providerCode: result.providerCode,
        providerName: result.providerName,
        receiverAccountHolderName: result.receiverAccountHolderName,
        receiverAccountReference: result.receiverAccountReference,
        receiverAccountMasked: result.receiverAccountMasked,
      });
    }
  }
  return {
    version: 1,
    outcome: 'combined_deposit_destination',
    selectedPlayerId,
    acceptsPayments: true,
    receivers,
  };
}

async function handleSavedTelebirrProof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'saved_telebirr_proof_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  return handleDepositProof(
    database,
    originInboundEventId,
    {
      ...action,
      kind: 'deposit_proof_command',
      providerCode: 'telebirr',
      playerId: selectedPlayerId,
    },
    config,
  );
}

async function handleSavedReceiverSmsProof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'saved_receiver_sms_proof_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (!config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  return handleDepositProof(
    database,
    originInboundEventId,
    {
      ...action,
      kind: 'deposit_proof_command',
      playerId: selectedPlayerId,
    },
    config,
  );
}

async function handleSavedCbeBankProof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'saved_cbe_bank_proof_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (!config.telegramPlayerActionRuntime.cbeBankCandidateEnabled) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const selectedPlayerId = await getSavedPlayerSelection(database, originInboundEventId);
  if (selectedPlayerId === null) return { version: 1, outcome: 'player_selection_missing' };
  return handleDepositProof(
    database,
    originInboundEventId,
    {
      ...action,
      kind: 'deposit_proof_command',
      providerCode: 'cbe_bank',
      playerId: selectedPlayerId,
    },
    config,
  );
}

async function handleCbeBankV2Proof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'cbe_bank_v2_proof_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (
    !config.telegramPlayerActionRuntime.enabled ||
    !config.telegramPlayerActionRuntime.cbeBankCandidateEnabled ||
    !config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled ||
    config.telegramPlayerActionRuntime.deploymentTarget !== 'production' ||
    config.financialActionsMode !== 'live' ||
    !config.telegramActionCapability.enabled
  )
    return { version: 1, outcome: 'deposit_unavailable' };
  const playerId =
    action.playerId ?? (await getSavedPlayerSelection(database, originInboundEventId));
  if (playerId === null) return { version: 1, outcome: 'player_selection_missing' };
  // This private Owner-switch snapshot avoids bank I/O and temporary v2
  // sessions while Off. The capture and settlement gates still decide races.
  if (!(await ownerPaymentMethodEnabled(database, 'cbe_bank')))
    return { version: 1, outcome: 'deposit_unavailable' };
  const readiness = (await database.query(CBE_BANK_V2_INTAKE_READY_SQL, [])).rows;
  if (
    readiness.length !== 1 ||
    !readiness[0] ||
    typeof readiness[0] !== 'object' ||
    Object.keys(readiness[0]).join() !== 'ready,followup_ready' ||
    typeof (readiness[0] as { ready?: unknown }).ready !== 'boolean' ||
    typeof (readiness[0] as { followup_ready?: unknown }).followup_ready !== 'boolean'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  if (!(readiness[0] as { ready: boolean }).ready)
    return { version: 1, outcome: 'cbe_bank_v2_reference_needed' };
  const token = parseCbeBankV2Url(action.receiptUrl);
  if (!token) return { version: 1, outcome: 'cbe_bank_v2_invalid_receipt' };
  const lookupOptions = {
    ...(action.claimedReference ? { expectedReference: action.claimedReference } : {}),
    timeoutMs: 3_000,
  };
  let lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  // A transient bank failure gets one more bounded read before asking for an
  // FT. A bank 404/410 or a readable but invalid receipt is not an outage.
  if (lookup.kind === 'unavailable') {
    await new Promise<void>((resolve) => setTimeout(resolve, CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS));
    lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  }
  if (lookup.kind === 'unavailable') {
    const sessionReady = oneRow(
      (await database.query(CBE_BANK_V2_UNAVAILABLE_SESSION_READY_SQL, [])).rows,
    ).session_ready;
    if (typeof sessionReady !== 'boolean') throw new TelegramPlayerActionRuntimeUnavailableError();
    if (sessionReady) {
      const tokenFingerprint = createHmac(
        'sha256',
        Buffer.from(config.telegramActionCapability.semanticHmacSecret, 'hex'),
      )
        .update('fetanagent:cbe-bank:v2-unavailable-session:v1\n', 'utf8')
        .update(token, 'utf8')
        .digest('hex');
      const claimedReferenceFingerprint = action.claimedReference
        ? protectDepositProofReference({
            provider: 'cbe_bank',
            reference: action.claimedReference,
            secrets: {
              encryptionSecret:
                config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
              fingerprintSecret:
                config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
            },
          }).fingerprint
        : null;
      let sessionRows: readonly unknown[];
      try {
        sessionRows = (
          await database.query(RECORD_CBE_BANK_V2_UNAVAILABLE_SESSION_SQL, [
            originInboundEventId,
            playerId,
            tokenFingerprint,
            claimedReferenceFingerprint,
          ])
        ).rows;
      } catch (error) {
        if (isRolledBackPgContention(error))
          return { version: 1, outcome: 'cbe_bank_v2_reference_needed' };
        throw error;
      }
      const session = oneRow(sessionRows);
      if (session.recorded !== true || typeof session.support_required !== 'boolean')
        throw new TelegramPlayerActionRuntimeUnavailableError();
      if (session.support_required) return { version: 1, outcome: 'cbe_bank_v2_support_queued' };
    }
  }
  if (lookup.kind === 'invalid') return { version: 1, outcome: 'cbe_bank_v2_invalid_receipt' };
  if (lookup.kind === 'review' && lookup.reason === 'conflicting_facts')
    return { version: 1, outcome: 'cbe_bank_v2_reference_conflict' };
  if (lookup.kind === 'review' && lookup.reason === 'bank_status')
    return { version: 1, outcome: 'cbe_bank_v2_not_completed' };
  if (lookup.kind !== 'found') return { version: 1, outcome: 'cbe_bank_v2_reference_needed' };
  const explicitRetry = await getCbeBankExplicitRetryReadiness(database);
  return captureTelegramCbeBankCandidate(
    database,
    originInboundEventId,
    {
      ...action,
      kind: 'deposit_proof_command',
      providerCode: 'cbe_bank',
      playerId,
      transactionReference: lookup.facts.reference,
    },
    config,
    token,
    (readiness[0] as { followup_ready: boolean }).followup_ready,
    explicitRetry.v2,
  );
}

async function handleOnewinPaymentReference(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'onewin_payment_reference_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const paymentSessionId = await bindOnewinProofEvent(
    database,
    originInboundEventId,
    action.sessionToken,
    action.providerCode,
    action.proofKind,
  );
  return captureTelegramOnewinPaymentCandidate(
    database,
    originInboundEventId,
    paymentSessionId,
    action.providerCode,
    action.transactionReference,
    config,
  );
}

async function handleOnewinCombinedPaymentReference(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'onewin_combined_reference_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const paymentSessionId =
    (action.proofKind === 'text'
      ? await reserveOnewinCombinedReferenceFollowup(
          database,
          originInboundEventId,
          action.providerCode,
          action.transactionReference,
          config,
        )
      : null) ??
    (await reserveOnewinCombinedProofEvent(
      database,
      originInboundEventId,
      action.requestToken,
      action.providerCode,
      action.proofKind,
    ));
  return captureTelegramOnewinPaymentCandidate(
    database,
    originInboundEventId,
    paymentSessionId,
    action.providerCode,
    action.transactionReference,
    config,
  );
}

async function handleOnewinCombinedCbeBankV2Proof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'onewin_combined_cbe_bank_v2_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const token = parseCbeBankV2Url(action.receiptUrl);
  if (!token) return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  const lookupOptions = {
    ...(action.claimedReference ? { expectedReference: action.claimedReference } : {}),
    timeoutMs: 3_000,
  };
  let lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  if (lookup.kind === 'unavailable') {
    await new Promise<void>((resolve) => setTimeout(resolve, CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS));
    lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  }
  if (lookup.kind === 'unavailable' || lookup.kind === 'not_found_yet')
    return { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' };
  if (lookup.kind !== 'found') return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  // An FT sent before a newer card belongs to the original submitted payment.
  // This lookup only reads bank facts; the original Telegram event is bound by
  // SQL before a protected candidate or any credit action can be created.
  const paymentSessionId =
    (await reserveOnewinCombinedV2Followup(
      database,
      originInboundEventId,
      lookup.facts.reference,
      config,
    )) ??
    (await reserveOnewinCombinedProofEvent(
      database,
      originInboundEventId,
      action.requestToken,
      'cbe_bank',
      action.proofKind,
    ));
  return captureTelegramOnewinPaymentCandidate(
    database,
    originInboundEventId,
    paymentSessionId,
    'cbe_bank',
    lookup.facts.reference,
    config,
    token,
  );
}

async function handleOnewinCbeBankV2Proof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'onewin_cbe_bank_v2_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  // Bind before any bank I/O. A delayed receipt must stay with its original
  // platform, method, user and receiver even if the customer later changes UI state.
  const paymentSessionId = await bindOnewinProofEvent(
    database,
    originInboundEventId,
    action.sessionToken,
    'cbe_bank',
    action.proofKind,
  );
  const token = parseCbeBankV2Url(action.receiptUrl);
  if (!token) return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  const lookupOptions = {
    ...(action.claimedReference ? { expectedReference: action.claimedReference } : {}),
    timeoutMs: 3_000,
  };
  let lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  if (lookup.kind === 'unavailable') {
    await new Promise<void>((resolve) => setTimeout(resolve, CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS));
    lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  }
  if (lookup.kind === 'unavailable' || lookup.kind === 'not_found_yet')
    return { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' };
  if (lookup.kind !== 'found') return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  return captureTelegramOnewinPaymentCandidate(
    database,
    originInboundEventId,
    paymentSessionId,
    'cbe_bank',
    lookup.facts.reference,
    config,
    token,
  );
}

async function handleOnewinLeasedMediaCandidate(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    {
      readonly kind: 'onewin_media_reference_candidate' | 'onewin_media_cbe_bank_v2_candidate';
    }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const binding = await getLeasedOnewinMediaBinding(database, action.updateId, action.leaseToken);
  if (!binding) return { version: 1, outcome: 'onewin_unavailable' };
  if (action.kind === 'onewin_media_reference_candidate') {
    if (
      binding.providerCode === 'cbe_bank' &&
      !/^FT[A-Z0-9]{10}$/u.test(action.transactionReference)
    )
      return { version: 1, outcome: 'onewin_payment_proof_invalid' };
    return captureTelegramOnewinPaymentCandidate(
      database,
      binding.originInboundEventId,
      binding.paymentSessionId,
      binding.providerCode,
      action.transactionReference,
      config,
      undefined,
      { updateId: action.updateId, leaseToken: action.leaseToken },
    );
  }
  if (binding.providerCode !== 'cbe_bank')
    return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  const token = parseCbeBankV2Url(action.receiptUrl);
  if (!token) return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  const lookupOptions = {
    ...(action.claimedReference ? { expectedReference: action.claimedReference } : {}),
    timeoutMs: 3_000,
  };
  let lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  if (lookup.kind === 'unavailable') {
    await new Promise<void>((resolve) => setTimeout(resolve, CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS));
    lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
  }
  if (lookup.kind === 'unavailable' || lookup.kind === 'not_found_yet')
    return { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' };
  if (lookup.kind !== 'found') return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  return captureTelegramOnewinPaymentCandidate(
    database,
    binding.originInboundEventId,
    binding.paymentSessionId,
    'cbe_bank',
    lookup.facts.reference,
    config,
    token,
    { updateId: action.updateId, leaseToken: action.leaseToken },
  );
}

async function handleOnewinCombinedLeasedMediaCandidate(
  database: TelegramPlayerActionDatabase,
  action: Extract<
    TelegramPrivateActionEnvelope,
    {
      readonly kind:
        'onewin_combined_media_reference_candidate' | 'onewin_combined_media_cbe_bank_v2_candidate';
    }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const binding = await getLeasedOnewinCombinedMediaBinding(
    database,
    action.updateId,
    action.leaseToken,
  );
  if (!binding) return { version: 1, outcome: 'onewin_unavailable' };
  let reference: string;
  let token: string | undefined;
  let providerCode: 'telebirr' | 'cbe_birr' | 'cbe_bank';
  if (action.kind === 'onewin_combined_media_reference_candidate') {
    reference = action.transactionReference;
    providerCode = action.providerCode;
    if (providerCode === 'cbe_bank' && !/^FT[A-Z0-9]{10}$/u.test(reference))
      return { version: 1, outcome: 'onewin_payment_proof_invalid' };
  } else {
    providerCode = 'cbe_bank';
    token = parseCbeBankV2Url(action.receiptUrl) ?? undefined;
    if (!token) return { version: 1, outcome: 'onewin_payment_proof_invalid' };
    const lookupOptions = {
      ...(action.claimedReference ? { expectedReference: action.claimedReference } : {}),
      timeoutMs: 3_000,
    };
    let lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
    if (lookup.kind === 'unavailable') {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, CBE_BANK_V2_TECHNICAL_RETRY_DELAY_MS),
      );
      lookup = await lookupCbeBankV2Receipt(action.receiptUrl, lookupOptions);
    }
    if (lookup.kind === 'unavailable' || lookup.kind === 'not_found_yet')
      return { version: 1, outcome: 'onewin_cbe_bank_v2_reference_needed' };
    if (lookup.kind !== 'found') return { version: 1, outcome: 'onewin_payment_proof_invalid' };
    reference = lookup.facts.reference;
  }
  return captureTelegramOnewinPaymentCandidate(
    database,
    binding.originInboundEventId,
    binding.requestId,
    providerCode,
    reference,
    config,
    token,
    undefined,
    {
      updateId: action.updateId,
      leaseToken: action.leaseToken,
      parentRequestId: binding.requestId,
    },
  );
}

async function handleCallback(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'player_registration_callback' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const decoded = decodePlayerRegistrationCapabilityCallback(
    action.callbackData,
    config.telegramActionCapability.capabilityHmacSecret,
  );
  if (!decoded) return { version: 1, outcome: 'restart_required' };
  const semanticHmac = validateSemanticHmac(
    createTelegramActionSemanticHmac({
      consumer: 'start_player_registration',
      originInboundEventId,
      capabilityId: decoded.capabilityId,
      tokenFingerprint: decoded.tokenFingerprint,
      semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
    }),
  );
  const row = oneRow(
    (
      await database.query(START_ACTION_SQL, [
        originInboundEventId,
        decoded.capabilityId,
        decoded.tokenFingerprint,
        semanticHmac,
      ])
    ).rows,
  );
  if (typeof row.result_outcome !== 'string' || typeof row.result_reason_code !== 'string') {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return row.result_outcome === 'completed' || row.result_outcome === 'active_action_exists'
    ? { version: 1, outcome: 'awaiting_player_id' }
    : { version: 1, outcome: 'restart_required' };
}

async function handlePlayerId(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'player_id_text' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const semanticHmac = validateSemanticHmac(
    createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId,
      playerId: action.playerId,
      semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
    }),
  );
  let row: Record<string, unknown>;
  try {
    row = oneRow(
      (
        await database.query(SUBMIT_INPUT_SQL, [
          originInboundEventId,
          action.playerId,
          semanticHmac,
        ])
      ).rows,
    );
  } catch (error) {
    if (!isPgRejection(error)) throw error;
    const expiryHmac = validateSemanticHmac(
      createTelegramActionSemanticHmac({
        consumer: 'expire_player_registration_action',
        originInboundEventId,
        semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
      }),
    );
    try {
      oneRow((await database.query(EXPIRE_ACTION_SQL, [originInboundEventId, expiryHmac])).rows);
      return { version: 1, outcome: 'restart_required' };
    } catch (expiryError) {
      if (isPgRejection(expiryError)) return { version: 1, outcome: 'menu_required' };
      throw expiryError;
    }
  }

  if (row.result_outcome === 'completed' && row.request_status === 'pending_validation') {
    return { version: 1, outcome: 'player_id_pending' };
  }
  if (row.result_outcome === 'completed' && row.request_status === 'exists') {
    return { version: 1, outcome: 'player_id_exists' };
  }
  if (row.result_outcome === 'rejected' && row.result_reason_code === 'invalid_player_id') {
    return { version: 1, outcome: 'invalid_player_id' };
  }
  if (row.result_outcome === 'rejected') return { version: 1, outcome: 'restart_required' };
  throw new TelegramPlayerActionRuntimeUnavailableError();
}

async function handleTelebirrDestination(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'telebirr_deposit_destination_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  const livePaymentPresentation =
    config.financialActionsMode === 'live' &&
    !config.telegramPlayerActionRuntime.telebirrReceiverReviewEnabled;
  // The private SQL wrapper selects the legacy pilot or routine Owner authority.
  // Its payments_enabled result is still required before protected details open.
  const semanticHmac = validateSemanticHmac(
    createTelegramActionSemanticHmac({
      consumer: livePaymentPresentation
        ? 'prepare_telegram_live_telebirr_destination'
        : 'prepare_telegram_telebirr_destination',
      originInboundEventId,
      playerId: action.playerId,
      semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
    }),
  );
  const row = oneRow(
    (
      await database.query(
        livePaymentPresentation
          ? PREPARE_LIVE_TELEBIRR_DESTINATION_SQL
          : PREPARE_TELEBIRR_DESTINATION_SQL,
        [originInboundEventId, action.playerId, semanticHmac],
      )
    ).rows,
  );
  if (
    row.provider_code !== 'telebirr' ||
    typeof row.receiver_revision_id !== 'string' ||
    !UUID_PATTERN.test(row.receiver_revision_id) ||
    typeof row.receiver_account_holder_name !== 'string' ||
    row.receiver_account_holder_name !== row.receiver_account_holder_name.trim() ||
    Array.from(row.receiver_account_holder_name).length < 2 ||
    Array.from(row.receiver_account_holder_name).length > 160 ||
    /[\u0000-\u001f\u007f]/u.test(row.receiver_account_holder_name) ||
    typeof row.receiver_account_masked !== 'string' ||
    !/^\*{3}[0-9]{4}$/u.test(row.receiver_account_masked) ||
    typeof row.payments_enabled !== 'boolean' ||
    typeof row.request_replayed !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }

  const base = {
    version: 1 as const,
    providerCode: 'telebirr' as const,
    providerName: 'TeleBirr' as const,
    receiverAccountHolderName: row.receiver_account_holder_name,
    receiverAccountMasked: row.receiver_account_masked,
  };
  const receiverReviewEnabled = config.telegramPlayerActionRuntime.telebirrReceiverReviewEnabled;
  // Review permission is independent of payment permission. The private database boundary
  // releases an envelope for an exact no-money pilot without setting payments_enabled.
  const mayDiscloseReceiver = receiverReviewEnabled
    ? config.financialActionsMode === 'dry_run' &&
      row.payments_enabled === false &&
      row.receiver_review_enabled === true
    : livePaymentPresentation && row.payments_enabled;
  if (!mayDiscloseReceiver) {
    return {
      ...base,
      outcome: 'telebirr_deposit_preview',
      acceptsPayments: false,
    };
  }

  if (
    typeof row.receiver_account_reference_ciphertext !== 'string' ||
    typeof row.receiver_account_reference_fingerprint !== 'string'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const receiverAccountReference = unprotectReceiverAccountReference({
    ciphertext: row.receiver_account_reference_ciphertext,
    fingerprint: row.receiver_account_reference_fingerprint,
    masked: row.receiver_account_masked,
    provider: 'telebirr',
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  if (receiverReviewEnabled) {
    return {
      ...base,
      outcome: 'telebirr_deposit_destination_review',
      receiverAccountReference,
      amountMinor: '2500',
      currencyCode: 'ETB',
      acceptsPayments: false,
    };
  }
  if (!livePaymentPresentation) {
    return {
      ...base,
      outcome: 'telebirr_deposit_preview',
      acceptsPayments: false,
    };
  }
  return {
    ...base,
    outcome: 'telebirr_deposit_destination',
    receiverAccountReference,
    acceptsPayments: true,
  };
}

async function handleDepositIntent(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_intent_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.financialActionsMode !== 'dry_run') {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const expectedAmountMinor = amountEtbToMinor(action.amountEtb);
  if (!expectedAmountMinor) return { version: 1, outcome: 'deposit_input_invalid' };
  const semanticHmac = createTelegramActionSemanticHmac({
    consumer: 'open_dry_run_deposit_intent',
    originInboundEventId,
    playerId: action.playerId,
    expectedAmountMinor,
    semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
  });
  const row = oneRow(
    (
      await database.query(OPEN_DRY_RUN_DEPOSIT_SQL, [
        originInboundEventId,
        action.playerId,
        expectedAmountMinor,
        semanticHmac,
      ])
    ).rows,
  );
  if (
    typeof row.deposit_intent_id !== 'string' ||
    !UUID_PATTERN.test(row.deposit_intent_id) ||
    row.provider_code !== 'cbe_birr' ||
    typeof row.receiver_account_holder_name !== 'string' ||
    typeof row.receiver_account_masked !== 'string' ||
    typeof row.receiver_customer_instruction !== 'string' ||
    row.expected_amount_minor !== expectedAmountMinor ||
    row.currency_code !== 'ETB' ||
    !(row.payment_deadline_at instanceof Date) ||
    Number.isNaN(row.payment_deadline_at.getTime()) ||
    row.deposit_status !== 'intake_received'
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  return {
    version: 1,
    outcome: 'deposit_instructions',
    depositToken: encodeTelegramCapabilityId(row.deposit_intent_id),
    amountMinor: expectedAmountMinor,
    currencyCode: 'ETB',
    providerName: 'CBE Birr',
    receiverAccountHolderName: row.receiver_account_holder_name,
    receiverAccountMasked: row.receiver_account_masked,
    customerInstruction: row.receiver_customer_instruction,
    paymentDeadline: row.payment_deadline_at.toISOString(),
    depositStatus: projectCustomerDepositStatus(row.deposit_status),
    financialMode: 'dry_run',
  };
}

async function handleDepositReference(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_reference_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.financialActionsMode !== 'dry_run') {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const depositIntentId = decodeTelegramCapabilityId(action.depositToken);
  if (!depositIntentId) return { version: 1, outcome: 'deposit_input_invalid' };
  const protectedReference = protectCbeBirrDepositReference(action.transactionReference, {
    encryptionSecret: config.telegramPlayerActionRuntime.depositReferenceEncryptionSecret,
    fingerprintSecret: config.telegramPlayerActionRuntime.depositReferenceFingerprintSecret,
  });
  const semanticHmac = createTelegramActionSemanticHmac({
    consumer: 'capture_dry_run_deposit_reference',
    originInboundEventId,
    depositIntentId,
    referenceFingerprint: protectedReference.fingerprint,
    referenceMasked: protectedReference.masked,
    keyVersion: protectedReference.keyVersion,
    semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
  });
  const row = oneRow(
    (
      await database.query(CAPTURE_DRY_RUN_REFERENCE_SQL, [
        originInboundEventId,
        depositIntentId,
        protectedReference.ciphertext,
        protectedReference.fingerprint,
        protectedReference.masked,
        protectedReference.keyVersion,
        semanticHmac,
      ])
    ).rows,
  );
  if (
    row.result_deposit_intent_id !== depositIntentId ||
    row.submission_status !== 'received' ||
    !(row.submitted_at instanceof Date) ||
    Number.isNaN(row.submitted_at.getTime())
  )
    throw new TelegramPlayerActionRuntimeUnavailableError();
  if (
    typeof row.deposit_submission_id !== 'string' ||
    !UUID_PATTERN.test(row.deposit_submission_id)
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome: 'deposit_reference_received',
    depositStatus: projectCustomerDepositStatus('intake_received'),
    financialMode: 'dry_run',
  };
}

async function handleDepositProof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_proof_command' }>,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (config.telegramPlayerActionRuntime.telebirrReceiverReviewEnabled) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  if (
    config.financialActionsMode === 'live' &&
    !(await ownerPaymentMethodEnabled(database, action.providerCode))
  )
    return { version: 1, outcome: 'deposit_unavailable' };
  if (action.providerCode === 'cbe_bank') {
    const explicitRetry =
      config.telegramPlayerActionRuntime.enabled &&
      config.telegramPlayerActionRuntime.cbeBankCandidateEnabled &&
      config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled &&
      config.telegramPlayerActionRuntime.deploymentTarget === 'production' &&
      config.financialActionsMode === 'live' &&
      config.telegramActionCapability.enabled
        ? await getCbeBankExplicitRetryReadiness(database)
        : { ft: false, v2: false };
    return captureTelegramCbeBankCandidate(
      database,
      originInboundEventId,
      action,
      config,
      undefined,
      false,
      explicitRetry.ft,
    );
  }
  if (config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled) {
    return captureTelegramReceiverSmsCandidate(database, originInboundEventId, action, config);
  }

  if (action.providerCode === 'telebirr') {
    if (config.telegramPlayerActionRuntime.routineTelebirrCandidateProductionEnabled) {
      // The amount-free candidate route takes precedence over the pilot/live proof path.
      // Its database function independently requires every financial switch to be disabled.
      return captureTelegramRoutineTelebirrCandidate(
        database,
        originInboundEventId,
        action,
        config,
      );
    }
    if (config.financialActionsMode === 'live') {
      return captureTelegramLiveTelebirrProof(database, originInboundEventId, action, config);
    }
    if (config.financialActionsMode === 'dry_run') {
      return captureTelegramTelebirrShadowProof(database, originInboundEventId, action, config);
    }
    return { version: 1, outcome: 'deposit_unavailable' };
  }

  if (config.financialActionsMode !== 'dry_run') {
    return { version: 1, outcome: 'deposit_unavailable' };
  }

  const protectedReference = protectDepositProofReference({
    provider: 'cbe_birr',
    reference: action.transactionReference,
    secrets: {
      encryptionSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceEncryptionMasterSecret,
      fingerprintSecret:
        config.telegramPlayerActionRuntime.depositProofReferenceFingerprintMasterSecret,
    },
  });
  const semanticHmac = createTelegramActionSemanticHmac({
    consumer: 'capture_dry_run_deposit_proof',
    originInboundEventId,
    playerId: action.playerId,
    providerCode: 'cbe_birr',
    referenceFingerprint: protectedReference.fingerprint,
    referenceMasked: protectedReference.masked,
    keyVersion: protectedReference.keyVersion,
    profileVersion: config.telegramPlayerActionRuntime.depositProofReferenceProfileVersion,
    semanticHmacSecret: config.telegramActionCapability.semanticHmacSecret,
  });
  const row = oneRow(
    (
      await database.query(CAPTURE_DRY_RUN_PROOF_SQL, [
        originInboundEventId,
        action.playerId,
        'cbe_birr',
        protectedReference.ciphertext,
        protectedReference.fingerprint,
        protectedReference.masked,
        protectedReference.keyVersion,
        config.telegramPlayerActionRuntime.depositProofReferenceProfileVersion,
        semanticHmac,
      ])
    ).rows,
  );
  if (
    typeof row.deposit_proof_request_id !== 'string' ||
    !UUID_PATTERN.test(row.deposit_proof_request_id) ||
    row.provider_code !== 'cbe_birr' ||
    row.proof_status !== 'proof_received' ||
    !(row.submitted_at instanceof Date) ||
    Number.isNaN(row.submitted_at.getTime()) ||
    typeof row.request_replayed !== 'boolean'
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }

  return {
    version: 1,
    outcome: 'deposit_proof_received',
    proofToken: encodeTelegramCapabilityId(row.deposit_proof_request_id),
    providerCode: 'cbe_birr',
    providerName: 'CBE Birr',
    proofStatus: 'proof_received',
    financialMode: 'dry_run',
  };
}

function cbeBirrNoMoneyRouteEnabled(config: EnabledPlayerActionConfig): boolean {
  return (
    config.telegramPlayerActionRuntime.deploymentTarget === 'production' &&
    config.financialActionsMode === 'live' &&
    config.telegramPlayerActionRuntime.cbeBirrBoundNoMoneyProductionEnabled
  );
}

async function handleCbeBirrDryRunInstruction(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'cbe_birr_dry_run_instruction_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (!cbeBirrNoMoneyRouteEnabled(config)) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  const preview = await issueTelegramCbeBirrDryRunInstruction(
    database,
    originInboundEventId,
    action.playerId,
    config,
  );
  return {
    version: 1,
    outcome: 'cbe_birr_dry_run_instruction_preview',
    instructionToken: preview.instructionToken,
    expiresAt: preview.expiresAt,
    acceptsPayments: false,
  };
}

async function handleCbeBirrBoundDryRunProof(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<
    TelegramPrivateActionEnvelope,
    { readonly kind: 'cbe_birr_bound_dry_run_proof_command' }
  >,
  config: EnabledPlayerActionConfig,
): Promise<TelegramPrivateActionResult> {
  if (
    !cbeBirrNoMoneyRouteEnabled(config) ||
    !/^SYNTHCBE[A-Z0-9]{4,24}$/u.test(action.transactionReference)
  ) {
    return { version: 1, outcome: 'deposit_unavailable' };
  }
  return captureTelegramCbeBirrBoundProof(
    database,
    originInboundEventId,
    {
      ...action,
      kind: 'deposit_proof_command',
      providerCode: 'cbe_birr',
    },
    config,
  );
}

async function handleDepositProofStatus(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_proof_status_command' }>,
): Promise<TelegramPrivateActionResult> {
  if (!isTelegramDepositProofToken(action.proofToken)) {
    return { version: 1, outcome: 'deposit_input_invalid' };
  }
  const proofRequestId = decodeTelegramCapabilityId(action.proofToken);
  if (!proofRequestId) return { version: 1, outcome: 'deposit_input_invalid' };
  let rows: readonly unknown[];
  try {
    rows = (
      await database.query(GET_CUSTOMER_LIVE_TELEBIRR_PROOF_SQL, [
        originInboundEventId,
        proofRequestId,
      ])
    ).rows;
    if (rows.length > 0) {
      const row = oneRow(rows);
      const amountAvailable =
        typeof row.amount_minor === 'string' && /^[1-9][0-9]*$/u.test(row.amount_minor);
      if (
        Object.keys(row).length !== 6 ||
        row.live_proof_id !== proofRequestId ||
        row.provider_code !== 'telebirr' ||
        typeof row.deposit_status !== 'string' ||
        !DEPOSIT_STATUSES.has(row.deposit_status as DepositStatus) ||
        !(
          (row.amount_minor === null && row.currency_code === null) ||
          (amountAvailable && row.currency_code === 'ETB')
        ) ||
        !(row.submitted_at instanceof Date) ||
        Number.isNaN(row.submitted_at.getTime())
      ) {
        throw new TelegramPlayerActionRuntimeUnavailableError();
      }
      return {
        version: 1,
        outcome: 'telebirr_live_deposit_status',
        proofToken: action.proofToken,
        providerCode: 'telebirr',
        providerName: 'TeleBirr',
        amountMinor: amountAvailable ? (row.amount_minor as string) : null,
        currencyCode: amountAvailable ? 'ETB' : null,
        depositStatus: projectCustomerDepositStatus(row.deposit_status as DepositStatus),
        financialMode: 'live',
      };
    }

    rows = (
      await database.query(GET_CUSTOMER_DEPOSIT_PROOF_SQL, [originInboundEventId, proofRequestId])
    ).rows;
  } catch (error) {
    if (!isPgRejection(error)) throw error;
    return { version: 1, outcome: 'deposit_status_unavailable' };
  }
  if (rows.length === 0) return { version: 1, outcome: 'deposit_status_unavailable' };
  const row = oneRow(rows);
  if (
    Object.keys(row).length !== 4 ||
    row.deposit_proof_request_id !== proofRequestId ||
    (row.provider_code !== 'cbe_birr' && row.provider_code !== 'telebirr') ||
    row.proof_status !== 'proof_received' ||
    !(row.submitted_at instanceof Date) ||
    Number.isNaN(row.submitted_at.getTime())
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  // These immutable records are dry-run submissions, even if the runtime mode changes later.
  // A status read cannot promote a proof into a verified payment or a completed deposit.
  return {
    version: 1,
    outcome: 'deposit_proof_status',
    proofToken: action.proofToken,
    providerCode: row.provider_code,
    providerName: row.provider_code === 'cbe_birr' ? 'CBE Birr' : 'TeleBirr',
    proofStatus: 'proof_received',
    financialMode: 'dry_run',
  };
}

async function handleDepositStatus(
  database: TelegramPlayerActionDatabase,
  originInboundEventId: string,
  action: Extract<TelegramPrivateActionEnvelope, { readonly kind: 'deposit_status_command' }>,
): Promise<TelegramPrivateActionResult> {
  const depositIntentId = decodeTelegramCapabilityId(action.depositToken);
  if (!depositIntentId) return { version: 1, outcome: 'deposit_input_invalid' };
  const row = oneRow(
    (await database.query(GET_CUSTOMER_DEPOSIT_SQL, [originInboundEventId, depositIntentId])).rows,
  );
  if (
    row.deposit_intent_id !== depositIntentId ||
    typeof row.expected_amount_minor !== 'string' ||
    !/^[1-9][0-9]*$/u.test(row.expected_amount_minor) ||
    row.currency_code !== 'ETB' ||
    typeof row.deposit_status !== 'string' ||
    !DEPOSIT_STATUSES.has(row.deposit_status as DepositStatus) ||
    !(row.created_at instanceof Date) ||
    Number.isNaN(row.created_at.getTime()) ||
    !(row.updated_at instanceof Date) ||
    Number.isNaN(row.updated_at.getTime())
  ) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  return {
    version: 1,
    outcome: 'deposit_status',
    amountMinor: row.expected_amount_minor,
    currencyCode: 'ETB',
    depositStatus: projectCustomerDepositStatus(row.deposit_status as DepositStatus),
  };
}

export function isTelegramPlayerActionRuntimeEnabled(
  config: ApiConfig,
): config is EnabledPlayerActionConfig {
  return (
    config.telegramActionChannel.enabled &&
    config.telegramActionCapability.enabled &&
    config.telegramPlayerActionRuntime.enabled
  );
}

export function createTelegramPlayerActionPoolConfig(
  config: EnabledPlayerActionConfig['telegramPlayerActionRuntime'],
): PoolConfig {
  return {
    application_name: 'fetanagent-player-actions',
    connectionTimeoutMillis: 5_000,
    database: config.connection.database,
    host: config.connection.host,
    idleTimeoutMillis: 10_000,
    idle_in_transaction_session_timeout: 5_000,
    lock_timeout: 1_000,
    max: 2,
    min: 0,
    password: config.connection.password,
    port: config.connection.port,
    query_timeout: 5_000,
    ssl: { rejectUnauthorized: true },
    statement_timeout: 5_000,
    user: config.connection.user,
  };
}

export function createPostgresTelegramPlayerActionRuntime(
  config: ApiConfig,
  database?: TelegramPlayerActionDatabase,
): PostgresTelegramPlayerActionRuntime {
  if (!isTelegramPlayerActionRuntimeEnabled(config)) {
    throw new TelegramPlayerActionRuntimeUnavailableError();
  }
  const pgPool = database
    ? undefined
    : new Pool(createTelegramPlayerActionPoolConfig(config.telegramPlayerActionRuntime));
  const pool: TelegramPlayerActionDatabase = database ?? {
    async query(query, values) {
      const result = await pgPool!.query(query, [...values]);
      return { rows: result.rows as readonly unknown[] };
    },
    async end() {
      await pgPool!.end();
    },
  };
  const nonceStore = new PostgresTelegramPrivateActionNonceStore({
    query: (query, values) => pool.query(query, values),
  });
  let closePromise: Promise<void> | undefined;

  return {
    nonceStore,
    async handle(action, rawBody) {
      try {
        if (action.kind === 'onewin_media_binding_lookup') {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinMediaReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          const binding = await getLeasedOnewinMediaBinding(
            pool,
            action.updateId,
            action.leaseToken,
          );
          return {
            version: 1,
            outcome: 'onewin_media_binding',
            providerCode: binding?.providerCode ?? null,
            sessionToken: binding ? encodeTelegramCapabilityId(binding.paymentSessionId) : null,
          };
        }
        if (action.kind === 'onewin_media_claim') {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinMediaReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          return await handleOnewinMediaClaim(pool);
        }
        if (
          action.kind === 'onewin_media_reference_candidate' ||
          action.kind === 'onewin_media_cbe_bank_v2_candidate' ||
          action.kind === 'onewin_combined_media_reference_candidate' ||
          action.kind === 'onewin_combined_media_cbe_bank_v2_candidate'
        ) {
          const combined = action.kind.startsWith('onewin_combined_');
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            config.financialActionsMode !== 'live' ||
            !(await onewinProofReady(pool)) ||
            !(await onewinMediaReady(pool)) ||
            (combined && !(await onewinCombinedMediaReady(pool)))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          return combined
            ? await handleOnewinCombinedLeasedMediaCandidate(
                pool,
                action as Extract<
                  TelegramPrivateActionEnvelope,
                  {
                    readonly kind:
                      | 'onewin_combined_media_reference_candidate'
                      | 'onewin_combined_media_cbe_bank_v2_candidate';
                  }
                >,
                config,
              )
            : await handleOnewinLeasedMediaCandidate(
                pool,
                action as Extract<
                  TelegramPrivateActionEnvelope,
                  {
                    readonly kind:
                      'onewin_media_reference_candidate' | 'onewin_media_cbe_bank_v2_candidate';
                  }
                >,
                config,
              );
        }
        if (action.kind === 'deposit_media_enqueue') {
          return await handleDepositMediaEnqueue(pool, action, config);
        }
        if (action.kind === 'deposit_media_claim') {
          return await handleDepositMediaClaim(pool);
        }
        if (action.kind === 'deposit_media_complete') {
          return await handleDepositMediaComplete(pool, action);
        }
        if (action.kind === 'receiver_sms_screenshot_reference_probe') {
          return await probeReceiverSmsScreenshotReference(pool, action, config);
        }
        if (action.kind === 'deposit_outcome_claim') {
          return await handleDepositOutcomeClaim(pool);
        }
        if (action.kind === 'onewin_outcome_claim') {
          if (!(await onewinOutcomeReady(pool)))
            return { version: 1, outcome: 'onewin_outcome_none' };
          return await handleOnewinOutcomeClaim(pool);
        }
        if (action.kind === 'player_validation_outcome_claim') {
          return await handlePlayerValidationOutcomeClaim(pool);
        }
        if (action.kind === 'referral_notification_claim') {
          return await handleReferralNotificationClaim(pool);
        }
        if (action.kind === 'payment_instruction_record') {
          return await handlePaymentInstructionRecord(pool, action);
        }
        if (action.kind === 'payment_instruction_expiry_claim') {
          return await handlePaymentInstructionExpiryClaim(pool);
        }
        if (action.kind === 'payment_instruction_expiry_complete') {
          return await handlePaymentInstructionExpiryComplete(pool, action);
        }
        if (action.kind === 'deposit_outcome_complete') {
          return await handleDepositOutcomeComplete(pool, action);
        }
        if (action.kind === 'onewin_outcome_complete') {
          if (!(await onewinOutcomeReady(pool)))
            return { version: 1, outcome: 'onewin_outcome_completed', accepted: false };
          return await handleOnewinOutcomeComplete(pool, action);
        }
        if (action.kind === 'player_validation_outcome_complete') {
          return await handlePlayerValidationOutcomeComplete(pool, action);
        }
        if (action.kind === 'referral_notification_complete') {
          return await handleReferralNotificationComplete(pool, action);
        }
        if (
          action.kind === 'deposit_temporary_record' ||
          action.kind === 'deposit_temporary_cancel'
        ) {
          return await handleDepositTemporaryRecord(pool, action);
        }
        if (action.kind === 'deposit_temporary_cleanup_claim') {
          return await handleDepositTemporaryCleanupClaim(pool);
        }
        if (action.kind === 'deposit_temporary_cleanup_complete') {
          return await handleDepositTemporaryCleanupComplete(pool, action);
        }
        if (
          (action.kind === 'cbe_birr_dry_run_instruction_command' ||
            action.kind === 'cbe_birr_bound_dry_run_proof_command') &&
          (!cbeBirrNoMoneyRouteEnabled(config) ||
            (action.kind === 'cbe_birr_bound_dry_run_proof_command' &&
              !/^SYNTHCBE[A-Z0-9]{4,24}$/u.test(action.transactionReference)))
        ) {
          return { version: 1, outcome: 'deposit_unavailable' };
        }
        if (action.kind === 'deposit_platform_mode_probe_command') {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinCaptureReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          const row = oneRow(
            (
              await pool.query(DEPOSIT_PLATFORM_MODE_PROBE_SQL, [
                action.telegramUserId,
                action.privateChatId,
              ])
            ).rows,
          );
          if (
            Object.keys(row).length !== 1 ||
            (row.platform_code !== 'onewin' && row.platform_code !== 'kemerbet')
          )
            throw new TelegramPlayerActionRuntimeUnavailableError();
          return { version: 1, outcome: 'deposit_platform_mode', platformCode: row.platform_code };
        }
        if (action.kind === 'onewin_capture_probe_command') {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinCaptureReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          // This query must not record or consume the update: the text action will use it.
          const row = oneRow(
            (
              await pool.query(
                'select app.probe_telegram_onewin_capture($1::bigint, $2::bigint) as active',
                [action.telegramUserId, action.privateChatId],
              )
            ).rows,
          );
          if (Object.keys(row).length !== 1 || typeof row.active !== 'boolean')
            throw new TelegramPlayerActionRuntimeUnavailableError();
          return { version: 1, outcome: 'onewin_capture_probe', active: row.active };
        }
        if (action.kind === 'onewin_payment_session_probe_command') {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinCaptureReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
          const row = oneRow(
            (
              await pool.query(ONEWIN_PAYMENT_SESSION_PROBE_SQL, [
                action.telegramUserId,
                action.privateChatId,
              ])
            ).rows,
          );
          if (Object.keys(row).length !== 1 || typeof row.active !== 'boolean')
            throw new TelegramPlayerActionRuntimeUnavailableError();
          return { version: 1, outcome: 'onewin_payment_session_probe', active: row.active };
        }
        if (action.kind === 'onewin_payment_session_descriptor_command') {
          // This descriptor runs for every private text while 1win routing is enabled.
          // The protected SQL function itself checks authority; avoid a second DB query
          // on the existing KemerBet text path. Startup health retains the grant preflight.
          if (!config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled) {
            const guard = oneRow((await pool.query(ONEWIN_INERT_SESSION_GUARD_SQL, [])).rows);
            if (
              Object.keys(guard).length !== 3 ||
              typeof guard.sessions_present !== 'boolean' ||
              typeof guard.descriptor_ready !== 'boolean' ||
              typeof guard.kemerbet_select_ready !== 'boolean'
            )
              throw new TelegramPlayerActionRuntimeUnavailableError();
            if (!guard.sessions_present)
              return {
                version: 1,
                outcome: 'onewin_payment_session_descriptor',
                status: 'none',
                platformCode: 'kemerbet',
                sessionToken: null,
                providerCode: null,
                paymentDeadline: null,
              };
            if (!guard.descriptor_ready) return { version: 1, outcome: 'onewin_unavailable' };
          }
          const row = oneRow(
            (
              await pool.query(
                config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled
                  ? ONEWIN_EVENT_PAYMENT_SESSION_DESCRIPTOR_SQL
                  : ONEWIN_PAYMENT_SESSION_DESCRIPTOR_SQL,
                [
                  action.telegramUserId,
                  action.privateChatId,
                  ...(config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled
                    ? [action.updateId]
                    : []),
                ],
              )
            ).rows,
          );
          if (
            Object.keys(row).length !== 5 ||
            (row.platform_code !== 'onewin' && row.platform_code !== 'kemerbet')
          )
            throw new TelegramPlayerActionRuntimeUnavailableError();
          // Keep the existing KemerBet path at one descriptor query. Combined
          // parent state takes precedence over its selected legacy child session.
          const combinedDescriptorAccess =
            row.platform_code === 'onewin' &&
            config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled
              ? await onewinCombinedDescriptorAccess(pool)
              : { installed: false, ready: false };
          if (combinedDescriptorAccess.installed && !combinedDescriptorAccess.ready)
            return { version: 1, outcome: 'onewin_unavailable' };
          if (combinedDescriptorAccess.ready) {
            const combined = oneRow(
              (
                await pool.query(ONEWIN_COMBINED_DESCRIPTOR_SQL, [
                  action.telegramUserId,
                  action.privateChatId,
                ])
              ).rows,
            );
            if (
              Object.keys(combined).length !== 4 ||
              (combined.platform_code !== 'onewin' && combined.platform_code !== 'kemerbet')
            )
              throw new TelegramPlayerActionRuntimeUnavailableError();
            if (combined.status !== 'none') {
              if (
                !['active', 'proof_pending', 'expired_review', 'correction_pending'].includes(
                  String(combined.status),
                ) ||
                typeof combined.request_id !== 'string' ||
                !UUID_PATTERN.test(combined.request_id) ||
                !(combined.payment_deadline_at instanceof Date) ||
                Number.isNaN(combined.payment_deadline_at.getTime())
              )
                throw new TelegramPlayerActionRuntimeUnavailableError();
              return {
                version: 1,
                outcome: 'onewin_payment_session_descriptor',
                status: `combined_${combined.status}` as
                  | 'combined_active'
                  | 'combined_proof_pending'
                  | 'combined_expired_review'
                  | 'combined_correction_pending',
                platformCode: 'onewin',
                sessionToken: null,
                providerCode: null,
                requestToken: encodeTelegramCapabilityId(combined.request_id),
                paymentDeadline: combined.payment_deadline_at.toISOString(),
              };
            }
            if (combined.request_id !== null || combined.payment_deadline_at !== null)
              throw new TelegramPlayerActionRuntimeUnavailableError();
          }
          if (row.status === 'none') {
            if (
              row.payment_session_id !== null ||
              row.provider_code !== null ||
              row.payment_deadline_at !== null
            )
              throw new TelegramPlayerActionRuntimeUnavailableError();
            return {
              version: 1,
              outcome: 'onewin_payment_session_descriptor',
              status: 'none',
              platformCode: row.platform_code,
              sessionToken: null,
              providerCode: null,
              paymentDeadline: null,
            };
          }
          if (
            row.status !== 'active' &&
            row.status !== 'proof_pending' &&
            row.status !== 'expired_review' &&
            row.status !== 'correction_pending'
          )
            throw new TelegramPlayerActionRuntimeUnavailableError();
          if (
            typeof row.payment_session_id !== 'string' ||
            !UUID_PATTERN.test(row.payment_session_id) ||
            (row.provider_code !== 'telebirr' &&
              row.provider_code !== 'cbe_birr' &&
              row.provider_code !== 'cbe_bank') ||
            !(row.payment_deadline_at instanceof Date) ||
            Number.isNaN(row.payment_deadline_at.getTime())
          )
            throw new TelegramPlayerActionRuntimeUnavailableError();
          return {
            version: 1,
            outcome: 'onewin_payment_session_descriptor',
            status: row.status,
            platformCode: row.platform_code,
            sessionToken: encodeTelegramCapabilityId(row.payment_session_id),
            providerCode: row.provider_code,
            paymentDeadline: row.payment_deadline_at.toISOString(),
          };
        }
        if (
          action.kind === 'onewin_menu_command' ||
          action.kind === 'onewin_platform_select_command' ||
          action.kind === 'onewin_user_id_begin_command' ||
          action.kind === 'onewin_saved_user_id_change_begin_command' ||
          action.kind === 'onewin_user_id_text_command' ||
          action.kind === 'onewin_payment_method_command' ||
          action.kind === 'onewin_payment_reference_command' ||
          action.kind === 'onewin_cbe_bank_v2_command' ||
          action.kind === 'onewin_media_enqueue' ||
          action.kind === 'onewin_combined_start_command' ||
          action.kind === 'onewin_combined_reference_command' ||
          action.kind === 'onewin_combined_cbe_bank_v2_command' ||
          action.kind === 'onewin_combined_media_enqueue'
        ) {
          if (
            !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled ||
            !(await onewinCaptureReady(pool))
          )
            return { version: 1, outcome: 'onewin_unavailable' };
        }
        if (
          action.kind === 'kemerbet_platform_select_command' &&
          !config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled
        ) {
          const guard = oneRow((await pool.query(ONEWIN_INERT_SESSION_GUARD_SQL, [])).rows);
          if (
            Object.keys(guard).length !== 3 ||
            guard.sessions_present !== true ||
            guard.kemerbet_select_ready !== true
          )
            return { version: 1, outcome: 'onewin_unavailable' };
        }
        if (
          action.kind === 'kemerbet_platform_select_command' &&
          config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled &&
          !(await onewinCaptureReady(pool))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        if (action.kind === 'onewin_saved_user_id_change_begin_command') {
          const row = oneRow((await pool.query(ONEWIN_SAVED_USER_ID_CHANGE_READY_SQL, [])).rows);
          if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
            throw new TelegramPlayerActionRuntimeUnavailableError();
          if (!row.ready) return { version: 1, outcome: 'onewin_unavailable' };
        }
        if (
          action.kind === 'onewin_payment_method_command' &&
          (config.financialActionsMode !== 'live' ||
            !(await onewinAdmissionReady(pool)) ||
            !(await onewinProofReady(pool)) ||
            !(await onewinMediaReady(pool)))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        if (
          (action.kind === 'onewin_payment_reference_command' ||
            action.kind === 'onewin_cbe_bank_v2_command' ||
            action.kind === 'onewin_media_enqueue') &&
          (config.financialActionsMode !== 'live' || !(await onewinProofReady(pool)))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        if (action.kind === 'onewin_media_enqueue' && !(await onewinMediaReady(pool)))
          return { version: 1, outcome: 'onewin_unavailable' };
        if (
          action.kind === 'onewin_combined_start_command' &&
          (config.financialActionsMode !== 'live' ||
            !(await onewinCombinedAdmissionReady(pool)) ||
            !(await onewinProofReady(pool)))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        if (
          (action.kind === 'onewin_combined_reference_command' ||
            action.kind === 'onewin_combined_cbe_bank_v2_command') &&
          (config.financialActionsMode !== 'live' ||
            !(await onewinCombinedProofReady(pool)) ||
            !(await onewinProofReady(pool)))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        if (action.kind === 'onewin_combined_cbe_bank_v2_command') {
          const row = oneRow((await pool.query(ONEWIN_COMBINED_V2_FOLLOWUP_READY_SQL, [])).rows);
          if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
            throw new TelegramPlayerActionRuntimeUnavailableError();
          if (!row.ready) return { version: 1, outcome: 'onewin_unavailable' };
        }
        if (action.kind === 'onewin_combined_reference_command' && action.proofKind === 'text') {
          const row = oneRow(
            (await pool.query(ONEWIN_COMBINED_REFERENCE_FOLLOWUP_READY_SQL, [])).rows,
          );
          if (Object.keys(row).length !== 1 || typeof row.ready !== 'boolean')
            throw new TelegramPlayerActionRuntimeUnavailableError();
          if (!row.ready) return { version: 1, outcome: 'onewin_unavailable' };
        }
        if (
          action.kind === 'onewin_combined_media_enqueue' &&
          (config.financialActionsMode !== 'live' ||
            !(await onewinCombinedMediaReady(pool)) ||
            !(await onewinMediaReady(pool)))
        )
          return { version: 1, outcome: 'onewin_unavailable' };
        const inboundEventId = await recordInbound(
          pool,
          action,
          rawBody,
          config.telegramPlayerActionRuntime.payloadHmacSecret,
        );
        switch (action.kind) {
          case 'onewin_platform_select_command': {
            const row = oneRow(
              (await pool.query(ONEWIN_SELECT_PLATFORM_SQL, [inboundEventId])).rows,
            );
            if (
              Object.keys(row).length !== 2 ||
              row.platform_code !== 'onewin' ||
              typeof row.already_processed !== 'boolean'
            )
              throw new TelegramPlayerActionRuntimeUnavailableError();
            return await getOnewinMenu(pool, inboundEventId);
          }
          case 'kemerbet_platform_select_command': {
            const row = oneRow(
              (await pool.query(KEMERBET_SELECT_PLATFORM_SQL, [inboundEventId])).rows,
            );
            if (
              Object.keys(row).length !== 3 ||
              ![
                'none',
                'cancelled',
                'selected_with_pending_onewin',
                'blocked_correction',
                'blocked_payment_session',
              ].includes(String(row.state)) ||
              (row.platform_code !== 'onewin' && row.platform_code !== 'kemerbet') ||
              typeof row.already_processed !== 'boolean' ||
              ['none', 'cancelled', 'selected_with_pending_onewin'].includes(String(row.state)) !==
                (row.platform_code === 'kemerbet')
            )
              throw new TelegramPlayerActionRuntimeUnavailableError();
            return {
              version: 1,
              outcome: 'kemerbet_platform_selected',
              state: row.state as
                | 'none'
                | 'cancelled'
                | 'selected_with_pending_onewin'
                | 'blocked_correction'
                | 'blocked_payment_session',
              platformCode: row.platform_code,
              alreadyProcessed: row.already_processed,
            };
          }
          case 'onewin_menu_command':
            return await getOnewinMenu(pool, inboundEventId);
          case 'onewin_user_id_begin_command':
            return await beginOnewinUserIdCapture(pool, inboundEventId);
          case 'onewin_saved_user_id_change_begin_command':
            return await beginOnewinUserIdCapture(pool, inboundEventId, true);
          case 'onewin_user_id_text_command':
            return await submitOnewinUserId(pool, inboundEventId, action.userId, config);
          case 'onewin_payment_method_command':
            return await admitOnewinPaymentMethod(
              pool,
              inboundEventId,
              action.providerCode,
              config,
            );
          case 'onewin_payment_reference_command':
            return await handleOnewinPaymentReference(pool, inboundEventId, action, config);
          case 'onewin_cbe_bank_v2_command':
            return await handleOnewinCbeBankV2Proof(pool, inboundEventId, action, config);
          case 'onewin_media_enqueue':
            return await handleOnewinMediaEnqueue(pool, inboundEventId, action);
          case 'onewin_combined_start_command':
            return await admitOnewinCombinedRequest(pool, inboundEventId, config);
          case 'onewin_combined_reference_command':
            return await handleOnewinCombinedPaymentReference(pool, inboundEventId, action, config);
          case 'onewin_combined_cbe_bank_v2_command':
            return await handleOnewinCombinedCbeBankV2Proof(pool, inboundEventId, action, config);
          case 'onewin_combined_media_enqueue':
            return await handleOnewinCombinedMediaEnqueue(pool, inboundEventId, action);
          case 'root_menu':
            return await handleRootMenu(pool, inboundEventId, config, action.referralCode);
          case 'referral_overview_command':
            return await handleReferralOverview(pool, inboundEventId);
          case 'referral_payout_preview_command':
            return await handleReferralPreview(pool, inboundEventId);
          case 'referral_payout_confirm_command':
            return await handleReferralRequest(pool, inboundEventId, action.confirmationToken);
          case 'save_player_selection_command':
            return await handleSavePlayerSelection(pool, inboundEventId, action);
          case 'player_validation_request_command':
            return await handlePlayerValidationRequest(pool, inboundEventId, action);
          case 'saved_telebirr_destination_command':
            return await handleSavedTelebirrDestination(pool, inboundEventId, action, config);
          case 'saved_cbe_sms_destination_command':
            return await handleSavedCbeSmsDestination(pool, inboundEventId, config);
          case 'saved_combined_destination_command':
            return await handleSavedCombinedDestination(pool, inboundEventId, action, config);
          case 'saved_telebirr_proof_command':
            return await handleSavedTelebirrProof(pool, inboundEventId, action, config);
          case 'saved_receiver_sms_proof_command':
            return await handleSavedReceiverSmsProof(pool, inboundEventId, action, config);
          case 'saved_cbe_bank_proof_command':
            return await handleSavedCbeBankProof(pool, inboundEventId, action, config);
          case 'cbe_bank_v2_proof_command':
            return await handleCbeBankV2Proof(pool, inboundEventId, action, config);
          case 'player_registration_callback':
            return await handleCallback(pool, inboundEventId, action, config);
          case 'player_id_text':
            return await handlePlayerId(pool, inboundEventId, action, config);
          case 'telebirr_deposit_destination_command':
            return await handleTelebirrDestination(pool, inboundEventId, action, config);
          case 'deposit_intent_command':
            return await handleDepositIntent(pool, inboundEventId, action, config);
          case 'deposit_reference_command':
            return await handleDepositReference(pool, inboundEventId, action, config);
          case 'deposit_proof_command':
            return await handleDepositProof(pool, inboundEventId, action, config);
          case 'cbe_birr_dry_run_instruction_command':
            return await handleCbeBirrDryRunInstruction(pool, inboundEventId, action, config);
          case 'cbe_birr_bound_dry_run_proof_command':
            return await handleCbeBirrBoundDryRunProof(pool, inboundEventId, action, config);
          case 'deposit_proof_status_command':
            return await handleDepositProofStatus(pool, inboundEventId, action);
          case 'deposit_status_command':
            return await handleDepositStatus(pool, inboundEventId, action);
        }
      } catch (error) {
        if (
          (isOnewinBoundMethodConflict(error) ||
            (isPgRejection(error) &&
              isRecord(error) &&
              error.message === 'This payment needs Support review. Keep your receipt.')) &&
          (action.kind === 'onewin_combined_reference_command' ||
            action.kind === 'onewin_combined_cbe_bank_v2_command' ||
            action.kind === 'onewin_combined_media_reference_candidate' ||
            action.kind === 'onewin_combined_media_cbe_bank_v2_candidate')
        )
          return { version: 1, outcome: 'onewin_payment_proof_invalid' };
        // The Owner may switch a method Off between the read-only presentation
        // snapshot and the authoritative SQL capture/session gate. That SQL
        // exception rolls back its call, so project the same unavailable reply.
        if (isOwnerDepositOffRejection(error))
          return { version: 1, outcome: 'deposit_unavailable' };
        if (error instanceof TelegramPlayerActionRuntimeUnavailableError) throw error;
        throw new TelegramPlayerActionRuntimeUnavailableError();
      }
    },
    async ready() {
      try {
        const catalogReady = await playerActionCatalogPreflightPassed(
          pool,
          config.telegramPlayerActionRuntime.routineTelebirrCandidateProductionEnabled,
          // Permit only the exact candidate grant during the gate-off handoff.
          true,
          config.telegramPlayerActionRuntime.cbeBirrBoundNoMoneyProductionEnabled,
          config.telegramPlayerActionRuntime.receiverSmsCandidateProductionEnabled,
          true,
          Boolean(config.telegramPlayerActionRuntime.cbeBankCandidateEnabled),
          true,
        );
        if (!catalogReady) return false;
        if (
          config.telegramPlayerActionRuntime.onewinCustomerFlowEnabled &&
          !(await onewinCaptureReady(pool))
        )
          return false;
        if (config.financialActionsMode === 'live') {
          // The catalog requires the hardened function to exist. Its grant may
          // be absent during the predecessor handoff; proof intake then fails
          // closed while readiness stays available for the release.
          await ownerPaymentMethodEnabled(pool, 'telebirr');
        }
        return true;
      } catch {
        return false;
      }
    },
    close() {
      closePromise ??= pool.end();
      return closePromise;
    },
  };
}
