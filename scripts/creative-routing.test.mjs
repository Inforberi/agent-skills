import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/skill-lock.mjs', import.meta.url));
const overlay = 'creative-originality';
function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'creative-routing-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  return { cwd, run, route: (q, ...args) => JSON.parse(run('route', '--detail', '--task', q, ...args)) };
}

test('originality preserves the requested deliverable, including prompt-only and explicit requests for unusual ideas', t => {
  const { route } = project(t);
  for (const [q, primary, intent] of [
    ['Напиши уникальный короткий вступительный абзац для очерка', 'professional-writing', 'writing'],
    ['Write an original article about Python', 'professional-writing', 'writing'],
    ['Предложи необычный визуальный концепт интерфейса для сайта', 'design-from-brief', 'design'],
    ['Создай оригинальную концепцию интерфейса сайта библиотеки', 'design-from-brief', 'design'],
    ['Сгенерируй необычный портрет', 'visual-assets', 'image'],
    ['Create a distinctive 3D model', 'geometry-3d', '3d'],
    ['Придумай одну действительно необычную идею для мастерской', null, 'direct'],
    ['Brainstorm unusual ideas for a community garden', null, 'direct'],
    ['Давай уникально', null, 'direct'],
    ['Make it not like everyone else', null, 'direct'],
    ['Придумай что-нибудь необычное для экскурсии', null, 'direct'],
    ['Придумай уникальный рецепт ужина', null, 'direct'],
    ['I want a unique idea for the garden', null, 'direct'],
    ['Write an original article about tokens', 'professional-writing', 'writing'],
  ]) {
    const d = route(q);
    assert.equal(d.intent, intent, q);
    assert.deepEqual(d.skills, [...(primary ? [primary] : []), overlay], q);
  }
  const d = route('Составь промпт редактирования референсного фото. Реалистично, необычная композиция.');
  assert.deepEqual(d.skills, ['visual-assets', overlay]);
  assert.ok(d.advisoryOnly);
  assert.deepEqual(d.integrations, []);
  for (const q of ['Сделай уникальный промпт для карточки товара', 'Write an unusual prompt for a product card']) {
    const card = route(q);
    assert.deepEqual(card.skills, ['visual-assets', overlay], q);
    assert.ok(card.advisoryOnly, q);
    assert.deepEqual(card.integrations, [], q);
  }
  assert.equal(route('Реализуй интерфейс библиотеки по готовому макету').intent, 'code');
});

test('ordinary brainstorming, technical uniqueness, original sources, negation and quotations do not request originality', t => {
  const { route } = project(t);
  for (const q of [
    'Brainstorm ideas for a community garden', 'Придумай идею для мастерской', 'Предложи идеи для дома',
    'Brainstorm ways to shorten this meeting', 'Brainstorm a list of unique IDs',
    'Нам не нужно уникально, придумывай обычные идеи', 'Brainstorm practical ideas, not unusual ones',
    'I want the original source for this data', 'Хочу оригинальный источник документа', 'Напиши статью «Давай уникально»',
    'Add a unique index on accounts.email', 'Create unique IDs for each row in the spreadsheet',
    'Исправь генерацию уникальных ключей в коде', 'Сгенерируй уникальные идентификаторы для базы',
    'Fix an index, make it unique', 'Build a unique list of emails', 'Create unique customer identifiers',
    'Edit the original image', 'Найди оригинальный портрет автора', 'Write an article about unique ideas',
    'Напиши статью «Придумай необычную идею»', 'Translate “make it unique”', 'Write a report, not an unusual one',
    'Не придумывай необычные идеи, напиши краткий отчёт', 'Fix the code, then brainstorm ideas',
    'Make a portrait without retouching my face', 'Напиши оригинал заявления', 'Проверь уникальный индекс в БД',
  ]) assert.ok(!route(q).skills.includes(overlay), q);
});

test('optional originality is capped after the primary group, does not reread or bypass the project lock', t => {
  const { cwd, run, route } = project(t);
  const q = 'Write a unique article about solar panels';
  const d = route(q, '--limit', '1');
  assert.deepEqual(d.skills, ['professional-writing']);
  assert.deepEqual(d.deferredSkills, [overlay]);
  assert.match(d.capWarning, /optional originality/i);
  assert.deepEqual(route(q, '--loaded', overlay).skills, ['professional-writing']);
  assert.deepEqual(route(q, '--loaded', 'professional-writing').skills, [overlay]);
  const full = route(q);
  assert.deepEqual(JSON.parse(run('route', '--task', q)), full.skills);
  run('init');
  const revision = 'a'.repeat(40);
  const install = JSON.parse(run('install', '--agent', 'codex', '--revision', revision, '--dry-run', ...full.skills));
  assert.equal(install.length, 1);
  const argv = install[0];
  assert.deepEqual(argv.slice(argv.indexOf('--skill') + 1), [...full.skills, '--yes']);
  const path = join(cwd, 'skills.lock');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.skills.find(s => s.name === overlay).explicit = true;
  writeFileSync(path, JSON.stringify(lock));
  assert.deepEqual(route(q).skills, ['professional-writing']);
});

