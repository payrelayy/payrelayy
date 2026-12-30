// A read-only, fail-closed disk preflight for the manual replay payload prune.
// Supabase metrics are refreshed about once a minute; every batch is still
// bounded independently by the SQL function and the workflow's WAL budget.
const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
const metricLine =
  /^(node_filesystem_(?:avail_bytes|size_bytes|readonly))\{([^}]*)\}\s+([^\s]+)(?:\s+\d+)?$/u;
const labelPart = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"(?:,|$)/guy;

function parseLabels(raw) {
  const labels = {};
  let offset = 0;
  while (offset < raw.length) {
    labelPart.lastIndex = offset;
    const match = labelPart.exec(raw);
    if (!match) throw new Error('Malformed database filesystem metric labels.');
    if (Object.hasOwn(labels, match[1])) throw new Error('Duplicate metric label.');
    labels[match[1]] = match[2].replace(/\\(.)/gu, '$1');
    offset = labelPart.lastIndex;
  }
  return labels;
}

export function parseDatabaseFilesystemMetrics(body, projectRef, provisionedBytes) {
  if (
    typeof body !== 'string' ||
    body.length > 8_000_000 ||
    !/^[a-z0-9]{20}$/u.test(projectRef) ||
    !Number.isSafeInteger(provisionedBytes) ||
    provisionedBytes < 8 * 2 ** 30
  ) {
    throw new Error('Invalid database metrics preflight input.');
  }
  const devices = new Map();
  for (const line of body.split(/\r?\n/u)) {
    if (!line.startsWith('node_filesystem_')) continue;
    const match = metricLine.exec(line);
    if (!match) continue;
    const labels = parseLabels(match[2]);
    if (labels.supabase_project_ref !== projectRef || labels.service_type !== 'db') {
      continue;
    }
    if (!labels.mountpoint?.startsWith('/') || !labels.device || !labels.fstype) continue;
    if (['tmpfs', 'devtmpfs', 'overlay'].includes(labels.fstype)) continue;
    if (!numeric.test(match[3])) throw new Error('Invalid database disk metric value.');
    const value = Number(match[3]);
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Invalid database disk metric magnitude.');
    }
    const deviceKey = [labels.device, labels.fstype, labels.mountpoint].join('|');
    const metrics = devices.get(deviceKey) ?? {};
    if (Object.hasOwn(metrics, match[1])) {
      throw new Error('Duplicate database disk metric.');
    }
    metrics[match[1]] = value;
    devices.set(deviceKey, metrics);
  }
  const candidates = [...devices.values()].filter(
    (metrics) =>
      Number.isSafeInteger(metrics.node_filesystem_avail_bytes) &&
      Number.isSafeInteger(metrics.node_filesystem_size_bytes) &&
      metrics.node_filesystem_size_bytes >= provisionedBytes * 0.8 &&
      metrics.node_filesystem_size_bytes <= provisionedBytes * 1.2,
  );
  if (candidates.length !== 1) {
    throw new Error('Exactly one provisioned database filesystem must be identified.');
  }
  const disk = candidates[0];
  if (disk.node_filesystem_readonly !== 0) {
    throw new Error('Database filesystem writable status is unavailable or read-only.');
  }
  if (disk.node_filesystem_avail_bytes > disk.node_filesystem_size_bytes) {
    throw new Error('Available database disk exceeds provisioned size.');
  }
  return {
    availableBytes: disk.node_filesystem_avail_bytes,
    sizeBytes: disk.node_filesystem_size_bytes,
  };
}

async function fetchText(url, token) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Supabase disk preflight returned HTTP ${response.status}.`);
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > 8_000_000) throw new Error('Supabase disk response was too large.');
  return response.text();
}

async function main() {
  const projectRef = process.env.PRODUCTION_PROJECT_REF;
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const minimumFree = Number(process.env.REPLAY_MIN_FREE_BYTES);
  if (
    !/^[a-z0-9]{20}$/u.test(projectRef ?? '') ||
    !token ||
    !Number.isSafeInteger(minimumFree) ||
    minimumFree < 5 * 2 ** 30
  ) {
    throw new Error('Protected disk preflight configuration is incomplete.');
  }
  const base = `https://api.supabase.com/v1/projects/${projectRef}`;
  const [diskConfigBody, metricsBody] = await Promise.all([
    fetchText(`${base}/config/disk`, token),
    fetchText(`${base}/analytics/metrics`, token),
  ]);
  const diskConfig = JSON.parse(diskConfigBody);
  const sizeGb = diskConfig?.attributes?.size_gb;
  if (!Number.isFinite(sizeGb) || sizeGb < 8 || sizeGb > 65_536) {
    throw new Error('Supabase provisioned disk size is unavailable.');
  }
  const disk = parseDatabaseFilesystemMetrics(
    metricsBody,
    projectRef,
    Math.round(sizeGb * 2 ** 30),
  );
  if (process.env.REPLAY_DISK_REPORT_ONLY !== '1' && disk.availableBytes < minimumFree) {
    throw new Error('Database filesystem is below the free-disk reserve.');
  }
  process.stdout.write(`${disk.availableBytes}|${disk.sizeBytes}\n`);
}

if (process.argv[1]?.endsWith('check-replay-payload-disk.mjs')) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Disk preflight failed.'}\n`);
    process.exitCode = 1;
  });
}
