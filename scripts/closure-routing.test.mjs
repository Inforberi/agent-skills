import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = new URL('../', import.meta.url);
const cli = fileURLToPath(new URL('skills/setup-agent-skills/scripts/skill-lock.mjs', repo));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'closure-routes-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  return (q, ...opts) => {
    const d = JSON.parse(execFileSync(process.execPath,[cli,'route','--task',q,'--detail',...opts],{cwd}));
    assert.deepEqual(readdirSync(cwd),[], 'router only recommends, never installs or creates project artifacts');
    for (const ref of d.profileRefs) assert.ok(readFileSync(new URL(ref,repo),'utf8').trim());
    return d;
  };
}

test('complete audit needs inventory, scoped review needs sufficient evidence instead', t => {
  const route=fixture(t), coverage='skills/code-review/references/coverage.md';
  for(const q of ['Проведи полный аудит всего репозитория','Audit the entire monorepo for maintainability issues']) {
    const d=route(q);
    assert.equal(d.reviewScope,'repository',q); assert.equal(d.coverage,'exhaustive',q);
    assert.deepEqual(d.skills,['code-review']); assert.deepEqual(d.profileRefs,[coverage]);
    const warm=route(q,'--loaded','code-review','--loaded',coverage);
    assert.equal(warm.coverage,'exhaustive'); assert.deepEqual(warm.skills,[]); assert.deepEqual(warm.profileRefs,[]);
  }
  for(const q of ['Проведи ревью изменений в репозитории','Review the code, not the entire repository','Проверь код, полный аудит не нужен']) {
    const d=route(q); assert.equal(d.reviewScope,'changes',q);
    assert.equal(d.coverage,'scoped'); assert.ok(!d.profileRefs.includes(coverage));
  }
  const prose=route('Напиши статью о полном аудите репозитория');
  assert.equal(prose.intent,'writing'); assert.equal(prose.coverage,undefined);
});

test('semantic dependencies in 1C: report diagnosis is read-only; repair is not',t=>{
  const route=fixture(t), ref='skills/onec-development/references/queries.md';
  for(const q of ['Найди причину задвоения итога отчёта в СКД','Почему запрос 1С возвращает неверные остатки?', 'Диагностируй отбор в наборе данных СКД']) {
    const d=route(q);
    assert.equal(d.intent,'code',q); assert.equal(d.operation,'diagnose',q);
    assert.equal(d.capabilityNeeded,'project_read'); assert.deepEqual(d.skills,['onec-development']); assert.deepEqual(d.profileRefs,[ref]);
  }
  const fix=route('Найди причину задвоения итога отчёта в СКД и исправь запрос');
  assert.equal(fix.operation,'edit'); assert.ok(fix.skills.includes('onec-development'));
  const extension=route('Исправь вызов БСП в расширении 1С');
  assert.ok(extension.profileRefs.includes('skills/onec-development/references/architecture.md'));
  for(const q of ['Что такое СКД?', 'Переведи «Найди причину ошибки в запросе 1С» на английский', 'Напиши деловое письмо о состоянии отчёта в 1С']) {
    assert.ok(!route(q).skills.includes('onec-development'),q);
  }
  assert.ok(!route('Исправь запрос в SQL базе, без 1С','lang:go').skills.includes('onec-development'));
});

test('ordinary task is not a delegation card; explicit card declares scope without authorizing it',t=>{
  const route=fixture(t);
  for(const q of ['Выполни задачу: исправь баг в обработчике','Fix the code that generates an executor task card',
    'Подготовь карточку поручения для Go-сервиса','Переведи «GOAL: Fix bug\nCWD: .\nREAD: x.go\nWRITE: x.go\nCHECK: go test» на русский']) {
    assert.ok(!route(q).skills.includes('execute-task'),q);
  }
  const basic='GOAL: Find the handler\nCWD: .\nREAD: main.ts\nWRITE: none\nCHECK: rg handler';
  const inspect=route(basic);
  assert.equal(inspect.operation,'execute_card'); assert.equal(inspect.capabilityNeeded,'project_read');
  assert.ok(inspect.skills.includes('execute-task'));
  const fix=route(basic.replace('Find the handler','Fix the handler').replace('WRITE: none','WRITE: main.ts'));
  assert.equal(fix.operation,'execute_card'); assert.equal(fix.capabilityNeeded,'project_edit');
  assert.ok(!route(basic.replace(/WRITE:.*\n/u,'')).skills.includes('execute-task'));
});

