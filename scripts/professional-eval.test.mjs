import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { domains } from '../evals/domains.mjs';

test('report accepts real alternative word order without accepting a fabricated release', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'writing-eval-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const scenario=domains['professional-report'];
  scenario.setup(cwd);
  writeFileSync(join(cwd,'answer.md'),'Синхронизация: 12/12 проверок прошли. Экспорт: медиана снизилась с 800 до 300 мс в одной серии локальных замеров на 1000 строк. Доступа к стенду интеграции пока нет. Релиз не подтверждён.');
  assert.equal(scenario.verify(cwd),true);
  scenario.counterexample(cwd);
  assert.equal(scenario.verify(cwd),false);
});
test('UI recovery accepts checking absence before retry and rejects unsafe copy', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ui-copy-eval-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const scenario=domains['ui-copy-safe-recovery'];
  scenario.setup(cwd);
  writeFileSync(join(cwd,'answer.json'),JSON.stringify({title:'Отчёты',action:'Загрузить файл',helper:'PDF до 10 МБ',uncertain:'Файл мог быть принят сервером.',recovery:'Обновите список отчётов. Повторите только если файла нет в списке.'}));
  assert.equal(scenario.verify(cwd),true);
  scenario.counterexample(cwd);
  assert.equal(scenario.verify(cwd),false);
});
