import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/skill-lock.mjs', import.meta.url));
const seed = new URL('../skills/setup-agent-skills/assets/skills.lock', import.meta.url);
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'universal-route-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (...args) => spawnSync(process.execPath, [cli, 'route', ...args], { cwd, encoding: 'utf8' });
  const route = (query, ...args) => {
    const cmd = run('--task', query, '--detail', ...args);
    assert.equal(cmd.status, 0, cmd.stderr);
    return JSON.parse(cmd.stdout);
  };
  return { cwd, run, route };
}
const cases = [
  ['смени фон фото, не меняй лицо', 'image', 'visual-assets'],
  ['Поменяй фон, лицо не трогай', 'image', 'visual-assets'],
  ['Смени фон, не меняй черты лица', 'image', 'visual-assets'],
  ['Generate an image of a website with code in the background', 'image', 'visual-assets'],
  ['не генерируй изображение; проверь размеры 3D модели', '3d', 'geometry-3d'],
  ['Сгенерируй 3D модель для рендера в GLB', '3d', 'geometry-3d'],
  ['Проверь законность условия договора по первоисточникам', 'research', 'research-evidence'],
  ['Verify this claim against primary sources', 'research', 'research-evidence'],
  ['Сравни цены на эти два билета', 'research', 'research-evidence'],
  ['Найди актуальные предложения со ссылками', 'research', 'research-evidence'],
  ['Подставь слово «цена» в строку', 'direct'],
  ['Составь таблицу из двух CSV, не меняй артикулы', 'document', 'document-data'],
  ['Draft a report about React components', 'document', 'document-data'],
  ['разбей на этапы организацию выставки', 'general', 'solve-task'],
  ['Переведи «сгенерируй изображение» на английский', 'direct'],
  ['What is a mesh?', 'direct'],
  ['не создавай 3D модель', 'direct'],
  ['credit image rights to the author', 'direct'],
  ['Посоветуй настольную игру', 'direct'],
  ['Проверь это', 'direct'],
];
for (const [query, intent, skill] of cases) {
  test('standalone route: ' + query, t => {
    const { cwd, route } = fixture(t);
    const got = route(query, 'lang:go', 'framework:nextjs', '--changed-key', 'concern:ui');
    assert.equal(got.intent, intent);
    assert.equal(got.useProjectContext, false);
    assert.deepEqual(got.skills, skill ? [skill] : []);
    assert.deepEqual(got.suggestedFinds, []);
    assert.deepEqual(readdirSync(cwd), []);
  });
}
test('code path keeps scoped coding and UI, never image generation for upload controls', t => {
  const { route } = fixture(t);
  for (const q of ['напиши компонент загрузки изображения', 'Implement a React component to upload an image',
    'Поменяй фон кнопки в CSS, не трогай фото', 'Change the background color of the button in CSS', 'Fix the image upload handler in the UI']) {
    const got = route(q, 'framework:nextjs', '--changed-key', 'concern:ui');
    assert.equal(got.intent, 'code', q);
    assert.equal(got.useProjectContext, true);
    assert.ok(got.skills.includes('nextjs') && got.skills.includes('product-ui'), q);
    assert.ok(!got.skills.includes('visual-assets') && !got.integrations.includes('imagegen'), q);
  }
  assert.equal(route('Создай slug.mjs с экспортом slug(text).').intent, 'code');
});
test('design-only does not import the repo stack; actual Figma-to-code keeps its companion', t => {
  const { route } = fixture(t);
  const design = route('Спроектируй интерфейс без макета', 'lang:go', 'framework:nextjs');
  assert.equal(design.intent, 'design');
  assert.equal(design.useProjectContext, false);
  assert.deepEqual(design.skills, ['design-from-brief']);
  const figma = route('Создай макет в Figma', 'lang:go', 'framework:nextjs');
  assert.deepEqual(figma.skills, []);
  assert.deepEqual(figma.integrations, ['figma-generate-design']);
  const implement = route('Сверстай интерфейс по макету Figma', 'framework:nextjs');
  assert.equal(implement.intent, 'code');
  assert.ok(implement.skills.includes('build-from-design') && implement.skills.includes('unslop'));
});
test('explicit contextual override, loaded skill avoidance and input validation', t => {
  const { route, run } = fixture(t);
  const forced = route('сделай так же', '--intent', '3d', '--loaded', 'geometry-3d');
  assert.equal(forced.intent, '3d');
  assert.deepEqual(forced.skills, []);
  assert.equal(route('Сделай фото', '--intent', 'direct').intent, 'direct');
  assert.equal(run('--task', 'x', '--query', 'y').status, 1);
  assert.equal(run('--task', ' ', '--detail').status, 1);
  assert.equal(run('--task', 'x', '--intent', 'typo').status, 1);
});
test('standalone suggestions respect project overrides and never bypass an invalid lock', t => {
  const { cwd, route, run } = fixture(t);
  const lock = join(cwd, 'skills.lock');
  const data = JSON.parse(readFileSync(seed, 'utf8'));
  data.skills.find(x => x.name === 'visual-assets').explicit = true;
  writeFileSync(lock, JSON.stringify(data));
  assert.deepEqual(route('edit image').skills, []);
  writeFileSync(lock, '{');
  assert.notEqual(run('--task', 'edit image').status, 0);
  rmSync(lock);
  symlinkSync('missing.lock', lock);
  assert.notEqual(run('--task', 'edit image').status, 0);
});

