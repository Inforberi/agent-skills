import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dependentGoPackages } from '../skills/setup-agent-skills/scripts/affected-checks.mjs';

const script = name => fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + name + '.mjs', import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'production-gates-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (binary, args) => spawnSync(binary, args, { cwd, encoding: 'utf8', timeout: 30_000 });
  const put = (path, data) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), data);
  };
  const git = (...args) => {
    const r = run('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgSign=false', ...args]);
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q'); put('.gitignore', '.agent/\n__pycache__/\n');
  const cli = (name, ...args) => run(process.execPath, [script(name), ...args]);
  const json = (name, ...args) => { const r = cli(name, ...args); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  return { cwd, put, commit() { git('add', '.'); git('commit','-qm','seed'); }, cli, json,
    check(...args) { assert.equal(cli('quiet-run', '--', ...args).status, 0); return JSON.parse(readFileSync(join(cwd,'.agent/last-check.json'))).verification; },
  };
}

test('recognized pytest takes precedence over a successful but irrelevant unittest discovery', t => {
  const r = fixture(t);
  r.put('pyproject.toml', '[tool.pytest.ini_options]\ntestpaths=["tests"]\n'); r.commit();
  r.put('tests/test_behavior.py', 'def test_behavior():\n    assert False\n');
  const plan = r.json('affected-checks','--json');
  assert.deepEqual(plan.full, [{ cwd: '.', command: 'pytest' }]);
  assert.ok(!plan.incomplete);
  assert.notEqual(r.check(process.execPath, '-e', 'process.exit(0)'), 'PASS');
});

test('do not propose pytest for a project that declares stdlib unittest', t => {
  const r = fixture(t);
  r.put('AGENTS.md', 'Run `python3 -m unittest discover`.\n');
  r.put('pyproject.toml', '[project]\nname="calc"\n');
  r.put('tests/test_calc.py', 'import unittest\n'); r.put('calc.py', 'A=1\n'); r.commit();
  r.put('calc.py', 'A=2\n');
  const plan = r.json('affected-checks','--json');
  assert.deepEqual(plan.targeted, []);
  assert.deepEqual(plan.full, [{ cwd: '.', command: 'python3 -m unittest discover' }]);
});

test('pytest config sections are runner evidence, a generic INI file is not', t => {
  const r = fixture(t);
  for (const [dir,file,data] of [['one','setup.cfg','[tool:pytest]'],['two','tox.ini','[pytest]'],['three','setup.cfg','[metadata]']]) {
    r.put(dir+'/'+file, data+'\n'); r.put(dir+'/thing.py', 'X=1\n');
  }
  r.commit(); for (const dir of ['one','two','three']) r.put(dir+'/thing.py', 'X=2\n');
  const plan = r.json('affected-checks','--json');
  assert.deepEqual(plan.targeted.map(x => [x.cwd,x.command]), [['one','pytest'],['two','pytest']]);
  assert.equal(plan.incomplete,true);
});

test('use the declared pytest launcher and only live tests from the affected Python module', t => {
  const r = fixture(t);
  r.put('pkg/AGENTS.md', 'Run `uv run pytest`.\n');
  r.put('pkg/requirements-dev.txt', 'pytest\n');
  r.put('pkg/calc.py', 'N=1\n'); r.put('pkg/tests/test_calc.py', 'def test_value(): pass\n');
  r.put('pkg/nested/.pytest.ini', ''); r.put('pkg/nested/test_calc.py', 'def test_other(): pass\n');
  r.commit(); r.put('pkg/calc.py', 'N=2\n');
  const commands = () => r.json('affected-checks','--json').targeted.map(({cwd, command}) => [cwd, command]);
  assert.deepEqual(commands(), [['pkg', 'uv run pytest tests/test_calc.py']]);
  rmSync(join(r.cwd, 'pkg/tests/test_calc.py'));
  assert.deepEqual(commands(), [['pkg', 'uv run pytest']]);
});

test('all fallback commands must pass; opaque CI cannot become PASS', t => {
  const r = fixture(t);
  r.put('Makefile','test:\n\t@true\ntypecheck:\n\t@true\n'); r.commit();
  r.put('update.js', 'export const x = 1;\n');
  assert.equal(r.check('make','test'),'PARTIAL');
  assert.equal(r.check('make','typecheck'),'PASS');
  r.put('.github/workflows/test.yml','jobs:\n  checks:\n    runs-on: ubuntu-latest\n    defaults:\n      run:\n        working-directory: sub\n    steps:\n      - run: make test\n');
  const unknown = r.json('affected-checks','--json');
  assert.equal(unknown.incomplete,true);
  assert.match(unknown.notes.join(' '), /\.github\/workflows\/test\.yml/);
  assert.equal(r.check('make','test'),'PARTIAL');
  assert.equal(r.check('make','typecheck'),'PARTIAL');
});

