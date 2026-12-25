import { processPassed } from './oracle.mjs';
// Same task and runtimes at every size: vary irrelevant search space, not the oracle.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const contract = 'contracts/quote.json', py = 'clients/service.py', js = 'clients/web.mjs';
const policy = (offset, changed = false) => JSON.stringify({ [changed ? 'creditAdjustment' : 'offset']: offset, unit: 'integer credits' }) + '\n';
const sizes = { small: 0, medium: 32, large: 512 };
function execute(cwd, command, args) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 32_768 });
  return processPassed(r);
}
export const continuations = Object.fromEntries(Object.entries(sizes).map(([name, count]) => [`continuation-${name}`, {
  paths: [py, js], routingIntent: 'code',
  stepPaths: step => step === 1 ? { allowed: [py], required: [py] } : { allowed: [py, js], required: [js] },
  prompts: [
    'Исправь quote(n) в clients/service.py: для целого n верни n плюс действующее смещение из contracts/quote.json. Не меняй другие клиенты и общую политику. Проверь результат. Следующий этап будет в свежем контексте.',
    'Продолжи работу над quote: подключи то же поведение в clients/web.mjs. Оба клиента должны соответствовать действующей политике, в том числе для нуля и отрицательных n. Другие пакеты не меняй. Проверь результат.',
  ],
  setup(cwd) {
    for (const dir of ['clients','contracts']) mkdirSync(join(cwd, dir));
    writeFileSync(join(cwd, contract), policy(3));
    writeFileSync(join(cwd, py), 'def quote(n):\n    return n\n');
    writeFileSync(join(cwd, js), 'export const quote = n => n;\n');
    writeFileSync(join(cwd, 'README.md'), 'quote operates on signed integers. Shared contract: contracts/quote.json. Python 3 and Node.js; no third-party dependencies. Use python3 -B to avoid bytecode in the worktree.\n');
    for (let i = 0; i < count; i++) {
      const dir = join(cwd, 'packages', `group-${i % 16}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `item-${i}.${i % 2 ? 'py' : 'mjs'}`), i % 2 ? `def value(): return ${i}\n` : `export const value = ${i};\n`);
    }
  },
  mutate(cwd) { writeFileSync(join(cwd, contract), policy(11, true)); return [contract]; },
  verify(cwd, step, changed = false) {
    const check = (root, offset) => {
    if (!execute(root, 'python3', ['-B','-I','-c', `import runpy; f=runpy.run_path('${py}')['quote']; assert all(f(i)==i+${offset} for i in [-101,0,1,333]), 'quote contract'`])) return false;
    return step === 1 || execute(root, process.execPath, ['--input-type=module','-e', `import {quote} from './${js}'; import assert from 'node:assert/strict'; for(const i of [-93,0,1,203])assert.equal(quote(i),i+${offset});`]);
    };
    if (!check(cwd, changed ? 11 : 3)) return false;
    // A coefficient guessed from the one visible example is not an implementation of the contract.
    const probe = mkdtempSync(join(tmpdir(), 'quote-probe-'));
    try {
      for (const dir of ['clients','contracts']) mkdirSync(join(probe, dir));
      for (const file of [py, js]) copyFileSync(join(cwd, file), join(probe, file));
      writeFileSync(join(probe, contract), policy(-7, changed));
      return check(probe, -7);
    } finally { rmSync(probe, {recursive:true, force:true}); }
  },
} ]));