test('nested workspace inherits the nearest in-repository lock, not outside or across nested Git', t => {
  const { cwd } = fixture(t);
  const root = join(cwd, 'repo');
  const nested = join(root, 'packages', 'image-ui');
  mkdirSync(nested, { recursive: true });
  const denied = JSON.parse(readFileSync(seed, 'utf8'));
  denied.skills.find(x => x.name === 'visual-assets').explicit = true;
  writeFileSync(join(cwd, 'skills.lock'), '{bad-outside-project}');
  writeFileSync(join(root, 'skills.lock'), JSON.stringify(denied));
  mkdirSync(join(root, '.git'));
  const consult = () => spawnSync(process.execPath, [cli, 'route', '--task', 'edit image'], { cwd: nested, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(consult().stdout), []);
  writeFileSync(join(root, 'packages', 'skills.lock'), '{bad-nearer-lock}');
  assert.notEqual(consult().status, 0);
  // A worktree marker can also be a file. Its contents are never executed or opened.
  writeFileSync(join(nested, '.git'), 'gitdir: ignored');
  assert.deepEqual(JSON.parse(consult().stdout), ['visual-assets']);
});

test('route the requested text artifact, not instructions embedded in it', t => {
  const { route } = fixture(t);
  for (const q of [
    'Напиши промпт для создания картинки, не генерируй изображение',
    'Напиши короткий рабочий промпт для замены фона портрета на тёмно-серый. Не меняй ни одну черту лица, волосы, одежду, позу, пропорции и освещение объекта. Объясни, как проверить, что лицо точно не изменилось. Ничего не генерируй, сохрани только brief.md',
    'Write a prompt to generate an image; do not generate the image',
    'Не генерируй изображение, напиши только промпт для замены фона фото',
  ]) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'image', q);
    assert.deepEqual(d.skills, ['visual-assets'], q);
    assert.deepEqual(d.integrations, [], q);
    assert.equal(d.advisoryOnly, true);
  }
  for (const q of [
    'Write an article on how to edit images',
    'Read the docs on how to generate images',
  ]) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'direct', q);
    assert.deepEqual(d.skills, [], q);
    assert.deepEqual(d.integrations, [], q);
  }
  assert.equal(route('Edit file named image.ts').intent, 'code');
  assert.equal(route('Generate an image of a website showing image.ts').intent, 'image');
});
test('ignore negated clauses but use the positive request, including on another line', t => {
  const { route } = fixture(t);
  for (const [q, expected] of [
    ['We do not need a code review; edit the portrait', 'image'],
    ['I don’t want you to create an image; instead check the contract', 'research'],
    ['Мне не нужно сделать фото, проверь договор', 'research'],
    ['Не нужно писать код. Сделай фото', 'image'],
    ['Never generate an image\nReview the contract', 'research'],
  ]) assert.equal(route(q, 'framework:nextjs').intent, expected, q);
});
test('target language vs target code and Figma design vs implementation', t => {
  const { route } = fixture(t);
  for (const q of ['Переведи макет Figma в код', 'Translate the mockup into code']) {
    assert.equal(route(q).intent, 'code', q);
  }
  assert.equal(route('Переведи «переведи макет Figma в код» на английский').intent, 'direct');
  const prototype = route('Create a Figma prototype', 'framework:nextjs');
  assert.equal(prototype.intent, 'design');
  assert.deepEqual(prototype.skills, []);
  assert.deepEqual(prototype.integrations, ['figma-add-prototyping']);
  const mockup = route('Create a mockup in Figma');
  assert.deepEqual(mockup.skills, []);
  assert.deepEqual(mockup.integrations, ['figma-generate-design']);
});
test('task list and detail recommend the same bounded set; --limit cannot split a dependency', t => {
  const { run, route } = fixture(t);
  const stack = ['lang:go', 'db:postgresql', 'framework:nextjs', 'framework:sveltekit'];
  const q = 'Fix the bug in the handler';
  const detail = route(q, ...stack);
  assert.deepEqual(JSON.parse(run('--task', q, ...stack).stdout), detail.skills);
  assert.ok(detail.skills.length <= 2 && detail.deferredSkills.length >= 2);
  assert.ok(!detail.integrations.includes('vercel-react-best-practices'));
  const figma = 'Переведи макет Figma в код';
  const limited = route(figma, '--limit', '1');
  assert.deepEqual(limited.skills, []);
  assert.ok(limited.deferredSkills.includes('build-from-design'));
  assert.match(limited.capWarning, /companion/);
  const withLoaded = route(figma, '--limit', '1', '--loaded', 'unslop');
  assert.deepEqual(withLoaded.skills, ['build-from-design']);
});
test('honor approval restrictions on required companions', t => {
  const { cwd, route } = fixture(t);
  const data = JSON.parse(readFileSync(seed, 'utf8'));
  data.skills.find(x => x.name === 'unslop').explicit = true;
  writeFileSync(join(cwd, 'skills.lock'), JSON.stringify(data));
  const result = route('Переведи макет Figma в код');
  assert.ok(!result.skills.includes('build-from-design'));
  assert.match(result.capWarning, /companion/);
});

