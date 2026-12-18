import { requestedRange, mergeRanges, missingRanges } from './read-ranges.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const [action, ...args] = process.argv.slice(2);
const expectedPhase = action === 'session' ? 'session'
  : action === 'before-read' ? 'before'
  : action === 'pre-compact' ? 'pre-compact'
  : action === 'post-compact' ? 'post-compact'
  : 'after';
const commandOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 1024 * 1024 };

const readTools = new Set(['Read', 'read_file']);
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
  const trimmed = raw.trim().split(/\r?\n/).slice(0, 25).join('\n').slice(0, 1200);
  return trimmed || null;
}

function formatRecoverySummary(snapshot, taskState) {
  const parts = [];
  if (snapshot.branch) parts.push(`Ветка: ${snapshot.branch}`);
  if (snapshot.dirtyFiles.length) parts.push(`Изменения в рабочей копии:\n${snapshot.dirtyFiles.join('\n')}`);
  if (taskState) parts.push(`Состояние задачи (.agent/task-state.md):\n${taskState}`);
  return parts.join('\n');
}

function handleRead(root, cwd, input) {
  const path = input.tool_input?.file_path ?? input.tool_input?.path ?? input.tool_input?.Path;
  if (typeof path !== 'string' || !path) return;
  const abs = resolve(input.cwd ?? cwd, path);
  if (!existsSync(abs)) return;
  const stat = lstatSync(abs);
  if (!stat.isFile()) return;
  const real = realpathSync(abs);
  const rel = relative(root, real);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return;

  const content = readFileSync(real);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const source = content.toString('utf8').split(/\r?\n/);
  if (source.at(-1) === '') source.pop();
  const lineCount = source.length;
  const range = requestedRange(input.tool_input);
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
  if (!['session', 'before-read', 'after-read', 'pre-compact', 'post-compact', 'after-edit', 'after-file-edit'].includes(action)) {
    throw new Error('Expected session, before-read, after-read, pre-compact, post-compact, after-edit or after-file-edit');
  }
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (phaseOf(input.hook_event_name) !== expectedPhase) return;
  if (expectedPhase === 'before' && !readTools.has(input.tool_name)) return;
  if (expectedPhase === 'after' && !(action === 'after-read' ? readTools : editTools).has(input.tool_name)) return;

  const root = projectDir(input.cwd ?? process.cwd());
  const scope = ['session', 'before-read', 'after-read', 'pre-compact', 'post-compact'].includes(action) ? args[0] : args[1];
  const cwd = realpathSync(resolve(root, scope ?? '.'));
  const scoped = relative(root, cwd);
  if (isAbsolute(scoped) || scoped === '..' || scoped.startsWith('..' + sep)) throw new Error('Hook scope must be inside the project');

  if (action === 'session') {
    try { unlinkSync(join(root, '.agent', stateName('read-ledger', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const snapshot = captureGitSnapshot(root);
    const taskState = readActiveTaskState(root, snapshot.branch);
    const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [detector, '--write', cwd], { ...commandOptions, cwd: root });
    if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim());
    let summary = result.stdout.trimEnd().slice(0, 1200);
    if (input.source === 'compact') {
      const recovery = formatRecoverySummary(snapshot, taskState);
      if (recovery) summary += `\nВосстановление после сжатия:\n${recovery}`;
    } else {
      try { unlinkSync(join(root, '.agent', stateName('compact-snapshot', input))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    context(input.hook_event_name, summary.slice(0, 2400));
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
  process.exitCode = 1;
}
