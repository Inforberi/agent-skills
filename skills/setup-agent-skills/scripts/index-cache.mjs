// Disposable metadata only. Never follow cache/resource symlinks or fail the task on a cache miss.
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const limit = 4 * 1024 * 1024;
function directory(root, create) {
  let path = root;
  for (const component of ['.agent', 'cache']) {
    path = join(path, component);
    if (create) try { mkdirSync(path, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!lstatSync(path).isDirectory()) throw new Error('Not a local cache directory');
  }
  return path;
}

export function readIndex(root, name, version) {
  try {
    const path = join(directory(root, false), name);
    const stat = lstatSync(path);
    if (stat.isFile() && stat.size <= limit) {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (data.version === version && Array.isArray(data.entries)) return new Map(data.entries);
    }
  } catch { /* Missing, oversized or malformed cache: use current sources. */ }
  return new Map();
}

export function writeIndex(root, name, version, records) {
  let tmp;
  try {
    // Prefer recently indexed paths. Omitted entries are recomputed on demand.
    const entries = [];
    let bytes = 100;
    for (const entry of [...records].reverse()) {
      const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes + size <= limit) { entries.push(entry); bytes += size; }
    }
    const dir = directory(root, true);
    tmp = join(dir, '.index-' + randomUUID() + '.tmp');
    writeFileSync(tmp, JSON.stringify({ version, entries: entries.reverse() }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, join(dir, name));
  } catch { /* Cache persistence is optional, including in read-only worktrees. */ }
  finally { if (tmp) try { unlinkSync(tmp); } catch { /* Already renamed. */ } }
}
