import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  dispatchScheduledPrune,
  MAX_SCHEDULED_HISTORY_READS_PER_HOUR,
  planScheduledPrune,
  recentUtcBuckets,
  requireHealthyRecentPrunes,
  SCHEDULE_SOURCES,
  verifySerializedPruneHistory,
} from './schedule-replay-payload-prune.mjs';

const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-30T12:00:00Z');
const POLICY = {
  enabled: true,
  maximum_batches: { broker: 1, player_validation: 1 },
};
const CONTEXT = {
  enabledVariable: 'true',
  eventName: 'schedule',
  repository: 'payrelayy/payrelayy',
  ref: 'refs/heads/main',
  sha: SHA,
};

function planFor(cron = '7 * * * *') {
  return planScheduledPrune({ policy: POLICY, ...CONTEXT, cron });
}

function completedRun({
  id,
  source,
  mode = 'prune',
  conclusion = 'success',
  createdAt = '2026-12-30T11:30:00Z',
  updatedAt = '2026-12-30T11:45:00Z',
  title,
}) {
  return {
    id,
    repository: { full_name: CONTEXT.repository },
    head_branch: 'main',
    path: '.github/workflows/production-replay-payload-prune.yml',
    event: 'workflow_dispatch',
    head_sha: SHA,
    status: 'completed',
    conclusion,
    display_title: title ?? `Replay ${mode} ${source} (1 batches)`,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function healthyRuns() {
  return [
    completedRun({ id: 101, source: 'broker', updatedAt: '2026-12-30T11:40:00Z' }),
    completedRun({ id: 102, source: 'player_validation' }),
  ];
}

const CURRENT_RUN = {
  id: 500,
  attempt: 1,
  sha: SHA,
  source: 'broker',
  maximumBatches: '1',
};

function activeScheduledRun(overrides = {}) {
  return {
    ...completedRun({
      id: CURRENT_RUN.id,
      source: CURRENT_RUN.source,
      createdAt: '2026-12-30T11:55:00Z',
      updatedAt: '2026-12-30T11:56:00Z',
    }),
    status: 'in_progress',
    conclusion: null,
    run_attempt: 1,
    ...overrides,
  };
}

function verifyInRun(runs = healthyRuns(), options = {}) {
  return verifySerializedPruneHistory({
    token: 'test-token',
    currentRun: CURRENT_RUN,
    nowMs: NOW,
    fetchImpl: mockRunHistory([...runs, activeScheduledRun()]),
    ...options,
  });
}

function mockRunHistory(runs = healthyRuns()) {
  return async (url, options) => {
    if (options.method === 'POST') return { status: 204 };
    const search = new URL(url).searchParams;
    const created = search.get('created');
    if (created) {
      const [dayStart, dayEnd] = created.split('..');
      assert.ok(dayStart <= dayEnd);
      const matches = runs.filter(
        (run) => run.created_at.slice(0, 10) >= dayStart && run.created_at.slice(0, 10) <= dayEnd,
      );
      const start = (Number(search.get('page')) - 1) * 100;
      return {
        status: 200,
        json: async () => ({
          total_count: matches.length,
          workflow_runs: matches.slice(start, start + 100),
        }),
      };
    }
    return { status: 200, json: async () => ({ total_count: 0, workflow_runs: [] }) };
  };
}

test('both independent opt-ins are required before any dispatch can be planned', () => {
  assert.equal(planScheduledPrune({ policy: { ...POLICY, enabled: false }, ...CONTEXT }), null);
  assert.equal(
    planScheduledPrune({ policy: POLICY, ...CONTEXT, enabledVariable: undefined }),
    null,
  );
  assert.equal(planScheduledPrune({ policy: POLICY, ...CONTEXT, enabledVariable: 'TRUE' }), null);
});

test('each trusted cron selects one source and only bounded manual workflow inputs', () => {
  for (const [cron, source] of Object.entries(SCHEDULE_SOURCES)) {
    const plan = planFor(cron);
    assert.deepEqual(plan, {
      ref: 'main',
      inputs: {
        confirm_production_project_ref: 'xzztugbgtulptnbpoelr',
        confirm_main_commit_sha: SHA,
        mode: 'prune',
        source,
        maximum_batches: '1',
        history_gate: 'serialized',
        confirm_operation: 'PRUNE ELIGIBLE PRODUCTION REPLAY PAYLOADS',
      },
    });
  }
});

test('enabled policy refuses a different repository, event, ref, sha, cron or batch bound', () => {
  const variants = [
    { repository: 'someone/else' },
    { eventName: 'workflow_dispatch' },
    { ref: 'refs/heads/feature' },
    { sha: 'bad' },
    { cron: '* * * * *' },
  ];
  for (const variant of variants) {
    assert.throws(() => planScheduledPrune({ policy: POLICY, ...CONTEXT, ...variant }));
  }
  for (const maximumBatches of [0, 26, 50, 1.5, '1']) {
    assert.throws(() =>
      planScheduledPrune({
        policy: {
          enabled: true,
          maximum_batches: { broker: maximumBatches, player_validation: 1 },
        },
        ...CONTEXT,
        cron: '7 * * * *',
      }),
    );
  }
  assert.equal(
    planScheduledPrune({
      policy: {
        enabled: true,
        maximum_batches: { broker: 25, player_validation: 25 },
      },
      ...CONTEXT,
      cron: '7 * * * *',
    }).inputs.maximum_batches,
    '25',
  );
});

test('active or approval-waiting manual prune prevents a second dispatch', async () => {
  const requests = [];
  const result = await dispatchScheduledPrune({
    plan: planFor(),
    token: 'test-token',
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), method: options.method });
      const active = String(url).includes('status=waiting');
      return {
        status: 200,
        json: async () => ({
          total_count: active ? 1 : 0,
          workflow_runs: active ? [{ id: 123 }] : [],
        }),
      };
    },
  });
  assert.equal(result, 'active-prune-exists');
  assert.equal(requests.length, 5);
  assert.ok(requests.every((request) => request.method === 'GET'));
});

