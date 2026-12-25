// Local checkpoints, recovered only by an exact task key or a matching session + agent binding.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fingerprint, gitRoot, hashFile, readAgentJson, writeAgentJson } from './worktree.mjs';

import { inspectFact, storeFact } from './task-facts.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const receipt = record => digest(JSON.stringify(record)).slice(0, 24);
const taskOK = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id);
const ident = x => typeof x === 'string' && x.length > 0 && x.length <= 256;
export function sessionKey(input) {
  const session = input.session_id ?? input.sessionId;
  const agent = input.agent_id ?? input.agentId;
  if (!ident(session) || (agent != null && !ident(agent))) return null;
  return digest(JSON.stringify([session, agent ?? null])).slice(0, 24);
}
const checkpointName = task => 'task-checkpoint-' + digest(task).slice(0, 32) + '.json';
const childKey = input => input.agent_id == null && input.agentId == null ? null : sessionKey(input);
const scopedName = (task, branch, child) => checkpointName(JSON.stringify([task, branch, child]));
const bindingName = key => 'task-binding-' + key + '.json';

const readRecord = (root, name) => readAgentJson(root, name, 256 * 1024);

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

// Keep whole fields on disk. A bounded hook preview is never a substitute for omitted text.
const labels = {
  goal: /^(goal|цель)$/i, constraints: /^(constraints?|do not|запреты?|ограничени[ея])$/i,
  decisions: /^(decisions?|decision\+reason|решени[ея]|решение и причина)$/i,
  next: /^(next( step| action)?|следующий шаг|далее)$/i,
  open: /^(open|unknown|blockers?|блокер[ы]?|неизвестно|открыто)$/i,
  done: /^(done|готово|сделано)$/i, checks: /^(checks?|evidence|проверк[аи]|проверено)$/i,
  refs: /^(refs?|ссылк[аи])$/i, status: /^(status|статус)$/i,
  notes: /^(notes?|заметк[аи])$/i,
};
const required = ['goal','done','constraints','decisions','open','next'];
const fieldsOK = fields => fields && typeof fields === 'object' && !Array.isArray(fields) && Object.keys(fields).length &&
  Object.entries(fields).every(([k,v])=>Object.keys(labels).includes(k) && typeof v === 'string');
