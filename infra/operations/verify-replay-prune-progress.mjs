import { pathToFileURL } from 'node:url';

function deny(reason) {
  throw new Error(`Replay prune progress check denied: ${reason}.`);
}

function counters(value, length, label) {
  if (typeof value !== 'string' || !/^\d+(?:\|\d+)*$/u.test(value)) deny(`invalid ${label}`);
  const parsed = value.split('|').map(Number);
  if (parsed.length !== length || parsed.some((number) => !Number.isSafeInteger(number))) {
    deny(`invalid ${label}`);
  }
  return parsed;
}

export function verifyPruneProgress({ source, before, after, confirmed, sweepComplete }) {
  if (source !== 'broker' && source !== 'player_validation') deny('invalid source');
  if (sweepComplete !== 't' && sweepComplete !== 'f') deny('invalid sweep result');
  const previous = counters(before, 4, 'baseline counters');
  const durable = counters(after, 4, 'durable counters');
  const local = counters(confirmed, 3, 'confirmed results');
  if (local[0] === 0 && sweepComplete !== 't')
    deny('a run made no progress without finishing a sweep');
  if (local[2] !== local[0] || local[1] > local[2]) deny('impossible confirmed results');
  const expected = [local[0], local[1], local[2], sweepComplete === 't' ? 1 : 0];
  for (let index = 0; index < previous.length; index += 1) {
    if (durable[index] < previous[index] || durable[index] - previous[index] !== expected[index]) {
      deny('durable source counters differ from this run');
    }
  }
  return { source, scanned: local[0], mirrored: local[1], deleted: local[2], sweepComplete };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 5) deny('invalid invocation');
    const result = verifyPruneProgress({
      source: args[0],
      before: args[1],
      after: args[2],
      confirmed: args[3],
      sweepComplete: args[4],
    });
    console.log(`Durable ${result.source} progress matches ${result.deleted} confirmed deletions.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Replay prune progress check denied.');
    process.exitCode = 1;
  }
}
