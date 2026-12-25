import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const setup = new URL('../skills/setup-agent-skills/', import.meta.url);
const script = name => fileURLToPath(new URL('scripts/' + name + '.mjs', setup));
const seed = JSON.parse(readFileSync(new URL('assets/skills.lock', setup), 'utf8'));
const revision = '1234567890abcdef1234567890abcdef12345678';
const fixtures = new URL('../test/fixtures/stack/', import.meta.url);

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-skills-routing-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    cwd,
    run(tool, args, options = {}) {
      const result = spawnSync(process.execPath, [script(tool), ...args], { cwd, encoding: 'utf8', ...options });
      assert.ifError(result.error);
      return result;
    },
  };
}

for (const name of ['go', 'next', 'python', 'rust', 'monorepo']) {
  test(`detects and routes the ${name} fixture`, t => {
    const target = project(t);
    const files = new URL(name + '/', fixtures);
    const expected = JSON.parse(readFileSync(new URL('expected.json', files), 'utf8'));
    cpSync(fileURLToPath(files), target.cwd, { recursive: true });
    const detect = target.run('detect-stack', ['--json']);
    assert.equal(detect.status, 0, detect.stderr);
    const stack = JSON.parse(detect.stdout);
    assert.deepEqual(stack.keys, expected.keys);
    assert.deepEqual(Object.fromEntries(stack.modules.map(module => [module.path, module.checks])), expected.checks);
    assert.equal(target.run('skill-lock', ['init']).status, 0);
    const route = target.run('skill-lock', ['route', ...stack.keys]);
    assert.equal(route.status, 0, route.stderr);
    assert.deepEqual(JSON.parse(route.stdout), expected.skills);
  });
}

test('reuses an approved external entry and leaves the existing lock intact', t => {
  const target = project(t);
  const external = { name: 'python-fixture', source: 'https://github.com/example/python-skills', revision, license: 'MIT',
    maxTokens: 650, keys: ['lang:python'] };
  const existing = JSON.stringify({ version: 1, skills: [...seed.skills, external] });
  const path = join(target.cwd, 'skills.lock');
  writeFileSync(path, existing);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  assert.equal(readFileSync(path, 'utf8'), existing);
  const route = target.run('skill-lock', ['route', 'lang:python', 'task:design-review']);
  assert.deepEqual(JSON.parse(route.stdout), ['python-fixture']);

  const install = target.run('skill-lock', ['install', '--agent', 'codex', '--dry-run', '--allow-external', 'python-fixture', 'python-fixture']);
  assert.equal(install.status, 0, install.stderr);
  assert.deepEqual(JSON.parse(install.stdout)[0], ['npx', '--yes', 'skills@1.7.4', 'add',
    'https://github.com/example/python-skills.git#' + revision, '--agent', 'codex', '--skill', 'python-fixture', '--yes']);
});

test('rejects unknown, unpinned and unrequested entries before invoking the installer', t => {
  const target = project(t);
  const bin = join(target.cwd, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'npx');
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > installer-called\n');
  chmodSync(fake, 0o755);
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const base = ['install', '--agent', 'codex', '--revision', revision];
  const options = { env };
  assert.equal(target.run('skill-lock', [...base, 'deliver-feature'], options).status, 1);
  assert.equal(target.run('skill-lock', ['init']).status, 0);

  const unknown = target.run('skill-lock', [...base, 'deliver-feature', 'unknown'], options);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /not approved/);
  const path = join(target.cwd, 'skills.lock');
  const current = JSON.parse(readFileSync(path, 'utf8'));
  current.skills.push({ name: 'manual-review', source: 'https://github.com/example/design-skills', revision,
    license: 'MIT', maxTokens: 700, keys: ['task:mockup'], explicit: true });
  writeFileSync(path, JSON.stringify(current));
  const implicit = target.run('skill-lock', [...base, 'manual-review'], options);
  assert.equal(implicit.status, 1);
  assert.match(implicit.stderr, /explicit request/);
  assert.ok(!existsSync(join(target.cwd, 'installer-called')));

  const allowed = target.run('skill-lock', ['install', '--agent', 'codex', 'unslop'], options);
  assert.equal(allowed.status, 1, allowed.stderr);
  assert.match(allowed.stderr, /--allow-external unslop/);
  assert.ok(!existsSync(join(target.cwd, 'installer-called')));
  const attempted = target.run('skill-lock', ['install', '--agent', 'codex', '--allow-external', 'unslop', 'unslop'], options);
  assert.equal(attempted.status, 1);
  assert.match(attempted.stderr, /Install verification failed/);
  assert.match(readFileSync(join(target.cwd, 'installer-called'), 'utf8'), /heydamir\/unslop\.git#620163e[a-f0-9]{33}\n/);
  current.skills.find(skill => skill.name === 'unslop').revision = 'main';
  writeFileSync(path, JSON.stringify(current));
  const unpinned = target.run('skill-lock', [...base, 'unslop'], options);
  assert.equal(unpinned.status, 1);
  assert.match(unpinned.stderr, /Invalid lock entry/);
});

