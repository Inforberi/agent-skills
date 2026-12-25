import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readUsage as detailed } from '../evals/usage.mjs';

// The legacy projection remains stable; accounting is checked separately.
const readUsage=(...args)=>{ const {usage,tokens}=detailed(...args); return {usage,tokens}; };

test('Gemini folds whole JSON stats per model without counting cache twice or dropping reasoning', () => {
  const stats = { models: {
    x: { tokens: { input: 7, prompt: 8, cached: 1, candidates: 2, thoughts: 4 } },
    y: { tokens: { input: 4, prompt: 6, cached: 2, candidates: 0, thoughts: 0 } },
  }, tools: { totalCalls: 2 } };
  const decode = () => readUsage('gemini', JSON.stringify({ response: 'ok', stats }, null, 2));
  assert.deepEqual(decode(), { usage: stats, tokens: { input: 14, cached: 3, output: 6 } });
  delete stats.models.y.tokens.thoughts;
  assert.equal(decode().tokens.output, null);
});

test('Claude JSON can be multiline; cache creation/read are separate from base input', () => {
  const usage = { input_tokens: 4, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 0 };
  assert.deepEqual(readUsage('claude', JSON.stringify({ type: 'result', usage }, null, 2)),
    { usage, tokens: { input: 9, cached: 3, output: 0 } });
  delete usage.cache_creation_input_tokens;
  assert.equal(readUsage('claude', JSON.stringify({ usage })).tokens.input, null);
});

test('Codex counts completed turns once and preserves every usage payload', () => {
  const a = { input_tokens: 200, cached_input_tokens: 15, output_tokens: 2 };
  const b = { input_tokens: 4, cached_input_tokens: 1, output_tokens: 0 };
  const line = usage => JSON.stringify({ type: 'turn.completed', usage });
  const unrelated = JSON.stringify({ type: 'item.completed', usage: a });
  assert.deepEqual(readUsage('codex', [line(a), JSON.stringify({type:'turn.started'}), unrelated, line(b)].join('\n')),
    { usage: { turns: [a, b] }, tokens: { input: 204, cached: 16, output: 2 } });
  assert.deepEqual(readUsage('codex', line(a)).usage, a);
  assert.deepEqual(readUsage('codex', line(a)+'\n'+line(null)).tokens, { input: null, cached: null, output: null });
});

test('missing usage is not reported as zero; generic templates keep their native payload', () => {
  for (const cli of ['claude', 'codex', 'gemini', 'generic']) {
    assert.deepEqual(readUsage(cli, 'diagnostic\n{}'), { usage: null, tokens: null });
  }
  for (const [client, custom] of [['generic', false], ['gemini', true], ['codex', true]]) {
    assert.deepEqual(readUsage(client, 'info\n{"usage":{"x":2}}', custom), { usage: { x: 2 }, tokens: null });
  }
});

// Exercise the public runner without a CLI, credentials, or model calls.
test('dry-run keeps the bare, first-task route and full install distinct', () => {
  const res = spawnSync(process.execPath, [fileURLToPath(new URL('../evals/run.mjs', import.meta.url)),
    '--client', 'generic', '--scenario', 'idempotency', '--bare', '--routed', '--dry-run'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const { allPassed, results } = JSON.parse(res.stdout);
  assert.equal(allPassed, true);
  const [bare, routed, full] = results;
  assert.deepEqual(results.map(row => row.variant), ['bare', 'routed', 'current']);
  assert.ok(results.every(row => row.rejectedWrong && row.accepted && row.setupSeconds >= 0));
  assert.deepEqual(bare.installedSkills, []);
  assert.equal(routed.routeIntent.source, 'inferred');
  assert.ok(routed.installedSkills.includes('setup-agent-skills'));
  assert.ok(routed.installedSkills.length < full.installedSkills.length);
  assert.ok(routed.installedSkills.every(name => full.installedSkills.includes(name)));
});

test('live entry point records formatted Gemini summary while a local stub edits the fixture', () => {
  const stats = { models: { mock: { tokens: { prompt: 8, cached: 3, candidates: 2, thoughts: 1 } } } };
  const js = 'require("node:fs").writeFileSync("guide.md","## Install\\n");' +
    'console.log(JSON.stringify(' + JSON.stringify({ response: 'done', stats }) + ', null, 2))';
  // argv is passed directly to a local, offline stub.
  const argv = JSON.stringify([process.execPath, '-e', js]);
  const res = spawnSync(process.execPath, [fileURLToPath(new URL('../evals/run.mjs', import.meta.url)),
    '--client', 'gemini', '--scenario', 'typo-fix', '--argv', argv], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const [row] = JSON.parse(res.stdout).results;
  assert.equal(row.accepted, true);
  assert.deepEqual(row.usage, stats);
  assert.deepEqual(row.tokens, { input: 8, cached: 3, output: 3 });
});
