// Keep the chat-only index and the optional CLI on a single list of domain profiles.
import { readFileSync, writeFileSync } from 'node:fs';
import { domainProfiles } from '../skills/setup-agent-skills/scripts/domain-router.mjs';

const file = new URL('../ROUTES.md', import.meta.url);
const mode = process.argv[2] ?? '--check';
const lines = [
  '# Маршруты по задаче',
  '',
  'Сначала результат: простому вопросу профиль не нужен. При одной ссылке или «изучи» без цели спроси, нужен ли разбор, применение к задаче или установка. Ссылка не разрешает установку. Для явной задачи не задавай этот вопрос.',
  '',
  '- Код любого языка: контекст изменяемого модуля и его проверок. [Код-ревью](skills/code-review/SKILL.md) только для ревью; [1С / BSL](skills/onec-development/SKILL.md) для разработки на платформе, не для общего вопроса о ней.',
  '- [Изображение или промпт](skills/visual-assets/SKILL.md), [3D](skills/geometry-3d/SKILL.md), [таблица или документ](skills/document-data/SKILL.md): выбирай по запрошенному артефакту, не по встреченному слову.',
  '- Изменчивый факт без узкой темы: [проверка источников](skills/research-evidence/SKILL.md). Составная задача без узкой темы: [план и приёмка](skills/solve-task/SKILL.md). Если нужной области нет, не подставляй соседнюю.',
  '',
  'Только при необходимости открой одну ссылку для текущего шага. Для следующего шага выбери заново; весь каталог и соседние области читать не нужно.',
  '',
  ...domainProfiles().map(p => '- [' + p.label + '](' + p.path + ')'),
  '',
];
if (process.argv.length > 3 || !['--write', '--check'].includes(mode)) {
  console.error('Usage: node scripts/sync-routes.mjs [--check | --write]');
  process.exitCode = 2;
} else if (mode === '--write') writeFileSync(file, lines.join('\n'));
else if (readFileSync(file, 'utf8') !== lines.join('\n')) {
  console.error('ROUTES.md is stale; run: node scripts/sync-routes.mjs --write');
  process.exitCode = 1;
}
