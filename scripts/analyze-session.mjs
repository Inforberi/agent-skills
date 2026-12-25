import { codexUsageUnits } from '../evals/usage.mjs';
import { requestedRange, mergeRanges, missingRanges, shellRead } from '../skills/setup-agent-skills/scripts/read-ranges.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, normalize, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const readToolNames = new Set(['Read', 'read_file', 'view_file']);
const editToolNames = new Set(['Edit', 'Write', 'MultiEdit', 'write_file', 'edit_file', 'replace', 'apply_patch', 'file_change']);
const commandToolNames = new Set(['Bash', 'run_command', 'command_execution', 'shell']);
const checkCommandPattern = /\b(?:test|check|lint|pytest|unittest|clippy|vet|vitest|jest|playwright)\b|make\s+check/i;

function parseJsonLines(raw, filePath) {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`Unsupported session transcript format: ${filePath} (empty file)`);
  const items = [];
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error(`Unsupported session transcript format: ${filePath}`);
    return arr;
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      items.push(JSON.parse(line));
    } catch {
      throw new Error(`Unsupported session transcript format: ${filePath}`);
    }
  }
  return items;
}

function detectFormat(events, filePath) {
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'assistant' || event.type === 'user' || event.message?.content) return 'claude';
    if (['turn.started','turn.completed','turn.failed','item.completed','thread.started','context_compacted'].includes(event.type)) return 'codex';
    if (event.usageMetadata || event.tokens || event.tool_call || event.functionCall || readToolNames.has(event.tool)) return 'gemini';
  }
  throw new Error(`Unsupported session transcript format: ${filePath}`);
}

