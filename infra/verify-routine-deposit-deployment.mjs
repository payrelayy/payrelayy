import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const run = promisify(execFile);

const [
  protocol,
  windowsConfig,
  windowsEntry,
  windowsLaunchChannel,
  windowsLauncher,
  windowsStore,
  localDeposit,
  worker,
  creditBoundary,
  creditAdapter,
  bridgeConfig,
  bridgeApplication,
  bridgeHandler,
  bridgeRuntime,
  bridgeServer,
  caddyfile,
  productionCompose,
  routineOverlay,
  deployHelper,
  productionWorkflow,
  poolerBanRecoveryWorkflow,
  reviewLoginRecoveryWorkflow,
  transportActivationWorkflow,
  financialActivationWorkflow,
  financialStopWorkflow,
  qualityWorkflow,
  migration,
  modalMigration,
  financialBoundaryMigration,
  workerLivenessMigration,
  offlineQueueMigration,
  liveNoMoneyPollMigration,
  isolationMigration,
  isolatedRecoveryMigration,
  releaseDrainMigration,
  activateSql,
  stoppedRestoreSql,
  cbeStoppedResumeSql,
  disableSql,
  financialActivateSql,
  financialStopSql,
  packageBuilder,
  localPreparation,
  releaseLauncher,
] = await Promise.all([
  read('packages/agent-platform-companion-execution-contracts/src/routine-deposit.ts'),
  read('apps/windows-companion/src/config.ts'),
  read('apps/windows-companion/src/index.ts'),
  read('apps/windows-companion/src/launch-proof-channel.ts'),
  read('apps/windows-companion/src/routine-deposit-launcher-cli.ts'),
  read('apps/windows-companion/src/routine-deposit-http-store.ts'),
  read('apps/windows-companion/src/local-kemerbet-deposit.ts'),
  read('apps/windows-companion/src/routine-deposit-worker.ts'),
  read('apps/windows-companion/src/kemerbet-credit-boundary.ts'),
  read('apps/windows-companion/src/kemerbet-companion-credit-adapter.ts'),
  read('apps/companion-device-bridge/src/config.ts'),
  read('apps/companion-device-bridge/src/application.ts'),
  read('apps/companion-device-bridge/src/routine-deposit-handler.ts'),
  read('apps/companion-device-bridge/src/routine-postgres-runtime.ts'),
  read('apps/companion-device-bridge/src/server.ts'),
  read('infra/gateway/Caddyfile'),
  read('infra/compose.production.yaml'),
  read('infra/compose.production.routine-deposits.yaml'),
  read('infra/operations/fetanagent-production-deploy-helper.sh'),
  read('.github/workflows/production-runtime.yml'),
  read('.github/workflows/production-routine-pooler-ban-recovery.yml'),
  read('.github/workflows/production-routine-review-login-recovery.yml'),
  read('.github/workflows/production-routine-deposit-transport-activation.yml'),
  read('.github/workflows/production-routine-financial-activate.yml'),
  read('.github/workflows/production-routine-financial-stop.yml'),
  read('.github/workflows/quality.yml'),
  read('supabase/migrations/20261005090000_routine_telebirr_execution_broker.sql'),
  read('supabase/migrations/20261030011403_routine_success_modal_confirmation.sql'),
  read('supabase/migrations/20261009200332_routine_telebirr_financial_activation_boundary.sql'),
  read('supabase/migrations/20261010012000_routine_telebirr_worker_liveness_stop.sql'),
  read('supabase/migrations/20261013103229_routine_telebirr_offline_verified_queue.sql'),
  read('supabase/migrations/20261009210922_routine_no_money_poll_yields_during_live_deposits.sql'),
  read('supabase/migrations/20261024083926_isolate_uncertain_routine_credits.sql'),
  read('supabase/migrations/20261024085932_allow_isolated_review_recovery.sql'),
  read('supabase/migrations/20261102151000_routine_deposit_release_drain.sql'),
  read('infra/sql/production-routine-deposit-activate.sql'),
  read('infra/sql/production-stopped-sms-runtime-restore.sql'),
  read('infra/sql/production-receiver-sms-cbe-stopped-resume.sql'),
  read('infra/sql/production-routine-deposit-disable.sql'),
  read('infra/sql/production-routine-financial-activate.sql'),
  read('infra/sql/production-routine-financial-stop.sql'),
  read('scripts/build-windows-companion-package.ps1'),
  read('infra/operations/prepare-windows-companion-routine-local.ps1'),
  read('apps/windows-companion/release/Start FetanAgent Automatic Deposits.ps1'),
]);

