import { readFile, appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'payrelayy/payrelayy';
const PROJECT_REF = 'xzztugbgtulptnbpoelr';
const WORKFLOW = 'production-replay-payload-prune.yml';
const CONFIRM_OPERATION = 'PRUNE ELIGIBLE PRODUCTION REPLAY PAYLOADS';
const ACTIVE_STATUSES = Object.freeze(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const API_ROOT = `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}`;
const RECENT_SOURCE_SUCCESS_MS = 2 * 60 * 60 * 1000;
const COMPLETED_RUN_LIMIT = 100;
const TYPED_RUN_NAME =
  /^Replay (prune|preflight_only) (broker|player_validation) \(([1-9]|[1-4][0-9]|50) batches\)$/u;

// Proposed source routing for a future, separately reviewed schedule workflow.
export const SCHEDULE_SOURCES = Object.freeze({
  '7,27,47 * * * *': 'broker',
  '17,37,57 * * * *': 'player_validation',
});

class ScheduleError extends Error {
  constructor(code) {
    super(`Replay retention schedule denied: ${code}.`);
  }
}

function requireCondition(condition, code) {
  if (!condition) throw new ScheduleError(code);
}

export function planScheduledPrune({
  policy,
  enabledVariable,
  eventName,
  repository,
  ref,
  sha,
  cron,
}) {
  requireCondition(
    policy && typeof policy === 'object' && !Array.isArray(policy),
    'invalid policy',
  );
  requireCondition(
    Object.keys(policy).sort().join(',') === 'enabled,maximum_batches',
    'invalid policy keys',
  );
  requireCondition(typeof policy.enabled === 'boolean', 'invalid policy enable state');
  requireCondition(
    policy.maximum_batches &&
      typeof policy.maximum_batches === 'object' &&
      !Array.isArray(policy.maximum_batches) &&
      Object.keys(policy.maximum_batches).sort().join(',') === 'broker,player_validation' &&
      Object.values(policy.maximum_batches).every(
        (value) => Number.isSafeInteger(value) && value >= 1 && value <= 50,
      ),
    'invalid batch limits',
  );
  // Two independent opt-ins are required. The repository variable alone cannot
  // activate a code-reviewed policy that remains disabled in main.
  if (!policy.enabled || enabledVariable !== 'true') return null;
  requireCondition(
    eventName === 'schedule' &&
      repository === REPOSITORY &&
      ref === 'refs/heads/main' &&
      typeof sha === 'string' &&
      /^[0-9a-f]{40}$/u.test(sha),
    'invalid schedule target',
  );
  requireCondition(Object.hasOwn(SCHEDULE_SOURCES, cron), 'unknown schedule expression');
  const source = SCHEDULE_SOURCES[cron];
  return {
    ref: 'main',
    inputs: {
      confirm_production_project_ref: PROJECT_REF,
      confirm_main_commit_sha: sha,
      mode: 'prune',
      source,
      maximum_batches: String(policy.maximum_batches[source]),
      confirm_operation: CONFIRM_OPERATION,
    },
  };
}

async function request(url, token, fetchImpl, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: options.method ?? 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2026-03-10',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new ScheduleError('GitHub request failed');
  }
  return response;
}

function compareCompletion(a, b) {
  return Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id - b.id;
}

// The workflow run name records validated dispatch inputs. The API does not
// expose inputs on completed workflow runs, so an old, untyped run cannot
// establish that a prune (as opposed to a read-only preflight) succeeded.
export function requireHealthyRecentPrunes(runs, { nowMs = Date.now(), expectedSha } = {}) {
  requireCondition(
    Array.isArray(runs) && runs.length <= COMPLETED_RUN_LIMIT,
    'invalid completed-run history',
  );
  requireCondition(Number.isFinite(nowMs), 'invalid completed-run clock');
  requireCondition(
    expectedSha === undefined || /^[0-9a-f]{40}$/u.test(expectedSha),
    'invalid reviewed main SHA',
  );
  const seen = new Set();
  const latestBySource = new Map();
  for (const run of runs) {
    const created = Date.parse(run?.created_at);
    const updated = Date.parse(run?.updated_at);
    requireCondition(
      Number.isSafeInteger(run?.id) &&
        run.id > 0 &&
        !seen.has(run.id) &&
        run.repository?.full_name === REPOSITORY &&
        run.head_branch === 'main' &&
        run.path === `.github/workflows/${WORKFLOW}` &&
        run.event === 'workflow_dispatch' &&
        /^[0-9a-f]{40}$/u.test(run.head_sha) &&
        run.status === 'completed' &&
        typeof run.conclusion === 'string' &&
        run.conclusion.length > 0 &&
        typeof run.display_title === 'string' &&
        Number.isFinite(created) &&
        Number.isFinite(updated) &&
        updated >= created &&
        updated <= nowMs + 60_000,
      'invalid completed-run metadata',
    );
    seen.add(run.id);
    const match = TYPED_RUN_NAME.exec(run.display_title);
    if (match?.[1] !== 'prune') continue;
    const source = match[2];
    const previous = latestBySource.get(source);
    if (!previous || compareCompletion(run, previous) > 0) latestBySource.set(source, run);
  }
  for (const source of new Set(Object.values(SCHEDULE_SOURCES))) {
    const latest = latestBySource.get(source);
    requireCondition(latest, `no typed ${source} prune success`);
    requireCondition(latest.conclusion === 'success', `latest ${source} prune did not succeed`);
    requireCondition(
      expectedSha === undefined || latest.head_sha === expectedSha,
      `latest ${source} prune used another main SHA`,
    );
    requireCondition(
      nowMs - Date.parse(latest.updated_at) <= RECENT_SOURCE_SUCCESS_MS,
      `latest ${source} prune is stale`,
    );
  }
  const oldestSourceSuccess = [...latestBySource.values()].sort(compareCompletion)[0];
  requireCondition(
    !runs.some(
      (run) => run.conclusion !== 'success' && compareCompletion(run, oldestSourceSuccess) > 0,
    ),
    'a later prune workflow did not succeed',
  );
}

async function readCompletedRuns(token, fetchImpl) {
  const query = new URLSearchParams({
    branch: 'main',
    status: 'completed',
    per_page: String(COMPLETED_RUN_LIMIT),
  });
  const response = await request(`${API_ROOT}/runs?${query}`, token, fetchImpl);
  requireCondition(response.status === 200, 'GitHub completed-run read failed');
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ScheduleError('GitHub completed-run response invalid');
  }
  requireCondition(
    Number.isSafeInteger(data?.total_count) &&
      data.total_count >= 0 &&
      // Inspect the complete history returned by this endpoint. Its ordering
      // is by creation, so a late-completing old run could be hidden behind
      // the first page once there are more than 100 completed runs.
      data.total_count <= COMPLETED_RUN_LIMIT &&
      Array.isArray(data.workflow_runs) &&
      data.workflow_runs.length === Math.min(data.total_count, COMPLETED_RUN_LIMIT),
    'GitHub completed-run response invalid',
  );
  return data.workflow_runs;
}

