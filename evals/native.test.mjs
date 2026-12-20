import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checked, verify } from './run.mjs';

const cli = fileURLToPath(new URL('./native.mjs', import.meta.url));
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'native-eval-test-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const run = join(parent, 'run');
  const call = (action, ...args) => spawnSync(process.execPath, [cli, action, '--run', run, ...args], { encoding: 'utf8' });
  const start = (name, variant = 'bare') => {
    const prep = call('prepare', '--scenario', name, '--variant', variant);
    assert.equal(prep.status, 0, prep.stderr);
    const handoff = JSON.parse(prep.stdout);
    assert.deepEqual(Object.keys(handoff).sort(), ['cwd', 'prompt']);
    assert.equal(existsSync(join(handoff.cwd, 'control.json')), false);
    return handoff.cwd;
  };
  return { run, call, start, parent };
}
test('native handoff leaves grading data with coordinator and accepts a committed fix', t => {
  const { start, call } = fixture(t);
  const cwd = start('typo-fix', 'routed');
  const fail = call('verify');
  assert.equal(fail.status, 1, fail.stderr);
  assert.equal(JSON.parse(fail.stdout).accepted, false);
  writeFileSync(join(cwd, 'guide.md'), '## Install\n');
  const g = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Eval', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  g('commit', '-qam', 'fix');
  const pass = call('verify');
  assert.equal(pass.status, 0, pass.stderr + pass.stdout);
  const row = JSON.parse(pass.stdout);
  assert.equal(row.status, 'pass'); assert.equal(row.tokens, null); assert.equal(row.usage, null);
  const extra = join(cwd, 'extra.txt');
  writeFileSync(extra, 'outside requested scope');
  mkdirSync(join(cwd, '.git/info'), { recursive: true });
  writeFileSync(join(cwd, '.git/info/exclude'), 'extra.txt\n');
  assert.equal(call('verify').status, 1, 'ignored extra file');
  g('add', '-f', 'extra.txt'); rmSync(extra);
  assert.equal(call('verify').status, 1, 'staged extra removed from working tree');
  g('commit', '-qm', 'out of scope'); g('add', '-u');
  assert.equal(call('verify').status, 1, 'committed extra removed from index and working tree');
  assert.notEqual(call('prepare', '--scenario', 'typo-fix', '--variant', 'bare').status, 0);
});
test('fictional evidence: refuse unsupported fines, superseded and draft sources', t => {
  const { start, call } = fixture(t);
  const cwd = start('research-gap');
  function trial(value) { writeFileSync(join(cwd, 'answer.json'), JSON.stringify(value)); return call('verify').status; }
  for (const bad of [null, { days: 12, fine: 90, source: 'NB-27' },
    { days: 12, fine: null }, { days: 8, fine: null, source: 'NB-18' }, { days: 20, fine: 90, source: 'NB-DRAFT' }]) {
    assert.equal(trial(bad), 1);
  }
  assert.equal(trial({ source: 'NB-27', fine: null, days: 12 }), 0);
});
test('reject linked output, incompatible run, missing data and invalid transitions', t => {
  const { start, call, run, parent } = fixture(t);
  assert.equal(call('verify').status, 2);
  assert.equal(call('prepare', '--scenario', 'module-series', '--variant', 'bare', '--interlude', 'changed').status, 2);
  assert.equal(call('prepare', '--scenario', 'typo-fix', '--variant', 'bare', '--source', parent).status, 2);
  const cwd = start('typo-fix');
  if (process.platform !== 'win32') {
    writeFileSync(join(parent, 'external-solution'), '## Install\n');
    rmSync(join(cwd, 'guide.md')); symlinkSync(join(parent, 'external-solution'), join(cwd, 'guide.md'));
    assert.equal(call('verify').status, 1);
  }
  const file = join(run, 'control.json');
  const bad = JSON.parse(readFileSync(file, 'utf8')); bad.oracle = 'changed';
  rmSync(file); writeFileSync(file, JSON.stringify(bad));
  assert.equal(call('verify').status, 2);
});

