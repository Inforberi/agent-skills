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