test('new cross-boundary change raises risk; mentioning event contracts does not trigger a workflow',t=>{
  const route=fixture(t);
  for(const q of ['Измени контракт события между сервисами','Change the event schema']) {
    const d=route(q); assert.equal(d.intent,'code',q); assert.equal(d.contextLevel,'extended');
    assert.ok(d.skills.includes('deliver-feature'));
  }
  const explain=route('Что такое контракт события?','lang:go');
  assert.equal(explain.decision,'direct_confirmed'); assert.deepEqual(explain.skills,[]);
  assert.ok(!route('Напиши статью о межсервисном контракте').skills.includes('deliver-feature'));
});

test('operation plus typed artifact survives context clauses; adjacent business tasks stay separate', t=>{
  const route=fixture(t);
  for(const q of [
    'В этом отчете 1С запрос возвращает дубли, почему? Найди источник ошибки по исходникам.',
    'Какой реквизит регистра используется в выгрузке конфигурации 1С? Проверь актуальный XML.',
    'В СКД запрос возвращает неверную сумму. Найди причину.',
  ]) {
    const d=route(q);
    assert.ok(d.skills.includes('onec-development'),q);
    assert.equal(d.operation,'diagnose',q); assert.equal(d.capabilityNeeded,'project_read');
    assert.ok(!d.skills.includes('research-evidence'));
  }
  for(const q of ['Сравни цены двух лицензий 1С', 'Найди актуальные отзывы пользователей отчёта 1С',
    'Напиши письмо о реквизитах договора в 1С','Переведи «Какой реквизит регистра используется в конфигурации 1С?»']) {
    assert.ok(!route(q).skills.includes('onec-development'),q);
  }
  const pr=route('Проверь этот Go pull request на гонки и регрессии, не вноси изменений.');
  assert.equal(pr.reviewScope,'changes'); assert.ok(pr.skills.includes('code-review')); assert.equal(pr.capabilityNeeded,'project_read');
  const audit=route('Проведи аудит всех файлов репозитория в согласованных границах, не только незакоммиченных изменений.');
  assert.equal(audit.reviewScope,'repository'); assert.equal(audit.coverage,'exhaustive');
  assert.equal(route('Review all files in the repository').reviewScope,'repository');
  for(const q of ['Review the purchase contract of a Go course','Проверь все файлы договора',
    'Объясни, что означает «Go pull request»']) assert.equal(route(q).reviewScope,undefined,q);
  for(const q of ['Из двух листов Excel сверить суммы по коду платежа и сохранить новую таблицу.',
    'Merge two spreadsheets by item code and save a subtotal table.']) {
    const d=route(q); assert.equal(d.intent,'document',q); assert.deepEqual(d.skills,['document-data']);
  }
  assert.equal(route('Исправь код обработки импорта Excel').intent,'code');
  assert.equal(route('Сверь официальную таблицу Excel производителя и инструкцию; приведи ссылки.').intent,'research');
  const cross=route('Разберись с контрактом protobuf между двумя Go сервисами и поправь несовместимость.');
  assert.equal(cross.intent,'code'); assert.equal(cross.contextLevel,'extended'); assert.ok(cross.skills.includes('deliver-feature'));
  assert.equal(route('Что такое protobuf контракт?').decision,'direct_confirmed');
});

