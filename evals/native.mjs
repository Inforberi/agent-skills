// Prepare a native worker's handoff or independently grade its changes. Never calls a model.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checked, clientMap, root, scenarios, stageWorkspace, verify } from './run.mjs';

const [action, ...args] = process.argv.slice(2);
const schema = { run: { type: 'string' } };
const has = (o, k) => Object.hasOwn(o, k);
function oracleId() {
  const hash = createHash('sha256');
  for (const name of ['run.mjs', 'engineering.mjs', 'native.mjs']) {
    hash.update(name + '\0').update(readFileSync(new URL(name, import.meta.url))).update('\0');
  }
  return hash.digest('hex');
}
function prepare() {
  const { values: v } = parseArgs({ args, options: { ...schema, scenario: { type: 'string' },
    variant: { type: 'string' }, source: { type: 'string' } } });
  if (!v.run || !has(scenarios, v.scenario) || !['bare', 'routed', 'full'].includes(v.variant)) {
    throw Error('prepare --run NEW_DIRECTORY --scenario NAME --variant bare|routed|full [--source TRUSTED_SNAPSHOT]');
  }
  if (v.variant === 'bare' && v.source !== undefined) throw Error('bare cannot use --source');
  const scenario = scenarios[v.scenario];
  if (scenario.prompts) throw Error('native prepare supports single-turn scenarios only');
  const run = resolve(v.run);
  mkdirSync(run, { mode: 0o700 }); // Refuse to overwrite any existing evaluation or directory.
  const source = v.variant === 'bare' ? null : realpathSync(v.source ?? root);
  const staged = stageWorkspace(clientMap.generic, scenario, source, v.variant === 'routed', run);
  const base = checked('git', ['rev-parse', 'HEAD'], staged.cwd).trim();
  const record = { version: 1, workspace: basename(staged.cwd), scenario: v.scenario, variant: v.variant,
    base, tree: checked('git', ['rev-parse', 'HEAD^{tree}'], staged.cwd).trim(), oracle: oracleId(),
    installedSkills: staged.installedSkills, skippedExternalSkills: staged.skippedExternalSkills, routeIntent: staged.routeIntent };
  writeFileSync(join(run, 'control.json'), JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o400 });
  // Only this object goes to the worker. Never send the coordinator record or reference patch.
  console.log(JSON.stringify({ cwd: staged.cwd, prompt: scenario.prompt }));
}
function grade() {
  const { values: v } = parseArgs({ args, options: schema });
  if (!v.run) throw Error('verify --run DIRECTORY');
  const run = realpathSync(v.run);
  const record = JSON.parse(readFileSync(join(run, 'control.json'), 'utf8'));
  if (record.version !== 1 || !has(scenarios, record.scenario) || !/^[0-9a-f]{40,64}$/.test(record.base) ||
      !/^agent-skills-eval-[a-zA-Z0-9]+$/.test(record.workspace) || record.oracle !== oracleId()) {
    throw Error('incompatible coordinator record or evaluator changed; prepare a new run');
  }
  const cwd = join(run, record.workspace);
  if (!lstatSync(cwd).isDirectory() || !lstatSync(join(cwd, '.git')).isDirectory() ||
      checked('git', ['rev-parse', record.base + '^{tree}'], cwd).trim() !== record.tree) {
    throw Error('initial fixture not found or changed');
  }
  const accepted = verify(cwd, scenarios[record.scenario], record.base);
  console.log(JSON.stringify({ ...record, accepted, status: accepted ? 'pass' : 'fail', usage: null, tokens: null }));
  if (!accepted) process.exitCode = 1;
}
try {
  if (action === 'prepare') prepare();
  else if (action === 'verify') grade();
  else throw Error('use prepare or verify');
} catch (error) {
  console.error(`evals/native: ${error.message}`);
  process.exitCode = 2; // Measurement unavailable, not an unsuccessful model response.
}
