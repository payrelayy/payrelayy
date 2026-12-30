import { readFile, appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'payrelayy/payrelayy';
const PROJECT_REF = 'xzztugbgtulptnbpoelr';
const WORKFLOW = 'production-replay-payload-prune.yml';
const CONFIRM_OPERATION = 'PRUNE ELIGIBLE PRODUCTION REPLAY PAYLOADS';
const ACTIVE_STATUSES = Object.freeze(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const API_ROOT = `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}`;
const RECENT_SOURCE_SUCCESS_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_SCAN_MS = 5 * 60 * 1000;
const MAX_SCHEDULED_BATCHES = 25;
const RECENT_RUN_LOOKBACK_DAYS = 68;
const UTC_BUCKET_DAYS = 4;
const RUNS_PER_UTC_BUCKET_LIMIT = 800;
const RUNS_PER_PAGE = 100;
export const MAX_SCHEDULED_HISTORY_READS_PER_HOUR =
  2 *
  (2 *
    ((RECENT_RUN_LOOKBACK_DAYS / UTC_BUCKET_DAYS) *
      Math.ceil(RUNS_PER_UTC_BUCKET_LIMIT / RUNS_PER_PAGE) +
      1) +
    2 * ACTIVE_STATUSES.length);
const TYPED_RUN_NAME =
  /^Replay (prune|preflight_only) (broker|player_validation) \(([1-9]|[1-4][0-9]|50) batches\)$/u;

// Proposed source routing for a future, separately reviewed schedule workflow.
export const SCHEDULE_SOURCES = Object.freeze({
  '7 * * * *': 'broker',
  '37 * * * *': 'player_validation',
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
        (value) => Number.isSafeInteger(value) && value >= 1 && value <= MAX_SCHEDULED_BATCHES,
      ),
    'invalid batch limits',
  );
  // Two independent opt-ins are required. The repository variable alone cannot
  // activate a code-reviewed policy that remains disabled in main.
  if (!policy.enabled || enabledVariable !== 'true') return null;
  requireCondition(
    RECENT_RUN_LOOKBACK_DAYS % UTC_BUCKET_DAYS === 0 && MAX_SCHEDULED_HISTORY_READS_PER_HOUR < 1000,
    'GitHub run history scan exceeds its token budget',
  );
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
      history_gate: 'serialized',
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
    Array.isArray(runs) &&
      runs.length <= (RECENT_RUN_LOOKBACK_DAYS / UTC_BUCKET_DAYS) * RUNS_PER_UTC_BUCKET_LIMIT,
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
        created <= nowMs + 60_000 &&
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
    // A weeks-old run re-run today is not a fresh source seed. Its failure
    // still opens the circuit because all completions in the window are read.
    requireCondition(
      nowMs - Date.parse(latest.created_at) <= RECENT_SOURCE_SUCCESS_MS,
      `latest ${source} prune was created too long ago`,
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

export function recentUtcBuckets(nowMs = Date.now()) {
  requireCondition(Number.isFinite(nowMs), 'invalid completed-run clock');
  const today = new Date(nowMs);
  const todayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const oldestStart = todayStart - (RECENT_RUN_LOOKBACK_DAYS - 1) * 86_400_000;
  return Array.from({ length: RECENT_RUN_LOOKBACK_DAYS / UTC_BUCKET_DAYS }, (_, index) => {
    const bucketStart = oldestStart + index * UTC_BUCKET_DAYS * 86_400_000;
    return {
      start: new Date(bucketStart).toISOString().slice(0, 10),
      end: new Date(bucketStart + (UTC_BUCKET_DAYS - 1) * 86_400_000).toISOString().slice(0, 10),
    };
  });
}

async function readRunPage(token, fetchImpl, bucket, page) {
  // GitHub search is capped at 1,000 results. Four-day UTC buckets keep each
  // search bounded without a lifetime ceiling and within the token budget.
  const query = new URLSearchParams({
    created: `${bucket.start}..${bucket.end}`,
    per_page: String(RUNS_PER_PAGE),
    page: String(page),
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
      data.total_count <= RUNS_PER_UTC_BUCKET_LIMIT &&
      Array.isArray(data.workflow_runs) &&
      data.workflow_runs.length ===
        Math.max(0, Math.min(RUNS_PER_PAGE, data.total_count - (page - 1) * RUNS_PER_PAGE)),
    'GitHub completed-run response invalid',
  );
  return data;
}

async function readCompletedRuns(token, fetchImpl, nowMs, currentRun = null) {
  const completed = [];
  const seen = new Set();
  const buckets = recentUtcBuckets(nowMs);
  let currentBucketFirstPage;
  let currentRunSeen = false;
  for (const bucket of buckets) {
    const first = await readRunPage(token, fetchImpl, bucket, 1);
    if (bucket === buckets.at(-1)) currentBucketFirstPage = first;
    const pages = Math.max(1, Math.ceil(first.total_count / RUNS_PER_PAGE));
    const bucketRuns = [...first.workflow_runs];
    for (let page = 2; page <= pages; page += 1) {
      const next = await readRunPage(token, fetchImpl, bucket, page);
      requireCondition(next.total_count === first.total_count, 'GitHub run history changed');
      bucketRuns.push(...next.workflow_runs);
    }
    requireCondition(bucketRuns.length === first.total_count, 'GitHub run history incomplete');
    for (const run of bucketRuns) {
      const created = Date.parse(run?.created_at);
      const createdDay = Number.isFinite(created)
        ? new Date(created).toISOString().slice(0, 10)
        : '';
      requireCondition(
        Number.isSafeInteger(run?.id) &&
          run.id > 0 &&
          !seen.has(run.id) &&
          Number.isFinite(created) &&
          createdDay >= bucket.start &&
          createdDay <= bucket.end &&
          run.repository?.full_name === REPOSITORY &&
          run.path === `.github/workflows/${WORKFLOW}` &&
          run.event === 'workflow_dispatch',
        'GitHub run history invalid',
      );
      seen.add(run.id);
      if (run.head_branch !== 'main') continue;
      if (run.id === currentRun?.id) {
        requireCondition(
          run.head_sha === currentRun.sha &&
            run.status === 'in_progress' &&
            run.conclusion === null &&
            run.run_attempt === 1 &&
            run.display_title === currentRun.title,
          'current serialized prune run changed',
        );
        currentRunSeen = true;
        continue;
      }
      requireCondition(run.status === 'completed', 'a main-branch prune is still active');
      completed.push(run);
    }
  }
  requireCondition(!currentRun || currentRunSeen, 'current serialized prune run was not found');
  return { completed, currentBucket: buckets.at(-1), currentBucketFirstPage };
}

async function requireCurrentBucketUnchanged(token, fetchImpl, history, currentRun = null) {
  // A new, fast-completing run created during the scan must not be hidden by
  // the first snapshot of the current bucket. This follows the final active check.
  const currentBucketAgain = await readRunPage(token, fetchImpl, history.currentBucket, 1);
  const pageIdentity = (page) =>
    JSON.stringify(
      page.workflow_runs
        .filter((run) => run.id !== currentRun?.id)
        .map((run) => [
          run.id,
          run.created_at,
          run.updated_at,
          run.status,
          run.conclusion,
          run.run_attempt,
        ]),
    );
  requireCondition(
    currentBucketAgain.total_count === history.currentBucketFirstPage.total_count &&
      pageIdentity(currentBucketAgain) === pageIdentity(history.currentBucketFirstPage),
    'GitHub run history changed',
  );
}

// This runs inside the manual prune workflow's production-release concurrency
// group, immediately before its first write. The dispatcher cannot prove that
// a queued run stayed healthy after its earlier GitHub history read.
export async function verifySerializedPruneHistory({
  token,
  currentRun,
  fetchImpl = fetch,
  nowMs,
  clockImpl = () => nowMs ?? Date.now(),
}) {
  requireCondition(typeof token === 'string' && token.length > 0, 'missing GitHub credential');
  requireCondition(
    currentRun &&
      Number.isSafeInteger(currentRun.id) &&
      currentRun.id > 0 &&
      currentRun.attempt === 1 &&
      /^[0-9a-f]{40}$/u.test(currentRun.sha) &&
      ['broker', 'player_validation'].includes(currentRun.source) &&
      /^(?:[1-9]|1[0-9]|2[0-5])$/u.test(currentRun.maximumBatches),
    'invalid serialized prune identity',
  );
  const startedMs = nowMs ?? clockImpl();
  const history = await readCompletedRuns(token, fetchImpl, startedMs, {
    id: currentRun.id,
    sha: currentRun.sha,
    title: `Replay prune ${currentRun.source} (${currentRun.maximumBatches} batches)`,
  });
  requireHealthyRecentPrunes(history.completed, {
    nowMs: startedMs,
    expectedSha: currentRun.sha,
  });
  await requireCurrentBucketUnchanged(token, fetchImpl, history, currentRun);
  const finishedMs = clockImpl();
  requireCondition(
    Number.isFinite(finishedMs) &&
      finishedMs >= startedMs &&
      finishedMs - startedMs <= MAX_HISTORY_SCAN_MS &&
      recentUtcBuckets(finishedMs).at(-1).end === recentUtcBuckets(startedMs).at(-1).end,
    'GitHub run history scan crossed its time window',
  );
  requireHealthyRecentPrunes(history.completed, {
    nowMs: finishedMs,
    expectedSha: currentRun.sha,
  });
}

async function hasActiveMainPrune(token, fetchImpl) {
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
  return active.some(Boolean);
}

export async function dispatchScheduledPrune({
  plan,
  token,
  fetchImpl = fetch,
  nowMs,
  clockImpl = () => nowMs ?? Date.now(),
}) {
  const scanStartedMs = nowMs ?? clockImpl();
  const inputs = plan?.inputs;
  requireCondition(
    plan &&
      plan.ref === 'main' &&
      Object.keys(plan).sort().join(',') === 'inputs,ref' &&
      inputs &&
      Object.keys(inputs).sort().join(',') ===
        'confirm_main_commit_sha,confirm_operation,confirm_production_project_ref,history_gate,maximum_batches,mode,source' &&
      /^[0-9a-f]{40}$/u.test(inputs.confirm_main_commit_sha) &&
      inputs.confirm_production_project_ref === PROJECT_REF &&
      inputs.confirm_operation === CONFIRM_OPERATION &&
      inputs.mode === 'prune' &&
      inputs.history_gate === 'serialized' &&
      ['broker', 'player_validation'].includes(inputs.source) &&
      /^(?:[1-9]|1[0-9]|2[0-5])$/u.test(inputs.maximum_batches) &&
      typeof token === 'string' &&
      token.length > 0,
    'invalid dispatch plan or credential',
  );
  // An active manual prune may be waiting for production approval or the
  // release concurrency group. The full check is repeated after this job
  // enters that group, so a failure between dispatch and execution is caught.
  if (await hasActiveMainPrune(token, fetchImpl)) return 'active-prune-exists';
  const history = await readCompletedRuns(token, fetchImpl, scanStartedMs);
  requireHealthyRecentPrunes(history.completed, {
    nowMs: scanStartedMs,
    expectedSha: inputs.confirm_main_commit_sha,
  });
  if (await hasActiveMainPrune(token, fetchImpl)) return 'active-prune-exists';
  await requireCurrentBucketUnchanged(token, fetchImpl, history);
  const scanFinishedMs = clockImpl();
  requireCondition(
    Number.isFinite(scanFinishedMs) &&
      scanFinishedMs >= scanStartedMs &&
      scanFinishedMs - scanStartedMs <= MAX_HISTORY_SCAN_MS &&
      recentUtcBuckets(scanFinishedMs).at(-1).end === recentUtcBuckets(scanStartedMs).at(-1).end,
    'GitHub run history scan crossed its time window',
  );
  requireHealthyRecentPrunes(history.completed, {
    nowMs: scanFinishedMs,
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
    if (process.argv[2] === '--verify-serialized-prune') {
      requireCondition(process.argv.length === 3, 'invalid serialized prune invocation');
      requireCondition(
        process.env.GITHUB_REPOSITORY === REPOSITORY &&
          process.env.GITHUB_REF === 'refs/heads/main' &&
          process.env.CONFIRMED_MODE === 'prune',
        'invalid serialized prune context',
      );
      await verifySerializedPruneHistory({
        token: process.env.GH_TOKEN,
        currentRun: {
          id: Number(process.env.GITHUB_RUN_ID),
          attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
          sha: process.env.GITHUB_SHA,
          source: process.env.CONFIRMED_SOURCE,
          maximumBatches: process.env.CONFIRMED_BATCHES,
        },
      });
      const summary = 'Serialized replay prune history gate passed: yes\n';
      if (process.env.GITHUB_STEP_SUMMARY) {
        await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
      }
      console.log(summary.trim());
      process.exit(0);
    }
    requireCondition(process.argv.length === 2, 'invalid replay schedule invocation');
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
