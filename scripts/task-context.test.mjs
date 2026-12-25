import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'task-context-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const put = (path,text) => {mkdirSync(dirname(join(dir,path)),{recursive:true});writeFileSync(join(dir,path),text)};
  const git = (...args) => execFileSync('git',['-c','user.name=T','-c','user.email=t@example.org','-c','commit.gpgSign=false',...args],{cwd:dir,encoding:'utf8'});
  const cli = (name,args,stdin='',cwd=dir) => spawnSync(process.execPath,[fileURLToPath(new URL('../skills/setup-agent-skills/scripts/'+name+'.mjs',import.meta.url)),...args],{cwd,input:stdin,encoding:'utf8'});
  const run = (name,args,input) => {const r=cli(name,args,input);assert.equal(r.status,0,r.stderr);return r.stdout};
  const hook = (action,extra) => run('project-hook',[action],JSON.stringify({cwd:dir,hook_event_name:{
    'post-compact':'PostCompact','before-read':'PreToolUse','after-read':'PostToolUse','pre-compact':'PreCompact',
  }[action], ...extra}));
  git('init','-q','-b','primary');put('src/app.js','one\ntwo\nthree\nfour\n');git('add','src');git('commit','-qm','initial');
  return {dir,put,git,hook,run,cli};
}

test('recovery requires the same binding or an explicit key, never another task, agent or worktree', t => {
  const r=fixture(t), owner={session_id:'s1',agent_id:'a'}, cmd=['--task','task-a'];
  r.put('.agent/task-state.md','NEXT: foreign legacy note');
  r.run('task-state',['save',...cmd,'--session','s1','--agent','a','--input','src/app.js'],'GOAL: assignment A\nCHECK: smoke succeeded\nNEXT: verify handoff');
  assert.match(r.hook('post-compact',owner),/NEXT: verify handoff/);
  for(const other of [{session_id:'s2',agent_id:'a'},{session_id:'s1',agent_id:'b'}, {}, {agent_id:'a'}, {...owner,task_id:'other'}]){
    const s=r.hook('post-compact',other);assert.doesNotMatch(s,/assignment A|foreign legacy note|smoke succeeded/);assert.match(s,/load --task KEY/);
  }
  // A child never becomes the root task merely because both have the same explicit key.
  assert.doesNotMatch(r.hook('post-compact',{task_id:'task-a'}),/assignment A/);
  assert.equal(r.cli('task-state',['load',...cmd,'--session','s2']).status,2);
  assert.doesNotMatch(r.hook('post-compact',{session_id:'s2'}),/assignment A/);
  r.git('switch','-qc','other');assert.doesNotMatch(r.hook('post-compact',owner),/assignment A/);
  r.git('switch','-q','primary');
  const other=fixture(t);cpSync(join(r.dir,'.agent'),join(other.dir,'.agent'),{recursive:true});
  assert.equal(other.cli('task-state',['load',...cmd]).status,2);
  assert.doesNotMatch(other.hook('post-compact',owner),/assignment A/);
  r.run('task-state',['save',...cmd],'STATUS: done\nNEXT: finished task');
  assert.equal(r.cli('task-state',['load',...cmd]).status,2);
  assert.doesNotMatch(r.hook('post-compact',owner),/finished task|assignment A/);
});

test('manual handoff without IDs distinguishes changed inputs and revisions from historical observations', t=>{
  const r=fixture(t),cmd=['--task','manual'], load=()=>r.run('task-state',['load',...cmd]);
  r.run('task-state',['save',...cmd,'--input','src/app.js'],'CHECK: test exited 0\nNEXT: update docs');
  assert.doesNotMatch(load(),/STALE/);
  r.put('another.txt','not a test input');assert.doesNotMatch(load(),/STALE/);
  r.put('src/app.js','different\n');assert.match(load(),/STALE\/UNKNOWN[\s\S]*CHECK: test exited 0/);
  r.git('restore','src/app.js');assert.doesNotMatch(load(),/STALE/);
  r.git('commit','--allow-empty','-qm','new revision');assert.match(load(),/STALE/);
  assert.equal(r.cli('task-state',['save',...cmd,'--input','../outside'],'notes').status,1);
  symlinkSync('/nonexistent',join(r.dir,'missing-link'));r.run('task-state',['save',...cmd,'--input','missing-link','--if-receipt',/\[receipt ([0-9a-f]+)\]/.exec(load())[1]],'CHECK: unknown\nNEXT: verify link');
  assert.match(load(),/STALE\/UNKNOWN/);
  assert.equal(r.cli('task-state',['load','--task','missing']).status,2);
  assert.equal(r.cli('task-state',['load',...cmd,'--agent','no-session']).status,1);
});