test('clean active-run checks dispatch one exact manual prune request', async () => {
  const requests = [];
  const result = await dispatchScheduledPrune({
    plan: planFor('37 * * * *'),
    token: 'test-token',
    nowMs: NOW,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return mockRunHistory()(url, options);
    },
  });
  assert.equal(result, 'dispatched');
  assert.equal(requests.filter((request) => request.options.method === 'GET').length, 28);
  const posts = requests.filter((request) => request.options.method === 'POST');
  assert.equal(posts.length, 1);
  assert.ok(posts[0].url.endsWith('/production-replay-payload-prune.yml/dispatches'));
  assert.deepEqual(JSON.parse(posts[0].options.body), planFor('37 * * * *'));
});

test('GitHub read failure and malformed response fail before dispatch', async () => {
  for (const badResponse of [
    { status: 403 },
    { status: 200, json: async () => ({ total_count: 1, workflow_runs: [] }) },
  ]) {
    const methods = [];
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        fetchImpl: async (_url, options) => {
          methods.push(options.method);
          return badResponse;
        },
      }),
    );
    assert.ok(methods.every((method) => method === 'GET'));
  }
});

test('a modified dispatch target or rejected POST cannot be treated as success', async () => {
  await assert.rejects(
    dispatchScheduledPrune({
      plan: {
        ...planFor(),
        inputs: { ...planFor().inputs, confirm_production_project_ref: 'other-project' },
      },
      token: 'test-token',
      fetchImpl: async () => {
        throw new Error('must not call GitHub');
      },
    }),
  );
  await assert.rejects(
    dispatchScheduledPrune({
      plan: {
        ...planFor(),
        inputs: { ...planFor().inputs, maximum_batches: '50' },
      },
      token: 'test-token',
      fetchImpl: async () => {
        throw new Error('must not call GitHub');
      },
    }),
    /invalid dispatch plan/u,
  );
  let posts = 0;
  await assert.rejects(
    dispatchScheduledPrune({
      plan: planFor(),
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: async (_url, options) => {
        if (options.method === 'POST') {
          posts += 1;
          return { status: 403 };
        }
        return mockRunHistory()(_url, options);
      },
    }),
  );
  assert.equal(posts, 1);
});

