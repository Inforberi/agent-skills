import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = new URL('./sync-start.mjs', import.meta.url);
const run = (path, ...args) => spawnSync(process.execPath, [path, ...args], { encoding: 'utf8' });

test('the checked-in chat entry matches the project instructions', () => {
  const result = run(fileURLToPath(script), '--check');
  assert.equal(result.status, 0, result.stderr);
});

test('portable entry is reproducible and stale checks never rewrite it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const refs = join(dir, 'skills/setup-agent-skills/references');
  const cli = join(dir, 'scripts/sync-start.mjs');
  const target = join(dir, 'START.md');
  mkdirSync(refs, { recursive: true }); mkdirSync(join(dir, 'scripts'));
  copyFileSync(script, cli);
  const core = '## Правила\n\nОткрой только нужное: café, № 3.\n';
  writeFileSync(join(refs, 'project-rules.md'), core);
  assert.equal(run(cli).status, 1);
  assert.equal(existsSync(target), false);
  assert.equal(run(cli, '--write').status, 0);
  const expected = readFileSync(target, 'utf8');
  assert.ok(expected.includes(core));
  assert.equal(run(cli, '--write').status, 0);
  assert.equal(readFileSync(target, 'utf8'), expected);
  writeFileSync(target, 'stale');
  assert.equal(run(cli, '--check').status, 1);
  assert.equal(readFileSync(target, 'utf8'), 'stale');
});
