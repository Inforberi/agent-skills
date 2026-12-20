import { requestedRange, mergeRanges, missingRanges } from './read-ranges.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedPaths, fingerprint, isDocsOnly, readAgentJson, writeAgentJson } from './worktree.mjs';

const [action, ...args] = process.argv.slice(2);
const expectedPhase = action === 'session' ? 'session'
  : action === 'before-read' ? 'before'
  : action === 'pre-compact' ? 'pre-compact'
  : action === 'post-compact' ? 'post-compact'
  : action === 'stop' ? 'stop'
  : 'after';
const commandOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 1024 * 1024 };

const readTools = new Set(['Read', 'read_file']);
const shellTools = new Set(['Bash', 'run_shell_command']);
const editTools = new Set(['apply_patch', 'Edit', 'Write', 'MultiEdit', 'write_file', 'replace', 'edit_file']);
const singleFileEditTools = new Set(['Edit', 'Write', 'write_file', 'replace', 'edit_file']);

function context(hookEventName, text) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
}

function projectDir(cwd) {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { ...commandOptions, cwd });
  return realpathSync(git.status === 0 ? git.stdout.replace(/\r?\n$/, '') : cwd);
}

function phaseOf(eventName) {
  if (eventName === 'SessionStart') return 'session';
  if (eventName === 'PreToolUse' || eventName === 'BeforeTool') return 'before';
  if (eventName === 'PreCompact' || eventName === 'BeforeCompact') return 'pre-compact';
  if (eventName === 'PostCompact' || eventName === 'AfterCompact') return 'post-compact';
  if (eventName === 'PostToolUse' || eventName === 'AfterTool') return 'after';
  if (eventName === 'Stop') return 'stop';
  return null;
}

function stateName(name, input) {
  const ids = [input.session_id ?? input.sessionId, input.agent_id ?? input.agentId];
  const key = ids.some(Boolean) ? '-' + createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0, 24) : '';
  return name + key + '.json';
}

function writeJsonAtomic(dir, filename, data) {
  mkdirSync(dir, { recursive: true });
  const draft = mkdtempSync(join(dir, '.hook-'));
  const tmp = join(draft, filename);
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, join(dir, filename));
  } finally {
    try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(draft);
  }
}

function captureGitSnapshot(root) {
  const branchRes = spawnSync('git', ['branch', '--show-current'], { ...commandOptions, cwd: root });
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
  const statusRes = spawnSync('git', ['status', '--short'], { ...commandOptions, cwd: root });
  const dirtyFiles = statusRes.status === 0
    ? statusRes.stdout
        .split(/\r?\n/)
        .map(line => line.trimEnd())
        .filter(line => line && !/^[A-Z? ]{2}\s+\.agent(?:\/|$)/.test(line))
        .slice(0, 20)
    : [];
  return { branch, dirtyFiles };
}