test('default fingerprint notices a dirty dependency but ignores its own local checkpoint files',t=>{
  const r=fixture(t), cmd=['--task','all-inputs'];r.put('dependency.txt','x');
  r.run('task-state',['save',...cmd,'--session','s'],'CHECK: old smoke');
  assert.doesNotMatch(r.run('task-state',['load',...cmd]),/STALE/);
  r.put('dependency.txt','y');assert.match(r.run('task-state',['load',...cmd]),/STALE/);
});

test('only delivered bytes count: outside edit preserves exact positions, inside edit or shift loses affected lines',t=>{
  const r=fixture(t), base=Array.from({length:400},(_,i)=>'unique text #'+(i+1)), put=rows=>r.put('src/app.js',rows.join('\n')+'\n');
  put(base);
  const event=(action,start,end,env={},response)=>r.hook(action,{session_id:'s',tool_name:'Read',tool_input:{file_path:'src/app.js',start_line:start,end_line:end},tool_response:response,...env});
  const read=(a,b)=>event('after-read',a,b,{}, {content:base.slice(a-1,b).join('\n')});
  read(1,10); assert.match(event('before-read',1,10),/Текст диапазона не менялся/);
  const changes=[...base];changes[399]='unrelated';put(changes);
  assert.match(event('before-read',1,10),/не менялся/);
  changes[4]='edit in range';put(changes);
  assert.match(event('before-read',1,10),/5-5/);
  assert.doesNotMatch(event('before-read',5,5),/не менялся/);
  assert.match(event('before-read',6,10),/не менялся/);
  put(['insert',...changes]);assert.equal(event('before-read',1,10),'');
  put(base);
  assert.equal(event('before-read',1,10,{context_epoch:'new'}),'');
  assert.equal(event('before-read',1,10,{session_id:null}),'');
  const ledger=readdirSync(join(r.dir,'.agent')).find(n=>n.startsWith('read-ledger-'));
  assert.doesNotMatch(readFileSync(join(r.dir,'.agent',ledger),'utf8'),/unique text/);
  r.hook('post-compact',{session_id:'s'});assert.equal(event('before-read',1,10),'');
});
test('ledger and checkpoints ignore symlinks, oversized and malformed state without consuming its contents',t=>{
  const r=fixture(t), owner={session_id:'s'}, other=fixture(t), src='src/app.js';
  const event={...owner,tool_name:'Read',tool_input:{file_path:src,start_line:1,end_line:1},tool_response:{content:'one'}};
  r.hook('after-read',event);
  const name=readdirSync(join(r.dir,'.agent')).find(n=>n.startsWith('read-ledger-'));
  const dest=join(r.dir,'.agent',name), outside=join(other.dir,'outside-json');
  const valid=readFileSync(dest);writeFileSync(outside,valid);rmSync(dest);symlinkSync(outside,dest);
  assert.equal(r.hook('before-read',event),'');
  rmSync(dest);writeFileSync(dest,Buffer.alloc(1024*1024+1,32));assert.equal(r.hook('before-read',event),'');
  writeFileSync(dest,JSON.stringify({...JSON.parse(valid),files:[null]}));assert.equal(r.hook('before-read',event),'');
  r.hook('after-read',event);assert.match(r.hook('before-read',event),/не менялся/);
  const cmd=['--task','links'];r.run('task-state',['save',...cmd],'NEXT: sensitive synthetic value');
  const checkpoint=readdirSync(join(r.dir,'.agent')).find(n=>n.startsWith('task-checkpoint-'));
  const taskPath=join(r.dir,'.agent',checkpoint);writeFileSync(outside,readFileSync(taskPath));rmSync(taskPath);symlinkSync(outside,taskPath);
  assert.equal(r.cli('task-state',['load',...cmd]).status,2);
  rmSync(join(r.dir,'.agent'),{recursive:true});symlinkSync(other.dir,join(r.dir,'.agent'),'dir');
  assert.equal(r.hook('post-compact',owner),'');
  assert.ok(readFileSync(outside,'utf8').includes('sensitive synthetic value'));
});

