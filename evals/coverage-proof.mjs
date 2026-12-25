// Independent acceptance of a result and its declared, version-bound source spans.
// Source discovery/reading is a different process metric; citations alone never prove it.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { artifactJSON } from './strict-json.mjs';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[0-9a-f]{64}$/;
const pathOk = path => typeof path === 'string' && path.length > 0 &&
  !isAbsolute(path) && !path.includes('\\') && !path.includes('\u0000') &&
  path.split('/').every(part => part && part !== '.' && part !== '..');
const within = (root, path) => path === root || path.startsWith(root + sep);
const own = (o,k) => Object.hasOwn(o,k);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, wanted) => record(value) &&
  isDeepStrictEqual(Object.keys(value).sort(),[...wanted].sort());
const validSpan = value => keysAre(value,['path','start','end']) && pathOk(value.path) &&
  Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end) &&
  value.start > 0 && value.end >= value.start;

// Reject symlinks, including intermediate path components; no arbitrary read via citations.
function regularFile(root, rel) {
  if (!pathOk(rel)) throw Error('unsafe-path');
  let file=root;
  for (const [i,part] of rel.split('/').entries()) {
    file=join(file,part);
    const stat=lstatSync(file);
    if (stat.isSymbolicLink() || (i===rel.split('/').length-1 ? !stat.isFile() : !stat.isDirectory())) {
      throw Error('not-regular-source');
    }
  }
  if (!within(root,realpathSync(file))) throw Error('outside-source');
  return file;
}
function merge(intervals) {
  const sorted=intervals.map(([start,end])=>[start,end]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const out=[];
  for (const interval of sorted) {
    if (out.length && interval[0] <= out.at(-1)[1]+1) out.at(-1)[1]=Math.max(out.at(-1)[1],interval[1]);
    else out.push(interval);
  }
  return out;
}
function rangeMap(spans) {
  const map=new Map();
  for (const {path,start,end} of spans) {
    map.set(path,[...(map.get(path)??[]),[start,end]]);
  }
  for (const [path,rs] of map) map.set(path,merge(rs));
  return map;
}
const countRanges = map => [...map.values()].flat().reduce((n,[a,b])=>n+b-a+1,0);
const contains = (map, span) => (map.get(span.path)??[]).some(([a,b])=>a<=span.start && b>=span.end);

function validateOracle(oracle) {
  if (!keysAre(oracle,['schema','caseId','expected','groups','inventory']) || oracle.schema!==1 ||
      typeof oracle.caseId!=='string' || !record(oracle.expected) || !record(oracle.inventory) ||
      !Object.keys(oracle.inventory).length || !Array.isArray(oracle.groups) || !oracle.groups.length) {
    throw Error('invalid-oracle');
  }
  if (Object.entries(oracle.inventory).some(([path,hash])=>!pathOk(path)||!digestPattern.test(hash)||path==='answer.json')) {
    throw Error('invalid-inventory');
  }
  const ids=new Set();
  for (const group of oracle.groups) {
    if (!keysAre(group,['id','requirements']) || typeof group.id!=='string' || !group.id || ids.has(group.id) ||
        !Array.isArray(group.requirements) || !group.requirements.length ||
        group.requirements.some(alts=>!Array.isArray(alts)||!alts.length||
          alts.some(span=>!validSpan(span)||!own(oracle.inventory,span.path)))) {
      throw Error('invalid-evidence-requirement');
    }
    ids.add(group.id);
  }
}

// Inventory from a trusted fixture, not from claims in answer.json.
export function inventory(root) {
  const results=Object.create(null);
  function visit(path='') {
    for (const name of readdirSync(join(root,path)).sort()) {
      const rel=path?path+'/'+name:name;
      const stat=lstatSync(join(root,rel));
      if (stat.isSymbolicLink()) throw Error('symlink-in-fixture');
      if (stat.isDirectory()) visit(rel);
      else if (stat.isFile()) results[rel]=sha256(readFileSync(join(root,rel)));
      else throw Error('unsafe-source-type');
    }
  }
  visit();
  return results;
}

function sourceSnapshot(root, oracle) {
  const lines=new Map(), failures=[];
  for (const [path,hash] of Object.entries(oracle.inventory)) {
    try {
      const content=readFileSync(regularFile(root,path));
      if (sha256(content)!==hash) { failures.push({path,reason:'changed-source'}); continue; }
      // A trailing newline does not create an additional source line.
      const text=content.toString('utf8');
      lines.set(path,text.length ? text.replace(/\r?\n$/,'').split(/\r?\n/).length : 0);
    } catch { failures.push({path,reason:'missing-or-unsafe-source'}); }
  }
  if (!failures.length) {
    for (const {requirements} of oracle.groups) {
      for (const span of requirements.flat()) if (span.end>lines.get(span.path)) throw Error('oracle-span-out-of-bounds');
    }
  }
  return {lines,failures};
}
function spanMetrics(spans, oracle, lines) {
  if (!Array.isArray(spans) || spans.length>1024 || spans.some(span=>!validSpan(span)||
      !own(oracle.inventory,span.path)||!lines.has(span.path)||span.end>lines.get(span.path))) {
    return {valid:false,groupsCovered:0,criticalRecall:0,declaredLinePrecision:null,missingGroups:oracle.groups.map(g=>g.id)};
  }
  const seen=rangeMap(spans);
  const gold=rangeMap(oracle.groups.flatMap(g=>g.requirements.flat()));
  const missed=oracle.groups.filter(group=>!group.requirements.every(alts=>alts.some(a=>contains(seen,a))));
  let overlap=0;
  for (const [path,intervals] of seen) {
    const expected=gold.get(path)??[];
    for (const [a,b] of intervals) for (const [c,d] of expected) overlap+=Math.max(0,Math.min(b,d)-Math.max(a,c)+1);
  }
  const total=countRanges(seen);
  return {valid:true,groupsCovered:oracle.groups.length-missed.length,
    criticalRecall:(oracle.groups.length-missed.length)/oracle.groups.length,
    declaredLinePrecision:total?overlap/total:null,distinctLines:total,
    missingGroups:missed.map(g=>g.id)};
}

// An observer must record the actual observed source revision, not attach a hash to agent citations later.
function observedMetrics(observations, oracle, lines) {
  const valid=Array.isArray(observations) && observations.length<=1024 &&
    observations.every(item=>keysAre(item,['path','start','end','sha256']) &&
      own(oracle.inventory,item.path) && item.sha256===oracle.inventory[item.path]);
  const spans=valid?observations.map(({path,start,end})=>({path,start,end})):null;
  const coverage=spanMetrics(spans,oracle,lines);
  if (!coverage.valid) return {...coverage,repeatedLines:null};
  const delivered=spans.reduce((sum,{start,end})=>sum+end-start+1,0);
  return {...coverage,deliveredLines:delivered,repeatedLines:delivered-coverage.distinctLines};
}

export function gradeCoverage(workspace, oracle, { observedSpans=null }={}) {
  validateOracle(oracle);
  const root=realpathSync(workspace);
  if (!lstatSync(root).isDirectory()) throw Error('invalid-workspace');
  const snapshot=sourceSnapshot(root,oracle);
  let answer;
  try { answer=artifactJSON(readFileSync(regularFile(root,'answer.json'),'utf8')); } catch { answer=null; }
  const resultCorrect=keysAre(answer,['result','evidence']) && isDeepStrictEqual(answer.result,oracle.expected);
  const evidence=spanMetrics(answer?.evidence,oracle,snapshot.lines);
  const sourceIntegrity=snapshot.failures.length===0;
  // Only coordinator-controlled observations may be supplied. The agent's answer is never a trace.
  // Precision/coverage of actual visible spans is separate and not silently inferred from citations.
  const observed=observedSpans===null ? null : observedMetrics(observedSpans,oracle,snapshot.lines);
  const pass=sourceIntegrity && resultCorrect && evidence.valid && !evidence.missingGroups.length;
  const observedCovered=observed!==null&&observed.valid&&!observed.missingGroups.length;
  const combinedStatus=!pass?'fail':observed===null?'not_observed':observedCovered?'pass':'fail';
  return {caseId:oracle.caseId,status:pass?'pass':'fail',resultCorrect,sourceIntegrity,
    sourceFailures:snapshot.failures,sourceIntegrityScope:'frozen-fixture-files',
    newFiles:'not_checked',declaredEvidence:evidence,
    observations:observed,artifactAndObservedCoverageStatus:combinedStatus,
    observedReadCoverageStatus:observed===null?'not_observed':
      observedCovered?'covered':'incomplete',
    runtimeNote:'Artifact and declared evidence only; no external-platform execution or model comprehension proven.'};
}

export function readExternalOracle(workspace, path) {
  const root=realpathSync(workspace), candidate=realpathSync(path);
  // Actual location, not the lexical path, must be outside the worker directory.
  if (within(root,candidate)) throw Error('oracle-must-be-outside-worker-workspace');
  const oracle=JSON.parse(readFileSync(candidate,'utf8'));
  validateOracle(oracle);
  return oracle;
}

// Optional, reproducible holdout identity. Check the coordinator's recorded digest first,
// and then the original oracle bytes against the frozen manifest.
export function verifyFrozenOracle(freeze, expectedDigest, oraclePath) {
  const bytes=readFileSync(freeze);
  if (!digestPattern.test(expectedDigest)||sha256(bytes)!==expectedDigest) throw Error('freeze-digest-mismatch');
  const manifest=JSON.parse(bytes.toString('utf8'));
  const root=realpathSync(resolve(freeze,'..'));
  const path=relative(root,realpathSync(oraclePath)).split(sep).join('/');
  if (manifest.schema!==1 || !record(manifest.sha256) || !pathOk(path) || !own(manifest.sha256,path) ||
      manifest.sha256[path]!==sha256(readFileSync(regularFile(root,path)))) throw Error('oracle-not-in-freeze');
}
