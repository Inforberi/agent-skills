import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function run(args) {
  return spawnSync(process.execPath, [join(root, 'evals/run.mjs'), '--client', 'generic', '--scenario', 'typo-fix', '--dry-run', ...args], { encoding: 'utf8' });
}
test('three arms each occupy all three positions in three rounds', () => {
  const result = run(['--routed', '--bare', '--repeat', '3']);
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout).results;
  for (const pos of [0, 1, 2]) {
    assert.equal(new Set([rows[pos], rows[pos+3], rows[pos+6]].map(row => row.variant)).size, 3);
  }
});
test('paired-routed runs only two arms per round, including a pre-universal route', t => {
  const snapshot = mkdtempSync(join(tmpdir(), 'eval-legacy-'));
  t.after(() => rmSync(snapshot, { recursive: true, force: true }));
  mkdirSync(join(snapshot, 'skills'));
  cpSync(join(root, 'skills/setup-agent-skills'), join(snapshot, 'skills/setup-agent-skills'), { recursive: true });
  rmSync(join(snapshot, 'skills/setup-agent-skills/assets/capabilities.json'));
  const result = run(['--paired-routed', '--baseline', snapshot, '--repeat', '2']);
  assert.equal(result.status, 0, result.stderr);
  const { results, allPassed } = JSON.parse(result.stdout);
  assert.equal(allPassed, true);
  assert.deepEqual(results.map(row => row.variant), ['baseline-routed', 'routed', 'routed', 'baseline-routed']);
  assert.deepEqual(results[0].routeIntent, { mode: null, source: 'legacy-query' });
  assert.equal(results[1].routeIntent.source, 'inferred');
});
test('ambiguous and unpaired requests fail before starting a trial', () => {
  for (const args of [[], ['--baseline', root, '--bare'], ['--baseline', root, '--routed']]) {
    const result = run(['--paired-routed', ...args]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--paired-routed requires --baseline/);
  }
});
