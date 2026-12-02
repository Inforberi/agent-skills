import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

const seed = new URL('../assets/skills.lock', import.meta.url);
const sha = /^[a-f0-9]{40}$/i;
const label = /^[a-z0-9][a-z0-9-]*$/;
const stackKey = /^(?:lang|framework|db|orm|ui|graphics|test|infra|ci|concern|task|tool):[a-z0-9][a-z0-9-]*$/;
const github = /^https:\/\/github\.com\/[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i;
const bundle = 'https://github.com/Inforberi/agent-skills';
const lockFile = 'skills.lock';

function entries({ version, skills }) {
  if (version !== 1 || !Array.isArray(skills)) throw new Error('Invalid skills.lock format');
  const approved = new Map();
  for (const skill of skills) {
    if (!skill || typeof skill.name !== 'string' || !label.test(skill.name)) throw new Error('Invalid skill name in skills.lock');
    if (approved.has(skill.name)) throw new Error('Duplicate skill: ' + skill.name);
    const validSource = skill.source === 'bundle'
      ? skill.revision === 'bundle'
      : typeof skill.source === 'string' && github.test(skill.source) && !/\/\.{1,2}$/.test(skill.source)
        && typeof skill.revision === 'string' && sha.test(skill.revision);
    if (!validSource || typeof skill.license !== 'string' || !/^[\w.+-]+$/.test(skill.license)
        || !Number.isSafeInteger(skill.maxTokens) || skill.maxTokens < 1
        || !Array.isArray(skill.keys) || !skill.keys.every(key => typeof key === 'string' && stackKey.test(key))
        || (skill.explicit !== undefined && typeof skill.explicit !== 'boolean')) {
      throw new Error('Invalid lock entry: ' + skill.name);
    }
    approved.set(skill.name, skill);
  }
  return approved;
}

function readEntries(file) {
  return entries(JSON.parse(readFileSync(file, 'utf8')));
}

function projectLockPath() {
  const file = realpathSync(lockFile);
  const path = relative(realpathSync(process.cwd()), file);
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('skills.lock must resolve inside the project');
  }
  return file;
}

