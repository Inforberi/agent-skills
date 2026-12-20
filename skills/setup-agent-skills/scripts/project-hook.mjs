import { requestedRange, mergeRanges, missingRanges, shellRead } from './read-ranges.mjs';
import { recoverTask, sessionKey } from './task-state.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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
  return { branch, dirtyFiles, available: branchRes.status === 0 && statusRes.status === 0 };
}

const manualTaskHint = 'Нет привязки задачи. При явном продолжении: task-state.mjs load --task KEY.';

function formatRecoverySummary(snapshot, taskState) {
  const parts = [];
  if (taskState) parts.push(`Состояние задачи:\n${taskState}`);
  if (snapshot.historical) parts.push('Исторический снимок: текущее состояние Git неизвестно.');
  if (snapshot.branch) parts.push(`Ветка: ${snapshot.branch.slice(0, 160)}`);
  if (snapshot.dirtyFiles.length) {
    const dirty = snapshot.dirtyFiles.join('\n');
    parts.push('Изменения в рабочей копии:\n' + (dirty.length > 540 ? dirty.slice(0, 539) + '…' : dirty));
  }
  return parts.join('\n');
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

// Keep full-file coverage while unchanged, plus a bounded tail of exact line fingerprints for edits elsewhere.
// Across all files: at most 32 × (192 line digests + 48 ranges); no source text or command output.
const maxFiles = 32, maxLines = 192, maxRanges = 48;
const lineHash = text => createHash('sha256').update(text).digest('hex');
function coverage(entry, sha256, source) {
  const proofs = (entry?.proofs ?? []).slice(-maxLines).filter(([n,digest]) => Number.isSafeInteger(n) && n >= 1 && n <= source.length &&
    (entry.sha256 === sha256 || lineHash(source[n-1]) === digest));
  let ranges = [];
  if (entry?.sha256 === sha256) {
    if (Array.isArray(entry.ranges) && entry.ranges.length <= maxRanges) {
      for (const [a,b] of entry.ranges) {
        if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a > 0 && b >= a && b <= source.length) ranges = mergeRanges(ranges,[a,b]);
      }
    }
  } else {
    for (const [n] of [...proofs].sort((a,b) => a[0]-b[0])) {
      const last = ranges.at(-1);
      if (last && last[1] + 1 === n) last[1] = n;
      else ranges.push([n,n]);
    }
  }
  return { ranges, proofs };
}
function recordRead(ledger, rel, source, sha256, prior, [start,end]) {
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
  const name = stateName('read-ledger', input);
  const scoped = Boolean(sessionKey(input));
  const epochID = input.context_epoch ?? input.contextEpoch;
  const epoch = epochID == null ? null : lineHash(String(epochID));
  let ledger = { version: 3, epoch, worktree: lineHash(root), files: [] };
  if (scoped) {
    const saved = readAgentJson(root, name);
    if (saved?.version === 3 && saved.epoch === epoch && saved.worktree === ledger.worktree && Array.isArray(saved.files) && saved.files.length <= maxFiles &&
        saved.files.every(row => Array.isArray(row) && typeof row[0] === 'string' && row[1] && typeof row[1] === 'object')) ledger = saved;
  }
  const normalizedRel = rel.split(sep).join('/');
  let prior;
  try { prior = coverage(ledger.files.find(([path]) => path === normalizedRel)?.[1], sha256, source); }
  catch { prior = { ranges: [], proofs: [] }; ledger.files = []; }
  const { ranges } = prior;
  const [start, end] = range ?? [1, lineCount];
  const wanted = [start, Math.min(end, lineCount)];
  if (!wanted.every(Number.isSafeInteger) || start < 1 || start > wanted[1]) return;
  if (action === 'after-read') {
    if (!scoped) return;
    const result = input.tool_response;
    if (target.shell) {
      const output = shellOutput(result);
      if (input.error || input.is_error || typeof output !== 'string') return;
      let lines = output.split(/\r?\n/);
      if (target.numbered) lines = lines.map(line => line.replace(/^\s*\d+\t/, ''));
      if (findBlock(lines, source.slice(start - 1, wanted[1])) < 0) return;
      if (!missingRanges(ranges, wanted).length) return;
      writeAgentJson(root, name, recordRead(ledger, normalizedRel, source, sha256, prior, wanted));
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
    writeAgentJson(root, name, recordRead(ledger, normalizedRel, source, sha256, prior, [start, start + lines.length - 1]));
    return;
  }
  const missing = missingRanges(ranges, wanted);
  if (!missing.length) {
    context(input.hook_event_name, 'Текст диапазона не менялся с прошлого чтения. Используй доступные строки.');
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
  const stateDir = lstatSync(join(root, '.agent'), { throwIfNoEntry:false });
  if (stateDir && !stateDir.isDirectory()) { if (action === 'stop') console.log('{}'); return; }
  const scope = ['session', 'before-read', 'after-read', 'pre-compact', 'post-compact', 'stop'].includes(action) ? args[0] : args[1];
  const cwd = realpathSync(resolve(root, scope ?? '.'));
  const scoped = relative(root, cwd);
  if (isAbsolute(scoped) || scoped === '..' || scoped.startsWith('..' + sep)) throw new Error('Hook scope must be inside the project');

  if (action === 'session') {
    try { unlinkSync(join(root, '.agent', stateName('read-ledger', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const snapshot = captureGitSnapshot(root);
    const taskState = input.source === 'compact' || input.task_id || input.taskId ? recoverTask(root, input, snapshot.branch) : null;
    const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [detector, '--write', cwd], { ...commandOptions, cwd: root });
    const compact = input.source === 'compact';
    const recovery = compact || taskState ? formatRecoverySummary(snapshot, taskState) : '';
    if (result.status !== 0 && !recovery) throw new Error(result.error?.message ?? result.stderr.trim());
    const stack = result.status === 0 ? result.stdout.trimEnd().slice(0, 1200) : 'Сводка стека недоступна.';
    if (!compact) {
      try { unlinkSync(join(root, '.agent', stateName('compact-snapshot', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const summary = recovery || compact ? [recovery, !taskState && manualTaskHint, stack].filter(Boolean).join('\n') : stack;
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
    const taskState = recoverTask(root, input, snapshot.branch);
    writeAgentJson(root, stateName('compact-snapshot', input), snapshot);
    const recovery = formatRecoverySummary(snapshot, taskState);
    const header = taskState
      ? 'Журнал чтений сброшен перед сжатием контекста. Доступны привязанный checkpoint и снимок git.'
      : 'Журнал чтений сброшен перед сжатием контекста; сохранён автоматический снимок рабочей копии.';
    context(input.hook_event_name, [header, recovery, !taskState && manualTaskHint].filter(Boolean).join('\n'));
    return;
  }

  if (action === 'post-compact') {
    try { unlinkSync(join(root, '.agent', stateName('read-ledger', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    let snapshot = captureGitSnapshot(root);
    const currentBranch = snapshot.branch;
    if (!snapshot.available && sessionKey(input)) {
      const saved = readAgentJson(root, stateName('compact-snapshot', input), 32768);
      if (saved?.available && typeof saved.branch === 'string' && Array.isArray(saved.dirtyFiles) &&
          saved.dirtyFiles.every(path => typeof path === 'string')) snapshot = { ...saved, historical:true };
    }
    const taskState = recoverTask(root, input, currentBranch);
    const recovery = formatRecoverySummary(snapshot, taskState);
    context(
      input.hook_event_name,
      ['Восстановление после сжатия контекста:', recovery, !taskState && manualTaskHint].filter(Boolean).join('\n')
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