test('two simulated compact cycles preserve RU constraints, decisions and exact overflow; rename invalidates checks',t=>{
  const r=fixture(t), owner={session_id:'p'}, cmd=['--task','deadline','--session','p'];
  const notes=['Цель: подготовить релиз','Готово: baseline сохранён','Ограничения: нельзя публиковать без согласия',
    'Решение: поддержать старую схему, потому что есть активные клиенты','Открыто: неизвестен доступ к стенду',
    'Следующий шаг: сверить схему','CHECK: '+('проверена строка; '.repeat(450))+'КОНЕЦ ПРОВЕРКИ'].join('\n');
  r.run('task-state',['save',...cmd,'--input','src/app.js'],notes);
  for(let i=0;i<2;i++){
    r.hook('pre-compact',owner);
    const recovered=JSON.parse(r.hook('post-compact',owner)).hookSpecificOutput.additionalContext;
    for(const field of notes.split('\n').slice(0,6)) assert.ok(recovered.includes(field),field);
    assert.match(recovered,/INCOMPLETE: сокращены checks/);assert.doesNotMatch(recovered,/нет полей|STALE/);
  }
  assert.match(r.run('task-state',['load','--full',...cmd]),/КОНЕЦ ПРОВЕРКИ/);
  r.git('mv','src/app.js','src/new.js');
  assert.match(r.hook('post-compact',owner),/STALE\/UNKNOWN/);
  const resumed=r.run('project-hook',['session'],JSON.stringify({cwd:r.dir,hook_event_name:'SessionStart',source:'compact',...owner}));
  assert.match(resumed,/нельзя публиковать/);assert.match(resumed,/только его источник/);
  assert.ok(!readdirSync(join(r.dir,'.agent')).includes('stack.json'),'resume must not rescan the stack');
  const next=notes.replace('нельзя публиковать без согласия','новая граница от пользователя').replace('подготовить релиз','подготовить черновик');
  r.run('task-state',['save',...cmd,'--input','src/new.js'],next);
  assert.match(r.hook('post-compact',owner),/новая граница/);
  assert.doesNotMatch(r.hook('post-compact',owner),/нельзя публиковать|подготовить релиз|STALE/);
});

test('one writer per root; scoped children and branch cannot overwrite root or one another',t=>{
  const r=fixture(t),cmd=['--task','checkout'],parent=['--session','coordinator'],write=(cli,txt)=>r.run('task-state',['save',...cmd,...cli],txt);
  write(parent,'GOAL: root-only');const a=['--session','s','--agent','a'],b=['--session','s','--agent','b'];
  write(a,'NEXT: child-a-only');write(b,'NEXT: child-b-only');
  for(const [args,expected,foreign] of [[parent,/root-only/,/child-/],[a,/child-a-only/,/root-only|child-b/],[b,/child-b-only/,/root-only|child-a/]]){
    const value=r.run('task-state',['load',...cmd,...args]);assert.match(value,expected);assert.doesNotMatch(value,foreign);
  }
  assert.equal(r.cli('task-state',['save',...cmd,'--session','other'],'NEXT: steal').status,1);
  write(parent,'GOAL: root changed');assert.match(r.run('task-state',['load',...cmd,...a]),/STALE\/UNKNOWN/);
  r.git('switch','-qc','feature');write(parent,'GOAL: branch-only');r.git('switch','-q','primary');
  assert.match(r.run('task-state',['load',...cmd]),/root changed/);
  write(['--session','other','--takeover'],'STATUS: done');assert.equal(r.cli('task-state',['load',...cmd,...b]).status,2);
  assert.equal(r.cli('task-state',['save',...cmd,...a],'NEXT: reopened').status,1);
});

