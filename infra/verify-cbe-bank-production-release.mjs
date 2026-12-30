import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const [
  compose,
  deployWorkflow,
  routeWorkflow,
  helper,
  sudoers,
  rotation,
  enableSql,
  disableSql,
  activateSql,
  stopSql,
  productionConfig,
  productionMain,
  localWorker,
] = await Promise.all([
  read('infra/compose.production.yaml'),
  read('.github/workflows/production-runtime.yml'),
  read('.github/workflows/production-cbe-bank-route.yml'),
  read('infra/operations/fetanagent-production-deploy-helper-v2.sh'),
  read('infra/operations/fetanagent-production-deploy-helper-v2.sudoers'),
  read('infra/operations/fetanagent-production-v2-cbe-bank-runtime-helper-rotation-v1.sh'),
  read('infra/sql/production-cbe-bank-worker-enable.sql'),
  read('infra/sql/production-cbe-bank-worker-disable.sql'),
  read('infra/sql/production-cbe-bank-route-activate.sql'),
  read('infra/sql/production-cbe-bank-route-stop.sql'),
  read('apps/cbe-bank-worker/src/production-config.ts'),
  read('apps/cbe-bank-worker/src/production-main.ts'),
  read('apps/cbe-bank-worker/src/index.ts'),
]);