test('Unslop routes automatically for mockups and stays out of ordinary UI tasks', t => {
  const target = project(t);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  for (const [keys, expected] of [
    [['task:build-from-design', 'concern:ui'], ['product-ui', 'build-from-design', 'unslop']],
    [['task:mockup'], ['unslop']],
    [['framework:nextjs', 'concern:ui'], ['nextjs', 'product-ui']],
  ]) {
    const route = target.run('skill-lock', ['route', ...keys]);
    assert.equal(route.status, 0, route.stderr);
    assert.deepEqual(JSON.parse(route.stdout), expected);
  }
});

test('initialization upgrades the previous default Unslop route and respects project overrides', t => {
  const target = project(t);
  const lock = structuredClone(seed);
  const old = lock.skills.find(skill => skill.name === 'unslop');
  old.keys = ['task:design-review'];
  old.explicit = true;
  const path = join(target.cwd, 'skills.lock');
  writeFileSync(path, JSON.stringify(lock));
  const updated = target.run('skill-lock', ['init']);
  assert.equal(updated.status, 0, updated.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), seed);
  const custom = JSON.stringify({ ...lock, skills: lock.skills.map(skill =>
    skill.name === 'unslop' ? { ...skill, maxTokens: 9000 } : skill) });
  writeFileSync(path, custom);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  assert.equal(readFileSync(path, 'utf8'), custom);
});

test('optional hook reports scoped stack and preserves bounded failure diagnostics', t => {
  const target = project(t);
  mkdirSync(join(target.cwd, 'app'));
  writeFileSync(join(target.cwd, 'app', 'Cargo.toml'), '[package]\nrust-version = "1.85"');
  const sessionInput = JSON.stringify({ cwd: target.cwd, hook_event_name: 'SessionStart' });
  const session = target.run('project-hook', ['session', 'app'], { input: sessionInput });
  assert.equal(session.status, 0, session.stderr);
  assert.match(JSON.parse(session.stdout).hookSpecificOutput.additionalContext, /lang:rust/);
  assert.deepEqual(JSON.parse(readFileSync(join(target.cwd, '.agent', 'stack.json'), 'utf8')).keys, ['lang:rust']);

  const runner = join(target.cwd, 'quick check.sh');
  const changeInput = JSON.stringify({ cwd: target.cwd, hook_event_name: 'PostToolUse', tool_name: 'apply_patch' });
  writeFileSync(runner, 'printf "output\\n"\npwd > hook-ran\n');
  const quiet = target.run('project-hook', ['after-edit', runner, 'app'], { input: changeInput });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, '');
  assert.ok(existsSync(join(target.cwd, 'app', 'hook-ran')));

  writeFileSync(runner, 'echo beginning\ni=0\nwhile [ "$i" -lt 24 ]; do echo line; i=$((i + 1)); done\necho lint-failure >&2\nexit 9\n');
  const bad = target.run('project-hook', ['after-edit', runner, 'app'], { input: changeInput });
  assert.equal(bad.status, 0, bad.stderr);
  const context = JSON.parse(bad.stdout).hookSpecificOutput;
  assert.equal(context.hookEventName, 'PostToolUse');
  assert.match(context.additionalContext, /\(9\).*\n[\s\S]*lint-failure/);
  assert.ok(!context.additionalContext.includes('beginning'));
});

test('file edit hook passes one literal path and rejects symlinks outside the scope', t => {
  const target = project(t);
  const git = spawnSync('git', ['init', '-q'], { cwd: target.cwd, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const scope = join(target.cwd, 'app');
  mkdirSync(scope);
  const runner = join(target.cwd, 'quick check.sh');
  writeFileSync(runner, 'printf "%s\\n" "$#" "$1" >> checked\n');
  const file = join(scope, 'file with spaces.js');
  const outside = join(target.cwd, 'outside.js');
  writeFileSync(file, '');
  writeFileSync(outside, '');
  symlinkSync(outside, join(scope, 'linked.js'));
  const run = (tool_name, file_path) => target.run('project-hook', ['after-file-edit', runner, 'app'], {
    input: JSON.stringify({ cwd: scope, hook_event_name: 'PostToolUse', tool_name, tool_input: { file_path } }),
  });

  const success = run('Edit', 'file with spaces.js');
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout, '');
  assert.equal(run('apply_patch', file).status, 0);
  const rejected = run('Write', 'linked.js');
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /regular file inside the hook scope/);
  assert.equal(readFileSync(join(scope, 'checked'), 'utf8'), `1\n${realpathSync(file)}\n`);
});

test('a project lock cannot delegate approval to a file outside the project', t => {
  const target = project(t);
  const other = project(t);
  const lock = join(other.cwd, 'skills.lock');
  writeFileSync(lock, JSON.stringify(seed));
  symlinkSync(lock, join(target.cwd, 'skills.lock'));
  const validation = target.run('skill-lock', ['validate']);
  assert.equal(validation.status, 1, validation.stderr);
  assert.match(validation.stderr, /resolve inside the project/);
});