test('explicit checks replace inferred candidates; independent CI checks remain required', t => {
  const r = fixture(t);
  r.put('Makefile','check:\n\t@true\ntest:\n\t@true\ntypecheck:\n\t@true\nlint:\n\t@true\n');
  r.put('.github/workflows/test.yml','jobs:\n  checks:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: make test\n      - run: make typecheck\n');
  r.commit(); r.put('update.js', 'export const x = 1;\n');
  assert.deepEqual(r.json('affected-checks','--json').full.map(x => x.command), ['make test','make typecheck']);
  assert.equal(r.check('make','test'),'PARTIAL'); assert.equal(r.check('make','typecheck'),'PASS');
});

test('a shared lockfile is not proven by a root lint; a declared aggregate can cover the workspace', t => {
  const r = fixture(t);
  r.put('package.json', JSON.stringify({scripts:{lint:'echo ok'}}));
  r.put('apps/site/Makefile', 'test:\n\t@true\n');
  r.put('pnpm-lock.yaml','lockfileVersion: "9"\n'); r.commit();
  r.put('pnpm-lock.yaml','lockfileVersion: "9.0"\n');
  const plan = () => r.json('affected-checks','--json').full.map(x => x.cwd + ': ' + x.command);
  assert.deepEqual(plan().sort(), ['.: pnpm run lint','apps/site: make test']);
  r.put('AGENTS.md','Workspace verification: `make check`.\n');
  assert.deepEqual(plan(), ['.: make check']);
});

test('cache fingerprint follows changed contents in a new untracked directory', t => {
  const r = fixture(t); r.commit();
  r.put('new/lib.js', 'export const value = 42;\n');
  assert.ok(!r.json('detect-stack','--json','--write').concerns.includes('security'));
  r.put('new/lib.js', 'export function validateSession() {}\n');
  assert.ok(r.json('detect-stack','--json').concerns.includes('security'));
});

test('reverse graph closes transitively and deduplicates common consumers', () => {
  const rows = [['core',[]],['a',['core']],['b',['core']],['app',['a','b']],['side',[]]]
    .map(([name,imports]) => ({ dir: '/module/'+name, importPath:name, imports:new Set(imports) }));
  assert.deepEqual(dependentGoPackages(rows, new Set(['/module/core']), dir => dir.slice(8)).packages, ['a','app','b','core']);
});

test('pytest exit status reaches the evidence ledger', { skip: spawnSync('pytest',['--version']).status !== 0 }, t => {
  const r = fixture(t);
  r.put('requirements-dev.txt','pytest\n'); r.put('tests/test_behavior.py','def test_behavior():\n    assert False\n'); r.commit();
  r.put('value.py','VALUE=1\n');
  const fail = r.cli('quiet-run','--','pytest');
  assert.equal(fail.status,1,fail.stderr);
  assert.equal(JSON.parse(readFileSync(join(r.cwd,'.agent/last-check.json'))).verification,'FAIL');
  r.put('tests/test_behavior.py','def test_behavior():\n    assert True\n');
  assert.equal(r.check('pytest'),'PASS');
});

test('Go graph includes transitive and test dependents, not independent packages', { skip: spawnSync('go', ['version']).status !== 0 }, t => {
  const r = fixture(t);
  r.put('go.mod', 'module example.invalid/gates\n\ngo 1.18\n');
  r.put('core/core.go','package core\nconst V=1\n');
  r.put('middle/middle.go','package middle\nimport "example.invalid/gates/core"\nconst V=core.V\n');
  r.put('app/app.go','package app\n'); r.put('app/app_test.go','package app_test\nimport _ "example.invalid/gates/middle"\n');
  r.put('independent/value.go','package independent\n'); r.put('independent/old.go','package independent\n'); r.commit();
  r.put('core/core.go','package core\nconst V=2\n');
  assert.deepEqual(r.json('affected-checks','--json').targeted,[{ cwd: '.', command: 'go test ./app ./core ./middle' }]);
  rmSync(join(r.cwd, 'independent/old.go'));
  assert.deepEqual(r.json('affected-checks','--json').targeted,[{ cwd: '.', command: 'go test ./app ./core ./independent ./middle' }]);
});

