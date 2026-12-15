import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

function parseQuietArgs(argv) {
  let tail = 40;
  let timeout = 120_000;
  let cwd = process.cwd();
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      i += 1;
      break;
    }
    if (arg === '--tail') {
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
    throw new Error('Usage: node quiet-run.mjs [--tail N] [--timeout MS] [--cwd DIR] [--] <cmd> [args...]');
  }
  return { tail, timeout, cwd, command };
}

function main() {
  const { tail, timeout, cwd, command } = parseQuietArgs(process.argv.slice(2));
  const [bin, ...args] = command;
  const start = performance.now();
  const result = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const label = command.join(' ');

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
  const lines = combined ? combined.split(/\r?\n/) : [];
  const snippet = lines.slice(-tail).join('\n');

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