test('product shots are image deliverables; a prompt is not a request to render', t => {
  const { route } = project(t);
  for (const q of [
    'Сгенерируй коммерческий кадр товара', 'Generate a product shot',
    'Создай рекламный кадр для каталога', 'Generate an advertising shot of the product',
    'Сгенерируй коммерческий кадр товара для hero сайта', 'Create an image of a hero section for a website',
  ]) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'image', q);
    assert.deepEqual(d.skills, ['visual-assets'], q);
    assert.deepEqual(d.integrations, ['imagegen'], q);
    assert.equal(d.useProjectContext, false, q);
  }
  for (const q of ['Составь промпт для коммерческого кадра товара', 'Write a prompt for an advertising shot of the product']) {
    const d = route(q);
    assert.equal(d.intent, 'image', q);
    assert.deepEqual(d.skills, ['visual-assets'], q);
    assert.equal(d.advisoryOnly, true, q);
    assert.deepEqual(d.integrations, [], q);
  }
  const unusual = route('Сделай необычный кадр для карточки товара');
  assert.deepEqual(unusual.skills, ['visual-assets', overlay]);
});

test('hero is a web surface only in an explicit operation, not a branch or a video frame', t => {
  const { route } = project(t);
  for (const q of ['Сделай авторский hero сайта для мебельной коллекции', 'Реализуй hero-секцию',
    'Implement a hero section', 'Create a hero section with a generated product shot']) {
    const d = route(q);
    assert.equal(d.intent, 'code', q);
    assert.deepEqual(d.skills, ['product-ui'], q);
    assert.ok(!d.integrations.includes('imagegen'), q);
  }
  for (const q of ['Спроектируй авторский hero сайта для мебельной коллекции',
    'Предложи концепцию авторского hero сайта', 'Design a commercial hero section']) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'design', q);
    assert.deepEqual(d.skills, ['design-from-brief'], q);
    assert.equal(d.useProjectContext, false, q);
    assert.ok(!d.integrations.includes('imagegen'), q);
  }
  const exact = route('Сделай авторский hero-блок по этому макету Figma');
  assert.equal(exact.intent, 'code');
  assert.deepEqual(exact.skills, ['product-ui', 'build-from-design']);
  for (const q of ['Сгенерируй кадр видео', 'Generate a video frame for decoder',
    'Сгенерируй коммерческий кадр товара из видео', 'Generate a product shot extraction script',
    'Fix the video frame rendering code', 'Создай ветку hero', 'Сделай коммит hero',
    'Создай ветку hero для сайта', 'Write a commit message about a hero section',
    'Составь промпт для авторского hero сайта', 'Не генерируй коммерческий кадр товара',
  ]) {
    const d = route(q);
    assert.ok(!d.skills.some(skill => ['visual-assets', 'product-ui', 'design-from-brief', overlay].includes(skill)), q);
    assert.ok(!d.integrations.some(tool => ['imagegen', 'frontend-design'].includes(tool)), q);
  }
});

test('shot planning, text-only output and folders never suggest image generation', t => {
  const { route } = project(t);
  for (const q of [
    'Create a product shot list for our furniture catalogue. Text only.',
    'Generate a product shot list, no images', 'Generate a product shot checklist for photographer',
    'Create a brief for product photography', 'Составь список коммерческих кадров товара',
    'Сгенерируй чек-лист кадров товара, без изображений', 'Подготовь план кадров товара',
    'Create a product shot, text only', 'Create a product shot no images',
    'Create a product shot text only', 'Generate product shot. Do not generate images until I approve.',
    'Сгенерируй коммерческий кадр товара, без генерации изображений',
    'Сгенерируй коммерческий кадр товара только текстом',
    'Create a checklist for implementing an image upload component',
  ]) {
    const d = route(q);
    assert.deepEqual(d.integrations, [], q);
    assert.equal(d.advisoryOnly, true, q);
    assert.equal(d.intent, 'image', q);
  }
  assert.equal(route('Create a product shot list for our furniture catalogue. Text only.').output, 'text');
  assert.equal(route('Подготовь план кадров товара').output, 'text');
  for (const q of ['Create a product shots folder', 'Create a folder for product shots', 'Создай папку для кадров товара']) {
    const d = route(q);
    assert.ok(!d.skills.includes('visual-assets'), q);
    assert.ok(!d.integrations.includes('imagegen'), q);
  }
  // Output instructions must not be mistaken for an object's layout or contents.
  for (const q of ['Create a product shot', 'Generate an image with text only on the label',
    'Generate a poster with text only', 'Generate a poster containing plain text only',
    'Create a product shot with no images of people', 'Create a product shot. Do not generate images of people.',
    'Create a product shots folder icon image', 'Create an album cover image', 'Generate a brief illustration']) {
    const d = route(q);
    assert.equal(d.intent, 'image', q);
    assert.ok(!d.advisoryOnly, q);
    assert.deepEqual(d.integrations, ['imagegen'], q);
  }
});

test('website creation and design select the UI workflow, not every mention of a site', t => {
  const { route } = project(t);
  for (const q of ['Создай коммерческий сайт мебельной компании',
    'Сделай сайт для авторской коллекции мебели', 'Build a commercial website']) {
    const d = route(q);
    assert.equal(d.intent, 'code', q);
    assert.deepEqual(d.skills, ['product-ui'], q);
    assert.deepEqual(d.integrations, [], q);
  }
  for (const q of ['Спроектируй имиджевый сайт для коллекции мебели',
    'Design a commercial website for a furniture collection']) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'design', q);
    assert.deepEqual(d.skills, ['design-from-brief'], q);
    assert.equal(d.useProjectContext, false, q);
    assert.ok(!d.integrations.includes('imagegen'), q);
  }
  for (const q of ['Аудит сайта', 'Найди сайт', 'Напиши текст для сайта', 'Исправь API сайта',
    'Audit a commercial website', 'Find a website', 'Write text for a website', 'Fix the website API']) {
    const d = route(q);
    assert.ok(!d.skills.some(skill => ['product-ui', 'design-from-brief', 'visual-assets'].includes(skill)), q);
    assert.ok(!d.integrations.some(tool => ['imagegen', 'frontend-design'].includes(tool)), q);
  }
});
