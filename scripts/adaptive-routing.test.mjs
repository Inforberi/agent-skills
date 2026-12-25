// Fixed public examples from README at 0ade939. This tests deterministic hints,
// not model answer quality or billed tokens; unseen tasks can legitimately abstain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/skill-lock.mjs', import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'adaptive-routing-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  return (q, ...opts) => {
    const d = JSON.parse(execFileSync(process.execPath, [cli,'route','--task',q,'--detail',...opts], { cwd }));
    assert.deepEqual(readdirSync(cwd), [], 'routing never installs or writes project files');
    return d;
  };
}
test('all 21 original README examples route by the deliverable, not ambient stack', t => {
  const route=fixture(t);
  for (const [q,intent,skill,ref] of [
    ['Исправь ошибку сохранения и проверь основной сценарий','code',null],
    ['Добавь страницу клиентов, используй существующие таблицы и формы','code','product-ui'],
    ['Реализуй экран по этому макету Figma','code','build-from-design'],
    ['Улучши микровзаимодействия и анимацию открытия диалога','code','product-ui','motion'],
    ['Придумай необычную идею продукта для небольшой мастерской','direct','creative-originality'],
    ['Подготовь изображения для лендинга в едином стиле','image','visual-assets'],
    ['Найди потребителей этого API и оцени влияние изменения','code','scout'],
    ['Поменяй фон, лицо не трогай','image','visual-assets'],
    ['Измени позу, сохрани внешность','image','visual-assets'],
    ['Проверь габариты этой 3D-модели','3d','geometry-3d'],
    ['Проверь этот пункт договора','research','research-evidence','legal'],
    ['Будет ли музей открыт в день моей поездки?','research','research-evidence','travel-local'],
    ['Найди самый выгодный вариант','research','research-evidence','find-compare'],
    ['Исправь запрос в расширении 1С','code','onec-development'],
    ['Напиши отчёт','writing','professional-writing','report'],
    ['перепиши текст','writing','professional-writing','editing'],
    ['Перепиши текст кнопок и ошибок','ui-copy','product-ui','ui-copy'],
    ['Оцени качество этого исследования','research','research-evidence','science'],
    ['Подготовь урок','general','solve-task','writing-learning'],
    ['сравни варианты расчётов','general','solve-task','calculation-decision'],
    ['Сведи эти таблицы по ID','document','document-data'],
  ]) {
    const d=route(q);
    assert.equal(d.intent,intent,q);
    assert.equal(d.decision,skill?'profile':'direct_confirmed',q);
    if (skill) assert.ok(d.skills.includes(skill),q); else assert.deepEqual(d.skills,[],q);
    if (ref) assert.ok(d.profileRefs.some(p=>p.endsWith('/'+ref+'.md')),q);
  }
});
test('bilingual scope, not the mere presence of "repository" or "roast"', t => {
  const route=fixture(t);
  for (const [q,scope] of [
    ['Проведи ревью изменений в репозитории','changes'], ['Please review this pull request','changes'],
    ['Review the changes in this repository','changes'], ['Проведи ревью кода','changes'],
    ['Проведи аудит репозитория','repository'], ['Audit the entire codebase','repository'],
    ['Прожарь код и проверь тесты','changes'],
    ['Посмотри последние изменения в моей ветке, найди дефекты перед слиянием. Ничего не меняй.','changes'],
    ['Проверь, не меняет ли этот patch поведение функции при пустом вводе; выдай замечания без изменений файлов.','changes'],
    ['Verify whether this commit affects CSV parsing','changes'],
    ['Audit the entire monorepo for maintainability issues, not just the latest diff.','repository'],
  ]) {
    const d=route(q);
    assert.equal(d.reviewScope,scope,q); assert.deepEqual(d.skills,['code-review'],q);
    assert.equal(d.operation,'review'); assert.equal(d.output,'findings');
  }
  for(const q of ['Прожарь мой план миграции', 'Challenge our assumptions about deployment']) {
    assert.deepEqual(route(q).skills,['grilling'],q);
  }
  for(const q of ['Review the contract that mentions code','Review the changes to the contract','Проверь последние изменения договора','Не делай аудит кода; проверь этот договор']) {
    const d=route(q); assert.equal(d.domain,'legal',q); assert.equal(d.reviewScope,undefined,q);
  }
});
test('task details select only needed stack and change the working set, without stale repeats', t => {
  const route=fixture(t);
  const stack=['lang:go','db:postgresql','framework:nextjs','framework:sveltekit'];
  const q='В Go сервисе при повторном получении Kafka-события списывается сумма дважды. Исправь идемпотентность и транзакцию PostgreSQL';
  const base=route(q,...stack);
  assert.deepEqual(new Set(base.skills),new Set(['go-backend','postgresql','deliver-feature']));
  assert.equal(base.risk,'elevated');
  const loaded=base.skills.flatMap(n=>['--loaded',n]);
  const warm=route(q,...stack,...loaded);
  assert.deepEqual(warm.skills,[]); assert.deepEqual(new Set(warm.delta.reuse),new Set(base.skills));
  const writing=route('Could you draft an email about the incident?',...stack,...loaded);
  assert.deepEqual(writing.skills,['professional-writing']); assert.equal(writing.domain,'business');
  assert.deepEqual(new Set(writing.delta.inactive),new Set(base.skills));
  assert.deepEqual(route('Напиши деловое письмо партнёру о переносе встречи').skills,writing.skills);
  // A full result is capped at two stack skills. Repeated invocation must NOT promote fourth/fifth matches.
  const mixed='Fix the Go handler for PostgreSQL, Next.js and SvelteKit';
  const cold=route(mixed,...stack);
  assert.ok(cold.deferredSkills.length);
  assert.deepEqual(route(mixed,...stack,...cold.skills.flatMap(n=>['--loaded',n])).skills,[]);
});
test('research families and foreign-language paraphrases; observed need is not tool access', t => {
  const route=fixture(t);
  for(const [q,domain] of [
    ['Сколько сейчас стоит Netis NX31 в Санкт-Петербурге?','find-compare'],
    ['Find sellers of a replacement water filter','find-compare'],
    ['Какая сейчас ставка НДС в России?','finance'],['Какой курс евро к рублю сегодня?','finance'],
    ['What paperwork do I need to enter Japan next week?','travel-local'],
  ]) {
    const d=route(q); assert.equal(d.domain,domain,q); assert.equal(d.capabilityNeeded,'source_read');
  }
  for(const q of ['Implement this Figma mockup','Implement the Figma design','Implement the design from Figma',
    'Build this screen from the attached Figma mockup','Match the supplied Figma frame in our Svelte component; preserve keyboard focus and layout spacing.']) {
    const d=route(q); assert.ok(d.skills.includes('build-from-design'),q);
    assert.ok(!d.skills.includes('unslop')); assert.ok(d.optionalExternal.includes('unslop'));
  }
  assert.ok(route('Сделай новый лендинг для мебельного бренда без макета').skills.includes('design-from-brief'));
  assert.ok(!route('Fix the Figma parser module').skills.includes('build-from-design'));
});
test('abstention, explicit direct operations and inert quoted/negated tasks',t=>{
  const route=fixture(t);
  for(const q of ['Сделай что-нибудь с этим', 'a zarf for the omphalos','Вот пример: «Проведи аудит репозитория»','They wrote: "Generate an image"']) {
    const d=route(q,'db:postgresql'); assert.equal(d.decision,'unknown_or_abstain',q);
    assert.deepEqual(d.skills,[]); assert.deepEqual(d.suggestedFinds,[]);
  }
  for(const q of ['Translate “Fix the Go handler” into French','Сколько будет 2 + 2?','Сколько граммов в двух с половиной килограммах?','Преобразуй «КОМНАТА» в строчные буквы; выведи только результат.']) {
    const d=route(q); assert.equal(d.decision,'direct_confirmed',q); assert.deepEqual(d.skills,[]);
  }
  const url=route('https://github.com/example/sample'); assert.equal(url.needsClarification,true);
  assert.equal(url.decision,'unknown_or_abstain');
  const d=route('Исправь ошибку сохранения без PostgreSQL'); assert.ok(!d.skills.includes('postgresql'));
  assert.equal(route('x'.repeat(33000)).reason,'input_budget');
});