test('explicit incompleteness, legacy manual recovery, malformed state, anonymous CAS and oversize rejection',t=>{
  const r=fixture(t),cmd=['--task','compact'], save=(text,extra=[])=>r.cli('task-state',['save',...cmd,...extra],text);
  assert.equal(save('NEXT: первая').status,0);
  let snapshot=r.run('task-state',['load',...cmd]);assert.match(snapshot,/INCOMPLETE: нет полей goal, done, constraints, decisions, open/);
  const id=/\[receipt ([0-9a-f]+)\]/.exec(snapshot)[1];
  assert.equal(save('NEXT: без сверки').status,1);
  assert.equal(save('NEXT: вторая',['--if-receipt',id]).status,0);
  assert.equal(save('NEXT: устаревшая',['--if-receipt',id]).status,1);
  assert.equal(save('я'.repeat(20000),['--takeover']).status,1);
  snapshot=r.run('task-state',['load',...cmd]);assert.match(snapshot,/вторая/);assert.doesNotMatch(snapshot,/устаревшая/);
  const checkpoint=readdirSync(join(r.dir,'.agent')).find(n=>n.startsWith('task-checkpoint-'));
  const f=join(r.dir,'.agent',checkpoint),original=JSON.parse(readFileSync(f));
  writeFileSync(f,JSON.stringify({...original,fields:{constraints:{unexpected:'type'}}}));
  assert.equal(r.cli('task-state',['load',...cmd]).status,2);
  const oldTask='legacy',old=join(r.dir,'.agent','task-checkpoint-'+createHash('sha256').update(oldTask).digest('hex').slice(0,32)+'.json');
  writeFileSync(old,JSON.stringify({...original,task:oldTask,version:1,summary:'NEXT: прежний формат'}));
  assert.match(r.run('task-state',['load','--task',oldTask]),/INCOMPLETE: legacy v1[\s\S]*прежний формат/);
  assert.equal(r.cli('task-state',['load','--task',oldTask,'--session','s','--agent','kid']).status,2);
});

test('delta checkpoints preserve unchanged fields without revalidating old checks; field reads omit unrelated evidence',t=>{
  const r=fixture(t),cmd=['--task','delta','--session','owner'];
  r.run('task-state',['save',...cmd,'--input','src/app.js'],'GOAL: ship\nCONSTRAINTS: keep private\nCHECK: old success\nNEXT: inspect');
  const lost=r.cli('task-state',['save',...cmd],'NEXT: continue');
  assert.equal(lost.status,1);assert.match(lost.stderr,/would drop/);
  r.run('task-state',['patch',...cmd],'NEXT: continue');
  assert.match(r.run('task-state',['load',...cmd]),/keep private/);
  const field=r.run('task-state',['load',...cmd,'--field','constraints']);
  assert.match(field,/CONSTRAINTS: keep private/);assert.doesNotMatch(field,/old success|GOAL:|NEXT: continue/);
  r.put('src/app.js','changed');
  r.run('task-state',['patch',...cmd],'NEXT: verify changed source');
  assert.match(r.run('task-state',['load',...cmd]),/STALE\/UNKNOWN[\s\S]*old success/);
  r.git('restore','src/app.js');r.run('task-state',['patch',...cmd],'GOAL: draft only');
  assert.match(r.run('task-state',['load',...cmd]),/STALE\/UNKNOWN/);
  r.run('task-state',['patch',...cmd],'CHECK: new check evidence');
  assert.doesNotMatch(r.run('task-state',['load',...cmd]),/STALE\/UNKNOWN|old success/);
});

