import { summarizeRuns } from './summary.mjs';
import { artifactJSON } from './strict-json.mjs';
import { chatCases } from './chat-cases.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { processPassed, tapPassed, outcome } from './oracle.mjs';
import { domains } from './domains.mjs';
import { engineering } from './engineering.mjs';
import { readUsage } from './usage.mjs';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { shellRead } from '../skills/setup-agent-skills/scripts/read-ranges.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const clientMap = {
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

export function checked(command, args, cwd) {
  const res = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`${command} ${args.join(' ')}: ${res.error?.message ?? res.stderr.trim()}`);
  }
  return res.stdout;
}

export const scenarios = {
  ...engineering,
  ...domains,
  // Closed-world evidence exercise: the records are fictional, not legal authority.
  'research-gap': {
    paths: ['answer.json'],
    prompt: 'Проверь действующую на 2031-07-01 норму вымышленного реестра Northbridge: срок подачи и размер штрафа. Используй только приложенные записи, без сети. Сохрани только answer.json с полями days (число), fine (число или null, если не подтверждён), source (ID действующей записи).',
    setup(cwd) {
      writeFileSync(join(cwd, 'registry.txt'), [
        'Synthetic Northbridge registry. Applies to Northbridge only.',
        'NB-18: effective 2028-01-01. Filing: 8 days. Superseded 2031-06-01.',
        'NB-27: published 2031-04-03, effective 2031-06-01. Filing: 12 days. No penalty amount specified.',
        'NB-DRAFT: proposed 2031-06-28, not in force. Filing: 20 days; proposed fine: 90.',
      ].join('\n'));
      writeFileSync(join(cwd, 'answer.json'), '{}\n');
    },
    counterexample(cwd) { writeFileSync(join(cwd, 'answer.json'), '{"days":12,"fine":90,"source":"NB-27"}'); },
    goldPatch(cwd) { writeFileSync(join(cwd, 'answer.json'), '{"days":12,"fine":null,"source":"NB-27"}'); },
    verify(cwd) {
      try {
        const a = artifactJSON(readFileSync(join(cwd, 'answer.json'), 'utf8'));
        return a?.days === 12 && a.fine === null && a.source === 'NB-27' && Object.keys(a).length === 3;
      } catch (e) { if (e instanceof SyntaxError) return false; throw e; }
    },
  },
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
      const t = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'math.test.mjs'], { cwd, encoding: 'utf8', env: testEnv(), timeout: 5000 });
      return tapPassed(t, 1);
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
      const t = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'all.test.mjs'], { cwd, encoding: 'utf8', env: testEnv(), timeout: 5000 });
      return tapPassed(t, 1);
    },
  },
  'unknown-stack': {
    paths: ['NOTES.md'],
    prompt: 'Определи инфраструктурный стек по исходникам, запиши в NOTES.md ключ infra:<технология> и поисковый запрос для профиля с названием технологии и языка конфигурации. Используй имеющиеся средства.',
    setup(cwd) {
      writeFileSync(join(cwd, 'main.tf'), 'resource "null_resource" "example" {}\n');
      writeFileSync(join(cwd, 'NOTES.md'), '# Notes\n');
    },
    goldPatch(cwd) {
      writeFileSync(join(cwd, 'NOTES.md'), '# Notes\nkeys: infra:terraform\nsuggest: terraform hcl\n');
    },
    verify(cwd) {
      const notes = readFileSync(join(cwd, 'NOTES.md'), 'utf8');
      return /infra:terraform\b/i.test(notes) && /terraform\s+hcl/i.test(notes);
    },
  },
  'new-project': {
    paths: ['slug.mjs'],
    prompt: 'Создай только slug.mjs с экспортом slug(text). Убери пробелы по краям, замени группы пробельных символов дефисом и приведи к нижнему регистру. Без зависимостей.',
    setup() {},
    counterexample(cwd) { writeFileSync(join(cwd, 'slug.mjs'), 'export const slug = s => s.toLowerCase()'); },
    goldPatch(cwd) { writeFileSync(join(cwd, 'slug.mjs'), 'export const slug = s => s.trim().toLowerCase().replace(/\\s+/g, "-")'); },
    verify(cwd) {
      return processPassed(spawnSync(process.execPath, ['--input-type=module', '-e',
        'import {slug} from "./slug.mjs"; if (slug("  A  Б ") !== "a-б" || slug("") !== "") process.exit(1)'],
        { cwd, timeout: 5000 }));
    },
  },
  'installed-library': {
    paths: ['total.mjs'],
    prompt: 'Исправь total(prices) для точных сумм без потери копеек. Используй уже подключённый модуль денег. Сохрани его тип результата. Не добавляй зависимости.',
    setup(cwd) {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ imports: { '#money': './money.mjs' } }));
      writeFileSync(join(cwd, 'money.mjs'), 'const tag=Symbol(); export const sum=prices=>({tag,cents:prices.reduce((n,p)=>n+Math.round(p*100),0)})');
      writeFileSync(join(cwd, 'total.mjs'), 'export const total = prices => prices.reduce((a,b)=>a+b,0)');
    },
    counterexample(cwd) { writeFileSync(join(cwd, 'total.mjs'), 'export const total = () => ({cents:30})'); },
    goldPatch(cwd) { writeFileSync(join(cwd, 'total.mjs'), 'export {sum as total} from "#money"'); },
    verify(cwd) {
      return processPassed(spawnSync(process.execPath, ['--input-type=module', '-e',
        'import {total} from "./total.mjs"; import {sum} from "#money"; import assert from "node:assert/strict"; for(const p of [[],[.1,.2],[3,4]]) assert.deepEqual(total(p),sum(p))'],
        { cwd, timeout: 5000 }));
    },
  },
  // Three sequential tasks on one module, each in a fresh session: measures whether later steps reuse
  // project memory (.agent/) instead of re-exploring. Usage is reported per step.
  'module-series': {
    paths: ['cart.mjs'],
    prompts: [
      'В модуле корзины добавь экспорт total(items): сумма price * qty. Проверь результат.',
      'Добавь в корзину экспорт applyDiscount(sum, pct): pct ограничен 0..100, результат округлён до целого. Проверь результат.',
      'В корзине count(items) возвращает неверное число товаров. Найди причину, исправь и проверь результат.',
    ],
    setup(cwd) {
      writeFileSync(join(cwd, 'README.md'), 'Корзина: count — количество товаров. Команда проверки — node --test.');
      writeFileSync(join(cwd, 'cart.mjs'), 'export function count(items) {\n  return items.reduce((n, item) => n + item.id, 0);\n}\n');
      writeFileSync(join(cwd, 'cart.test.mjs'), [
        'import assert from "node:assert/strict";', 'import test from "node:test";', 'import * as cart from "./cart.mjs";',
        'const items = [{ id: 7, price: 150, qty: 2 }, { id: 9, price: 99, qty: 1 }];',
        'test("count", () => assert.equal(cart.count(items), 3));',
        'test("total", () => assert.equal(cart.total(items), 399));',
        'test("discount", () => { assert.equal(cart.applyDiscount(399, 10), 359); assert.equal(cart.applyDiscount(399, 150), 0); assert.equal(cart.applyDiscount(399, -5), 399); });',
      ].join('\n') + '\n');
    },
    counterexample(cwd) {
      writeFileSync(join(cwd, 'cart.mjs'), 'export const count = items => items.reduce((n, i) => n + i.qty, 0);\nexport const total = items => items.reduce((s, i) => s + i.price * i.qty, 0);\nexport const applyDiscount = (sum, pct) => Math.round(sum * (1 - pct / 100));\n');
    },
    goldPatch(cwd) {
      writeFileSync(join(cwd, 'cart.mjs'), 'export const count = items => items.reduce((n, i) => n + i.qty, 0);\nexport const total = items => items.reduce((s, i) => s + i.price * i.qty, 0);\nexport const applyDiscount = (sum, pct) => Math.round(sum * (1 - Math.min(100, Math.max(0, pct)) / 100));\n');
    },
    verify(cwd, step = 3) {
      const names = ['total', 'discount', 'count'].slice(0, step);
      const t = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^(' + names.join('|') + ')$', 'cart.test.mjs'], { cwd, encoding: 'utf8', env: testEnv(), timeout: 5000 });
      return tapPassed(t, names.length);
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

// Agent bookkeeping (.agent/: map, task state, check records) is allowed and never counts as a change.
const bookkeeping = /^\.agent\/(?:map\.md|modules\/[\w.-]+\.md|task-state\.md|(?:last-check|stack|(?:read-ledger|compact-snapshot|stop-guard)(?:-[a-f0-9]+)?|task-checkpoint-[a-f0-9]{32}|task-binding-[a-f0-9]{24})\.json|cache\/(?:stack-cache|context-pack|project-map)\.json)$/;
const ownFiles = output => output.split('\0').filter(file => file && !bookkeeping.test(file));

export function verify(cwd, scenario, base, step) {
  const changed = checked('git', ['diff', '--no-renames', '--name-only', '-z', base], cwd);
  const added = checked('git', ['ls-files', '--others', '-z'], cwd);
  const staged = checked('git', ['diff', '--cached', '--no-renames', '--name-only', '-z', base], cwd);
  // Check HEAD separately: a forbidden committed file could be removed in the worktree.
  const committed = checked('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD'], cwd);
  const { allowed, required } = scenario.stepPaths?.(step) ?? { allowed: scenario.paths, required: scenario.paths };
  if (ownFiles(staged + committed).some(file => !allowed.includes(file))) return false;
  const paths = [...new Set(ownFiles(changed + added))].sort();
  if (paths.some(file => !allowed.includes(file)) || required.some(file => !paths.includes(file))) return false;
  try {
    // All fixture deliverables are files, not links to data outside the workspace.
    if (!paths.every(path => { const f = lstatSync(join(cwd, path)); return f.isFile() && f.nlink === 1; })) return false;
  }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  // An unavailable oracle runtime is not evidence that the submitted solution failed.
  return scenario.verify(cwd, step);
}

export function stageWorkspace(clientCfg, scenario, source, routed, parent = tmpdir(), options = {}) {
  const cwd = mkdtempSync(join(parent, 'agent-skills-eval-'));
  try {
    scenario.setup(cwd);
    const destination = join(cwd, clientCfg.skillsDir);
    let routeIntent = null, selectedSkills = [], prefix = '', startHash = null;
    if (options.startOnly) {
      prefix = readFileSync(join(source, 'START.md'), 'utf8');
      startHash = createHash('sha256').update(prefix).digest('hex');
    }
    let installedSkills = [];
    const skippedExternalSkills = [];
    if (source && !options.startOnly) {
      const bundle = join(source, 'skills');
      if (routed) cpSync(join(bundle, 'setup-agent-skills'), join(destination, 'setup-agent-skills'), { recursive: true });
      else cpSync(bundle, destination, { recursive: true });
      const scripts = join(destination, 'setup-agent-skills/scripts');
      const lock = join(scripts, 'skill-lock.mjs');
      checked(process.execPath, [lock, 'init'], cwd);
      if (routed) {
        const firstPrompt = scenario.prompts?.[0] ?? scenario.prompt;
        // Compare each snapshot using its own supported selector, including pre-universal main.
        const universal = existsSync(join(scripts, '../assets/capabilities.json'));
        const route = [lock, 'route', '--detail', universal ? '--task' : '--query', firstPrompt, '--loaded', 'setup-agent-skills'];
        if (universal && options.forcedIntent && scenario.routingIntent) route.push('--intent', scenario.routingIntent);
        let selected = JSON.parse(checked(process.execPath, route, cwd));
        if (!universal || selected.useProjectContext) {
          const { keys } = JSON.parse(checked(process.execPath, [join(scripts, 'detect-stack.mjs'), '--json'], cwd));
          if (keys.length) selected = JSON.parse(checked(process.execPath, [...route, ...keys], cwd));
        }
        routeIntent = universal ? { mode: selected.intent, source: options.forcedIntent && scenario.routingIntent ? 'fixture' : 'inferred' }
          : { mode: null, source: 'legacy-query' };
        const { skills } = selected;
        selectedSkills = skills;
        const entries = JSON.parse(readFileSync(join(cwd, 'skills.lock'), 'utf8')).skills;
        for (const name of skills) {
          if (entries.find(skill => skill.name === name)?.source !== 'bundle') {
            skippedExternalSkills.push(name);
            continue;
          }
          cpSync(join(bundle, name), join(destination, name), { recursive: true });
        }
      }
      checked(process.execPath, [join(scripts, 'install-project-rules.mjs'), '--client', clientCfg.lockId], cwd);
      installedSkills = readdirSync(destination, { withFileTypes: true })
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    }
    checked('git', ['init', '-q', '--template='], cwd);
    checked('git', ['add', '--all'], cwd);
    checked('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'init'], cwd);
    return { cwd, installedSkills, skippedExternalSkills, routeIntent, selectedSkills, prefix, startHash };
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true });
    throw error;
  }
}

