import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = name => fileURLToPath(new URL(`../skills/setup-agent-skills/scripts/${name}.mjs`, import.meta.url));

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgSign=false', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  return {
    dir,
    git,
    put(path, text) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
      return join(dir, path);
    },
    commit() {
      git('add', '-A');
      git('commit', '-qm', 'snapshot');
      return git('rev-parse', '--short', 'HEAD');
    },
    run(tool, args, input) {
      const result = spawnSync(process.execPath, [script(tool), ...args], { cwd: dir, encoding: 'utf8', input });
      assert.ifError(result.error);
      return result;
    },
  };
}

test('shell reads are recorded only when verified and simple', t => {
  const r = repo(t);
  r.put('src/a.js', Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  r.commit();
  const event = (phase, command, tool_response) => JSON.stringify({
    cwd: r.dir, session_id: 's', hook_event_name: phase, tool_name: 'Bash', tool_input: { command }, tool_response,
  });
  const lines = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i}`).join('\n');
  const before = command => r.run('project-hook', ['before-read'], event('PreToolUse', command)).stdout;
  const after = (command, response) => assert.equal(r.run('project-hook', ['after-read'], event('PostToolUse', command, response)).status, 0);

  after("sed -n '1,10p' src/a.js", { stdout: lines(1, 9), exit_code: 0 });
  assert.doesNotMatch(before("sed -n '1,10p' src/a.js"), /не менялся/, 'mismatched output must not count');
  after("sed -n '1,10p' src/a.js", { stdout: lines(1, 10), exit_code: 0 });
  assert.match(before("sed -n '1,10p' src/a.js"), /не менялся/);
  after('nl -ba src/a.js | sed -n \'11,12p\'', lines(11, 12).split('\n').map((line, i) => `    ${11 + i}\t${line}`).join('\n'));
  assert.match(before('head -n 12 src/a.js'), /не менялся/);
  assert.equal(before('cat src/a.js | grep line'), '');
  assert.equal(before('cat $(echo src/a.js)'), '');
  after('cat src/a.js', { stdout: lines(1, 30), exit_code: 1 });
  assert.doesNotMatch(before("sed -n '20,30p' src/a.js"), /не менялся/, 'failed commands must not count');
});

test('stop gate asks once for fresh evidence and accepts a recorded check', t => {
  const r = repo(t);
  r.put('app.js', 'export const a = 1;\n');
  r.commit();
  const stop = (extra = {}) => {
    const result = r.run('project-hook', ['stop'], JSON.stringify({ cwd: r.dir, session_id: 's', hook_event_name: 'Stop', ...extra }));
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(stop(), {}, 'clean tree');
  r.put('README.md', 'docs\n');
  assert.deepEqual(stop(), {}, 'docs only');
  r.put('app.js', 'export const a = 2;\n');
  const blocked = stop();
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /affected-checks\.mjs/);
  assert.match(blocked.reason, /без разрешения на тесты не запускай/i);
  assert.ok(blocked.reason.indexOf('Без разрешения на тесты не запускай') < blocked.reason.indexOf('affected-checks.mjs'), 'permission restriction precedes command candidates');
  assert.match(blocked.reason, /NOT_RUN/);
  assert.deepEqual(stop(), {}, 'second stop for the same state is allowed');
  r.put('app.js', 'export const a = 3;\n');
  assert.deepEqual(stop({ stop_hook_active: true }), {});
  assert.equal(stop().decision, 'block');

  const check = r.run('quiet-run', ['--', process.execPath, '-e', 'process.exit(0)']);
  assert.equal(check.status, 0, check.stderr);
  const recorded = JSON.parse(readFileSync(join(r.dir, '.agent', 'last-check.json'), 'utf8'));
  assert.equal(recorded.status, 'ok');
  r.put('app.js', 'export const a = 4;\n');
  assert.equal(stop().decision, 'block', 'edits after the check invalidate it');
  assert.equal(r.run('quiet-run', ['--', process.execPath, '-e', 'process.exit(3)']).status, 3);
  assert.equal(JSON.parse(readFileSync(join(r.dir, '.agent', 'last-check.json'), 'utf8')).status, 'fail');
  assert.deepEqual(stop(), {}, 'a reported failing check is still fresh evidence');
  r.put('app.js', 'export const a = 5;\n');
  assert.equal(r.run('quiet-run', ['--no-record', '--', process.execPath, '-e', '0']).status, 0);
  assert.equal(stop().decision, 'block');
});

test('affected checks pick related tests and escalate risky paths', t => {
  const r = repo(t);
  r.put('package.json', JSON.stringify({ name: 'web', scripts: { test: 'node mark-test.cjs', typecheck: 'tsc' }, devDependencies: { vitest: '1' } }));
  r.put('mark-test.cjs', "require('node:fs').writeFileSync('test-ran', 'yes')");
  r.put('src/ui.ts', 'export const x = 1;\n');
  r.put('pkg/tests/test_calc.py', 'def test_x(): pass\n');
  r.put('pkg/calc.py', 'x = 1\n');
  r.put('pkg/pyproject.toml', '[tool.pytest.ini_options]\n');
  r.commit();
  r.put('src/ui.ts', 'export const x = 2;\n');
  r.put('pkg/calc.py', 'x = 2\n');
  const plan = JSON.parse(r.run('affected-checks', ['--json']).stdout);
  const commands = plan.targeted.map(item => `${item.cwd}: ${item.command}`);
  assert.ok(commands.includes('.: npx vitest related --run src/ui.ts'), commands.join('\n'));
  assert.ok(commands.includes('.: npm run typecheck'));
  assert.ok(commands.includes('pkg: pytest tests/test_calc.py'));
  assert.deepEqual(plan.escalate, []);

  r.put('src/auth/session.ts', 'export {};\n');
  const text = r.run('affected-checks', []).stdout;
  assert.match(text, /^FULL .*риск: src\/auth\/session\.ts/m);
  assert.match(text, /Кандидаты; запуск только в разрешённом объёме/);
  assert.doesNotMatch(text, /сейчас, риск/);
  assert.equal(existsSync(join(r.dir, 'test-ran')), false, 'only recommends existing checks; executes none');

  r.git('stash', '-u');
  r.put('docs/guide.md', 'x\n');
  const docs = JSON.parse(r.run('affected-checks', ['--json']).stdout);
  assert.equal(docs.docsOnly, true);
  assert.deepEqual(docs.targeted, []);
});

test('project map flags stale and missing entries and ranks symbols', t => {
  const r = repo(t);
  r.put('lib/core.js', 'export function parseOrder(x) {\n  return x;\n}\nexport class Ledger {}\n');
  r.put('lib/use.js', "import { parseOrder, Ledger } from './core.js';\nexport function run() { return parseOrder(new Ledger()); }\n");
  const head = r.commit();
  r.put('.agent/map.md', `- \`lib\` @${head} — заказы → parseOrder\n- \`gone\` @${head} — удалено\n`);
  const ok = r.run('project-map', ['check']);
  assert.match(ok.stdout, /MISSING gone/);
  assert.equal(ok.status, 2);
  r.put('lib/core.js', 'export function parseOrder(x) { return x + 1; }\n');
  assert.match(r.run('project-map', ['check']).stdout, /STALE lib .*lib\/core\.js/);

  const map = r.run('project-map', ['symbols', '--budget', '200']);
  assert.equal(map.status, 0, map.stderr);
  assert.ok(map.stdout.indexOf('lib/core.js:') < map.stdout.indexOf('lib/use.js:'), map.stdout);
  assert.match(map.stdout, /1: export function parseOrder/);
  assert.ok(!existsSync(join(r.dir, '.agent', 'stack.json')));
});

