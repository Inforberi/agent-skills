import { closeSync, constants, copyFileSync, ftruncateSync, mkdtempSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';
import { plan, shellQuote } from './affected-checks.mjs';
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
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 2_147_483_647) throw new Error('--timeout must be 100–2147483647 ms');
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
    let failedTargets = previous?.version === 2 && Array.isArray(previous.failedTargets) ? previous.failedTargets : [];
    if (!paths?.length) failedTargets = [];
    // Only an exact argv + cwd match in the independently derived plan can yield PASS (wrappers included).
    if (stable && paths.length && (!command[0].startsWith('/') || failedTargets.length)) {
      const key = command.map(shellQuote).join(' ');
      const pending = failedTargets.findIndex(item => item.cwd === scope && item.command === key);
      const changed = previous?.fingerprint !== print;
      // The dependency graph is only needed to confirm a failed targeted check, or revalidate one after edits.
      const { full, incomplete, targeted } = plan(root, paths, { targets: !ok || (changed && failedTargets.length > 0) });
      if (changed) failedTargets = failedTargets.filter(item => targeted.some(check => check.cwd === item.cwd && check.command === item.command));
      const match = full.find(item => item.cwd === scope && item.command === key);
      if (match) {
        const old = checks.findIndex(item => item.cwd === scope && item.command === key);
        if (old >= 0) checks.splice(old, 1);
        checks.push({ ...match, ok });
      }
      failedTargets = failedTargets.filter(item => item.cwd !== scope || item.command !== key);
      if (!ok && targeted.some(item => item.cwd === scope && item.command === key)) {
        failedTargets.push({ cwd: scope, command: key, status: result.error ? 'BLOCKED' : 'FAIL' });
      }
      if (ok && failedTargets.length) verification = failedTargets.some(item => item.status === 'FAIL') ? 'FAIL' : 'BLOCKED';
      else if (ok && (match || pending >= 0) && !incomplete && full.length && full.every(required => checks.some(item =>
        item.ok && item.command === required.command && item.cwd === required.cwd))) verification = 'PASS';
    }
    writeAgentJson(root, 'last-check.json', {
      version: 2, fingerprint: after, status: ok ? 'ok' : 'fail', verification, checks, failedTargets,
      cwd: scope, at: new Date().toISOString(),
    });
  } catch {
    console.error('quiet-run: результат проверки не записан');
  }
}

// Keep a bounded tail, each current line's short prefix and a bounded
// neighborhood of the first diagnostic. A long line may place its error after
// the visible prefix; the diagnostic heuristic must still inspect all chunks.
function outputTail(limit) {
  const fresh = () => ({prefix:'', lookbehind:'', total:0, diagnostic:null});
  const ring = [], pending = [fresh(),fresh()];
  const diagnosticPattern = /(?<![\p{L}\p{N}_])(?:error|fatal|exception|panic|failed|fail|ошибка|ошибки|ошибку|ошибок|ошибкой|сбой)(?![\p{L}\p{N}_])/iu;
  let count = 0, first;
  function line(state) {
    const text = state.prefix.replace(/\r$/, '');
    const item = { n: count++, text, clipped: state.total > 600 };
    ring[item.n % limit] = item;
    if (!first && state.diagnostic) first = { ...item, text: item.clipped ? state.diagnostic : text };
  }
  function part(state, text, complete) {
    if (state.prefix.length < 601) state.prefix += text.slice(0,601-state.prefix.length);
    const joined = state.lookbehind + text;
    if (!state.diagnostic) {
      const match = diagnosticPattern.exec(joined);
      // A word ending at a chunk boundary may continue in the next chunk.
      if (match && (complete || match.index+match[0].length < joined.length)) {
        const offset = state.total - state.lookbehind.length + match.index;
        if (offset >= 500) {
          const start = Math.max(0,match.index-80);
          state.diagnostic = '…'+joined.slice(start,start+598);
        } else state.diagnostic = state.prefix;
      }
    } else if (state.diagnostic.length < 600 && state.diagnostic.startsWith('…')) {
      state.diagnostic += text.slice(0,600-state.diagnostic.length);
    } else if (!state.diagnostic.startsWith('…')) state.diagnostic=state.prefix;
    state.total += text.length;
    state.lookbehind=joined.slice(-24);
  }
  return {
    add(channel, chunk) {
      const parts = chunk.split('\n');
      for (let i = 0; i < parts.length; i++) {
        const complete = i < parts.length-1, state = pending[channel];
        part(state,parts[i],complete);
        if (complete) { line(state); pending[channel]=fresh(); }
      }
    },
    end(channel) {
      const state = pending[channel];
      if (state.total) { part(state,'',true); line(state); }
      pending[channel]=fresh();
    },
    report() {
      const items = [];
      for (let i = Math.max(0, count - limit); i < count; i++) {
        const item=ring[i % limit];
        items.push(first?.n === item.n ? first : item);
      }
      const outside = first && first.n < (items[0]?.n ?? 0);
      if (limit > 1 && outside) items[0] = first;
      // With an explicitly single-line tail, preserve that final row and label
      // one extra bounded first diagnostic rather than silently dropping it.
      const extra = limit === 1 && outside ? first : null;
      const format = ({text,clipped}) => clipped ? text.slice(0,599) + '…' : text;
      const text = items.map(format).join('\n');
      return {text, omitted:count-items.length-Number(Boolean(extra)),
        clipped:items.filter(i=>i.clipped).length+Number(Boolean(extra?.clipped)),
        ...(extra ? { firstOutside:format(extra) } : {})};
    },
  };
}

