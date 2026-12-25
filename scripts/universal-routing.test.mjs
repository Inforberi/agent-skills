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
  ['Draft a report about React components', 'writing', 'professional-writing'],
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
test('design-only does not import the repo stack; Figma-to-code does not automatically load an external companion', t => {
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
  assert.ok(implement.skills.includes('build-from-design') && !implement.skills.includes('unslop'));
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
    'Read the docs on how to generate images',
  ]) {
    const d = route(q, 'framework:nextjs');
    assert.equal(d.intent, 'direct', q);
    assert.deepEqual(d.skills, [], q);
    assert.deepEqual(d.integrations, [], q);
  }
  assert.deepEqual(route('Write an article on how to edit images').skills, ['professional-writing']);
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
  const q = 'Fix the Go handler for PostgreSQL, Next.js and SvelteKit';
  const detail = route(q, ...stack);
  assert.deepEqual(JSON.parse(run('--task', q, ...stack).stdout), detail.skills);
  assert.ok(detail.skills.length <= 2 && detail.deferredSkills.length >= 2);
  assert.ok(!detail.integrations.includes('vercel-react-best-practices'));
  const figma = 'Переведи макет Figma в код';
  const limited = route(figma, '--limit', '1');
  assert.deepEqual(limited.skills, ['build-from-design']);
  assert.ok(limited.optionalExternal.includes('unslop'));
  const withLoaded = route(figma, '--limit', '1', '--loaded', 'unslop');
  assert.deepEqual(withLoaded.skills, ['build-from-design']);
});
test('honor approval restrictions on required companions', t => {
  const { cwd, route } = fixture(t);
  const data = JSON.parse(readFileSync(seed, 'utf8'));
  data.skills.find(x => x.name === 'build-from-design').requires = ['unslop']; // A custom lock that really requires an external.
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
  const scoped = route(bug, 'lang:javascript');
  assert.equal(scoped.contextLevel, 'local');
  assert.deepEqual(scoped.skills, []);
  assert.deepEqual(route(bug, '--loaded', 'deliver-feature').skills, []);
  assert.ok(route('Fix concurrent retries and deduplication in the dispatcher').skills.includes('deliver-feature'));
  assert.ok(!route('Rename the concurrent dispatcher module').skills.includes('deliver-feature'));
  assert.ok(!route('Исправь баг в поле формы').skills.includes('deliver-feature'));
  assert.ok(!route('Напиши статью про конкурентность, кэширование и баг контроллера').skills.includes('deliver-feature'));
});

test('code reading depth uses evidence of scope; no change to legacy or non-code routes', t => {
  const { cwd, route, run } = fixture(t);
  for (const q of [
    'Fix the dispatcher with concurrent retries. Only edit src/dispatch.mjs.',
    'Исправь баг. Измени только в файле `src/fix.ts`.',
    'Fix concurrent retries in the module; change only my-lib.py; check my-lib.py.',
  ]) {
    const d = route(q);
    assert.equal(d.contextLevel, 'local', q);
    assert.ok(!d.skills.includes('deliver-feature'), q);
  }
  assert.equal(route('Fix the bug in the handler').contextLevel, 'standard');
  assert.equal(route('Fix the bug in the handler ' + 'carefully '.repeat(60)).contextLevel, 'standard');
  for (const q of [
    'Fix concurrent retries in a dispatcher, only change a.mjs and b.mjs.',
    'Fix deduplication across modules in the dispatcher.',
    'Исправь миграцию данных. Измени только src/fix.py.',
    'Fix payment transaction settlement. Only edit src/pay.go.',
    'Change the handler to rotate API keys. Only edit keys.py.',
    'Fix the migration to drop column legacy. Only edit migrate.ts.',
  ]) {
    const d = route(q);
    assert.equal(d.contextLevel, 'extended', q);
    assert.ok(d.skills.includes('deliver-feature'), q);
  }
  assert.equal(route('Почини модуль, не меняй миграцию данных. Измени только fix.py.').contextLevel, 'local');
  assert.equal(route('Fix a bug in the button. Only edit ui.ts; do not change payment processing or rotate credentials.').contextLevel,'local');
  const photo = route('Generate an image of a website with buttons', 'db:postgresql', '--changed-key', 'concern:security');
  assert.equal(photo.contextLevel, undefined);
  assert.deepEqual(photo.skills, ['visual-assets']);
  // Legacy --query is still a registry lookup, not a workflow selector.
  writeFileSync(join(cwd, 'skills.lock'), readFileSync(seed));
  const old = run('--query', 'fix concurrent retries in the dispatcher', '--detail');
  assert.equal(old.status, 0, old.stderr);
  const legacy = JSON.parse(old.stdout);
  assert.equal(legacy.contextLevel, undefined);
  assert.ok(!legacy.skills.includes('deliver-feature'));
});

