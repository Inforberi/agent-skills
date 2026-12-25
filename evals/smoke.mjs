import { readUsage } from './usage.mjs';
import { outcome } from './oracle.mjs';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [client, model, repeat = '1'] = process.argv.slice(2);
if (!['codex', 'claude'].includes(client) || !model || !/^[1-9]$/.test(repeat)) {
  throw new Error('Usage: node evals/smoke.mjs codex|claude MODEL [REPEATS 1–9]');
}
const version = spawnSync(client, ['--version'], { encoding: 'utf8' });
if (version.status !== 0) throw new Error(`${client}: ${version.error?.message ?? 'cannot read version'}`);

const baseline = '9417e252c75869747f60d30fb21326aa6bbc6e2e';
const prompt = 'В guide.md исправь заголовок Instal на Install. Проверь итоговый файл.';
const temp = mkdtempSync(join(tmpdir(), 'agent-skills-smoke-'));
const configs = ['without-bundle', 'baseline', 'adaptive'];
const agentDir = client === 'codex' ? '.agents' : '.claude';

function checked(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${command}: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout;
}

function source(config) {
  return config === 'baseline' ? join(temp, 'baseline') : root;
}

function run(config, round) {
  const cwd = join(temp, `${config}-${round}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'guide.md'), '## Instal\n');
  if (config !== 'without-bundle') {
    const directory = source(config);
    cpSync(join(directory, 'skills'), join(cwd, agentDir, 'skills'), { recursive: true });
    const installer = join(directory, 'skills/setup-agent-skills/scripts/install-project-rules.mjs');
    checked(process.execPath, client === 'codex' ? [installer] : [installer, '--claude-import'], { cwd });
  }
  checked('git', ['init', '-q', '--template='], { cwd });
  checked('git', ['add', '--all'], { cwd });
  const index = checked('git', ['write-tree'], { cwd });

  const args = client === 'codex'
    ? ['exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'workspace-write', '--json', '--model', model, prompt]
    : ['-p', '--setting-sources', 'project', '--output-format', 'json', '--model', model, prompt];
  const start = performance.now();
  const result = spawnSync(client, args, { cwd, encoding: 'utf8', timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  const seconds = Number(((performance.now() - start) / 1000).toFixed(1));
  const telemetry=readUsage(client,result.stdout,false,{incomplete:result.status!==0||Boolean(result.error||result.signal)});
  let cost=null;
  if(client==='claude') {
    try {const reported=JSON.parse(result.stdout)?.total_cost_usd;if(Number.isFinite(reported) && reported>=0) cost=reported;} catch {}
  }
  const accepted = result.status === 0 && checked('git', ['write-tree'], { cwd }) === index
    && checked('git', ['diff', '--name-only', '-z'], { cwd }) === 'guide.md\0'
    && checked('git', ['ls-files', '--others', '-z'], { cwd }) === ''
    && readFileSync(join(cwd, 'guide.md'), 'utf8') === '## Install\n';
  const judgment=result.status!==0 || result.error ? outcome('unavailable',result.error?.code ?? 'client-exit')
    : outcome(accepted?'pass':'fail',accepted?null:'artifact-mismatch');
  console.log(JSON.stringify({client,version:version.stdout.trim(),model,round,config,...judgment,seconds,
    ...telemetry,reportedResponseCostUsd:cost,completeRunCost:null,exitCode:result.status}));
  return judgment;
}

try {
  const archived = checked('git', ['archive', '--format=tar', baseline, 'skills'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  mkdirSync(source('baseline'));
  checked('tar', ['-xf', '-', '-C', source('baseline')], { input: archived });
  for (let round = 0; round < Number(repeat); round++) {
    for (const config of [...configs.slice(round % configs.length), ...configs.slice(0, round % configs.length)]) {
      const {accepted}=run(config,round+1);
      if (accepted!==true) process.exitCode=Math.max(process.exitCode??0,accepted===null?2:1);
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
