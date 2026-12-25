import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { installPlan } from '../skills/setup-agent-skills/scripts/install-plan.mjs';

const script = name => fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + name + '.mjs', import.meta.url));
const seed = JSON.parse(readFileSync(new URL('../skills/setup-agent-skills/assets/skills.lock', import.meta.url)));
const rev = 'a'.repeat(40);
function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'installer-contract-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const cli = (tool, args) => spawnSync(process.execPath, [script(tool), ...args], { cwd, encoding: 'utf8' });
  assert.equal(cli('skill-lock', ['init']).status, 0);
  return { cwd, lock: (...args) => cli('skill-lock', args), rules: (...args) => cli('install-project-rules', args) };
}
test('missing, cyclic, optional, nested and shared installation dependencies', () => {
  const map = new Map(Object.entries({
    a: { installRequires: ['b','c'], optional: ['o'] }, b: { requires: ['d'] },
    c: { installRequires: ['d'] }, d: {}, o: { optional: ['q'] }, q: {}
  }));
  assert.deepEqual(installPlan(map,['a']), { selected: ['d','b','c','a'], optional: ['o'] });
  assert.deepEqual(installPlan(map,['a'],['q','o']).selected, ['d','b','c','a','o','q']);
  assert.throws(() => installPlan(map,['a'],['z']), /Not an optional/);
  map.get('d').requires = ['a'];
  assert.throws(() => installPlan(map,['a']), /cycle/);
  map.delete('d'); assert.throws(() => installPlan(map,['a']), /not approved/);
});
test('historical fields migrate separately; custom keys and dependency lists survive', t => {
  const r = project(t), file = join(r.cwd, 'skills.lock'), old = structuredClone(seed);
  const design = old.skills.find(s => s.name === 'build-from-design');
  delete design.installRequires; delete design.optional; design.requires=['unslop']; design.keys=['task:custom'];
  const review = old.skills.find(s => s.name === 'code-review'); review.installRequires = [];
  delete old.skills.find(s => s.name === 'ponytail').explicit;
  writeFileSync(file, JSON.stringify(old));
  assert.equal(r.lock('init').status, 0);
  const updated = JSON.parse(readFileSync(file)).skills;
  const row = updated.find(s => s.name === design.name);
  assert.deepEqual(row.keys,['task:custom']); assert.deepEqual(row.installRequires,['product-ui','setup-agent-skills']);
  assert.equal(row.requires, undefined); assert.deepEqual(row.optional,['unslop']);
  assert.deepEqual(updated.find(s => s.name === review.name).installRequires,[]);
  assert.equal(updated.find(s => s.name === 'ponytail').explicit,true);
  const once=readFileSync(file); assert.equal(r.lock('init').status,0); assert.deepEqual(readFileSync(file),once);
});
test('plan, dry-run, doctor, optional external consent and manual generic', t => {
  const r = project(t);
  const call = (action,...flags) => r.lock(action,'--agent','cursor','--revision',rev,...flags,'build-from-design');
  const plan = JSON.parse(call('plan').stdout);
  const dry = JSON.parse(call('install','--dry-run').stdout);
  assert.deepEqual(dry[0].slice(dry[0].indexOf('--skill')+1,-1), plan.selected);
  assert.equal(dry.length, 1); assert.deepEqual(plan.external,[]);
  assert.ok(plan.optional.includes('unslop')); assert.ok(!plan.selected.includes('unslop'));
  const doctor = r.lock('doctor','--agent','cursor','--revision',rev,'--expect','build-from-design');
  assert.equal(doctor.status,1); assert.deepEqual(JSON.parse(doctor.stdout).map(s=>s.name),plan.selected);
  assert.match(call('install','--dry-run','--with','unslop').stderr,/--allow-external unslop/);
  assert.equal(JSON.parse(call('install','--dry-run','--with','unslop','--allow-external','unslop').stdout).length,2);
  assert.equal(JSON.parse(r.lock('plan','--agent','generic','go-backend').stdout).mode,'manual');
  assert.match(r.lock('install','--agent','generic','--revision',rev,'go-backend').stderr,/Manual setup required/);
});
test('find keeps same-name foreign sources unapproved; online search is explicit', t => {
  const r=project(t), file=join(r.cwd,'find.txt');
  writeFileSync(file,'elsewhere/elsewhere@go-backend\ninforberi/Agent-Skills@go-backend\n');
  const rows=JSON.parse(r.lock('find','--input',file,'--json').stdout);
  assert.equal(rows.find(s=>s.owner==='elsewhere').approved,false);
  assert.equal(rows.find(s=>s.owner==='inforberi').approved,true);
  assert.ok(rows.every(s=>s.revisionVerified===false));
  assert.match(r.lock('find','test').stderr,/--online/);
});
test('removing a client adapter cannot remove shared rules for another client',t=>{
  const r=project(t), shared=join(r.cwd,'AGENTS.md');
  assert.equal(r.rules('--client','cursor','--client','codex').status,0);
  const before=readFileSync(shared);
  assert.equal(r.rules('--remove','--client','cursor').status,0);
  assert.deepEqual(readFileSync(shared),before);
  assert.doesNotMatch(readFileSync(join(r.cwd,'.cursor/rules/agent-skills.mdc'),'utf8'),/agent-skills:start/);
  assert.equal(r.rules('--remove','--shared').status,0);
  assert.doesNotMatch(readFileSync(shared,'utf8'),/agent-skills:start/);
});
test('frontmatter checker rejects mismatched, duplicate, and malformed names',t=>{
  const r=project(t);
  for(const name of ['alpha','bravo']) mkdirSync(join(r.cwd,name));
  const file=name=>join(r.cwd,name,'SKILL.md');
  writeFileSync(file('alpha'),'---\nname: alpha\ndescription: Hello\n---\n');
  const checker=fileURLToPath(new URL('./skill_metadata.py',import.meta.url));
  const run=()=>spawnSync('python3',[checker,r.cwd],{encoding:'utf8'});
  writeFileSync(file('bravo'),'---\nname: alpha\ndescription: World\n---\n');
  let res=run(); assert.equal(res.status,1); assert.match(res.stderr,/duplicate skill name/); assert.match(res.stderr,/differs from directory/);
  writeFileSync(file('bravo'),'---\nname: stray\nname: bravo\ndescription: World\n---\n');
  assert.match(run().stderr,/duplicate or non-text key/);
  writeFileSync(file('bravo'),'---\nname: bravo\ndescription: World\n---\n');
  assert.equal(run().status,0);
});