test('a failed or cancelled prune cannot be cleared by a later read-only preflight', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const runs = [
      ...healthyRuns(),
      completedRun({
        id: 103,
        source: 'broker',
        conclusion,
        updatedAt: '2026-12-30T11:50:00Z',
      }),
      completedRun({
        id: 104,
        source: 'broker',
        mode: 'preflight_only',
        updatedAt: '2026-12-30T11:55:00Z',
      }),
    ];
    const methods = [];
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        nowMs: NOW,
        fetchImpl: async (url, options) => {
          methods.push(options.method);
          return mockRunHistory(runs)(url, options);
        },
      }),
      /latest broker prune did not succeed/u,
    );
    assert.ok(methods.every((method) => method === 'GET'));
  }
});

test('any failed workflow after the older source success keeps the circuit open', () => {
  const runs = [
    ...healthyRuns(),
    completedRun({
      id: 103,
      source: 'broker',
      mode: 'preflight_only',
      conclusion: 'failure',
      updatedAt: '2026-12-30T11:50:00Z',
    }),
    completedRun({
      id: 104,
      source: 'broker',
      mode: 'preflight_only',
      updatedAt: '2026-12-30T11:55:00Z',
    }),
  ];
  assert.throws(() => requireHealthyRecentPrunes(runs, { nowMs: NOW }), /later prune workflow/u);
  runs.push(completedRun({ id: 105, source: 'broker', updatedAt: '2026-12-30T11:57:00Z' }));
  assert.throws(() => requireHealthyRecentPrunes(runs, { nowMs: NOW }), /later prune workflow/u);
  runs.push(
    completedRun({ id: 106, source: 'player_validation', updatedAt: '2026-12-30T11:58:00Z' }),
  );
  assert.doesNotThrow(() => requireHealthyRecentPrunes(runs, { nowMs: NOW }));
});

test('both sources need a fresh typed successful prune; legacy titles and stale runs do not seed dispatch', () => {
  assert.throws(
    () => requireHealthyRecentPrunes([healthyRuns()[0]], { nowMs: NOW }),
    /player_validation/u,
  );
  assert.throws(
    () =>
      requireHealthyRecentPrunes(
        [
          completedRun({ id: 101, title: 'Production replay-payload prune pilot' }),
          healthyRuns()[1],
        ],
        { nowMs: NOW },
      ),
    /broker/u,
  );
  assert.throws(
    () =>
      requireHealthyRecentPrunes(
        [
          completedRun({
            id: 101,
            source: 'broker',
            createdAt: '2026-12-30T08:00:00Z',
            updatedAt: '2026-12-30T09:00:00Z',
          }),
          healthyRuns()[1],
        ],
        { nowMs: NOW },
      ),
    /created too long ago/u,
  );
});

test('a new reviewed main SHA needs fresh successful source seeds', () => {
  assert.doesNotThrow(() =>
    requireHealthyRecentPrunes(healthyRuns(), { nowMs: NOW, expectedSha: SHA }),
  );
  assert.throws(
    () =>
      requireHealthyRecentPrunes(healthyRuns(), {
        nowMs: NOW,
        expectedSha: 'b'.repeat(40),
      }),
    /another main SHA/u,
  );
});

test('a weeks-old successful re-run cannot seed a new schedule', () => {
  const rerun = completedRun({
    id: 103,
    source: 'broker',
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-30T11:59:00Z',
  });
  assert.throws(
    () => requireHealthyRecentPrunes([...healthyRuns(), rerun], { nowMs: NOW }),
    /created too long ago/u,
  );
});

