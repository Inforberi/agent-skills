import { mergeRanges, missingRanges } from './read-ranges.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

function projectRoot(startDir) {
  try {
    return realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: startDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).replace(/\r?\n$/, ''));
  } catch {
    return realpathSync(resolve(startDir));
  }
}

function insideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function resolveProjectFile(root, baseDir, rawPath) {
  const abs = resolve(baseDir, rawPath);
  if (!existsSync(abs)) throw new Error(`File not found: ${rawPath}`);
  const real = realpathSync(abs);
  if (!insideRoot(root, real)) throw new Error(`Path escapes project root: ${rawPath}`);
  if (!statSync(real).isFile()) throw new Error(`Expected a regular file: ${rawPath}`);
  return { real, rel: relative(root, real).split(sep).join('/') };
}

function parseTarget(spec) {
  const rangeMatch = /^(.*):(\d+)-(\d+)$/.exec(spec);
  if (rangeMatch) {
    const start = Number(rangeMatch[2]);
    const end = Number(rangeMatch[3]);
    if (start < 1 || end < start) throw new Error(`Invalid line range in "${spec}"`);
    return { kind: 'range', file: rangeMatch[1], start, end };
  }
  const lineMatch = /^(.*):(\d+)$/.exec(spec);
  if (lineMatch) {
    const line = Number(lineMatch[2]);
    if (line < 1) throw new Error(`Invalid line number in "${spec}"`);
    return { kind: 'line', file: lineMatch[1], line };
  }
  const symbolMatch = /^(.*)#([A-Za-z_][\w.$]*)$/.exec(spec);
  if (symbolMatch) {
    return { kind: 'symbol', file: symbolMatch[1], symbol: symbolMatch[2] };
  }
  return { kind: 'summary', file: spec };
}

const symbolPatterns = [
  /^\s*(?:(?:public|private|internal|open|override|static|suspend|protected|final|async|mutating|local)\s+)*(?:fun|func|function|defmodule|defp|fn|sub)\s+([\w$]+)\b/,
  /^\s*(?:public|private|protected|internal)\s+(?:(?:static|final|override|async|virtual)\s+)*[\w.<>,?[\]]+\s+(\w+)\s*\(/,
  /^\s*(?:public|private|internal|open|final|data|abstract)\s+(?:class|interface|enum|struct|protocol|record)\s+(\w+)/,
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/,
  /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:export\s+)?(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)\b/,
  /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/,
  /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*class\s+([A-Za-z_]\w*)\b/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl)\s+([A-Za-z_]\w*)\b/,
];

function extractSymbols(lines) {
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pattern of symbolPatterns) {
      const match = pattern.exec(line);
      if (match) {
        symbols.push({
          name: match[1],
          line: i + 1,
          signature: line.trim().slice(0, 120),
        });
        break;
      }
    }
  }
  return symbols;
}

function loadCache(cacheFile) {
  if (!existsSync(cacheFile)) return { version: 2, files: {} };
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (parsed?.version === 2 && parsed.files && typeof parsed.files === 'object') return parsed;
  } catch {
    // Ignore corrupt cache
  }
  return { version: 2, files: {} };
}

function saveCache(root, cache) {
  const dir = join(root, '.agent', 'cache');
  mkdirSync(dir, { recursive: true });
  const draft = mkdtempSync(join(dir, '.cp-'));
  const tmp = join(draft, 'context-pack.json');
  try {
    writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n', 'utf8');
    renameSync(tmp, join(dir, 'context-pack.json'));
  } finally {
    try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(draft);
  }
}

function findRelatedTests(root, relFile) {
  const dir = dirname(relFile);
  const ext = extname(relFile);
  const base = basename(relFile, ext);
  const stems = new Set([base]);
  const candidates = new Set();
  const dirs = new Set([dir, 'scripts', 'test', 'tests'].map(d => (d === '.' ? '' : d)));

  for (const candidateDir of dirs) {
    const absDir = candidateDir ? join(root, candidateDir) : root;
    if (!existsSync(absDir)) continue;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const isTest = /\.(?:test|spec)\.[^.]+$/i.test(name) || /_test\.[^.]+$/i.test(name) || /^test_[^.]+/i.test(name);
      if (!isTest) continue;
      for (const stem of stems) {
        if (name.startsWith(stem + '.') || name.startsWith(stem + '_test') || name.startsWith('test_' + stem)) {
          candidates.add(candidateDir ? `${candidateDir}/${name}` : name);
        }
      }
    }
  }
  return [...candidates].sort();
}

