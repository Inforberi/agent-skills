import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { domainProfiles } from '../skills/setup-agent-skills/scripts/domain-router.mjs';

const root = new URL('../', import.meta.url);
const cli = fileURLToPath(new URL('skills/setup-agent-skills/scripts/skill-lock.mjs', root));
const repo = 'https://github.com/Inforberi/agent-skills';
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'domain-route-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, 'route', ...args], { cwd }));
  const route = (q, ...args) => run('--task', q, '--detail', ...args);
  return { cwd, run, route };
}
test('the portable index and CLI map to the same distinct existing bundled references', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('scripts/sync-routes.mjs', root)), '--check']);
  const rows = domainProfiles();
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  for (const r of rows) {
    assert.match(r.path, /^skills\/[\w-]+\/references\/[\w-]+\.md$/);
    assert.ok(readFileSync(new URL(r.path, root), 'utf8').trim());
  }
});
test('link/vague request asks for the missing result, explicit intent does not', t => {
  const { cwd, route, run } = fixture(t);
  for (const q of [repo, '[' + repo + '](' + repo + ')', '[production code](' + repo + ')', 'Изучи ' + repo, 'изучи', 'Please look at ' + repo, 'Ознакомься с репозиторием ' + repo]) {
    const d = route(q, 'lang:go');
    assert.equal(d.needsClarification, true, q);
    assert.ok(d.clarificationQuestion.length);
    assert.equal(d.useProjectContext, false);
    assert.deepEqual(d.skills, []);
    assert.deepEqual(d.profileRefs, []);
  }
  for (const q of ['review this repo: ' + repo, 'Сделай ревью ' + repo, 'Изучи ' + repo + ' и скажи, как устроена проверка кода']) {
    const d = route(q, 'lang:go', 'framework:nextjs');
    assert.equal(d.needsClarification, false);
    assert.deepEqual(d.skills, ['code-review']);
    assert.equal(d.useProjectContext, false);
  }
  for (const q of ['Install ' + repo, 'Установи этот набор для проекта ' + repo, 'Подключи Agent Skills к проекту ' + repo, 'Подключи Agent Skills по инструкции из ' + repo]) {
    assert.deepEqual(route(q, 'lang:go').skills, ['setup-agent-skills']);
  }
  assert.notEqual(route('Подключи оплату к API ' + repo).intent, 'setup');
  assert.deepEqual(run('--task', 'Install ' + repo), ['setup-agent-skills']);
  assert.deepEqual(route('Изучи ' + repo, '--intent', 'direct').needsClarification, false);
  assert.deepEqual(readdirSync(cwd), []);
});
test('one relevant reference for the current deliverable; no unrelated stack, model or tool', t => {
  const { cwd, route } = fixture(t);
  const rows = [
    ['Нужна ли туристическая виза на пересадке? Без сети, только из приложенных правил.', 'travel-local'],
    ['Find the museum opening hours', 'travel-local'],
    ['Сравни цены двух предложений с доставкой', 'find-compare'],
    ['Find an offer that is in stock today', 'find-compare'],
    ['Проверь действующую норму для договора', 'legal'],
    ['Нужна ли лицензия на 1С в этом филиале? Проверь правила по первоисточникам', 'legal'],
    ['Check the current law on this contract', 'legal'],
    ['Research these drug interactions', 'health'],
    ['Сверь инструкцию вымышленного медицинского прибора', 'health'],
    ['Compare mortgage rates and fees', 'finance'],
    ['Оцени качество научного исследования', 'science'],
    ['Review this scientific study', 'science'],
    ['У меня болит грудь, что делать?', 'health'],
    ['Write an article on how to edit images', 'article'],
    ['Напиши научную статью по представленным данным', 'academic'],
    ['Составь короткий отчёт о работе команды', 'report'],
    ['Draft a professional email about React components', 'business'],
    ['Подготовь инструкцию по PostgreSQL', 'technical'],
    ['Перепиши этот текст', 'editing'],
    ['Сравни банковский тариф для переводов', 'finance'],
    ['Подготовь план урока для школьников', 'writing-learning'],
    ['Draft a lesson plan for beginners', 'writing-learning'],
    ['Рассчитай точку безубыточности при двух вариантах выручки', 'calculation-decision'],
    ['Prove that the two expressions are equal', 'calculation-decision'],
    [repo + ' Найди цены, затем напиши программу обучения', 'find-compare'],
    ['Find the visa rules; then compare mortgage rates', 'travel-local'],
  ];
  for (const [q, id] of rows) {
    const d = route(q, 'lang:go', 'framework:nextjs', '--changed-key', 'concern:ui');
    const p = domainProfiles().find(x => x.id === id);
    assert.equal(d.intent, p.intent, q);
    assert.deepEqual(d.skills, [p.owner], q);
    assert.deepEqual(d.profileRefs, [p.path], q);
    assert.equal(d.useProjectContext, false, q);
    assert.deepEqual(d.integrations, [], q);
    assert.equal(d.needsClarification, false, q);
  }
  assert.deepEqual(readdirSync(cwd), []);
});
test('topics and subsequent actions do not override software, artifacts or direct answers', t => {
  const { route } = fixture(t);
  for (const [q, intent] of [
    ['Build a travel booking API', 'code'], ['Check a medical app for crashes', 'code'],
    ['Проверь маршрут API для банковского перевода', 'code'], ['Исправь баг оплаты в банковском API', 'code'],
    ['Проверь визуализацию 3D-модели', '3d'], ['Write an image prompt for a museum poster', 'image'],
    ['Draft a report about legal issues as a PDF', 'document'], ['Подготовь отчёт из CSV', 'document'],
    ['[Review the travel app](' + repo + ') Translate «Find the cheapest hotel» into Russian', 'direct'], ['Что такое 1С?', 'direct'],
    ['Подбери цвет иконки', 'direct'], ['Сколько будет 2 + 2?', 'direct'],
    ['Поменяй фото, затем сделай ревью репозитория ' + repo, 'image'],
  ]) {
    const d = route(q);
    assert.equal(d.intent, intent, q);
    assert.deepEqual(d.profileRefs, [], q);
    if (q.includes('image prompt')) assert.equal(d.advisoryOnly, true);
  }
  const bsl = route('Исправь запрос 1С в модуле проведения документа', 'lang:go', 'framework:nextjs');
  assert.deepEqual(bsl.skills, ['onec-development']);
  // The explicitly affected query gets one targeted reference; no posting/BSL/
  // unrelated stack guide just because its containing module is posting.
  assert.deepEqual(bsl.profileRefs, ['skills/onec-development/references/queries.md']);
  assert.ok(route('Fix the bug in the handler', 'lang:bsl').skills.includes('onec-development'));
});
test('subject references respect lock provenance, approval and already read material', t => {
  const { cwd, route } = fixture(t);
  const q = 'Проверь договор по первоисточникам';
  const p = domainProfiles().find(p => p.id === 'legal');
  const current = route(q, '--loaded', p.owner);
  assert.deepEqual(current.skills, []); assert.deepEqual(current.profileRefs, [p.path]);
  assert.deepEqual(route(q, '--loaded', p.owner, '--loaded', p.path).profileRefs, []);
  const lock = JSON.parse(readFileSync(new URL('skills/setup-agent-skills/assets/skills.lock',root)));
  const owner = lock.skills.find(s => s.name === p.owner);
  owner.explicit = true;
  writeFileSync(join(cwd, 'skills.lock'), JSON.stringify(lock));
  assert.deepEqual(route(q, '--loaded', p.owner).profileRefs, []);
  delete owner.explicit; owner.source = 'https://github.com/example/profiles'; owner.revision = '1'.repeat(40);
  writeFileSync(join(cwd, 'skills.lock'), JSON.stringify(lock));
  assert.deepEqual(route(q).profileRefs, []);
});

