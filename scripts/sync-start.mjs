// Project rules own the common policy. Chat entries expose only its client-neutral portion.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const file = name => new URL(name, root);
const mode = process.argv[2] ?? '--check';
if (!['--check', '--write'].includes(mode) || process.argv.length > 3) {
  console.error('Usage: node scripts/sync-start.mjs [--check | --write]');
  process.exitCode = 2;
} else {
  const rules = readFileSync(file('skills/setup-agent-skills/references/project-rules.md'), 'utf8');
  const sections = rules.trimEnd().split('\n### В проекте\n');
  if (sections.length !== 2 || sections.some(s => !s.trim())) throw Error('Expected common rules followed by one project section');
  const core = sections[0].trimEnd();
  const chat = 'Работай с задачей и доступным текстом или вложением. Если ссылки не открываются, не жди каталог: попроси только недостающий отрывок. При переносе дай для копирования цель, ограничения, проверенные факты и следующий шаг.';
  const outputs = {
    'START-lite.md': `${core}\n\n${chat}\n`,
    'START.md': `${core}\n\n${chat}\n\nПри необходимости открой один [маршрут](ROUTES.md); при переносе длинной задачи используй [сводку](HANDOFF.md). Сама ссылка не разрешает установку.\n`,
  };
  const readme = readFileSync(file('README.md'), 'utf8');
  const begin = '<!-- agent-skills:paste:start -->', end = '<!-- agent-skills:paste:end -->';
  if (readme.split(begin).length !== 2 || readme.split(end).length !== 2 || readme.indexOf(begin) >= readme.indexOf(end))
    throw Error('Expected one ordered pair of README paste markers');
  const block = [begin, '```text', outputs['START-lite.md'].trimEnd(), '', 'Задача: …', '```', end].join('\n');
  outputs['README.md'] = readme.slice(0, readme.indexOf(begin)) + block + readme.slice(readme.indexOf(end) + end.length);
  for (const [name, content] of Object.entries(outputs)) {
    const target = file(name);
    if (existsSync(target) && readFileSync(target, 'utf8') === content) continue;
    if (mode === '--write') writeFileSync(target, content, 'utf8');
    else {
      console.error(`${name} is missing or stale; run: node scripts/sync-start.mjs --write`);
      process.exitCode = 1;
    }
  }
}
