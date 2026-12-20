import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = name => fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + name + '.mjs', import.meta.url));
const xml = '<?xml version="1.0"?>\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"><Configuration uuid="fixture"/></MetaDataObject>';
const edt = '<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="fixture"/>';
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'onec-gates-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  execFileSync('git', ['init', '-q'], {cwd});
  return {
    put(file, content) { mkdirSync(dirname(join(cwd, file)), {recursive:true}); writeFileSync(join(cwd, file), content); },
    run(name, ...args) { return JSON.parse(execFileSync(process.execPath, [cli(name), ...args], {cwd, encoding:'utf8'})); },
  };
}

test('1C identification uses real format headers, invalidates a previous match, and remains scoped', t => {
  const f = fixture(t);
  f.put('designer/Configuration.xml', xml);
  f.put('edt/src/Configuration/Configuration.mdo', edt);
  f.put('edt/src/Catalogs/Items/Items.mdo', '<mdclass:Catalog/>');
  f.put('other/Configuration.xml', '<Configuration version="1C"/>');
  f.put('other/Configuration.mdo', '<!-- '+edt+' -->\n<Configuration/>');
  const scan = (...args) => f.run('detect-stack', '--json', ...args);
  const detected = scan('--write');
  assert.deepEqual(detected.modules.filter(x => '1c' in x.stacks).map(x => x.path), ['designer', 'edt/src']);
  assert.ok(detected.context.manifestsChanged);
  assert.deepEqual(scan('edt/src/Catalogs/Items/Items.mdo').keys, ['lang:1c']);
  assert.deepEqual(scan('other').keys, []);
  f.put('designer/Configuration.xml', '<Configuration/>');
  assert.deepEqual(scan().modules.filter(x => '1c' in x.stacks).map(x => x.path), ['edt/src']);
});
test('loose BSL suggests only its language; no source content, fictional runtime or borrowed sibling gate needed', t => {
  const f = fixture(t);
  const target = 'app/Module.bsl';
  f.put(target, 'Процедура Пример()\nКонецПроцедуры');
  f.put('web/package.json', '{"scripts":{"test":"exit 0"}}');
  const scan = f.run('detect-stack', '--json', target);
  assert.deepEqual(scan.keys, ['lang:1c']);
  assert.deepEqual(scan.context.changedKeys, ['lang:1c']);
  const route = f.run('skill-lock', 'route', '--task', 'Исправь баг в модуле', '--intent', 'code', '--detail', ...scan.keys);
  assert.ok(route.skills.includes('onec-development'));
  const pack = () => f.run('context-pack', '--json', target);
  assert.equal(pack().uncheckedFiles, 1);
  f.put('agent-checks.json', JSON.stringify({version:1, modules:[{path:'app', dependsOn:[], checks:[['make','check']]}]}));
  const result = pack();
  assert.equal(result.uncheckedFiles, 0);
  assert.deepEqual(result.checks.map(x => [x.cwd, x.argv]), [['app', ['make','check']]]);
});