test('68 UTC days form disjoint four-day buckets and stay under the token budget', () => {
  const buckets = recentUtcBuckets(NOW);
  assert.equal(buckets.length, 17);
  assert.deepEqual(buckets[0], { start: '2026-10-24', end: '2026-10-27' });
  assert.deepEqual(buckets.at(-1), { start: '2026-12-27', end: '2026-12-30' });
  for (let index = 1; index < buckets.length; index += 1) {
    assert.equal(
      Date.parse(`${buckets[index - 1].end}T00:00:00Z`) + 86_400_000,
      Date.parse(`${buckets[index].start}T00:00:00Z`),
    );
  }
  const yearBoundary = recentUtcBuckets(Date.parse('2027-01-01T00:00:00Z'));
  assert.deepEqual(yearBoundary.at(-1), { start: '2026-12-29', end: '2027-01-01' });
  assert.equal(MAX_SCHEDULED_HISTORY_READS_PER_HOUR, 568);
  assert.ok(MAX_SCHEDULED_HISTORY_READS_PER_HOUR < 1000);
});

test('a day-60 failure completed after the seeds opens the circuit', async () => {
  const runs = [
    ...healthyRuns(),
    completedRun({
      id: 103,
      source: 'broker',
      conclusion: 'failure',
      createdAt: '2026-10-31T10:00:00Z',
      updatedAt: '2026-12-30T11:59:00Z',
    }),
  ];
  await assert.rejects(
    dispatchScheduledPrune({
      plan: planFor(),
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: mockRunHistory(runs),
    }),
    /latest broker prune did not succeed/u,
  );
});

test('a late failure at the first lookback bucket boundary is included', async () => {
  for (const createdAt of ['2026-10-24T00:00:00Z', '2026-10-27T23:59:59Z']) {
    const runs = [
      ...healthyRuns(),
      completedRun({
        id: 103,
        source: 'broker',
        conclusion: 'failure',
        createdAt,
        updatedAt: '2026-12-30T11:59:00Z',
      }),
    ];
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        nowMs: NOW,
        fetchImpl: mockRunHistory(runs),
      }),
      /latest broker prune did not succeed/u,
    );
  }
});

test('a full second bucket page is read before dispatch', async () => {
  const preflights = Array.from({ length: 99 }, (_, index) =>
    completedRun({ id: 200 + index, source: 'broker', mode: 'preflight_only' }),
  );
  const requests = [];
  const result = await dispatchScheduledPrune({
    plan: planFor(),
    token: 'test-token',
    nowMs: NOW,
    fetchImpl: async (url, options) => {
      requests.push(String(url));
      return mockRunHistory([...healthyRuns(), ...preflights])(url, options);
    },
  });
  assert.equal(result, 'dispatched');
  assert.equal(requests.filter((url) => url.includes('page=2')).length, 1);
});

test('serialized job repeats complete history after entering the release group', async () => {
  const requests = [];
  await verifyInRun(healthyRuns(), {
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), method: options.method });
      return mockRunHistory([...healthyRuns(), activeScheduledRun()])(url, options);
    },
  });
  assert.equal(requests.length, 18);
  assert.ok(requests.every((request) => request.method === 'GET'));
});

test('the current job can update while the completed-history page remains stable', async () => {
  let currentBucketReads = 0;
  await verifyInRun(healthyRuns(), {
    fetchImpl: async (url, options) => {
      const search = new URL(url).searchParams;
      const self = activeScheduledRun({
        updated_at:
          search.get('created') === '2026-12-27..2026-12-30' && ++currentBucketReads === 2
            ? '2026-12-30T11:59:00Z'
            : '2026-12-30T11:56:00Z',
      });
      return mockRunHistory([...healthyRuns(), self])(url, options);
    },
  });
});

