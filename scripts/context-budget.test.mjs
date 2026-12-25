import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'context-budget-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  return {
    cwd,
    put(path, text) {
      const file = join(cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    run(name, args, data) {
      const script = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + name + '.mjs', import.meta.url));
      const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', input: data && JSON.stringify(data) });
      assert.ifError(result.error);
      return result;
    },
  };
}

test('global context budget covers UTF-8 output, escaped JSON, all targets and final LF', t => {
  const repo = fixture(t);
  const files = ['a.js', 'b.js', 'c.js'];
  for (const file of files) repo.put(file, Array.from({ length: 60 }, (_, i) =>
    `function example${i}() { return "🧭Путь/путь"; }`).join('\n'));
  for (const flags of [['--json'], [], ['--card', '--embed', '--goal', 'Пример']]) {
    const { status, stderr, stdout } = repo.run('context-pack', [...flags, '--max-bytes', '1200', ...files]);
    assert.equal(status, 0, stderr);
    assert.ok(Buffer.byteLength(stdout) <= 1200);
    if (flags.includes('--json')) {
      const parsed = JSON.parse(stdout);
      assert.ok(parsed.omitted > 0);
      assert.ok(parsed.items[0].symbols.length > 0 && parsed.items[0].symbols.length < 60);
    } else assert.match(stdout, /OMITTED:/);
    if (flags.includes('--card')) for (const field of ['GOAL:', 'CWD:', 'FILES:', 'CONTRACTS:', 'DO NOT:', 'CHECK:', 'REPORT:']) assert.ok(stdout.includes(field));
  }
  const one = JSON.parse(repo.run('context-pack', ['--json', '--max-lines', '1', 'a.js']).stdout);
  assert.equal(one.items[0].symbols.length, 1);
  assert.equal(one.items[0].omittedSymbols, 59);
  const tooSmall = repo.run('context-pack', ['--card', '--check', 'preserve this command', '--max-bytes', '40', 'a.js']);
  assert.notEqual(tooSmall.status, 0);
  assert.equal(tooSmall.stdout, '');
  assert.match(tooSmall.stderr, /Required fields/);
});

test('scoped checks preserve owner CWD and never silently cover unknown targets', t => {
  const repo = fixture(t);
  const files = ['apps/a/src/index.js', 'apps/a/src/view.js', 'services/b/index.js'];
  for (const file of [...files, 'tool.js']) repo.put(file, 'export const value = 2;');
  for (const cwd of ['apps/a', 'services/b']) repo.put(cwd + '/package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  const r = repo.run('context-pack', ['--json', ...files, 'tool.js']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.checkCommand, null);
  assert.deepEqual(parsed.checks, ['apps/a', 'services/b'].map(cwd => ({ cwd, command: 'npm run test' })));
  assert.equal(parsed.uncheckedFiles, 1);
  const card = repo.run('context-pack', ['--card', ...files]);
  assert.match(card.stdout, /^CHECK: none$/m);
  assert.match(card.stdout, /CHECK CANDIDATES \(not authorized\): \[cwd: apps\/a\] npm run test; \[cwd: services\/b\] npm run test/);
});

test('check discovery is advisory; only a caller-declared check is reported as CHECK', t => {
  const repo = fixture(t);
  repo.put('main.js', 'export const x = 1;');
  repo.put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  const run = (...args) => {
    const r = repo.run('context-pack', [...args, 'main.js:1-1']);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const declared = 'npm test -- my-case';
  for (const flags of [[], ['--card']]) {
    const inferred = run(...flags);
    assert.match(inferred, /^CHECK: none$/m);
    assert.match(inferred, /^CHECK CANDIDATES \(not authorized\): npm run test$/m);
    const explicit = run(...flags, '--check', declared);
    assert.match(explicit, /^CHECK: npm test -- my-case$/m);
    assert.match(explicit, /^CHECK AUTHORITY: requires user permission$/m);
    assert.doesNotMatch(explicit, /^CHECK CANDIDATES/m);
    const denied = run(...flags, '--check', 'none');
    assert.match(denied, /^CHECK: none$/m);
    assert.doesNotMatch(denied, /^CHECK CANDIDATES|npm run test/m);
  }
  const explicit = JSON.parse(run('--json', '--check', declared));
  assert.equal(explicit.checkCommand, declared);
  assert.equal(explicit.checkSource, 'declared');
  assert.deepEqual(explicit.checks, [{ cwd: '.', command: declared }]);
  const denied = JSON.parse(run('--json', '--check', 'none'));
  assert.equal(denied.checkCommand, null);
  assert.equal(denied.checkSource, 'none');
  assert.deepEqual(denied.checks, []);
  assert.deepEqual(denied.write, []);
});

test('explicit no-check skips test directory discovery and omits related tests', t => {
  const repo = fixture(t);
  repo.put('main.js', 'export const x = 1;');
  repo.put('tests/main.test.js', 'throw new Error("never execute");');
  repo.put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  repo.put('trace-readdir.cjs', `
    const fs = require('node:fs');
    const path = require('node:path');
    const original = fs.readdirSync;
    fs.readdirSync = function (dir, ...args) {
      if (path.basename(String(dir)) === 'tests') process.stderr.write('TEST_DIR_READ\\n');
      return original.call(this, dir, ...args);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const cli = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/context-pack.mjs', import.meta.url));
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['--require', join(repo.cwd, 'trace-readdir.cjs'), cli, ...args, 'main.js'], {
      cwd: repo.cwd, encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  for (const flags of [[], ['--check', 'npm test']]) {
    const { stdout, stderr } = run('--card', ...flags);
    assert.match(stdout, /^RELATED TESTS: tests\/main\.test\.js$/m);
    assert.match(stderr, /TEST_DIR_READ/);
  }
  for (const flags of [[], ['--card'], ['--json']]) {
    const { stdout, stderr } = run(...flags, '--check', 'none');
    assert.doesNotMatch(stdout, /tests\/main\.test\.js|RELATED TESTS:/);
    assert.doesNotMatch(stderr, /TEST_DIR_READ/);
    if (flags.includes('--json')) assert.deepEqual(JSON.parse(stdout).relatedTests, []);
  }
});

test('compact session recovers NEXT and CHECK before verbose state, git and stack', t => {
  const repo = fixture(t);
  execFileSync('git', ['init', '-q'], { cwd: repo.cwd });
  for (let i = 0; i < 20; i++) repo.put('verbose-' + String(i) + '-'.repeat(90) + '.js', 'export function x() {}');
  const notes = ['STATUS: in_progress', ...Array(25).fill('Решение: ' + 'а'.repeat(180)),
    '- CHECK: запуск smoke через CLI', '- NEXT: проверить общую очередь'].join('\n');
  const cli = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/task-state.mjs', import.meta.url));
  const saved = spawnSync(process.execPath, [cli,'save','--task','queue','--session','owner'], {cwd:repo.cwd,input:notes,encoding:'utf8'});
  assert.equal(saved.status,0,saved.stderr);
  const r = repo.run('project-hook', ['session'], { cwd: repo.cwd, session_id:'owner', source:'compact', hook_event_name:'SessionStart' });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert.ok(result.length <= 2400);
  assert.match(result, /NEXT: проверить общую очередь/);
  assert.match(result, /CHECK: запуск smoke через CLI/);
  assert.ok(result.indexOf('NEXT:') < result.indexOf('verbose-'));
});