test('project-map check reports missing coverage, not an empty green check', t => {
  const r = repo(t);
  r.put('lib/core.js', 'export function core() {}');
  r.put('other/other.js', 'export function other() {}');
  const head = r.commit();
  const noCoverage = (...args) => {
    const text = r.run('project-map', ['check', ...args]);
    assert.equal(text.status, 2, text.stderr);
    assert.match(text.stdout, /NO_COVERAGE/);
    assert.doesNotMatch(text.stdout, /OK 0\/0/);
    const json = r.run('project-map', ['check', '--json', ...args]);
    assert.equal(json.status, 2, json.stderr);
    const result = JSON.parse(json.stdout);
    assert.equal(result.status, 'NO_COVERAGE');
    return result;
  };
  assert.equal(noCoverage('lib').missingMap, true);
  assert.equal(existsSync(join(r.dir, '.agent')), false, 'check never creates a map');
  r.put('.agent/map.md', '# Notes only\n- path without a recorded commit\n');
  assert.deepEqual(noCoverage().entries, []);
  r.put('.agent/map.md', `- \`lib\` @${head} — core\n`);
  assert.deepEqual(noCoverage('other').uncoveredScopes, ['other']);
  assert.deepEqual(noCoverage('lib', 'other').uncoveredScopes, ['other']);
  const covered = r.run('project-map', ['check', '--json', 'lib']);
  assert.equal(covered.status, 0, covered.stderr);
  assert.equal(JSON.parse(covered.stdout).status, 'OK');
});

