// Named repair requests can establish a package scope without indexing any source.
// Unrecognized syntax, missing context or oversized manifests supply no evidence.
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nodeKey } from './stack-keys.mjs';

const manifests = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml'];
const maxBytes = 64 * 1024;

function metadata(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    for (let at = 0; at < buf.length;) {
      const n = readSync(fd, buf, at, buf.length - at, null);
      if (!n) return null;
      at += n;
    }
    return buf.toString('utf8');
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function identity(marker, text) {
  if (marker === 'package.json') {
    let pkg;
    try { pkg = JSON.parse(text); } catch { return null; }
    if (typeof pkg?.name !== 'string') return null;
    // Production and peer dependencies belong to this package, unlike demo/dev tools.
    const dependencies = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})];
    return { names: [pkg.name], allowed: ['lang:javascript', 'lang:typescript', ...dependencies.map(nodeKey).filter(Boolean)] };
  }
  if (marker === 'go.mod') {
    const module = /^module\s+["`]?([\w./~-]+)["`]?\s*(?:\/\/[^\n]*)?$/m.exec(text)?.[1];
    if (!module) return null;
    const base = module.replace(/\/v\d+$/, '').split('/').at(-1);
    const allowed = [];
    let block = false;
    for (const raw of text.split(/\r?\n/)) {
      if (/\/\/\s*indirect\b/.test(raw)) continue;
      const line = raw.split('//')[0].trim();
      if (/^require\s*\($/.test(line)) { block = true; continue; }
      if (line === ')') { block = false; continue; }
      const dependency = (block ? /^(\S+)\s+v\d/ : /^require\s+(\S+)\s+v\d/).exec(line)?.[1];
      if (/^github\.com\/(?:jackc\/pgx|lib\/pq)(?:\/v\d+)?$/.test(dependency)) allowed.push('db:postgresql');
      if (dependency === 'gorm.io/gorm') allowed.push('orm:gorm');
    }
    return { names: [module, base], primary: 'lang:go', allowed };
  }
  // Accept a simple literal in the correct table; never match a name from
  // tool dependencies or an illustrative table inside a multiline string.
  const table = marker === 'Cargo.toml' ? 'package' : 'project';
  let active = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    if (line.includes('"""') || line.includes("'''")) return null;
    if (/^\s*\[/.test(line)) active = line.split('#')[0].trim() === '[' + table + ']';
    const name = active && /^\s*name\s*=\s*(["'])([\w.-]+)\1\s*(?:#.*)?$/.exec(line)?.[2];
    if (name) return { names: [name], primary: marker === 'Cargo.toml' ? 'lang:rust' : 'lang:python' };
  }
  return null;
}

function localDirs(start) {
  const cwd = realpathSync('.');
  const candidates = [start ? join(cwd, start) : cwd];
  // Cwd is always local; inherit only when a nearby Git boundary is proven.
  for (let i = 0; i < 6; i++) {
    const dir = candidates.at(-1);
    const marker = join(dir, '.git');
    const git = lstatSync(marker, { throwIfNoEntry: false });
    if (git) {
      // A placeholder directory is not permission to traverse a temp/home tree.
      // A gitdir pointer is a stop too; do not resolve it outside the checkout.
      const head = join(marker, 'HEAD');
      if (git.isDirectory() && lstatSync(head, { throwIfNoEntry: false })?.isFile()) {
        accessSync(head, constants.R_OK);
        return candidates;
      }
      break;
    }
    if (dirname(dir) === dir) break;
    candidates.push(dirname(dir));
  }
  const boundary = candidates.indexOf(cwd);
  return candidates.slice(0, boundary >= 0 ? boundary + 1 : 1);
}

export function namedRepair(clause) {
  // A brand mentioned as the subject of an article, translation, photo, etc. is
  // not a software request. Require a repair verb + direct object, not substring hits.
  const named = /^(?:(?:please|пожалуйста)\s+)?(?:fix|repair|patch|debug|исправь|поправь|почини|отладь)\s+(?:(?:(?:the |a )?(?:regression|bug|failure)\s+(?:in\s+)?|(?:регрессию|ошибку|сбой|баг)\s+(?:в\s+)?))?(?:the\s+)?(@?[a-z0-9][a-z0-9_.\/-]{0,159})(?=$|\s*:(?!\/)|[- ](?:(?:[эе]нкодер|декодер|парсер|компилятор)[а-яё]*|encoder|decoder|parser|compiler)(?=\s*:|$)|\s+[A-Z][\w.]{0,79}\s*:)/iu.exec(clause);
  if (!named) return null;
  const name = named[1].toLowerCase().replace(/[-.]$/, '');
  if (/^(?:it|this|that|это|the|photo|image|logo|document|article|text|report|typo)$/i.test(name)) return null;
  // Do not mistake ordinary prose after a name for a qualified software symbol.
  const rest = clause.slice(named.index + named[0].length);
  if (/^\s+[a-z]/i.test(rest) && !/^\s+(?:encoder|decoder|parser|compiler)\s*(?=:|$)/i.test(rest) && !/^\s+[A-Z][a-z0-9]+(?:[A-Z]|\.)[\w.]{0,72}\s*:/.test(rest)) return null;
  return findScope(null, (manifest) => manifest.names.some(alias => alias?.toLowerCase() === name));
}

// The caller has already checked every path component and the file itself.
export function filePackage(path) {
  const marker = /\.(?:[cm]?[jt]sx?|vue|svelte|s?css|html)$/i.test(path) ? 'package.json'
    : /\.go$/i.test(path) ? 'go.mod' : /\.py$/i.test(path) ? 'pyproject.toml' : /\.rs$/i.test(path) ? 'Cargo.toml' : null;
  return marker && findScope(dirname(path), (_, name) => name === marker);
}

function findScope(start, accept) {
  try { return probe(start, accept); }
  catch (error) {
    // Lack of access does not justify borrowing an outer package or failing the route.
    if (['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP'].includes(error.code)) return null;
    throw error;
  }
}

function probe(start, accept) {
  for (const dir of localDirs(start)) {
    let found = false;
    for (const marker of manifests) {
      const file = join(dir, marker);
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (!st) continue;
      found = true;
      if (!st.isFile() || st.size > maxBytes) continue;
      const text = metadata(file);
      const manifest = text && identity(marker, text);
      if (manifest && accept(manifest, marker)) return manifest;
    }
    if (found) break; // an unmatched child package must not borrow a parent's identity
  }
  return null;
}