test('input and required output distinguish closed arithmetic/editing from research on the same topic', t => {
  const route=fixture(t);
  for (const q of [
    'Сравни цены двух предложений на бумаге: А 300 за 3 пачки, Б 440 за 4',
    'Compare the two offers: $20 for 2 filters or $24 for 3 filters.',
  ]) {
    const d=route(q); assert.equal(d.operation,'calculate',q); assert.equal(d.decision,'direct_confirmed');
    assert.deepEqual(d.skills,[]); assert.deepEqual(d.integrations,[]); assert.equal(d.capabilityNeeded,'text');
  }
  for(const q of ['Сравни актуальные цены: А 300 за 3 пачки, Б 440 за 4',
    'Compare current retail prices for these two offers: $20 for 2, $24 for 3']) {
    assert.equal(route(q).domain,'find-compare',q);
  }
  for(const q of ['Найди ошибки в тексте договора и переформулируй, не оценивай юридические риски',
    'Proofread the contract wording; do not assess legal risks']) {
    const d=route(q); assert.equal(d.domain,'editing',q); assert.equal(d.output,'revised_text',q);
    assert.deepEqual(d.skills,['professional-writing']); assert.equal(d.capabilityNeeded,'text');
  }
  for(const q of ['Проверь юридические риски в тексте договора','Check the legal risks in this contract']) {
    assert.equal(route(q).domain,'legal',q);
  }
});

