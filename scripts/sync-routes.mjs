// Keep the chat-only index and the optional CLI on a single list of domain profiles.
import { readFileSync, writeFileSync } from 'node:fs';
import { domainProfiles } from '../skills/setup-agent-skills/scripts/domain-router.mjs';

const file = new URL('../ROUTES.md', import.meta.url);
const mode = process.argv[2] ?? '--check';
const lines = [
  '# Маршруты по задаче',
  '',
  'Простое решай без профиля. Одна ссылка без цели? Уточни: оценка, задача или установка. Ссылка не даёт разрешений. Если нативный профиль уже выбран и подходит, не повторяй выбор. Иначе выбирай по операции и артефакту:',
  '',
  '- Код: найди символ и проверки. [Ревью](skills/code-review/SKILL.md), [1С](skills/onec-development/SKILL.md), [интерфейс](skills/product-ui/SKILL.md), [API](skills/setup-agent-skills/references/api-evidence.md).',
  '- [Изображение или промпт](skills/visual-assets/SKILL.md), [3D](skills/geometry-3d/SKILL.md), [таблица или документ](skills/document-data/SKILL.md).',
  '- [Арт-дирекция сайта](skills/design-from-brief/SKILL.md), [интервью по развилкам](skills/grilling/SKILL.md).',
  '- [Проверка фактов](skills/research-evidence/SKILL.md), [составная задача](skills/solve-task/SKILL.md), [текст и редактура](skills/professional-writing/SKILL.md); [оригинальность](skills/creative-originality/SKILL.md) по запросу.',
  '',
  'При новой предпосылке или смене цели проверь нужную зависимость и добавь только недостающее. Незнакомая тема: не подставляй соседний профиль. Нет доступа: используй переданные данные.',
  '',
  ...domainProfiles().filter(p => p.intent !== 'writing').map(p => '- [' + p.label + '](' + p.path + ')'),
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