function findCheckCommand(root, relFiles, explicitCheck) {
  if (explicitCheck) return explicitCheck;
  const stackFile = join(root, '.agent', 'stack.json');
  if (!existsSync(stackFile)) return null;
  try {
    const stack = JSON.parse(readFileSync(stackFile, 'utf8'));
    const modules = Array.isArray(stack.modules) ? stack.modules : [];
    const selected = new Set();
    for (const rel of relFiles) {
      const match = modules.filter(mod => mod.path === '.' || rel.startsWith(mod.path + '/'))
        .sort((a, b) => b.path.length - a.path.length)[0];
      if (!match?.checks?.length) return null;
      selected.add(match);
    }
    if (selected.size !== 1) return null;
    const [mod] = selected;
    return mod.path === '.' ? mod.checks[0] : null;
  } catch {
    return null;
  }
}

function formatLines(lines, start, end) {
  const width = String(end).length;
  const out = [];
  for (let n = start; n <= end; n++) {
    out.push(`${String(n).padStart(width, ' ')}| ${lines[n - 1]}`);
  }
  return out.join('\n');
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: 'string' },
      context: { type: 'string', default: '15' },
      'max-lines': { type: 'string', default: '120' },
      json: { type: 'boolean' },
      card: { type: 'boolean' },
      embed: { type: 'boolean' },
      goal: { type: 'string' },
      check: { type: 'string' },
      contracts: { type: 'string' },
      forbid: { type: 'string' },
    },
  });

  if (!positionals.length) {
    throw new Error('Usage: node context-pack.mjs [--cwd DIR] [--context N] [--max-lines M] [--json] [--card --goal TEXT] <target>...');
  }

  const contextLines = Number(values.context);
  const maxLines = Number(values['max-lines']);
  if (!Number.isInteger(contextLines) || contextLines < 0) throw new Error('--context must be >= 0');
  if (!Number.isInteger(maxLines) || maxLines < 1) throw new Error('--max-lines must be >= 1');

  const baseDir = resolve(values.cwd ?? process.cwd());
  const root = projectRoot(baseDir);
  const cacheFile = join(root, '.agent', 'cache', 'context-pack.json');
  const cache = loadCache(cacheFile);
  let cacheDirty = false;
  let cacheHits = 0;

  const items = [];
  const relFiles = new Set();

  const files = new Map();
  for (const spec of new Set(positionals)) {
    const target = parseTarget(spec);
    const { real, rel } = resolveProjectFile(root, baseDir, target.file);
    relFiles.add(rel);
    if (!files.has(rel)) {
      const stat = statSync(real);
      const cached = cache.files[rel];
      const raw = readFileSync(real, 'utf8');
      const sha256 = createHash('sha256').update(raw).digest('hex');
      const lines = raw.split(/\r?\n/);

      let symbols;
      if (cached && cached.sha256 === sha256 && cached.size === stat.size) {
        symbols = cached.symbols;
        cacheHits += 1;
      } else {
        symbols = extractSymbols(lines);
        cache.files[rel] = { sha256, size: stat.size, lineCount: lines.length, symbols };
        cacheDirty = true;
      }
      files.set(rel, { lines, symbols });
    }
    const { lines, symbols } = files.get(rel);

    if (target.kind === 'range') {
      const start = Math.max(1, target.start);
      const end = Math.min(lines.length, target.end, start + maxLines - 1);
      items.push({
        target: spec,
        file: rel,
        kind: 'range',
        start,
        end,
        snippet: formatLines(lines, start, end),
      });
    } else if (target.kind === 'line') {
      const start = Math.max(1, target.line - contextLines);
      const end = Math.min(lines.length, target.line + contextLines, start + maxLines - 1);
      items.push({
        target: spec,
        file: rel,
        kind: 'line',
        start,
        end,
        snippet: formatLines(lines, start, end),
      });
    } else if (target.kind === 'symbol') {
      const idx = symbols.findIndex(s => s.name === target.symbol);
      if (idx !== -1 && symbols.some((s, i) => i !== idx && s.name === target.symbol)) {
        throw new Error(`Ambiguous symbol ${target.symbol} in ${rel}. Specify a line range.`);
      }
      let start;
      let end;
      if (idx !== -1) {
        start = Math.max(1, symbols[idx].line - 2);
        const nextLine = symbols[idx + 1]?.line ?? lines.length + 1;
        end = Math.min(lines.length, Math.max(start + contextLines, nextLine - 1), start + maxLines - 1);
      } else {
        const hitIndex = lines.findIndex(line => line.includes(target.symbol));
        if (hitIndex >= 0 && lines.some((line,i) => i > hitIndex && line.includes(target.symbol))) {
          throw new Error(`Multiple matches for ${target.symbol} in ${rel}. Specify a line range.`);
        }
        if (hitIndex === -1) throw new Error(`Symbol "${target.symbol}" not found in ${rel}`);
        start = Math.max(1, hitIndex + 1 - contextLines);
        end = Math.min(lines.length, hitIndex + 1 + contextLines, start + maxLines - 1);
      }
      items.push({
        target: spec,
        file: rel,
        kind: 'symbol',
        symbol: target.symbol,
        start,
        end,
        snippet: formatLines(lines, start, end),
      });
    } else {
      const summaryLines = symbols.slice(0, maxLines).map(s => `${s.line}: ${s.signature}`);
      const snippet = summaryLines.length
        ? summaryLines.join('\n')
        : formatLines(lines, 1, Math.min(lines.length, 20, maxLines));
      items.push({
        target: spec,
        file: rel,
        kind: 'summary',
        lineCount: lines.length,
        symbols,
        snippet,
      });
    }
  }

  if (cacheDirty) saveCache(root, cache);

  const relatedTests = [...new Set([...relFiles].flatMap(rel => findRelatedTests(root, rel)))].sort();
  const checkCommand = findCheckCommand(root, [...relFiles], values.check);

  if (values.json) {
    console.log(JSON.stringify({ root, items, relatedTests, checkCommand, cacheHits }, null, 2));
    return;
  }

  if (values.card) {
    const seen = new Map();
    const card = items.flatMap(item => {
      if (!item.start) return [item];
      const ranges = seen.get(item.file) ?? [];
      const next = [item.start, item.end];
      seen.set(item.file, mergeRanges(ranges, next));
      return missingRanges(ranges, next).map(([start, end]) => ({
        file: item.file, start, end, snippet: values.embed && formatLines(files.get(item.file).lines, start, end),
      }));
    });
    const fileSpecs = card.map(item => (item.start ? `${item.file}:${item.start}-${item.end}` : item.file));
    const linesOut = [
      `GOAL: ${values.goal ?? '<опишите ожидаемый результат в одну строку>'}`,
      `CWD: ${root}`,
      `FILES: ${fileSpecs.join(', ')}`,
      `CONTRACTS: ${values.contracts ?? '<готовые входы, инварианты и ограничения>'}`,
      `DO NOT: ${values.forbid ?? 'не читать лишние файлы, не менять код вне FILES'}`,
      `CHECK: ${checkCommand ?? '<целевая команда проверки>'}`,
      'REPORT: STATUS / CHANGED / EVIDENCE / BLOCKER (<= 10 строк)',
    ];
    if (relatedTests.length) linesOut.push(`RELATED TESTS: ${relatedTests.join(', ')}`);
    if (values.embed) {
      linesOut.push('', '--- CONTEXT (встроено; не перечитывай эти диапазоны с диска) ---');
      for (const item of card) {
        linesOut.push(`### ${item.file}${item.start ? `:${item.start}-${item.end}` : ` (${item.lineCount} lines, signatures)`}`);
        linesOut.push(item.snippet);
      }
    }
    console.log(linesOut.join('\n'));
    return;
  }

  for (const item of items) {
    console.log(`=== ${item.file}${item.start ? `:${item.start}-${item.end}` : ` (${item.lineCount} lines)`} ===`);
    console.log(item.snippet);
  }
  if (relatedTests.length) console.log(`RELATED TESTS: ${relatedTests.join(', ')}`);
  if (checkCommand) console.log(`CHECK: ${checkCommand}`);
}

try {
  main();
} catch (error) {
  console.error(`context-pack: ${error.message}`);
  process.exitCode = 1;
}