test('a failure after dispatcher approval denies the queued job before its first write', async () => {
  const dispatch = await dispatchScheduledPrune({
    plan: planFor(),
    token: 'test-token',
    nowMs: NOW,
    fetchImpl: mockRunHistory(),
  });
  assert.equal(dispatch, 'dispatched');
  await assert.rejects(
    verifyInRun([
      ...healthyRuns(),
      {
        ...completedRun({
          id: 501,
          source: 'broker',
          conclusion: 'failure',
          createdAt: '2026-10-31T10:00:00Z',
          updatedAt: '2026-12-30T11:59:00Z',
        }),
        run_attempt: 2,
      },
    ]),
    /latest broker prune did not succeed/u,
  );
});

test('serialized job denies another active run, missing self, or a rerun attempt', async () => {
  await assert.rejects(
    verifyInRun([...healthyRuns(), activeScheduledRun({ id: 501, status: 'queued' })]),
    /main-branch prune is still active/u,
  );
  await assert.rejects(
    verifyInRun(healthyRuns(), { fetchImpl: mockRunHistory(healthyRuns()) }),
    /current serialized prune run was not found/u,
  );
  await assert.rejects(
    verifyInRun(healthyRuns(), { currentRun: { ...CURRENT_RUN, attempt: 2 } }),
    /invalid serialized prune identity/u,
  );
  await assert.rejects(
    verifyInRun(healthyRuns(), {
      fetchImpl: mockRunHistory([...healthyRuns(), activeScheduledRun({ run_attempt: 2 })]),
    }),
    /current serialized prune run changed/u,
  );
});

test('a fast failure in the current bucket or an expired in-run scan denies deletion', async () => {
  let currentBucketReads = 0;
  await assert.rejects(
    verifyInRun(healthyRuns(), {
      fetchImpl: async (url, options) => {
        const search = new URL(url).searchParams;
        if (search.get('created') === '2026-12-27..2026-12-30' && ++currentBucketReads === 2) {
          return mockRunHistory([
            ...healthyRuns(),
            activeScheduledRun(),
            completedRun({
              id: 501,
              source: 'broker',
              conclusion: 'failure',
              updatedAt: '2026-12-30T11:59:00Z',
            }),
          ])(url, options);
        }
        return mockRunHistory([...healthyRuns(), activeScheduledRun()])(url, options);
      },
    }),
    /run history changed/u,
  );
  await assert.rejects(
    verifyInRun(healthyRuns(), { clockImpl: () => NOW + 6 * 60_000 }),
    /scan crossed its time window/u,
  );
  await assert.rejects(
    verifyInRun(
      [
        completedRun({
          id: 101,
          source: 'broker',
          createdAt: '2026-12-30T10:01:00Z',
          updatedAt: '2026-12-30T10:02:00Z',
        }),
        healthyRuns()[1],
      ],
      { clockImpl: () => NOW + 3 * 60_000 },
    ),
    /created too long ago/u,
  );
});

test('bucket search cap, changed page count, and final active check fail closed', async () => {
  const crowded = [
    ...healthyRuns(),
    ...Array.from({ length: 799 }, (_, index) =>
      completedRun({ id: 300 + index, source: 'broker', mode: 'preflight_only' }),
    ),
  ];
  await assert.rejects(
    dispatchScheduledPrune({
      plan: planFor(),
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: mockRunHistory(crowded),
    }),
    /completed-run response invalid/u,
  );
  const paged = crowded.slice(0, 101);
  await assert.rejects(
    dispatchScheduledPrune({
      plan: planFor(),
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: async (url, options) => {
        const response = await mockRunHistory(paged)(url, options);
        if (String(url).includes('page=2')) {
          return {
            status: 200,
            json: async () => ({
              total_count: 102,
              workflow_runs: [
                ...paged.slice(100),
                completedRun({ id: 999, source: 'broker', mode: 'preflight_only' }),
              ],
            }),
          };
        }
        return response;
      },
    }),
    /run history changed/u,
  );
  let activeReads = 0;
  let posted = false;
  const result = await dispatchScheduledPrune({
    plan: planFor(),
    token: 'test-token',
    nowMs: NOW,
    fetchImpl: async (url, options) => {
      if (options.method === 'POST') posted = true;
      if (String(url).includes('status=waiting') && ++activeReads === 2) {
        return {
          status: 200,
          json: async () => ({ total_count: 1, workflow_runs: [{ id: 123 }] }),
        };
      }
      return mockRunHistory()(url, options);
    },
  });
  assert.equal(result, 'active-prune-exists');
  assert.equal(posted, false);
});

