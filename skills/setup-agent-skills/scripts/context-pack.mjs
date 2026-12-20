import { mergeRanges, missingRanges } from './read-ranges.mjs';
import { projectChecks } from './project-checks.mjs';
import { shellQuote } from './affected-checks.mjs';
import { readIndex, writeIndex } from './index-cache.mjs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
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
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw new Error(`Invalid line range in "${spec}"`);
    return { kind: 'range', file: rangeMatch[1], start, end };
  }
  const lineMatch = /^(.*):(\d+)$/.exec(spec);
  if (lineMatch) {
    const line = Number(lineMatch[2]);
    if (!Number.isSafeInteger(line) || line < 1) throw new Error(`Invalid line number in "${spec}"`);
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
        });
        break;
      }
    }
  }
  return symbols;
}

function findRelatedTests(root, relFile, listing) {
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
      if (!listing.has(absDir)) listing.set(absDir, readdirSync(absDir, { withFileTypes: true }));
      entries = listing.get(absDir);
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

// Commands are data, never shell snippets assembled from a module path.
function findChecks(root, relFiles, explicit) {
  if (explicit) return { checks: [{ cwd: '.', command: explicit }], missing: 0 };
  try {
    const contract = projectChecks(root, relFiles, shellQuote);
    if (contract) return { checks: contract.full, missing: contract.uncovered.length };
  } catch { return { checks: [], missing: relFiles.length }; }
  let modules = [];
  try {
    const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
    // Read current ancestor markers for these targets once. stack.json is an orientation
    // snapshot (possibly scoped, edited, or from a different branch), not evidence.
    const output = execFileSync(process.execPath, [detector, '--checks-only', '--', ...relFiles], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, maxBuffer: 1024 * 1024,
    });
    modules = JSON.parse(output).modules;
  } catch { /* Unknown is safer than a stale or borrowed command. */ }
  const checks = new Map();
  let missing = 0;
  for (const file of relFiles) {
    const mod = modules.filter(m => m.path === '.' || file.startsWith(m.path + '/'))
      .sort((a, b) => Number(a.path === '.') - Number(b.path === '.') || b.path.length - a.path.length)[0];
    const command = mod?.inferredPythonRunner || mod?.unresolvedCI?.length ? null : mod?.checks?.[0];
    if (typeof command === 'string' && command) checks.set(mod.path, { cwd: mod.path, command });
    else missing++;
  }
  return { checks: [...checks.values()], missing };
}

// Count complete records/lines, not an estimated number of model tokens.
// Trial serialization includes JSON escaping, non-ASCII, headers and the final LF.
function emitWithin(maxBytes, units, render) {
  const size = value => Buffer.byteLength(value, 'utf8') + 1;
  const full = render(units);
  if (size(full) <= maxBytes) { console.log(full); return; }
  let lo = 0;
  let hi = units;
  let output = render(0);
  if (size(output) > maxBytes) throw new Error('Required fields exceed --max-bytes; split targets or increase the budget');
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = render(mid);
    if (size(candidate) <= maxBytes) { lo = mid; output = candidate; }
    else hi = mid - 1;
  }
  console.log(output);
}

function formatLines(lines, start, end) {
  const width = String(end).length;
  const out = [];
  for (let n = start; n <= end; n++) {
    out.push(`${String(n).padStart(width, ' ')}| ${lines[n - 1]}`);
  }
  return out.join('\n');
}