function readActiveTaskState(root, currentBranch) {
  const stateFile = join(root, '.agent', 'task-state.md');
  if (!existsSync(stateFile)) return null;
  let stat;
  try {
    stat = lstatSync(stateFile);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const raw = readFileSync(stateFile, 'utf8');
  if (/^STATUS:\s*done\b/im.test(raw)) {
    try { unlinkSync(stateFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return null;
  }
  const branchMatch = /^BRANCH:\s*(\S+)/im.exec(raw);
  if (branchMatch && currentBranch && branchMatch[1] !== currentBranch) {
    return null;
  }
  const lines = raw.trim().split(/\r?\n/).filter(Boolean);
  // A long narrative must not evict the decision the next session should act on.
  const key = /^\s*(?:[-*]\s*)?(NEXT(?:\s+(?:STEP|ACTION))?|следующий\s+шаг|далее|GOAL|цель|CHECKS?|проверки?|BLOCKER|блокер)\s*:/i;
  const priority = lines.filter(line => key.test(line)).sort((a, b) => {
    const next = line => /^(?:next|следующий|далее)/i.test(key.exec(line)[1]);
    return Number(next(b)) - Number(next(a));
  });
  const selected = [...new Set([...priority, ...lines.slice(-2), ...lines.slice(0, 25)])];
  return selected.slice(0, 25).map(line => line.length > 360 ? line.slice(0, 359) + '…' : line).join('\n').slice(0, 1200) || null;
}

function formatRecoverySummary(snapshot, taskState) {
  const parts = [];
  if (taskState) parts.push(`Состояние задачи (.agent/task-state.md):\n${taskState}`);
  if (snapshot.branch) parts.push(`Ветка: ${snapshot.branch.slice(0, 160)}`);
  if (snapshot.dirtyFiles.length) {
    const dirty = snapshot.dirtyFiles.join('\n');
    parts.push('Изменения в рабочей копии:\n' + (dirty.length > 540 ? dirty.slice(0, 539) + '…' : dirty));
  }
  return parts.join('\n');
}

// Recognise plain single-file reads (cat, sed -n A,Bp, head, nl -ba | sed -n) and nothing that could expand or chain.
function shellRead(command) {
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

function readTarget(input) {
  if (readTools.has(input.tool_name)) {
    const path = input.tool_input?.file_path ?? input.tool_input?.path ?? input.tool_input?.Path;
    return typeof path === 'string' && path ? { path, range: input.tool_input, shell: false } : null;
  }
  if (!shellTools.has(input.tool_name)) return null;
  const parsed = shellRead(input.tool_input?.command);
  return parsed && { path: parsed.path, range: parsed.range ?? {}, shell: true, numbered: Boolean(parsed.numbered) };
}

function shellOutput(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object' || result.interrupted) return null;
  const code = result.exit_code ?? result.exitCode ?? result.metadata?.exit_code;
  if (code !== undefined && code !== 0) return null;
  for (const key of ['stdout', 'output', 'aggregated_output', 'content']) {
    if (typeof result[key] === 'string') return result[key];
  }
  return null;
}

function findBlock(lines, expected) {
  if (!expected.length) return -1;
  for (let i = 0; i + expected.length <= lines.length; i++) {
    if (expected.every((line, j) => lines[i + j] === line)) return i;
  }
  return -1;
}

// Ask once per worktree state for fresh evidence before the agent may finish with unchecked code.
function stopGate(root, input) {
  const allow = () => console.log('{}');
  if (input.stop_hook_active) return allow();
  const paths = changedPaths(root);
  if (!paths?.length || isDocsOnly(paths)) return allow();
  const print = fingerprint(root, paths);
  const last = readAgentJson(root, 'last-check.json');
  const status = !print ? 'BLOCKED' : !last ? 'NOT_RUN' : last.fingerprint !== print ? 'STALE'
    : last.version === 2 ? last.verification : 'PARTIAL';
  if (status === 'PASS') return allow();
  const guard = stateName('stop-guard', input);
  if (readAgentJson(root, guard)?.fingerprint === print) return allow();
  writeAgentJson(root, guard, { version: 1, fingerprint: print });
  const shown = paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` и ещё ${paths.length - 5}` : '');
  const script = name => JSON.stringify(fileURLToPath(new URL(`./${name}`, import.meta.url)));
  console.log(JSON.stringify({
    decision: 'block',
    reason: `${status}. Сверь результат с требованиями задачи (${shown}). Команды: node ${script('affected-checks.mjs')}; `
      + `запуск: node ${script('quiet-run.mjs')} -- <команда>. Сообщи фактический результат. Если проверка достаточна, упала или недоступна, назови результат и заверши без повтора.`,
  }));
}

function handleRead(root, cwd, input) {
  const target = readTarget(input);
  if (!target) return;
  const { path } = target;
  const abs = resolve(input.cwd ?? cwd, path);
  if (!existsSync(abs)) return;
  const stat = lstatSync(abs);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
  const real = realpathSync(abs);
  const rel = relative(root, real);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return;

  const content = readFileSync(real);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const source = content.toString('utf8').split(/\r?\n/);
  if (source.at(-1) === '') source.pop();
  const lineCount = source.length;
  const range = requestedRange(target.range);
  const file = join(root, '.agent', stateName('read-ledger', input));
  let ledger = { version: 2, files: {} };
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed?.version === 2 && parsed.files && typeof parsed.files === 'object') ledger = parsed;
    } catch {
      ledger = { version: 2, files: {} };
    }
  }

  const normalizedRel = rel.split(sep).join('/');
  const prev = ledger.files[normalizedRel];
  const ranges = prev?.sha256 === sha256 && Array.isArray(prev.ranges) ? prev.ranges : [];
  const [start, end] = range ?? [1, lineCount];
  const wanted = [start, Math.min(end, lineCount)];
  if (!wanted.every(Number.isSafeInteger) || start < 1 || start > wanted[1]) return;
  if (action === 'after-read') {
    const result = input.tool_response;
    if (target.shell) {
      const output = shellOutput(result);
      if (input.error || input.is_error || typeof output !== 'string') return;
      let lines = output.split(/\r?\n/);
      if (target.numbered) lines = lines.map(line => line.replace(/^\s*\d+\t/, ''));
      if (findBlock(lines, source.slice(start - 1, wanted[1])) < 0) return;
      if (!missingRanges(ranges, wanted).length) return;
      ledger.files[normalizedRel] = { sha256, lines: lineCount, ranges: mergeRanges(ranges, wanted) };
      writeJsonAtomic(join(root, '.agent'), stateName('read-ledger', input), ledger);
      return;
    }
    if (!result || input.error || input.is_error || result.error || result.is_error ||
        result.success === false || result.truncated || result.file?.truncated) return;
    const text = typeof result === 'string' ? result : result.file?.content ?? result.content;
    if (typeof text !== 'string' || !text.length) return;
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const first = result.file?.startLine ?? start;
    if (first !== start || lines.length > wanted[1] - start + 1) return;
    if (lines.some((line, i) => line !== source[start - 1 + i])) return;
    if (!missingRanges(ranges, [start, start + lines.length - 1]).length) return;
    ledger.files[normalizedRel] = { sha256, lines: lineCount, ranges: mergeRanges(ranges, [start, start + lines.length - 1]) };
    writeJsonAtomic(join(root, '.agent'), stateName('read-ledger', input), ledger);
    return;
  }
  const missing = missingRanges(ranges, wanted);
  if (!missing.length) {
    context(input.hook_event_name, 'Файл не менялся с прошлого чтения. Используй доступные строки.');
  } else if (missing.length <= 4 && missing.some(([a, b]) => a !== start || b !== wanted[1])) {
    context(input.hook_event_name, 'Ещё не читались строки ' + missing.map(r => r.join('-')).join(', '));
  } else if (!range && lineCount > 300) {
    context(input.hook_event_name, lineCount + ' строк. Найди нужный диапазон через rg -n.');
  }
}

