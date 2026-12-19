import { realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { relative, resolve, sep } from 'node:path';
import { plan } from './affected-checks.mjs';
import { changedPaths, fingerprint, gitRoot, readAgentJson, writeAgentJson } from './worktree.mjs';

function parseQuietArgs(argv) {
  let tail = 40;
  let log;
  let timeout = 120_000;
  let cwd = process.cwd();
  let record = true;
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      i += 1;
      break;
    }
    if (arg === '--log') {
      log = argv[++i];
      if (!log) throw new Error('--log requires a new file path');
      i += 1;
    } else if (arg === '--tail') {
      tail = Number(argv[++i]);
      if (!Number.isInteger(tail) || tail < 1) throw new Error('--tail must be a positive integer');
      i += 1;
    } else if (arg === '--timeout') {
      timeout = Number(argv[++i]);
      if (!Number.isInteger(timeout) || timeout < 100) throw new Error('--timeout must be >= 100 ms');
      i += 1;
    } else if (arg === '--no-record') {
      record = false;
      i += 1;
    } else if (arg === '--cwd') {
      cwd = resolve(argv[++i] ?? '');
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}". Use "--" before the command.`);
    } else {
      break;
    }
  }

  const command = argv.slice(i);
  if (!command.length) {
    throw new Error('Usage: node quiet-run.mjs [--log PATH] [--tail N] [--timeout MS] [--cwd DIR] [--no-record] [--] <cmd> [args...]');
  }
  return { tail, timeout, cwd, command, log, record };
}

function snapshot(cwd) {
  try {
    const root = gitRoot(cwd);
    if (!root) return;
    const paths = changedPaths(root);
    return { root, paths, print: fingerprint(root, paths) };
  } catch { return; }
}

function recordCheck(before, cwd, command, result) {
  if (!before) return;
  const { root, paths, print } = before;
  try {
    const after = fingerprint(root);
    const previous = readAgentJson(root, 'last-check.json');
    const scope = relative(root, realpathSync(cwd)).split(sep).join('/') || '.';
    const ok = result.status === 0 && !result.error;
    const stable = print && after === print;
    const checks = stable && previous?.version === 2 && previous.fingerprint === print && Array.isArray(previous.checks)
      ? previous.checks : [];
    let verification = !after || !print || result.error ? 'BLOCKED' : !stable ? 'STALE' : !ok ? 'FAIL' : 'PARTIAL';
    if (stable && paths.length && /^[a-z0-9.-]+$/i.test(command[0])) {
      const { full, incomplete } = plan(root, paths, { targets: false });
      const match = full.find(item => item.cwd === scope && item.command.split(' ').length === command.length
        && item.command.split(' ').every((word, i) => word === command[i]));
      if (match) {
        const old = checks.findIndex(item => item.cwd === scope && item.command === match.command);
        if (old >= 0) checks.splice(old, 1);
        checks.push({ ...match, ok });
      }
      if (ok && match && !incomplete && full.every(required => checks.some(item =>
        item.ok && item.command === required.command && item.cwd === required.cwd))) verification = 'PASS';
    }
    writeAgentJson(root, 'last-check.json', {
      version: 2, fingerprint: after, status: ok ? 'ok' : 'fail', verification, checks,
      cwd: scope, at: new Date().toISOString(),
    });
  } catch {
    console.error('quiet-run: результат проверки не записан');
  }
}

function main() {
  const { tail, timeout, cwd, command, log, record } = parseQuietArgs(process.argv.slice(2));
  const [bin, ...args] = command;
  const before = record && snapshot(cwd);
  const start = performance.now();
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const label = bin;
  if (record) recordCheck(before, cwd, command, result);

  if (result.status === 0 && !result.error) {
    console.log(`ok: ${label} (${seconds}s)`);
    return;
  }

  const timedOut = result.error?.code === 'ETIMEDOUT';
  const code = timedOut ? 'timeout' : (result.status ?? result.signal ?? result.error?.code ?? 'error');
  const combined = [result.stdout, result.stderr, result.error && !timedOut ? result.error.message : '']
    .filter(Boolean)
    .join('\n')
    .trimEnd();
  if (log) {
    try {
      writeFileSync(log, combined, { flag: 'wx', mode: 0o600 });
      console.error('log: ' + log);
    } catch (error) {
      console.error('log unavailable: ' + error.code);
    }
  }
  const lines = combined ? combined.split(/\r?\n/) : [];
  const first = lines.findIndex(line => /\b(error|fatal|exception|panic|failed|fail)\b/i.test(line));
  const output = lines.slice(-tail);
  if (first >= 0 && first < lines.length - tail && tail > 1) {
    output.splice(0, 1, lines[first]);
  }
  const snippet = output.map(line => line.length > 600 ? line.slice(0, 599) + '…' : line).join('\n');

  console.error(`fail (${code}, ${seconds}s): ${label}`);
  if (snippet) console.error(snippet);
  process.exitCode = timedOut ? 124 : (typeof result.status === 'number' && result.status > 0 ? result.status : 1);
}

try {
  main();
} catch (error) {
  console.error(`quiet-run: ${error.message}`);
  process.exitCode = 1;
}