test('unknown colon headings remain in their current field and survive unrelated note patches',t=>{
  const r=fixture(t),cmd=['--task','continuation','--session','owner'];
  r.run('task-state',['save',...cmd],'Legacy heading: free note\nCONSTRAINTS: Keep API\nAPI: no automatic changes\n- UI: no rewrites\nDECISIONS: stable\nReason: backwards compatibility');
  const field=name=>r.run('task-state',['load',...cmd,'--field',name]);
  assert.match(field('notes'),/Legacy heading: free note/);
  assert.match(field('constraints'),/CONSTRAINTS: Keep API\nAPI: no automatic changes\n- UI: no rewrites/);
  assert.match(field('decisions'),/Reason: backwards compatibility/);
  for(const heading of ['NOTE','NOTES','Заметки']){
    r.run('task-state',['patch',...cmd],heading+': check new task');
    assert.match(field('notes'),/check new task/);
    assert.doesNotMatch(field('notes'),/no automatic changes|no rewrites|backwards compatibility/);
    assert.match(field('constraints'),/API: no automatic changes\n- UI: no rewrites/);
    assert.match(field('decisions'),/Reason: backwards compatibility/);
  }
  r.run('task-state',['patch',...cmd],'CONSTRAINTS: updated\nAPI: only explicit approval');
  assert.match(field('constraints'),/API: only explicit approval/);
  assert.doesNotMatch(field('constraints'),/no automatic changes|no rewrites/);
});

test('checked fact validates its own indirect sources, not unrelated changes or fresh CHECK text',t=>{
  const r=fixture(t),args=['--task','report','--session','owner'];
  r.put('schema.xml','dimension=source');r.put('query.bsl','fixed query');
  r.git('add','schema.xml','query.bsl');r.git('commit','-qm','inputs');
  r.run('task-state',['save',...args,'--input','query.bsl'],'GOAL: report\nCONSTRAINTS: test only\nCHECK: static only');
  const putFact=(id,paths,body)=>r.run('task-state',['patch',...args,'--fact',id,...paths.flatMap(p=>['--input',p])],JSON.stringify({
    ...body,expected:Object.fromEntries(paths.map(p=>[p,createHash('sha256').update(readFileSync(join(r.dir,p))).digest('hex')]))
  }));
  const get=id=>JSON.parse(r.run('task-state',['load',...args,'--fact',id]));
  putFact('sum',['query.bsl','schema.xml'],{status:'observed',claim:'one row per source',check:'static comparison against schema and expected rows; no runtime'});
  putFact('query',['query.bsl'],{status:'observed',claim:'fixed query',check:'text inspected'});
  r.put('unrelated.txt','new');r.git('add','unrelated.txt');r.git('commit','-qm','unrelated change');
  assert.equal(get('sum').status,'unchanged');assert.equal(get('query').status,'unchanged');
  r.put('schema.xml','dimension=warehouse');
  const sum=get('sum');assert.equal(sum.status,'stale');assert.deepEqual(sum.changed,['schema.xml']);
  assert.equal(get('query').status,'unchanged');
  assert.deepEqual(sum.inputs.map(i=>i.path),['query.bsl','schema.xml']);assert.match(sum.inputs[0].sha256,/^[a-f0-9]{64}$/);
  r.run('task-state',['patch',...args],'CHECK: another test passed\nNEXT: rerun query');
  assert.equal(get('sum').status,'stale','a new task-level CHECK must not refresh fact snapshots');
  r.run('task-state',['patch',...args],'CONSTRAINTS: preview only');
  assert.equal(get('query').status,'stale','changed task requirements require review even for an unchanged input');
});

