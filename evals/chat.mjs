import { artifactJSON } from './strict-json.mjs';
// Desktop chat / CLI-neutral adapter. No model invocation, upload, send or signup.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chatCases } from './chat-cases.mjs';
import { outcome } from './oracle.mjs';
const [action,...args] = process.argv.slice(2);
try {
  const {values:v}=parseArgs({args,options:{case:{type:'string'},variant:{type:'string',default:'bare'},answer:{type:'string'}}});
  if (!Object.hasOwn(chatCases,v.case)) throw Error('unknown --case: '+Object.keys(chatCases).join(', '));
  const spec = chatCases[v.case];
  if (action==='prepare') {
    if (!['bare','start-only','start-lite'].includes(v.variant) || v.answer) throw Error('prepare: use --variant bare|start-only|start-lite');
    const start=v.variant==='bare'?'':readFileSync(new URL(v.variant==='start-lite'?'../START-lite.md':'../START.md', import.meta.url),'utf8')+'\n\n';
    process.stdout.write(start+spec.chatPrompt+'\n');
  } else if (action==='verify' && v.answer) {
    const raw=readFileSync(v.answer,'utf8');
    let pass=false;
    try { pass=Boolean(spec.gradeChat(artifactJSON(raw))); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    console.log(JSON.stringify({...outcome(pass?'pass':'fail',pass?null:'artifact-mismatch'),case:v.case, usage:null}));
    if (!pass) process.exitCode=1;
  } else throw Error('prepare --case NAME [--variant bare|start-only|start-lite] or verify --case NAME --answer FILE');
} catch (e) { console.error(e.message); console.log(JSON.stringify(outcome('unavailable','measurement-unavailable'))); process.exitCode=2; }