export async function dispatchScheduledPrune({
  plan,
  token,
  fetchImpl = fetch,
  nowMs = Date.now(),
}) {
  const inputs = plan?.inputs;
  requireCondition(
    plan &&
      plan.ref === 'main' &&
      Object.keys(plan).sort().join(',') === 'inputs,ref' &&
      inputs &&
      Object.keys(inputs).sort().join(',') ===
        'confirm_main_commit_sha,confirm_operation,confirm_production_project_ref,maximum_batches,mode,source' &&
      /^[0-9a-f]{40}$/u.test(inputs.confirm_main_commit_sha) &&
      inputs.confirm_production_project_ref === PROJECT_REF &&
      inputs.confirm_operation === CONFIRM_OPERATION &&
      inputs.mode === 'prune' &&
      ['broker', 'player_validation'].includes(inputs.source) &&
      /^(?:[1-9]|[1-4][0-9]|50)$/u.test(inputs.maximum_batches) &&
      typeof token === 'string' &&
      token.length > 0,
    'invalid dispatch plan or credential',
  );
  // An active manual prune may be waiting for production approval or the
  // release concurrency group. Do not create another pending request.
  const active = await Promise.all(
    ACTIVE_STATUSES.map(async (status) => {
      const query = new URLSearchParams({ branch: 'main', status, per_page: '1' });
      const response = await request(`${API_ROOT}/runs?${query}`, token, fetchImpl);
      requireCondition(response.status === 200, 'GitHub active-run read failed');
      let data;
      try {
        data = await response.json();
      } catch {
        throw new ScheduleError('GitHub active-run response invalid');
      }
      requireCondition(
        Number.isSafeInteger(data?.total_count) &&
          data.total_count >= 0 &&
          Array.isArray(data.workflow_runs) &&
          data.workflow_runs.length === Math.min(data.total_count, 1),
        'GitHub active-run response invalid',
      );
      return data.total_count > 0;
    }),
  );
  if (active.some(Boolean)) return 'active-prune-exists';
  requireHealthyRecentPrunes(await readCompletedRuns(token, fetchImpl), {
    nowMs,
    expectedSha: inputs.confirm_main_commit_sha,
  });
  const response = await request(`${API_ROOT}/dispatches`, token, fetchImpl, {
    method: 'POST',
    body: plan,
  });
  requireCondition(response.status === 204, 'GitHub workflow dispatch failed');
  return 'dispatched';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const policy = JSON.parse(
      await readFile(new URL('./replay-payload-schedule-policy.json', import.meta.url), 'utf8'),
    );
    const plan = planScheduledPrune({
      policy,
      enabledVariable: process.env.REPLAY_RETENTION_SCHEDULE_ENABLED,
      eventName: process.env.GITHUB_EVENT_NAME,
      repository: process.env.GITHUB_REPOSITORY,
      ref: process.env.GITHUB_REF,
      sha: process.env.GITHUB_SHA,
      cron: process.env.REPLAY_RETENTION_SCHEDULE_CRON,
    });
    const result = plan
      ? await dispatchScheduledPrune({ plan, token: process.env.GH_TOKEN })
      : 'disabled';
    const summary = `Replay retention scheduled dispatch: ${result}\n`;
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
    }
    console.log(summary.trim());
  } catch (error) {
    console.error(
      error instanceof ScheduleError ? error.message : 'Replay retention schedule denied.',
    );
    process.exitCode = 1;
  }
}
