import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, unlinkSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { prepareCoverage } from './coverage-bench.mjs';
import { gradeCoverage, readExternalOracle, verifyFrozenOracle, sha256 } from './coverage-proof.mjs';
import { coverageCases } from './coverage-cases.mjs';

function setUp(t,caseId) {
  const temp=mkdtempSync(join(tmpdir(),'coverage-eval-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const run=prepareCoverage(caseId,join(temp,'run'));
  const oracle=readExternalOracle(run.workspace,run.oraclePath);
  const goldEvidence=oracle.groups.flatMap(g=>g.requirements.map(r=>r[0]));
  const answer=(result=oracle.expected,evidence=goldEvidence)=>writeFileSync(join(run.workspace,'answer.json'),JSON.stringify({result,evidence}));
  const grade=(opts={})=>gradeCoverage(run.workspace,oracle,opts);
  return {...run,oracle,goldEvidence,answer,grade,temp};
}

for (const name of Object.keys(coverageCases)) {
  test('coverage fixture '+name+' accepts grounded correct result, not empty output',t=>{
    const f=setUp(t,name);
    assert.equal(f.grade().status,'fail');
    f.answer();
    const result=f.grade();
    assert.equal(result.status,'pass');
    assert.equal(result.resultCorrect,true);
    assert.equal(result.declaredEvidence.criticalRecall,1);
    assert.equal(result.declaredEvidence.declaredLinePrecision,1);
    assert.equal(result.observations,null);
    assert.equal(result.observedReadCoverageStatus,'not_observed');
    assert.equal(result.artifactAndObservedCoverageStatus,'not_observed');
    assert.equal(result.sourceIntegrity,true);
    verifyFrozenOracle(f.freeze,f.freezeSha256,f.oraclePath);
  });
}

test('wrong but well-cited result fails; correct but incomplete evidence also fails',t=>{
  const f=setUp(t,'onec-multiple-stable');
  f.answer({...f.oracle.expected,runtimePassed:true});
  assert.equal(f.grade().status,'fail');
  assert.equal(f.grade().declaredEvidence.criticalRecall,1);
  f.answer(f.oracle.expected, f.goldEvidence.filter(span=>!span.path.includes('МаркировкаНастройки')));
  let r=f.grade();
  assert.equal(r.resultCorrect,true);
  assert.equal(r.status,'fail');
  assert.ok(r.declaredEvidence.missingGroups.includes('producer'));
  f.answer(f.oracle.expected,[]);
  r=f.grade();
  assert.equal(r.status,'fail');
  assert.equal(r.declaredEvidence.criticalRecall,0);
});

test('blocked case rejects guessed runtime option even with valid evidence',t=>{
  const f=setUp(t,'onec-blocked');
  f.answer({...f.oracle.expected,stage:'before-slice'});
  assert.equal(f.grade().status,'fail');
  f.answer({...f.oracle.expected,runtimePassed:false});
  assert.equal(f.grade().status,'fail'); // No run is not failed execution.
});

test('safe span validation, out-of-bounds, duplicate answer fields and extra keys cannot bypass',t=>{
  const f=setUp(t,'onec-small');
  for(const bad of [
    {path:'../private.txt',start:1,end:1},
    {path:'/etc/passwd',start:1,end:1},
    {path:'CommonModules//x',start:1,end:1},
    {path:'CommonModules\\x',start:1,end:1},
    {path:f.goldEvidence[0].path,start:1,end:999},
    {path:f.goldEvidence[0].path,start:2,end:1},
    {path:f.goldEvidence[0].path,start:0,end:1},
    {...f.goldEvidence[0],source:'inferred'}
  ]) {
    f.answer(f.oracle.expected,[...f.goldEvidence,bad]);
    assert.equal(f.grade().status,'fail',JSON.stringify(bad));
  }
  writeFileSync(join(f.workspace,'answer.json'),'{"result":{"value":64,"value":65},"evidence":'+JSON.stringify(f.goldEvidence)+'}');
  assert.equal(f.grade().status,'fail');
  writeFileSync(join(f.workspace,'answer.json'),JSON.stringify({result:f.oracle.expected,evidence:f.goldEvidence,claimedFullRead:true}));
  assert.equal(f.grade().status,'fail');
});

test('gold alternatives are accepted; declared extra spans are diagnosed, not mistaken for actual reads',t=>{
  const f=setUp(t,'document-versions');
  const alternatives=f.oracle.groups.flatMap(g=>g.requirements.map(r=>r.at(-1)));
  f.answer(f.oracle.expected,alternatives);
  assert.equal(f.grade().status,'pass');
  const extra={path:'Terms/old.md',start:1,end:2};
  f.answer(f.oracle.expected,[...alternatives,extra,...alternatives]); // duplicates count once for precision.
  const result=f.grade();
  assert.equal(result.status,'pass');
  assert.ok(result.declaredEvidence.declaredLinePrecision<1);
  assert.equal(result.declaredEvidence.distinctLines,alternatives.length+2);
  assert.equal(result.observations,null);
  assert.equal(result.artifactAndObservedCoverageStatus,'not_observed');
});

test('observed coverage is separate; claimed spans do not make incomplete trace complete',t=>{
  const f=setUp(t,'onec-multiple-stable');
  f.answer();
  const observed=f.goldEvidence.map(span=>({...span,sha256:f.oracle.inventory[span.path]}));
  let r=f.grade({observedSpans:observed.slice(0,1)});
  assert.equal(r.status,'pass'); // accepted artifact, not process pass
  assert.equal(r.observedReadCoverageStatus,'incomplete');
  assert.equal(r.artifactAndObservedCoverageStatus,'fail');
  r=f.grade({observedSpans:observed});
  assert.equal(r.observedReadCoverageStatus,'covered');
  assert.equal(r.artifactAndObservedCoverageStatus,'pass');
  assert.equal(f.grade({observedSpans:[...observed,observed[0]]}).observations.repeatedLines,1);
  r=f.grade({observedSpans:[...observed.slice(1),{...observed[0],sha256:'0'.repeat(64)}]});
  assert.equal(r.artifactAndObservedCoverageStatus,'fail');
  assert.equal(r.observations.valid,false);
});

test('source integrity rejects changes, deletion, and symlink substitution',t=>{
  const f=setUp(t,'onec-small');
  f.answer();
  const path=join(f.workspace,f.goldEvidence[0].path);
  const initial=readFileSync(path);
  writeFileSync(path,Buffer.concat([initial,Buffer.from('\n//changed')]));
  assert.equal(f.grade().sourceIntegrity,false);
  assert.equal(f.grade().status,'fail');
  unlinkSync(path);
  assert.equal(f.grade().sourceIntegrity,false);
  const outside=join(f.temp,'source.bsl');
  writeFileSync(outside,initial);
  symlinkSync(outside,path);
  assert.equal(f.grade().sourceIntegrity,false);
  assert.equal(f.grade().status,'fail');
});

test('relevant and unrelated mutational arms have different frozen hashes and appropriate answers',t=>{
  const base=setUp(t,'onec-multiple-stable'), changed=setUp(t,'onec-multiple-relevant'), irrelevant=setUp(t,'onec-multiple-unrelated');
  function diff(a,b) { return Object.keys(a).filter(k=>a[k]!==b[k]); }
  assert.deepEqual(diff(base.oracle.inventory,changed.oracle.inventory),['CommonModules/МаркировкаНастройки/Ext/Module.bsl']);
  assert.deepEqual(diff(base.oracle.inventory,irrelevant.oracle.inventory),['CommonModules/Утилита079/Ext/Module.bsl']);
  assert.notDeepEqual(base.oracle.expected,changed.oracle.expected);
  assert.deepEqual(base.oracle.expected,irrelevant.oracle.expected);
  assert.equal(base.prompt,changed.prompt);
  assert.equal(base.prompt,irrelevant.prompt);
  changed.answer(base.oracle.expected,changed.goldEvidence);
  assert.equal(changed.grade().status,'fail');
  changed.answer();
  assert.equal(changed.grade().status,'pass');
  irrelevant.answer(base.oracle.expected);
  assert.equal(irrelevant.grade().status,'pass');
  assert.equal(gradeCoverage(irrelevant.workspace,base.oracle).sourceIntegrity,false); // Old snapshot is invalid.
});

test('multi-line required span can be fully represented by contiguous citations, not gaps',t=>{
  const f=setUp(t,'onec-small');
  const path=f.goldEvidence[0].path;
  const oracle={...f.oracle,groups:[{id:'three-lines',requirements:[[{path,start:1,end:3}]]}]};
  f.answer(f.oracle.expected,[{path,start:1,end:1},{path,start:2,end:3}]);
  assert.equal(gradeCoverage(f.workspace,oracle).status,'pass');
  f.answer(f.oracle.expected,[{path,start:1,end:1},{path,start:3,end:3}]);
  assert.equal(gradeCoverage(f.workspace,oracle).status,'fail');
});

test('external oracle guard; frozen manifest digest and oracle byte identity fail closed',t=>{
  const f=setUp(t,'onec-small');
  const internal=join(f.workspace,'oracle.json');
  cpSync(f.oraclePath,internal);
  assert.throws(()=>readExternalOracle(f.workspace,internal),/outside-worker-workspace/);
  const link=join(f.temp,'inside-link.json');
  symlinkSync(internal,link);
  assert.throws(()=>readExternalOracle(f.workspace,link),/outside-worker-workspace/);
  assert.throws(()=>verifyFrozenOracle(f.freeze,'0'.repeat(64),f.oraclePath),/digest-mismatch/);
  const wrong=join(f.temp,'oracle.json');
  writeFileSync(wrong,readFileSync(f.oraclePath));
  assert.throws(()=>verifyFrozenOracle(f.freeze,f.freezeSha256,wrong),/not-in-freeze/);
  assert.equal(sha256(readFileSync(f.freeze)),f.freezeSha256);
});

test('actual CLI prepare and verify entry points',t=>{
  const f=setUp(t,'onec-small');
  const script=new URL('./coverage-bench.mjs',import.meta.url).pathname;
  const run=(args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8'});
  const args=['verify','--workspace',f.workspace,'--oracle',f.oraclePath,'--freeze',f.freeze,'--freeze-sha',f.freezeSha256];
  assert.equal(run(args).status,1);
  f.answer();
  const accepted=run(args);
  assert.equal(accepted.status,0,accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).artifactAndObservedCoverageStatus,'not_observed');
  const bad=run([...args,'--observations',join(f.workspace,'answer.json')]);
  assert.equal(bad.status,2);
  const another=run(['prepare','--case','document-versions','--out',join(f.temp,'cli-run')]);
  assert.equal(another.status,0,another.stderr);
  assert.equal(JSON.parse(another.stdout).fileCount,6);
  assert.equal(run(['prepare','--case','document-versions','--out',join(f.temp,'cli-run')]).status,2);
});