// Line/range targets need no symbol index: read at most one block past the last
// requested LF. Summary/symbol discovery requires a complete, bounded source.
function readTarget(path, until, allowed) {
  const size = statSync(path).size;
  if (until === Infinity && size > allowed) throw new Error('Source scan limit exceeded; use explicit line ranges or split targets');
  const chunks = [];
  let got = 0, lines = 0;
  const fd = openSync(path, 'r');
  try {
    while (got < size) {
      const room = Math.min(16384, size - got, allowed - got);
      if (room <= 0) throw new Error('Source scan limit exceeded before target; narrow or split targets');
      const buf = Buffer.allocUnsafe(room), n = readSync(fd, buf, 0, room);
      if (!n) break;
      got += n;
      if (until !== Infinity) for (let i = 0; i < n; i++) if (buf[i] === 10 && ++lines === until) {
        chunks.push(buf.subarray(0, i + 1));
        return { bytes: Buffer.concat(chunks), got, endsAtRequestedLF: true };
      }
      chunks.push(buf.subarray(0, n));
    }
  } finally { closeSync(fd); }
  return { bytes: Buffer.concat(chunks), got };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: 'string' },
      context: { type: 'string', default: '15' },
      'max-lines': { type: 'string', default: '120' },
      'max-bytes': { type: 'string', default: '16384' },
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
    throw new Error('Usage: node context-pack.mjs [--cwd DIR] [--context N] [--max-lines M] [--max-bytes B] [--json] [--card --goal TEXT] <target>...');
  }

  const contextLines = Number(values.context);
  const maxLines = Number(values['max-lines']);
  if (!Number.isSafeInteger(contextLines) || contextLines < 0) throw new Error('--context must be >= 0');
  if (!Number.isSafeInteger(maxLines) || maxLines < 1) throw new Error('--max-lines must be >= 1');

  const maxBytes = Number(values['max-bytes']);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('--max-bytes must be a positive safe integer');

  const baseDir = resolve(values.cwd ?? process.cwd());
  const root = projectRoot(baseDir);
  const cache = readIndex(root, 'context-pack.json', 3);
  let cacheDirty = false;
  let cacheHits = 0;

  const items = [];
  const relFiles = new Set();

  const lineStart = n => Math.max(1, n - Math.min(contextLines, Math.floor((maxLines - 1) / 2)));
  const files = new Map();
  const targets = [...new Set(positionals)].map(spec => {
    const target = parseTarget(spec);
    const { real, rel } = resolveProjectFile(root, baseDir, target.file);
    relFiles.add(rel);
    const until = target.kind === 'range' ? Math.min(target.end, target.start + maxLines - 1)
      : target.kind === 'line' ? Math.min(target.line + contextLines, lineStart(target.line) + maxLines - 1) : Infinity;
    files.set(rel, { until: Math.max(files.get(rel)?.until ?? 0, until), real });
    return { spec, target, rel };
  });
  let sourceBytes = 0;
  for (const [rel, { until, real }] of files) {
    const { bytes, got, endsAtRequestedLF } = readTarget(real, until, Math.min(8 * 1024 * 1024, 32 * 1024 * 1024 - sourceBytes));
    sourceBytes += got;
    const lines = bytes.toString('utf8').split(/\r?\n/);
    if (endsAtRequestedLF) lines.pop();
    let symbols = [];
    if (until === Infinity) {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const cached = cache.get(rel);
      if (cached?.sha256 === sha256 && Array.isArray(cached.symbols)) {
        symbols = cached.symbols; cacheHits++;
      } else {
        symbols = extractSymbols(lines);
        cache.set(rel, { sha256, symbols });
        cacheDirty = true;
      }
    }
    files.set(rel, { lines, symbols: symbols.map(s => ({ ...s, signature: lines[s.line - 1]?.trim().slice(0, 120) ?? '' })) });
  }
  for (const { spec, target, rel } of targets) {
    const { lines, symbols } = files.get(rel);

    if ((target.start ?? target.line ?? 0) > lines.length) throw new Error('Target is beyond end of file: ' + spec);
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
      const start = lineStart(target.line);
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
        symbol: target.symbol, match: idx === -1 ? 'text-only' : 'declaration-hint',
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
        symbols: symbols.slice(0, maxLines),
        ...(symbols.length > maxLines ? { omittedSymbols: symbols.length - maxLines } : {}),
        snippet,
      });
    }
  }

  if (cacheDirty) writeIndex(root, 'context-pack.json', 3, cache);

  const listing = new Map();
  const relatedTests = [...new Set([...relFiles].flatMap(rel => findRelatedTests(root, rel, listing)))].sort();
  const { checks, missing } = findChecks(root, [...relFiles], values.check);
  // Keep the legacy string safe to execute from the root; expose nested checks as structured records.
  const checkCommand = !missing && checks.length === 1 && checks[0].cwd === '.' ? checks[0].command : null;
  const checkLabel = checks.map(c => c.cwd === '.' ? c.command : `[cwd: ${c.cwd}] ${c.command}`).join('; ')
    + (missing ? `${checks.length ? '; ' : ''}unknown for ${missing} target file(s)` : '');
  const isCard = values.card && !values.json;
  let selected = items;
  if (isCard) {
    const seen = new Map();
    selected = items.flatMap(item => {
      if (!item.start) return [item];
      const ranges = seen.get(item.file) ?? [];
      const next = [item.start, item.end];
      seen.set(item.file, mergeRanges(ranges, next));
      return missingRanges(ranges, next).map(([start, end]) => ({
        file: item.file, start, end, snippet: values.embed ? formatLines(files.get(item.file).lines, start, end) : '',
      }));
    });
  }
  const label = item => item.start ? `${item.file}:${item.start}-${item.end}` : item.file;
  const cardHeader = isCard ? [
    `GOAL: ${values.goal ?? '<опишите ожидаемый результат в одну строку>'}`,
    `CWD: ${root}`, `FILES: ${selected.map(label).join(', ')}`,
    `CONTRACTS: ${values.contracts ?? '<готовые входы, инварианты и ограничения>'}`,
    `DO NOT: ${values.forbid ?? 'не читать лишние файлы, не менять код вне FILES'}`,
    `CHECK: ${checkLabel || '<целевая команда проверки>'}`,
    'REPORT: STATUS / CHANGED / EVIDENCE / BLOCKER (<= 10 строк)',
  ] : [];
  const groups = isCard && !values.embed ? [] : selected.map(item => ({ item, rows: item.snippet.split('\n') }));
  const units = groups.reduce((n, g) => n + 1 + g.rows.length, relatedTests.length);
  const clipped = groups.reduce((n, g) => n + (g.item.omittedSymbols ?? 0), 0);
  emitWithin(maxBytes, units, count => {
    let left = count;
    const shown = [];
    for (const { item, rows } of groups) {
      if (left-- <= 0) break;
      const n = Math.min(left, rows.length);
      left -= n;
      shown.push({
        ...item, snippet: rows.slice(0, n).join('\n'),
        ...(item.symbols ? { symbols: item.symbols.slice(0, n) } : {}),
        ...(n < rows.length ? { omittedLines: rows.length - n } : {}),
      });
    }
    const tests = relatedTests.slice(0, Math.max(left, 0));
    const omitted = units - count; // optional target headers, snippet lines and related test paths
    if (values.json) return JSON.stringify({
      root, items: shown, relatedTests: tests, checkCommand, checks, uncheckedFiles: missing, cacheHits, sourceBytes,
      ...(omitted ? { omitted } : {}),
    });
    const output = [...cardHeader];
    if (isCard && values.embed && shown.length) output.push('', '--- CONTEXT (не перечитывай показанные строки с диска) ---');
    for (const item of shown) {
      const header = item.start ? label(item) : `${item.file} (${item.lineCount} lines${isCard ? ', signatures' : ''})`;
      output.push(isCard ? '### ' + header : '=== ' + header + ' ===', item.snippet);
    }
    if (tests.length) output.push(`RELATED TESTS: ${tests.join(', ')}`);
    if (!isCard && checkLabel) output.push('CHECK: ' + checkLabel);
    if (omitted || clipped) output.push(`OMITTED: ${omitted} output records; ${clipped} symbols above --max-lines. Narrow targets or raise limits.`);
    return output.join('\n');
  });

}

try {
  main();
} catch (error) {
  console.error(`context-pack: ${error.message}`);
  process.exitCode = 1;
}
