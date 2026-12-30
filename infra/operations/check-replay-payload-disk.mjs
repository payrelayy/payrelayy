// Read-only, fail-closed filesystem preflight for manual replay retention.
// Use Supabase's project disk-utilization API, whose timestamp and filesystem
// byte counters come from the same response and require only Disk config: Read.
const gib = 2 ** 30;
const maxResponseLength = 16_384;
const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/u;

export function parseDatabaseDiskUtilization(body, nowMs = Date.now()) {
  if (typeof body !== 'string' || body.length > maxResponseLength || !Number.isSafeInteger(nowMs)) {
    throw new Error('Invalid database disk-utilization response.');
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error('Invalid database disk-utilization JSON.');
  }
  const timestamp = payload?.timestamp;
  if (typeof timestamp !== 'string' || !utcTimestamp.test(timestamp)) {
    throw new Error('Database disk-utilization timestamp is unavailable or not UTC.');
  }
  const observedMs = Date.parse(timestamp);
  if (
    !Number.isFinite(observedMs) ||
    observedMs > nowMs + 60_000 ||
    nowMs - observedMs > 5 * 60_000
  ) {
    throw new Error('Database disk-utilization measurement is stale or in the future.');
  }
  const sizeBytes = payload?.metrics?.fs_size_bytes;
  const availableBytes = payload?.metrics?.fs_avail_bytes;
  const usedBytes = payload?.metrics?.fs_used_bytes;
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 8 * gib ||
    sizeBytes > 65_536 * gib ||
    !Number.isSafeInteger(availableBytes) ||
    availableBytes < 0 ||
    !Number.isSafeInteger(usedBytes) ||
    usedBytes < 0 ||
    availableBytes > sizeBytes ||
    usedBytes > sizeBytes ||
    availableBytes + usedBytes > sizeBytes
  ) {
    throw new Error('Database disk-utilization byte counters are inconsistent.');
  }
  return { availableBytes, sizeBytes };
}

async function fetchDiskUtilization(projectRef, token) {
  const url = `https://api.supabase.com/v1/projects/${projectRef}/config/disk/util`;
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error('Supabase disk-utilization request failed.');
  }
  if (!response.ok) {
    const scope = response.status === 403 ? ' Check Disk config: Read only permission.' : '';
    throw new Error(`Supabase disk-utilization endpoint returned HTTP ${response.status}.${scope}`);
  }
  const length = Number(response.headers.get('content-length') ?? 0);
  if (!Number.isSafeInteger(length) || length < 0 || length > maxResponseLength) {
    throw new Error('Supabase disk-utilization response was too large.');
  }
  const body = await response.text();
  if (body.length > maxResponseLength) {
    throw new Error('Supabase disk-utilization response was too large.');
  }
  return body;
}

async function main() {
  const projectRef = process.env.PRODUCTION_PROJECT_REF;
  const token = process.env.SUPABASE_DISK_READ_TOKEN;
  const minimumFree = Number(process.env.REPLAY_MIN_FREE_BYTES);
  if (
    !/^[a-z0-9]{20}$/u.test(projectRef ?? '') ||
    !token ||
    !Number.isSafeInteger(minimumFree) ||
    minimumFree < 5 * gib
  ) {
    throw new Error('Protected disk preflight configuration is incomplete.');
  }
  const disk = parseDatabaseDiskUtilization(await fetchDiskUtilization(projectRef, token));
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