function fieldsOf(raw) {
  const fields = {}; let field = 'notes';
  for (const line of raw.trim().split(/\r?\n/)) {
    const label = /^\s*(?:[-*]\s*)?([^:]{1,48}):/.exec(line)?.[1]?.trim();
    // An unrecognized heading belongs to the current field, e.g. API: or a path with a colon.
    if (label) field = Object.keys(labels).find(key => labels[key].test(label)) ?? field;
    fields[field] = (fields[field] === undefined ? '' : fields[field] + '\n') + line;
  }
  return fields;
}
function preview(fields, full) {
  const missing = required.filter(key => !fields[key]?.replace(/^[^:]*:/, '').trim());
  const warnings = missing.length ? ['INCOMPLETE: нет полей ' + missing.join(', ') + '.'] : [];
  const order = ['next','constraints','decisions','goal','done','open','checks','refs','status','notes'];
  const keys = order.filter(key => fields[key]);
  const clipped = [];
  // Share the preview budget fairly. Short fields release unused space to longer ones.
  const limit = 1000;
  let left = limit, count = keys.length;
  const shown = {};
  for (const key of [...keys].sort((a,b) => fields[a].length - fields[b].length)) {
    const n = Math.floor(left / count--);
    if (!full && fields[key].length > n) { shown[key] = fields[key].slice(0, n-1) + '…'; clipped.push(key); }
    else shown[key] = fields[key];
    left -= shown[key].length;
  }
  if (clipped.length) warnings.push('INCOMPLETE: сокращены ' + clipped.join(', ') + '; до действия: load --field KEY (или --full) с тем же ключом и областью.');
  return [...warnings, ...keys.map(k=>shown[k])].join('\n');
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

function activeTask(root, input, branch) {
  const key = sessionKey(input), child = childKey(input);
  if ((input.agent_id != null || input.agentId != null) && !child) return null;
  const task = input.task_id ?? input.taskId ?? (key && readRecord(root, bindingName(key))?.task);
  if (!taskOK(task)) return null;
  let record = readRecord(root, scopedName(task,branch,child));
  // V1 stored no owner. Only an explicit root task or an existing root binding may read it.
  if (!record && child === null && !lstatSync(join(root,'.agent',scopedName(task,branch,child)),{throwIfNoEntry:false})) record = readRecord(root, checkpointName(task));
  if (!record || record.task !== task || record.root !== root || record.branch !== branch || record.done !== false) return null;
  const legacy=record.version===1 && child===null && typeof record.summary==='string';
  if (!legacy && !(record.version===2 && record.child===child && typeof record.owner==='string' && fieldsOK(record.fields))) return null;
  const parent = child && readRecord(root,scopedName(task,branch,null));
  if (parent?.done) return null;
  return {record,parent,child,task,legacy};
}

export function recoverTask(root, input, branch, full = false, field = null, fact = null) {
  const active=activeTask(root,input,branch);
  if(!active) return null;
  const {record,parent,child,task,legacy}=active;
  if (fact) {
    if(legacy) return null;
    const value=inspectFact(root,record,fact,parent ? receipt(parent) : null,normalizedInputs);
    return value ? JSON.stringify(value) : null;
  }
  if (field==='facts') return JSON.stringify({ids:legacy ? [] : (record.facts??[]).map(f=>f.id).sort(),sourceTextDelivered:false});
  let summary;
  if (legacy) {
    summary = 'INCOMPLETE: legacy v1; исходные ограничения могли быть обрезаны.' +
      (field ? ' Нет полей v2; используй явный load.' : '\n' + record.summary.slice(0,1200));
  } else {
    summary = field ? (record.fields[field] || ('INCOMPLETE: поле '+field+' отсутствует.')) : preview(record.fields,full);
    if(!field && record.facts?.length) summary+='\nFACTS: '+record.facts.length+'; load --field facts для списка, --fact ID для проверки входов выбранного вывода.';
  }
  let fresh = false;
  try {
    fresh = Boolean(!record.changedScope && (!child || record.parent === (parent ? receipt(parent) : null)) && record.print && record.revision && record.revision === revision(root) &&
      inputsPrint(root, normalizedInputs(root, record.inputs)) === record.print);
  } catch { /* Corrupt or unverifiable metadata cannot make a check fresh. */ }
  const status = fresh ? 'Сохранённая запись, не новый запуск.' : 'STALE/UNKNOWN: входы, родительская задача или ревизия не подтверждены. CHECK — исторический, NEXT сначала сверь.';
  return `Задача ${task} [receipt ${receipt(record)}]. ${status}\n${summary}`;
}

function main() {
  const { values, positionals: [action, ...extra] } = parseArgs({ allowPositionals: true, options: {
    field:{type:'string'}, fact:{type:'string'}, 'if-receipt':{type:'string'}, full:{type:'boolean'}, takeover:{type:'boolean'}, task: { type: 'string' }, session: { type: 'string' }, agent: { type: 'string' }, input: {type:'string',multiple:true},
  } });
  if (!['save','patch','load'].includes(action) || extra.length || !taskOK(values.task) || (action !== 'load' && (values.full || values.field)) ||
      (values.field && (values.full || (!Object.keys(labels).includes(values.field) && values.field!=='facts'))) ||
      (values.fact!==undefined && (!taskOK(values.fact) || action==='save' || values.full || values.field || (action==='load' && values.input))) || (action === 'load' && (values.takeover || values['if-receipt'])))
    throw new Error('Usage: task-state.mjs save|patch|load --task KEY [--full | --field KEY (load)] [--fact ID (patch: JSON stdin; load: JSON result)] [--if-receipt ID / --takeover (write)] [--session ID [--agent ID]] [--input RELFILE ...]; save reads notes from stdin');
  const root = gitRoot(process.cwd()) ?? realpathSync(process.cwd());
  const branchRes = spawnSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
  const input = { task_id: values.task, session_id: values.session, agent_id: values.agent };
  const key = sessionKey(input);
  if ((values.agent != null || values.session != null) && !key) throw new Error('Expected a nonempty session ID and an optional agent ID');
  if (action !== 'load') {
    const raw = readFileSync(0, 'utf8');
    if (!raw.trim() || Buffer.byteLength(raw) > 32768) throw new Error('Expected 1–32768 bytes of task notes on stdin');
    const inputs = normalizedInputs(root, values.input ?? []);
    const child = childKey(input), owner = key ?? 'manual';
    const name = scopedName(values.task,branch,child);
    const dir = join(root,'.agent');
    mkdirSync(dir,{recursive:true});
    if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe .agent directory');
    // Exclusive create serializes ownership check + write. A crashed writer leaves a visible lock.
    const lock = join(dir,name.replace(/\.json$/, '-lock.json'));
    try { mkdirSync(lock); } catch (e) { if (e.code !== 'EEXIST') throw e; throw new Error('Checkpoint busy; verify writer before clearing stale lock: '+lock); }
    try {
      const previous = readRecord(root,name);
      if (lstatSync(join(dir,name),{throwIfNoEntry:false}) && (!previous || previous.owner !== owner) && !values.takeover)
        throw new Error('Checkpoint has another or unknown owner; use a child scope, or --takeover after an agreed handoff');
      if (values['if-receipt'] && (!previous || receipt(previous) !== values['if-receipt']))
        throw new Error('STALE: checkpoint changed; load again before updating');
      if (previous && owner === 'manual' && !values['if-receipt'] && !values.takeover)
        throw new Error('Anonymous update requires --if-receipt ID from load, or an agreed --takeover');
      const patch = action === 'patch';
      if (patch && (previous?.version !== 2 || previous.done || !fieldsOK(previous.fields))) throw new Error('Patch requires an active v2 checkpoint');
      const parent = child && readRecord(root,scopedName(values.task,branch,null));
      if (parent?.done) throw new Error('Parent task is closed');
      let record;
      if (values.fact) {
        if(previous.root!==root || previous.branch!==branch || previous.task!==values.task || previous.child!==child)
          throw new Error('Fact requires the active worktree and task scope');
        record=storeFact(root,previous,values.fact,raw,inputs,parent ? receipt(parent) : null);
        record.owner=owner;
      } else {
        const incoming = fieldsOf(raw);
        const closing = /^STATUS:\s*done\b/im.test(raw);
        if (!patch && previous?.version === 2 && !previous.done && !closing) {
          const dropped = required.filter(k=>previous.fields?.[k] && !incoming[k]);
          if (dropped.length) throw new Error('INCOMPLETE: would drop '+dropped.join(', ')+'; use patch, or explicitly set fields to none');
        }
        const fields = patch ? {...previous.fields,...incoming} : incoming;
        if (Buffer.byteLength(Object.values(fields).join('\n')) > 32768) throw new Error('Checkpoint exceeds 32768 bytes; provide concise fields and references');
        if (patch && values.input && !incoming.checks) throw new Error('Rebinding input evidence requires an explicit CHECK (or CHECK: unknown)');
        const keepEvidence = patch && !incoming.checks;
        const scopeChanged = ['goal','constraints','decisions'].some(k=>incoming[k] && incoming[k] !== previous?.fields[k]);
        const scopedInputs = patch && !values.input ? previous.inputs : inputs;
        record = { version:2, task:values.task, root, branch, child, owner, fields, done:closing, inputs:scopedInputs,
          changedScope: Boolean(keepEvidence && (scopeChanged || previous.changedScope)),
          parent:keepEvidence ? previous.parent : (parent ? receipt(parent) : null),
          revision:keepEvidence ? previous.revision : revision(root),
          print:keepEvidence ? previous.print : inputsPrint(root,scopedInputs) };
        if (previous?.version===2 && !previous.done && !closing && previous.facts) record.facts=previous.facts;
      }
      if (Buffer.byteLength(JSON.stringify(record,null,2)) + 1 > 256*1024) throw new Error('Checkpoint exceeds read limit; shorten notes or facts');
      writeAgentJson(root, name, record);
    } finally { rmdirSync(lock); }
  } else {
    const recovered = recoverTask(root, input, branch, values.full, values.field, values.fact);
    if (!recovered) { console.error('UNKNOWN: no matching active checkpoint in this worktree and branch'); process.exitCode = 2; return; }
    console.log(recovered);
  }
  if (key) writeAgentJson(root, bindingName(key), {task:values.task});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error('task-state: ' + error.message); process.exitCode = 1; }
}
