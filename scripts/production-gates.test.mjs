import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('Cargo member success does not prove a sibling consumer: plan workspace, keep ledger PARTIAL', t => {
  const r = fixture(t);
  r.put('Cargo.toml', '[workspace]\nmembers=["calc","viewer"]\ndefault-members=["calc"]\n');
  r.put('calc/Cargo.toml','[package]\nname="calc"\nversion="0.1.0"\n');
  r.put('viewer/Cargo.toml','[package]\nname="viewer"\nversion="0.1.0"\n[dependencies]\ncalc={path="../calc"}\n');
  r.put('calc/src/lib.rs','pub fn value() -> u32 {1}'); r.put('calc/Makefile','check:\n\t@true\n');
  r.put('viewer/src/main.rs','fn main(){ let _: u32 = calc::value(); }'); r.commit();
  r.put('calc/src/lib.rs','pub fn value() -> String {"1".into()}');
  const p = r.json('affected-checks','--json');
  assert.equal(p.incomplete,true); assert.ok(p.full.some(c => c.cwd==='.' && c.command==='cargo test --workspace'));
  assert.ok(p.targeted.some(c => c.cwd==='calc' && c.command==='cargo test -p calc'));
  assert.match(r.cli('affected-checks').stdout,/^CANDIDATE /m);
  assert.equal(r.cli('quiet-run','--cwd','calc','--','make','check').status,0);
  assert.equal(JSON.parse(readFileSync(join(r.cwd,'.agent/last-check.json'))).verification,'PARTIAL');
});

