import { chatCases } from './chat-cases.mjs';
import { outcome } from './oracle.mjs';
// Prepare a native worker's handoff or independently grade its changes. Never calls a model.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checked, clientMap, root, scenarios as oneShot, stageWorkspace, verify } from './run.mjs';

import { chatHandoff } from './domains.mjs';
import { continuations } from './continuation.mjs';
const scenarios = { ...oneShot, ...chatCases, ...continuations, 'chat-handoff': chatHandoff };
const [action, ...args] = process.argv.slice(2);
const schema = { run: { type: 'string' } };
const has = (o, k) => Object.hasOwn(o, k);
function oracleId() {
  const hash = createHash('sha256');
  for (const name of ['run.mjs', 'engineering.mjs', 'domains.mjs', 'native.mjs', 'continuation.mjs','chat-cases.mjs','rubrics.mjs','oracle.mjs','strict-json.mjs']) {
    hash.update(name + '\0').update(readFileSync(new URL(name, import.meta.url))).update('\0');
  }
  return hash.digest('hex');
}
function prepare() {
  const { values: v } = parseArgs({ args, options: { ...schema, scenario: { type: 'string' },
    'forced-intent': {type:'boolean'}, interlude: { type: 'string', default: 'stable' }, variant: { type: 'string' }, source: { type: 'string' } } });
  if (!v.run || !has(scenarios, v.scenario) || !['bare', 'start-only', 'routed', 'full'].includes(v.variant)) {
    throw Error('prepare --run NEW_DIRECTORY --scenario NAME --variant bare|start-only|routed|full [--source TRUSTED_SNAPSHOT]');
  }
  if (v.variant === 'bare' && v.source !== undefined) throw Error('bare cannot use --source');
  const scenario = scenarios[v.scenario];
  if (!['stable', 'changed'].includes(v.interlude) || (v.interlude === 'changed' && !scenario.mutate)) throw Error('unsupported --interlude stable|changed for this scenario');
  const run = resolve(v.run);
  mkdirSync(run, { mode: 0o700 }); // Refuse to overwrite any existing evaluation or directory.
  const source = v.variant === 'bare' ? null : realpathSync(v.source ?? root);
  const staged = stageWorkspace(clientMap.generic, scenario, source, v.variant === 'routed', run, {startOnly:v.variant==='start-only',forcedIntent:v['forced-intent']});
  if (staged.prefix) writeFileSync(join(run,'start-copy.md'),staged.prefix,{flag:'wx',mode:0o400});
  const base = checked('git', ['rev-parse', 'HEAD'], staged.cwd).trim();
  const record = { version: 2, interlude: v.interlude, workspace: basename(staged.cwd), scenario: v.scenario, variant: v.variant,
    base, tree: checked('git', ['rev-parse', 'HEAD^{tree}'], staged.cwd).trim(), oracle: oracleId(),
    startHash:staged.startHash, selectedSkills:staged.selectedSkills, observedReadSkills:null, installedSkills: staged.installedSkills, skippedExternalSkills: staged.skippedExternalSkills, routeIntent: staged.routeIntent };
  writeFileSync(join(run, 'control.json'), JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o400 });
  // Only this object goes to the worker. Never send the coordinator record or reference patch.
  console.log(JSON.stringify({ cwd: staged.cwd, prompt: (staged.prefix ? staged.prefix+'\n\n' : '')+(scenario.prompts?.[0] ?? scenario.prompt) }));
}
function grade(advance = false) {
  const { values: v } = parseArgs({ args, options: advance ? { ...schema, from: { type: 'string' } } : schema });
  if (!v.run) throw Error('verify --run DIRECTORY');
  const run = realpathSync(v.run);
  const record = JSON.parse(readFileSync(join(run, 'control.json'), 'utf8'));
  if (record.version !== 2 || !has(scenarios, record.scenario) || !/^[0-9a-f]{40,64}$/.test(record.base) ||
      !/^agent-skills-eval-[a-zA-Z0-9]+$/.test(record.workspace) || record.oracle !== oracleId()) {
    throw Error('incompatible coordinator record or evaluator changed; prepare a new run');
  }
  const cwd = join(run, record.workspace);
  if (!lstatSync(cwd).isDirectory() || !lstatSync(join(cwd, '.git')).isDirectory() ||
      checked('git', ['rev-parse', record.base + '^{tree}'], cwd).trim() !== record.tree) {
    throw Error('initial fixture not found or changed');
  }
  const scenario = scenarios[record.scenario];
  const count = scenario.prompts?.length ?? 1;
  let step = 1, base = record.base;
  while (step < count && existsSync(join(run, `phase-${step + 1}.json`))) {
    const phase = JSON.parse(readFileSync(join(run, `phase-${++step}.json`), 'utf8'));
    if (!/^[0-9a-f]{40,64}$/.test(phase.base) || phase.previous !== base || phase.oracle !== record.oracle) throw Error('incompatible phase record');
    base = phase.base;
  }
  if (advance && (String(step) !== v.from || step >= count)) throw Error('advance --from CURRENT_STEP requires an unfinished sequence');
  const changed = step > 1 && record.interlude === 'changed';
  const accepted = verify(cwd, { ...scenario, verify: (dir, n) => scenario.verify(dir, n, changed) }, base, step);
  if (!advance || !accepted) {
    console.log(JSON.stringify({ ...record, step, count, complete: accepted && step === count,
      ...outcome(accepted?'pass':'fail',accepted?null:'artifact-mismatch'), usage: null, tokens: null }));
    if (!accepted) process.exitCode = 1;
    return;
  }
  let prefix='';
  if (record.variant==='start-only') {
    prefix=readFileSync(join(run,'start-copy.md'),'utf8');
    if (createHash('sha256').update(prefix).digest('hex')!==record.startHash) throw Error('START changed');
    prefix+='\n\n';
  }
  // A single coordinator advances this workspace; a partial transition must be discarded.
  const marker = join(run, `advance-${step}.lock`);
  writeFileSync(marker, '', { flag: 'wx' });
  let nextBase = base;
  if (scenario.stepPaths && record.interlude === 'changed') {
    const files = [...scenario.stepPaths(step).required, ...scenario.mutate(cwd)];
    checked('git', ['add', '--', ...files], cwd);
    checked('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgSign=false',
      'commit', '--allow-empty', '-m', 'eval: accepted phase and coordinator interlude'], cwd);
    nextBase = checked('git', ['rev-parse', 'HEAD'], cwd).trim();
  }
  writeFileSync(join(run, `phase-${step + 1}.json`), JSON.stringify({ previous: base, base: nextBase, oracle: record.oracle }), {flag:'wx', mode:0o400});
  console.log(JSON.stringify({ cwd, prompt: prefix+scenario.prompts[step] }));
}
try {
  if (action === 'prepare') prepare();
  else if (action === 'verify') grade();
  else if (action === 'advance') grade(true);
  else throw Error('use prepare, advance or verify');
} catch (error) {
  console.log(JSON.stringify(outcome('unavailable','measurement-unavailable')));
  console.error(`evals/native: ${error.message}`);
  process.exitCode = 2; // Measurement unavailable, not an unsuccessful model response.
}
