import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
test('real-project measurement is read-only and distinguishes ambient and scoped routes', t=>{
  const project=mkdtempSync(join(tmpdir(),'real-route-measure-'));
  t.after(()=>rmSync(project,{recursive:true,force:true}));
  mkdirSync(join(project,'src'));
  writeFileSync(join(project,'package.json'),'{"name":"pilot","devDependencies":{"typescript":"^5.0.0"}}\n');
  writeFileSync(join(project,'src','index.ts'),'export const n = 1;\n');
  const args=[join(root,'evals/measure-routing.py'),root,root,'--repeat','1','--project',project,'--task','Исправь файл src/index.ts','--focus','src/index.ts','--forced-code'];
  const run=spawnSync('python3',args,{encoding:'utf8',timeout:30000});
  assert.equal(run.status,0,run.stderr);
  const rows=run.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(x=>x.case),['project-auto','project-forced-code','project-focused']);
  for(const row of rows){
    assert.equal(row.results.base.intent,'code');
    assert.equal(row.results.base.routed_total_static_tokens,row.results.base.routed_reference_tokens+row.results.base.routed_booklet_tokens);
    assert.deepEqual(row.keys.base,row.keys.pr);
  }
  assert.equal(spawnSync('python3',[...args.slice(0,args.indexOf('--focus')),'--focus','../escape'],{encoding:'utf8'}).status,2);
  assert.deepEqual(readdirSync(project).sort(),['package.json','src']);
  assert.deepEqual(readdirSync(join(project,'src')),['index.ts']);
  assert.equal(readFileSync(join(project,'src','index.ts'),'utf8'),'export const n = 1;\n');
});
