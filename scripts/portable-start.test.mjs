import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const sync = fileURLToPath(new URL('./sync-start.mjs', import.meta.url));
const root = new URL('../', import.meta.url);
const run = (path, ...args) => spawnSync(process.execPath, [path, ...args], { encoding: 'utf8' });
const read = path => readFileSync(path, 'utf8');
const readmeWith = block => '# Пример\n\n<!-- agent-skills:paste:start -->\n' + block + '\n<!-- agent-skills:paste:end -->\n\nПрочее.\n';

test('chat quick start can be copied without navigating, installing, or resolving a profile', () => {
  const result = run(sync, '--check');
  assert.equal(result.status, 0, result.stderr);
  const lite = read(new URL('START-lite.md', root));
  const linked = read(new URL('START.md', root));
  const readme = read(new URL('README.md', root));
  assert.equal(readme.split('<!-- agent-skills:paste:start -->\n```text\n')[1].split('\nЗадача: …\n```')[0], lite);
  assert.ok(linked.startsWith(lite));
  assert.match(lite, /Тесты кода — по запросу или явным правилам проекта/);
  assert.doesNotMatch(lite, /\]\(|https?:\/\/|node scripts|npx|Computer Use|git diff/i);
  for (const [, target] of linked.matchAll(/\]\(([^ )]+)\)/g)) {
    assert.ok(!target.includes(':') && existsSync(new URL(target, root)), target);
  }
  assert.equal(run(fileURLToPath(new URL('scripts/sync-routes.mjs', root)), '--check').status, 0);
});

test('both portable entries and the README copy block project common rules, never project setup', t => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const refs = join(dir, 'skills/setup-agent-skills/references');
  const cli = join(dir, 'scripts/sync-start.mjs');
  const targets = ['START.md', 'START-lite.md', 'README.md'].map(name => join(dir, name));
  const [linked, lite, readme] = targets;
  const source = join(refs, 'project-rules.md');
  mkdirSync(refs, { recursive: true }); mkdirSync(join(dir, 'scripts'));
  copyFileSync(sync, cli);
  writeFileSync(readme, readmeWith('stale'));
  const core = '## Правила\n\nОткрой только нужное: café, № 3.';
  const project = '\n\n### В проекте\n\nNATIVE-ONLY\n';
  writeFileSync(source, core + project);
  assert.equal(run(cli).status, 1);
  assert.equal(existsSync(linked), false);
  assert.equal(existsSync(lite), false);
  assert.equal(read(readme), readmeWith('stale'));
  assert.equal(run(cli, '--write').status, 0);
  const first = targets.map(read);
  for (const content of first) {
    assert.ok(content.includes(core));
    assert.ok(!content.includes('NATIVE-ONLY'));
  }
  assert.ok(first[2].startsWith('# Пример\n\n') && first[2].endsWith('\n\nПрочее.\n'));
  assert.equal(run(cli, '--write').status, 0);
  assert.deepEqual(targets.map(read), first);
  writeFileSync(source, core.replace('нужное', 'изменённое') + project);
  assert.equal(run(cli, '--check').status, 1);
  assert.deepEqual(targets.map(read), first);
  assert.equal(run(cli, '--write').status, 0);
  assert.ok(targets.map(read).every(s => s.includes('изменённое') && !s.includes('только нужное: café')));
  for (const target of targets) {
    const good = read(target);
    writeFileSync(target, good.replace('изменённое', 'stale'));
    assert.equal(run(cli, '--check').status, 1);
    assert.ok(read(target).includes('stale'));
    writeFileSync(target, good);
  }
  assert.equal(run(cli, '--check').status, 0);
  writeFileSync(readme, '# Раздел пользователя\n'); // Never overwrite arbitrary text when delimiters are missing.
  assert.notEqual(run(cli, '--write').status, 0);
  assert.equal(read(readme), '# Раздел пользователя\n');
});

test('the human reference indexes every bundled skill once; the chat entry never embeds that index', () => {
  const bundle = JSON.parse(read(new URL('skills.lock', root))).skills.filter(s => s.source === 'bundle').map(s => s.name).sort();
  const index = read(new URL('docs/reference.md', root)).split('## Локальные навыки\n')[1].split('## Скрипты\n')[0];
  const links = [...index.matchAll(/\]\(\.\.\/skills\/([^/]+)\/SKILL\.md\)/g)].map(([, name]) => name).sort();
  assert.deepEqual(links, bundle);
  assert.ok(!read(new URL('START-lite.md', root)).includes('## Локальные навыки'));
});