test('quiet-run streams >8 MiB including an unbroken line and keeps logs failure-only', t => {
  const r = fixture(t), logfile = join(r.cwd, 'large.log');
  const noisy = 'process.stdout.write("x".repeat(10*1024*1024)+"\\n")';
  const ok = r.cli('quiet-run','--no-record','--log',logfile,'--',process.execPath,'-e',noisy);
  assert.equal(ok.status,0,ok.stderr); assert.ok(ok.stdout.length < 200); assert.equal(existsSync(logfile),false);
  const fail = r.cli('quiet-run','--no-record','--tail','3','--log',logfile,'--',process.execPath,'-e',
    'console.log("error: first"); '+noisy+'; console.log("last"); process.exitCode=7');
  assert.equal(fail.status,7,fail.stderr); assert.ok(fail.stderr.length < 900);
  assert.match(fail.stderr,/error: first/); assert.match(fail.stderr,/last\n$/);
  const diagnostic = readFileSync(logfile);
  assert.ok(diagnostic.length > 10 * 1024 * 1024); assert.equal(diagnostic.subarray(-4).toString(), 'last');
});

test('timeout stops a child which ignores SIGTERM', { skip: process.platform === 'win32' }, t => {
  const r = fixture(t);
  const child = r.cli('quiet-run','--no-record','--timeout','250','--',process.execPath,'-e',
    'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)');
  assert.equal(child.status,124,child.stderr); assert.match(child.stderr,/timeout/);
});

test('a failed TARGETED check survives unrelated FULL success until the target is rerun', t => {
  const r = fixture(t);
  r.put('AGENTS.md','Full project check: `make check`.\n');
  r.put('Makefile','check:\n\t@node --check calc.js\n');
  r.put('package.json',JSON.stringify({scripts:{test:'node calc.test.js'}}));
  r.put('calc.test.js','require("node:assert/strict").equal(require("./calc.js")(1,2),3)\n');
  r.put('calc.js','module.exports=(a,b)=>a+b;\n'); r.commit();
  r.put('calc.js','module.exports=(a,b)=>a-b;\n');
  assert.equal(r.cli('quiet-run','--','npm','test').status,1);
  assert.equal(r.check('make','check'),'FAIL');
  // A new fingerprint invalidates successes, not a still-applicable observed failure.
  r.put('calc.js','module.exports=(a,b)=>a+b; // fixed\n');
  assert.equal(r.check('make','check'),'FAIL');
  assert.equal(r.check('npm','test'),'PASS');
});

test('removed or renamed workspace manifests do not hide consumers of the former name', t => {
  const r = fixture(t);
  r.put('Makefile','lint:\n\t@node --check apps/site/run.cjs\n');
  const manifest = {name:'test-core', main:'./src/entry.cjs'};
  r.put('packages/core/package.json',JSON.stringify(manifest)); r.put('packages/core/src/entry.cjs','module.exports=42;\n');
  r.put('apps/site/package.json',JSON.stringify({name:'site',dependencies:{'test-core':'*'}}));
  r.put('apps/site/Makefile','test:\n\t@node run.cjs\n');
  r.put('apps/site/run.cjs','require("node:assert/strict").equal(require("../../packages/core"),42);\n');
  r.commit(); rmSync(join(r.cwd, 'packages/core/package.json'));
  const commands = () => r.json('affected-checks','--json').full.map(x => x.cwd + ': ' + x.command).sort();
  assert.deepEqual(commands(),['.: make lint','apps/site: make test']);
  assert.equal(r.check('make','lint'),'PARTIAL');
  assert.notEqual(r.cli('quiet-run','--cwd','apps/site','--','make','test').status,0);
  r.put('packages/core/package.json',JSON.stringify({...manifest, name:'renamed'}));
  assert.ok(commands().includes('apps/site: make test'));
});

test('Markdown skill companions require verification; ordinary README remains documentation', t => {
  const r = fixture(t), companion = 'skills/setup-agent-skills/references/project-rules.md';
  r.put('Makefile','check:\n\t@grep -q REQUIRED ' + companion + '\n');
  r.put(companion,'REQUIRED\n'); r.commit();
  r.put('README.md','Explanation\n');
  assert.equal(r.json('affected-checks','--json').docsOnly,true);
  r.put(companion,'MISSING\n');
  const plan = r.json('affected-checks','--json');
  assert.equal(plan.docsOnly,false); assert.deepEqual(plan.full,[{cwd:'.',command:'make check'}]);
  assert.notEqual(r.cli('quiet-run','--','make','check').status,0);
});
