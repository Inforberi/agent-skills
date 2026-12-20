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
