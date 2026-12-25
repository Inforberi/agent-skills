// Fixed expectations; after first disclosure these are regression sets, not fresh holdouts.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
const {values}=parseArgs({options:{set:{type:'string',default:'a'},source:{type:'string'}}});
if (!['a','b','c','d','e','f','g'].includes(values.set)) throw Error('--set a|b|c|d|e|f|g');
const cwd=mkdtempSync(join(tmpdir(),'independent-route-'));
const root=fileURLToPath(new URL('../',import.meta.url));
const cli=join(resolve(values.source??root),'skills/setup-agent-skills/scripts/skill-lock.mjs');
function call(...arg) {
  const r=spawnSync(process.execPath,[cli,...arg],{cwd,encoding:'utf8',timeout:10000});
  if (r.status!==0) throw Error(r.error?.message??r.stderr);
  return r.stdout;
}
try {
  call('init');
  const results=JSON.parse(readFileSync(new URL('./fixtures/independent-routing-'+values.set+'.json',import.meta.url)))
    .map(({q,expect})=>{
      const {intent,decision,skills,reviewScope}=JSON.parse(call('route','--detail','--task',q));
      const pass=expect==='no-skills'?skills.length===0:expect==='repository'?reviewScope==='repository':
        expect==='code-or-no-skills'?intent==='code'||skills.length===0:expect==='code'?intent==='code':expect==='design-or-code'?intent==='code'||skills.includes('build-from-design'):skills.includes(expect);
      return {q,expect,actual:{intent,decision,skills,reviewScope},pass};
    });
  const passed=results.filter(r=>r.pass).length;
  console.log(JSON.stringify({set:values.set,passed,total:results.length,results},null,2));
  if (passed!==results.length) process.exitCode=1;
} catch(e) {console.error(e.message);process.exitCode=2;} finally {rmSync(cwd,{recursive:true,force:true});}
