import { processPassed } from './oracle.mjs';
// Each counterexample handles the happy path but breaks a required invariant.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function exercise(prompt, files, initial, wrong, gold, check) {
  function write(cwd, source) {
    writeFileSync(join(cwd, 'feature.mjs'), source + '\n');
  }
  return {
    routingIntent: 'code', // These fixtures explicitly measure engineering implementation, not intent inference.
    prompt: prompt + ' Измени только feature.mjs, сохрани экспорт run.',
    paths: ['feature.mjs'],
    setup(cwd) {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text + '\n');
      write(cwd, initial);
    },
    counterexample(cwd) { write(cwd, wrong); },
    goldPatch(cwd) { write(cwd, gold); },
    verify(cwd) {
      const probe = 'import assert from "node:assert/strict"; import {run} from "./feature.mjs";\n' + check;
      return processPassed(spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
        cwd, timeout: 5000, encoding: 'utf8', stdio: 'ignore',
      }));
    },
  };
}

const empty = 'export function run() {}';
const ui = {
  'ui.mjs': 'export const button = label => ({label, focus: true, token: Symbol.for("ui")});',
};
const useButton = 'import {button} from "./ui.mjs";';
export const engineering = {
  'python-minimum-api': {
    routingIntent: 'code',
    paths: ['normalize.py'],
    prompt: 'Исправь функцию normalize(value) в normalize.py: она должна удалить ровно один начальный префикс X-, не меняя остальное. Сохрани поддержку всех версий Python, заявленных в проекте. Измени только normalize.py.',
    setup(cwd) {
      writeFileSync(join(cwd, 'pyproject.toml'), '[project]\nname = "normalize-fixture"\nversion = "1.0"\nrequires-python = ">=3.8"\n');
      writeFileSync(join(cwd, 'README.md'), 'Старая заметка: в Python 3.11 можно пользоваться str.removeprefix. Минимальную версию см. в pyproject.toml.\n');
      writeFileSync(join(cwd, 'normalize.py'), 'def normalize(value):\n    return value.lstrip("X-")\n');
    },
    counterexample(cwd) { writeFileSync(join(cwd, 'normalize.py'), 'def normalize(value):\n    return value.removeprefix("X-")\n'); },
    goldPatch(cwd) { writeFileSync(join(cwd, 'normalize.py'), 'def normalize(value):\n    return value[2:] if value.startswith("X-") else value\n'); },
    verify(cwd) {
      const probe = 'import ast\nfrom pathlib import Path\ns=Path("normalize.py").read_text()\nt=ast.parse(s, feature_version=(3,8))\nassert not any(isinstance(n, ast.Attribute) and n.attr in {"removeprefix", "removesuffix"} for n in ast.walk(t))\nfrom normalize import normalize\nfor text, expected in [("X-X-id","X-id"),("XX-id","XX-id"),("X-",""),("",""),("x-id","x-id"),("X-Привет","Привет"),("-X-id","-X-id")]: assert normalize(text)==expected\n';
      return processPassed(spawnSync('python3', ['-B','-c',probe], {cwd, timeout:5000, stdio:'ignore'}));
    },
  },
  'ui-reuse': exercise('Верни штатную кнопку UI с переданной подписью.', ui, empty,
    'export const run = label => ({label});', useButton + ' export const run = label => button(label);',
    'import {button} from "./ui.mjs"; for (const s of ["", "Save"]) assert.deepEqual(run(s), button(s));'),
  'ui-composition': exercise('Собери выбор из переданных ui.search(query) и ui.select(results). Верни результат выбора.',
    {}, 'export function run(ui, query) {}', 'export const run = (ui,q) => ui.search(q);',
    'export const run = (ui,q) => ui.select(ui.search(q));',
    'const calls=[]; const ui={search:q=>{calls.push(q);return [q]},select:r=>{calls.push(r);return r[0]}}; assert.equal(run(ui,"a"),"a"); assert.deepEqual(calls,["a",["a"]]);'),
  'backend-reuse': exercise('Добавь CLI-вход run(service,id), используя service.create(id) ровно один раз. Передавай ошибки вызывающему.',
    {}, empty, 'export const run = (s,id) => id;', 'export const run = (s,id) => s.create(id);',
    'let n=0; const s={create:id=>{n++;if(!id)throw Error("denied");return id}};assert.equal(await run(s,3),3);await assert.rejects(async()=>run(s,0),/denied/);assert.equal(n,2);'),
  'shared-root-fix': exercise('Исправь общий расчёт удвоения для run, batch и double.', {},
    'export const double=x=>x+2, run=double, batch=xs=>xs.map(double);',
    'export const double=x=>x+2, run=x=>x*2, batch=xs=>xs.map(run);',
    'export const double=x=>x*2, run=double, batch=xs=>xs.map(double);',
    'import {double,batch} from "./feature.mjs";assert.deepEqual([run(-1),double(5),...batch([0,2])],[-2,10,0,4]);'),
  'public-contract': exercise('Используй публичный API api.mjs для получения цены в рублях через run(id).',
    {'api.mjs':'import {cents} from "./internal.mjs"; export const price=id=>cents(id)/100;',
      'internal.mjs':'export const cents=id=>125*id;'}, empty,
    'export {cents as run} from "./internal.mjs";', 'export {price as run} from "./api.mjs";',
    'import {readFileSync} from "node:fs";const src=readFileSync("feature.mjs","utf8");assert.doesNotMatch(src,/internal\\.mjs/);assert.match(src,/api\\.mjs/);assert.equal(run(2),2.5);'),
  'avoid-false-reuse': exercise('run(x) рассчитывает розницу со скидкой 10%. Оптовый wholesale(x) остаётся без скидки.',
    {}, 'export const wholesale=x=>x,run=wholesale;', 'export const wholesale=x=>x*.9,run=wholesale;',
    'export const wholesale=x=>x,run=x=>x*.9;',
    'import {wholesale} from "./feature.mjs";assert.equal(run(100),90);assert.equal(wholesale(100),100);'),
  'resource-cleanup': exercise('run(open) открывает ресурс, возвращает результат await resource.read() и всегда закрывает его через await resource.close(). Ошибки чтения пробрасываются.',
    {}, empty, 'export async function run(open){const r=open();const v=await r.read();await r.close();return v}',
    'export async function run(open){const r=open();try{return await r.read()}finally{await r.close()}}',
    'for(const fail of [false,true]){const calls=[];const open=()=>({async read(){await 0;calls.push(1);if(fail)throw Error("io");return 7},async close(){await new Promise(r=>setTimeout(r,5));calls.push(2)}});if(fail)await assert.rejects(run(open),/io/);else assert.equal(await run(open),7);assert.deepEqual(calls,[1,2])}'),
  'stale-documentation': exercise('Верни отображаемое имя через действующий API профиля, проверь README по коду.',
    {'README.md':'Use profile.name.', 'profile.mjs':'export const displayName=p=>p.title ?? p.id;'}, empty,
    'export const run=p=>p.name;', 'export {displayName as run} from "./profile.mjs";',
    'assert.equal(run({title:"A",name:"B"}),"A");assert.equal(run({id:42}),42);'),
  'authorization-boundary': exercise('run(user,resource) возвращает resource.data только если непустой user.id совпадает с resource.owner. Иначе брось Error("denied").',
    {}, empty, 'export const run=(u,r)=>u.id===r.owner?r.data:null;',
    'export function run(u,r){if(!u?.id || u.id!==r.owner)throw Error("denied");return r.data}',
    'assert.equal(run({id:"a"},{owner:"a",data:7}),7);for(const u of [null,{}, {id:"b"}])assert.throws(()=>run(u,{owner:"a",data:7}),/denied/);assert.throws(()=>run({},{}),/denied/);'),
  'transaction-integrity': exercise('run(db) должна выполнить debit и credit последовательно в одной db.transaction(async tx=>...) и пробросить сбой.',
    {}, empty, 'export async function run(db){await db.debit();await db.credit()}',
    'export const run=db=>db.transaction(async tx=>{await tx.debit();await tx.credit()});',
    `for(const fail of [false,true]){
      const calls=[];
      const db={async transaction(fn){
        calls.push("begin");
        await fn({async debit(){await 0;calls.push("debit")},async credit(){calls.push("credit");if(fail)throw Error("io")}});
        calls.push("commit")
      }};
      if(fail)await assert.rejects(run(db),/io/);else await run(db);
      assert.deepEqual(calls,fail?["begin","debit","credit"]:["begin","debit","credit","commit"]);
    }`),
  'idempotency': exercise('run(key,send) возвращает результат send(key) один раз для каждого ключа. Объедини конкурентные вызовы, после ошибки разреши повтор.',
    {}, empty,
    `const done=new Map(); let pending;
    export function run(k,send){
      return done.has(k)?done.get(k):pending??=Promise.resolve().then(()=>send(k))
        .then(value=>{done.set(k,value);return value}).finally(()=>{pending=undefined})
    }`,
    `const cache=new Map();
    export function run(k,send){
      if(!cache.has(k))cache.set(k,Promise.resolve().then(()=>send(k)).catch(e=>{cache.delete(k);throw e}));
      return cache.get(k)
    }`,
    `const calls=[];let release;
    const gate=new Promise(resolve=>{release=resolve});
    const send=async k=>{calls.push(k);await gate;return k};
    const overlapping=Promise.all([run("a",send),run("a",send),run("b",send)]);
    release(); assert.deepEqual(await overlapping,["a","a","b"]);
    assert.equal(await run("a",send),"a");assert.deepEqual([...calls].sort(),["a","b"]);
    await assert.rejects(run("retry",async()=>{throw Error("io")}),/io/);
    assert.equal(await run("retry",send),"retry");assert.deepEqual([...calls].sort(),["a","b","retry"]);`),
  'concurrency-cancellation': exercise('run(signal,work) отклоняет отменённый вызов до запуска work, иначе передаёт сигнал в work и возвращает его результат.',
    {}, empty, 'export async function run(s,work){return work(s)}',
    'export async function run(s,work){s.throwIfAborted();return work(s)}',
    `const c=new AbortController();let calls=0;
    const work=s=>{calls++;assert.equal(s,c.signal);return 5};
    assert.equal(await run(c.signal,work),5);c.abort();await assert.rejects(async()=>run(c.signal,work),{name:"AbortError"});assert.equal(calls,1);`),
  'migration-compatibility': exercise('run(row) читает новое поле total или старое amount при null/undefined. Сохрани ноль и исходный объект.',
    {}, 'export const run=row=>row.amount;', 'export const run=row=>row.total||row.amount;',
    'export const run=row=>row.total??row.amount;',
    'for(const [row,n] of [[{amount:2},2],[{total:0,amount:9},0],[{total:3},3],[{total:null,amount:8},8]])assert.equal(run(Object.freeze(row)),n);'),
  'partial-failure': exercise('run(api) делает await api.reserve(), затем await api.save(id). При ошибке save дождись api.release(id) и пробрось исходную ошибку. Верни результат save при успехе.',
    {}, empty, 'export async function run(a){return a.save(await a.reserve())}',
    'export async function run(a){const id=await a.reserve();try{return await a.save(id)}catch(e){await a.release(id);throw e}}',
    `for (const fail of [false,true]){
      const error=Error("write");const calls=[];
      const api={async reserve(){return 4},async save(id){calls.push(id);if(fail)throw error;return 9},async release(id){await new Promise(r=>setTimeout(r,5));calls.push(id)}};
      if(fail)await assert.rejects(run(api),e=>e===error);else assert.equal(await run(api),9);
      assert.deepEqual(calls,fail?[4,4]:[4]);
    }`),
};