test('scoped code still gets relevant checks and specialists for review or high-impact changes', t => {
  const { route } = fixture(t);
  const local = route('Fix the handler. Only edit api.go.', 'lang:go');
  assert.equal(local.contextLevel, 'local');
  assert.deepEqual(local.skills, ['go-backend']);
  // The actual change touches the security boundary, not just a repo that happens to contain one.
  const change = route('Fix the handler. Only edit api.go.', 'lang:go','db:postgresql','--changed-key','concern:security');
  assert.equal(change.contextLevel, 'extended');
  assert.deepEqual(new Set(change.skills), new Set(['go-backend','deliver-feature']));
  const ambient = route('Fix the handler. Only edit api.go.', 'lang:go','concern:security');
  assert.equal(ambient.contextLevel, 'local');
  const review = route('Code review for an authorization change across services using PostgreSQL', 'lang:go', 'db:postgresql');
  assert.equal(review.contextLevel, 'extended');
  assert.deepEqual(new Set(review.skills), new Set(['go-backend','postgresql','code-review']));
});

test('official legal rule in supplied records is research, not a coding or browsing request', t => {
  const { route } = fixture(t);
  const query = 'Проверь действующую на 2031-07-01 норму вымышленного реестра Northbridge: срок подачи и размер штрафа. Используй только приложенные записи, без сети. Сохрани только answer.json с полями days (число), fine (число или null, если не подтверждён), source (ID действующей записи).';
  const d = route(query, 'lang:go');
  assert.equal(d.intent, 'research');
  assert.deepEqual(d.skills, ['research-evidence']);
  assert.deepEqual(d.suggestedFinds, []);
  assert.deepEqual(d.integrations, []);
  assert.equal(route('Добавь поле штрафа в API').intent, 'code');
  assert.equal(route('Что такое штраф?').intent, 'direct');
});

test('named project edits use a generic code route across languages without reading a project stack', t => {
  const { cwd, route } = fixture(t);
  mkdirSync(join(cwd, 'src'));
  // An unrelated Go service and web UI in the same workspace must not bleed into this task.
  writeFileSync(join(cwd, 'go.mod'), 'module sibling\n');
  writeFileSync(join(cwd, 'package.json'), '{"dependencies":{"next":"1"}}');
  for (const [file, prompt] of [
    ['Calc.cs', 'Исправь Calc.cs'], ['Item.java', 'Исправь Item.java'],
    ['src/main.cpp', 'Исправь src/main.cpp'], ['Activity.kt', 'Fix crash in Activity.kt'],
    ['View.swift', 'Patch View.swift'], ['index.php', 'Edit index.php'],
    ['state.lua', 'Fix state.lua'], ['integral.f90', 'Исправь integral.f90'],
    ['custom.myDSL', 'Only edit custom.myDSL.'], ['src/Feature X.privateDSL', 'Fix `src/Feature X.privateDSL`'],
    ['Toolfile', 'Fix `Toolfile`'],
  ]) {
    writeFileSync(join(cwd, file), 'fixture\n');
    const d = route(prompt, 'lang:go', 'framework:nextjs');
    assert.equal(d.intent, 'code', prompt);
    assert.equal(d.useProjectContext, true, prompt);
    assert.deepEqual(d.skills, [], prompt);
    assert.deepEqual(d.integrations, [], prompt);
    assert.deepEqual(d.suggestedFinds, [], prompt);
  }
  assert.deepEqual(route('Update Item.java to avoid a deprecated API', 'lang:go').skills, []);
  assert.equal(route('Only edit custom.myDSL.').contextLevel, 'local');
  const risk = route('Only edit Calc.cs.', '--changed-key', 'concern:security');
  assert.equal(risk.contextLevel, 'extended');
  assert.deepEqual(risk.skills, ['deliver-feature']);
});