function mergeDefaults(defaults) {
  const file = projectLockPath();
  const text = readFileSync(file, 'utf8');
  const lock = JSON.parse(text);
  const registered = entries(lock);
  const current = registered.get('unslop');
  const replacement = defaults.get('unslop');
  const missing = [...defaults.values()].filter(skill => skill.source === 'bundle' && !registered.has(skill.name));
  const oldMockup = current && replacement && Object.keys(current).length === 7
    && current.source === replacement.source && current.revision === replacement.revision
    && current.license === replacement.license && current.maxTokens === replacement.maxTokens
    && current.explicit === true && current.keys.length === 1 && current.keys[0] === 'task:design-review';
  if (!missing.length && !oldMockup) return;
  if (oldMockup) lock.skills[lock.skills.indexOf(current)] = replacement;
  lock.skills.push(...missing);

  const draft = mkdtempSync(join(dirname(file), '.skills-lock-'));
  try {
    const updated = join(draft, lockFile);
    writeFileSync(updated, JSON.stringify(lock, null, 2) + '\n', { mode: statSync(file).mode & 0o777 });
    if (readFileSync(file, 'utf8') !== text) throw new Error('skills.lock changed during initialization');
    renameSync(updated, file);
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

function approvedSource(skill, options) {
  const revision = skill.source === 'bundle' ? options.revision : skill.revision;
  if (!sha.test(revision ?? '')) throw new Error('A full pinned bundle revision is required');
  return { url: (skill.source === 'bundle' ? bundle : skill.source).replace(/\.git$/, ''), revision };
}

function choose(approved, names) {
  return [...new Set(names)].map(name => {
    if (!approved.has(name)) throw new Error('Skill is not approved in skills.lock: ' + name);
    return approved.get(name);
  });
}

function install(approved, names, options) {
  if (!names.length || !label.test(options.agent ?? '')) throw new Error('install requires --agent and at least one approved skill');
  const groups = new Map();
  for (const skill of choose(approved, names)) {
    if (skill.explicit && !options.explicit) throw new Error('Skill requires an explicit request: ' + skill.name);
    const { url, revision } = approvedSource(skill, options);
    const source = url + '.git#' + revision;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(skill.name);
  }
  const commands = [...groups].map(([source, names]) => [
    '--yes', 'skills@1.7.4', 'add', source, '--agent', options.agent, '--skill', ...names, '--yes',
  ]);
  if (options['dry-run']) {
    console.log(JSON.stringify(commands.map(args => ['npx', ...args]), null, 2));
    return;
  }
  for (const args of commands) {
    const result = spawnSync('npx', args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Skills CLI failed: ' + (result.signal ?? result.status));
  }
}

// Match the installed files hash recorded by skills CLI 1.7.4.
function installedHash(directory) {
  function files(base, prefix = '') {
    return readdirSync(base, { withFileTypes: true }).flatMap(entry => {
      const path = prefix + entry.name;
      if (entry.isFile()) return [path];
      if (entry.isDirectory() && !['.git', 'node_modules'].includes(entry.name)) return files(join(base, entry.name), path + '/');
      return [];
    });
  }
  const hash = createHash('sha256');
  for (const path of files(directory).sort((a, b) => a.localeCompare(b))) {
    hash.update(path);
    hash.update(readFileSync(join(directory, path)));
  }
  return hash.digest('hex');
}

function diagnose(approved, names, options) {
  const directories = { codex: '.agents/skills', 'claude-code': '.claude/skills' };
  if (!Object.hasOwn(directories, options.agent ?? '')) throw new Error('doctor and update support --agent codex or claude-code');
  const root = directories[options.agent];
  const path = 'skills-lock.json';
  const records = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).skills : {};
  const otherRoots = Object.values(directories).filter(directory => directory !== root);
  const selected = names.length ? choose(approved, names) : [...approved.values()].filter(skill =>
    existsSync(join(root, skill.name)) || (Object.hasOwn(records ?? {}, skill.name)
      && !otherRoots.some(directory => existsSync(join(directory, skill.name, 'SKILL.md')))));
  return selected.map(skill => {
    const directory = join(root, skill.name);
    const expected = approvedSource(skill, options);
    const record = Object.hasOwn(records ?? {}, skill.name) ? records[skill.name] : undefined;
    const origin = typeof record?.source === 'string' ? record.source.replace(/\.git$/, '') : null;
    const sameSource = origin && [origin, 'https://github.com/' + origin].some(value => value.toLowerCase() === expected.url.toLowerCase());
    let status = 'ok';
    if (!existsSync(directory)) status = 'missing';
    else if (!existsSync(join(directory, 'SKILL.md'))) status = 'unverified';
    else if (!record || !/^[a-f0-9]{64}$/i.test(record.computedHash ?? '') || !sha.test(record.ref ?? '')) status = 'unverified';
    else if (!sameSource) status = 'source-mismatch';
    else if (installedHash(directory) !== record.computedHash) status = 'modified';
    else if (record.ref.toLowerCase() !== expected.revision.toLowerCase()) status = 'revision-mismatch';
    return { name: skill.name, status, expected: expected.revision, installed: sha.test(record?.ref ?? '') ? record.ref : null };
  });
}

function main() {
  const { values, positionals: [action, ...args] } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      revision: { type: 'string' },
      explicit: { type: 'boolean' },
      loaded: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' },
    },
  });
  if (action === 'init') {
    const defaults = readEntries(seed);
    try {
      copyFileSync(seed, lockFile, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    mergeDefaults(defaults);
  } else if (action === 'route') {
    if (args.some(key => !stackKey.test(key))) throw new Error('Invalid routing key');
    const keys = new Set(args);
    const loaded = new Set(values.loaded);
    const matches = [...readEntries(projectLockPath()).values()]
      .filter(skill => !loaded.has(skill.name) && !skill.explicit && skill.keys.some(key => keys.has(key)));
    console.log(JSON.stringify(matches.map(skill => skill.name)));
  } else if (action === 'install') {
    install(readEntries(projectLockPath()), args, values);
  } else if (action === 'doctor' || action === 'update') {
    const approved = readEntries(projectLockPath());
    if (action === 'update' && !args.length) throw new Error('update requires at least one approved skill');
    const before = diagnose(approved, args, values);
    if (action === 'doctor') {
      console.log(JSON.stringify(before, null, 2));
      if (before.some(skill => skill.status !== 'ok')) process.exitCode = 1;
    } else {
      const blocked = before.filter(skill => !['ok', 'missing', 'revision-mismatch'].includes(skill.status));
      if (blocked.length) throw new Error('Resolve installed skill differences before update: ' + blocked.map(skill => skill.name + ' (' + skill.status + ')').join(', '));
      const pending = before.filter(skill => skill.status !== 'ok').map(skill => skill.name);
      if (!pending.length) return;
      install(approved, pending, values);
      if (!values['dry-run']) {
        const remaining = diagnose(approved, pending, values).filter(skill => skill.status !== 'ok');
        if (remaining.length) throw new Error('Update verification failed: ' + remaining.map(skill => skill.name + ' (' + skill.status + ')').join(', '));
      }
    }
  } else if (action === 'validate') {
    readEntries(projectLockPath());
  } else {
    throw new Error('Usage: skill-lock.mjs init | validate | route [--loaded SKILL] KEY... | install|doctor|update --agent ID [--revision SHA] [--explicit] [--dry-run] [SKILL...]');
  }
}

try {
  main();
} catch (error) {
  console.error('skill-lock: ' + error.message);
  process.exitCode = 1;
}
