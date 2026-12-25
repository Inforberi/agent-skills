import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = name => fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + name + '.mjs',import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'context-v3-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  execFileSync('git',['init','-q'],{cwd});
  const put = (path, data) => {
    mkdirSync(dirname(join(cwd,path)),{recursive:true});
    writeFileSync(join(cwd,path),data);
  };
  put('.gitignore','.agent/\n');
  const run = (name,...args) => {
    const r = spawnSync(process.execPath,[cli(name),...args],{cwd,encoding:'utf8'});
    assert.ifError(r.error);
    return r;
  };
  return {cwd,put,run};
}

test('high-offset CLI reports missing range and scan I/O, never a receipt; smaller targets on unrelated files survive', t => {
  const r = fixture(t);
  const scope = ['--json','--read-missing','--session','owner','--epoch','e1'];
  r.put('big.txt',('x'.repeat(95)+'\n').repeat(100_000));
  r.put('small.txt','verified\n');
  const first = r.run('context-pack',...scope,'small.txt:1-1');
  assert.equal(first.status,0,first.stderr);
  const ack = JSON.parse(first.stdout).items[0].ack;
  const blocked = r.run('context-pack',...scope,'--ack',ack,'big.txt:90000-90000','small.txt:1-1');
  assert.notEqual(blocked.status,0);
  assert.match(blocked.stderr,/scan limit/i);
  const json = JSON.parse(blocked.stdout);
  assert.equal(json.coverage[0].status,'scan-limit');
  assert.deepEqual(json.coverage[0].requested,[90000,90000]);
  assert.deepEqual(json.coverage[0].delivered,[]);
  assert.deepEqual(json.coverage[0].omitted,[[90000,90000]]);
  assert.equal(json.coverage[0].available,undefined);
  assert.equal(json.coverage[0].linesSha256,undefined);
  assert.deepEqual(json.coverage[1].available,[[1,1]]);
  assert.equal(json.items.length,0);
  assert.equal(json.sourceBytes,8*1024*1024+Buffer.byteLength('verified\n'));
  assert.ok(Buffer.byteLength(blocked.stdout) < 4096);
  assert.match(json.coverage[0].next,/direct range reader/i);
  const prefix = r.run('context-pack',...scope,'big.txt:1-1');
  assert.equal(prefix.status,0,prefix.stderr);
  const p = JSON.parse(prefix.stdout);
  assert.deepEqual(p.coverage[0].delivered,[[1,1]]);
  assert.ok(p.sourceBytes<=16384);
  const again = JSON.parse(r.run('context-pack',...scope,'--ack',p.items[0].ack,'big.txt:1-1').stdout);
  assert.deepEqual(again.coverage[0].available,[[1,1]]);
});

test('high-offset summary and symbol requests expose unknown scope; no preview or false not-found', t=>{
  const r = fixture(t);
  r.put('big.js', ('//'+ 'x'.repeat(94)+'\n').repeat(100_000)+'function Hidden(){}\n');
  const result=r.run('context-pack','--json','big.js','big.js#Hidden');
  assert.notEqual(result.status,0);
  const j=JSON.parse(result.stdout);
  assert.deepEqual(j.items,[]);
  assert.equal(j.coverage[0].status,'scan-limit');
  assert.equal(j.coverage[0].requested,null);
  assert.equal(j.coverage[0].omitted,null);
  assert.equal(j.coverage[1].status,'scan-limit');
  assert.equal(j.coverage[1].symbol,'Hidden');
  const text=r.run('context-pack','big.js#Hidden');
  assert.notEqual(text.status,0);
  assert.match(text.stdout,/scan-limit/);
  assert.doesNotMatch(text.stdout,/not found/);
});