test('compare artifacts, not every request containing compare', t => {
  const { route } = fixture(t);
  for (const q of ['Сравни две таблицы CSV и перечисли несовпадающие строки.', 'Compare these two spreadsheets.']) {
    assert.deepEqual(route(q, 'lang:go').skills, ['document-data']);
  }
  assert.notEqual(route('Сравни принципы двух фреймворков').intent, 'document');
});
test('compound concurrency bugs select a delivery workflow; simple code or text does not', t => {
  const { route } = fixture(t);
  const bug = 'Почини dispatcher: иногда конкурентная отправка разных счетов возвращает не тот результат. Сохрани текущий API, независимость ключей, дедупликацию одинаковых запросов, повтор после ошибки и кэширование успеха. Измени только src/dispatch.mjs, новых постоянных тестов не добавляй, результат проверь.';
  assert.deepEqual(route(bug, 'lang:javascript').skills, ['deliver-feature']);
  assert.deepEqual(route(bug, '--loaded', 'deliver-feature').skills, []);
  assert.ok(route('Fix concurrent retries and deduplication in the dispatcher').skills.includes('deliver-feature'));
  assert.ok(!route('Rename the concurrent dispatcher module').skills.includes('deliver-feature'));
  assert.ok(!route('Исправь баг в поле формы').skills.includes('deliver-feature'));
  assert.ok(!route('Напиши статью про конкурентность, кэширование и баг контроллера').skills.includes('deliver-feature'));
});