test('MSBuild library gate is not proof of its downstream test project', t => {
  const r = fixture(t);
  r.put('src/Calc/Calc.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  r.put('src/Calc/Calc.cs','public class Calc { public static int Value()=>1; }');
  r.put('tests/Calc.Tests.csproj','<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><ProjectReference Include="../src/Calc/Calc.csproj"/></ItemGroup></Project>');
  r.put('src/Calc/AGENTS.md','Local check: `make check`.'); r.put('src/Calc/Makefile','check:\n\t@true\n'); r.commit();
  r.put('src/Calc/Calc.cs','public class Calc { public static int Value()=>2; }');
  const p=r.json('affected-checks','--json');
  assert.equal(p.incomplete,true); assert.ok(p.full.some(c => c.cwd==='tests' && c.command==='dotnet test'));
  assert.equal(r.cli('quiet-run','--cwd','src/Calc','--','make','check').status,0);
  assert.equal(JSON.parse(readFileSync(join(r.cwd,'.agent/last-check.json'))).verification,'PARTIAL');
});

test('Java/Kotlin commands must be declared; opaque builds retain CI evidence', t => {
  const r=fixture(t);
  r.put('pom.xml','<project/>'); r.put('Item.java','class Item {}'); r.commit(); r.put('Item.java','class Item {int n;}');
  for (const cmd of ['mvn -B verify','./mvnw -q test','./gradlew --no-daemon :app:check','ctest --preset production']) {
    r.put('.github/workflows/test.yml','jobs:\n  build:\n    steps:\n      - run: '+cmd+'\n');
    const p=r.json('affected-checks','--json'); assert.ok(p.full.some(x=>x.command===cmd),cmd);
  }
  r.put('.github/workflows/test.yml','jobs:\n  build:\n    steps:\n      - run: |\n          custom-verify --backend foo\n');
  const opaque=r.json('affected-checks','--json'); assert.equal(opaque.incomplete,true);
  assert.match(opaque.notes.join(' '),/\.github\/workflows\/test.yml/);
});

const contract = (r,spec) => r.put('agent-checks.json',JSON.stringify({version:1,...spec}));
test('declared custom C++ gate really detects the regression; exact argv can recover PASS', {skip:spawnSync('c++',['--version']).status!==0}, t=>{
  const r=fixture(t);
  r.put('CMakeLists.txt','cmake_minimum_required(VERSION 3.16)\nproject(calc LANGUAGES CXX)\nadd_executable(calc main.cpp)\n');
  r.put('AGENTS.md','Run `sh tools/verify.sh`.');
  r.put('tools/verify.sh','set -eu\nc++ main.cpp -o .git/test-bin\n.git/test-bin\n');
  r.put('main.cpp','int main(){return 0;}'); r.commit();
  r.put('main.cpp','int main(){return 1;}');
  const unknown=r.json('affected-checks','--json'); assert.equal(unknown.incomplete,true); assert.match(unknown.notes.join(' '), /AGENTS\.md:1/);
  contract(r,{modules:[],workspaceChecks:[['sh','tools/verify.sh']]});
  const p=r.json('affected-checks','--json');assert.ok(!p.incomplete); assert.deepEqual(p.full.map(x=>x.argv),[['sh','tools/verify.sh']]);
  assert.equal(r.cli('quiet-run','--','sh','tools/verify.sh').status,1);
  assert.equal(JSON.parse(readFileSync(join(r.cwd,'.agent/last-check.json'))).verification,'FAIL');
  r.put('main.cpp','int main(){return 0;} // fixed'); assert.equal(r.check('sh','tools/verify.sh'),'PASS');
});

test('portable graph closes transitive dependents, preserves CI, excludes unrelated checks, never runs wrappers while planning', t=>{
  const r=fixture(t);
  const modules=[['lib',[]],['middle',['lib']],['app',['middle']],['sibling',[]]].map(([path,dependsOn])=>{
    r.put(path+'/tool','#!/bin/sh\ntest "$1" = "two words" || exit 2\nprintf %s invoked > ../.git/wrapped\n');
    chmodSync(join(r.cwd,path,'tool'),0o755);
    return {path,dependsOn,checks:[['./tool','two words']]};
  });
  contract(r,{modules}); r.put('Makefile','lint:\n\t@true\n');
  r.put('.github/workflows/check.yml','jobs:\n  ci:\n    steps:\n      - run: make lint\n');
  r.put('lib/file.unknown','1'); r.commit(); r.put('lib/file.unknown','2');
  const p=r.json('affected-checks','--json');assert.ok(!p.incomplete);
  assert.deepEqual(p.full.map(x=>x.cwd).sort(),['.','app','lib','middle']);
  assert.ok(!existsSync(join(r.cwd,'.git/wrapped')));assert.equal(r.check('make','lint'),'PARTIAL');
  for (const [i,dir] of ['lib','middle','app'].entries()){
    assert.equal(r.cli('quiet-run','--cwd',dir,'--','./tool','two words').status,0);
    assert.equal(JSON.parse(readFileSync(join(r.cwd,'.agent/last-check.json'))).verification,i===2?'PASS':'PARTIAL');
  }
  r.put('orphan.unknown','3');assert.equal(r.json('affected-checks','--json').incomplete,true);
  assert.equal(r.check('make','lint'),'PARTIAL');
});

test('malformed check contracts never permit PASS for a fallback check',t=>{
  const r=fixture(t);r.put('Makefile','lint:\n\t@true\n');r.put('lib/file','1');r.put('wrapper','echo check');r.commit();
  const valid={path:'lib',dependsOn:[],checks:[['make','lint']]};
  for (const mod of [{...valid,path:'../lib'},{...valid,path:'/tmp'},{...valid,dependsOn:['missing']},{...valid,checks:['make lint']},
    {...valid,checks:[['sh','-c','echo ignored']]},{...valid,checks:[['../wrapper']]},{...valid,checks:[['./nonexistent']]},{...valid,checks:[['make','x\ny']]}]){
    contract(r,{modules:[mod]}); const p=r.json('affected-checks','--json');assert.equal(p.incomplete,true,JSON.stringify(mod));assert.match(p.notes.join(' '),/agent-checks\.json/);
  }
  symlinkSync(join(r.cwd,'lib'),join(r.cwd,'linked'),'dir');contract(r,{modules:[{...valid,path:'linked'}]});
  assert.equal(r.json('affected-checks','--json').incomplete,true); assert.equal(r.check('make','lint'),'PARTIAL');
});

test('C without a language manifest keeps its genuine Make gate', {skip:spawnSync('cc',['--version']).status!==0},t=>{
  const r=fixture(t); r.put('Makefile','verify:\n\t@cc plain.c -o .git/check-c\n\t@.git/check-c\n'); r.put('plain.c','int main(void){return 0;}');r.commit();
  r.put('plain.c','int main(void){return 1;}');assert.deepEqual(r.json('affected-checks','--json').full,[{cwd:'.',command:'make verify'}]);
  assert.notEqual(r.cli('quiet-run','--','make','verify').status,0);r.put('plain.c','int main(void){return 0;} // fixed');assert.equal(r.check('make','verify'),'PASS');
});

test('unknown build graph cannot be closed by a root target name; an explicitly scoped declaration can',t=>{
  const r=fixture(t);
  for(const name of ['lib','app'])r.put(name+'/Makefile','check:\n\t@true\n');
  r.put('AGENTS.md','Run `make check`.'); r.put('Makefile','check:\n\t@true\n');r.put('lib/tool.elm','1');r.commit();
  r.put('lib/tool.elm','2');let p=r.json('affected-checks','--json');assert.equal(p.incomplete,true);
  assert.equal(r.check('make','check'),'PARTIAL');
  r.put('AGENTS.md','Workspace verification: `make check`.'); p=r.json('affected-checks','--json');assert.ok(!p.incomplete);
  r.put('AGENTS.md','Run `make check`.');r.put('pnpm-lock.yaml','lockfileVersion: "9"');
  assert.ok(r.json('affected-checks','--json').full.some(c=>c.cwd==='app'));
});

test('an ignored local contract cannot determine verification for other tracked code',t=>{
  const r=fixture(t);r.put('.gitignore','.agent/\nagent-checks.json\n');r.put('Makefile','check:\n\t@true\n');r.put('a.c','old');r.commit();
  r.put('a.c','new');contract(r,{modules:[],workspaceChecks:[['echo','OK']]});
  const p=r.json('affected-checks','--json');assert.equal(p.incomplete,true);assert.ok(!p.full.some(c=>c.command==='echo OK'));
  assert.equal(r.check('make','check'),'PARTIAL');
});

test('lexical tokens in parser sources do not imply authentication; credential signals still do', t => {
  const r = fixture(t);
  r.commit();
  const found = () => r.json('detect-stack','--json').concerns.includes('security');
  r.put('src/Tokenizer.ts', 'for (const token of item.tokens) tokens.push(token);\n');
  r.put('src/theme.ts','const designToken = palette.blue; const designTokenizer = map;\n');
  assert.equal(found(), false);
  for (const line of ['validateToken(value)', 'const token = req.headers.authorization', 'const access_token = issued',
    'const kind = "JWT"', 'const session = load()', 'headers.apiToken', 'headers.api_token', 'const secretToken = load()', 'const idToken = load()', 'const password = input']) {
    r.put('src/Tokenizer.ts', line + '\n'); assert.equal(found(), true, line);
  }
  r.put('src/Tokenizer.ts','export const tokens = []\n');
  r.put('src/login.ts','const token = req.headers.token;\n');
  assert.equal(found(), true);
});