test('project-map does not cover a missing requested path through an existing ancestor', t => {
  const r = repo(t);
  r.put('scripts/current.js', 'export function current() {}');
  const head = r.commit();
  r.put('.agent/map.md', `- \`scripts\` @${head} — scripts\n`);
  const absent = './scripts/../scripts/does-not-exist.js';
  for (const json of [false, true]) {
    const result = r.run('project-map', ['check', ...(json ? ['--json'] : []), absent, 'scripts/current.js']);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    if (json) {
      const report = JSON.parse(result.stdout);
      assert.equal(report.status, 'NO_COVERAGE');
      assert.deepEqual(report.missingScopes, ['scripts/does-not-exist.js']);
      assert.deepEqual(report.uncoveredScopes, report.missingScopes);
      assert.equal(report.entries.length, 1, 'ancestor is still a valid map entry');
    } else {
      assert.match(result.stdout, /MISSING_SCOPE: scripts\/does-not-exist\.js/);
      assert.match(result.stdout, /NO_COVERAGE/);
      assert.doesNotMatch(result.stdout, /OK/);
    }
  }
  const check = scope => {
    const result = r.run('project-map', ['check', '--json', scope]);
    return { exit: result.status, ...JSON.parse(result.stdout) };
  };
  const existing = check('./scripts/../scripts/current.js');
  assert.equal(existing.exit, 0);
  assert.deepEqual(existing.missingScopes, []);
  r.put('scripts/untracked.js', 'export function untracked() {}');
  const untracked = check('scripts/untracked.js');
  assert.equal(untracked.exit, 2);
  assert.equal(untracked.status, 'UNVERIFIED');
  assert.deepEqual(untracked.missingScopes, []);
  assert.deepEqual(untracked.uncoveredScopes, []);
  assert.deepEqual(untracked.unpinnedScopes, ['scripts/untracked.js']);
  assert.ok(untracked.problems.some(p => p.kind === 'STALE'));
  r.put('scripts/current.js', 'export function dirty() {}');
  const dirty = check('scripts/current.js');
  assert.equal(dirty.exit, 2);
  assert.equal(dirty.status, 'UNVERIFIED');
  assert.deepEqual(dirty.missingScopes, []);
  assert.deepEqual(dirty.uncoveredScopes, []);
  assert.deepEqual(dirty.unpinnedScopes, []);
});

test('project-map never marks ignored, staged-only or Git metadata paths as fresh', t => {
  const r = repo(t);
  r.put('.gitignore', 'scripts/ignored.js\n');
  r.put('scripts/current.js', 'export function current() {}');
  const head = r.commit();
  r.put('scripts/ignored.js', 'ignored');
  const scope = path => {
    const result = r.run('project-map', ['check', '--json', path]);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'UNVERIFIED');
    assert.deepEqual(report.missingScopes, []);
    assert.deepEqual(report.unpinnedScopes, [path]);
    return report;
  };
  for (const path of ['scripts/ignored.js', '.git/HEAD']) {
    r.put('.agent/map.md', `- \`${path}\` @${head} — unproven\n`);
    assert.ok(scope(path).problems.some(p => p.kind === 'UNPINNED'));
  }
  r.put('.agent/map.md', `- \`scripts\` @${head} — ancestor\n`);
  assert.deepEqual(scope('scripts/ignored.js').problems, [], 'the ancestor itself is unchanged, but this scope is not pinned');
  const text = r.run('project-map', ['check', 'scripts/ignored.js']);
  assert.equal(text.status, 2);
  assert.match(text.stdout, /UNPINNED_SCOPE: scripts\/ignored\.js/);
  assert.doesNotMatch(text.stdout, /OK 1\/1/);
  r.put('.agent/map.md', `- \`scripts\` @${head} — ancestor → SPEC: scripts/ignored.js\n`);
  const spec = r.run('project-map', ['check', '--json', 'scripts']);
  assert.equal(spec.status, 2);
  assert.ok(JSON.parse(spec.stdout).problems.some(p => p.kind === 'UNKNOWN-SPEC'));
  r.put('scripts/staged.js', 'staged only');
  r.git('add', 'scripts/staged.js');
  r.put('.agent/map.md', `- \`scripts/staged.js\` @${head} — unproven\n`);
  assert.ok(scope('scripts/staged.js').problems.some(p => p.kind === 'UNPINNED'));
});

