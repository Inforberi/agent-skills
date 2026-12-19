import { requestedRange, mergeRanges, missingRanges } from '../skills/setup-agent-skills/scripts/read-ranges.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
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
    if (event.type === 'turn.completed' || event.type === 'item.completed' || event.type === 'thread.started') return 'codex';
    if (event.usageMetadata || event.tokens || event.tool_call || event.functionCall || readToolNames.has(event.tool)) return 'gemini';
  }
  throw new Error(`Unsupported session transcript format: ${filePath}`);
}

function addTokens(bucket, usage, format) {
  if (!usage || typeof usage !== 'object') return;
  const input = Number(usage.input_tokens ?? usage.promptTokenCount ?? usage.input ?? 0);
  const cached = Number(usage.cache_read_input_tokens ?? usage.cached_input_tokens ?? usage.cachedContentTokenCount ?? usage.cached ?? 0);
  const output = Number(usage.output_tokens ?? usage.candidatesTokenCount ?? usage.output ?? 0);
  const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
  const cachedSeparate = format === 'claude'
    || usage.cache_read_input_tokens !== undefined
    || usage.cache_creation_input_tokens !== undefined;
  const totalInput = cachedSeparate ? input + cached + cacheCreate : input;
  bucket.input += totalInput;
  bucket.cached += cached;
  bucket.uncached += Math.max(0, totalInput - cached);
  bucket.output += output;
}

function normalizeEvents(events, format) {
  const normalized = [];
  if (format === 'claude') {
    const toolResultLines = new Map();
    const failed = new Set();
    for (const event of events) {
      const participant = event.agentId ?? event.parent_tool_use_id ?? 'main';
      if (event.message?.usage) {
        normalized.push({ kind: 'usage', participant, usage: event.message.usage });
      }
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of blocks) {
        if (block?.type === 'tool_result' && block.tool_use_id) {
          const text = typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map(c => c.text ?? '').join('\n')
              : '';
          if (block.is_error || block.truncated) failed.add(block.tool_use_id);
          toolResultLines.set(block.tool_use_id, text ? text.split(/\r?\n/).length : 0);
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
            resultLines: toolResultLines.get(block.id) ?? Number(block.resultLines ?? 0),
          });
        }
      }
    }
    return normalized;
  }

  if (format === 'codex') {
    for (const event of events) {
      const participant = event.subagent_id ?? event.participant ?? 'main';
      if (event.type === 'turn.completed' && event.usage) {
        normalized.push({ kind: 'usage', participant, usage: event.usage });
      }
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
          input: { command: item.command ?? '' },
          resultLines: 0,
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
          failed: item.is_error || item.truncated || item.status === 'failed',
          resultLines: Number(item.resultLines ?? 0),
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
        failed: event.is_error || event.truncated || call.error,
        input: call.args ?? call.input ?? {},
        resultLines: Number(call.resultLines ?? event.resultLines ?? 0),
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

  const participants = Object.create(null);
  const ensureParticipant = id => {
    participants[id] ??= { input: 0, cached: 0, uncached: 0, output: 0, toolCalls: 0 };
    return participants[id];
  };

  const readState = new Map();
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
        if (JSON.parse(key)[0] === action.participant) readState.delete(key);
      }
      lastChecks.delete(action.participant);
      lastCommands.delete(action.participant);
      continue;
    }
    const p = ensureParticipant(action.participant);
    if (action.kind === 'usage') {
      addTokens(p, action.usage, format);
      continue;
    }
    p.toolCalls += 1;
    if (action.failed) failedCalls += 1;
    const input = action.input ?? {};
    const targetPath = input.file_path ?? input.path ?? input.Path ?? input.target_file;

    if (readToolNames.has(action.name) && typeof targetPath === 'string' && targetPath) {
      if (action.failed) continue;
      filesRead.add(targetPath);
      if (basename(targetPath) === 'SKILL.md') {
        const skill = basename(dirname(targetPath));
        loadedSkills.add(skill);
        skills.set(skill, (skills.get(skill) ?? 0) + 1);
      }
      const range = requestedRange(input);
      if (!range && (action.resultLines > 300 || Number(input.lines ?? 0) > 300)) {
        unboundedReads += 1;
      }
      const key = JSON.stringify([action.participant, targetPath]);
      const prevRanges = readState.get(key) ?? [];
      const [start, end] = range ?? [1, Number.MAX_SAFE_INTEGER];
      const delivered = [start, action.resultLines ? Math.min(end, start + action.resultLines - 1) : end];
      if (!missingRanges(prevRanges, delivered).length) duplicateReads += 1;
      readState.set(key, mergeRanges(prevRanges, delivered));
    } else if (editToolNames.has(action.name)) {
      const changed = targetPath ? [targetPath] : input.changes?.map(c => c.path).filter(Boolean);
      for (const key of readState.keys()) {
        if (!changed?.length || changed.includes(JSON.parse(key)[1])) readState.delete(key);
      }
      for (const file of changed ?? []) if (/\.md$/i.test(file) && !file.includes('.agent/')) editedDocs.add(file);
      lastChecks.clear();
      lastCommands.clear();
    } else if (commandToolNames.has(action.name)) {
      const cmd = String(input.command ?? input.CommandLine ?? '').trim();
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
    }
  }

  const total = { input: 0, cached: 0, uncached: 0, output: 0, toolCalls: 0 };
  for (const stats of Object.values(participants)) {
    total.input += stats.input;
    total.cached += stats.cached;
    total.uncached += stats.uncached;
    total.output += stats.output;
    total.toolCalls += stats.toolCalls;
  }

  return {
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
