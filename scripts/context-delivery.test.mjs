import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, renameSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const script = name => fileURLToPath(new URL('../skills/setup-agent-skills/scripts/'+name+'.mjs',import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'pack-delivery-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  git('init','-q');
  const put=(name,data)=>writeFileSync(join(cwd,name),data);
  const rows=Array.from({length:250},(_,i)=>'unique row '+(i+1)+' Ж🧩 '+'.'.repeat(16));
  put('source.txt',rows.join('\r\n')+'\r\n');
  const run=(name,args,input)=>spawnSync(process.execPath,[script(name),...args],{cwd,encoding:'utf8',input:input && JSON.stringify(input)});
  const pack=(...args)=>{const r=run('context-pack',args);assert.equal(r.status,0,r.stderr);return r.stdout};
  const json=(...args)=>JSON.parse(pack('--json',...args));
  const scope=['--read-missing','--session','owner','--agent','child','--epoch','e1'];
  const delta=(...args)=>json(...scope,...args);
  const event=(action,extra={})=>{
    const r=run('project-hook',[action],{cwd,session_id:'owner',agent_id:'child',context_epoch:'e1',
      hook_event_name:action==='before-read'?'PreToolUse':'PostToolUse',tool_name:'Read',
      tool_input:{file_path:'source.txt',start_line:1,end_line:20},...extra});
    assert.equal(r.status,0,r.stderr);return r.stdout;
  };
  return {cwd,git,put,pack,json,run,rows,delta,event,scope};
}

test('750 bytes and 2 lines: coverage describes exactly the complete records emitted, never the requested header', t=>{
  const r=fixture(t);
  const card=r.pack('--card','--embed','--max-bytes','750','source.txt:164-229');
  assert.ok(Buffer.byteLength(card)<=750);
  const numbers=[...card.matchAll(/^\s*(\d+)\| /gm)].map(x=>Number(x[1]));
  assert.ok(numbers.length>0 && numbers.length<66);
  assert.match(card,new RegExp('requested=164-229 delivered=164-'+numbers.at(-1)+' omitted='+(numbers.at(-1)+1)+'-229'));
  assert.match(card,new RegExp('### source.txt:164-'+numbers.at(-1)+'\n'));
  const two=r.json('--max-lines','2','source.txt:164-229');
  const e=two.coverage[0];
  assert.deepEqual([e.requested,e.delivered,e.omitted],[[164,229],[[164,165]],[[166,229]]]);
  assert.equal(e.linesSha256,createHash('sha256').update(JSON.stringify([[164,r.rows.slice(163,165)]])).digest('hex'));
  const refs=r.pack('--card','--write','dest.md','source.txt:164-229');
  assert.match(refs,/WRITE: dest.md/);assert.match(refs,/delivered=- omitted=164-229/);assert.doesNotMatch(refs,/linesSha256|unique row/);
  const eof=r.json('source.txt:249-255').coverage[0];
  assert.deepEqual(eof.delivered,[[249,250]]);assert.deepEqual(eof.omitted,[[251,255]]);
});

test('one overlap selection for JSON, text and embed, canonical path aliases and nested ranges',t=>{
  const r=fixture(t);
  for (const mode of [[],['--card','--embed'],['--json']]) {
    const out=r.pack(...mode,'source.txt:164-167','./source.txt:166-169','source.txt:165-166');
    for(let n=164;n<=169;n++) assert.equal(out.split('unique row '+n+' ').length-1,1);
    if(mode.includes('--json')) {
      const o=JSON.parse(out);
      assert.deepEqual(o.items.map(x=>[x.start,x.end]),[[164,167],[168,169]]);
      assert.deepEqual(o.coverage.map(x=>x.delivered),[[[164,167]],[[166,169]],[[165,166]]]);
      assert.deepEqual(o.write,[]);
    }
  }
});

test('read-missing: output alone gives NO receipt; explicit retained-output ACK suppresses just the covered lines',t=>{
  const r=fixture(t);
  const first=r.delta('--max-lines','20','source.txt:1-30');
  assert.deepEqual(first.coverage[0].delivered,[[1,20]]);
  assert.ok(first.items[0].ack);
  assert.deepEqual(r.delta('source.txt:10-30').coverage[0].delivered,[[10,30]]);
  const next=r.delta('--ack',first.items[0].ack,'source.txt:10-30');
  assert.deepEqual(next.coverage[0].available,[[10,20]]);
  assert.deepEqual(next.coverage[0].delivered,[[21,30]]);
  assert.doesNotMatch(next.items[0].snippet,/unique row 20 /);
  const warm=r.delta('--ack',next.items[0].ack,'source.txt:10-30');
  assert.deepEqual(warm.items,[]);assert.deepEqual(warm.coverage[0].available,[[10,30]]);
  assert.deepEqual(warm.coverage[0].omitted,[]);
  assert.deepEqual(r.json(...r.scope.slice(0,-1),'e2','--ack',first.items[0].ack,'source.txt:1-20').coverage[0].delivered,[[1,20]]);
  assert.deepEqual(r.json('--read-missing','--session','owner','--agent','other','--epoch','e1','--ack',first.items[0].ack,'source.txt:1-20').coverage[0].delivered,[[1,20]]);
  const rows=[...r.rows];rows[15]='changed here';
  r.put('source.txt',rows.join('\n')+'\n');
  const change=r.delta('source.txt:10-30');
  assert.deepEqual(change.coverage[0].delivered,[[16,16]]);
  assert.deepEqual(change.coverage[0].available,[[10,15],[17,30]]);
  assert.match(change.items[0].snippet,/changed here/);
  renameSync(join(r.cwd,'source.txt'),join(r.cwd,'renamed.txt'));
  assert.deepEqual(r.delta('renamed.txt:10-30').coverage[0].delivered,[[10,30]]);
  renameSync(join(r.cwd,'renamed.txt'),join(r.cwd,'source.txt'));
  r.git('switch','--orphan','other');
  assert.deepEqual(r.delta('source.txt:10-30').coverage[0].delivered,[[10,30]]);
});

test('native read receipts interoperate with read-missing; truncation, wrappers, partial lines and foreign recipients earn no false coverage', t=>{
  const r=fixture(t), saved=r.rows.slice(0,20).join('\n');
  for(const tool_response of [{content:saved,truncated:true},{content:saved.slice(0,-3)},{content:saved,metadata:{truncated:true}}]) {
    r.event('after-read',{tool_response});
  }
  r.event('after-read',{tool_name:'Bash',tool_input:{command:'head -n 20 source.txt'},tool_response:{stdout:'not a raw read\n'+saved}});
  assert.deepEqual(r.delta('source.txt:1-21').coverage[0].delivered,[[1,21]]);
  r.event('after-read',{tool_response:{content:saved}});
  const result=r.delta('source.txt:10-30');
  assert.deepEqual(result.coverage[0].available,[[10,20]]);
  assert.deepEqual(result.coverage[0].delivered,[[21,30]]);
  assert.match(r.event('before-read'),/не менялся/);
  assert.doesNotMatch(r.event('before-read'),/permissionDecision|deny|block/); // hook is advice only
  assert.ok(readdirSync(join(r.cwd,'.agent')).some(n=>n.startsWith('read-ledger')));
});

test('summary hints expose truncated signatures and no EOF phantom; long physical lines never masquerade as full rows',t=>{
  const r=fixture(t);
  r.put('code.js','export function longName() { /*'+'.'.repeat(500)+'*/ }\n');
  const short=r.json('code.js');
  assert.equal(short.items[0].lineCount,1);
  assert.equal(short.items[0].symbols[0].partial,true);
  assert.equal(short.coverage[0].kind,'summary');
  r.put('long.txt','x'.repeat(5000)+'\n');
  const o=r.json('--max-bytes','750','long.txt:1-1');
  assert.deepEqual(o.items,[]);assert.deepEqual(o.coverage[0].omitted,[[1,1]]);
  assert.equal(o.coverage[0].linesSha256,undefined);
  assert.notEqual(r.run('context-pack',['--read-missing','--session','owner','source.txt:1-1']).status,0);
});

test('references-only card can point beyond the scan limit without secretly scanning/rereading a large source',t=>{
  const r=fixture(t);
  r.put('large.txt','0123456789\n'.repeat(800_000));
  const card=r.pack('--card','--check','manual','large.txt:799990-800000');
  assert.match(card,/requested=799990-800000 delivered=- omitted=799990-800000/);
  const embed=r.run('context-pack',['--card','--embed','large.txt:799990-800000']);
  assert.notEqual(embed.status,0);assert.match(embed.stderr,/scan limit/);
});

test('short-prefix ACK retains distant proofs within the LRU without claiming unseen positions',t=>{
  const r=fixture(t);
  const rows=r.rows.slice(0,120);
  r.put('source.txt',rows.join('\n')+'\n');
  const far=r.delta('source.txt:100-100');
  assert.deepEqual(r.delta('--ack',far.items[0].ack,'source.txt:100-100').coverage[0].available,[[100,100]]);
  const first=r.delta('source.txt:1-1');
  const warmFirst=r.delta('--ack',first.items[0].ack,'source.txt:1-1');
  assert.deepEqual(warmFirst.coverage[0].available,[[1,1]]);
  const warmFar=r.delta('source.txt:100-100');
  assert.deepEqual(warmFar.coverage[0].available,[[100,100]]);
  assert.deepEqual(warmFar.items,[]);
  // Change previously confirmed text outside a short prefix. An ACK of the
  // near line may retain the unchecked digest but must not validate it.
  rows[99]='updated distant text';
  r.put('source.txt',rows.join('\n')+'\n');
  assert.deepEqual(r.delta('--ack',first.items[0].ack,'source.txt:1-1').coverage[0].available,[[1,1]]);
  const changed=r.delta('--ack',far.items[0].ack,'source.txt:100-100');
  assert.deepEqual(changed.coverage[0].delivered,[[100,100]]);
  assert.equal(changed.coverage[0].available,undefined);
  assert.match(changed.items[0].snippet,/updated distant text/);
  assert.deepEqual(r.delta('--ack',changed.items[0].ack,'source.txt:100-100').coverage[0].available,[[100,100]]);
});
