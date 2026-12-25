import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const setup = new URL('../skills/setup-agent-skills/', import.meta.url);
const script = fileURLToPath(new URL('scripts/install-project-rules.mjs', setup));
const rules = readFileSync(new URL('references/project-rules.md', setup), 'utf8').trimEnd();
const start = '<!-- Inforberi/agent-skills:start -->';
const end = '<!-- Inforberi/agent-skills:end -->';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-skills-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    agents: join(dir, 'AGENTS.md'),
    claude: join(dir, 'CLAUDE.md'),
    run: ({ claude = true, preload } = {}) => {
      const flags = preload ? ['--import', preload] : [];
      const args = claude ? ['--claude-import'] : [];
      const result = spawnSync(process.execPath, [...flags, script, ...args], { cwd: dir, encoding: 'utf8' });
      if (result.error) throw result.error;
      return result;
    },
  };
}

function block(newline) {
  return [start, rules.replaceAll('\n', newline), end].join(newline);
}

const read = path => readFileSync(path, 'utf8');

test('installs AGENTS.md in Codex mode', t => {
  const { agents, claude, run } = fixture(t);
  const result = run({ claude: false });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(agents), block('\n') + '\n');
  assert.equal(existsSync(claude), false);
});

test('upgrades a blanket test rule without overriding the project or generating downstream tests', t => {
  const { agents, dir, run } = fixture(t);
  const local = 'For data migrations, a regression test is required.\n';
  const obsolete = 'Не пиши новые тесты без запроса';
  writeFileSync(agents, local + [start, obsolete, end].join('\n') + '\n');
  const result = run({ claude: false });
  assert.equal(result.status, 0, result.stderr);
  const after = read(agents);
  assert.ok(after.startsWith(local));
  assert.ok(!after.includes(obsolete));
  const managed = after.slice(after.indexOf(start), after.indexOf(end));
  // Static installer contract only; actual task behavior requires a live evaluation.
  for (const clause of [/Тесты кода — по запросу или явным правилам проекта/i,
    /различай запреты добавления и запуска/i, /конфликт уточни/i, /«Проверь».*минимальная допустимая проверка/i,
    /не новые тесты или полный прогон/i, /предложи тест один раз/i, /сверь diff и новые файлы/i]) {
    assert.match(managed, clause);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['AGENTS.md']);
});

test('updates only the managed block, keeps CRLF and is idempotent', t => {
  const { agents, claude, dir, run } = fixture(t);
  const prefix = 'Local rules\r\n\r\n';
  const suffix = '\r\n\r\nLocal check\r\n';
  writeFileSync(agents, prefix + [start, 'Old rules', end].join('\r\n') + suffix);
  writeFileSync(claude, 'Local Claude rule\r\n');
  for (const phase of ['upgrade', 'repeat']) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read(agents), prefix + block('\r\n') + suffix, phase);
    assert.equal(read(claude), 'Local Claude rule\r\n\r\n@AGENTS.md\r\n', phase);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['AGENTS.md', 'CLAUDE.md']);
});

test('preserves fenced examples and keeps an existing import', t => {
  const { agents, claude, run } = fixture(t);
  const example = ['```md', start, 'Example text', end, '```', ''].join('\n');
  writeFileSync(agents, example);
  const content = '```md\n@AGENTS.md\n```\n\n@./AGENTS.md\n';
  writeFileSync(claude, content);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(agents), example + '\n' + block('\n') + '\n');
  assert.equal(read(claude), content);
});

test('warns about a known legacy instruction and preserves it', t => {
  const { agents, run } = fixture(t);
  const old = 'Локальное правило\nДождись прямого указания на самостоятельное выполнение.\n';
  writeFileSync(agents, old);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /AGENTS\.md:2: review a possible conflict/);
  assert.ok(read(agents).startsWith(old));
});

test('rejects damaged or duplicated markers before writing', t => {
  const { agents, claude, run } = fixture(t);
  for (const damaged of [
    start + '\n',
    [end, start, ''].join('\n'),
    [start, start, end, ''].join('\n'),
    [start + ' ', 'Old block', end + ' ', ''].join('\n'),
  ]) {
    writeFileSync(agents, damaged);
    const result = run();
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /marker/);
    assert.equal(read(agents), damaged);
    assert.equal(existsSync(claude), false);
  }
});

test('rejects a potential cycle and gives manual instructions', t => {
  const { agents, claude, run } = fixture(t);
  for (const content of ['@CLAUDE.md\n', '- Details @docs/shared.md\n']) {
    writeFileSync(agents, content);
    const result = run();
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /avoid a cycle/);
    assert.match(result.stderr, /Install manually/);
    assert.equal(read(agents), content);
    assert.equal(existsSync(claude), false);
  }
});

test('leaves a symlink and its target untouched', t => {
  const { agents, claude, run } = fixture(t);
  writeFileSync(agents, 'Local rules\n');
  symlinkSync('AGENTS.md', claude, 'file');
  const result = run();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /symbolic or hard links/);
  assert.match(result.stderr, /Install manually/);
  assert.equal(read(agents), 'Local rules\n');
  assert.equal(read(claude), 'Local rules\n');

  const direct = run({ claude: false });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(read(claude), read(agents));
});

test('rolls back after a failure publishing the second file', t => {
  const { agents, claude, dir, run } = fixture(t);
  const preload = join(dir, 'fail-publish.mjs');
  writeFileSync(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === 'CLAUDE.md') throw new Error('injected rename failure');
      rename(from, to);
    };
    syncBuiltinESMExports();
  `);
  writeFileSync(agents, 'Local rules\n');
  writeFileSync(claude, 'Local Claude rule\n');
  const result = run({ preload });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /injected rename failure/);
  assert.equal(read(agents), 'Local rules\n');
  assert.equal(read(claude), 'Local Claude rule\n');
  assert.equal(existsSync(join(dir, '.agent-skills-install.lock')), false);

  rmSync(agents);
  const firstInstall = run({ preload });
  assert.equal(firstInstall.status, 1, firstInstall.stdout);
  assert.match(firstInstall.stderr, /injected rename failure/);
  assert.equal(existsSync(agents), false);
  assert.equal(read(claude), 'Local Claude rule\n');
  assert.equal(existsSync(join(dir, '.agent-skills-install.lock')), false);
});

test('remove preserves unowned imports and text outside managed markers', t => {
  const { dir, agents, claude, run } = fixture(t);
  writeFileSync(agents, 'Original\n\n' + block('\n') + '\nTail\n');
  writeFileSync(claude, '@AGENTS.md\n');
  assert.equal(run().status, 0);
  for (let i=0; i<2; i++) {
    const result = spawnSync(process.execPath,[script,'--remove','--shared','--claude-import'],{cwd:dir,encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read(agents),'Original\n\nTail\n');
    assert.equal(read(claude),'@AGENTS.md\n');
  }
});
