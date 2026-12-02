import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const [action, ...args] = process.argv.slice(2);
const event = action === 'session' ? 'SessionStart' : 'PostToolUse';
const commandOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 1024 * 1024 };

function context(text) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

function projectDir(cwd) {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { ...commandOptions, cwd });
  return realpathSync(git.status === 0 ? git.stdout.replace(/\r?\n$/, '') : cwd);
}

function main() {
  if (!['session', 'after-edit'].includes(action)) throw new Error('Expected session or after-edit');
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (input.hook_event_name !== event) return;
  if (event === 'PostToolUse' && !['apply_patch', 'Edit', 'Write', 'MultiEdit'].includes(input.tool_name)) return;
  const root = projectDir(input.cwd ?? process.cwd());
  const scope = action === 'session' ? args[0] : args[1];
  const cwd = realpathSync(resolve(root, scope ?? '.'));
  const scoped = relative(root, cwd);
  if (isAbsolute(scoped) || scoped === '..' || scoped.startsWith('..' + sep)) throw new Error('Hook scope must be inside the project');

  if (action === 'session') {
    const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [detector, '--write', cwd], { ...commandOptions, cwd: root });
    if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim());
    context(result.stdout.trimEnd().slice(0, 1600));
    return;
  }

  const [runner] = args;
  if (!runner || !isAbsolute(runner)) throw new Error('Specify an absolute path to the approved formatter/linter script');
  const result = spawnSync('sh', [runner], { ...commandOptions, cwd });
  if (result.status !== 0) {
    const diagnostics = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n').trim().split(/\r?\n/).slice(-20).join('\n');
    context(`Быстрая проверка проекта завершилась ошибкой (${result.status ?? result.signal ?? 'hook'}). Вывод команды:\n${diagnostics.slice(-2400)}`);
  }
}

try {
  main();
} catch (error) {
  console.error('project-hook: ' + error.message);
  process.exitCode = 1;
}