test('project-map scoped and missing-map checks do not read unrelated active changes unless requested', t => {
  const r = repo(t);
  r.put('lib/core.js', 'export function core() {}');
  r.put('openspec/changes/other/tasks.md', '- [ ] other task\n');
  const head = r.commit();
  const check = (...args) => JSON.parse(r.run('project-map', ['check', '--json', ...args]).stdout);
  assert.deepEqual(check().changes, []);
  r.put('.agent/map.md', `- \`lib\` @${head} — lib\n`);
  assert.deepEqual(check('lib').changes, []);
  assert.deepEqual(check('missing').changes, []);
  assert.deepEqual(check('lib', '--active').changes, [{name:'other', done:0, total:1}]);
  assert.deepEqual(check().changes, [{name:'other', done:0, total:1}]);
  // A directory in place of a task file would throw if the unrelated change were read.
  r.put('openspec/changes/broken/tasks.md/sentinel', 'not a task file');
  assert.equal(check('lib').status, 'OK');
  assert.equal(check('missing').status, 'NO_COVERAGE');
});

test('project-map checks only relevant paths and the mapped contract; committed and local contract edits require rereview', t => {
  const r = repo(t);
  r.put('lib/core.js', 'export function charge() {}');
  r.put('other/other.js', 'export function other() {}');
  const spec = 'openspec/specs/billing/spec.md';
  r.put(spec, '# Amount\nMinor units.');
  const first = r.commit();
  const map = (anchor, specAnchor = '') => r.put('.agent/map.md', `- \`lib/core.js\` @${anchor} — charge → SPEC: ${spec}${specAnchor ? `@${specAnchor}` : ''}\n- \`other\` @${first} — unrelated\n`);
  map(first);
  const check = () => {
    const res = r.run('project-map', ['check', '--json', 'lib']);
    assert.equal(res.stderr, '');
    return { exit: res.status, ...JSON.parse(res.stdout) };
  };
  r.put('other/other.js', 'export function changed() {}');
  assert.equal(check().exit, 0, 'unrelated dirty path does not invalidate lib');
  r.put(spec, '# Amount\nMajor units.');
  let stale = check();
  assert.equal(stale.exit, 2);
  assert.ok(stale.problems.some(p => p.kind === 'SPEC-STALE'));
  const second = r.commit();
  for (const specAnchor of ['', first]) {
    map(first, specAnchor);
    stale = check();
    assert.equal(stale.exit, 2);
    assert.ok(stale.problems.some(p => p.kind === 'SPEC-STALE' && p.changed.includes(spec)));
    assert.ok(!stale.problems.some(p => p.kind === 'STALE'));
  }
  map(second, second);
  assert.equal(check().exit, 0, 'reviewing the current contract restores the path entry');
  r.git('mv', 'lib/core.js', 'lib/renamed.js');
  assert.ok(check().problems.some(p => p.kind === 'MISSING'));
});

test('grill requests route to the grilling skill', t => {
  const r = repo(t);
  assert.equal(r.run('skill-lock', ['init']).status, 0);
  const route = r.run('skill-lock', ['route', '--query', 'прожарь мой план миграции', '--detail']);
  assert.equal(route.status, 0, route.stderr);
  assert.deepEqual(JSON.parse(route.stdout).skills, ['grilling']);
});

