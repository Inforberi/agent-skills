// Model-free preparation and acceptance for hidden-oracle, multi-file retrieval pilots.
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { coverageCases } from './coverage-cases.mjs';
import { inventory, gradeCoverage, readExternalOracle, sha256, verifyFrozenOracle } from './coverage-proof.mjs';

export function prepareCoverage(caseId,out) {
  if (!Object.hasOwn(coverageCases,caseId)) throw Error('unknown-case');
  const spec=coverageCases[caseId]();
  const run=resolve(out);
  mkdirSync(run,{mode:0o700}); // Refuse to overwrite a run.
  const workspace=join(run,'workspace'), oraclePath=join(run,'oracle.json'), promptPath=join(run,'prompt.md');
  mkdirSync(workspace);
  for (const [file,content] of Object.entries(spec.files)) {
    const target=join(workspace,file);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,content,{flag:'wx'});
  }
  writeFileSync(promptPath,spec.prompt,{flag:'wx'});
  const oracle={schema:1,caseId,expected:spec.expected,groups:spec.groups,inventory:inventory(workspace)};
  writeFileSync(oraclePath,JSON.stringify(oracle,null,2)+'\n',{flag:'wx',mode:0o400});
  const freeze=join(run,'FREEZE.json');
  writeFileSync(freeze,JSON.stringify({schema:1,sha256:{
    ...Object.fromEntries(Object.entries(oracle.inventory).map(([k,v])=>['workspace/'+k,v])),
    'oracle.json':sha256(readFileSync(oraclePath)),
    'prompt.md':sha256(readFileSync(promptPath))
  }},null,2)+'\n',{flag:'wx',mode:0o400});
  return {workspace,prompt:spec.prompt,oraclePath,freeze,freezeSha256:sha256(readFileSync(freeze)),fileCount:Object.keys(oracle.inventory).length};
}
function main() {
  const [action,...args]=process.argv.slice(2);
  if (action==='list') { console.log(JSON.stringify(Object.keys(coverageCases))); return; }
  if (action==='prepare') {
    const {values:v}=parseArgs({args,options:{case:{type:'string'},out:{type:'string'}}});
    if (!v.case||!v.out) throw Error('prepare --case NAME --out NEW_COORDINATOR_DIRECTORY');
    const result=prepareCoverage(v.case,v.out);
    // Paths to the oracle and freeze are for the coordinator, never the worker.
    console.log(JSON.stringify(result));
    return;
  }
  if (action==='verify') {
    const {values:v}=parseArgs({args,options:{workspace:{type:'string'},oracle:{type:'string'},freeze:{type:'string'},
      'freeze-sha':{type:'string'},observations:{type:'string'}}});
    if (!v.workspace || !v.oracle || (!!v.freeze!==!!v['freeze-sha'])) throw Error('verify --workspace DIRECTORY --oracle OUTSIDE_ORACLE [--freeze MANIFEST --freeze-sha DIGEST] [--observations TRUSTED_SPANS]');
    if (v.freeze) verifyFrozenOracle(v.freeze,v['freeze-sha'],v.oracle);
    const oracle=readExternalOracle(v.workspace,v.oracle);
    let observedSpans=null;
    if (v.observations) {
      // Only accept a coordinator-provided observation file outside the worker directory.
      const root=realpathSync(v.workspace), path=realpathSync(v.observations);
      if (path===root||path.startsWith(root+sep)||!lstatSync(path).isFile()) throw Error('observations-must-be-outside-worker-workspace');
      observedSpans=JSON.parse(readFileSync(path,'utf8'));
      if (!Array.isArray(observedSpans)) throw Error('invalid-observation-format');
    }
    const result=gradeCoverage(v.workspace,oracle,{observedSpans});
    console.log(JSON.stringify(result));
    if (result.status!=='pass') process.exitCode=1;
    return;
  }
  throw Error('use list, prepare or verify');
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch(error) { console.error(error.message); process.exitCode=2; }
}