test('UI copy is independent of writing and ambient stacks; named UI source retains code context', t => {
  const { route } = fixture(t);
  for (const q of ['Напиши текст для кнопки', 'Write button labels', 'Rewrite UI copy', 'Отредактируй текст в интерфейсе']) {
    const d = route(q, 'lang:go', 'framework:nextjs');
    assert.equal(d.intent, 'ui-copy', q);
    assert.deepEqual(d.skills, ['product-ui'], q);
    assert.deepEqual(d.profileRefs, ['skills/product-ui/references/ui-copy.md'], q);
    assert.equal(d.useProjectContext, false);
  }
  const d = route('Edit button labels in src/Panel.tsx', 'framework:nextjs');
  assert.equal(d.intent, 'code');
  assert.ok(d.skills.includes('product-ui') && !d.skills.includes('professional-writing'));
  assert.deepEqual(d.profileRefs, ['skills/product-ui/references/ui-copy.md']);
  assert.equal(route('Напиши статью про UI copy').intent, 'writing');
  assert.equal(route('Исправь баг в обработчике отчёта').intent, 'code');
  assert.equal(route('Сгенерируй изображение для статьи').intent, 'image');
  assert.equal(route('Напиши статью, затем создай иллюстрацию').intent, 'writing');
});
test('writing and science references do not bypass the approved lock or reread source', t => {
  const { route } = fixture(t);
  const a = route('Write an article', '--loaded', 'professional-writing');
  assert.deepEqual(a.skills, []);
  assert.deepEqual(a.profileRefs, ['skills/professional-writing/references/article.md']);
  assert.deepEqual(route('Write an article', '--loaded', 'professional-writing', '--loaded', a.profileRefs[0]).profileRefs, []);
  assert.deepEqual(route('Review this scientific study', '--loaded', 'research-evidence').profileRefs, ['skills/research-evidence/references/science.md']);
});

