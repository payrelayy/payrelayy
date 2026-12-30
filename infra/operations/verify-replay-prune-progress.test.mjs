import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyPruneProgress } from './verify-replay-prune-progress.mjs';

const baseline = '5500|5000|5500|0';

test('a source run accepts only its exact durable deletion and mirror deltas', () => {
  assert.deepEqual(
    verifyPruneProgress({
      source: 'broker',
      before: baseline,
      after: '5750|5250|5750|0',
      confirmed: '250|250|250',
      sweepComplete: 'f',
    }),
    { source: 'broker', scanned: 250, mirrored: 250, deleted: 250, sweepComplete: 'f' },
  );
  // Existing compact keys may already be present, so zero new mirrors is valid.
  assert.doesNotThrow(() =>
    verifyPruneProgress({
      source: 'player_validation',
      before: baseline,
      after: '5750|5000|5750|0',
      confirmed: '250|0|250',
      sweepComplete: 'f',
    }),
  );
});

test('an empty eligible sweep advances its durable sweep counter once', () => {
  assert.doesNotThrow(() =>
    verifyPruneProgress({
      source: 'broker',
      before: baseline,
      after: '5500|5000|5500|1',
      confirmed: '0|0|0',
      sweepComplete: 't',
    }),
  );
  assert.throws(() =>
    verifyPruneProgress({
      source: 'broker',
      before: baseline,
      after: baseline,
      confirmed: '0|0|0',
      sweepComplete: 'f',
    }),
  );
});

test('another operator, stale read, skipped delete, or malformed result stops the run', () => {
  for (const after of [
    '5751|5250|5751|0',
    '5750|5250|5749|0',
    '5750|5250|5750|1',
    '5499|5250|5750|0',
  ]) {
    assert.throws(() =>
      verifyPruneProgress({
        source: 'broker',
        before: baseline,
        after,
        confirmed: '250|250|250',
        sweepComplete: 'f',
      }),
    );
  }
  for (const confirmed of ['250|251|250', '250|250|249', '250|NaN|250']) {
    assert.throws(() =>
      verifyPruneProgress({
        source: 'broker',
        before: baseline,
        after: '5750|5250|5750|0',
        confirmed,
        sweepComplete: 'f',
      }),
    );
  }
});
