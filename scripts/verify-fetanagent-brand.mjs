import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const legacyNames = ['pay' + 'replayy', 'pay' + 'relayy', 'pay' + 'relay'];
const legacyPattern = new RegExp(legacyNames.join('|'), 'i');

// The product download uses the repository's existing, externally assigned owner/name. This is
// an exact URL exception, not permission to reintroduce the former product name into UI copy.
const repositorySlug = ['pay', 'relayy'].join('');
const companionReleasesUrl = `https://github.com/${repositorySlug}/${repositorySlug}/releases`;
const companionReleaseAssetUrl = `${companionReleasesUrl}/latest/download/FetanAgent-Windows-Companion.zip`;
const exactCompanionReleaseLinks = [
  companionReleaseAssetUrl + '.sha256',
  companionReleaseAssetUrl,
  companionReleasesUrl,
];

// The production CI gate and prepared replay dispatcher must bind GitHub's
// externally assigned repository identity literally, and tests must verify it. Allow
// only these complete code lines in the listed files, not any whole
// file, arbitrary repository mentions, product copy, or legacy-named paths.
const exactRepositoryIdentityLines = new Map([
  [
    'infra/operations/require-production-ci.mjs',
    new Set([`const REPOSITORY = '${repositorySlug}/${repositorySlug}';`]),
  ],
  [
    'infra/operations/schedule-replay-payload-prune.mjs',
    new Set([`const REPOSITORY = '${repositorySlug}/${repositorySlug}';`]),
  ],
  [
    'infra/operations/report-replay-retention.mjs',
    new Set([`const REPOSITORY = '${repositorySlug}/${repositorySlug}';`]),
  ],
  [
    'infra/operations/report-replay-retention.test.mjs',
    new Set([`    repository: { full_name: '${repositorySlug}/${repositorySlug}' },`]),
  ],
  [
    'infra/operations/start-activation-diagnostic-receiver.mjs',
    new Set([`const REPOSITORY = '${repositorySlug}/${repositorySlug}';`]),
  ],
  [
    'infra/operations/require-production-ci.test.mjs',
    new Set([
      `  repository: '${repositorySlug}/${repositorySlug}',`,
      String.raw`    assert.match(url.pathname, /^\/repos\/${repositorySlug}\/${repositorySlug}\/actions\//u);`,
    ]),
  ],
  [
    'infra/operations/schedule-replay-payload-prune.test.mjs',
    new Set([`  repository: '${repositorySlug}/${repositorySlug}',`]),
  ],
]);

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean);

const violations = [];

for (const file of files) {
  const normalizedFile = file.replaceAll('\\', '/');

  // Applied migrations are immutable audit history. The forward rename migration
  // also needs the legacy role names in order to rename them safely by role OID.
  if (normalizedFile.startsWith('supabase/migrations/')) {
    continue;
  }

  if (!existsSync(file)) {
    continue;
  }

  if (legacyPattern.test(normalizedFile)) {
    violations.push(`${normalizedFile}: legacy brand in path`);
  }

  const contents = readFileSync(file);
  if (contents.includes(0)) {
    continue;
  }

  const lines = contents.toString('utf8').split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    if (exactRepositoryIdentityLines.get(normalizedFile)?.has(line)) {
      continue;
    }
    const productText =
      normalizedFile === 'apps/admin/src/owner-dashboard.ts'
        ? exactCompanionReleaseLinks.reduce(
            (text, url) => text.replaceAll(`href="${url}"`, 'href=""'),
            line,
          )
        : line;
    if (legacyPattern.test(productText)) {
      violations.push(`${normalizedFile}:${index + 1}: legacy brand in content`);
    }
  }
}

if (violations.length > 0) {
  console.error('FetanAgent brand verification failed:');
  for (const violation of violations) {
    console.error(`- ${violation}`);
  }
  process.exitCode = 1;
} else {
  console.log('FetanAgent brand verification passed.');
}
