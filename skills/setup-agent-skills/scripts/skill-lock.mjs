import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

const seed = new URL('../assets/skills.lock', import.meta.url);
const sha = /^[a-f0-9]{40}$/i;
const label = /^[a-z0-9][a-z0-9-]*$/;
const stackKey = /^(?:lang|framework|db|concern|task|tool):[a-z0-9][a-z0-9-]*$/;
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

function refreshMockupRoute(defaults) {
  const file = projectLockPath();
  const text = readFileSync(file, 'utf8');
  const lock = JSON.parse(text);
  const current = entries(lock).get('unslop');
  const replacement = defaults.get('unslop');
  if (!current || !replacement || Object.keys(current).length !== 7
      || current.source !== replacement.source || current.revision !== replacement.revision
      || current.license !== replacement.license || current.maxTokens !== replacement.maxTokens
      || current.explicit !== true || current.keys.length !== 1 || current.keys[0] !== 'task:design-review') return;

  const draft = mkdtempSync(join(dirname(file), '.skills-lock-'));
  try {
    const updated = join(draft, lockFile);
    lock.skills[lock.skills.indexOf(current)] = replacement;
    writeFileSync(updated, JSON.stringify(lock, null, 2) + '\n', { mode: statSync(file).mode & 0o777 });
    if (readFileSync(file, 'utf8') !== text) throw new Error('skills.lock changed during initialization');
    renameSync(updated, file);
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

function install(approved, names, options) {
  if (!names.length || !label.test(options.agent ?? '')) throw new Error('install requires --agent and at least one approved skill');
  const groups = new Map();
  for (const name of new Set(names)) {
    const skill = approved.get(name);
    if (!skill) throw new Error('Skill is not approved in skills.lock: ' + name);
    if (skill.explicit && !options.explicit) throw new Error('Skill requires an explicit request: ' + name);
    const isBundle = skill.source === 'bundle';
    const revision = isBundle ? options.revision : skill.revision;
    if (!sha.test(revision ?? '')) throw new Error('A full pinned bundle revision is required');
    const source = (isBundle ? bundle : skill.source).replace(/\.git$/, '') + '.git#' + revision;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(name);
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

function main() {
  const { values, positionals: [action, ...args] } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      revision: { type: 'string' },
      explicit: { type: 'boolean' },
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
    refreshMockupRoute(defaults);
  } else if (action === 'route') {
    if (args.some(key => !stackKey.test(key))) throw new Error('Invalid routing key');
    const keys = new Set(args);
    const matches = [...readEntries(projectLockPath()).values()]
      .filter(skill => !skill.explicit && skill.keys.some(key => keys.has(key)));
    console.log(JSON.stringify(matches.map(skill => skill.name)));
  } else if (action === 'install') {
    install(readEntries(projectLockPath()), args, values);
  } else if (action === 'validate') {
    readEntries(projectLockPath());
  } else {
    throw new Error('Usage: skill-lock.mjs init | validate | route KEY... | install --agent ID [--revision SHA] [--explicit] [--dry-run] SKILL...');
  }
}

try {
  main();
} catch (error) {
  console.error('skill-lock: ' + error.message);
  process.exitCode = 1;
}
