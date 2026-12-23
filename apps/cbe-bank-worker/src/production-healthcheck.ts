import { readFile } from 'node:fs/promises';

try {
  const timestamp = Number(await readFile('/tmp/cbe-bank-worker-heartbeat', 'utf8'));
  if (!Number.isSafeInteger(timestamp) || timestamp > Date.now() || Date.now() - timestamp > 30_000)
    process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