test('routing adds newly relevant profiles without reopening those already loaded', t => {
  const target = project(t);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  assert.deepEqual(JSON.parse(target.run('skill-lock', ['route', 'concern:ui']).stdout), ['product-ui']);
  const reroute = target.run('skill-lock', ['route', 'concern:ui', 'db:postgresql', 'graphics:threejs', '--loaded', 'product-ui']);
  assert.equal(reroute.status, 0, reroute.stderr);
  assert.deepEqual(JSON.parse(reroute.stdout), ['postgresql']);
});

test('initialization adds missing bundled profiles without approving new external sources', t => {
  const target = project(t);
  const path = join(target.cwd, 'skills.lock');
  const custom = { ...seed.skills[0], maxTokens: 550 };
  writeFileSync(path, JSON.stringify({ version: 1, skills: [custom] }));
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  const expected = [custom, ...seed.skills.slice(1).filter(skill => skill.source === 'bundle')];
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).skills, expected);
});

test('doctor verifies installed provenance and update preserves local changes', t => {
  const target = project(t);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  const directory = join(target.cwd, '.agents', 'skills', 'product-ui');
  mkdirSync(directory, { recursive: true });
  const content = '# Fixture\n';
  writeFileSync(join(directory, 'SKILL.md'), content);
  const previous = 'a'.repeat(40);
  const metadata = { version: 1, skills: { 'product-ui': { source: 'Inforberi/agent-skills', ref: previous,
    computedHash: createHash('sha256').update('SKILL.md').update(content).digest('hex') } } };
  const receipt = join(target.cwd, 'skills-lock.json');
  writeFileSync(receipt, JSON.stringify(metadata));
  const args = ['--agent', 'codex', '--revision', revision, 'product-ui'];
  const old = target.run('skill-lock', ['doctor', ...args]);
  assert.equal(old.status, 1, old.stderr);
  assert.deepEqual(JSON.parse(old.stdout), [{ name: 'product-ui', status: 'revision-mismatch', expected: revision, installed: previous }]);
  const pending = target.run('skill-lock', ['update', '--dry-run', ...args]);
  assert.equal(pending.status, 0, pending.stderr);
  assert.ok(JSON.parse(pending.stdout)[0].includes('https://github.com/Inforberi/agent-skills.git#' + revision));
  const bin = join(target.cwd, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'npx');
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  writeFileSync(fake, '#!/bin/sh\nexit 0\n');
  chmodSync(fake, 0o755);
  const noChange = target.run('skill-lock', ['update', ...args], { env });
  assert.equal(noChange.status, 1, noChange.stderr);
  assert.match(noChange.stderr, /Update verification failed/);
  metadata.skills['product-ui'].ref = revision;
  writeFileSync(join(target.cwd, 'receipt-next.json'), JSON.stringify(metadata));
  writeFileSync(fake, '#!/bin/sh\ncp receipt-next.json skills-lock.json\n');
  const updated = target.run('skill-lock', ['update', ...args], { env });
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(target.run('skill-lock', ['doctor', ...args]).status, 0);
  const again = target.run('skill-lock', ['install', '--dry-run', ...args]);
  assert.deepEqual(JSON.parse(again.stdout), []);
  writeFileSync(join(directory, 'SKILL.md'), content + 'Local edit\n');
  const blocked = target.run('skill-lock', ['update', '--dry-run', ...args]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /product-ui \(modified\)/);
  assert.equal(target.run('skill-lock', ['remove', '--shared', ...args]).status, 1);
  writeFileSync(join(directory, 'SKILL.md'), content);
  const removal = target.run('skill-lock', ['remove', '--shared', ...args]);
  assert.equal(removal.status, 0, removal.stderr);
  assert.equal(existsSync(directory), false);
  assert.equal(readFileSync(join(target.cwd, JSON.parse(removal.stdout).backup,'product-ui','SKILL.md'),'utf8'),content);
});

test('doctor reports approved installations that disappeared from disk', t => {
  const target = project(t);
  assert.equal(target.run('skill-lock', ['init']).status, 0);
  writeFileSync(join(target.cwd, 'skills-lock.json'), JSON.stringify({ version: 1, skills: {
    'product-ui': { source: 'Inforberi/agent-skills', ref: revision },
    'unrelated-skill': { source: 'example/other' },
  } }));
  const args = ['doctor', '--agent', 'codex', '--revision', revision];
  const missing = target.run('skill-lock', args);
  assert.equal(missing.status, 1, missing.stderr);
  assert.deepEqual(JSON.parse(missing.stdout), [
    { name: 'product-ui', status: 'missing', expected: revision, installed: revision },
  ]);

  const otherClient = join(target.cwd, '.claude', 'skills', 'product-ui');
  mkdirSync(otherClient, { recursive: true });
  writeFileSync(join(otherClient, 'SKILL.md'), '# Fixture\n');
  const empty = target.run('skill-lock', args);
  assert.equal(empty.status, 1);
  assert.deepEqual(JSON.parse(empty.stdout), []);
  assert.equal(JSON.parse(target.run('skill-lock', [...args, 'product-ui']).stdout)[0].status, 'missing');
});