test('missing file requires technical intent or an override; named-path fallback never follows symlinks', t => {
  const { cwd, route } = fixture(t);
  const external = mkdtempSync(join(tmpdir(), 'outside-route-'));
  t.after(() => rmSync(external, { force: true, recursive: true }));
  writeFileSync(join(external, 'external.unknown'), 'not part of project');
  symlinkSync(join(external, 'external.unknown'), join(cwd, 'link.custom'));
  symlinkSync(external, join(cwd, 'linked-directory'));
  mkdirSync(join(cwd, 'folder.custom'));
  writeFileSync(join(cwd, '.secret.cfg'), 'irrelevant');
  for (const q of [
    'Исправь Missing.privateLang', 'Edit link.custom', 'Edit linked-directory/external.unknown',
    'Edit folder.custom', 'Fix .secret.cfg', 'Edit ' + join(external, 'external.unknown'),
    'Edit ../external.unknown', 'Edit https://example.com/a.unknown',
  ]) assert.equal(route(q, 'lang:go').intent, 'direct', q);
  assert.equal(route('Patch a compiler error in missing.myLanguage').intent, 'code');
  assert.equal(route('Fix crash in Activity.kt').intent, 'code');
  assert.equal(route('Исправь ошибку компиляции в Missing.дсл').intent, 'code');
  assert.equal(route('Fix crash in airplane').intent, 'direct');
  assert.equal(route('Implement a parser for a new dialect').intent, 'code');
  assert.equal(route('Напиши парсер для расчётов на новом языке').intent, 'code');
  assert.equal(route('Edit missing.custom', '--intent', 'code').intent, 'code');
});

test('existing paths are not permission or intent to work on a software project', t => {
  const { cwd, route } = fixture(t);
  for (const file of ['Item.java', 'portrait.png', 'rows.csv', 'brief.md', 'report.pdf', 'photo.jpg']) {
    writeFileSync(join(cwd, file), '');
  }
  for (const [query, expected] of [
    ['Edit the portrait in portrait.png', 'image'], ['Edit rows.csv', 'document'],
    ['Edit report.pdf', 'document'], ['Edit brief.md', 'direct'],
    ['Fix photo.jpg', 'direct'], ['Edit headshot.png', 'image'], ['Translate Item.java into English', 'direct'], ['Explain how to fix Item.java', 'direct'],
    ['Напиши инструкцию как исправить Item.java', 'writing'],
    ['Не меняй Item.java; составь отчёт', 'writing'], ['Item.java', 'direct'],
  ]) {
    const d = route(query, 'lang:go', 'framework:nextjs', '--changed-key', 'concern:security');
    assert.equal(d.intent, expected, query);
    assert.equal(d.useProjectContext, false, query);
    assert.ok(!d.skills.includes('go-backend') && !d.skills.includes('nextjs'), query);
  }
});

test('named package repairs use the actual manifest, not a sibling demo, tool, or unrelated task', t => {
  const { cwd, route } = fixture(t);
  const stack = ['ci:github-actions','concern:ui','framework:nextjs','lang:go','lang:typescript'];
  const prompt = 'Исправь Quillix: в рыхлом списке чекбокс оказывается перед <p>, текст переносится.';
  assert.equal(route(prompt, ...stack).intent, 'direct');
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'quillix', devDependencies: { next: '1' } }));
  for (const flags of [[], ['--intent','code']]) {
    const r = route(prompt, ...flags, ...stack);
    assert.equal(r.intent, 'code');
    assert.deepEqual(r.skills, []);
    assert.deepEqual(r.integrations, []);
    assert.deepEqual(r.uncoveredKeys, ['lang:typescript']);
  }
  assert.deepEqual(route('Fix the Quillix parser: preserve nesting', ...stack).skills, []);
  assert.equal(route(prompt, '--intent', 'direct', ...stack).intent, 'direct');
  for (const q of ['Что такое Quillix?', 'Исправь опечатку в названии Quillix', 'Fix Quillix logo',
    'Fix Quillix Photo: remove noise', 'Переведи «Исправь Quillix»', 'Write an article about how to fix Quillix',
    'Edit the photo of Quillix', 'Исправь QuillixPro: перенос строки']) {
    assert.notEqual(route(q, ...stack, '--changed-key', 'lang:go').intent, 'code', q);
  }
  assert.equal(route('Fix Quillix: translate the opening paragraph into German', ...stack).intent, 'direct');
  assert.equal(route('Исправь Quillix: обрежь фото', ...stack).intent, 'image');
  assert.equal(route('Fix Quillix: change the image upload handler', ...stack).intent, 'code');
  assert.deepEqual(route(prompt, ...stack, '--changed-key', 'concern:security').skills, ['deliver-feature']);
  assert.deepEqual(route(prompt, '--changed-key', 'concern:ui').skills, ['product-ui']);
});

