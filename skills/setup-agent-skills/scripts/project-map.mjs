// Project memory helpers.
//   check            — verify .agent/map.md entries: path exists and is unchanged since its recorded commit.
//   archive <name>   — validate a finished openspec/changes/<name> (tasks done, deltas merged) and move it to the archive.
//   symbols [paths]  — ranked definitions (repo-map style) fitted to a token budget, for orientation without reading files.
import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { relative, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { readIndex, writeIndex } from './index-cache.mjs';
import { gitRoot } from './worktree.mjs';

const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 32 * 1024 * 1024 };
const git = (root, args) => {
  const result = spawnSync('git', args, { ...options, cwd: root });
  return result.status === 0 ? result.stdout : null;
};

const entryLine = /^\s*[-*]\s+`?([^`\s@]+)`?\s+@([0-9a-f]{7,40})\b/i;
// Optional "SPEC: path[@reviewed-commit]": the reviewed commit records a check that the spec still matches the code.
const specRef = /\bSPEC:\s*`?([^\s`@]+)(?:@([0-9a-f]{7,40}))?`?/i;
const changedSince = (root, commit, path, exclude = []) => {
  const committed = git(root, ['diff', '--name-only', commit, 'HEAD', '--', path, ...exclude.map(item => `:(exclude)${item}`)]);
  const local = git(root, ['status', '--porcelain', '--', path, ...exclude.map(item => `:(exclude)${item}`)]);
  if (committed === null || local === null) return null;
  return [...new Set(`${committed}${local.replace(/^.{3}/gm, '')}`.split('\n').filter(Boolean))];
};
const listed = (kind, where, changed) => ({ kind, where, changed: changed.slice(0, 5), more: Math.max(0, changed.length - 5) });

function checkSpec(root, path, spec, reviewed, where) {
  if (!existsSync(join(root, spec))) return { kind: 'MISSING-SPEC', where: `${where} → ${spec}` };
  const local = git(root, ['status', '--porcelain', '--', spec]);
  if (local === null) return { kind: 'UNKNOWN', where };
  if (local.trim()) return { kind: 'SPEC-STALE', where: where + ' → ' + spec };
  let base = git(root, ['log', '-1', '--format=%H', '--', spec])?.trim();
  if (!base) return { kind: 'UNKNOWN', where };
  if (reviewed && git(root, ['merge-base', '--is-ancestor', base, reviewed]) !== null) base = reviewed;
  const changed = changedSince(root, base, path, [spec, 'openspec']);
  if (!changed) return { kind: 'UNKNOWN', where };
  return changed.length ? listed('SPEC-STALE', `${where} → ${spec}`, changed) : null;
}

export function activeChanges(root) {
  const dir = join(root, 'openspec', 'changes');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'archive').map(entry => {
    const tasks = join(dir, entry.name, 'tasks.md');
    const text = existsSync(tasks) ? readFileSync(tasks, 'utf8') : '';
    return { name: entry.name, done: (text.match(/^\s*- \[[xX]\]/gm) ?? []).length, total: (text.match(/^\s*- \[[ xX]\]/gm) ?? []).length };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export function checkMap(root, mapPath = join(root, '.agent', 'map.md'), scopes = []) {
  const changes = activeChanges(root);
  if (!existsSync(mapPath)) return { missingMap: true, entries: [], problems: [], changes };
  const entries = [];
  const problems = [];
  readFileSync(mapPath, 'utf8').split(/\r?\n/).forEach((line, index) => {
    const match = entryLine.exec(line);
    if (!match) return;
    const [, path, commit] = match;
    if (scopes.length && !scopes.some(scope => scope === '.' || scope === path || path.startsWith(scope + '/') || scope.startsWith(path + '/'))) return;
    const entry = entries.push({ path, commit, line: index + 1 }) - 1;
    const where = `${path} (строка ${index + 1})`;
    const report = problem => problem && problems.push({ ...problem, entry });
    if (!existsSync(join(root, path))) return report({ kind: 'MISSING', where });
    if (git(root, ['cat-file', '-e', `${commit}^{commit}`]) === null) return report({ kind: 'UNKNOWN-COMMIT', where: `${where} @${commit}` });
    const changed = changedSince(root, commit, path);
    if (!changed) return report({ kind: 'UNKNOWN', where });
    if (changed.length) report(listed('STALE', where, changed));
    const spec = specRef.exec(line);
    if (spec) report(checkSpec(root, path, spec[1], spec[2], where));
  });
  return { missingMap: false, entries, problems, changes };
}

const requirementBlocks = text => {
  const sections = new Map();
  let section = null;
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/i.exec(line);
    if (heading) { section = heading[1].toUpperCase(); current = null; continue; }
    if (/^##\s/.test(line)) { section = 'MAIN'; current = null; continue; }
    const requirement = /^###\s+Requirement:\s*(.+?)\s*$/.exec(line);
    if (requirement) {
      current = { name: requirement[1], body: [] };
      const key = section ?? 'MAIN';
      if (!sections.has(key)) sections.set(key, new Map());
      sections.get(key).set(current.name, current);
      continue;
    }
    if (/^#{1,3}\s/.test(line)) current = null;
    else if (current) current.body.push(line);
  }
  return sections;
};
const normalized = block => block.body.join('\n').replace(/\s+/g, ' ').trim();

function walkSpecs(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? walkSpecs(join(dir, entry.name), prefix + entry.name + '/')
    : entry.name === 'spec.md' ? [prefix.replace(/\/$/, '')] : []);
}

// Validate a finished change (tasks done, deltas merged into openspec/specs) and move it to the dated archive.
export function archiveChange(root, name, now = new Date()) {
  if (!/^[a-z0-9][\w.-]*$/i.test(name) || name === 'archive') throw new Error('Change name must be a folder name inside openspec/changes');
  const dir = join(root, 'openspec', 'changes', name);
  if (!existsSync(dir)) throw new Error(`No change folder openspec/changes/${name}`);
  const problems = [];
  const tasks = join(dir, 'tasks.md');
  if (existsSync(tasks)) {
    const open = readFileSync(tasks, 'utf8').split(/\r?\n/).filter(line => /^\s*- \[ \]/.test(line));
    if (open.length) problems.push(`tasks.md: не отмечено ${open.length}: ${open[0].trim().slice(0, 80)}`);
  }
  for (const area of walkSpecs(join(dir, 'specs'))) {
    const delta = requirementBlocks(readFileSync(join(dir, 'specs', area, 'spec.md'), 'utf8'));
    const mainPath = join(root, 'openspec', 'specs', area, 'spec.md');
    const main = existsSync(mainPath) ? requirementBlocks(readFileSync(mainPath, 'utf8')).get('MAIN') ?? new Map() : new Map();
    for (const kind of ['ADDED', 'MODIFIED']) for (const block of delta.get(kind)?.values() ?? []) {
      const merged = main.get(block.name);
      if (!merged) problems.push(`${area}: ${kind} «${block.name}» нет в openspec/specs/${area}/spec.md`);
      else if (normalized(merged) !== normalized(block)) problems.push(`${area}: ${kind} «${block.name}» отличается от основной спецификации`);
    }
    for (const block of delta.get('REMOVED')?.values() ?? []) {
      if (main.has(block.name)) problems.push(`${area}: REMOVED «${block.name}» всё ещё в основной спецификации`);
    }
  }
  if (problems.length) return { archived: null, problems };
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  const target = join(root, 'openspec', 'changes', 'archive', `${day}-${name}`);
  if (existsSync(target)) throw new Error(`Archive already exists: ${target.slice(root.length + 1)}`);
  mkdirSync(dirname(target), { recursive: true });
  renameSync(dir, target);
  return { archived: target.slice(root.length + 1), problems: [] };
}

const languages = [
  { ext: /\.go$/i, defs: [/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)/, /^type\s+([A-Za-z_]\w*)/, /^(?:var|const)\s+([A-Z]\w*)/] },
  { ext: /\.[cm]?[jt]sx?$/i, defs: [/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/, /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/] },
  { ext: /\.py$/i, defs: [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^class\s+([A-Za-z_]\w*)/] },
  { ext: /\.rs$/i, defs: [/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type|const|mod)\s+([A-Za-z_]\w*)/, /^impl(?:<[^>]*>)?\s+(?:[\w:]+\s+for\s+)?([A-Za-z_]\w*)/] },
  // Conservative type-header hints only, not a native parser for these languages.
  { ext: /\.(?:java|cs|cpp|cc|cxx|hh|hpp|hxx|h|kt|swift)$/i,
    defs: [/^\s*(?:(?:public|private|internal|protected|static|abstract|final|sealed|partial|data|open)\s+)*(?:class|interface|record|struct|enum(?:\s+class)?|protocol)\s+([A-Za-z_]\w*)/] },
];
const excluded = /(?:^|\/)(?:\.agent|node_modules|vendor|dist|build|target|\.next|coverage|generated|__generated__|testdata|fixtures?)\/|\.(?:pb|gen|min)\.\w+$|_gen\.go$|\.d\.ts$/;
const maxFiles = 4000, maxBytes = 256 * 1024, scanBytes = 32 * 1024 * 1024;
const prefixOf = (scope, path) => scope === '.' || scope === path || path.startsWith(scope + '/');
const printable = path => /[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path;

// Lexical reference hints affect ordering only; neither source bodies nor literal values go to disk.
function wordId(word) {
  let n = 2166136261;
  for (let i = 0; i < word.length; i++) n = Math.imul(n ^ word.charCodeAt(i), 16777619);
  return n >>> 0;
}
function indexText(text, patterns) {
  const defs = [], words = new Set();
  for (const match of text.matchAll(/[A-Za-z_$][\w$]{2,}/g)) {
    if (words.size >= 1024) break;
    words.add(wordId(match[0]));
  }
  let truncated = false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const pattern of patterns) {
      const match = pattern.exec(lines[i]);
      if (!match) continue;
      if (defs.length >= 512) { truncated = true; break; }
      // Keep only declaration keywords and identifier. Never cache the full source line.
      const prefix = match[0].slice(0, -match[1].length);
      const kind = prefix.match(/\b(?:export|default|async|function|class|type|interface|enum|const|var|let|func|def|fn|struct|trait|mod|impl|record|protocol)\b/g)?.join(' ') ?? '';
      defs.push({ name: match[1], line: i + 1, kind });
      break;
    }
    if (truncated) break;
  }
  return { defs, words: [...words], truncated };
}
function inventory(root, scopes) {
  const args = ['--', ...(scopes.length ? scopes : ['.'])];
  const query = command => {
    const out = git(root, ['--literal-pathspecs', ...command, ...args]);
    if (out === null) throw new Error('Git inventory failed or exceeded its limit; narrow the scope.');
    return out.split('\0').filter(Boolean);
  };
  const tracked = new Map(), dirty = new Set();
  for (const row of query(['ls-files', '-v', '--stage', '-z'])) {
    const tab = row.indexOf('\t'), path = row.slice(tab + 1);
    // Don't fast-path skip-worktree, assume-unchanged or conflicted index entries.
    const oid = /^H 100(?:644|755) ([0-9a-f]+) 0$/.exec(row.slice(0, tab))?.[1];
    tracked.set(path, oid);
  }
  for (const row of query(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])) dirty.add(row.slice(3));
  return { tracked, dirty, paths: new Set([...tracked.keys(), ...dirty]) };
}

