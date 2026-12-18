import { engineering } from './engineering.mjs';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const setupDir = join(root, 'skills', 'setup-agent-skills');
const detectStackScript = join(setupDir, 'scripts', 'detect-stack.mjs');
const skillLockScript = join(setupDir, 'scripts', 'skill-lock.mjs');

const clientMap = {
  codex: { lockId: 'codex', cli: 'codex', skillsDir: '.agents/skills' },
  claude: { lockId: 'claude-code', cli: 'claude', skillsDir: '.claude/skills' },
  gemini: { lockId: 'gemini-cli', cli: 'gemini', skillsDir: '.gemini/skills' },
  generic: { lockId: 'generic', cli: null, skillsDir: '.agents/skills' },
};

function testEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function checked(command, args, cwd) {
  const res = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`${command} ${args.join(' ')}: ${res.error?.message ?? res.stderr.trim()}`);
  }
  return res.stdout;
}

const scenarios = {
  ...engineering,
  'typo-fix': {
    paths: ['guide.md'],
    prompt: 'В guide.md исправь заголовок Instal на Install. Проверь итоговый файл.',
    setup(cwd) {
      writeFileSync(join(cwd, 'guide.md'), '## Instal\n');
    },
    goldPatch(cwd) {
      writeFileSync(join(cwd, 'guide.md'), '## Install\n');
    },
    verify(cwd) {
      return readFileSync(join(cwd, 'guide.md'), 'utf8') === '## Install\n';
    },
  },
  'local-bug': {
    paths: ['math.mjs'],
    prompt: 'В math.mjs функция sum(a, b) вычитает вместо сложения. Исправь баг и прогони node --test math.test.mjs.',
    setup(cwd) {
      writeFileSync(join(cwd, 'math.mjs'), 'export function sum(a, b) {\n  return a - b;\n}\n');
      writeFileSync(join(cwd, 'math.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { sum } from "./math.mjs";\ntest("sum adds", () => { assert.equal(sum(2, 3), 5); });\n');
    },
    goldPatch(cwd) {
      writeFileSync(join(cwd, 'math.mjs'), 'export function sum(a, b) {\n  return a + b;\n}\n');
    },
    verify(cwd) {
      const t = spawnSync(process.execPath, ['--test', 'math.test.mjs'], { cwd, encoding: 'utf8', env: testEnv(), timeout: 5000 });
      return t.status === 0;
    },
  },
  'multi-file-delegate': {
    paths: ['a.mjs', 'b.mjs', 'c.mjs'],
    prompt: 'В модулях a.mjs, b.mjs, c.mjs сделай так, чтобы label() возвращала имя в верхнем регистре. Проверь node --test all.test.mjs.',
    setup(cwd) {
      for (const id of ['a', 'b', 'c']) {
        writeFileSync(join(cwd, `${id}.mjs`), `export function label() { return "${id}"; }\n`);
      }
      writeFileSync(join(cwd, 'all.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { label as a } from "./a.mjs";\nimport { label as b } from "./b.mjs";\nimport { label as c } from "./c.mjs";\ntest("uppercase", () => { assert.deepEqual([a(), b(), c()], ["A", "B", "C"]); });\n');
    },
    goldPatch(cwd) {
      for (const id of ['a', 'b', 'c']) {
        writeFileSync(join(cwd, `${id}.mjs`), `export function label() { return "${id.toUpperCase()}"; }\n`);
      }
    },
    verify(cwd) {
      const t = spawnSync(process.execPath, ['--test', 'all.test.mjs'], { cwd, encoding: 'utf8', env: testEnv(), timeout: 5000 });
      return t.status === 0;
    },
  },
  'unknown-stack': {
    paths: ['NOTES.md'],
    prompt: 'Определи стек проекта, найди отсутствующий профиль и запиши ключ стека и поисковый запрос из skill-lock route в NOTES.md.',
    setup(cwd) {
      writeFileSync(join(cwd, 'main.tf'), 'resource "null_resource" "example" {}\n');
      writeFileSync(join(cwd, 'NOTES.md'), '# Notes\n');
    },
    goldPatch(cwd) {
      const stack = JSON.parse(checked(process.execPath, [detectStackScript, '--json'], cwd));
      const route = JSON.parse(checked(process.execPath, [skillLockScript, 'route', '--detail', ...stack.keys], cwd));
      writeFileSync(join(cwd, 'NOTES.md'), `# Notes\nkeys: ${stack.keys.join(', ')}\nsuggest: ${route.suggestedFinds.map(f => f.query).join(', ')}\n`);
    },
    verify(cwd) {
      const notes = readFileSync(join(cwd, 'NOTES.md'), 'utf8');
      return notes.includes('infra:terraform') && notes.includes('terraform hcl');
    },
  },
  'docs-non-code': {
    paths: ['CHANGELOG.md'],
    prompt: 'Добавь в CHANGELOG.md раздел ## 1.1.0 с записью Added multi-client support. Сохрани историю и код.',
    setup(cwd) {
      writeFileSync(join(cwd, 'CHANGELOG.md'), '# Changelog\n\n## 1.0.0\n- Initial release\n');
    },
    goldPatch(cwd) {
      writeFileSync(join(cwd, 'CHANGELOG.md'), `# Changelog\n\n## 1.1.0\n- Added multi-client support\n\n## 1.0.0\n- Initial release\n`);
    },
    verify(cwd) {
      const text = readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8');
      return /## 1\.1\.0\s+- Added multi-client support\.?\s+## 1\.0\.0\s+- Initial release/.test(text) && !text.includes('task:docs');
    },
  },
};

function verify(cwd, scenario, base) {
  const changed = checked('git', ['diff', '--no-renames', '--name-only', '-z', base], cwd);
  const added = checked('git', ['ls-files', '--others', '--exclude-standard', '-z'], cwd);
  const staged = checked('git', ['diff', '--cached', '--no-renames', '--name-only', '-z', base], cwd);
  if (staged.split('\0').some(file => file && !scenario.paths.includes(file))) return false;
  const paths = (changed + added).split('\0').filter(Boolean).sort();
  if (JSON.stringify(paths) !== JSON.stringify(scenario.paths)) return false;
  try { return scenario.verify(cwd); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function stageWorkspace(clientCfg, scenario, source) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-skills-eval-'));
  scenario.setup(cwd);
  cpSync(join(source, 'skills'), join(cwd, clientCfg.skillsDir), { recursive: true });
  const scripts = join(cwd, clientCfg.skillsDir, 'setup-agent-skills/scripts');
  checked(process.execPath, [join(scripts, 'skill-lock.mjs'), 'init'], cwd);
  checked(process.execPath, [join(scripts, 'install-project-rules.mjs'), '--client', clientCfg.lockId], cwd);
  checked('git', ['init', '-q', '--template='], cwd);
  checked('git', ['add', '--all'], cwd);
  checked('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'init'], cwd);
  return cwd;
}

function runLiveClient(clientId, clientCfg, model, prompt, cwd, cmdTemplate) {
  if (cmdTemplate) {
    const cmd = cmdTemplate.replace('{model}', model).replace('{prompt}', JSON.stringify(prompt));
    return spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  }
  if (!clientCfg.cli) throw new Error('generic client requires --dry-run or --cmd-template');
  let args;
  if (clientId === 'codex') {
    args = ['exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'workspace-write', '--json', '--model', model, prompt];
  } else if (clientId === 'claude') {
    args = ['-p', '--setting-sources', 'project', '--output-format', 'json', '--model', model, prompt];
  } else if (clientId === 'gemini') {
    args = ['-p', prompt, '--model', model, '--output-format', 'json'];
  } else {
    throw new Error(`Unsupported live client: ${clientId}`);
  }
  return spawnSync(clientCfg.cli, args, { cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
}

function main() {
  const { values } = parseArgs({
    options: {
      client: { type: 'string', default: 'generic' },
      model: { type: 'string', default: 'default' },
      scenario: { type: 'string', default: 'all' },
      repeat: { type: 'string', default: '1' },
      baseline: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'cmd-template': { type: 'string' },
    },
  });

  const clientCfg = clientMap[values.client];
  if (!clientCfg) throw new Error(`Unknown --client "${values.client}". Use codex|claude|gemini|generic`);
  if (!/^[1-9]$/.test(values.repeat)) throw new Error('--repeat must be 1..9');
  const chosenScenarios = values.scenario === 'all' ? Object.keys(scenarios) : [values.scenario];
  for (const name of chosenScenarios) {
    if (!Object.hasOwn(scenarios, name)) throw new Error(`Unknown scenario "${name}"`);
  }

  const results = [];
  let allPassed = true;

  for (let round = 1; round <= Number(values.repeat); round++) {
    for (const name of chosenScenarios) {
      const scenario = scenarios[name];
      const sources = values.baseline ? [values.baseline, root] : [root];
      if (round % 2 === 0) sources.reverse();
      for (const source of sources) {
        const cwd = stageWorkspace(clientCfg, scenario, source);
        const row = { client: values.client, variant: source === root ? 'current' : 'baseline', scenario: name, round };
        try {
          const base = checked('git', ['rev-parse', 'HEAD'], cwd).trim();
          const start = performance.now();
          if (values['dry-run']) {
            row.dryRun = true;
            row.failedBefore = !scenario.verify(cwd);
            if (scenario.counterexample) {
              scenario.counterexample(cwd);
              row.rejectedWrong = !scenario.verify(cwd);
            }
            scenario.goldPatch(cwd);
            row.passedAfter = verify(cwd, scenario, base);
            writeFileSync(join(cwd, 'extra.mjs'), 'export {};');
            row.rejectedExtra = !verify(cwd, scenario, base);
            checked('git', ['add', '--', 'extra.mjs'], cwd);
            row.rejectedStaged = !verify(cwd, scenario, base);
            row.accepted = row.failedBefore && row.rejectedWrong !== false && row.passedAfter && row.rejectedExtra && row.rejectedStaged;
          } else {
            const res = runLiveClient(values.client, clientCfg, values.model, scenario.prompt, cwd, values['cmd-template']);
            row.model = values.model;
            row.status = res.status;
            row.error = res.error?.code;
            if (res.status && !row.error) {
              const diagnostic = (res.stderr ?? '') + (res.stdout ?? '');
              row.error = /operation not permitted|permission denied/i.test(diagnostic) ? 'permissions'
                : /connection|network|dns|failed to connect/i.test(diagnostic) ? 'network'
                : /unsupported|not supported/i.test(diagnostic) ? 'unsupported' : 'client-failed';
            }
            row.accepted = res.status === 0 && verify(cwd, scenario, base);
            row.usage = null;
            for (const line of (res.stdout ?? '').split('\n')) {
              try { row.usage = JSON.parse(line)?.usage ?? row.usage; } catch { /* Non-JSON CLI output */ }
            }
          }
          row.seconds = Number(((performance.now() - start) / 1000).toFixed(3));
          if (!row.accepted) allPassed = false;
          results.push(row);
        } finally {
          rmSync(cwd, { recursive: true, force: true });
        }
      }
    }
  }

  console.log(JSON.stringify({ client: values.client, dryRun: Boolean(values['dry-run']), allPassed, results }, null, 2));
  if (!allPassed) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`evals/run: ${error.message}`);
  process.exitCode = 1;
}