// A private spool keeps --log failure-only, preserves the existing file, and never buffers an entire build.
function diagnosticLog(path) {
  if (!path) return;
  let dir, fd, size = 0, end = 0, error;
  try {
    dir = mkdtempSync(join(tmpdir(), 'quiet-run-'));
    fd = openSync(join(dir, 'output'), 'wx', 0o600);
  } catch (e) { error = e; }
  return {
    add(text) {
      if (error) return;
      try {
        const chunk = Buffer.from(text);
        for (let offset = 0; offset < chunk.length;) offset += writeSync(fd, chunk, offset, chunk.length - offset);
        // Keep the historical log format without a final newline.
        let last = chunk.length;
        while (last && [9, 10, 13, 32].includes(chunk[last - 1])) last--;
        if (last) end = size + last;
        size += chunk.length;
      } catch (e) { error = e; }
    },
    finish(failed) {
      try {
        if (error) throw error;
        if (failed) ftruncateSync(fd, end);
        if (failed) {
          copyFileSync(join(dir, 'output'), path, constants.COPYFILE_EXCL);
          console.error('log: ' + path);
        }
      } catch (e) { if (failed) console.error('log unavailable: ' + e.code); }
      finally {
        if (fd !== undefined) closeSync(fd);
        if (dir) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

async function main() {
  const { tail, timeout, cwd, command, log, record } = parseQuietArgs(process.argv.slice(2));
  const [bin, ...args] = command;
  const before = record && snapshot(cwd);
  const start = performance.now(), output = outputTail(tail);
  const group = process.platform !== 'win32';
  const child = spawn(bin, args, { cwd, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
  const spool = diagnosticLog(log);
  for (const [channel, stream] of [child.stdout, child.stderr].entries()) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => { output.add(channel, chunk); spool?.add(chunk); });
    stream.on('end', () => output.end(channel));
  }
  let error, timedOut = false, interrupted, force;
  function kill(signal) {
    if (!child.pid) return;
    try { if (group) process.kill(-child.pid, signal); else child.kill(signal); }
    catch (e) { if (e.code !== 'ESRCH') error ??= e; }
  }
  function stop(signal) {
    kill(signal);
    force ??= setTimeout(() => {
      kill('SIGKILL');
      // A detached descendant can retain a pipe after the tracked process group is gone.
      child.stdout.destroy(); child.stderr.destroy();
    }, 500);
  }
  const interrupt = () => { interrupted = 130; stop('SIGINT'); }, terminate = () => { interrupted = 143; stop('SIGTERM'); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  const timer = setTimeout(() => { timedOut = true; stop('SIGTERM'); }, timeout);
  const result = await new Promise(resolve => {
    child.once('error', e => { error = e; });
    child.once('close', (status, signal) => resolve({ status, signal, error: timedOut ? Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) : error ?? (interrupted && Object.assign(new Error('interrupted'), { code: 'ECANCELED' })) }));
  });
  clearTimeout(timer); clearTimeout(force);
  process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
  const seconds = ((performance.now() - start) / 1000).toFixed(1), ok = result.status === 0 && !result.error;
  if (record) recordCheck(before, cwd, command, result);
  spool?.finish(!ok);
  if (ok) { console.log(`ok: ${bin} (${seconds}s)`); return; }
  if (result.error && !timedOut) output.add(1, result.error.message + '\n');
  const code = timedOut ? 'timeout' : (result.status ?? result.signal ?? result.error?.code ?? 'error');
  const { text:snippet, omitted, clipped, firstOutside } = output.report();
  const truncation = omitted || clipped ? ` [${omitted} lines omitted; ${clipped} shown lines clipped${log ? '' : '; full output not retained'}]` : '';
  console.error(`fail (${code}, ${seconds}s): ${bin}${truncation}`);
  if (firstOutside) console.error('first diagnostic outside tail: ' + firstOutside);
  if (snippet) console.error(snippet);
  process.exitCode = timedOut ? 124 : interrupted ?? (result.status > 0 ? result.status : 1);
}

try {
  await main();
} catch (error) {
  console.error(`quiet-run: ${error.message}`);
  process.exitCode = 1;
}
