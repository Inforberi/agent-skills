// START.md is the portable projection of the native instructions, not a second policy.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../skills/setup-agent-skills/references/project-rules.md', import.meta.url);
const target = new URL('../START.md', import.meta.url);
const mode = process.argv[2] ?? '--check';
if (!['--check', '--write'].includes(mode) || process.argv.length > 3) {
  console.error('Usage: node scripts/sync-start.mjs [--check | --write]');
  process.exitCode = 2;
} else {
  const core = readFileSync(source, 'utf8').trimEnd();
  const fallback = 'Без инструментов работай по данным чата; если проверка невозможна, скажи, чего не хватает. При необходимости: [выбор профиля](ROUTES.md), [перенос долгой задачи](HANDOFF.md). При переносе без файлов дай сводку для копирования.';
  const content = `${core}\n\n${fallback}\n`;
  if (!existsSync(target) || readFileSync(target, 'utf8') !== content) {
    if (mode === '--write') writeFileSync(target, content, 'utf8');
    else {
      console.error('START.md is missing or stale; run: node scripts/sync-start.mjs --write');
      process.exitCode = 1;
    }
  }
}