const requirement = (name, then) => `### Requirement: ${name}\nThe system MUST ${then}.\n\n#### Scenario: basic\n- GIVEN a user\n- WHEN they act\n- THEN ${then}\n`;

test('project-map flags stale and missing specs, clears them with a reviewed commit', t => {
  const r = repo(t);
  r.put('lib/core.js', 'export const a = 1;\n');
  r.put('openspec/specs/core/spec.md', `# Core\n\n## Requirements\n\n${requirement('Answer', 'return one')}`);
  const first = r.commit();
  const map = sha => r.put('.agent/map.md', `- \`lib\` @${sha} — ядро → SPEC: openspec/specs/core/spec.md${sha === first ? '' : `@${sha}`}\n`);
  map(first);
  assert.match(r.run('project-map', ['check']).stdout, /OK 1\/1/);

  r.put('lib/core.js', 'export const a = 2;\n');
  const second = r.commit();
  r.put('.agent/map.md', `- \`lib\` @${second} — ядро → SPEC: openspec/specs/core/spec.md\n`);
  const stale = r.run('project-map', ['check']);
  assert.equal(stale.status, 2);
  assert.match(stale.stdout, /SPEC-STALE lib .*openspec\/specs\/core\/spec\.md: lib\/core\.js/);
  assert.match(stale.stdout, /OK 0\/1/);

  map(second);
  assert.match(r.run('project-map', ['check']).stdout, /OK 1\/1/);

  r.put('.agent/map.md', `- \`lib\` @${second} — ядро → SPEC: openspec/specs/none/spec.md\n`);
  assert.match(r.run('project-map', ['check']).stdout, /MISSING-SPEC lib .*openspec\/specs\/none\/spec\.md/);
});

test('project-map archive blocks unfinished or unmerged changes and archives finished ones', t => {
  const r = repo(t);
  r.put('openspec/specs/core/spec.md', `# Core\n\n## Requirements\n\n${requirement('Old', 'keep old')}`);
  r.put('openspec/changes/add-x/proposal.md', '# Add x\n');
  r.put('openspec/changes/add-x/tasks.md', '- [x] 1.1 code\n- [ ] 1.2 tests\n');
  r.put('openspec/changes/add-x/specs/core/spec.md', `# Delta\n\n## ADDED Requirements\n\n${requirement('New', 'return x')}\n## REMOVED Requirements\n\n### Requirement: Old\n`);
  r.commit();

  assert.match(r.run('project-map', ['check', '--active']).stdout, /ACTIVE openspec\/changes\/add-x \(задачи 1\/2\)/);
  const blocked = r.run('project-map', ['archive', 'add-x']);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stdout, /BLOCKED tasks\.md: не отмечено 1/);
  assert.match(blocked.stdout, /BLOCKED core: ADDED «New» нет/);
  assert.match(blocked.stdout, /BLOCKED core: REMOVED «Old» всё ещё/);

  r.put('openspec/changes/add-x/tasks.md', '- [x] 1.1 code\n- [x] 1.2 tests\n');
  r.put('openspec/specs/core/spec.md', `# Core\n\n## Requirements\n\n${requirement('New', 'return y')}`);
  assert.match(r.run('project-map', ['archive', 'add-x']).stdout, /BLOCKED core: ADDED «New» отличается/);

  r.put('openspec/specs/core/spec.md', `# Core\n\n## Requirements\n\n${requirement('New', 'return x')}`);
  const done = r.run('project-map', ['archive', 'add-x']);
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const [, target] = /ARCHIVED (openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-add-x)/.exec(done.stdout) ?? [];
  assert.ok(target, done.stdout);
  assert.ok(existsSync(join(r.dir, target, 'tasks.md')));
  assert.ok(!existsSync(join(r.dir, 'openspec/changes/add-x')));
  assert.doesNotMatch(r.run('project-map', ['check', '--active']).stdout, /ACTIVE/);
  assert.equal(r.run('project-map', ['archive', '../x']).status, 1);
});