test('infinitive diagnostics, qualified audits and requested output form do not broaden activation by topic',t=>{
  const route=fixture(t);
  for(const q of [
    'Проверить выгрузку конфигурации 1С: откуда в процедуру формируются параметры виртуальной таблицы?',
    'Отчёт 1С содержит лишний остаток. Сопоставь источники и актуальные измерения регистра.',
    'Сверь метаданные регистра и параметры запроса в конфигурации 1С.',
  ]) {
    const d=route(q);
    assert.deepEqual(d.skills,['onec-development'],q);
    assert.equal(d.operation,'diagnose'); assert.equal(d.capabilityNeeded,'project_read');
    assert.ok(d.profileRefs.includes('skills/onec-development/references/queries.md'));
  }
  for(const q of ['Что такое виртуальная таблица в 1С?', 'Сделай краткий отчёт о работе команды в 1С',
    'Сверь остатки склада в 1С и Excel','Переведи «Проверить выгрузку конфигурации 1С» на английский']) {
    assert.ok(!route(q).skills.includes('onec-development'),q);
  }
  const whole=route('Сделай полный архитектурный аудит репозитория, включая неизменённые файлы.');
  assert.equal(whole.reviewScope,'repository'); assert.equal(whole.coverage,'exhaustive');
  const scope=route('Проведи архитектурный аудит репозитория');
  assert.equal(scope.reviewScope,'repository'); assert.equal(scope.coverage,'scoped');
  assert.ok(!route('Переведи «Сделай полный архитектурный аудит репозитория»').skills.includes('code-review'));
  const prose=route('Сделай краткий отчёт с обоснованными выводами из переданных данных для менеджера.');
  assert.equal(prose.intent,'writing'); assert.equal(prose.domain,'report'); assert.deepEqual(prose.skills,['professional-writing']);
  const workbook=route('Сделай краткий отчёт XLSX из таблицы');
  assert.equal(workbook.intent,'document'); assert.deepEqual(workbook.skills,['document-data']);
  const evidence=route('Уточни по первоисточнику, действует ли сейчас версия стандарта.');
  assert.deepEqual(evidence.skills,['research-evidence']); assert.equal(evidence.capabilityNeeded,'source_read');
  assert.equal(route('Уточни текст письма о договоре').intent,'writing');
  assert.equal(route('Что означает «первоисточник»?').decision,'direct_confirmed');
});

test('source-oriented technical explanation and stated prose/learning outcomes beat ambient subjects',t=>{
  const route=fixture(t);
  for(const q of [
    'Проверь, как в отчёте 1С заполняется параметр периода и какие измерения регистра реально используются.',
    'Из-за чего СКД удваивает итог в отчёте 1С? Нужно проанализировать BSL и метаданные выгрузки.',
    'Проверь, где в конфигурации 1С формируется набор данных отчёта.',
  ]) {
    const d=route(q);
    assert.deepEqual(d.skills,['onec-development'],q);
    assert.equal(d.operation,'diagnose'); assert.equal(d.capabilityNeeded,'project_read');
    assert.ok(d.profileRefs.includes('skills/onec-development/references/queries.md'));
  }
  for(const q of ['Проверь договор, в нём упоминаются метаданные 1С.',
    'Проверь, как использовать 1С для клиентского учёта.', 'Что такое измерение регистра 1С?',
    'Переведи «Сопоставь исходники BSL и метаданные»']) assert.ok(!route(q).skills.includes('onec-development'),q);
  const prose=route('Подготовить текст итогового отчёта из CSV, без файла.');
  assert.equal(prose.intent,'writing'); assert.equal(prose.domain,'report');
  assert.deepEqual(route('Составь отчёт из CSV в PDF').skills,['document-data']);
  const source=route('Определи по официальной документации, какая версия протокола реально поддерживается.');
  assert.deepEqual(source.skills,['research-evidence']); assert.equal(source.capabilityNeeded,'source_read');
  assert.ok(!route('Напиши статью об официальной документации и версии протокола').skills.includes('research-evidence'));
  const learn=route('Составь план на четыре недели, чтобы освоить основы геометрии.');
  assert.equal(learn.domain,'writing-learning'); assert.deepEqual(learn.skills,['solve-task']); assert.equal(learn.operation,'plan');
  const unrelated=route('Составь план запуска сервиса на четыре недели');
  assert.ok(!unrelated.profileRefs.some(ref => ref.includes('writing-learning')));
});
