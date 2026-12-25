import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'index-entry-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  const put = (name, value) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  put('.gitignore', '.agent/\n');
  const cli = (tool, ...args) => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../skills/setup-agent-skills/scripts/' + tool + '.mjs', import.meta.url)), ...args,
  ], { cwd: root, encoding: 'utf8' }));
  return {
    root, put, git, commit() { git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture'); },
    pack: (...args) => cli('context-pack', '--json', ...args),
    map: (...args) => cli('project-map', 'symbols', '--json', ...args),
  };
}

test('context-pack gets current scoped checks after edits/removal, never borrows a sibling or trusts old snapshot', t => {
  const r = fixture(t);
  r.put('apps/editor/main.js', 'export function main() {}');
  r.put('apps/other/package.json', '{"scripts":{"test":"node --test"}}');
  r.put('apps/editor/package.json', '{"scripts":{"check":"exit 0"}}');
  r.put('.agent/stack.json', '{"modules":[{"path":"apps/editor","checks":["npm run old-check"]}]}');
  const target = 'apps/editor/main.js';
  assert.deepEqual(r.pack(target).checks, [{ cwd: 'apps/editor', command: 'npm run check' }]);
  r.put('apps/editor/package.json', '{"scripts":{"verify":"exit 0"}}');
  const fresh = r.pack(target);
  assert.deepEqual(fresh.checks, [{ cwd: 'apps/editor', command: 'npm run verify' }]);
  assert.equal(fresh.uncheckedFiles, 0);
  unlinkSync(join(r.root, 'apps/editor/package.json'));
  for (const result of [r.pack(target), (r.put('apps/editor/package.json','broken'), r.pack(target))]) {
    assert.equal(result.checkCommand, null);
    assert.deepEqual(result.checks, []);
    assert.equal(result.uncheckedFiles, 1);
  }
  r.put('agent-checks.json', JSON.stringify({ version: 1, modules: [{ path: 'apps/editor', dependsOn: [], checks: [['custom', 'verify here']] }] }));
  const declared = r.pack(target);
  assert.equal(declared.uncheckedFiles, 0);
  assert.deepEqual(declared.checks[0].argv, ['custom', 'verify here']);
  r.put('agent-checks.json', '{}');
  assert.equal(r.pack(target).uncheckedFiles, 1);
});

