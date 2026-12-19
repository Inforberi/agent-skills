// Project memory helpers.
//   check            — verify .agent/map.md entries: path exists and is unchanged since its recorded commit.
//   archive <name>   — validate a finished openspec/changes/<name> (tasks done, deltas merged) and move it to the archive.
//   symbols [paths]  — ranked definitions (repo-map style) fitted to a token budget, for orientation without reading files.
import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { relative, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { changedPaths, gitRoot } from './worktree.mjs';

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
  { ext: /\.go$/, defs: [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, /^type\s+([A-Za-z_]\w*)/, /^(?:var|const)\s+([A-Z]\w*)/] },
  { ext: /\.(?:[cm]?[jt]sx?)$/, defs: [
    /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/,
    /^(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  ] },
  { ext: /\.py$/, defs: [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^class\s+([A-Za-z_]\w*)/] },
  { ext: /\.rs$/, defs: [/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type|const|mod)\s+([A-Za-z_]\w*)/, /^impl(?:<[^>]*>)?\s+(?:[\w:]+\s+for\s+)?([A-Za-z_]\w*)/] },
];
const skip = /(?:^|\/)(?:node_modules|vendor|dist|build|target|\.next|coverage|generated|__generated__|testdata|fixtures?)\/|\.(?:pb|gen|min)\.\w+$|_gen\.go$|\.d\.ts$/;
const maxFiles = 4000;
const maxBytes = 256 * 1024;

export function symbols(root, scopes = [], { budget = 1000, focus = [] } = {}) {
  const listed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...(scopes.length ? scopes : ['.'])]);
  if (listed === null) throw new Error('git ls-files failed');
  const focused = path => focus.some(prefix => path === prefix || path.startsWith(prefix.replace(/\/?$/, '/')));
  const dirty = new Set(changedPaths(root) ?? []);
  const nearby = new Set([...focus, ...dirty].map(dirname));
  const priority = path => focused(path) ? 3 : dirty.has(path) ? 2 : nearby.has(dirname(path)) ? 1 : 0;
  const candidates = listed.split('\0').filter(path => path && !skip.test(path) && languages.some(lang => lang.ext.test(path)));
  const files = candidates.map(path => ({ path, rank: priority(path) })).sort((a,b) => b.rank - a.rank)
    .slice(0, maxFiles).map(item => item.path);
  const parsed = [];
  let remaining = 32 * 1024 * 1024;
  for (const path of files) {
    const abs = join(root, path);
    let text;
    try {
      const stat = lstatSync(abs);
      if (!stat.isFile() || stat.size > maxBytes || stat.size > remaining) continue;
      remaining -= stat.size;
      text = readFileSync(abs, 'utf8');
    } catch { continue; }
    const lang = languages.find(item => item.ext.test(path));
    const defs = [];
    text.split(/\r?\n/).forEach((line, index) => {
      for (const pattern of lang.defs) {
        const name = pattern.exec(line)?.[1];
        if (name && name.length > 2) {
          defs.push({ name, line: index + 1, text: line.trim().replace(/\s*\{\s*$/, '').slice(0, 110) });
          break;
        }
      }
    });
    parsed.push({ path, defs, words: new Set(text.match(/[A-Za-z_$][\w$]{2,}/g) ?? []) });
  }
  const definedIn = new Map();
  for (const file of parsed) for (const def of file.defs) {
    if (!definedIn.has(def.name)) definedIn.set(def.name, new Set());
    definedIn.get(def.name).add(file.path);
  }
  const usage = new Map();
  for (const file of parsed) for (const word of file.words) {
    const owners = definedIn.get(word);
    if (!owners) continue;
    const count = owners.size - Number(owners.has(file.path));
    if (count) usage.set(word, (usage.get(word) ?? 0) + count);
  }
  const focusNames = new Set(parsed.filter(file => focused(file.path)).flatMap(file => file.defs.map(def => def.name)));
  const focusWords = [...focusNames];
  const ranked = parsed.filter(file => file.defs.length).map(file => {
    const defs = file.defs.map(def => ({ ...def, refs: usage.get(def.name) ?? 0 })).sort((a, b) => b.refs - a.refs || a.line - b.line);
    let score = defs.reduce((sum, def) => sum + Math.log2(2 + def.refs), 0);
    if (focused(file.path)) score *= 4;
    else if (focusWords.some(name => file.words.has(name))) score *= 2;
    return { path: file.path, defs, score };
  }).sort((a, b) => priority(b.path) - priority(a.path) || b.score - a.score || a.path.localeCompare(b.path));

  const limit = budget * 4;
  const out = [];
  let size = 0;
  for (const file of ranked) {
    const header = `${file.path}:`;
    if (size + header.length + 1 > limit) break;
    out.push(header);
    size += header.length + 1;
    for (const def of file.defs) {
      const row = `  ${def.line}: ${def.text}`;
      if (size + row.length + 1 > limit) break;
      out.push(row);
      size += row.length + 1;
    }
  }
  return { candidates: candidates.length, skipped: candidates.length - parsed.length, files: parsed.length, shown: out.filter(line => !line.startsWith(' ')).length, text: out.join('\n') };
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
    console.log(`# ${result.shown}/${result.files} файлов, пропущено ${result.skipped}, бюджет ~${budget} токенов`);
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
