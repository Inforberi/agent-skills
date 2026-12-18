import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

function parseQuietArgs(argv) {
  let tail = 40;
  let log;
  let timeout = 120_000;
  let cwd = process.cwd();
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
    throw new Error('Usage: node quiet-run.mjs [--log PATH] [--tail N] [--timeout MS] [--cwd DIR] [--] <cmd> [args...]');
  }
  return { tail, timeout, cwd, command, log };
}

function main() {
  const { tail, timeout, cwd, command, log } = parseQuietArgs(process.argv.slice(2));
  const [bin, ...args] = command;
  const start = performance.now();
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const label = bin;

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
