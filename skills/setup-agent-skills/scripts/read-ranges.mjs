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