test('simulated continuation advertises facts, restores one only and never turns a summary into delivered source',t=>{
  const r=fixture(t),args=['--task','handoff','--session','owner'];
  r.run('task-state',['save',...args,'--input','src/app.js'],'GOAL: trace\nCONSTRAINTS: no send\nAPI: private only\nNEXT: inspect');
  const fact=(id,body,more=[])=>r.cli('task-state',['patch',...args,'--fact',id,...more],JSON.stringify(body));
  assert.equal(fact('app',{status:'observed',claim:'FACT-DETAIL',check:'static file',expected:{'src/app.js':createHash('sha256').update(readFileSync(join(r.dir,'src/app.js'))).digest('hex')}},['--input','src/app.js']).status,0);
  assert.equal(fact('runtime',{status:'blocked',claim:'runtime result not available',check:'no test platform'}).status,0);
  assert.equal(fact('pending',{status:'unknown',claim:'active extension unclear',check:'await export'}).status,0);
  const resumed=r.hook('post-compact',{session_id:'owner'});assert.match(resumed,/--fact ID/);
  assert.doesNotMatch(resumed,/FACT-DETAIL|runtime result not available|active extension unclear/);
  assert.match(r.run('task-state',['load',...args,'--field','constraints']),/no send\nAPI: private only/);
  assert.deepEqual(JSON.parse(r.run('task-state',['load',...args,'--field','facts'])).ids,['app','pending','runtime']);
  for (const id of ['runtime','pending','app']){
    const value=JSON.parse(r.run('task-state',['load',...args,'--fact',id]));
    assert.equal(value.status,{runtime:'blocked',pending:'unknown',app:'unchanged'}[id]);assert.equal(value.sourceTextDelivered,false);
  }
  assert.equal(fact('invalid',{status:'observed',claim:'a guess',check:'claimed'}).status,1);
  assert.equal(fact('missing',{status:'observed',claim:'a guess',check:'claimed'},['--input','absent']).status,1);
  assert.ok(!readdirSync(join(r.dir,'.agent')).some(n=>n.includes('read-ledger')));
});

test('facts never bypass active scope, owner, receipt, missing input, or parent closure',t=>{
  const r=fixture(t),task=['--task','scopes'],owner=[...task,'--session','parent'],kid=[...task,'--session','child-session','--agent','kid'];
  const expected={'src/app.js':createHash('sha256').update(readFileSync(join(r.dir,'src/app.js'))).digest('hex')};
  const patch=(args,id)=>r.cli('task-state',['patch',...args,'--fact',id,'--input','src/app.js'],JSON.stringify({status:'observed',claim:'kid-private',check:'static inspect',expected}));
  const load=(args,id)=>r.cli('task-state',['load',...args,'--fact',id]);
  r.run('task-state',['save',...owner],'GOAL: root');
  r.run('task-state',['save',...kid],'GOAL: child');
  assert.equal(patch(kid,'x').status,0);assert.equal(patch([...task,'--session','other'],'x').status,1);
  assert.equal(patch([...kid,'--if-receipt','old'],'x').status,1);
  assert.equal(load(owner,'x').status,2);assert.equal(load([...task,'--session','child-session','--agent','other'],'x').status,2);
  r.put('src/app.js','changed');assert.equal(JSON.parse(load(kid,'x').stdout).status,'stale');
  rmSync(join(r.dir,'src/app.js'));assert.equal(JSON.parse(load(kid,'x').stdout).status,'unknown');
  r.git('restore','src/app.js');r.run('task-state',['patch',...owner],'NEXT: another scope');assert.equal(JSON.parse(load(kid,'x').stdout).status,'stale');
  r.run('task-state',['patch',...owner],'STATUS: done');assert.equal(load(kid,'x').status,2);assert.equal(patch(kid,'x').status,1);
});

test('saving an observation can pin the evidence bytes checked earlier; changed bytes do not replace the old fact',t=>{
  const r=fixture(t),args=['--task','pins','--session','owner'];
  r.run('task-state',['save',...args],'GOAL: track only');
  r.put('schema.xml','seen bytes');
  const expected={'schema.xml':createHash('sha256').update('seen bytes').digest('hex')};
  const save=(value,claim)=>r.cli('task-state',['patch',...args,'--fact','x','--input','schema.xml'],JSON.stringify({status:'observed',claim,check:'static fixture read',expected:value}));
  assert.equal(save(expected,'original').status,0);
  r.put('schema.xml','modified bytes');
  assert.equal(save(expected,'wrong').status,1);
  assert.equal(save({},'missing digest').status,1);
  const old=JSON.parse(r.run('task-state',['load',...args,'--fact','x']));
  assert.equal(old.claim,'original');assert.equal(old.status,'stale');
});

