import { writeAgentJson } from './worktree.mjs';
import { sessionKey } from './task-state.mjs';
import { coverage, lineHash, readLedger, recordRead, mergeRanges, missingRanges } from './read-ranges.mjs';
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
function findChecks(root, relFiles) {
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

const sourceFileLimit = 8 * 1024 * 1024, sourceBatchLimit = 32 * 1024 * 1024;
class SourceScanLimit extends Error {
  constructor(got, allowed) {
    super('Source scan limit exceeded');
    this.got = got;
    this.allowed = allowed;
  }
}

// Line/range targets need no symbol index: read at most one block past the last
// requested LF. Summary/symbol discovery requires a complete, bounded source.
function readTarget(path, until, allowed) {
  const size = statSync(path).size;
  if (until === Infinity && size > allowed) throw new SourceScanLimit(0, allowed);
  const chunks = [];
  let got = 0, lines = 0;
  const fd = openSync(path, 'r');
  try {
    while (got < size) {
      const room = Math.min(16384, size - got, allowed - got);
      if (room <= 0) throw new SourceScanLimit(got, allowed);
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
      'read-missing': { type: 'boolean' },
      session: { type: 'string' }, agent: { type: 'string' }, epoch: { type: 'string' },
      write: { type: 'string', multiple: true }, ack: { type: 'string', multiple: true },
      goal: { type: 'string' },
      check: { type: 'string' },
      contracts: { type: 'string' },
      forbid: { type: 'string' },
    },
  });

  if (!positionals.length) {
    throw new Error('Usage: node context-pack.mjs [--cwd DIR] [--context N] [--max-lines M] [--max-bytes B] [--json] [--card --goal TEXT --write FILE] [--check COMMAND|none] [--read-missing --session ID [--agent ID] --epoch ID [--ack TOKEN]] <target>...\n--check declares a command; it does not authorize running it. Discovered checks are suggestions.');
  }

  if (values['read-missing'] && values.card && !values.embed && !values.json) throw new Error('--read-missing needs actual lines, not a references-only card');
  const isCard = values.card && !values.json;
  const references = isCard && !values.embed;
  const contextLines = Number(values.context);
  const maxLines = Number(values['max-lines']);
  if (!Number.isSafeInteger(contextLines) || contextLines < 0) throw new Error('--context must be >= 0');
  if (!Number.isSafeInteger(maxLines) || maxLines < 1) throw new Error('--max-lines must be >= 1');

  const maxBytes = Number(values['max-bytes']);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('--max-bytes must be a positive safe integer');

  const baseDir = resolve(values.cwd ?? process.cwd());
  const root = projectRoot(baseDir);
  const useLedger = Boolean(values['read-missing']);
  const key = sessionKey({ session_id: values.session, agent_id: values.agent });
  if (useLedger && (!key || !values.epoch || values.epoch.length > 256)) {
    throw new Error('--read-missing requires a valid --session and --epoch; pass --agent for a child recipient');
  }
  let ledger = useLedger ? readLedger(root, key, values.epoch) : null;
  const acks = values.ack ?? [];
  if (acks.length && !useLedger) throw new Error('--ack is only for --read-missing');
  const pending = acks.map(token => {
    const m = /^(.*):(\d+)-(\d+)@([0-9a-f]{64})$/.exec(token);
    if (!m) throw new Error('Expected --ack FILE:START-END@TAG from a complete, retained snippet');
    return { file:m[1], start:Number(m[2]), end:Number(m[3]), token };
  });
  const ackToken = (file,start,end,lines) => file+':'+start+'-'+end+'@'+lineHash(JSON.stringify(
    ['pack-ack-v1',ledger.worktree,key,ledger.epoch,file,start,end,lines.slice(start-1,end)]));
  let acknowledged = 0;
  const writeScope = [...new Set(values.write ?? [])];
  for (const path of writeScope) {
    if (!path || isAbsolute(path) || path.split(/[\\/]/).includes('..') || /[\r\n]/.test(path)) {
      throw new Error('--write expects a relative project path');
    }
  }
  let cache; // an exact range never needs the symbol inventory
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
    if (useLedger && target.kind !== 'range') throw new Error('--read-missing expects explicit FILE:START-END targets');
    const until = target.kind === 'range' ? (useLedger ? target.end : Math.min(target.end, target.start + maxLines - 1))
      : target.kind === 'line' ? Math.min(target.line + contextLines, lineStart(target.line) + maxLines - 1) : Infinity;
    const previous = files.get(rel);
    files.set(rel, { until: Math.max(previous?.until ?? 0, until), real,
      refsOnly: references && target.kind === 'range' && (previous?.refsOnly ?? true) });
    return { spec, target, rel };
  });
  let sourceBytes = 0;
  for (const [rel, { until, real, refsOnly }] of files) {
    if (refsOnly) {
      // Validate the path, not its contents: a references-only card cannot attest line existence.
      files.set(rel,{lines:[],symbols:[],known:[],complete:false,unread:true});
      continue;
    }
    let read;
    try {
      read = readTarget(real, until, Math.min(sourceFileLimit, sourceBatchLimit - sourceBytes));
    } catch (error) {
      if (!(error instanceof SourceScanLimit)) throw error;
      sourceBytes += error.got;
      // Do not decode a possibly partial UTF-8/physical line or acknowledge any
      // ranges in an incomplete scan. Other files retain their own coverage.
      files.set(rel, { scanLimit: { bytesRead: error.got, budgetBytes: error.allowed,
        scope: error.allowed < sourceFileLimit ? 'batch' : 'file' } });
      continue;
    }
    const { bytes, got, endsAtRequestedLF } = read;
    sourceBytes += got;
    let text;
    try { text = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(bytes); }
    catch { throw new Error('Source is not valid UTF-8 text: '+rel); }
    if (text.includes('\0')) throw new Error('Binary target is not a text source: '+rel);
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop(); // a final LF terminates a line; it does not add another
    const complete = !endsAtRequestedLF || bytes.length === statSync(real).size;
    const sourceSha256 = complete ? createHash('sha256').update(bytes).digest('hex') : null;
    let symbols = [];
    if (until === Infinity) {
      const sha256 = sourceSha256;
      cache ??= readIndex(root, 'context-pack.json', 3);
      const cached = cache.get(rel);
      if (cached?.sha256 === sha256 && Array.isArray(cached.symbols)) {
        symbols = cached.symbols; cacheHits++;
      } else {
        symbols = extractSymbols(lines);
        cache.set(rel, { sha256, symbols });
        cacheDirty = true;
      }
    }
    const entry = ledger?.files.find(([path]) => path === rel)?.[1];
    let prior = { ranges:[], proofs:[] };
    if (entry) {
      try { prior = coverage(entry, sourceSha256, lines); } catch { /* malformed ledger: read normally */ }
    }
    // Rendering a snippet never records receipt. The recipient may explicitly acknowledge
    // an entire retained snippet on a later call. A stale/foreign token earns no credit.
    for (const {file,start,end,token} of pending) {
      if (file !== rel || ![start,end].every(Number.isSafeInteger) || start < 1 || end < start || end > lines.length ||
          token !== ackToken(rel,start,end,lines)) continue;
      ledger = recordRead(ledger,rel,lines,sourceSha256,prior,[start,end]);
      prior = coverage(ledger.files.at(-1)[1],sourceSha256,lines);
      acknowledged++;
    }
    const known = prior.ranges;
    files.set(rel, { lines, complete, known, sourceSha256, symbols: symbols.map(s => {
      const signature = lines[s.line - 1]?.trim() ?? '';
      return { ...s, signature: signature.length > 120 ? signature.slice(0, 119) + '…' : signature,
        ...(signature.length > 120 ? { partial: true } : {}) };
    }) });
  }
  for (const { spec, target, rel } of targets) {
    const { lines, symbols, scanLimit } = files.get(rel);
    if (scanLimit) {
      const requested = target.kind === 'range' ? [target.start, target.end] :
        target.kind === 'line' ? [Math.max(1, target.line - contextLines),
          Math.min(Number.MAX_SAFE_INTEGER, target.line + contextLines)] : null;
      items.push({ target: spec, file: rel, kind: target.kind, requested,
        ...(target.kind === 'symbol' ? { symbol: target.symbol } : {}), scanLimit });
      continue;
    }

    if (!files.get(rel).unread && (target.start ?? target.line ?? 0) > lines.length) throw new Error('Target is beyond end of file: ' + spec);
    if (target.kind === 'range' || target.kind === 'line') {
      const start = target.start ?? lineStart(target.line);
      const requested = target.kind === 'range' ? [start, target.end] :
        [Math.max(1, target.line - contextLines), Math.min(Number.MAX_SAFE_INTEGER, target.line + contextLines)];
      if (target.kind === 'line' && files.get(rel).complete) requested[1] = Math.min(lines.length, requested[1]);
      const end = Math.min(lines.length, requested[1], useLedger ? Infinity : start + maxLines - 1);
      items.push({ target: spec, file: rel, kind: target.kind, requested, start, end });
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
        end = Math.min(lines.length, Math.max(start + contextLines, nextLine - 1));
      } else {
        const hitIndex = lines.findIndex(line => line.includes(target.symbol));
        if (hitIndex >= 0 && lines.some((line,i) => i > hitIndex && line.includes(target.symbol))) {
          throw new Error(`Multiple matches for ${target.symbol} in ${rel}. Specify a line range.`);
        }
        if (hitIndex === -1) throw new Error(`Symbol "${target.symbol}" not found in ${rel}`);
        start = Math.max(1, hitIndex + 1 - contextLines);
        end = Math.min(lines.length, hitIndex + 1 + contextLines);
      }
      items.push({
        target: spec,
        file: rel,
        kind: 'symbol',
        symbol: target.symbol, match: idx === -1 ? 'text-only' : 'declaration-hint',
        start,
        end: Math.min(end, start + maxLines - 1), requested: [start, end],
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
        lineCount: lines.length, total: symbols.length || lines.length,
        symbols: symbols.slice(0, maxLines),
        ...(symbols.length > maxLines ? { omittedSymbols: symbols.length - maxLines } : {}),
        snippet,
      });
    }
  }

  if (acknowledged) writeAgentJson(root, `read-ledger-${key}.json`, ledger);
  if (acks.length !== acknowledged) console.error('context-pack: stale or out-of-scope acknowledgements ignored: '+(acks.length-acknowledged));
  if (cacheDirty) writeIndex(root, 'context-pack.json', 3, cache);

  // CHECK is a caller declaration, not a grant. A repository can suggest checks, never assign them.
  // JSON retains cwd/argv in checks for planners; checkCommand is null unless the caller named a command.
  const explicit = values.check;
  const noCheck = explicit !== undefined && (!explicit.trim() || explicit.trim().toLowerCase() === 'none');
  const listing = new Map();
  // A delta read or explicit no-check request needs no incidental test discovery.
  const relatedTests = useLedger || noCheck ? [] : [...new Set([...relFiles].flatMap(rel => findRelatedTests(root, rel, listing)))].sort();
  const checkCommand = noCheck ? null : explicit ?? null;
  const { checks, missing } = checkCommand !== null ? { checks: [{ cwd: '.', command: checkCommand }], missing: 0 }
    : noCheck || useLedger ? { checks: [], missing: relFiles.size } : findChecks(root, [...relFiles]);
  const checkSource = checkCommand !== null ? 'declared' : checks.length ? 'candidate' : 'none';
  const candidates = checkSource === 'candidate' ? checks.map(c =>
    c.cwd === '.' ? c.command : `[cwd: ${c.cwd}] ${c.command}`).join('; ') : '';
  const checkFields = [`CHECK: ${checkCommand ?? 'none'}`];
  if (checkSource === 'declared') checkFields.push('CHECK AUTHORITY: requires user permission');
  else if (!noCheck && !useLedger && (candidates || missing)) checkFields.push('CHECK CANDIDATES (not authorized): ' + candidates
    + (missing ? `${candidates ? '; ' : ''}unknown for ${missing} target file(s)` : ''));
  // The selection and overlap subtraction are the same in JSON, text and cards.
  // Immutable references/summary hints are not source-text delivery receipts.
  const selected = [], used = new Map(), summarySeen = new Set();
  for (const item of references ? [] : items) {
    if (item.scanLimit) continue;
    if (!item.requested) {
      if (!summarySeen.has(item.file)) selected.push(item);
      summarySeen.add(item.file);
      continue;
    }
    let previous = used.get(item.file) ?? files.get(item.file).known;
    let left = maxLines;
    for (const [a,b] of missingRanges(previous, [item.start,item.end])) {
      if (!left) break;
      const end = Math.min(b, a + left - 1);
      selected.push({ ...item, start:a, end, snippet: formatLines(files.get(item.file).lines, a, end) });
      previous = mergeRanges(previous, [a,end]);
      left -= end-a+1;
    }
    used.set(item.file, previous);
  }
  const label = item => item.start ? `${item.file}:${item.start}-${item.end}` : item.file;
  const groups = references ? [] : selected.map(item => ({ item, rows: item.snippet === '' ? [] : item.snippet.split('\n') }));
  const units = groups.reduce((n, g) => n + 1 + g.rows.length, relatedTests.length);
  const clipped = items.reduce((n, item) => n + (item.omittedSymbols ?? 0), 0);
  const refs = items.filter((item,i,all) => all.findIndex(x=>x.file === item.file && x.symbol === item.symbol && String(x.requested) === String(item.requested))===i);
  const rangeLabel = ranges => ranges.map(([a,b]) => a+'-'+b).join(',') || '-';
  const intersect = (ranges,[start,end]) => ranges.filter(([a,b])=>a<=end && b>=start).map(([a,b])=>[Math.max(a,start),Math.min(b,end)]);
  emitWithin(maxBytes, units, count => {
    let left = count;
    const shown = [], emitted = new Map(), summaries = new Map();
    for (const { item, rows } of groups) {
      if (left-- <= 0) break;
      const n = Math.min(left, rows.length);
      left -= n;
      if (item.requested) {
        if (!n) continue;
        const end = item.start + n - 1;
        emitted.set(item.file,mergeRanges(emitted.get(item.file) ?? [],[item.start,end]));
        const {requested, ...record} = item;
        shown.push({...record,end,snippet:rows.slice(0,n).join('\n'),
          ...(useLedger ? {ack:ackToken(item.file,item.start,end,files.get(item.file).lines)} : {})});
      } else {
        summaries.set(item.file,n);
        const {total,...record} = item;
        shown.push({...record,symbols:item.symbols.slice(0,n),snippet:rows.slice(0,n).join('\n'),
          ...(n < rows.length ? { omittedLines:rows.length-n } : {})});
      }
    }
    const evidence = refs.map(item => {
      if (item.scanLimit) {
        const { scanLimit, requested } = item;
        return { file: item.file, kind: item.kind, status: 'scan-limit',
          ...(item.symbol ? { symbol: item.symbol } : {}), requested,
          delivered: item.kind === 'summary' ? 0 : [], omitted: requested ? [requested] : null, scanLimit,
          next: scanLimit.scope === 'batch'
            ? 'Retry this file in a separate call; if its target is beyond the file scan limit, use a direct range reader.'
            : requested
              ? 'Use a direct range reader (host range read or sed -n with the needed start/end lines and a quoted file path). Retry low-offset targets separately; narrowing a high-offset range does not avoid the prefix scan. No receipt is recorded.'
              : 'Use a scoped text search for relevant line numbers, then a direct range reader or an explicit range within the scan limit.' };
      }
      const { lines, known, sourceSha256 } = files.get(item.file);
      if (!item.requested) {
        const delivered = summaries.get(item.file) ?? 0;
        return {file:item.file,kind:'summary',unit:item.symbols.length ? 'symbol-hints' : 'preview-lines',requested:item.total,delivered,omitted:item.total-delivered,sourceSha256};
      }
      const delivered = intersect(emitted.get(item.file) ?? [],item.requested);
      const available = intersect(known,item.requested);
      const union = delivered.reduce(mergeRanges,available);
      // The digest covers normalized source lines and their positions, not unscanned file bytes.
      const hash = delivered.length && lineHash(JSON.stringify(delivered.map(([a,b])=>[a,lines.slice(a-1,b)])));
      return {file:item.file,...(item.symbol ? {symbol:item.symbol} : {}),requested:item.requested,delivered,omitted:missingRanges(union,item.requested),
        ...(available.length ? {available} : {}), ...(hash ? {linesSha256:hash} : {})};
    });
    const tests = relatedTests.slice(0, Math.max(left, 0));
    const omitted = units - count;
    if (values.json) return JSON.stringify({
      root, items:shown, coverage:evidence, write:writeScope, relatedTests:tests, checkCommand, checkSource, checks, uncheckedFiles:missing, cacheHits, sourceBytes,
      ...(omitted ? { omitted } : {}),
    });
    const output = isCard ? [
      `GOAL: ${values.goal ?? '<результат>'}`, `CWD: ${root}`,
      `FILES: ${refs.map(x=>x.requested ? x.file+':'+rangeLabel([x.requested]) : x.file).join(', ')}`,
      `WRITE: ${writeScope.join(', ') || 'none'}`, `CONTRACTS: ${values.contracts ?? '<ограничения>'}`,
      `DO NOT: ${values.forbid ?? 'не выходить за WRITE'}`, ...checkFields,
      'REPORT: STATUS / CHANGED / EVIDENCE / BLOCKER',
    ] : [];
    evidence.forEach((e,i)=>{
      const id=isCard ? '#'+(i+1) : e.file;
      if (e.status === 'scan-limit') {
        output.push(`READ: ${id} scan-limit requested=${e.requested ? rangeLabel([e.requested]) : 'unknown'} delivered=- omitted=${e.omitted ? rangeLabel(e.omitted) : 'unknown'}${e.symbol ? ' symbol='+e.symbol : ''}; ${e.next}`);
        return;
      }
      output.push(e.kind === 'summary'
        ? `READ: ${id} ${e.unit} requested=${e.requested} delivered=${e.delivered} omitted=${e.omitted} sourceSha256=${e.sourceSha256}`
        : `READ: ${id} requested=${rangeLabel([e.requested])} delivered=${rangeLabel(e.delivered)} omitted=${rangeLabel(e.omitted)}`+
        (e.symbol ? ' symbol='+e.symbol : '')+(e.available ? ' available='+rangeLabel(e.available) : '')+(e.linesSha256 ? ' linesSha256='+e.linesSha256 : ''));
    });
    if (evidence.some(e => e.status === 'scan-limit')) output.push('SOURCE SCAN: '+sourceBytes+' bytes (local source I/O, not delivered text).');
    if (isCard && values.embed && shown.length) output.push('--- CONTEXT ---');
    for (const item of shown) {
      const header = item.start ? label(item) : `${item.file} (${item.lineCount} lines, summary)`;
      output.push(isCard ? '### '+header : '=== '+header+' ===',item.snippet);
      if (item.ack) output.push('ACK (only if fully retained): '+item.ack);
    }
    if (tests.length) output.push('RELATED TESTS: '+tests.join(', '));
    if (!isCard && (!useLedger || explicit !== undefined)) output.push(...checkFields);
    if (omitted || clipped) output.push(`OMITTED: ${omitted} output records; ${clipped} symbols above --max-lines.`);
    return output.join('\n');
  });
  if (items.some(item => item.scanLimit)) {
    console.error('context-pack: source scan limit exceeded; see scan-limit coverage and next action.');
    process.exitCode = 2;
  }
}

try {
  main();
} catch (error) {
  console.error(`context-pack: ${error.message}`);
  process.exitCode = 1;
}
