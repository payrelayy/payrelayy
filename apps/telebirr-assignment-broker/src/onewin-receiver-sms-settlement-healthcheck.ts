import { readFile } from 'node:fs/promises';

try {
  const timestamp = Number(await readFile('/tmp/onewin-receiver-sms-settlement-heartbeat', 'utf8'));
  if (!Number.isSafeInteger(timestamp) || timestamp > Date.now() || Date.now() - timestamp > 60_000)
    process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