test('symbol inventory: mixed languages, explicit path-only, no literal retention, update, rename, delete', t => {
  const r = fixture(t);
  r.put('code/A.java', 'public class Invoice {}');
  r.put('code/B.cpp', 'class Model {};');
  r.put('code/C.cs', 'public sealed class Account {}');
  r.put('code/D.py', 'def hello(): return "privateLiteralDoNotPersist"');
  r.put('code/raw.newlang', 'widget NotADefinition');
  r.commit();
  const first = r.map('code');
  for (const name of ['Invoice','Model','Account','hello']) assert.match(first.text, new RegExp(name));
  assert.equal(first.coverage.unsupported, 1);
  assert.match(first.text, /raw\.newlang: \[path only: no symbol parser\]/);
  assert.doesNotMatch(first.text, /NotADefinition/);
  assert.equal(first.sourceReads, 4);
  const next = r.map('code');
  assert.equal(next.text, first.text);
  assert.equal(next.cacheHits, 4);
  const precise = ['A.java','B.cpp','C.cs','D.py'].every(n => lstatSync(join(r.root,'code',n), { bigint:true }).ctimeNs % 1000000n !== 0n);
  if (precise) assert.equal(next.sourceReads, 0);
  r.pack('code/D.py');
  for (const cache of ['context-pack.json','project-map.json']) {
    assert.doesNotMatch(readFileSync(join(r.root,'.agent','cache',cache),'utf8'), /privateLiteralDoNotPersist|return "/);
  }
  const stat = lstatSync(join(r.root, 'code/A.java'));
  r.put('code/A.java', 'public class Changed {}');
  utimesSync(join(r.root,'code/A.java'), stat.atime, stat.mtime);
  renameSync(join(r.root, 'code/B.cpp'), join(r.root, 'code/New.cpp'));
  unlinkSync(join(r.root,'code/C.cs'));
  const current = r.map('code');
  assert.match(current.text, /Changed/);
  assert.match(current.text, /New\.cpp:/);
  assert.doesNotMatch(current.text, /Invoice|B\.cpp|C\.cs|Account/);
  assert.equal(current.coverage.unavailable, 2);
});

test('focused large-tree lookup accounts for omitted paths and avoids reading unrelated source contents', t => {
  const r = fixture(t);
  for (let i = 0; i < 4100; i++) r.put('elsewhere/file' + i + '.py', 'def unrelated(): pass');
  r.put('zz/focus.any', 'AGENT_LOOKUP_MARK');  // No parser or tools required.
  r.put('zz/neighbor.js', 'export function neighbor() {}');
  r.commit();
  const res = r.map('--focus','zz/focus.any','--budget','50');
  assert.match(res.text, /^zz\/focus\.any: \[path only: no symbol parser\]/);
  assert.deepEqual(res.inventoryScopes, ['zz']);
  assert.equal(res.inferredScope, true);
  assert.equal(res.candidates, 2);
  assert.equal(res.coverage.outsideFocus, 0); // Other scopes are not enumerated.
  assert.equal(res.coverage.unsupported, 1);
  assert.equal(res.sourceReads, 1);
  assert.ok(Buffer.byteLength(res.text) <= 200);
  // Explicit broad scope remains an opt-in and reports all omitted paths in that scope.
  const broad = r.map('.', '--focus', 'zz/focus.any', '--budget', '50');
  assert.deepEqual(broad.inventoryScopes, ['.']);
  assert.equal(broad.inferredScope, false);
  assert.equal(broad.coverage.outsideFocus, 4101); // Including .gitignore.
  assert.equal(broad.text, res.text);
});

test('bare focus on a root file or directory stays scoped and does not evict other cached entries', t => {
  const r = fixture(t);
  r.put('job.js', 'export function job() {}');
  r.put('lib/one.js', 'export function one() {}');
  r.put('lib/deep/two.js', 'export function two() {}');
  r.put('other/neighbor.js', 'export function neighbor() {}');
  r.commit();
  const rootFile = r.map('--focus', 'job.js');
  assert.deepEqual(rootFile.inventoryScopes, ['job.js']);
  assert.equal(rootFile.candidates, 1);
  assert.equal(rootFile.sourceReads, 1);
  assert.match(rootFile.text, /function job/);
  const dir = r.map('--focus', 'lib');
  assert.deepEqual(dir.inventoryScopes, ['lib']);
  assert.equal(dir.candidates, 2);
  assert.doesNotMatch(dir.text, /job\.js|neighbor/);
  const repeated = r.map('--focus', 'job.js');
  assert.equal(repeated.cacheHits, 1, 'scoped inventory must not evict unrelated cached paths');
  assert.equal(existsSync(join(r.root, '.agent/map.md')), false, 'symbol discovery never creates documentation');
});

test('unsafe cache symlink does not write outside repository', {skip: process.platform === 'win32'}, t => {
  const r = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), 'outside-index-'));
  t.after(() => rmSync(outside, { force: true, recursive: true }));
  symlinkSync(outside, join(r.root,'.agent'));
  r.put('job.js','export function job() {}');
  assert.match(r.map('--focus','job.js').text, /job\.js/);
  assert.equal(r.pack('job.js').items[0].symbols[0].name, 'job');
  assert.equal(existsSync(join(outside,'cache')), false);
});

test('context-pack reads only the prefix for fixed lines, including centered single-line CRLF output', t => {
  const r = fixture(t);
  const line = i => 'long line ' + i + ': ' + 'x'.repeat(120);
  r.put('large.log', Array.from({ length: 30000 }, (_, i) => line(i)).join('\r\n'));
  const prefix = r.pack('--max-lines','1','large.log:6');
  assert.equal(prefix.items[0].snippet, '6| ' + line(5));
  assert.ok(prefix.sourceBytes <= 16384);
  assert.throws(() => r.pack('large.log:30001'), /beyond end/);
});