export function symbols(root, scopes = [], { budget = 1000, focus = [] } = {}) {
  const { tracked, dirty, paths } = inventory(root, scopes);
  const candidates = [...paths].filter(path => !excluded.test(path));
  const focused = path => focus.some(scope => prefixOf(scope, path));
  const neighbors = new Set(focus.map(dirname));
  const priority = path => focused(path) ? 3 : dirty.has(path) ? 2 : neighbors.has(dirname(path)) ? 1 : 0;
  // A focused lookup reads only named paths/subtrees and their same-directory neighbors.
  const relevant = candidates.filter(path => !focus.length || focused(path) || neighbors.has(dirname(path)));
  relevant.sort((a,b) => priority(b) - priority(a) || a.localeCompare(b));
  const files = relevant.slice(0, maxFiles), parsed = [];
  const coverage = { excluded: paths.size - candidates.length, outsideFocus: candidates.length - relevant.length,
    fileLimit: relevant.length - files.length, byteLimit: 0, unavailable: 0, pathOnly: 0, unsupported: 0, noDeclarations: 0, partialSymbols: 0 };
  const cache = readIndex(root, 'project-map.json', 1);
  let changed = false, remaining = scanBytes, cacheHits = 0, sourceReads = 0, sourceBytes = 0;
  const forget = path => { if (cache.delete(path)) changed = true; };
  for (const path of cache.keys()) if ((!scopes.length || scopes.some(s => prefixOf(s, path))) && !paths.has(path)) forget(path);
  const pathOnly = (path, reason) => { parsed.push({ path, defs: [], words: [], reason }); coverage.pathOnly++; };
  for (const path of files) {
    const abs = join(root, path);
    try {
      const stat = lstatSync(abs, { bigint: true });
      if (!stat.isFile() || realpathSync(abs) !== abs) { forget(path); coverage.unavailable++; continue; }
      const lang = languages.find(item => item.ext.test(path));
      if (!lang) { coverage.unsupported++; pathOnly(path, 'no symbol parser'); continue; }
      const size = Number(stat.size);
      if (size > maxBytes || size > remaining) { coverage.byteLimit++; pathOnly(path, 'scan limit'); continue; }
      remaining -= size;
      const oid = !dirty.has(path) && tracked.get(path);
      const stamp = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':');
      const old = cache.get(path);
      let entry;
      // Git identity alone can miss working edits; timestamps alone can be restored.
      // Trust neither for dirty/untracked entries or ambiguous coarse filesystem times.
      if (old && oid && old.oid === oid && old.stamp === stamp && stat.ino && stat.ctimeNs % 1000000n) {
        entry = old; cacheHits++;
      } else {
        const bytes = readFileSync(abs);
        sourceReads++; sourceBytes += bytes.length;
        if (bytes.includes(0)) { forget(path); pathOnly(path, 'binary'); continue; }
        const hash = createHash('sha256').update(bytes).digest('hex');
        if (old && old.hash === hash) cacheHits++;
        entry = { ...(old?.hash === hash ? old : indexText(bytes.toString('utf8'), lang.defs)), hash, oid: oid || null, stamp };
        if (!old || old.hash !== hash || old.stamp !== stamp || old.oid !== entry.oid) { cache.set(path, entry); changed = true; }
      }
      if (!entry.defs.length) { coverage.noDeclarations++; coverage.pathOnly++; }
      if (entry.truncated) coverage.partialSymbols++;
      parsed.push({ path, ...entry, reason: entry.defs.length ? null : 'no matched declaration' });
    } catch { forget(path); coverage.unavailable++; }
  }
  if (changed) writeIndex(root, 'project-map.json', 1, cache);
  const usage = new Map();
  for (const file of parsed) for (const id of file.words) usage.set(id, (usage.get(id) ?? 0) + 1);
  const ranked = parsed.map(file => {
    const defs = file.defs.map(def => ({ ...def, refs: usage.get(wordId(def.name)) ?? 0 })).sort((a,b) => b.refs - a.refs || a.line - b.line);
    return { ...file, defs, score: defs.reduce((sum, d) => sum + Math.log2(1 + d.refs), 0) };
  }).sort((a,b) => priority(b.path) - priority(a.path) || b.score - a.score || a.path.localeCompare(b.path));
  let shown = 0, size = 0, shownDefs = 0;
  const out = [], limit = budget * 4;
  const push = line => {
    const bytes = Buffer.byteLength(line) + 1;
    if (size + bytes > limit) return false;
    size += bytes; out.push(line); return true;
  };
  for (const file of ranked) {
    if (!push(printable(file.path) + ':' + (file.reason ? ' [path only: ' + file.reason + ']' : ''))) continue;
    shown++;
    for (const def of file.defs) {
      if (!push('  ' + def.line + ': ' + (def.kind ? def.kind + ' ' : '') + def.name)) break;
      shownDefs++;
    }
  }
  const omittedRecords = ranked.length - shown + ranked.reduce((n, file) => n + file.defs.length, 0) - shownDefs;
  return { candidates: candidates.length, files: parsed.length, skipped: candidates.length - parsed.length + coverage.pathOnly,
    shown, coverage, omittedRecords, cacheHits, sourceReads, sourceBytes, text: out.join('\n') };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { budget: { type: 'string' }, focus: { type: 'string', multiple: true }, map: { type: 'string' }, json: { type: 'boolean' } },
  });
  const [command, ...scopes] = positionals;
  const root = gitRoot(process.cwd());
  if (!root) throw new Error('Run inside a Git working tree');
  const rel = path => {
    const local = relative(root, existsSync(path) ? realpathSync(path) : resolve(path));
    if (local === '..' || local.startsWith('../')) throw new Error('Scope outside worktree');
    return local || '.';
  };
  if (command === 'check') {
    const result = checkMap(root, values.map ? resolve(values.map) : undefined, scopes.map(rel));
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    for (const change of result.changes) console.log(`ACTIVE openspec/changes/${change.name} (задачи ${change.done}/${change.total})`);
    if (result.missingMap) return console.log('NOTE .agent/map.md нет: добавь при повторной пользе (формат в deliver-feature/references/memory.md).');
    for (const problem of result.problems) {
      const tail = problem.changed ? `: ${problem.changed.join(', ')}${problem.more ? ` и ещё ${problem.more}` : ''}` : '';
      console.log(`${problem.kind} ${problem.where}${tail}`);
    }
    const flagged = new Set(result.problems.map(problem => problem.entry)).size;
    console.log(`OK ${result.entries.length - flagged}/${result.entries.length} записей актуальны`);
    if (result.problems.length) process.exitCode = 2;
    return;
  }
  if (command === 'archive') {
    if (scopes.length !== 1) throw new Error('Usage: project-map.mjs archive <change-name>');
    const result = archiveChange(root, scopes[0]);
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else if (result.archived) console.log(`ARCHIVED ${result.archived}`);
    else for (const problem of result.problems) console.log(`BLOCKED ${problem}`);
    if (!result.archived) process.exitCode = 2;
    return;
  }
  if (command === 'symbols') {
    const budget = Number(values.budget ?? 1000);
    if (!Number.isInteger(budget) || budget < 50 || budget > 20_000) throw new Error('--budget must be 50..20000 tokens');
    const result = symbols(root, scopes.map(rel), { budget, focus: (values.focus ?? []).map(rel) });
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    console.log(result.text || 'NOTE Определения не найдены.');
    console.log(`# ${result.shown}/${result.candidates} paths; path-only ${result.coverage.pathOnly}, outside focus ${result.coverage.outsideFocus}, skipped for symbols ${result.skipped}, output records omitted ${result.omittedRecords}; lexical hints, budget ~${budget} tokens`);
    return;
  }
  throw new Error('Usage: project-map.mjs check [--map FILE] | archive <change> | symbols [paths...] [--budget N] [--focus PATH]');
}

try {
  main();
} catch (error) {
  console.error('project-map: ' + error.message);
  process.exitCode = 1;
}