test('explicit review scope and requested transform persist through optional modifiers',t=>{
  const route=fixture(t);
  const patch=route('Review only the pending pull request and report actionable regressions. Do not edit anything.');
  assert.equal(patch.reviewScope,'changes'); assert.deepEqual(patch.skills,['code-review']);
  const repo=route('Проверяем весь репозиторий, не один коммит: проведи ревью архитектуры и перечисли проблемы.');
  assert.equal(repo.reviewScope,'repository'); assert.deepEqual(repo.skills,['code-review']);
  const noReview=route('Проверяем весь репозиторий завтра');
  assert.equal(noReview.reviewScope,undefined);
  assert.deepEqual(route('Нужен черновик письма партнёру: подтверждаем получение образцов').skills,['professional-writing']);
  const workbook=route('Turn the enclosed sales workbook into a spreadsheet grouped by sales rep with one subtotal each.');
  assert.deepEqual(workbook.skills,['document-data']);
  const verify=route('Не выдумывай цитаты. Сверь инструкцию изготовителя и официальную таблицу размеров; по каждому расхождению приведи ссылку.');
  assert.equal(verify.operation,'verify'); assert.deepEqual(verify.skills,['research-evidence']);
  assert.deepEqual(route('Сверь две таблицы размеров и подготовь отчёт XLSX').skills,['document-data']);
});
test('task grammar: product-qualified database queries, nominal writing, curricular artifacts', t => {
  const route=fixture(t);
  for (const q of ['Оптимизируй запрос PostgreSQL и проверь EXPLAIN ANALYZE.', 'Почини запрос к PostgreSQL']) {
    const d=route(q); assert.equal(d.intent,'code',q); assert.deepEqual(d.skills,['postgresql'],q);
  }
  for(const q of ['Что такое запрос PostgreSQL?', 'Найди документацию PostgreSQL по EXPLAIN ANALYZE']) {
    assert.ok(!route(q).useProjectContext,q);
  }
  const draft=route('Нужен короткий текст коммерческого предложения партнёру, без дополнительных обещаний.');
  assert.equal(draft.domain,'business'); assert.deepEqual(draft.skills,['professional-writing']);
  const cited=route('Проверь юридические риски коммерческого предложения');
  assert.equal(cited.domain,'legal');
  for(const q of ['Составь учебную программу на неделю для новичка по математике.', 'Разработай учебную программу по геометрии']) {
    const d=route(q); assert.equal(d.domain,'writing-learning',q); assert.deepEqual(d.skills,['solve-task'],q);
  }
  const app=route('Разработай код приложения для учебной программы на неделю');
  assert.equal(app.intent,'code'); assert.ok(!app.skills.includes('solve-task'));
});