test('unbound observations and legacy facts never become reusable just by capturing later bytes',t=>{
  const r=fixture(t),args=['--task','pins','--session','owner'];
  r.run('task-state',['save',...args],'GOAL: check original query');
  r.put('query.bsl','before');
  const expected={'query.bsl':createHash('sha256').update(readFileSync(join(r.dir,'query.bsl'))).digest('hex')};
  r.put('query.bsl','after');
  const save=(value,claim)=>r.cli('task-state',['patch',...args,'--fact','x','--input','query.bsl'],JSON.stringify({status:'observed',claim,check:'static fixture read',...(value?{expected:value}:{})}));
  const load=()=>JSON.parse(r.run('task-state',['load',...args,'--fact','x']));
  assert.equal(save(null,'before').status,0);
  assert.equal(load().basis,'unbound');assert.equal(load().status,'unknown');
  assert.equal(save(expected,'before').status,1);
  const updated={'query.bsl':createHash('sha256').update(readFileSync(join(r.dir,'query.bsl'))).digest('hex')};
  assert.equal(save(updated,'after').status,0);
  assert.equal(load().basis,'pinned');assert.equal(load().status,'unchanged');
  const file=join(r.dir,'.agent',readdirSync(join(r.dir,'.agent')).find(n=>n.startsWith('task-checkpoint-')));
  const legacy=JSON.parse(readFileSync(file));
  delete legacy.facts[0].basis;
  writeFileSync(file,JSON.stringify(legacy));
  assert.equal(load().basis,'unbound');assert.equal(load().status,'unknown');
});

test('recording a pinned child observation cannot silently rebind stale parent constraints',t=>{
  const r=fixture(t),task=['--task','scopes'],owner=[...task,'--session','parent'],kid=[...task,'--session','child-session','--agent','kid'];
  const expected={'src/app.js':createHash('sha256').update(readFileSync(join(r.dir,'src/app.js'))).digest('hex')};
  const patch=(claim)=>r.cli('task-state',['patch',...kid,'--fact','x','--input','src/app.js'],JSON.stringify({status:'observed',claim,check:'static inspect',expected}));
  const load=()=>JSON.parse(r.run('task-state',['load',...kid,'--fact','x']));
  r.run('task-state',['save',...owner],'GOAL: root\nCONSTRAINTS: OLD');
  r.run('task-state',['save',...kid],'GOAL: child\nCONSTRAINTS: OLD');
  assert.equal(patch('old').status,0);assert.equal(load().status,'unchanged');
  r.run('task-state',['patch',...owner],'CONSTRAINTS: NEW');
  assert.equal(load().status,'stale');
  assert.equal(patch('not rechecked').status,1);
  assert.equal(load().claim,'old');assert.equal(load().status,'stale');
  const files=readdirSync(join(r.dir,'.agent')).filter(n=>n.startsWith('task-checkpoint-')).map(n=>join(r.dir,'.agent',n));
  const child=files.find(f=>JSON.parse(readFileSync(f)).child!==null);
  const parent=files.find(f=>JSON.parse(readFileSync(f)).child===null);
  const record=JSON.parse(readFileSync(child));
  // Simulate older writer which already stamped f.parent from current parent but not record.parent.
  record.facts[0].parent=createHash('sha256').update(JSON.stringify(JSON.parse(readFileSync(parent)))).digest('hex').slice(0,24);
  writeFileSync(child,JSON.stringify(record));
  assert.equal(load().status,'stale');
  r.run('task-state',['patch',...kid],'CONSTRAINTS: NEW\nCHECK: reviewed updated parent');
  assert.equal(load().status,'stale','a child CHECK does not refresh its old fact');
  assert.equal(patch('new check').status,0);assert.equal(load().status,'unchanged');
});