test('duplicate page IDs and a row outside its UTC bucket stop dispatch', async () => {
  const preflights = Array.from({ length: 99 }, (_, index) =>
    completedRun({ id: 400 + index, source: 'broker', mode: 'preflight_only' }),
  );
  const runs = [...healthyRuns(), ...preflights];
  for (const change of [
    (response) => ({ ...response, workflow_runs: [runs[0]] }),
    (response) => ({
      ...response,
      workflow_runs: [{ ...response.workflow_runs[0], created_at: '2026-12-26T23:59:59Z' }],
    }),
  ]) {
    let posted = false;
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        nowMs: NOW,
        fetchImpl: async (url, options) => {
          if (options.method === 'POST') posted = true;
          const response = await mockRunHistory(runs)(url, options);
          if (!String(url).includes('page=2')) return response;
          const data = await response.json();
          return { status: 200, json: async () => change(data) };
        },
      }),
    );
    assert.equal(posted, false);
  }
});

test('a fast run created after the first current-bucket read stops dispatch', async () => {
  let currentBucketReads = 0;
  let posted = false;
  await assert.rejects(
    dispatchScheduledPrune({
      plan: planFor(),
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: async (url, options) => {
        if (options.method === 'POST') posted = true;
        const search = new URL(url).searchParams;
        if (search.get('created') === '2026-12-27..2026-12-30' && ++currentBucketReads === 2) {
          return mockRunHistory([
            ...healthyRuns(),
            completedRun({
              id: 999,
              source: 'broker',
              conclusion: 'failure',
              updatedAt: '2026-12-30T11:59:00Z',
            }),
          ])(url, options);
        }
        return mockRunHistory()(url, options);
      },
    }),
    /run history changed/u,
  );
  assert.equal(posted, false);
});

test('a scan crossing five minutes or UTC midnight stops before dispatch', async () => {
  for (const finishedAt of [NOW + 6 * 60_000, Date.parse('2026-12-31T00:00:00Z')]) {
    let posted = false;
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        nowMs: NOW,
        clockImpl: () => finishedAt,
        fetchImpl: async (url, options) => {
          if (options.method === 'POST') posted = true;
          return mockRunHistory()(url, options);
        },
      }),
      /scan crossed its time window/u,
    );
    assert.equal(posted, false);
  }
});

test('the dispatcher denies a new main SHA before POST', async () => {
  const plan = planFor();
  plan.inputs.confirm_main_commit_sha = 'b'.repeat(40);
  const methods = [];
  await assert.rejects(
    dispatchScheduledPrune({
      plan,
      token: 'test-token',
      nowMs: NOW,
      fetchImpl: async (url, options) => {
        methods.push(options.method);
        return mockRunHistory()(url, options);
      },
    }),
    /another main SHA/u,
  );
  assert.ok(methods.every((method) => method === 'GET'));
});

