import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {summarizeRuns} from './summary.mjs';
import {readUsage} from './usage.mjs';
import {skillEvidence,checkSkillExpectations} from './run.mjs';
const cli=fileURLToPath(new URL('run.mjs',import.meta.url));
const wire=events=>events.map(e=>JSON.stringify(e)).join('\n');
const usage={input_tokens:10,cached_input_tokens:2,output_tokens:4,reasoning_output_tokens:1};
const complete=(input=10)=>({scope:'logged-turns',aggregationKnown:true,complete:{input,cached:2,uncached:input-2,output:4,reasoning:1}});
const r=(taskId,attempt,start,end,accepted,extra={})=>({client:'codex',model:'test',variant:'routed',family:'f',split:'dev',runId:'R',taskId,attemptId:taskId+'-'+attempt,attempt,
  retryOf:attempt>1?taskId+'-'+(attempt-1):null,
  round:1,expectedTrials:1,trialSeriesId:taskId,startedAtMs:start,finishedAtMs:end,wallSeconds:(end-start)/1000,status:accepted===true?'pass':accepted===false?'fail':'unavailable',accepted,accounting:complete(),...extra});
test('all failed and successful attempts count once; task denominator and active wall differ from first-success sample',()=>{
  const a=r('t1',1,0,5000,false), b=r('t1',2,5000,8000,true), c=r('t2',1,7000,10000,false);
  const [g]=summarizeRuns([a,b,c,a]);
  assert.equal(g.duplicateAttempts,1);assert.equal(g.attempts,3);assert.equal(g.logicalTasks,2);
  assert.deepEqual(g.acceptedFirst,{pass:0,fail:2,unknown:0});assert.deepEqual(g.acceptedFinal,{pass:1,fail:1,unknown:0});
  assert.equal(g.spentPerAcceptedTask.acceptedTasks,1);assert.equal(g.reportedTokenTotals.input,30);
  assert.equal(g.reportedTokenTotals.uncached,24);assert.equal(g.reportedTokenTotals.reasoning,3);
  assert.equal(g.spentPerAcceptedTask.reportedTokens.input,30);
  assert.equal(g.allAttemptSeconds,11);assert.equal(g.activeWallSeconds,10);
  assert.equal(g.timeToAcceptedWallSeconds.p50,8);assert.equal(g.acceptedWallSeconds.p50,3);
  assert.equal(g.completeRunCost,null);
});
test('steps, known subtotals, failed setup and ambiguous attached agent are not double-counted',()=>{
  const single=r('t',1,0,1000,true,{accounting:complete(1000),steps:[{accounting:complete(10)},{accounting:{complete:{input:null},knownSubtotal:{input:7}}}]});
  const setup=r('setup',1,1000,2000,null,{invocationAttempted:false,accounting:null});
  const [g]=summarizeRuns([single,setup]);
  assert.equal(g.knownTokenSubtotal.input,17);assert.equal(g.reportedTokenTotals.input,null);
  assert.equal(g.spentPerAcceptedTask.reportedTokens.input,null);assert.equal(g.tokenCoverage.invocations,2);
  assert.deepEqual(g.tokenCoverage.fields.input,{complete:1,known:2});assert.equal(g.spentPerAcceptedTask.allAttemptSeconds,2);
  const child=r('child',1,0,500,true,{parentAttemptId:single.attemptId,model:'other'});
  const [withChild,childGroup]=summarizeRuns([single,child]);
  assert.equal(withChild.reportedTokenTotals.output,null);assert.equal(withChild.knownTokenSubtotal.input,null);
  assert.equal(withChild.attachedParticipantRows,1);assert.equal(childGroup.logicalTasks,0);
  const [conflict]=summarizeRuns([single,{...single,status:'fail',accepted:false}]);
  assert.equal(conflict.conflictingAttempts,1);assert.equal(conflict.acceptedFinal,null);assert.equal(conflict.reportedTokenTotals.input,null);
  const [noSuccess]=summarizeRuns([setup]);assert.equal(noSuccess.spentPerAcceptedTask.acceptedTasks,0);assert.equal(noSuccess.spentPerAcceptedTask.allAttemptSeconds,null);
});
test('comparison grouping preserves declared model settings and host/cache conditions',()=>{
  const rows=[r('a',1,0,1,true,{effortLabel:'high'}),r('b',1,1,2,true,{effortLabel:'low'}),
    r('c',1,2,3,true,{effortLabel:'high',tierLabel:'fast'}),r('d',1,3,4,true,{effortLabel:'high',hostVersion:'host2'}),
    r('e',1,4,5,true,{effortLabel:'high',cacheState:'cold'}),r('f',1,5,6,true,{effortLabel:'high',cacheState:'warm'})];
  assert.equal(summarizeRuns(rows).length,6);
});
test('three-trial consistency uses first attempts; retries and unavailable outcomes are visible',()=>{
  const x=(round,attempt,status,extra={})=>r('t'+round,attempt,0,1000,status,{round,expectedTrials:3,trialSeriesId:'series',...extra});
  const [g]=summarizeRuns([x(1,1,true),x(2,1,false),x(2,2,true),x(3,1,null)]);
  assert.deepEqual(g.consistency.anyOfThree,{pass:1,fail:0,unknown:0});assert.deepEqual(g.consistency.allOfThree,{pass:0,fail:1,unknown:0});
  assert.deepEqual(g.consistency.allFinal,{pass:0,fail:0,unknown:1});
  const [partial]=summarizeRuns([x(1,1,true),x(2,1,true)]);
  assert.equal(partial.consistency.threeTrialSeries,0);assert.deepEqual(partial.consistency.allFirstAttempts,{pass:0,fail:0,unknown:1});
  const [gap]=summarizeRuns([x(3,2,true)]);assert.equal(gap.acceptedFinal,null);assert.equal(gap.spentPerAcceptedTask.acceptedTasks,null);
});
test('invalid retry chains cannot turn malformed trials into accepted tasks or spend ratios',()=>{
  const first=r('t',1,0,1000,false), retry=r('t',2,1000,2000,true);
  for(const rows of [
    [r('t',1,0,1000,true),r('t',2,1000,2000,false)],
    [first,{...retry,retryOf:'OTHER-ATTEMPT'}],
    [first,{...retry,retryOf:null}],
    [first,{...retry,trialSeriesId:'other-series'}],
    [first,{...retry,expectedTrials:3}],
    [r('t',1,0,1000,null),retry],
    [{...first,retryOf:'external'},retry],
  ]){
    const [g]=summarizeRuns(rows);
    assert.equal(g.acceptedFinal,null);assert.equal(g.acceptedFirst,null);
    assert.equal(g.spentPerAcceptedTask.acceptedTasks,null);assert.equal(g.spentPerAcceptedTask.reportedTokens.input,null);
  }
  const [good]=summarizeRuns([retry,first]);assert.deepEqual(good.acceptedFinal,{pass:1,fail:0,unknown:0});
  const [unlinked]=summarizeRuns([retry]);assert.equal(unlinked.acceptedFinal,null);assert.equal(unlinked.knownTokenSubtotal.input,10);
  for(const g of summarizeRuns([first,{...retry,model:'other'}])){
    assert.equal(g.acceptedFinal,null);assert.equal(g.reportedTokenTotals.input,null);
  }
});
test('conflicting tasks for one series round make consistency unknown in either input order',()=>{
  const a=r('a',1,0,1000,true,{trialSeriesId:'same',expectedTrials:3,round:1});
  const b=r('b',1,1000,2000,false,{trialSeriesId:'same',expectedTrials:3,round:1});
  for(const rows of [[a,b],[b,a]]){
    const [g]=summarizeRuns(rows);assert.equal(g.consistency.incompatibleSeries,1);
    assert.deepEqual(g.consistency.firstTrial,{pass:0,fail:0,unknown:1});
    assert.deepEqual(g.consistency.anyFirstAttempt,{pass:0,fail:0,unknown:1});
    assert.equal(g.acceptedFinal,null);assert.equal(g.spentPerAcceptedTask.acceptedTasks,null);
  }
});
test('ambiguous keyed restarts do not imply one complete turn',()=>{
  const start={type:'turn.started',turn_id:'t'},done={type:'turn.completed',turn_id:'t',usage};
  const got=readUsage('codex',wire([start,start,done]));
  assert.equal(got.accounting.identityConflict,true);assert.equal(got.accounting.complete.input,null);
  assert.equal(got.accounting.knownSubtotal.input,10);
  assert.equal(readUsage('codex',wire([start,done,done])).accounting.complete.input,10);
});
test('mixed identified and anonymous terminal replays are never counted twice',()=>{
  const started=id=>({type:'turn.started',turn_id:id});
  const keyed=id=>({type:'turn.completed',turn_id:id,usage});
  const anonymous={type:'turn.completed',usage};
  // The pending identity can be recovered for the first permutation. The
  // reverse lacks a second boundary, so the complete total stays unknown.
  const bound=readUsage('codex',wire([started('t'),anonymous,keyed('t')]));
  assert.equal(bound.accounting.complete.input,10);assert.equal(bound.accounting.knownSubtotal.input,10);
  const reverse=readUsage('codex',wire([started('t'),keyed('t'),anonymous]));
  assert.equal(reverse.accounting.complete.input,null);assert.equal(reverse.accounting.identityConflict,true);
  assert.equal(reverse.accounting.knownSubtotal.input,10);
  for(const rows of [[anonymous,keyed('t')],[keyed('t'),anonymous]]){
    const got=readUsage('codex',wire(rows));assert.equal(got.accounting.complete.input,null);assert.equal(got.accounting.knownSubtotal.input,10);
  }
  for(const rows of [[started('t'),anonymous,started('u'),keyed('u')],[started('t'),keyed('t'),{type:'turn.started'},anonymous],[keyed('t'),keyed('u')]]){
    const got=readUsage('codex',wire(rows));assert.equal(got.accounting.complete.input,20);
  }
  const changed=readUsage('codex',wire([started('t'),anonymous,{...keyed('t'),usage:{...usage,input_tokens:20}}]));
  assert.equal(changed.accounting.complete.input,null);assert.equal(changed.accounting.identityConflict,true);
  const multiple=readUsage('codex',wire([started('t'),started('u'),anonymous,keyed('t'),keyed('u')]));
  assert.equal(multiple.accounting.complete.input,null);assert.equal(multiple.accounting.identityConflict,true);
});
test('a lone child with an unobserved parent never represents a complete invocation',()=>{
  const got=readUsage('codex',wire([{type:'turn.completed',turn_id:'child',subagent_id:'child',parent_subagent_id:'root',usage}]));
  assert.equal(got.accounting.aggregationKnown,false);assert.equal(got.accounting.complete.input,null);
  assert.equal(got.accounting.knownSubtotal.input,null);assert.equal(got.accounting.byParticipant[0].knownSubtotal.input,10);
  assert.equal(got.accounting.byParticipant[0].parentOrdinal,null);
});
test('attached child extending beyond the root counts only the run-local wall interval union',()=>{
  const root=r('root',1,0,2000,true);
  const child=r('child',1,1000,5000,true,{parentAttemptId:root.attemptId,model:'other'});
  const [g]=summarizeRuns([root,child]);
  assert.equal(g.activeWallSeconds,5);assert.equal(g.rootWallSeconds,2);assert.equal(g.spentPerAcceptedTask.activeWallSeconds,5);
  assert.equal(g.reportedTokenTotals.input,null);
  const [unknown]=summarizeRuns([root,{...child,runId:'other-clock'}]);
  assert.equal(unknown.activeWallSeconds,null);assert.equal(unknown.rootWallSeconds,2);
});
test('adjacent differing anonymous terminal counters without a turn boundary are ambiguous',()=>{
  const a={type:'turn.completed',usage},b={type:'turn.completed',usage:{...usage,input_tokens:20}};
  const ambiguous=readUsage('codex',wire([a,b]));
  assert.equal(ambiguous.accounting.identityConflict,true);assert.equal(ambiguous.accounting.complete.input,null);
  assert.equal(ambiguous.accounting.knownSubtotal.input,null);
  const known=readUsage('codex',wire([a,{type:'turn.started'},b]));
  assert.equal(known.accounting.identityConflict,false);assert.equal(known.accounting.complete.input,30);
});
test('nonzero client exit preserves observed subtotal, not complete expense',()=>{
  const script="console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:2,output_tokens:4}}));process.exit(1)";
  const res=spawnSync(process.execPath,[cli,'--client','codex','--scenario','typo-fix','--argv',JSON.stringify([process.execPath,'-e',script])],{encoding:'utf8'});
  assert.equal(res.status,2,res.stderr);
  const {results:[row],summary:[g]}=JSON.parse(res.stdout);
  assert.equal(row.status,'unavailable');assert.equal(row.accounting.streamComplete,false);
  assert.equal(row.accounting.knownSubtotal.input,10);assert.equal(row.accounting.complete.input,null);
  assert.equal(g.knownTokenSubtotal.input,10);assert.equal(g.reportedTokenTotals.input,null);
});
test('retry conflict, incomplete output and unknown parent overlap retain only safe observed units',()=>{
  const terminal=(turn_id,more={})=>({type:'turn.completed',turn_id,usage,...more});
  const conflict=readUsage('codex',wire([terminal('a'),terminal('a',{usage:{...usage,input_tokens:20}}),terminal('b')]));
  assert.equal(conflict.accounting.identityConflict,true);assert.equal(conflict.accounting.complete.input,null);assert.equal(conflict.accounting.knownSubtotal.input,10);
  const interrupted=readUsage('codex',wire([terminal('a')]),false,{incomplete:true});
  assert.equal(interrupted.accounting.streamComplete,false);assert.equal(interrupted.accounting.complete.input,null);assert.equal(interrupted.accounting.knownSubtotal.input,10);
  const retried=readUsage('codex',wire([terminal('a'),{type:'turn.retried'}]));
  assert.equal(retried.accounting.retryCoverageKnown,false);assert.equal(retried.tokens.input,null);assert.equal(retried.accounting.knownSubtotal.input,10);
  const child=readUsage('codex',wire([terminal('a'),terminal('b',{subagent_id:'b',parent_participant:'main'})]));
  assert.equal(child.accounting.byParticipant[1].parentOrdinal,0);assert.equal(child.accounting.knownSubtotal.input,null);
  assert.equal(readUsage('codex',wire([terminal('a'),terminal('a')])).tokens.input,10);
  const anonymous={type:'turn.completed',usage};
  const replay=readUsage('codex',wire([anonymous,anonymous]));
  assert.equal(replay.tokens.input,null);assert.equal(replay.accounting.knownSubtotal.input,10);
  assert.equal(readUsage('codex',wire([{type:'turn.started'},anonymous,{type:'turn.started'},anonymous])).tokens.input,20);
  const bad=readUsage('codex',wire([terminal('a',{usage:{...usage,reasoning_output_tokens:5,cached_input_tokens:100}})]));
  assert.equal(bad.accounting.complete.reasoning,null);assert.equal(bad.accounting.complete.cached,null);
});
test('CLI reports delivered skill evidence separately from artifact acceptance and recommendation',()=>{
  const script="const fs=require('node:fs'),path='.agents/skills/setup-agent-skills/SKILL.md';fs.writeFileSync('guide.md','## Install\\n');console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'cat '+path,aggregated_output:fs.readFileSync(path,'utf8'),exit_code:0}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:0,output_tokens:1}}))";
  const res=spawnSync(process.execPath,[cli,'--client','codex','--scenario','typo-fix','--argv',JSON.stringify([process.execPath,'-e',script]),'--should-not-use','setup-agent-skills'],{encoding:'utf8'});
  assert.equal(res.status,0,res.stderr);const {results:[row],summary:[g]}=JSON.parse(res.stdout);
  assert.deepEqual(row.observedReadSkills,['setup-agent-skills']);assert.equal(row.skillExpectations[0].loadedExpectation,false);
  assert.equal(row.skillExpectations[0].recommendationExpectation,null);assert.equal(row.skillExpectations[0].applied,null);assert.equal(row.accepted,true);
  assert.deepEqual(g.skillExpectations[0].loaded,{pass:0,fail:1,unknown:0});assert.deepEqual(g.skillExpectations[0].artifact,{pass:1,fail:0,unknown:0});
});
test('skill recommendation does not imply activation, delivery, application or success; observed avoid fails',()=>{
  const cwd='/tmp/eval-skill-proof',path=resolve(cwd,'.agents/skills/a/SKILL.md'),body='---\nname: a\n---\nRule.\n';
  const files=new Map([[path,{name:'a',body}]]);
  const event=(command,output,extra={})=>({type:'item.completed',item:{type:'command_execution',command,aggregated_output:output,exit_code:0,...extra}});
  const no=skillEvidence('codex',wire([event('cat .agents/skills/a/SKILL.md','claimed success'),event('cat .agents/skills/a/SKILL.md',body,{exit_code:3}),event('cat .agents/skills/a/SKILL.md',body,{truncated:true})]),cwd,files);
  assert.deepEqual(no,{full:null,partial:null});
  const [wanted]=checkSkillExpectations(['a'],[],['a'],no);
  assert.equal(wanted.recommendationExpectation,true);assert.equal(wanted.triggered,null);assert.equal(wanted.loadedExpectation,null);assert.equal(wanted.applied,null);
  const partial=skillEvidence('codex',wire([event('head -n 2 .agents/skills/a/SKILL.md','---\nname: a\n')]),cwd,files);
  assert.deepEqual(partial,{full:[],partial:['a']});
  assert.equal(checkSkillExpectations([],['a'],[],partial)[0].loadedExpectation,false);
  assert.equal(checkSkillExpectations(['a'],[],null,partial)[0].loadedExpectation,null);
  const full=skillEvidence('codex',wire([event('cat .agents/skills/a/SKILL.md',body)]),cwd,files);
  assert.deepEqual(full,{full:['a'],partial:[]});assert.equal(checkSkillExpectations(['a'],[],null,full)[0].loadedExpectation,true);
  assert.deepEqual(skillEvidence('gemini',wire([event('cat .agents/skills/a/SKILL.md',body)]),cwd,files),{full:null,partial:null});
});
test('CLI fresh retry is linked and total reported cost includes the first unsuccessful stub; independent repeats remain distinct',t=>{
  const d=mkdtempSync(join(tmpdir(),'eval-retry-'));t.after(()=>rmSync(d,{recursive:true,force:true}));
  const counter=join(d,'attempt'),script=`const fs=require('node:fs'),p=${JSON.stringify(counter)};let n=fs.existsSync(p)?Number(fs.readFileSync(p,'utf8')):0;fs.writeFileSync(p,String(++n));if(n%2===0)fs.writeFileSync('guide.md','## Install\\n');console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:2,output_tokens:4}}))`;
  const res=spawnSync(process.execPath,[cli,'--client','codex','--scenario','typo-fix','--argv',JSON.stringify([process.execPath,'-e',script]),'--repeat','3','--retries','1','--effort-label','high','--tier-label','standard','--cache-state','cold','--host-version','stub-1','--environment-label','isolated-fixture','--should-use','setup-agent-skills'],{encoding:'utf8'});
  assert.equal(res.status,0,res.stderr);const {results,summary:[g],allPassed,allAttemptsPassed}=JSON.parse(res.stdout);
  assert.equal(allPassed,true);assert.equal(allAttemptsPassed,false);assert.equal(results.length,6);
  for(let i=0;i<results.length;i+=2){
    const [a,b]=results.slice(i,i+2);assert.equal(a.taskId,b.taskId);assert.equal(a.attempt,1);assert.equal(b.attempt,2);assert.equal(b.retryOf,a.attemptId);assert.equal(a.accepted,false);assert.equal(b.accepted,true);
    assert.equal(a.observedReadSkills,null);assert.equal(a.skillExpectations[0].loadedExpectation,null);assert.equal(a.skillExpectations[0].applied,null);
  }
  assert.equal(new Set(results.map(r=>r.taskId)).size,3);assert.equal(g.logicalTasks,3);assert.equal(g.spentPerAcceptedTask.reportedTokens.input,20);
  assert.equal(g.consistency.threeTrialSeries,1);assert.deepEqual(g.consistency.allOfThree,{pass:0,fail:1,unknown:0});assert.deepEqual(g.consistency.allFinal,{pass:1,fail:0,unknown:0});
  assert.equal(g.effortLabel,'high');assert.equal(g.hostVersionSource,'declared');assert.equal(g.cacheState,'cold');assert.equal(g.tokenCoverage.invocations,6);
});