const helperDigest = createHash('sha256').update(helper).digest('hex');
assert.match(
  sudoers,
  new RegExp(`sha256:${helperDigest} /usr/local/sbin/fetanagent-production-deploy-helper-v2`),
);
// This is a sealed historical rotation. Its successor is the predecessor of
// the hosted-staging retirement rotation, not the current helper source.
assert.match(
  rotation,
  /SUCCESSOR_SHA256='9552bd3fb9c2f1fa3cf60ff1d47c583702af1a9020e716b16186a531ddc12e1e'/u,
);
assert.match(
  rotation,
  /PREDECESSOR_SHA256='fc43f0e001e66e3fcc79e650499488ffe0fd2b40d4d7ce4179e06241d4d54586'/u,
);
assert.match(rotation, /EXPECTED_CURRENT_SHA='69c9f8f469ec21507b935e4bf4c5a17b82188cde'/u);
assert.match(rotation, /root identity is required/u);
assert.match(rotation, /require_current_release\s*\(\) \{/u);
assert.match(rotation, /require_file "\$STAGED_HELPER" 600 "\$SUCCESSOR_SHA256"/u);

assert.match(compose, /TELEGRAM_CBE_BANK_CANDIDATE_ENABLED: 'false'/u);
assert.match(compose, /BOT_CBE_BANK_CANDIDATE_ENABLED: 'false'/u);
const lookup = compose.split(/^  cbe-bank-lookup:$/mu)[1]?.split(/^  cbe-bank-settlement:$/mu)[0];
const settlement = compose
  .split(/^  cbe-bank-settlement:$/mu)[1]
  ?.split(/^  telebirr-assignment-broker:$/mu)[0];
assert.ok(lookup && settlement, 'both bank worker processes are required');
assert.match(lookup, /cbe_bank_lookup_database_url/u);
assert.match(lookup, /deposit_proof_reference_encryption_master/u);
assert.match(lookup, /deposit_proof_reference_fingerprint_master/u);
assert.doesNotMatch(lookup, /cbe_bank_settlement_database_url/u);
assert.match(settlement, /cbe_bank_settlement_database_url/u);
assert.doesNotMatch(
  settlement,
  /cbe_bank_lookup_database_url|deposit_proof_reference_(encryption|fingerprint)_master/u,
);
assert.match(lookup, /production-healthcheck\.js/u);
assert.match(settlement, /production-healthcheck\.js/u);
assert.match(productionConfig, /app\.claim_cbe_bank_lookup_job\(\)/u);
assert.match(productionConfig, /app\.settle_next_cbe_bank_verified\(\)/u);
assert.match(productionConfig, /pg_catalog\.has_function_privilege/u);
assert.match(productionMain, /role !== 'lookup' && role !== 'settlement'/u);
for (const worker of [productionConfig, localWorker]) {
  assert.match(
    worker,
    /coalesce\(pg_catalog\.has_function_privilege\(current_user,\s*pg_catalog\.to_regprocedure\(\$3::text\),'EXECUTE'\),false\)::integer/u,
  );
  assert.doesNotMatch(worker, /\(pg_catalog\.to_regprocedure\(\$3::text\) is not null\)::integer/u);
}

assert.match(deployWorkflow, /for target in admin customer-web api bot cbe-bank-worker/u);
assert.match(
  deployWorkflow,
  /CBE_BANK_LOOKUP_RUNTIME_PASSWORD: \$\{\{ secrets\.CBE_BANK_LOOKUP_RUNTIME_PASSWORD \}\}/u,
);
assert.match(
  deployWorkflow,
  /CBE_BANK_SETTLEMENT_RUNTIME_PASSWORD: \$\{\{ secrets\.CBE_BANK_SETTLEMENT_RUNTIME_PASSWORD \}\}/u,
);
assert.match(deployWorkflow, /Disable CBE Bank worker logins after failed first deployment/u);
assert.match(deployWorkflow, /BOT_CBE_BANK_CANDIDATE_ENABLED: 'true'/u);
assert.match(deployWorkflow, /TELEGRAM_CBE_BANK_CANDIDATE_ENABLED: 'true'/u);
assert.match(helper, /verify_images\(\) \{[\s\S]*?images\+=\(cbe-bank-worker\)/u);
assert.match(
  helper,
  /required\+=\(cbe-bank-lookup-database-url cbe-bank-settlement-database-url\)/u,
);

assert.match(enableSql, /when 'fetanagent_cbe_bank_lookup_runtime' then 4/u);
assert.match(enableSql, /when 'fetanagent_cbe_bank_settlement_runtime' then 1/u);
assert.match(enableSql, /claims\.legacy_claim or claims\.v2_claim or claims\.v3_claim/u);
assert.match(
  enableSql,
  /count\(\*\) = 1 \+ claims\.legacy_claim::integer\s*\+ claims\.v2_claim::integer \+ claims\.v3_claim::integer/u,
);
for (const claim of ['v2', 'v3']) {
  assert.match(
    enableSql,
    new RegExp(
      `pg_catalog\\.to_regprocedure\\('app\\.claim_cbe_bank_lookup_job_${claim}\\(\\)'\\)`,
      'u',
    ),
  );
}
assert.match(
  enableSql,
  /not coalesce\(pg_catalog\.has_function_privilege\(\s*'fetanagent_cbe_bank_settlement_runtime',\s*pg_catalog\.to_regprocedure\('app\.claim_cbe_bank_lookup_job_v3\(\)'\)/u,
);
assert.match(
  enableSql,
  /not pg_catalog\.has_function_privilege\('fetanagent_cbe_bank_lookup_runtime',[\s\S]*?'app\.settle_next_cbe_bank_verified\(\)'/u,
);
assert.match(disableSql, /singleton and not enabled/u);
assert.match(disableSql, /alter role fetanagent_cbe_bank_lookup_runtime nologin/u);
assert.match(disableSql, /alter role fetanagent_cbe_bank_settlement_runtime nologin/u);

assert.match(routeWorkflow, /^name: Production CBE Bank route$/mu);
assert.match(
  routeWorkflow,
  /concurrency:\s+group: fetanagent-production-runtime\s+cancel-in-progress: false/u,
);
assert.match(routeWorkflow, /\[\[ "\$GITHUB_REF" == 'refs\/heads\/main' \]\]/u);
assert.match(routeWorkflow, /\[\[ "\$RELEASE_SHA" == "\$GITHUB_SHA" \]\]/u);
assert.match(routeWorkflow, /fetanagent-production-deploy-helper-v2 status '\$RELEASE_SHA'/u);
assert.match(routeWorkflow, /production-cbe-bank-route-activate\.sql/u);
assert.match(routeWorkflow, /production-cbe-bank-route-stop\.sql/u);
assert.match(activateSql, /receiver\.account_reference_masked = :'expected_receiver_mask'/u);
assert.match(activateSql, /role\.rolcanlogin and role\.rolvaliduntil = 'infinity'::timestamptz/u);
assert.match(activateSql, /update app\.cbe_bank_route_control/u);
assert.match(activateSql, /grant execute on function[\s\S]*?to fetanagent_player_actions;/u);
assert.match(stopSql, /update app\.cbe_bank_route_control/u);
assert.match(stopSql, /revoke execute on function[\s\S]*?from fetanagent_player_actions;/u);
assert.doesNotMatch(
  `${activateSql}\n${stopSql}`,
  /update app\.(feature_switches|owner_provider_deposit_controls|receiver_sms_route_control)/u,
);

console.log('CBE Bank production release controls verified.');
