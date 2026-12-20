// Local checkpoints, recovered only by an exact task key or a matching session + agent binding.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fingerprint, gitRoot, hashFile, readAgentJson, writeAgentJson } from './worktree.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const taskOK = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id);
const ident = x => typeof x === 'string' && x.length > 0 && x.length <= 256;
export function sessionKey(input) {
  const session = input.session_id ?? input.sessionId;
  const agent = input.agent_id ?? input.agentId;
  if (!ident(session) || (agent != null && !ident(agent))) return null;
  return digest(JSON.stringify([session, agent ?? null])).slice(0, 24);
}
const checkpointName = task => 'task-checkpoint-' + digest(task).slice(0, 32) + '.json';
const bindingName = key => 'task-binding-' + key + '.json';

const readRecord = (root, name) => readAgentJson(root, name, 32768);

function revision(root) {
  const res = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  return res.status === 0 ? res.stdout.trim() : null;
}

// Scope is an explicit declaration, not automatic dependency discovery. Never follow links outside the worktree.
function inputsPrint(root, paths) {
  try {
    if (!paths.length) return fingerprint(root);
    const hash = createHash('sha256');
    for (const path of paths) {
      const file = join(root, path);
      if (!existsSync(file) || realpathSync(file) !== file) return null;
      const stat = lstatSync(file);
      if (!stat.isFile()) return null;
      hash.update(JSON.stringify([path, stat.mode, stat.size]));
      hashFile(hash, file);
    }
    return hash.digest('hex');
  } catch { return null; }
}

function summarize(raw) {
  // A long narrative must not evict the decision the next session should evaluate.
  const key = /^\s*(?:[-*]\s*)?(NEXT(?:\s+(?:STEP|ACTION))?|следующий\s+шаг|далее|GOAL|цель|CHECKS?|проверки?|BLOCKER|блокер)\s*:/i;
  const lines = raw.trim().split(/\r?\n/).filter(Boolean);
  const priority = lines.filter(line => key.test(line)).sort((a,b) => {
    const next = line => /^(?:next|следующий|далее)/i.test(key.exec(line)[1]);
    return Number(next(b)) - Number(next(a));
  });
  return [...new Set([...priority, ...lines.slice(-2), ...lines.slice(0, 25)])].slice(0, 25)
    .map(line => line.slice(0, 360)).join('\n').slice(0, 1200);
}

function normalizedInputs(root, paths) {
  if (!Array.isArray(paths) || paths.length > 32) throw new Error('Specify at most 32 relative input files');
  return [...new Set(paths.map(path => {
    if (typeof path !== 'string' || path.length > 256 || !path || isAbsolute(path)) throw new Error('Expected a relative input file');
    const rel = relative(root, resolve(root, path));
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || /^(?:\.git|\.agent)(?:\/|$)/.test(rel)) throw new Error('Input outside project sources');
    return rel;
  }))].sort();
}

export function recoverTask(root, input, branch) {
  const key = sessionKey(input);
  const task = input.task_id ?? input.taskId ?? (key && readRecord(root, bindingName(key))?.task);
  if (!taskOK(task)) return null;
  const record = readRecord(root, checkpointName(task));
  if (record?.version !== 1 || record.task !== task || record.root !== root || record.branch !== branch ||
      typeof record.summary !== 'string' || record.done) return null;
  let fresh = false;
  try {
    fresh = Boolean(record.print && record.revision && record.revision === revision(root) &&
      inputsPrint(root, normalizedInputs(root, record.inputs)) === record.print);
  } catch { /* Corrupt or unverifiable metadata cannot make a check fresh. */ }
  const status = fresh ? 'Сохранённая запись, не новый запуск.' : 'STALE/UNKNOWN: входы или ревизия не подтверждены. CHECK — исторический, NEXT сначала сверь.';
  return `Задача ${task}. ${status}\n${record.summary.slice(0, 1200)}`;
}

function main() {
  const { values, positionals: [action, ...extra] } = parseArgs({ allowPositionals: true, options: {
    task: { type: 'string' }, session: { type: 'string' }, agent: { type: 'string' }, input: {type:'string',multiple:true},
  } });
  if (!['save','load'].includes(action) || extra.length || !taskOK(values.task))
    throw new Error('Usage: task-state.mjs save|load --task KEY [--session ID [--agent ID]] [--input RELFILE ...]; save reads notes from stdin');
  const root = gitRoot(process.cwd()) ?? realpathSync(process.cwd());
  const branchRes = spawnSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
  const input = { task_id: values.task, session_id: values.session, agent_id: values.agent };
  const key = sessionKey(input);
  if ((values.agent != null || values.session != null) && !key) throw new Error('Expected a nonempty session ID and an optional agent ID');
  if (action === 'save') {
    const raw = readFileSync(0, 'utf8');
    if (!raw.trim() || Buffer.byteLength(raw) > 32768) throw new Error('Expected 1–32768 bytes of task notes on stdin');
    const inputs = normalizedInputs(root, values.input ?? []);
    const record = { version: 1, task: values.task, root, branch, revision: revision(root), inputs, print: inputsPrint(root, inputs),
      done: /^STATUS:\s*done\b/im.test(raw), summary: summarize(raw) };
    writeAgentJson(root, checkpointName(values.task), record);
  } else {
    const recovered = recoverTask(root, input, branch);
    if (!recovered) { console.error('UNKNOWN: no matching active checkpoint in this worktree and branch'); process.exitCode = 2; return; }
    console.log(recovered);
  }
  if (key) writeAgentJson(root, bindingName(key), {task:values.task});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error('task-state: ' + error.message); process.exitCode = 1; }
}
