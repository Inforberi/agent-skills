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