test('only explicit interface motion or interaction polish gets the bundled reference', t => {
  const { cwd, route } = fixture(t);
  const motion = 'skills/product-ui/references/motion.md';
  for (const q of [
    'Добавь плавную анимацию открытия модального окна', 'Добавь анимацию кнопки',
    'Улучши микровзаимодействия в существующем интерфейсе', 'Проверь UX полировку сайта',
    'Polish existing UI animations', 'Make dropdown transition interruptible',
    'Исправь анимацию в CSS', 'Improve CSS transitions', 'Audit motion on the checkout page',
  ]) {
    const d = route(q);
    assert.equal(d.intent, 'code', q);
    assert.deepEqual(d.skills, ['product-ui'], q);
    assert.deepEqual(d.profileRefs, [motion], q);
    assert.deepEqual(d.integrations, [], q);
    assert.deepEqual(d.suggestedFinds, [], q);
  }
  for (const q of [
    'Создай экран настроек', 'Create a UI without animations', 'Не добавляй анимацию кнопки',
    'Fix backend logs mentioning button animation', 'Fix the CSS animation parser',
    'Build an animation app', 'Create an animation website',
    'Animate the button in the video', 'Сгенерируй анимацию персонажа для сайта',
    'Create a mockup in Figma', 'Write an article about modal transitions',
    'Напиши текст кнопок для настройки анимации', 'Translate “add UI motion”',
    'Исправь обработчик API, затем добавь анимацию кнопки',
  ]) {
    const d = route(q);
    assert.ok(!d.profileRefs.includes(motion), q);
    assert.ok(!d.integrations.includes('improve-animations'), q);
  }
  assert.deepEqual(readdirSync(cwd), []);
});
test('motion respects explicit intent, owner selection, loaded references and required companions', t => {
  const { route } = fixture(t);
  const q = 'Добавь анимацию кнопки', motion = 'skills/product-ui/references/motion.md';
  assert.deepEqual(route(q, '--intent', 'direct').profileRefs, []);
  const loaded = route(q, '--loaded', 'product-ui');
  assert.deepEqual(loaded.skills, []);
  assert.deepEqual(loaded.profileRefs, [motion]);
  assert.deepEqual(route(q, '--loaded', 'product-ui', '--loaded', motion).profileRefs, []);
  const deferred = route(q, '--changed-key', 'framework:nextjs', '--limit', '1');
  assert.ok(deferred.deferredSkills.includes('product-ui'));
  assert.deepEqual(deferred.profileRefs, []);
  const design = route(q + ' по макету Figma');
  assert.deepEqual(design.skills, ['product-ui', 'build-from-design']);
  assert.deepEqual(design.profileRefs, [motion]);
});
