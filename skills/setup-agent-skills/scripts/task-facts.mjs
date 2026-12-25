// Named, caller-reported observations stored INSIDE a task-state checkpoint.
// A matching proof covers only declared regular-file inputs; it is not tool delivery or a new test.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 32 * 1024 * 1024; // local I/O per fact; no whole-repo scan
const maxFacts = 32;
const statuses = ['observed','unknown','blocked'];
const scope = fields => createHash('sha256').update(JSON.stringify(['goal','constraints','decisions'].map(k=>fields[k]??null))).digest('hex');
const validText = s => typeof s === 'string' && s.trim().length > 0 && Buffer.byteLength(s) <= 2048;
const digestOK = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

// Validate just the chosen fact's (normalized) inputs, never the source text in a model response.
function snapshots(root, paths) {
  let left = MAX_BYTES;
  const buf = Buffer.allocUnsafe(64 * 1024);
  return paths.map(path=>{
    const file=join(root,path); let fd;
    const unavailable={path,sha256:null};
    try {
      if (path.split(/[\\/]/).some(s=>s==='.git' || s==='.agent') || realpathSync(file)!==file) return unavailable;
      fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const start=fstatSync(fd,{bigint:true});
      if(!start.isFile() || start.size>BigInt(left)) return unavailable;
      const hash=createHash('sha256'); let remaining=Number(start.size);
      while(remaining>0){
        const n=readSync(fd,buf,0,Math.min(remaining,buf.length),null);
        if(!n) return unavailable;
        hash.update(buf.subarray(0,n));left-=n;remaining-=n;
      }
      const end=fstatSync(fd,{bigint:true}), named=lstatSync(file,{bigint:true});
      if(start.size!==end.size || start.mtimeNs!==end.mtimeNs || start.ctimeNs!==end.ctimeNs ||
        named.dev!==end.dev || named.ino!==end.ino || realpathSync(file)!==file) return unavailable;
      return {path,sha256:hash.digest('hex')};
    } catch { return unavailable; }
    finally { if(fd!==undefined) closeSync(fd); }
  });
}

export function storeFact(root,record,id,raw,paths,parent) {
  const value=JSON.parse(raw);
  if(!value || !statuses.includes(value.status) || !validText(value.claim) || !validText(value.check) ||
    Object.keys(value).some(k=>!['status','claim','check','expected'].includes(k)))
    throw new Error('Expected JSON {status: observed|blocked|unknown, claim: text, check: evidence or reason} (up to 2048 bytes per text)');
  const observed=value.status==='observed';
  if(observed && record.parent!==parent)
    throw new Error('STALE/UNKNOWN: parent checkpoint changed; review requirements and explicitly patch child CHECK before recording an observation');
  const inputs=observed ? snapshots(root,paths) : paths.map(path=>({path,sha256:null}));
  if(observed && (!inputs.length || inputs.some(x=>!x.sha256)))
    throw new Error('Observed fact needs all declared inputs readable, regular, local, and within 32 MiB total; otherwise record blocked or unknown');
  if (value.expected!==undefined) {
    const expected=value.expected;
    if (!observed || !expected || Array.isArray(expected) || typeof expected!=='object' ||
      Object.keys(expected).length!==inputs.length || inputs.some(x=>!Object.hasOwn(expected,x.path) || !digestOK(expected[x.path]) || expected[x.path]!==x.sha256))
      throw new Error('STALE/UNKNOWN: expected must pin every declared file to its checked SHA-256; verify before saving');
  }
  const facts=(record.facts??[]).filter(f=>f.id!==id);
  if(facts.length>=maxFacts) throw new Error('At most 32 named facts; update an existing fact, or start a separate task');
  facts.push({id,status:value.status,claim:value.claim,check:value.check,scope:scope(record.fields),parent,inputs,basis:value.expected===undefined?'unbound':'pinned'});
  if(Buffer.byteLength(JSON.stringify(facts,null,2))>100*1024) throw new Error('Fact checkpoint exceeds 100 KiB; shorten text or split tasks');
  return {...record,facts};
}

export function inspectFact(root,record,id,parent,normalize) {
  const f=(record.facts??[]).find(x=>x.id===id);
  if(!f) return null;
  if(!statuses.includes(f.status) || !validText(f.claim) || !validText(f.check) || !digestOK(f.scope) || !Array.isArray(f.inputs)) throw new Error('Malformed fact record');
  const paths=normalize(root,f.inputs.map(i=>i.path));
  if(paths.length!==f.inputs.length || paths.some((p,i)=>p!==f.inputs[i].path)) throw new Error('Malformed fact inputs');
  const result={id,recordedStatus:f.status,status:f.status,basis:f.basis==='pinned'?'pinned':'unbound',claim:f.claim,check:f.check,inputs:f.inputs,changed:[],unavailable:[],sourceTextDelivered:false};
  if(f.status!=='observed') return result;
  if(!paths.length || f.inputs.some(i=>!digestOK(i.sha256))) throw new Error('Malformed observation proof');
  result.scopeChanged=f.scope!==scope(record.fields) || f.parent!==parent || record.parent!==parent;
  // A legacy record or a snapshot taken only at save time does not identify the bytes checked earlier.
  if(result.basis!=='pinned') {
    result.status=result.scopeChanged?'stale':'unknown';
    return result;
  }
  const current=snapshots(root,paths);
  result.unavailable=current.filter(i=>!i.sha256).map(i=>i.path);
  result.changed=current.filter((i,n)=>i.sha256 && i.sha256!==f.inputs[n].sha256).map(i=>i.path);
  result.status=result.scopeChanged || result.changed.length ? 'stale' : result.unavailable.length ? 'unknown' : 'unchanged';
  return result;
}