const route = '/v3/companion/device/routine-deposits:command';
const mode = 'windows_companion_routine_deposit_execution_v1';
const capability = 'kemerbet.deposit.submit.verified_receipt_amount.routine.v1';
for (const source of [
  isolationMigration,
  isolatedRecoveryMigration,
  activateSql,
  stoppedRestoreSql,
  cbeStoppedResumeSql,
  reviewLoginRecoveryWorkflow,
]) {
  assert.match(source, /routine_review_isolated/u);
}
for (const source of [protocol, migration]) {
  assert.match(source, new RegExp(mode, 'u'));
  assert.match(source, new RegExp(capability.replaceAll('.', '\\.'), 'u'));
}
// PostgreSQL 17 gives a non-superuser CREATEROLE creator ADMIN on each new role.
// A redundant self-grant broke the first managed-production broker migration.
assert.doesNotMatch(migration, /grant\s+fetanagent_routine_deposit_broker\s+to\s+postgres\b/iu);
assert.match(windowsStore, /ROUTINE_DEPOSIT_PROTOCOL_MODE/u);
assert.match(windowsStore, /ROUTINE_DEPOSIT_CAPABILITY/u);
assert.match(bridgeHandler, /decodeRoutineDepositCommand/u);
assert.match(bridgeHandler, /protocolMode: ROUTINE_DEPOSIT_PROTOCOL_MODE/u);
for (const source of [protocol, caddyfile]) {
  assert.match(source, new RegExp(route, 'u'));
}
for (const source of [windowsStore, bridgeApplication, bridgeServer]) {
  assert.match(source, /ROUTINE_DEPOSIT_COMMAND_PATH/u);
}
assert.doesNotMatch(protocol, /deposit\.submit\.25etb\.v2/u);

assert.match(windowsConfig, /executionV2Enabled && routineDepositsEnabled/u);
assert.match(windowsConfig, /financial execution modes are mutually exclusive/u);
assert.match(windowsEntry, /deliverCompanionRoutineLaunchProofAndAwaitPermit/u);
assert.match(windowsEntry, /createRoutineDepositHttpStore/u);
assert.match(windowsEntry, /startRoutineDepositQueue/u);
assert.match(windowsEntry, /process\.once\('disconnect', onParentDisconnect\)/u);
assert.match(windowsLaunchChannel, /FETANAGENT_ROUTINE_LAUNCH_PERMIT_V1\|/u);
assert.match(windowsLaunchChannel, /FETANAGENT_ROUTINE_LAUNCH_PERMIT_ACK_V1\|/u);
assert.match(windowsLauncher, /verifyWindowsCompanionInstallationTree/u);
assert.match(windowsLauncher, /verifyCompanionLaunchProof/u);
assert.match(windowsLauncher, /startedAtMs < childStartedAt/u);
assert.match(windowsLauncher, /INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED: 'true'/u);
assert.match(windowsLauncher, /routinePlayerValidationEnabled: playerFindFlag === 'true'/u);
assert.match(windowsLauncher, /INTERNAL_COMPANION_ROUTINE_PLAYER_VALIDATION_ENABLED: 'true'/u);
assert.match(windowsLauncher, /routinePlayerIdleProbeV2Enabled: idleProbeFlag === 'true'/u);
assert.match(
  windowsLauncher,
  /INTERNAL_COMPANION_PLAYER_VALIDATION_IDLE_PROBE_V2_ENABLED: 'true'/u,
);
assert.match(windowsLauncher, /idleProbeFlag === 'true' && playerFindFlag !== 'true'/u);
assert.match(windowsLauncher, /stdio: \['ignore', 'inherit', 'inherit', 'ipc'\]/u);
assert.match(windowsStore, /verifySignedRoutineDepositResponse/u);
assert.match(windowsStore, /redirect: 'error'/u);
assert.match(windowsStore, /It never retries a fence or/u);
assert.match(windowsStore, /requestBody = JSON\.stringify/u);
assert.match(windowsStore, /value\.operation === 'record_dispatch' \|\|/u);
assert.match(windowsStore, /value\.operation === 'confirm_modal' \|\|/u);
assert.match(windowsStore, /value\.operation === 'reconcile' \|\|/u);
assert.match(windowsStore, /value\.operation === 'complete'/u);
assert.match(windowsStore, /attempt <= \(replayable \? 2 : 1\)/u);
assert.match(windowsStore, /same_signed_request_retry/u);