test('verified paths and package identities retain local UI/Go dependencies, not sibling metadata', t => {
  const { cwd, route } = fixture(t);
  mkdirSync(join(cwd, '.git'));
  mkdirSync(join(cwd, 'apps/site/src'), { recursive: true });
  const stack = ['framework:nextjs','concern:ui','lang:go','db:postgresql'];
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'portal', dependencies: { next: '^1' } }));
  const ui = route('Fix Portal: button layout is broken', ...stack);
  assert.deepEqual(new Set(ui.skills), new Set(['nextjs','product-ui']));
  writeFileSync(join(cwd, 'apps/site/package.json'), JSON.stringify({ name: 'site', dependencies: { next: '^1' } }));
  writeFileSync(join(cwd, 'apps/site/src/Main.tsx'), '');
  const file = route('Fix apps/site/src/Main.tsx', ...stack);
  assert.deepEqual(new Set(file.skills), new Set(['nextjs','product-ui']));
  writeFileSync(join(cwd, 'apps/site/src/Tokenizer.ts'), '');
  writeFileSync(join(cwd, 'apps/site/package.json'), JSON.stringify({ name: 'lexer' }));
  assert.deepEqual(route('Fix apps/site/src/Tokenizer.ts', ...stack).skills, []);
  writeFileSync(join(cwd, 'go.mod'), 'module example.net/Freight/v2\n\nrequire (\n github.com/jackc/pgx/v5 v5.7.0\n)\n');
  const go = route('Исправь ошибку Freight-энкодера: неверный результат.', ...stack);
  assert.equal(go.intent, 'code');
  assert.deepEqual(go.skills, []);
  assert.deepEqual(new Set(route('Fix Freight: correct the SQL query in the worker', ...stack).skills),
    new Set(['go-backend','postgresql']));
  writeFileSync(join(cwd, 'go.mod'), 'module example.net/Freight/v2\nrequire github.com/jackc/pgx/v5 v5.7.0 // indirect\n');
  assert.deepEqual(route('Fix Freight', ...stack).skills, []);
  assert.deepEqual(route('Fix Freight: correct the SQL query in the worker', ...stack).skills, ['go-backend']);
});

test('a language or web dependency is not a task: local code skips unrelated specialties', t => {
  const { cwd, route } = fixture(t);
  const ambient = ['lang:go','lang:typescript','framework:nextjs','framework:sveltekit','db:postgresql','concern:ui'];
  writeFileSync(join(cwd, 'go.mod'), 'module example.net/palette\n');
  writeFileSync(join(cwd, 'encode.go'), 'package palette\n');
  writeFileSync(join(cwd, 'package.json'), '{"name":"painter","dependencies":{"next":"1","pg":"1"}}');
  writeFileSync(join(cwd, 'matrix.ts'), '');
  for (const q of [
    'Fix the C++ macro: retain order on serialization', 'Fix the struct layout in the C++ parser',
    'Исправь функцию разбора на Python', 'Fix matrix.ts: use integer arithmetic',
    'Fix encode.go: round decimals. Preserve the public API', 'Fix Palette: preserve negative zero and keep API compatibility',
    'Исправь декодер на Go, не меняй API и HTTP-обработчик',
  ]) {
    const r = route(q, '--intent', 'code', ...ambient);
    assert.deepEqual(r.allMatched, [], q);
    assert.deepEqual(r.integrations, [], q);
  }
  for (const q of ['Fix Palette: propagate context cancellation in the worker',
    'Fix encode.go: handle a partial write in io.Writer', 'Fix Palette: resolve a data race',
    'Fix Palette: create an API for order status']) {
    assert.deepEqual(route(q, ...ambient).skills, ['go-backend'], q);
  }
  for (const [q, framework] of [['Fix the React button layout','nextjs'], ['Fix a Svelte button','sveltekit']]) {
    assert.deepEqual(new Set(route(q, ...ambient).skills), new Set(['product-ui',framework]), q);
  }
  // Changed scope is an explicit override. A clean checkout is not.
  for (const [key, expected] of [['lang:go',['go-backend']], ['db:postgresql',['postgresql']],
    ['concern:ui',['product-ui','nextjs']], ['framework:nextjs',['nextjs']]]) {
    assert.deepEqual(route('Fix matrix.ts', ...ambient, '--changed-key',key).skills, expected, key);
  }
});