test('risk precedes docs and staged content survives a worktree revert', t => {
  const r = repo(t);
  r.put('app.js', 'old');
  r.commit();
  for (const file of ['requirements-dev.txt', 'CMakeLists.txt', 'testdata/input.txt']) {
    r.put(file, 'changed');
    const data = JSON.parse(r.run('affected-checks', ['--json']).stdout);
    assert.equal(data.docsOnly, false);
    if (!file.startsWith('testdata')) assert.ok(data.escalate.includes(file));
    r.commit();
  }
  r.put('app.js', 'staged');
  r.git('add', 'app.js');
  r.put('app.js', 'old');
  r.put('.agent/cache/stack-cache.json', '{}');
  assert.deepEqual(JSON.parse(r.run('affected-checks', ['--json']).stdout).changed, ['app.js']);
});

test('workspace checks follow transitive consumers, isolate siblings and retain evidence by scope', t => {
  const r = repo(t);
  for (const [name, dep] of [['shared'], ['site','shared'], ['client','site'], ['other']]) {
    r.put(name + '/package.json', JSON.stringify({name, dependencies:dep ? {[dep]:'*'} : {}}));
    r.put(name + '/Makefile', 'check:\n\t@true\n');
  }
  r.commit();
  r.put('shared/util.js', 'export const x = 1;');
  const data = JSON.parse(r.run('affected-checks', ['--json']).stdout);
  assert.deepEqual(data.full.map(f => f.cwd).sort(), ['client','shared','site']);
  const check = (scope, ...cmd) => {
    r.run('quiet-run', ['--cwd',scope,'--',...cmd]);
    return JSON.parse(readFileSync(join(r.dir,'.agent/last-check.json'),'utf8')).verification;
  };
  assert.equal(check('other','make','check'), 'PARTIAL');
  assert.equal(check('shared','make','check'), 'PARTIAL');
  assert.equal(check('site','make','check'), 'PARTIAL');
  assert.equal(check('client','make','check'), 'PASS');
  assert.equal(check('site',process.execPath,'-e','process.exit(1)'), 'FAIL');
  assert.equal(check('site','missing-xyz-command'), 'BLOCKED');
  assert.equal(check('site',process.execPath,'-e','require("fs").writeFileSync("new.js","x")'), 'STALE');
  const stop = r.run('project-hook', ['stop'], JSON.stringify({cwd:r.dir, session_id:'new', hook_event_name:'Stop'}));
  assert.match(JSON.parse(stop.stdout).reason, /STALE/);
});

test('ranking selects an explicit file after 4000 others and scoped map notices branch changes', t => {
  const r = repo(t);
  const original = r.put('z/core.js', 'export function chosen() {}');
  for (let i=0; i<4001; i++) r.put('a/' + i + '.js','export const other = 1;');
  const head = r.commit();
  r.put('.agent/modules/core.md', '- `z` @' + head + ' — chosen\n- `missing` @' + head);
  const result = JSON.parse(r.run('project-map',['symbols','--json','--focus', original]).stdout);
  assert.match(result.text, /^z\/core.js:/);
  assert.deepEqual(result.inventoryScopes, ['z']);
  assert.equal(result.inferredScope, true);
  assert.equal(result.candidates, 1);
  assert.equal(result.sourceReads, 1);
  assert.equal(result.coverage.outsideFocus, 0);
  const check = () => r.run('project-map',['check','z','--map','.agent/modules/core.md']);
  assert.equal(check().status, 0);
  r.git('checkout','-qb','changed');
  r.put('z/core.js','export function renamed() {}');
  r.commit();
  assert.match(check().stdout, /STALE z/);
});

test('routing separates Figma creation, image preparation and framework discovery', t => {
  const r = repo(t);
  r.run('skill-lock',['init']);
  const route = query => JSON.parse(r.run('skill-lock',['route','--query',query,'--detail']).stdout);
  const figma = route('Создай макет в Figma');
  assert.deepEqual(figma.integrations, ['figma-generate-design']);
  assert.ok(!figma.skills.includes('build-from-design'));
  assert.ok(route('Сгенерируй изображение товара').skills.includes('visual-assets'));
  r.put('app/package.json', '{"dependencies":{"nuxt":"3","react-native":"1","vue":"3"}}');
  r.put('mobile/pubspec.yaml','dependencies:\n  flutter:\n    sdk: flutter');
  const stack = JSON.parse(r.run('detect-stack',['--json']).stdout);
  for (const name of ['nuxt','react-native','flutter','vue']) assert.ok(stack.keys.includes('framework:' + name), name);
});