function main() {
  if (!['session', 'before-read', 'after-read', 'pre-compact', 'post-compact', 'stop', 'after-edit', 'after-file-edit'].includes(action)) {
    throw new Error('Expected session, before-read, after-read, pre-compact, post-compact, stop, after-edit or after-file-edit');
  }
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (phaseOf(input.hook_event_name) !== expectedPhase) {
    if (action === 'stop') console.log('{}');
    return;
  }
  if (expectedPhase === 'before' && !readTarget(input)) return;
  if (expectedPhase === 'after' && !(action === 'after-read' ? readTarget(input) : editTools.has(input.tool_name))) return;

  const root = projectDir(input.cwd ?? process.cwd());
  const scope = ['session', 'before-read', 'after-read', 'pre-compact', 'post-compact', 'stop'].includes(action) ? args[0] : args[1];
  const cwd = realpathSync(resolve(root, scope ?? '.'));
  const scoped = relative(root, cwd);
  if (isAbsolute(scoped) || scoped === '..' || scoped.startsWith('..' + sep)) throw new Error('Hook scope must be inside the project');

  if (action === 'session') {
    try { unlinkSync(join(root, '.agent', stateName('read-ledger', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const snapshot = captureGitSnapshot(root);
    const taskState = readActiveTaskState(root, snapshot.branch);
    const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [detector, '--write', cwd], { ...commandOptions, cwd: root });
    const compact = input.source === 'compact';
    const recovery = compact ? formatRecoverySummary(snapshot, taskState) : '';
    if (result.status !== 0 && !recovery) throw new Error(result.error?.message ?? result.stderr.trim());
    const stack = result.status === 0 ? result.stdout.trimEnd().slice(0, 1200) : 'Сводка стека недоступна.';
    if (!compact) {
      try { unlinkSync(join(root, '.agent', stateName('compact-snapshot', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const summary = recovery ? `Восстановление после сжатия:\n${recovery}\n${stack}` : stack;
    context(input.hook_event_name, summary.slice(0, 2400));
    return;
  }

  if (action === 'stop') {
    stopGate(root, input);
    return;
  }

  if (action === 'pre-compact') {
    try { unlinkSync(join(root, '.agent', stateName('read-ledger', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const snapshot = captureGitSnapshot(root);
    const taskState = readActiveTaskState(root, snapshot.branch);
    writeJsonAtomic(join(root, '.agent'), stateName('compact-snapshot', input), snapshot);
    const recovery = formatRecoverySummary(snapshot, taskState);
    const header = taskState
      ? 'Журнал чтений сброшен перед сжатием контекста. Сохранено состояние из .agent/task-state.md и снимок git.'
      : 'Журнал чтений сброшен перед сжатием контекста; сохранён автоматический снимок рабочей копии.';
    context(input.hook_event_name, recovery ? `${header}\n${recovery}` : header);
    return;
  }

  if (action === 'post-compact') {
    let snapshot = captureGitSnapshot(root);
    if (!snapshot.branch && !snapshot.dirtyFiles.length && existsSync(join(root, '.agent', stateName('compact-snapshot', input)))) {
      try {
        const saved = JSON.parse(readFileSync(join(root, '.agent', stateName('compact-snapshot', input)), 'utf8'));
        if (saved && Array.isArray(saved.dirtyFiles)) snapshot = saved;
      } catch {
        // ignore corrupt snapshot
      }
    }
    const taskState = readActiveTaskState(root, snapshot.branch);
    const recovery = formatRecoverySummary(snapshot, taskState);
    context(
      input.hook_event_name,
      recovery
        ? `Восстановление после сжатия контекста:\n${recovery}`
        : 'Восстановление после сжатия контекста: рабочая копия чиста, допустимо повторное чтение нужных диапазонов.'
    );
    return;
  }

  if (action === 'before-read' || action === 'after-read') {
    handleRead(root, cwd, input);
    return;
  }

  const [runner] = args;
  if (!runner || !isAbsolute(runner)) throw new Error('Specify an absolute path to the approved formatter/linter script');
  const runnerArgs = [runner];
  if (action === 'after-file-edit') {
    const path = input.tool_input?.file_path ?? input.tool_input?.path;
    if (!singleFileEditTools.has(input.tool_name) || typeof path !== 'string' || !path) return;
    const file = realpathSync(resolve(input.cwd ?? root, path));
    const fromScope = relative(cwd, file);
    if (!fromScope || isAbsolute(fromScope) || fromScope === '..' || fromScope.startsWith('..' + sep) || !statSync(file).isFile()) {
      throw new Error('Edited file must be a regular file inside the hook scope');
    }
    runnerArgs.push(file);
  }
  const result = spawnSync('sh', runnerArgs, { ...commandOptions, cwd });
  if (result.status !== 0) {
    const diagnostics = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n').trim().split(/\r?\n/).slice(-20).join('\n');
    context(input.hook_event_name, `Быстрая проверка проекта завершилась ошибкой (${result.status ?? result.signal ?? 'hook'}). Вывод команды:\n${diagnostics.slice(-2400)}`);
  }
}

try {
  main();
} catch (error) {
  console.error('project-hook: ' + error.message);
  // A broken stop gate must never trap the agent: answer "allow" with valid JSON.
  if (action === 'stop') console.log('{}');
  process.exitCode = 1;
}
