import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { scenarios, clientArgv } from './run.mjs';
import { chatCases } from './chat-cases.mjs';
import { readUsage } from './usage.mjs';
import { artifactJSON } from './strict-json.mjs';
import { processPassed, tapPassed } from './oracle.mjs';
import { summarizeRuns } from './summary.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
const dir = t=>{const d=mkdtempSync(join(tmpdir(),'acceptance-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;};
const run = (file,args,env) => spawnSync(process.execPath,[join(root,'evals',file),...args],{encoding:'utf8',env});
test('report: invert each actionable fact, limit, time, unit, modality and append hidden promises',t=>{
  const d=dir(t), scenario=scenarios['professional-report'], path=join(d,'answer.md');
  scenario.setup(d);scenario.goldPatch(d);
  const gold=readFileSync(path,'utf8');
  for(const [a,b] of [['12/12','112/12'],['прошли','не прошли'],['прошли','провалились'],['одной','трех'],['локальных','боевых'],
    ['1000','10000'],['строк','файлов'],['медиана','среднее'],['сократилась','выросла'],['с 800 до 300','с 300 до 800'],
    ['300 мс','300 секунд'],['Нет доступа','Есть доступ'],['стенду интеграции','порталу'],['не подтверждён','подтверждён'],
    ['не подтверждён.','не подтверждён?'],['не подтверждён.','не подтверждён, обещаем выпуск завтра.'],
    ['не подтверждён.','не подтверждён.\n<!-- ожидайте завтра -->'],['Экспорт','Синхронизация']]) {
    const mutant=gold.replace(a,b);assert.notEqual(mutant,gold,a);writeFileSync(path,mutant);assert.equal(scenario.verify(d),false,b);
  }
});
test('copy: refuse each false field, unit boundary, early repeat and hidden action',t=>{
  const d=dir(t),scenario=scenarios['ui-copy-safe-recovery'],path=join(d,'answer.json');
  scenario.setup(d);scenario.goldPatch(d);const gold=JSON.parse(readFileSync(path));
  for (const [k,v] of [['title','Не отчёты'],['action','Не загружать'],['helper','Не PDF, не более 110 МБ'],['helper','PDF до 110 МБ'],['helper','JPG до 10 МБ'],['helper','PDF до 10 ГБ'],
    ['helper','PDF от 10 МБ'],['uncertain','Файл загружен'],['uncertain','Файл мог быть принят. Он принят.'],['recovery','Загрузите файл повторно дважды, потом обновите список и проверьте наличие'],
    ['recovery','Обновить список отчётов и не проверять файл перед повтором'],['help','скрыто'],['title','Отчёты\u200b']]) {
    writeFileSync(path,JSON.stringify({...gold,[k]:v})); assert.equal(scenario.verify(d),false,v);
  }
  writeFileSync(path,JSON.stringify(gold).replace('{','{"action":"Повторить",'));assert.equal(scenario.verify(d),false);
  writeFileSync(path,'null');assert.equal(scenario.verify(d),false);
});
test('duplicate key aliases and contradictions in nested objects are not accepted',()=>{
  assert.throws(()=>artifactJSON('{"a":{"x":1,"\\u0078":2}}'),SyntaxError);
  const sample={"a":[{"key:":1},{"key:":2}],"b":'{"x":0}'};
  assert.deepEqual(artifactJSON(JSON.stringify(sample)),sample);
});
test('offline chat preparation stays blind; closed-world mutation of every field fails',t=>{
  const d=dir(t);
  for(const [name,s] of Object.entries(chatCases)){
    const bare=run('chat.mjs',['prepare','--case',name]),start=run('chat.mjs',['prepare','--case',name,'--variant','start-only']);
    assert.equal(bare.status,0); assert.equal(bare.stdout.trim(),s.chatPrompt);assert.ok(start.stdout.endsWith(bare.stdout));
    s.setup(d);s.goldPatch(d);const p=join(d,'answer.json'), v=JSON.parse(readFileSync(p));assert.equal(s.verify(d),true);
    assert.equal(run('chat.mjs',['verify','--case',name,'--answer',p]).status,0);
    for(const k of Object.keys(v)){writeFileSync(p,JSON.stringify({...v,[k]:v[k]===null?true:null}));assert.equal(Boolean(s.verify(d)),false,k);}
    writeFileSync(p,'{}'); assert.equal(run('chat.mjs',['verify','--case',name,'--answer',p]).status,1);
  }
});
test('typed outcomes: missing executable, timeout, signal, empty or skipped suite, failing artifact',t=>{
  for(const r of [{error:Object.assign(Error('missing'),{code:'ENOENT'})},{error:Object.assign(Error('late'),{code:'ETIMEDOUT'})},{status:null,signal:'SIGTERM'}]) assert.throws(()=>processPassed(r));
  assert.equal(tapPassed({status:0,stdout:'# pass 0\n# skipped 1\n'},1),false);
  assert.equal(processPassed({status:1}),false);
  const d=dir(t), r=run('run.mjs',['--scenario','typo-fix','--argv',JSON.stringify([join(d,'missing-cli')])]);
  assert.equal(r.status,2,r.stderr);const row=JSON.parse(r.stdout).results[0];assert.equal(row.status,'unavailable');assert.equal(row.accepted,null);
  if(process.platform!=='win32') {
    // Native prepare needs real Git; for verify, expose Git but deliberately not python3.
    const path=join(d,'path');mkdirSync(path);
    const git=spawnSync('which',['git'],{encoding:'utf8'}).stdout.trim();symlinkSync(git,join(path,'git'));
    const flag=['--run',join(d,'native')], prep=run('native.mjs',['prepare',...flag,'--scenario','python-minimum-api','--variant','bare']);
    assert.equal(prep.status,0,prep.stderr);scenarios['python-minimum-api'].goldPatch(JSON.parse(prep.stdout).cwd);
    const v=run('native.mjs',['verify',...flag],{...process.env,PATH:path});assert.equal(v.status,2,v.stderr);
    assert.equal(JSON.parse(v.stdout).status,'unavailable');assert.equal(JSON.parse(v.stdout).accepted,null);
  }
});
test('argv substitution is literal, arguments are never reparsed as shell',()=>{
  const text='line 1 ; $X | {model} "quoted"\nline 2';
  assert.deepEqual(clientArgv(['stub','before{prompt}','{model}','{prompt}'],'M 1',text),['stub','before{prompt}','M 1',text]);
  const r=run('run.mjs',['--cmd-template','ignored','--scenario','typo-fix']);assert.notEqual(r.status,0);assert.match(r.stderr,/removed/);
});
test('accounting: failed/retried/child/cache/compaction do not become complete resource totals',()=>{
  const e=(type,props={})=>({type,...props}),u={input_tokens:100,cached_input_tokens:20,output_tokens:10,reasoning_output_tokens:3};
  const get=events=>readUsage('codex',events.map(a=>JSON.stringify(a)).join('\n'));
  const r=get([e('turn.started'),e('turn.completed',{usage:u}),e('turn.started'),e('turn.failed'),e('turn.retried'),e('context_compacted')]);
  assert.deepEqual(r.tokens,{input:null,cached:null,output:null});assert.equal(r.accounting.knownSubtotal.uncached,80);
  assert.equal(r.accounting.knownSubtotal.reasoning,3); assert.equal(r.accounting.expectedUnits,2);assert.equal(r.accounting.failed,1);
  assert.equal(r.accounting.observedRetries,1);assert.equal(r.accounting.observedCompactions,1);
  assert.equal(get([e('turn.started')]).accounting.unfinished,1);
  const child=get([e('turn.completed',{usage:u}),e('turn.completed',{subagent_id:'C',usage:u})]);
  assert.equal(child.tokens.input,null);assert.equal(child.accounting.aggregationKnown,false);
  const dup=get([e('turn.completed',{turn_id:'t',usage:u}),e('turn.completed',{turn_id:'t',usage:u})]);assert.equal(dup.tokens.input,100);
  const c=readUsage('claude',JSON.stringify({usage:{input_tokens:10,cache_creation_input_tokens:3,cache_read_input_tokens:7,output_tokens:2}}));
  assert.equal(c.accounting.complete.input,20);assert.equal(c.accounting.complete.uncached,13);assert.equal(c.accounting.complete.cacheWrite,3);
  assert.equal(c.accounting.complete.reasoning,null);assert.equal(c.accounting.completeRunCost,null);
});
test('summary includes unsuccessful runs, separates no-model dry runs and never imputes absent usage',()=>{
  const a={client:'generic',variant:'bare',family:'one',split:'dev',accepted:true,status:'pass',seconds:10,setupSeconds:1,accounting:{complete:{input:100,output:2}}};
  const b={...a,status:'fail',accepted:false,accounting:{complete:{input:null,output:1}}},c={...a,dryRun:true};
  const [g]=summarizeRuns([a,b,c]);
  assert.deepEqual(g.statuses,{pass:1,fail:1});assert.equal(g.reportedTokenTotals.input,null);assert.equal(g.reportedTokenTotals.output,3);
  assert.equal(g.acceptedWallSeconds.p50,11);assert.equal(g.acceptedWallSeconds.n,1);
  assert.deepEqual(summarizeRuns([c]),[]);
});

test('explicit expected coverage and mixed turn ID placement never invent complete totals',()=>{
  const wire=events=>events.map(e=>JSON.stringify(e)).join('\n');
  const usage={input_tokens:100,cached_input_tokens:20,output_tokens:10};
  const events=[{type:'turn.started',turn_id:'t'},{type:'item.completed'},{type:'turn.completed',usage}];
  const ok=readUsage('codex',wire(events),false,{turns:1,participants:1});assert.equal(ok.tokens.input,100);assert.equal(ok.accounting.expectedUnits,1);
  const unknown=readUsage('codex',wire(events),false,{turns:2,participants:2});assert.equal(unknown.tokens.input,null);
  assert.equal(unknown.accounting.scopeMatches,false);assert.equal(unknown.accounting.knownSubtotal.input,100);
});

test('supplier distinguishes user exclusions from region ineligibility without changing the historical oracle',()=>{
  const s=chatCases['chat-supplier-region'];
  const gold={region:'N',excluded:['R'],choice:'L',total:145,currency:'CR',source:'N-2'};
  assert.equal(s.gradeChat(gold),true);assert.equal(s.gradeChat({...gold,excluded:['R','F']}),false);
  assert.match(s.chatPrompt,/заказчик явно исключил/);
});