const fields = ['input', 'cached', 'uncached', 'output'];
const fileKey = (cwd, path) => normalize(isAbsolute(path) || typeof cwd !== 'string' ? path : join(cwd, path));
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const sum = ns => ns.length && ns.every(n => count(n) !== null) ? count(ns.reduce((a,b) => a+b, 0)) : null;
function counters(usage, format) {
  const u = usage ?? {};
  const primary = count(u.input_tokens ?? u.promptTokenCount ?? u.input);
  const cached = count(u.cache_read_input_tokens ?? u.cached_input_tokens ?? u.cachedContentTokenCount ?? u.cached);
  const created = count(u.cache_creation_input_tokens);
  const claude = format === 'claude';
  const input = claude ? sum([primary,cached,created]) : primary;
  const uncached = claude ? sum([primary,created]) : input !== null && cached !== null && cached <= input ? input-cached : null;
  const output = u.candidatesTokenCount !== undefined ? sum([count(u.candidatesTokenCount),count(u.thoughtsTokenCount)]) : count(u.output_tokens ?? u.output);
  return { input, cached, uncached, output };
}
function summarize(rows) {
  const tokens = {}, knownSubtotal = {};
  for (const field of fields) {
    const values = rows.map(r => r[field]);
    tokens[field] = sum(values);
    knownSubtotal[field] = sum(values.filter(n => n !== null));
  }
  return { tokens, knownSubtotal };
}
// Bytes of returned text, not bytes of source or model tokens. No payload in reports.
function resultMeta(text, lines, truncated = false) {
  if (typeof text !== 'string') return { resultLines:count(lines), truncated, bytes:null };
  truncated ||= /(?:\[output truncated\]|\.\.\.\s*\d+ (?:tokens|characters) truncated\s*\.\.\.)/i.test(text);
  return { resultLines: count(lines) ?? (text ? text.replace(/\n$/, '').split('\n').length : 0), bytes:Buffer.byteLength(text), truncated };
}
function normalizeEvents(events, format) {
  const normalized = [];
  if (format === 'claude') {
    const toolResults = new Map();
    const messages = new Map();
    const failed = new Set();
    for (const event of events) {
      const participant = event.agentId ?? event.parent_tool_use_id ?? 'main';
      if (event.type === 'assistant' || event.message?.usage) {
        const id = event.message?.id;
        const key = id ? JSON.stringify([participant,id]) : Symbol();
        const prev = messages.get(key);
        messages.set(key, { kind: 'usage', participant, usage: event.message?.usage ?? prev?.usage });
      }
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of blocks) {
        if (block?.type === 'tool_result' && block.tool_use_id) {
          const text = typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map(c => c.text ?? '').join('\n')
              : '';
          if (block.is_error) failed.add(block.tool_use_id);
          toolResults.set(block.tool_use_id, resultMeta(typeof block.content === 'string' || (Array.isArray(block.content) && block.content.every(c => typeof c.text === 'string')) ? text : null, null, Boolean(block.truncated)));
        }
      }
    }
    for (const event of events) {
      const participant = event.agentId ?? event.parent_tool_use_id ?? 'main';
      if (event.subtype === 'compact_boundary') normalized.push({ kind: 'compact', participant });
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of blocks) {
        if (block?.type === 'tool_use') {
          normalized.push({
            kind: 'tool',
            participant,
            name: block.name,
            failed: failed.has(block.id),
            input: block.input ?? {},
            ...(toolResults.get(block.id) ?? resultMeta(null, block.resultLines)),
          });
        }
      }
    }
    return [...messages.values(), ...normalized];
  }

  if (format === 'codex') {
    for (const unit of codexUsageUnits(events)) normalized.push({kind:'usage', participant:unit.participant, usage:unit.usage});
    for (const event of events) {
      const participant = event.subagent_id ?? event.participant ?? 'main';
      if (event.type === 'context_compacted' || event.item?.type === 'context_compaction') {
        normalized.push({ kind: 'compact', participant });
        continue;
      }
      if (event.type === 'item.started' || event.type === 'item.updated') continue;
      const item = event.item ?? event;
      if (item?.type === 'command_execution') {
        normalized.push({
          kind: 'tool',
          participant,
          name: 'command_execution',
          failed: item.exit_code != null && item.exit_code !== 0,
          input: { command: item.command ?? '', cwd:item.cwd },
          ...resultMeta(item.aggregated_output ?? item.output, item.resultLines, Boolean(item.truncated)),
        });
      } else if (item?.type === 'file_change') {
        normalized.push({
          kind: 'tool',
          participant,
          name: 'file_change',
          input: { file_path: item.path ?? item.file_path ?? '', changes: item.changes ?? [] },
          resultLines: 0,
        });
      } else if (item?.type === 'function_call' || item?.tool_name) {
        normalized.push({
          kind: 'tool',
          participant,
          name: item.name ?? item.tool_name,
          input: item.arguments ?? item.tool_input ?? {},
          failed: item.is_error || item.status === 'failed',
          ...resultMeta(item.output, item.resultLines, Boolean(item.truncated)),
        });
      }
    }
    return normalized;
  }

  for (const event of events) {
    const participant = event.participant ?? event.agentId ?? 'main';
    if (event.usageMetadata || event.tokens || event.usage) {
      normalized.push({ kind: 'usage', participant, usage: event.usageMetadata ?? event.tokens ?? event.usage });
    }
    const call = event.tool_call ?? event.functionCall ?? (event.tool ? { name: event.tool, args: event.args ?? event.input ?? {}, resultLines: event.resultLines } : null);
    if (call?.name) {
      normalized.push({
        kind: 'tool',
        participant,
        name: call.name,
        failed: event.is_error || call.error,
        input: call.args ?? call.input ?? {},
        ...resultMeta(event.output ?? call.output,call.resultLines ?? event.resultLines,Boolean(event.truncated || call.truncated)),
      });
    }
  }
  return normalized;
}

