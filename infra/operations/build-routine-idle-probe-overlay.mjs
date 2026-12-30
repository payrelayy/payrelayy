import { readFile, writeFile } from 'node:fs/promises';

const [, , requestedState, sourcePath, destinationPath] = process.argv;
if (
  !['disabled', 'enabled'].includes(requestedState) ||
  !sourcePath ||
  !destinationPath ||
  sourcePath === destinationPath
) {
  throw new Error('Expected an explicit broker idle probe state, source, and destination.');
}

const source = await readFile(sourcePath, 'utf8');
const anchor = "      INTERNAL_COMPANION_ROUTINE_DEPOSITS_ENABLED: 'true'\n";
const probeSetting = "      INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED: 'true'\n";
if (
  source.split(anchor).length !== 2 ||
  source.includes('INTERNAL_COMPANION_ROUTINE_IDLE_PROBE_V2_ENABLED') ||
  source.includes('\r')
) {
  throw new Error('The reviewed routine transport overlay has drifted.');
}

const output =
  requestedState === 'enabled' ? source.replace(anchor, `${anchor}${probeSetting}`) : source;
await writeFile(destinationPath, output, { flag: 'wx', mode: 0o600 });