test('project-map search paginates line references, does not drop a later file or same-file hidden hit, and never claims complete while skipped',t=>{
  const r=fixture(t);
  r.put('src/a.bsl','хит\nneedle one\nneedle two\nneedle three\n');
  r.put('src/z.xml','<meta>needle</meta>\n');
  r.put('src/huge.txt','needle '+ 'x'.repeat(300_000));
  r.put('outside.txt','needle secret\n');
  const search=(...args)=>{
    const res=r.run('project-map','search','--json','--query','needle','--page-size','2',...args,'src');
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  const page=search();
  assert.deepEqual(page.groups,[{file:'src/a.bsl',lines:[2,3]}]);
  assert.ok(page.nextCursor);
  assert.equal(page.complete,false);
  assert.equal(page.delivered,2);
  assert.equal(existsSync(join(r.cwd,'.agent')),false);
  const p2=search('--cursor',page.nextCursor);
  assert.deepEqual(p2.groups,[{file:'src/a.bsl',lines:[4]},{file:'src/z.xml',lines:[1]}]);
  assert.equal(p2.complete,false);
  assert.equal(p2.coverage.oversized,1);
  assert.equal(p2.nextCursor,null);
  assert.doesNotMatch(JSON.stringify(p2),/outside\.txt|needle secret/);
  assert.equal(p2.snapshot,false);
  r.put('src/new.txt','needle');
  const stale=r.run('project-map','search','--json','--query','needle','--cursor',page.nextCursor,'src');
  assert.notEqual(stale.status,0);
  assert.match(stale.stderr,/restart/i);
});

test('quiet-run reports omitted lines and preserves a diagnostic beyond a clipped line prefix and early page', t=>{
  const r=fixture(t);
  const log=join(r.cwd,'full.log');
  const fail=r.run('quiet-run','--no-record','--tail','3','--log',log,'--',process.execPath,'-e',
    'console.log("x".repeat(900)+" error: specific-caused-failure"); for(let i=0;i<100_000;i++) console.log("row-"+i); process.exitCode=9');
  assert.equal(fail.status,9,fail.stderr);
  assert.match(fail.stderr,/specific-caused-failure/);
  assert.match(fail.stderr,/99998 (?:lines )?omitted/);
  assert.match(fail.stderr,/log: /);
  assert.match(fail.stderr,/row-99999\n$/);
  assert.ok(Buffer.byteLength(fail.stderr)<4096);
  assert.ok(existsSync(log));
});

test('search continuation exists even if the bounded first scan contains no matches',t=>{
  const r=fixture(t);
  for (let i=0;i<4000;i++) r.put('src/a'+String(i).padStart(4,'0')+'.txt','nothing\n');
  r.put('src/z.txt','hidden-hit\n');
  const search=(...args)=>{
    const res=r.run('project-map','search','--json','--query','hidden-hit',...args,'src');
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  const page=search();
  assert.equal(page.delivered,0);
  assert.equal(page.complete,false);
  assert.equal(page.coverage.examined,4000);
  assert.ok(page.nextCursor);
  const last=search('--cursor',page.nextCursor);
  assert.deepEqual(last.groups,[{file:'src/z.txt',lines:[1]}]);
  assert.equal(last.complete,true);
  assert.equal(last.snapshot,false);
  assert.equal(last.nextCursor,null);
});

test('literal search is case-sensitive, UTF-8 capable, and incomplete for binary/unsupported scan targets', t=>{
  const r=fixture(t);
  r.put('src/words.bsl','СрезПоследних.\nсрезпоследних.\nСрезПоследних?\n');
  r.put('src/bin',Buffer.from([0,1,2]));
  r.put('.agent/state','СрезПоследних.');
  const result=r.run('project-map','search','--json','--query','СрезПоследних','src');
  assert.equal(result.status,0,result.stderr);
  const out=JSON.parse(result.stdout);
  assert.deepEqual(out.groups,[{file:'src/words.bsl',lines:[1,3]}]);
  assert.equal(out.coverage.nonText,1);
  assert.equal(out.complete,false);
  assert.equal(out.nextCursor,null);
  assert.doesNotMatch(result.stdout,/СрезПоследних|[.]agent\/state/);
});

test('batch scan limit is distinct from file scan limit and a separate call can recover',t=>{
  const r=fixture(t);
  for(let i=0;i<4;i++)r.put('full'+i+'.txt',('x'.repeat(127)+'\n').repeat(65536));
  r.put('last.txt','ok\n');
  const block=r.run('context-pack','--json',...Array.from({length:4},(_,i)=>'full'+i+'.txt:65536-65536'),'last.txt:1-1');
  assert.notEqual(block.status,0);
  const out=JSON.parse(block.stdout);
  assert.equal(out.sourceBytes,32*1024*1024);
  const last=out.coverage.at(-1);
  assert.deepEqual(last.omitted,[[1,1]]);
  assert.equal(last.scanLimit.scope,'batch');
  assert.match(last.next,/separate call/);
  const fresh=r.run('context-pack','--json','last.txt:1-1');
  assert.equal(fresh.status,0,fresh.stderr);
  assert.deepEqual(JSON.parse(fresh.stdout).coverage[0].delivered,[[1,1]]);
});

test('explicit ignored scope is not a successful no-match search',t=>{
  const r=fixture(t);
  r.put('.gitignore','private/\n');
  r.put('private/query.bsl','needle\n');
  const res=r.run('project-map','search','--json','--query','needle','private');
  assert.equal(res.status,0,res.stderr);
  const out=JSON.parse(res.stdout);
  assert.equal(out.complete,false);
  assert.equal(out.coverage.uncoveredScopes,1);
  assert.equal(out.delivered,0);
  assert.match(out.next,/absent from the Git-visible inventory/);
});

test('raw Git filenames cannot collapse onto legitimate U+FFFD names or produce false complete', {skip: process.platform === 'win32'},t=>{
  const r=fixture(t);
  r.put('src/�.bsl','unrelated\n');
  const raw=Buffer.concat([Buffer.from(join(r.cwd,'src')+'/'),Buffer.from([0xff]),Buffer.from('.bsl')]);
  writeFileSync(raw,'Srez target\n');
  r.put('outside/valid.txt','needle\n');
  execFileSync('git',['add','--all'],{cwd:r.cwd});
  const paths=execFileSync('git',['ls-files','-z','--','src'],{cwd:r.cwd});
  assert.equal([...paths].filter(b=>b===0).length,2);
  assert.ok(paths.includes(0xff));
  const search=(q,scope)=>{
    const res=r.run('project-map','search','--json','--query',q,scope);
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  const invalid=search('Srez target','src');
  assert.equal(invalid.complete,false);
  assert.equal(invalid.coverage.invalidNames,1);
  assert.equal(invalid.delivered,0);
  assert.match(invalid.next,/invalid UTF-8/);
  const legitimate=search('unrelated','src');
  assert.deepEqual(legitimate.groups,[{file:'src/�.bsl',lines:[1]}]);
  assert.equal(legitimate.complete,false);
  const unaffected=search('needle','outside');
  assert.equal(unaffected.complete,true);
  assert.equal(unaffected.coverage.invalidNames,0);
  assert.deepEqual(unaffected.groups,[{file:'outside/valid.txt',lines:[1]}]);
  const symbolResult=r.run('project-map','symbols','--json','src');
  assert.equal(symbolResult.status,0,symbolResult.stderr);
  const symbols=JSON.parse(symbolResult.stdout);
  assert.equal(symbols.coverage.invalidNames,1);
  assert.ok(symbols.skipped>=1);
});

test('quiet-run tail 1 retains a labeled first fatal plus final tail line; Russian diagnostics use Unicode word boundaries',t=>{
  const r=fixture(t);
  const run=(early,tail)=>r.run('quiet-run','--no-record','--tail',String(tail),'--',process.execPath,'-e',
    'console.log(process.argv[1]); console.log("ошибках unrelated marker"); console.log("Ошибка: first-real-russian"); for(let i=0;i<8;i++) console.log("row-"+i); process.exitCode=9',early);
  const eng=run('fatal: initial-failure',1);
  assert.equal(eng.status,9,eng.stderr);
  assert.match(eng.stderr,/first diagnostic outside tail: fatal: initial-failure/);
  assert.match(eng.stderr,/row-7\n$/);
  const ru=run('startup text',3);
  assert.equal(ru.status,9,ru.stderr);
  assert.match(ru.stderr,/Ошибка: first-real-russian/);
  assert.doesNotMatch(ru.stderr,/unrelated marker/);
  assert.match(ru.stderr,/row-7\n$/);
});
