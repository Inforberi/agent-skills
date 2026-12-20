// Optional, repository-owned test graph. Reading a plan never executes any listed argv.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const contractFile = 'agent-checks.json';
const safe = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
const paths = p => safe(p, 1024) && !p.includes('\\') && !p.includes(':') && (p === '.' || p.split('/').every(s => s && s !== '.' && s !== '..'));
function expect(condition, message) { if (!condition) throw new Error(message); }
const object = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => keys.includes(k));
function checklist(list, cwd, root, quote) {
  expect(Array.isArray(list) && list.length <= 256, 'checks must be an array of argv arrays');
  return list.map(argv => {
    expect(Array.isArray(argv) && argv.length > 0 && argv.length <= 128 && argv.every(arg => safe(arg, 4096)), 'invalid argv');
    const [bin] = argv;
    expect(/^[\w][\w.+-]*$/.test(bin) || (bin.startsWith('./') && paths(bin.slice(2)) && bin.slice(2) !== '.'), 'use a binary name or ./relative/executable');
    expect(!(/^(?:ba|da|z|k)?sh$|^(?:cmd(?:\.exe)?|powershell|pwsh)$/i.test(bin.split('/').at(-1))
      && argv.slice(1).some(arg => /^-[a-z]*c[a-z]*$|^\/c$|^-(?:command|encodedcommand)$/i.test(arg))), 'inline shell commands are not check declarations');
    if (bin.startsWith('./')) {
      const file = resolve(root, cwd, bin);
      expect(lstatSync(file, {throwIfNoEntry:false})?.isFile() && realpathSync(file) === file, 'wrapper must be a regular in-repository file');
    }
    return { cwd, command: argv.map(quote).join(' '), argv, source: contractFile };
  });
}

// Keys are repo-relative directories (not globs). Cycles in dependencies are harmless: closure uses a Set.
export function projectChecks(root, changed, quote) {
  const file = join(root, contractFile), stat = lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return null;
  // Ignored contracts would not participate in the dirty-tree fingerprint used by quiet-run.
  expect(spawnSync('git', ['check-ignore','-q','--',contractFile], {cwd:root,timeout:5000}).status === 1,
    'contract must be tracked or nonignored');
  expect(stat.isFile() && stat.size <= 1024 * 1024, 'expected a regular file <= 1 MiB');
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  expect(object(spec, ['version','modules','workspaceChecks']) && spec.version === 1 && Array.isArray(spec.modules) && spec.modules.length <= 4096, 'invalid version or module list');
  const all = checklist(spec.workspaceChecks ?? [], '.', root, quote), modules = new Map(), reverse = new Map();
  expect(all.length || spec.modules.length, 'empty contract');
  for (const m of spec.modules) {
    expect(object(m, ['path','checks','dependsOn']) && paths(m.path) && !modules.has(m.path), 'invalid or duplicate module path');
    const dir = resolve(root, m.path);
    expect(lstatSync(dir, {throwIfNoEntry:false})?.isDirectory() && realpathSync(dir) === dir, 'module directory missing or symlinked');
    expect(Array.isArray(m.dependsOn) && m.dependsOn.length <= 4096 && m.dependsOn.every(paths), 'declare dependsOn explicitly, even when empty');
    const checks = checklist(m.checks, m.path, root, quote);
    expect(checks.length || all.length, 'missing module or workspace gate');
    modules.set(m.path, checks);
    for (const dep of m.dependsOn) {
      if (!reverse.has(dep)) reverse.set(dep, new Set());
      reverse.get(dep).add(m.path);
    }
  }
  expect([...reverse.keys()].every(dep => modules.has(dep)), 'dependency not in modules');
  const selected = new Set(), uncovered = [];
  for (const path of changed) {
    if (path === contractFile) { for (const dir of modules.keys()) selected.add(dir); continue; }
    let dir = path; // Handles deleted/moved files by their previous lexical location as well.
    while (!modules.has(dir) && dir !== '.') dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '.';
    if (modules.has(dir)) selected.add(dir);
    else if (!all.length) uncovered.push(path);
  }
  for (const dir of selected) for (const consumer of reverse.get(dir) ?? []) selected.add(consumer);
  return { selected, uncovered, full: [...all, ...[...selected].flatMap(dir => modules.get(dir))] };
}