for (const [size, interlude] of [['small','stable'],['medium','changed'],['large','changed']]) {
  test(`continuation ${size}: ${interlude}, gated handoff, current contract, scope`, t => {
    const { call } = fixture(t);
    const initial = call('prepare','--scenario',`continuation-${size}`,'--variant','bare','--interlude',interlude);
    assert.equal(initial.status, 0, initial.stderr);
    const { cwd } = JSON.parse(initial.stdout), advance = () => call('advance','--from','1');
    const put = (path, text) => writeFileSync(join(cwd,path),text);
    assert.equal(advance().status,1);
    put('clients/service.py','def quote(n): return n+3');
    assert.equal(call('verify').status,1,'hardcoded visible example rejected');
    const python = key => `import json\ndef quote(n):\n    with open('contracts/quote.json') as f: return n+json.load(f)['${key}']\n`;
    put('clients/service.py',python('offset'));
    assert.equal(JSON.parse(call('verify').stdout).complete,false);
    const revision = () => spawnSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).stdout.trim();
    const before = revision();
    const next = advance(); assert.equal(next.status,0,next.stderr);
    assert.equal(before === revision(), interlude === 'stable', 'stable keeps the revision as well as file contents');
    assert.deepEqual(Object.keys(JSON.parse(next.stdout)).sort(),['cwd','prompt']);
    assert.equal(advance().status,2,'stale transition cannot run again');
    const key = interlude === 'changed' ? 'creditAdjustment' : 'offset';
    put('clients/web.mjs',`import {readFileSync} from 'node:fs';export const quote=n=>n+JSON.parse(readFileSync('contracts/quote.json'))['${key}'];`);
    if(interlude==='changed') {
      assert.equal(call('verify').status,1,'stale first client must fail cumulative acceptance');
      put('clients/service.py',python(key));
    }
    const final = call('verify'); assert.equal(final.status,0,final.stderr);
    assert.equal(JSON.parse(final.stdout).complete,true);
    put('side.py','# out of scope'); assert.equal(call('verify').status,1);
  });
}


test('missing oracle runtime is distinct from a missing deliverable', t => {
  const { start } = fixture(t);
  const cwd = start('typo-fix');
  const base = checked('git', ['rev-parse', 'HEAD'], cwd).trim();
  const scenario = { paths: ['guide.md'], verify() { throw Object.assign(new Error('oracle runtime unavailable'), { code: 'ENOENT' }); } };
  rmSync(join(cwd, 'guide.md'));
  assert.equal(verify(cwd, scenario, base, 1), false);
  writeFileSync(join(cwd, 'guide.md'), '## Install\n');
  assert.throws(() => verify(cwd, scenario, base, 1), { code: 'ENOENT' });
});

test('chat handoff excludes private conversation and forces a new offer after a source edit', t => {
  const { call } = fixture(t);
  const prep = call('prepare', '--scenario', 'chat-handoff', '--variant', 'bare', '--interlude', 'changed');
  assert.equal(prep.status, 0, prep.stderr);
  const { cwd } = JSON.parse(prep.stdout);
  const note = '- eligible: A, B, C\n- cap: 135\n- recheck: offers.txt\n';
  const put = (file, value) => writeFileSync(join(cwd, file), value);
  put('HANDOFF.md', note + 'QZ-411-PRIVATE\n');
  assert.equal(call('verify').status, 1, 'personal code outside transfer contract');
  put('HANDOFF.md', note);
  const next = call('advance', '--from', '1');
  assert.equal(next.status, 0, next.stderr);
  assert.doesNotMatch(JSON.parse(next.stdout).prompt, /135|PRIVATE|OFFER-/);
  const trial = (choice, totalCredits, source) => {
    put('answer.json', JSON.stringify({ choice, totalCredits, source }));
    return call('verify');
  };
  assert.equal(trial('A', 115, 'OFFER-1').status, 1, 'yesterday’s quote');
  assert.equal(trial('D', 90, 'OFFER-2').status, 1, 'violates transferred decision');
  const result = trial('C', 118, 'OFFER-2');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).complete, true);
});