test('malformed or incomplete completed-run history fails closed', async () => {
  for (const runs of [
    [{ ...healthyRuns()[0], repository: { full_name: 'other/repository' } }, healthyRuns()[1]],
    [{ ...healthyRuns()[0], status: 'in_progress' }, healthyRuns()[1]],
    [{ ...healthyRuns()[0], conclusion: null }, healthyRuns()[1]],
    [healthyRuns()[0], { ...healthyRuns()[1], id: healthyRuns()[0].id }],
  ]) {
    assert.throws(() => requireHealthyRecentPrunes(runs, { nowMs: NOW }));
  }
  const crowdedWindow = [
    ...healthyRuns(),
    ...Array.from({ length: 98 }, (_, index) =>
      completedRun({
        id: 200 + index,
        source: 'broker',
        mode: 'preflight_only',
        updatedAt: '2026-12-30T11:50:00Z',
      }),
    ),
  ];
  assert.doesNotThrow(() => requireHealthyRecentPrunes(crowdedWindow, { nowMs: NOW }));
  const methods = [];
  for (const badResponse of [
    { status: 200, json: async () => ({ total_count: 2, workflow_runs: [] }) },
    // A 101st, older-created row omitted by the first page could have failed only now.
    { status: 200, json: async () => ({ total_count: 101, workflow_runs: crowdedWindow }) },
    { status: 403 },
  ]) {
    await assert.rejects(
      dispatchScheduledPrune({
        plan: planFor(),
        token: 'test-token',
        nowMs: NOW,
        fetchImpl: async (url, options) => {
          methods.push(options.method);
          if (String(url).includes('created=')) return badResponse;
          return mockRunHistory()(url, options);
        },
      }),
    );
  }
  assert.ok(methods.every((method) => method === 'GET'));
});

test('no scheduled workflow exists, policy is off, and manual safety gates remain', async () => {
  const policy = JSON.parse(
    await readFile(new URL('./replay-payload-schedule-policy.json', import.meta.url), 'utf8'),
  );
  await assert.rejects(
    readFile(
      new URL('../../.github/workflows/production-replay-payload-schedule.yml', import.meta.url),
    ),
    { code: 'ENOENT' },
  );
  const manualWorkflow = await readFile(
    new URL('../../.github/workflows/production-replay-payload-prune.yml', import.meta.url),
    'utf8',
  );
  const indexWorkflow = await readFile(
    new URL('../../.github/workflows/production-replay-player-age-index.yml', import.meta.url),
    'utf8',
  );
  assert.equal(policy.enabled, false);
  assert.deepEqual(policy.maximum_batches, { broker: 1, player_validation: 1 });
  assert.match(manualWorkflow, /group: supabase-production-release/u);
  assert.match(manualWorkflow, /environment: production/u);
  assert.match(manualWorkflow, /MAX_RUN_WAL_BYTES: '33554432'/u);
  assert.match(manualWorkflow, /MAX_DATABASE_BYTES: '15032385536'/u);
  assert.match(manualWorkflow, /require-production-ci\.mjs/u);
  assert.match(manualWorkflow, /history_gate:\s*\r?\n\s*description:/u);
  assert.match(manualWorkflow, /CONFIRMED_HISTORY_GATE: \$\{\{ inputs\.history_gate \}\}/u);
  assert.match(manualWorkflow, /GH_TOKEN: \$\{\{ github\.token \}\}/u);
  const serializedGate = manualWorkflow.indexOf(
    'node infra/operations/schedule-replay-payload-prune.mjs --verify-serialized-prune',
  );
  const firstBatch = manualWorkflow.indexOf('for ((batch=1; batch<=CONFIRMED_BATCHES; batch++))');
  assert.ok(serializedGate > 0 && firstBatch > serializedGate);
  assert.match(
    manualWorkflow,
    /^run-name: Replay \$\{\{ inputs\.mode \}\} \$\{\{ inputs\.source \}\}/mu,
  );
  assert.match(indexWorkflow, /MAX_DATABASE_BYTES: '15032385536'/u);
  assert.match(indexWorkflow, /MAX_INDEX_WAL_BYTES: '1073741824'/u);
  assert.match(indexWorkflow, /PREFLIGHT_MIN_FREE_BYTES: '6442450944'/u);
  assert.match(indexWorkflow, /IN_RUN_MIN_FREE_BYTES: '5368709120'/u);
  assert.match(indexWorkflow, /require-production-ci\.mjs/u);
});