assert.match(localDeposit, /Transfer Successful!/u);
assert.match(localDeposit, /const expectedCredits = exactAmountRenderings\(amountMinor\)\.map/u);
assert.match(localDeposit, /Player Balance \+\$\{amount\} ETB Success/u);
assert.match(
  localDeposit,
  /exactKemerBetAmountInputMatches\(await amount\.inputValue\(\), amountMinor\)/u,
);
assert.match(localDeposit, /exactPlayerCreditMatch: true/u);
assert.match(creditBoundary, /dispatch\.exactPlayerCreditMatch !== true/u);
assert.match(creditAdapter, /projectKemerBetDispatchObservation\(dispatch\)/u);
assert.match(worker, /await creditAdapter\.submitOnce\(prepared,/u);
assert.match(worker, /await options\.store\.fenceFinalAction\(selected\)/u);
assert.match(worker, /await options\.store\.recordDispatch\(selected, submission\.dispatch\)/u);
assert.match(worker, /await options\.store\.confirmModal/u);
assert.doesNotMatch(worker, /await options\.session\.scanRoutineDepositHistory/u);
assert.doesNotMatch(worker, /await options\.store\.completeConfirmed/u);
assert.match(bridgeRuntime, /execute_agent_platform_routine_deposit_modal_confirmation/u);
assert.match(
  modalMigration,
  /create function app\.execute_agent_platform_routine_deposit_modal_confirmation/u,
);
assert.match(modalMigration, /agent_transfer_success_modal_confirmed/u);
assert.match(modalMigration, /dispatch\.recorded_at >= cutover\.recorded_at/u);

assert.match(bridgeConfig, /COMPANION_ROUTINE_DEPOSIT_DATABASE_ROLE/u);
assert.match(bridgeConfig, /COMPANION_ROUTINE_DEPOSIT_DATABASE_URL_FILE/u);
assert.match(bridgeConfig, /executionEnabled && routineEnabled/u);
assert.match(bridgeHandler, /noMoneySigner/u);
assert.match(bridgeHandler, /executionSigner/u);
assert.match(bridgeHandler, /createDormantRoutineDepositHandler/u);
assert.match(bridgeRuntime, /max: 1/u);
assert.match(bridgeRuntime, /current_user = 'fetanagent_routine_deposit_broker_runtime'/u);
assert.match(bridgeRuntime, /count\(\*\) = 1/u);
assert.match(bridgeRuntime, /not membership\.set_option/u);
assert.match(bridgeRuntime, /no_app_relation_privileges/u);

assert.doesNotMatch(productionCompose, /INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED/u);
assert.match(routineOverlay, /INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED: 'true'/u);
assert.match(routineOverlay, /companion_routine_deposit_database_url/u);
assert.match(routineOverlay, /companion-bridge-runtime-manifest\.v3\.json/u);
assert.match(routineOverlay, /production-routine-execution-signer\.pkcs8\.der/u);
assert.doesNotMatch(
  routineOverlay,
  /file: \/etc\/fetanagent\/companion-execution-secrets\/production-execution-signer\.pkcs8\.der/u,
);
assert.match(deployHelper, /ROUTINE_DEPOSITS_MARKER/u);
assert.match(deployHelper, /routine_deposits_enabled_for_release/u);
assert.match(deployHelper, /routine-deposit markers cannot coexist/u);
assert.match(deployHelper, /compose\.production\.routine-deposits\.yaml/u);
assert.match(deployHelper, /production-routine-deposit-database-url/u);
assert.match(deployHelper, /COMPANION_EXECUTION_SECRETS/u);
assert.match(deployHelper, /production-routine-execution-signer\.pkcs8\.der/u);
assert.match(deployHelper, /'0:0:700'/u);
assert.match(deployHelper, /'10001:10001:400:1'/u);
assert.match(
  deployHelper,
  /cmp --silent -- "\$COMPANION_EXECUTION_V2_KEY" "\$ROUTINE_DEPOSITS_CONTAINER_SIGNER"/u,
);
assert.match(deployHelper, /routine_status=503/u);
assert.match(productionWorkflow, /infra\/compose\.production\.routine-deposits\.yaml/u);
assert.match(productionWorkflow, /Record existing routine review login states for exact rollback/u);
for (const role of ['no_money', 'paid_poll', 'paid_settlement']) {
  assert.match(
    productionWorkflow,
    new RegExp(`routine_previous_logins\\.outputs\\.${role} == 'false'`, 'u'),
  );
}
assert.match(poolerBanRecoveryWorkflow, /RECOVER EXACT ROUTINE POOLER BAN/u);
assert.match(poolerBanRecoveryWorkflow, /2a05:d018:135e:1600:2419:50b5:f859:6ad4/u);
assert.match(poolerBanRecoveryWorkflow, /repair-diagnostic-database-ban\.py/u);
assert.match(poolerBanRecoveryWorkflow, /require-production-ci\.mjs/u);
assert.match(poolerBanRecoveryWorkflow, /environment: production/u);
assert.doesNotMatch(poolerBanRecoveryWorkflow, /production-routine-deposit-activate\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /RESTORE INERT ROUTINE REVIEW LOGINS/u);
assert.match(reviewLoginRecoveryWorkflow, /RESTORE CBE STOPPED ROUTINE REVIEW LOGINS/u);
assert.match(reviewLoginRecoveryWorkflow, /cbe-stopped-v1/u);
assert.match(reviewLoginRecoveryWorkflow, /production-inert-runtime-preflight\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /production-cbe-stopped-runtime-preflight\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /expected_cbe_mode=live/u);
assert.match(reviewLoginRecoveryWorkflow, /-v expected_cbe_mode="\$expected_cbe_mode"/u);
assert.match(reviewLoginRecoveryWorkflow, /job\.status in \('queued', 'leased', 'retry_wait'\)/u);
assert.match(reviewLoginRecoveryWorkflow, /'final_action_fenced'/u);
assert.match(reviewLoginRecoveryWorkflow, /production-routine-no-money-activate\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /production-routine-paid-poll-activate\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /production-routine-paid-settlement-activate\.sql/u);
assert.match(reviewLoginRecoveryWorkflow, /require-production-ci\.mjs/u);
assert.doesNotMatch(reviewLoginRecoveryWorkflow, /production-routine-deposit-activate\.sql/u);
assert.match(qualityWorkflow, /pnpm verify:routine-deposits/u);
assert.match(packageBuilder, /Start FetanAgent Automatic Deposits\.ps1/u);
assert.match(packageBuilder, /routine-deposit-launcher-cli\.js/u);
assert.match(localPreparation, /-CheckOnly -CheckDataRoot/u);
assert.match(releaseLauncher, /routine-deposit-launch\.json/u);
assert.match(releaseLauncher, /if \(\$CheckOnly\)/u);
assert.match(releaseLauncher, /\[switch\] \$EnablePlayerIdFind/u);
assert.match(releaseLauncher, /\[switch\] \$EnablePlayerIdleProbeV2/u);
assert.match(releaseLauncher, /\[switch\] \$EnableRoutineIdleProbeV2/u);
assert.match(releaseLauncher, /\$CheckOnly -and \([\s\S]*?\$EnableRoutineIdleProbeV2\)/u);
assert.match(releaseLauncher, /\$EnableRoutineIdleProbeV2 -and \$preflightPlayerProvided/u);
assert.match(releaseLauncher, /\$EnablePlayerIdleProbeV2 -and -not \$EnablePlayerIdFind/u);
assert.match(
  releaseLauncher,
  /FETANAGENT_COMPANION_ROUTINE_PLAYER_IDLE_PROBE_V2_ENABLED = 'true'/u,
);
assert.match(releaseLauncher, /FETANAGENT_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED = 'true'/u);
assert.match(releaseLauncher, /'INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED'/u);
assert.match(windowsLauncher, /INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED: 'true'/u);
assert.match(releaseLauncher, /'FETANAGENT_COMPANION_ROUTINE_PLAYER_FIND_ENABLED'/u);
assert.match(releaseLauncher, /'NODE_OPTIONS'/u);
assert.match(releaseLauncher, /\$document -cne \$canonicalDocument/u);

assert.match(migration, /create role fetanagent_routine_deposit_broker\s+\n?\s*nologin/iu);
assert.match(migration, /create role fetanagent_routine_deposit_broker_runtime\s+\n?\s*nologin/iu);
assert.match(migration, /session_user <> 'postgres'/u);
assert.match(migration, /create function app\.execute_agent_platform_routine_deposit_command/u);
assert.match(releaseDrainMigration, /create table app\.routine_deposit_release_drain/u);
assert.match(releaseDrainMigration, /for share;/u);
assert.match(releaseDrainMigration, /pg_catalog\.clock_timestamp\(\)/u);
assert.match(
  releaseDrainMigration,
  /The routine broker changed before release-drain installation/u,
);
assert.match(migration, /approved_history_match_count = 1/u);
assert.match(migration, /exact_player_credit_match/u);
assert.match(
  migration,
  /grant execute on function app\.execute_agent_platform_routine_deposit_command/u,
);
assert.doesNotMatch(
  migration,
  /grant execute on function app\.activate_routine_telebirr_execution_transport/iu,
);
assert.match(activateSql, /current_user = 'postgres' and session_user = 'postgres'/u);
const activationInputs = activateSql.indexOf('\\getenv confirmed_project_ref');
const activationTransaction = activateSql.indexOf('begin transaction isolation level serializable');
const readinessGate = activateSql.indexOf('routine_activation_readiness');
const activationCall = activateSql.indexOf('app.activate_routine_telebirr_execution_transport');
assert.ok(activationInputs >= 0 && activationTransaction > activationInputs);
assert.ok(readinessGate > activationTransaction);
assert.ok(activationCall > readinessGate);
assert.match(activateSql, /^\\set ON_ERROR_STOP on/mu);
assert.doesNotMatch(activateSql, /nonpilot_lineage_not_ready/u);
assert.doesNotMatch(activateSql, /(?:update|insert|delete)\s+app\.feature_switches/iu);
assert.match(activateSql, /\\if :routine_activation_readiness/u);
assert.match(activateSql, /routine_activation_preflight_rejected/u);
assert.match(activateSql, /server_policy_result = 'signed_evidence_matches_policy'/u);
assert.match(activateSql, /sourceOriginAttestation/u);
assert.match(activateSql, /'official_tls_origin'/u);
assert.match(activateSql, /challenge\.issuance_mode = 'no_money'/u);
assert.match(activateSql, /routine_telebirr_device_enrollment_revocations/u);
assert.match(activateSql, /'fetanagent_routine_telebirr_paid_settlement_runtime'/u);
assert.match(activateSql, /app\.receiver_sms_device_status/u);
assert.match(activateSql, /app\.receiver_sms_route_control/u);
assert.match(activateSql, /'fetanagent_receiver_sms_ingest_runtime'/u);
assert.match(activateSql, /'fetanagent_receiver_sms_settlement_runtime'/u);
assert.match(activateSql, /status\.received_at between/u);
assert.match(activateSql, /status\.observed_at between/u);
assert.match(activateSql, /feature_switch\.mode = 'disabled'/u);
assert.match(activateSql, /app\.routine_telebirr_execution_bindings/u);
assert.match(activateSql, /livePaymentPerformed', false/u);
const disableRole = disableSql.indexOf('app.disable_routine_telebirr_execution_transport');
const terminateSession = disableSql.indexOf('pg_catalog.pg_terminate_backend');
assert.ok(disableRole >= 0 && disableRole < terminateSession);
assert.match(disableSql, /providerOutcomeRequiresReconciliation', true/u);
assert.match(transportActivationWorkflow, /workflow_dispatch:/u);
assert.match(transportActivationWorkflow, /\[\[ "\$GITHUB_REF" == 'refs\/heads\/main' \]\]/u);
assert.match(transportActivationWorkflow, /"\$CONFIRMED_COMMIT" == "\$GITHUB_SHA"/u);
assert.match(transportActivationWorkflow, /environment: production/u);
assert.match(transportActivationWorkflow, /require-production-ci\.mjs/u);
assert.match(transportActivationWorkflow, /secrets\.ROUTINE_DEPOSIT_RUNTIME_PASSWORD_ACTIVATION/u);
assert.match(transportActivationWorkflow, /PGSSLMODE: verify-full/u);
assert.match(transportActivationWorkflow, /production-routine-deposit-activate\.sql/u);
assert.match(transportActivationWorkflow, /\.livePaymentPerformed == false/u);
assert.doesNotMatch(
  transportActivationWorkflow,
  /production-routine-deposit-disable\.sql|deposit_execution.*enabled/u,
);

assert.match(
  financialBoundaryMigration,
  /create function app\.activate_routine_telebirr_financial_gates/u,
);
assert.match(
  financialBoundaryMigration,
  /create function app\.stop_routine_telebirr_financial_gates/u,
);
assert.match(financialBoundaryMigration, /session_user <> 'postgres'/u);
assert.match(financialBoundaryMigration, /routine_activate/u);
assert.match(financialBoundaryMigration, /routine_stop/u);
assert.match(financialBoundaryMigration, /sourceOriginAttestation/u);
assert.match(financialBoundaryMigration, /routine_telebirr_runtime_is_active/u);
assert.match(
  workerLivenessMigration,
  /routine_telebirr_signed_worker_recent\(interval '45 seconds'\)/u,
);
assert.match(workerLivenessMigration, /fetanagent-routine-worker-liveness-v1/u);
assert.match(workerLivenessMigration, /'15 seconds'/u);
assert.match(workerLivenessMigration, /interval '90 seconds'/u);
assert.match(workerLivenessMigration, /interval '5 minutes'/u);
assert.match(workerLivenessMigration, /app\.stop_routine_telebirr_financial_gates\(/u);
assert.doesNotMatch(workerLivenessMigration, /update\s+app\.feature_switches/iu);
assert.doesNotMatch(workerLivenessMigration, /app\.activate_routine_telebirr_financial_gates\(/u);
assert.match(
  offlineQueueMigration,
  /create function app\.observe_routine_telebirr_worker_liveness\(\)/u,
);
assert.match(offlineQueueMigration, /cron\.alter_job\(/u);
assert.match(
  offlineQueueMigration,
  /drop function app\.stop_stale_routine_telebirr_financial_gates\(\)/u,
);
assert.match(offlineQueueMigration, /select app\.observe_routine_telebirr_worker_liveness\(\)/u);
assert.doesNotMatch(offlineQueueMigration, /select app\.stop_routine_telebirr_financial_gates\(/u);
assert.doesNotMatch(offlineQueueMigration, /(?:update|insert|delete)\s+app\.feature_switches/iu);
assert.match(liveNoMoneyPollMigration, /v_live_count = 2 and v_other_disabled_count = 5/u);
assert.match(liveNoMoneyPollMigration, /v_disabled_count <> 7/u);
assert.match(
  liveNoMoneyPollMigration,
  /if v_live_count = 2 and v_other_disabled_count = 5 then\s+return;/u,
);
assert.match(liveNoMoneyPollMigration, /app\.claim_routine_telebirr_no_money_poll/u);
assert.doesNotMatch(liveNoMoneyPollMigration, /(?:update|insert|delete)\s+app\.feature_switches/iu);
assert.match(
  financialBoundaryMigration,
  /feature_key in \('payment_verification', 'deposit_execution'\)/u,
);
assert.doesNotMatch(
  financialBoundaryMigration,
  /select app\.activate_routine_telebirr_financial_gates\(/u,
);
assert.match(financialActivateSql, /app\.activate_routine_telebirr_financial_gates/u);
assert.match(financialActivateSql, /'legacyPilotEnabled', false/u);
for (const source of [activateSql, financialActivateSql]) {
  assert.match(source, /FETANAGENT_ROUTINE_CBE_EXPECTED_MODE/u);
  assert.match(source, /:'cbe_expected_mode' in \('disabled', 'live'\)/u);
  assert.match(source, /'cbeMode', :'cbe_expected_mode'::text/u);
}
assert.match(activateSql, /'sharedFinancialGatesDisabled', true/u);
assert.match(financialStopSql, /app\.stop_routine_telebirr_financial_gates/u);
assert.match(financialStopSql, /'financialGatesDisabled', true/u);
for (const workflow of [financialActivationWorkflow, financialStopWorkflow]) {
  assert.match(workflow, /workflow_dispatch:/u);
  assert.match(workflow, /environment: production/u);
  assert.match(workflow, /PGSSLMODE: verify-full/u);
  assert.match(workflow, /group: fetanagent-production-runtime/u);
  assert.doesNotMatch(workflow, /\bpush:/u);
}
assert.match(financialActivationWorkflow, /ENABLE LIVE ROUTINE TELEBIRR DEPOSITS/u);
assert.match(financialActivationWorkflow, /ENABLE LIVE ROUTINE DEPOSITS WITH CBE/u);
for (const workflow of [transportActivationWorkflow, financialActivationWorkflow]) {
  assert.match(workflow, /confirm_cbe_switch_mode/u);
  assert.match(workflow, /FETANAGENT_ROUTINE_CBE_EXPECTED_MODE/u);
  assert.match(workflow, /\.\[0\]\.cbeMode == \$cbe_mode/u);
}
assert.match(financialActivationWorkflow, /require-production-ci\.mjs/u);
assert.match(financialActivationWorkflow, /production-routine-financial-activate\.sql/u);
assert.match(financialStopWorkflow, /STOP ROUTINE TELEBIRR DEPOSITS/u);
assert.match(financialStopWorkflow, /production-routine-financial-stop\.sql/u);

const generator = fileURLToPath(
  new URL('infra/operations/create-production-routine-deposit-runtime-credential.mjs', root),
);
const temporary = await mkdtemp(join(tmpdir(), 'fetanagent-routine-credential-'));
try {
  const databaseUrlPath = join(temporary, 'database-url');
  const activationPasswordPath = join(temporary, 'activation-password');
  await run(process.execPath, [
    generator,
    '--database-url-output',
    databaseUrlPath,
    '--activation-password-output',
    activationPasswordPath,
  ]);
  const [databaseUrl, activationPassword] = await Promise.all([
    readFile(databaseUrlPath, 'utf8'),
    readFile(activationPasswordPath, 'utf8'),
  ]);
  assert.match(activationPassword, /^[0-9a-f]{64}$/u);
  assert.match(
    databaseUrl,
    /^postgresql:\/\/fetanagent_routine_deposit_broker_runtime\.xzztugbgtulptnbpoelr:[0-9a-f]{64}@aws-0-eu-west-1\.pooler\.supabase\.com:5432\/postgres\?sslmode=verify-full$/u,
  );
  assert.ok(databaseUrl.includes(`:${activationPassword}@`));
  if (process.platform !== 'win32') {
    assert.equal((await stat(databaseUrlPath)).mode & 0o777, 0o600);
    assert.equal((await stat(activationPasswordPath)).mode & 0o777, 0o600);
  }

  const preservedDatabaseUrl = join(temporary, 'preserved-database-url');
  const absentPassword = join(temporary, 'must-remain-absent');
  await writeFile(preservedDatabaseUrl, 'preserve-existing-database-url', { flag: 'wx' });
  await assert.rejects(
    run(process.execPath, [
      generator,
      '--database-url-output',
      preservedDatabaseUrl,
      '--activation-password-output',
      absentPassword,
    ]),
  );
  assert.equal(await readFile(preservedDatabaseUrl, 'utf8'), 'preserve-existing-database-url');
  await assert.rejects(access(absentPassword));

  const removedPartialDatabaseUrl = join(temporary, 'removed-partial-database-url');
  const preservedPassword = join(temporary, 'preserved-password');
  await writeFile(preservedPassword, 'preserve-existing-password', { flag: 'wx' });
  await assert.rejects(
    run(process.execPath, [
      generator,
      '--database-url-output',
      removedPartialDatabaseUrl,
      '--activation-password-output',
      preservedPassword,
    ]),
  );
  await assert.rejects(access(removedPartialDatabaseUrl));
  assert.equal(await readFile(preservedPassword, 'utf8'), 'preserve-existing-password');
} finally {
  await rm(temporary, { recursive: true, force: true });
}

console.log(
  'Routine deposits are separately gated, proof-bound, replay-safe, and dormant until explicit activation.',
);