export function analyzeTranscript(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  const events = parseJsonLines(raw, filePath);
  const format = detectFormat(events, filePath);
  const actions = normalizeEvents(events, format);

  const buckets = new Map();
  const ensure = id => { if (!buckets.has(id)) buckets.set(id,{ rows: [], calls: 0 }); return buckets.get(id); };
  const readState = new Map(), earlier = new Map();
  const reads = { requests:0, confirmed:0, missingExtent:0, failed:0, truncated:0, unknownShell:0, unknownTools:0,
    partialOverlaps:0, sameEpochOverlapLines:0, priorEpochOverlapLines:0, contextBoundaries:0, invalidations:0,
    observedResultBytes:null, readsWithByteCounts:0 };
  function invalidate(paths) {
    reads.invalidations++;
    for (const map of [readState,earlier]) for (const key of map.keys()) {
      const file = JSON.parse(key)[1];
      if (!paths?.length || paths.some(path => path === file || (isAbsolute(path) !== isAbsolute(file) && basename(path) === basename(file)))) map.delete(key);
    }
  }
  function countRead(action, path, input) {
    reads.requests++;
    if (action.failed) { reads.failed++; return; }
    if (action.truncated) { reads.truncated++; return; }
    if (count(action.resultLines) === null) { reads.missingExtent++; return; }
    const range = requestedRange(input);
    const [start,end] = range ?? [1,Number.MAX_SAFE_INTEGER];
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || action.resultLines > end - start + 1) { reads.missingExtent++; return; }
    reads.confirmed++; filesRead.add(path);
    if (action.bytes != null) {
      reads.readsWithByteCounts++;
      reads.observedResultBytes = (reads.observedResultBytes ?? 0) + action.bytes;
    }
    if (basename(path) === 'SKILL.md') {
      const skill = basename(dirname(path)); loadedSkills.add(skill); skills.set(skill,(skills.get(skill) ?? 0)+1);
    }
    if (!range && action.resultLines > 300) unboundedReads++;
    if (!action.resultLines) return;
    const key = JSON.stringify([action.participant,path]);
    const delivered = [start,start+action.resultLines-1];
    const previous = readState.get(key) ?? [];
    const length = rs => rs.reduce((n,[a,b]) => n+b-a+1, 0);
    const novel = missingRanges(previous,delivered);
    const overlap = action.resultLines - length(novel);
    if (overlap === action.resultLines) duplicateReads++;
    else if (overlap) reads.partialOverlaps++;
    reads.sameEpochOverlapLines += overlap;
    const old = earlier.get(key) ?? [];
    for (const span of novel) reads.priorEpochOverlapLines += length([span])-length(missingRanges(old,span));
    readState.set(key,mergeRanges(previous,delivered));
  }
  const loadedSkills = new Set();
  let duplicateReads = 0;
  let unboundedReads = 0;
  let redundantChecks = 0;
  const lastChecks = new Map();
  const lastCommands = new Map();
  const filesRead = new Set();
  const editedDocs = new Set();
  const skills = new Map();
  let repeatedCommands = 0;
  let failureLoops = 0;
  let failedCalls = 0;

  for (const action of actions) {
    if (action.kind === 'compact') {
      for (const key of readState.keys()) {
        if (JSON.parse(key)[0] === action.participant) {
          earlier.set(key,readState.get(key).reduce(mergeRanges,earlier.get(key) ?? [])); readState.delete(key);
        }
      }
      reads.contextBoundaries++;
      lastChecks.delete(action.participant);
      lastCommands.delete(action.participant);
      continue;
    }
    const p = ensure(action.participant);
    if (action.kind === 'usage') {
      p.rows.push(counters(action.usage, format));
      continue;
    }
    p.calls++;
    if (action.failed) failedCalls += 1;
    const input = action.input ?? {};
    const targetPath = input.file_path ?? input.path ?? input.Path ?? input.target_file;

    if (readToolNames.has(action.name) && typeof targetPath === 'string' && targetPath) {
      countRead(action,fileKey(input.cwd,targetPath),input);
    } else if (editToolNames.has(action.name)) {
      const changed = targetPath ? [targetPath] : input.changes?.map(c => c.path).filter(Boolean);
      invalidate(changed?.map(path=>fileKey(input.cwd,path)));
      for (const file of changed ?? []) if (/\.md$/i.test(file) && !file.includes('.agent/')) editedDocs.add(file);
      lastChecks.clear();
      lastCommands.clear();
    } else if (commandToolNames.has(action.name)) {
      const raw = input.command ?? input.CommandLine;
      const cmd = String(raw ?? '').trim();
      const target = shellRead(raw);
      if (target) countRead(action,fileKey(input.cwd,target.path),target.range ?? {});
      else { reads.unknownShell++; invalidate(); }
      const previous = lastCommands.get(action.participant);
      if (cmd && previous?.cmd === cmd) {
        repeatedCommands++;
        if (previous.failed && action.failed) failureLoops++;
      }
      lastCommands.set(action.participant, { cmd, failed: action.failed });
      if (action.failed || !checkCommandPattern.test(cmd)) lastChecks.delete(action.participant);
      else if (cmd && checkCommandPattern.test(cmd)) {
        if (lastChecks.get(action.participant) === cmd) redundantChecks += 1;
        else lastChecks.set(action.participant, cmd);
      }
    } else { reads.unknownTools++; invalidate(); }
  }

  const participants=Object.create(null), all=[];
  let calls=0;
  for (const [id,{rows,calls:n}] of buckets) {
    // Tool calls with no usage cannot be counted as free; likewise a missing turn record.
    if (!rows.length) rows.push(counters(null,format));
    const {tokens,knownSubtotal}=summarize(rows);
    participants[id] = { ...tokens, toolCalls: n, knownSubtotal };
    calls += n;
    for (const row of rows) all.push(row);
  }
  const {tokens:total,knownSubtotal}=summarize(all); total.toolCalls=calls;
  // Never sum a parent's potentially inclusive turn and child turns a second time.
  const ambiguous = format === 'codex' && Object.keys(participants).length > 1;
  if (ambiguous) for (const key of fields) {
    total[key]=null;
    if (Object.values(participants).filter(p=>p.knownSubtotal[key]!==null).length>1) knownSubtotal[key]=null;
  }
  return {
    completeRunCost: null,
    knownSubtotal,
    usageCoverage: { scope: 'recognized logged participants and usage units only', aggregationKnown: !ambiguous, units: all.length,
      unitsWithField: Object.fromEntries(fields.map(field => [field, all.filter(row => row[field] !== null).length])) },
    readCoverage: reads,
    observations: {
      distinctReadFiles: filesRead.size, editedDocuments: editedDocs.size, failedCalls,
      repeatedCommands, failureLoops, repeatedSkillReads: [...skills.values()].reduce((n, count) => n + count - 1, 0),
      participants: Object.keys(participants).length,
    },
    format,
    tokens: total,
    participants,
    loadedSkills: [...loadedSkills].sort(),
    waste: {
      duplicateReads,
      unboundedReads,
      redundantChecks,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { json: { type: 'boolean' } },
    });
    if (!positionals.length) {
      throw new Error('Usage: node scripts/analyze-session.mjs [--json] <transcript-path>...');
    }
    // Never echo raw paths, participant IDs, commands or free-form tool inputs in CLI reports.
    const reports = positionals.map((path, i) => {
      const report = analyzeTranscript(path);
      report.file = 'session-' + (i + 1);
      report.participants = Object.fromEntries(Object.values(report.participants).map((stats, j) => ['participant-' + (j + 1), stats]));
      report.loadedSkills = report.loadedSkills.map((_, j) => 'skill-' + (j + 1));
      return report;
    });
    if (values.json) {
      console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
    } else {
      for (const r of reports) {
        console.log(
          `${r.file} [${r.format}]: in=${r.tokens.input} (cached=${r.tokens.cached}, uncached=${r.tokens.uncached}), out=${r.tokens.output}, calls=${r.tokens.toolCalls} | waste: dupReads=${r.waste.duplicateReads}, unbounded=${r.waste.unboundedReads}, redundantChecks=${r.waste.redundantChecks} | files=${r.observations.distinctReadFiles}, loops=${r.observations.failureLoops}, repeated=${r.observations.repeatedCommands}, skills=${r.loadedSkills.length}`
        );
      }
    }
  } catch (error) {
    console.error('analyze-session: ' + (error.code ?? 'unsupported transcript or arguments'));
    process.exitCode = 1;
  }
}
