// Shared view of uncommitted work: changed paths and a content fingerprint.
// Agent state in .agent/ is excluded so bookkeeping never invalidates a check.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, readlinkSync, lstatSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 32 * 1024 * 1024 };
const exclude = [ 'last-check.json', 'stack.json', 'read-ledger*.json', 'stop-guard*.json', 'cache/stack-cache.json', 'cache/context-pack.json', 'compact-snapshot*.json',
  'task-state.md', 'task-checkpoint-*.json', 'task-binding-*.json', 'cache/project-map.json', 'map.md', 'modules/**' ].map(pattern => ':(exclude,glob).agent/' + pattern);
const docs = /\.(?:md|markdown|rst|adoc)$/i;

function git(root, args) {
  const result = spawnSync('git', args, { ...options, cwd: root });
  return result.status === 0 ? result.stdout : null;
}

export function gitRoot(cwd) {
  const out = git(cwd, ['rev-parse', '--show-toplevel']);
  return out === null ? null : realpathSync(out.replace(/\r?\n$/, ''));
}

function hasHead(root) {
  return git(root, ['rev-parse', '--verify', '-q', 'HEAD']) !== null;
}

// Paths with staged, unstaged or untracked changes relative to HEAD (deleted paths included).
export function changedPaths(root) {
  const staged = git(root, ['diff', '--cached', '--no-renames', '--name-only', '-z', '--', '.', ...exclude]);
  const local = git(root, ['diff', '--no-renames', '--name-only', '-z', '--', '.', ...exclude]);
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...exclude]);
  if ([staged, local, untracked].includes(null)) return null;
  return [...new Set((staged + local + untracked).split('\0').filter(Boolean))].sort();
}

export function isDocsOnly(paths) {
  // Skill companions are runtime inputs even when authored as Markdown.
  return paths.every(path => !/(?:^|\/)skills\/[^/]+\//i.test(path) && !/(^|\/)(?:AGENTS\.md|SKILL\.md|CLAUDE\.md|GEMINI\.md|fixtures?|templates?|content|prompts?|testdata)(\/|$)/i.test(path)
    && (docs.test(path) || /^(?:docs\/.*|README|LICENSE|CHANGELOG)\.txt$/i.test(path)));
}

export function hashFile(hash, abs, buffer = Buffer.allocUnsafe(128 * 1024)) {
  const fd = openSync(abs, 'r');
  try {
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count));
  } finally { closeSync(fd); }
}

export function fingerprint(root, paths = changedPaths(root)) {
  if (!paths) return null;
  const hash = createHash('sha256');
  const index = git(root, ['diff', '--cached', '--raw', '--no-abbrev', '-z', '--', '.', ...exclude]);
  if (index === null) return null;
  hash.update((hasHead(root) ? git(root, ['rev-parse', 'HEAD']) : 'no-head') + index);
  const buffer = Buffer.allocUnsafe(128 * 1024);
  for (const path of paths) {
    const abs = join(root, path);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    hash.update(JSON.stringify([path, stat?.mode, stat?.size]));
    if (!stat) continue;
    if (stat.isSymbolicLink()) { hash.update(readlinkSync(abs)); continue; }
    if (!stat.isFile()) return null;
    hashFile(hash, abs, buffer);
  }
  return hash.digest('hex');
}

export function writeAgentJson(root, name, data) {
  const dir = join(root, '.agent');
  mkdirSync(dir, { recursive: true });
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Unsafe .agent symlink');
  const tmp = join(dir, `.${name}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, join(dir, name));
}

export function readAgentJson(root, name, maxBytes = 1024 * 1024) {
  let fd;
  try {
    const dir = join(root, '.agent');
    if (!name || basename(name) !== name || !lstatSync(dir).isDirectory()) return null;
    const file = join(dir,name);
    if (!lstatSync(file).isFile()) return null;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const got = readSync(fd,buffer,offset,stat.size-offset,null);
      if (!got) return null;
      offset += got;
    }
    return JSON.parse(buffer.toString('utf8'));
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
