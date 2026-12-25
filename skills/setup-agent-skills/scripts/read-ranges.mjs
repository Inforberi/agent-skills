import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readAgentJson } from './worktree.mjs';
import { basename } from 'node:path';

// Inclusive, one-based ranges. Keep only the union, never source text.
export function requestedRange(input = {}) {
  const start = input.start_line ?? input.StartLine ?? input.offset;
  const end = input.end_line ?? input.EndLine;
  if (start == null && end == null && input.limit == null) return null;
  const first = start ?? 1;
  return [first, end ?? (input.limit == null ? Number.MAX_SAFE_INTEGER : first + input.limit - 1)];
}

export function mergeRanges(ranges, range) {
  const merged = [];
  for (const [start, end] of [...ranges, range].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

export function missingRanges(ranges, [start, end]) {
  const missing = [];
  for (const [a, b] of ranges) {
    if (a > end) break;
    if (start < a) missing.push([start, a - 1]);
    start = Math.max(start, b + 1);
  }
  if (start <= end) missing.push([start, end]);
  return missing;
}

// Recognise plain single-file reads (cat, sed -n A,Bp, head, nl -ba | sed -n) and nothing that could expand or chain.
export function shellRead(command) {
  if (Array.isArray(command)) {
    command = command.length === 3 && /^(?:ba|z)?sh$/.test(basename(String(command[0]))) && /^-l?c$/.test(command[1])
      ? command[2] : command.join(' ');
  }
  if (typeof command !== 'string' || command.length > 500) return null;
  const numbered = /^\s*nl -ba ([\w./@+-]+) \| sed -n '?(\d+),(\d+)p'?\s*$/.exec(command);
  if (numbered) {
    const [start, end] = [Number(numbered[2]), Number(numbered[3])];
    if (numbered[1].startsWith('-') || start < 1 || end < start) return null;
    return { path: numbered[1], range: { start_line: start, end_line: end }, numbered: true };
  }
  const words = [];
  let word = '';
  let quoted = false;
  let quote = null;
  for (const ch of command.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && /[$`\\]/.test(ch)) return null;
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      quoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (word || quoted) words.push(word);
      word = '';
      quoted = false;
      continue;
    }
    if (/[|&;<>`$(){}*?\\[\]~!#]/.test(ch)) return null;
    word += ch;
  }
  if (quote) return null;
  if (word || quoted) words.push(word);
  const [tool, ...rest] = words;
  let path;
  let range = null;
  if (tool === 'cat' && rest.length === 1) {
    path = rest[0];
  } else if (tool === 'sed' && rest.length === 3 && rest[0] === '-n') {
    const match = /^(\d+)(?:,(\d+))?p$/.exec(rest[1]);
    if (!match) return null;
    path = rest[2];
    range = { start_line: Number(match[1]), end_line: Number(match[2] ?? match[1]) };
  } else if (tool === 'head') {
    let count = 10;
    if (rest.length === 1) path = rest[0];
    else if (rest.length === 2 && /^-\d+$/.test(rest[0])) [count, path] = [Number(rest[0].slice(1)), rest[1]];
    else if (rest.length === 3 && rest[0] === '-n' && /^\d+$/.test(rest[1])) [count, path] = [Number(rest[1]), rest[2]];
    else return null;
    range = { start_line: 1, end_line: count };
  } else {
    return null;
  }
  if (!path || path.startsWith('-') || (range && (range.start_line < 1 || range.end_line < range.start_line))) return null;
  return { path, range };
}

// Keep full-file coverage while unchanged, plus a bounded tail of exact line fingerprints for edits elsewhere.
// Across all files: at most 32 × (192 line digests + 48 ranges); no source text or command output.
const maxFiles = 32, maxLines = 192, maxRanges = 48;
export const lineHash = text => createHash('sha256').update(text).digest('hex');
export function coverage(entry, sha256, source) {
  // A bounded prefix scan is not evidence that lines beyond it were removed.
  // Keep their digests in the LRU for later validation, but never report those
  // positions as available until the current source actually covers them.
  const same = sha256 != null && entry?.sha256 === sha256;
  const proofs = (entry?.proofs ?? []).slice(-maxLines).filter(([n,digest]) =>
    Number.isSafeInteger(n) && n >= 1 && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) &&
    (n > source.length ? sha256 == null : same || lineHash(source[n-1]) === digest));
  let ranges = [];
  if (same) {
    if (Array.isArray(entry.ranges) && entry.ranges.length <= maxRanges) {
      for (const [a,b] of entry.ranges) {
        if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a > 0 && b >= a && b <= source.length) ranges = mergeRanges(ranges,[a,b]);
      }
    }
  } else {
    for (const [n] of proofs.filter(([n])=>n <= source.length).sort((a,b) => a[0]-b[0])) {
      const last = ranges.at(-1);
      if (last && last[1] + 1 === n) last[1] = n;
      else ranges.push([n,n]);
    }
  }
  return { ranges, proofs };
}
export function recordRead(ledger, rel, source, sha256, prior, [start,end]) {
  const proofs = new Map(prior.proofs);
  for (let n = Math.max(start, end - maxLines + 1); n <= end; n++) {
    proofs.delete(n);
    proofs.set(n, lineHash(source[n-1]));
  }
  const ranges = mergeRanges(prior.ranges, [start,end]).slice(-maxRanges);
  const files = ledger.files.filter(([path]) => path !== rel).slice(1-maxFiles);
  files.push([rel,{sha256,ranges,proofs:[...proofs].slice(-maxLines)}]);
  return {...ledger,files};
}

export function readLedger(root, key, epochID) {
  const epoch = epochID == null ? null : lineHash(String(epochID));
  // Scope receipts to a worktree + branch; in detached HEAD use its commit.
  const ref = args => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 2000 });
  const symbolic = key && ref(['symbolic-ref', '-q', 'HEAD']);
  const revision = symbolic?.status === 0 ? symbolic.stdout.trim() : key && ref(['rev-parse', '--verify', 'HEAD']).stdout?.trim();
  let ledger = { version: 4, epoch, recipient: key, worktree: lineHash(JSON.stringify([root, revision || null])), files: [] };
  if (key) {
    const saved = readAgentJson(root, `read-ledger-${key}.json`);
    if (saved?.version === 4 && saved.recipient === key && saved.epoch === epoch && saved.worktree === ledger.worktree && Array.isArray(saved.files) && saved.files.length <= maxFiles &&
        saved.files.every(row => Array.isArray(row) && typeof row[0] === 'string' && row[1] && typeof row[1] === 'object')) ledger = saved;
  }
  return ledger;
}