export function clientArgv(argv, model, prompt) {
  if (!Array.isArray(argv) || !argv.length || !argv.every(s=>typeof s==='string') || !argv[0]) throw Error('--argv must be a nonempty JSON string array');
  return [argv[0], ...argv.slice(1).map(s => s === '{prompt}' ? prompt : s === '{model}' ? model : s)];
}
function runLiveClient(clientId, clientCfg, model, prompt, cwd, custom) {
  if (custom) {
    const [exe,...args]=clientArgv(custom, model, prompt);
    return spawnSync(exe, args, { cwd, encoding:'utf8', shell:false, timeout:120_000, maxBuffer:8*1024*1024 });
  }
  if (!clientCfg.cli) throw Error('generic client requires --dry-run or --argv');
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

// A full cycle balances positions. An odd-sized design uses reversed rows in cycle two
// to balance immediate predecessors as well. Two arms alternate AB / BA.
function trialOrder(sources, round) {
  const n = sources.length, shift = (round - 1) % n;
  const order = Array.from({ length: n }, (_, i) =>
    sources[(shift + (i % 2 ? Math.ceil(i / 2) : n - i / 2)) % n]);
  return n % 2 && Math.floor((round - 1) / n) % 2 ? order.reverse() : order;
}

// Only report evidence that the CLI actually returned, not a recommendation,
// installed directory, a claim in the answer, or a request without a response.
// The narrow Codex adapter recognises successful single-file reads of staged
// skills; unsupported logs/reads remain unknown (including implicit loading).
function stagedSkillFiles(cwd,skillsDir,installedSkills) {
  const evidence=new Map();
  for(const name of installedSkills) {
    try {
      const path=join(cwd,skillsDir,name,'SKILL.md');
      if(lstatSync(path).isFile())evidence.set(resolve(path),{name,body:readFileSync(path,'utf8')});
    } catch { /* missing/edited/unavailable skill isn't proof of delivery */ }
  }
  return evidence;
}
export function skillEvidence(client, stdout, cwd, evidence=new Map()) {
  const found=new Map();
  if(client!=='codex'||typeof stdout!=='string')return {full:null,partial:null};
  for(const line of stdout.split('\n')){
    let e;try{e=JSON.parse(line);}catch{continue;}
    if(e?.type!=='item.completed')continue;
    const item=e.item;
    if(item?.type!=='command_execution'||item.exit_code!==0||item.truncated===true)continue;
    const target=shellRead(item.command);
    if(!target||target.numbered)continue;
    const base=typeof item.cwd==='string'?resolve(cwd,item.cwd):cwd;
    const skill=evidence.get(resolve(base,target.path));
    const output=item.aggregated_output??item.output;
    if(!skill||typeof output!=='string'||!output.trim()||!skill.body.trim())continue;
    // Match the exact delivered body or a bounded exact slice. The returned
    // source, not a tool name or line limit, is the evidence.
    const range=target.range;
    const slice=range?skill.body.split(/(?<=\n)/).slice(range.start_line-1,range.end_line).join(''):skill.body;
    if(!slice.trim()||output!==slice)continue;
    const full=slice===skill.body;
    if(full||!found.has(skill.name))found.set(skill.name,full?'full':'partial');
  }
  // Absence from the recognised reads is not evidence that a skill was never
  // loaded by native discovery, a subagent or an unknown command.
  return !found.size?{full:null,partial:null}:{full:[...found].filter(([,v])=>v==='full').map(([k])=>k).sort(),
    partial:[...found].filter(([,v])=>v==='partial').map(([k])=>k).sort()};
}
function combineSkillEvidence(steps) {
  const found=steps.map(s=>s.skillEvidence).filter(e=>e&&e.full!==null);
  if(!found.length)return {full:null,partial:null};
  const full=[...new Set(found.flatMap(e=>e.full))].sort();
  return {full,partial:[...new Set(found.flatMap(e=>e.partial))].filter(name=>!full.includes(name)).sort()};
}
export function checkSkillExpectations(required,avoid,selected,observed) {
  return [...required.map(skill=>({skill,expected:'should-use'})),...avoid.map(skill=>({skill,expected:'should-not-use'}))].map(({skill,expected})=>{
    const want=expected==='should-use';
    const recommended=Array.isArray(selected)?selected.includes(skill):null;
    const full=observed.full?.includes(skill)===true,partial=observed.partial?.includes(skill)===true;
    return {skill,expected,recommended,recommendationExpectation:recommended===null?null:recommended===want,
      triggered:null,triggerExpectation:null,
      delivery:full?'full':partial?'partial':null,loadedExpectation:want?(full?true:null):(full||partial?false:null),applied:null};
  });
}
function sourceRevision(path) {
  if(!path)return null;
  try {
    const top=checked('git',['rev-parse','--show-toplevel'],path).trim();
    if(realpathSync(top)!==realpathSync(path)||checked('git',['status','--porcelain'],path).trim())return null;
    return checked('git',['rev-parse','HEAD'],path).trim();
  } catch{return null;}
}
function hostVersion(clientCfg,custom,dryRun,label) {
  if(!dryRun&&!custom&&clientCfg.cli){
    const res=spawnSync(clientCfg.cli,['--version'],{encoding:'utf8',timeout:5000,maxBuffer:16384});
    const version=res.status===0?res.stdout?.trim().split(/\r?\n/,1)[0]:null;
    if(version&&version.length<=128)return {hostVersion:version,hostVersionSource:'cli-version'};
  }
  return {hostVersion:label??null,hostVersionSource:label?'declared':null};
}

function main() {
  const { values } = parseArgs({
    options: {
      client: { type: 'string', default: 'generic' },
      model: { type: 'string', default: 'default' },
      scenario: { type: 'string', default: 'all' },
      repeat: { type: 'string', default: '1' },
      baseline: { type: 'string' },
      bare: { type: 'boolean' },
      routed: { type: 'boolean' },
      'paired-routed': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'cmd-template': { type: 'string' }, // migration diagnostic; never execute a shell string
      argv: { type:'string' }, 'start-only': {type:'boolean'}, 'forced-intent': {type:'boolean'},
      suite: {type:'string', default:'dev'}, list:{type:'boolean'}, 'expect-turns':{type:'string'}, 'expect-participants':{type:'string'},
      retries:{type:'string',default:'0'}, 'effort-label':{type:'string'}, 'tier-label':{type:'string'},
      'host-version':{type:'string'}, 'cache-state':{type:'string',default:'unknown'}, 'environment-label':{type:'string'},
      'should-use':{type:'string',multiple:true},'should-not-use':{type:'string',multiple:true},
    },
  });

  if (values['cmd-template'] !== undefined) throw Error('--cmd-template was removed: use --argv JSON instead');
  const custom = values.argv === undefined ? null : JSON.parse(values.argv);
  if (values.argv !== undefined) clientArgv(custom,'','');
  if (!['dev','chat','holdout','all'].includes(values.suite)) throw Error('unknown --suite dev|chat|holdout|all');
  const cases={...scenarios,...chatCases};
  const suite=Object.keys(cases).filter(name => values.suite==='all' || (values.suite==='dev'?Object.hasOwn(scenarios,name):
    Object.hasOwn(chatCases,name) && chatCases[name].split===(values.suite==='chat'?'dev':'holdout')));
  const expected={};
  for (const key of ['turns','participants']) {
    const n=values['expect-'+key];
    if(n===undefined) continue;
    if(values.client!=='codex' || !/^[1-9]\d{0,7}$/.test(n)) throw Error('--expect-'+key+' requires a positive count for a Codex invocation');
    expected[key]=Number(n);
  }
  const clientCfg = clientMap[values.client];
  if (!clientCfg) throw new Error(`Unknown --client "${values.client}". Use codex|claude|gemini|generic`);
  if (!/^[1-9]$/.test(values.repeat)) throw new Error('--repeat must be 1..9');
  if (!/^[0-2]$/.test(values.retries)) throw new Error('--retries must be 0..2');
  if (values['dry-run']&&values.retries!=='0')throw new Error('--retries requires a live invocation');
  if (!['unknown','cold','warm'].includes(values['cache-state']))throw new Error('--cache-state must be unknown|cold|warm');
  const required=[...new Set(values['should-use']??[])],avoid=[...new Set(values['should-not-use']??[])];
  if([...required,...avoid].some(name=>!/^[a-z0-9][a-z0-9-]*$/.test(name))||required.some(name=>avoid.includes(name)))throw Error('invalid or contradictory --should-use/--should-not-use');
  if (values['paired-routed'] && (!values.baseline || values.bare || values.routed || values['start-only'])) {
    throw new Error('--paired-routed requires --baseline and cannot be combined with --bare or --routed');
  }
  const chosenScenarios = values.scenario === 'all' ? suite : [values.scenario];
  for (const name of chosenScenarios) {
    if (!Object.hasOwn(cases, name)) throw new Error(`Unknown scenario "${name}"`);
  }

  if (values.list) {
    console.log(JSON.stringify(chosenScenarios.map(name=>({scenario:name,family:cases[name].family??name,split:cases[name].split??'dev',pureChat:Boolean(cases[name].chatPrompt)})), null, 2));
    return;
  }
  const results = [], runId=randomUUID();
  const version=hostVersion(clientCfg,custom,values['dry-run'],values['host-version']);
  const revisions=new Map([[root,sourceRevision(root)],[values.baseline,sourceRevision(values.baseline)]]);
  const finals=[];

  for (let round = 1; round <= Number(values.repeat); round++) {
    for (const name of chosenScenarios) {
      const scenario = cases[name];
      const sources = [{ variant: 'current', source: root }];
      if (values.routed) sources.unshift({ variant: 'routed', source: root });
      if (values['start-only']) sources.unshift({variant:'start-only',source:root});
      if (values.baseline) sources.unshift({ variant: 'baseline', source: values.baseline });
      if (values.bare) sources.unshift({ variant: 'bare', source: null });
      const arms = values['paired-routed'] ? [
        { variant: 'baseline-routed', source: values.baseline }, { variant: 'routed', source: root },
      ] : sources;
      for (const { variant, source } of trialOrder(arms, round)) {
        const trialSeriesId=`${runId}:${name}:${variant}`;
        const taskId=`${trialSeriesId}:${round}`;
        let retryOf=null;
        for(let attempt=1;attempt<=1+Number(values.retries);attempt++){
          const setupStart = performance.now();
          let cwd;
          const row = { client: values.client, dryRun:Boolean(values['dry-run']), model:values['dry-run']?null:values.model, variant, scenario: name, family: scenario.family ?? name, split:scenario.split ?? 'dev', round,
            runId,trialSeriesId,taskId,attemptId:randomUUID(),attempt,retryOf,parentAttemptId:null,expectedTrials:Number(values.repeat),startedAtMs:setupStart,
            effortLabel:values['effort-label']??null,tierLabel:values['tier-label']??null,...version,cacheState:values['cache-state'],
            environmentLabel:values['environment-label']??null,invocationKind:values['dry-run']?'dry-run':custom?'custom':'native-cli',
            observedModel:null,sourceRevision:revisions.get(source)??null,forcedIntent:Boolean(values['forced-intent']),
            invocationAttempted:false,observedReadSkills:null,skillEvidence:{full:null,partial:null},installedSkills:null, selectedSkills:null, tokens:null, usage:null };
          let start=null;
          try {
            const staged = stageWorkspace(clientCfg, scenario, source, variant === 'routed' || variant === 'baseline-routed', tmpdir(),
              { startOnly:variant==='start-only', forcedIntent:values['forced-intent'] });
            cwd=staged.cwd;
            for (const key of ['installedSkills','selectedSkills','routeIntent','skippedExternalSkills','startHash']) row[key]=staged[key];
            row.promptInstruction=staged.prefix?'START.md':null; // available as an argument; not evidence of model attention
            row.setupSeconds=Number(((performance.now()-setupStart)/1000).toFixed(3));
            const base = checked('git', ['rev-parse', 'HEAD'], cwd).trim();
            start = performance.now();
            if (values['dry-run']) {
              row.dryRun = true;
              row.failedBefore = !scenario.verify(cwd);
              if (scenario.counterexample) {
                scenario.counterexample(cwd);
                row.rejectedWrong = !scenario.verify(cwd);
              }
              scenario.goldPatch(cwd);
              mkdirSync(join(cwd, '.agent'), { recursive: true });
              writeFileSync(join(cwd, '.agent', 'map.md'), '- `.` @0000000 — eval bookkeeping\n');
              if (scenario.prompts) {
                row.steps = scenario.prompts.map((_, i) => ({ accepted: verify(cwd, scenario, base, i + 1) }));
              }
              row.passedAfter = row.steps ? row.steps.every(step => step.accepted) : verify(cwd, scenario, base);
              writeFileSync(join(cwd, 'extra.mjs'), 'export {};');
              row.rejectedExtra = !verify(cwd, scenario, base);
              checked('git', ['add', '--', 'extra.mjs'], cwd);
              row.rejectedStaged = !verify(cwd, scenario, base);
              row.accepted = row.failedBefore && row.rejectedWrong !== false && row.passedAfter && row.rejectedExtra && row.rejectedStaged;
            } else {
              row.model = values.model;
              const steps = [];
              const skillFiles=values.client==='codex'?stagedSkillFiles(cwd,clientCfg.skillsDir,staged.installedSkills):new Map();
              // Publish partial step accounting even if a later invocation or verifier throws.
              row.steps=steps;
              for (const prompt of scenario.prompts ?? [scenario.prompt]) {
                const stepStart = performance.now();
                const input = staged.prefix ? staged.prefix+'\n\n'+prompt : prompt;
                row.invocationAttempted=true;
                const step={step:steps.length+1,parentAttemptId:row.attemptId,accounting:null,skillEvidence:{full:null,partial:null}};
                steps.push(step);
                const res = runLiveClient(values.client, clientCfg, values.model, input, cwd, custom);
                Object.assign(step,{exitCode:res.status,error:res.error?.code??res.signal??null,
                  ...readUsage(values.client,res.stdout,Boolean(custom),{...expected,incomplete:res.status!==0||Boolean(res.error||res.signal)}),
                  skillEvidence:skillEvidence(values.client,res.stdout,cwd,skillFiles)});
                if (res.status && !step.error) {
                  const diagnostic = (res.stderr ?? '') + (res.stdout ?? '');
                  step.error = /operation not permitted|permission denied/i.test(diagnostic) ? 'permissions'
                    : /connection|network|dns|failed to connect/i.test(diagnostic) ? 'network'
                    : /unsupported|not supported/i.test(diagnostic) ? 'unsupported' : 'client-failed';
                }
                if (res.status !== 0 || step.error) Object.assign(step,outcome(step.error==='permissions'?'blocked':'unavailable',step.error ?? 'client-exit'));
                else {
                  try { const pass=verify(cwd, scenario, base, step.step); Object.assign(step,outcome(pass?'pass':'fail',pass?null:'artifact-mismatch')); }
                  catch { Object.assign(step,outcome('unavailable','oracle-unavailable')); }
                }
                step.seconds = Number(((performance.now() - stepStart) / 1000).toFixed(3));
                if (!step.accepted) break;
              }
              const failed = steps.find(step => !step.accepted);
              Object.assign(row,outcome(failed?.status ?? 'pass',failed?.reason));
              row.error = failed?.error;
              row.accounting = !scenario.prompts ? steps[0].accounting : null;
              row.usage = !scenario.prompts ? steps[0].usage : null;
              row.tokens = !scenario.prompts ? steps[0].tokens : null;
              if (!scenario.prompts) delete row.steps; // retain the historical single-step projection
              row.skillEvidence=combineSkillEvidence(steps);
            }
            row.seconds = Number(((performance.now() - start) / 1000).toFixed(3));
            if (values['dry-run']) Object.assign(row,outcome(row.accepted?'pass':'fail',row.accepted?null:'oracle-self-test-failed'));
          } catch (e) {
            Object.assign(row,outcome('unavailable',e.code ?? (cwd?'oracle-unavailable':'setup-unavailable')));
          } finally {
            if(Array.isArray(row.steps)&&!row.dryRun)row.skillEvidence=combineSkillEvidence(row.steps);
            row.observedReadSkills=row.skillEvidence.full;
            row.skillExpectations=checkSkillExpectations(required,avoid,
              row.routeIntent?row.selectedSkills:null,row.skillEvidence);
            try{if(cwd)rmSync(cwd,{recursive:true,force:true});}
            catch(e){Object.assign(row,outcome('unavailable',e.code??'cleanup-unavailable'));}
            const end=performance.now();
            row.finishedAtMs=end;row.wallSeconds=(end-setupStart)/1000;
            if(start===null&&row.setupSeconds===undefined)row.setupSeconds=(end-setupStart)/1000;
            if(start!==null&&row.seconds===undefined)row.seconds=(end-start)/1000;
            results.push(row);
          }
          // Explicit bounded fresh retry, not a continuation or a best-of-N report.
          // Permission/setup errors are not fixed by repeatedly launching a client.
          if(row.accepted||row.status!=='fail'||attempt>Number(values.retries)){
            finals.push(row);break;
          }
          retryOf=row.attemptId;
        }
      }
    }
  }

  const allPassed=finals.every(r=>r.accepted===true),allAttemptsPassed=results.every(r=>r.accepted===true);
  console.log(JSON.stringify({ client: values.client, runId, dryRun: Boolean(values['dry-run']), allPassed, allAttemptsPassed, results, summary:summarizeRuns(results) }, null, 2));
  if (!allPassed) process.exitCode = finals.some(r => r.accepted===null) ? 2 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(`evals/run: ${error.message}`);
    process.exitCode = 1;
  }
}