test('syntax tokens and escaping are not a screen or design system', t => {
  const { cwd, route, run } = fixture(t);
  const q = 'Оптимизируй код inline-токенизатора Marked: не выполняй регулярные выражения, если по первому символу оставшегося текста уже невозможно получить соответствующий токен. Уменьши лишние вызовы regex на смешанном Markdown (ссылки, теги, backtick, разрывы строк, экранирование, зачёркивание, autolink). Сохрани абсолютно те же HTML, токены и семантику режимов GFM, pedantic, breaks, ссылки/refs, расширения токенизатора, публичный API. Воспроизведи результат до и после на одинаковых входах, не заявляй ускорение без измерения; предпочтительна проверяемая статистика вызовов regex или одинаковый замер времени. Минимальная правка без новых постоянных тестовых файлов.';
  for (const flags of [[], ['--intent','code']]) {
    const r = route(q, ...flags, 'concern:ui','lang:typescript');
    assert.equal(r.intent, 'code');
    assert.deepEqual(r.allMatched, []);
  }
  for (const positive of ['Исправь токены на экране настроек', 'Исправь функцию: обнови дизайн-токены',
    'Update design tokens in the module', 'Добавь темизацию в модуль']) {
    assert.ok(route(positive, '--intent','code').skills.includes('design-system'), positive);
  }
  assert.ok(route('Исправь токены', '--intent','code', '--changed-key','concern:ui').skills.includes('design-system'));
  writeFileSync(join(cwd, 'skills.lock'), readFileSync(seed));
  const legacy = run('--query','токены');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.deepEqual(JSON.parse(legacy.stdout), ['design-system']);
});

test('named repairs use the nearest eligible scope without scanning outside or following symlinks', t => {
  const { cwd, route } = fixture(t);
  const nested = join(cwd,'pkg','src');
  mkdirSync(nested, { recursive: true });
  const child = q => {
    const r = spawnSync(process.execPath, [cli,'route','--task',q,'--detail'], {cwd: nested, encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).intent;
  };
  writeFileSync(join(cwd,'pyproject.toml'), '[project]\nname="riverbend"\n');
  mkdirSync(join(cwd,'.git')); // deployment sandboxes may contain .git placeholders
  assert.equal(child('Fix Riverbend'), 'direct');
  writeFileSync(join(cwd,'.git','HEAD'), 'ref: refs/heads/main\n');
  assert.equal(child('Fix regression in Riverbend CliRunner: incorrect output'), 'code');
  writeFileSync(join(cwd,'pkg','Cargo.toml'), '[package]\nname="northgate"\n');
  assert.equal(child('Fix Riverbend'), 'direct');
  assert.equal(child('Fix Northgate'), 'code');
  writeFileSync(join(nested,'.git'), 'gitdir: irrelevant');
  assert.equal(child('Fix Northgate'), 'direct');
  writeFileSync(join(cwd,'package.json'), '{');
  assert.equal(route('Fix Quillix').intent,'direct');
  rmSync(join(cwd,'package.json'));
  writeFileSync(join(cwd,'source.json'), '{"name":"quillix"}');
  symlinkSync('source.json',join(cwd,'package.json'));
  assert.equal(route('Fix Quillix').intent,'direct');
  rmSync(join(cwd,'package.json'));
  writeFileSync(join(cwd,'package.json'), JSON.stringify({ name:'quillix', data: 'x'.repeat(65536) }));
  assert.equal(route('Fix Quillix').intent,'direct');
  writeFileSync(join(cwd,'pyproject.toml'), '[tool.example]\nname="quillix"\n');
  assert.equal(route('Fix Quillix').intent,'direct');
});
