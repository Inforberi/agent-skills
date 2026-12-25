import { installPlan } from './install-plan.mjs';
import { filePackage, namedRepair } from './package-scope.mjs';
import { domainProfile, domainProfiles, explicitOperation, reviewCoverage, routeEntry } from './domain-router.mjs';
import { originalityRequest } from './originality.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

const seed = new URL('../assets/skills.lock', import.meta.url);
const clientsFile = new URL('../assets/clients.json', import.meta.url);
const triggersFile = new URL('../assets/routing-triggers.json', import.meta.url);
const trustedFile = new URL('../assets/trusted-sources.json', import.meta.url);
const sha = /^[a-f0-9]{40}$/i;
const label = /^[a-z0-9][a-z0-9-]*$/;
const stackKey = /^(?:lang|framework|db|orm|ui|graphics|test|infra|ci|concern|task|tool):[a-z0-9][a-z0-9-]*$/;
const github = /^https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)$/i;
const bundle = 'https://github.com/Inforberi/agent-skills';
const lockFile = 'skills.lock';
const ansiPattern = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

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
    const validTriggers = skill.triggers === undefined
      || (Array.isArray(skill.triggers) && skill.triggers.every(t => typeof t === 'string' && t.length > 0 && t.length <= 80));
    const validRequires = ['requires', 'installRequires', 'optional'].every(k => skill[k] === undefined ||
      (Array.isArray(skill[k]) && skill[k].every(r => typeof r === 'string' && label.test(r) && r !== skill.name)
        && new Set(skill[k]).size === skill[k].length));
    if (!validSource || typeof skill.license !== 'string' || !/^[\w.+-]+$/.test(skill.license)
        || !Number.isSafeInteger(skill.maxTokens) || skill.maxTokens < 1
        || !Array.isArray(skill.keys) || !skill.keys.every(key => typeof key === 'string' && stackKey.test(key))
        || (skill.explicit !== undefined && typeof skill.explicit !== 'boolean')
        || !validTriggers
        || !validRequires) {
      throw new Error('Invalid lock entry: ' + skill.name);
    }
    approved.set(skill.name, skill);
  }
  return approved;
}

function readEntries(file) {
  return entries(JSON.parse(readFileSync(file, 'utf8')));
}

function projectLockPath(directory = process.cwd()) {
  const file = realpathSync(join(directory, lockFile));
  const path = relative(realpathSync(directory), file);
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('skills.lock must resolve inside the project');
  }
  return file;
}

// Consult without a Git executable. A standalone cwd can supply its own lock; only
// inherit an ancestor lock when a repository marker establishes the boundary.
function taskLockPath() {
  const cwd = realpathSync(process.cwd());
  const present = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  if (present(join(cwd, lockFile))) return projectLockPath(cwd);
  let nearest;
  for (let dir = cwd;; dir = dirname(dir)) {
    if (!nearest && present(join(dir, lockFile))) nearest = dir;
    if (present(join(dir, '.git'))) return nearest ? projectLockPath(nearest) : seed;
    if (dirname(dir) === dir) return seed;
  }
}

function writeLockAtomic(file, lock, mode) {
  const draft = mkdtempSync(join(dirname(file), '.skills-lock-'));
  try {
    const updated = join(draft, lockFile);
    writeFileSync(updated, JSON.stringify(lock, null, 2) + '\n', { mode });
    renameSync(updated, file);
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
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
  // Field-wise migration from fdc3652 / 0ade939: those versions had no
  // installRequires/optional. Keep project-defined lists, keys, sources and pins.
  let migrated = false;
  for (const local of registered.values()) {
    const next = defaults.get(local.name);
    if (local.source !== 'bundle' || next?.source !== 'bundle') continue;
    if (local.name === 'build-from-design' && JSON.stringify(local.requires) === '["unslop"]') {
      delete local.requires; migrated = true;
    }
    for (const key of ['installRequires', 'optional', 'explicit']) {
      if (!(key in local) && next[key]) { local[key] = next[key]; migrated = true; }
    }
  }
  if (!missing.length && !oldMockup && !migrated) return;
  if (oldMockup) lock.skills[lock.skills.indexOf(current)] = replacement;
  lock.skills.push(...missing);

  if (readFileSync(file, 'utf8') !== text) throw new Error('skills.lock changed during initialization');
  writeLockAtomic(file, lock, statSync(file).mode & 0o777);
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
    if (skill.source !== 'bundle' && !options['allow-external']?.includes(skill.name)) {
      throw new Error('External source requires user approval: --allow-external ' + skill.name);
    }
    const { url, revision } = approvedSource(skill, options);
    const source = url + '.git#' + revision;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(skill.name);
  }
  const client = lifecycleClient(options);
  const commands = [...groups].map(([source, names]) => [
    '--yes', cliPackage(), 'add', source, '--agent', client.skillsCliAgent, '--skill', ...names, '--yes',
  ]);
  if (options['dry-run']) {
    console.log(JSON.stringify(commands.map(args => ['npx', ...args]), null, 2));
    return;
  }
  for (const args of commands) {
    const result = spawnSync('npx', args, { stdio: 'inherit', env: { ...process.env, DO_NOT_TRACK: '1', DISABLE_TELEMETRY: '1' } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Skills CLI failed: ' + (result.signal ?? result.status));
  }
}

// Match the installed files hash recorded by skills CLI 1.7.4.
function installedHash(directory) {
  function files(base, prefix = '') {
    return readdirSync(base, { withFileTypes: true }).flatMap(entry => {
      const path = prefix + entry.name;
      if (entry.isSymbolicLink()) throw new Error('Unverified symbolic link in installed skill: ' + path);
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

function registry() { return JSON.parse(readFileSync(clientsFile, 'utf8')); }
function clients() { return registry().clients; }
function cliPackage() { return 'skills@' + registry().skillsCliVersion; }

function lifecycleClient(options) {
  const known = clients();
  const client = known.find(c => c.id === options.agent);
  if (!client) throw new Error('Select --agent ' + known.map(c => c.id).join('|'));
  if (!client.skillsCliAgent) throw new Error('Manual setup required: use the pinned checkout and plan; generic is not an upstream CLI agent. Verify discovery in your host.');
  return client;
}

function assertInstallPaths(client, names) {
  // The upstream installer always materializes the canonical shared copy first;
  // reject linked parent directories, even if the requested skill is absent.
  for (const root of new Set([client.skillsDir, client.sharedSkillsDir])) {
    let path = '.';
    for (const part of root.split('/')) {
      path = join(path, part);
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (st && !st.isDirectory()) throw new Error('Unsafe skills directory: ' + path);
    }
    for (const name of names) {
      const file = join(root, name);
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (st?.isSymbolicLink() && (!existsSync(file) || root === client.sharedSkillsDir ||
          realpathSync(file) !== join(realpathSync('.'), client.sharedSkillsDir, name))) {
        throw new Error('Unverified skill location: ' + file);
      }
    }
  }
}

function diagnose(approved, names, options) {
  const client = lifecycleClient(options);
  const root = client.skillsDir;
  assertInstallPaths(client, []);
  const path = 'skills-lock.json';
  const receipt = lstatSync(path, { throwIfNoEntry: false });
  if (receipt && !receipt.isFile()) throw new Error('Expected regular file: ' + path);
  const records = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).skills : {};
  const otherRoots = [...new Set(clients().map(c => c.skillsDir))].filter(directory => directory !== root);
  const selected = names.length ? choose(approved, names) : [...approved.values()].filter(skill =>
    existsSync(join(root, skill.name)) || (Object.hasOwn(records ?? {}, skill.name)
      && !otherRoots.some(directory => existsSync(join(directory, skill.name, 'SKILL.md')))));
  const plan = installPlan(approved, selected.map(s => s.name), options.with);
  assertInstallPaths(client, plan.selected);
  return choose(approved, plan.selected).map(skill => {
    const directory = join(root, skill.name);
    const expected = approvedSource(skill, options);
    const record = Object.hasOwn(records ?? {}, skill.name) ? records[skill.name] : undefined;
    const origin = typeof record?.source === 'string' ? record.source.replace(/\.git$/, '') : null;
    const sameSource = origin && [origin, 'https://github.com/' + origin].some(value => value.toLowerCase() === expected.url.toLowerCase());
    function inspect(directory) {
      if (!existsSync(directory)) return 'missing';
      if (!lstatSync(join(directory, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) return 'unverified';
      if (!record || !/^[a-f0-9]{64}$/i.test(record.computedHash ?? '') || !sha.test(record.ref ?? '')) return 'unverified';
      if (!sameSource) return 'source-mismatch';
      if (installedHash(directory) !== record.computedHash) return 'modified';
      return record.ref.toLowerCase() === expected.revision.toLowerCase() ? 'ok' : 'revision-mismatch';
    }
    let status = inspect(directory);
    if (client.sharedSkillsDir !== root) {
      const shared = join(client.sharedSkillsDir, skill.name);
      const common = inspect(shared);
      if (common !== 'missing' && common !== 'ok' && !(common === 'revision-mismatch' && status === common)) {
        status = 'shared-' + common; // Do not let add/repair overwrite a local canonical copy.
      }
    }
    return { name: skill.name, status, expected: expected.revision, installed: sha.test(record?.ref ?? '') ? record.ref : null };
  });
}

// Quarantine verified copies outside discovery paths. Never delete shared registry entries or follow client links.
function removeSkills(approved, names, options) {
  if (!names.length) throw new Error('remove requires explicit skill names');
  const root = lifecycleClient(options).skillsDir;
  // Validate the dependency graph but never cascade removal to a still-used sibling.
  const selected = new Set(names);
  const rows = diagnose(approved, names, options).filter(row => selected.has(row.name));
  const affected = clients().filter(c => c.skillsDir === root).map(c => c.id);
  for (const skill of approved.values()) {
    if (selected.has(skill.name) || !existsSync(join(root, skill.name, 'SKILL.md'))) continue;
    const inUse = installPlan(approved, [skill.name]).selected.find(n => selected.has(n));
    if (inUse) throw new Error(inUse + ': required by installed skill ' + skill.name);
  }
  const paths = [];
  for (const { name, status } of rows) {
    if (status === 'missing') continue;
    if (status !== 'ok') throw new Error(name + ': cannot remove ' + status);
    const path = join(root, name);
    if (realpathSync(root) !== join(realpathSync('.'), root)) throw new Error('Unsafe skills directory');
    if (!lstatSync(path).isSymbolicLink()) {
      for (const dir of new Set(clients().map(c => c.skillsDir))) {
        const other = join(dir, name);
        if (dir !== root && existsSync(other) && realpathSync(other) === realpathSync(path)) {
          throw new Error('Shared skill still linked by ' + other);
        }
      }
    }
    paths.push(path);
  }
  if (options['dry-run'] || !paths.length) return console.log(JSON.stringify({ paths, affected }));
  if (affected.length > 1 && !options.shared) {
    throw new Error('Shared directory preserved. Review --dry-run; --shared removes for all consumers: ' + affected.join(', '));
  }
  const backup = mkdtempSync('.agent-skills-removed-');
  const moved = [];
  try {
    for (const path of paths) {
      const target = join(backup, path.split(sep).at(-1));
      renameSync(path, target);
      moved.push({ path, target });
    }
  } catch (error) {
    for (const { path, target } of moved.reverse()) renameSync(target, path);
    throw error;
  }
  console.log(JSON.stringify({ paths, affected, backup }));
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(queryText, term) {
  const lower = term.toLowerCase();
  if (/^[a-z0-9-]+$/i.test(lower) && lower.length <= 5) {
    return new RegExp(`(?:^|[^a-z0-9_-])${escapeRegex(lower)}(?=$|[^a-z0-9_-])`, 'i').test(queryText);
  }
  return queryText.includes(lower);
}

// This is an initial reading recommendation, never a ceiling on verification.
// Recognize an explicit single-file change boundary, not just a filename mentioned in a request.
function codeContext(query, flow, changedKeys, word) {
  const file = String.raw`[\p{L}\p{N}_.@/-]+\.[a-z][a-z0-9]{0,11}(?![\p{L}\p{N}_/-]|\.[\p{L}\p{N}_])`;
  const scoped = new RegExp(flow.singleFile + '[`"«]?' + file, 'iu').test(query);
  // Start only at token boundaries so long plain words and paths aren't rescanned at every character.
  const path = new RegExp(String.raw`(?<![\p{L}\p{N}_.@/-])` + file, 'gu');
  const local = scoped && new Set([...query.matchAll(path)].map(m => m[0])).size === 1;
  const extended = changedKeys.some(key => flow.riskKeys.includes(key)) || word(flow.broadImpact).test(query)
    || flow.criticalChanges.some(pattern => word(pattern).test(query))
    || (!local && flow.allOf.every(pattern => word(pattern).test(query)));
  return extended ? 'extended' : local ? 'local' : 'standard';
}

// Evidence for terse edits in any language. Inspect only the named path's metadata
// relative to cwd, never its contents or a recursive file index. Do not follow links.
function regularTaskFile(parts) {
  let directory = '.';
  try {
    for (const [i, part] of parts.entries()) {
      directory = join(directory, part);
      const st = lstatSync(directory, { throwIfNoEntry: false });
      if (i === parts.length - 1) return st?.isFile() === true;
      if (!st?.isDirectory()) return false;
    }
  } catch (error) {
    if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(error.code)) throw error;
  }
  return false;
}

function fileEdit(clause, code, word, exists, candidates) {
  const hints = code.fileEdit;
  const action = word(hints.action).exec(clause);
  if (!action || !/^(?:(?:please|only|first|пожалуйста|только|сначала)\s+)*$/iu.test(clause.slice(0, action.index))) return null;
  let object = clause.slice(action.index + action[0].length).trimStart()
    .replace(/^(?:(?:only|the|a|an|только)\s+){1,3}/iu, '');
  const failure = new RegExp('^(?:' + hints.failure + ')\\s+(?:in|в)\\s+', 'iu').exec(object);
  if (failure) object = object.slice(failure[0].length);
  object = object.replace(/^(?:(?:typo|error|опечатку|ошибку)\s+(?:in|в)\s+)?(?:(?:в|in|the|file|named|файл|файле)\s+){0,4}/iu, '');
  // Retain original case. A bare candidate must look like a path, not a word in prose.
  const ref = /^(?:`([^`]+)`|"([^"]+)"|«([^»]+)»|([^\s,;!?)]+))/u.exec(object);
  if (!ref) return null;
  const path = (ref[1] ?? ref[2] ?? ref[3] ?? ref[4].replace(/\.$/u, '')).replace(/^\.\//u, '');
  if (ref[4] && !/[./]/u.test(path)) return null;
  const at = clause.length - object.length;
  const parts = path.split('/');
  if (candidates.some(c => c.at < at || (c.rule !== code && c.at <= at))) return null;
  if (path.length > 512 || parts.length > 16 || parts.some(p => !/^[\p{L}\p{N}_@-][\p{L}\p{N}_.@ -]*$/u.test(p))
      || new RegExp(hints.exclude, 'iu').test(path)) return null;
  const verified = exists(parts);
  if (!verified && (!failure || candidates.some(c => c.rule === code && c.at < at + ref[0].length))) return null;
  const localKeys = verified && /\.go$/i.test(path) ? ['lang:go']
    : verified && /\.(?:tsx|jsx|svelte|vue|css|scss|html)$/i.test(path) ? ['concern:ui'] : [];
  return { rule: code, at, fileScoped: true, localKeys, packageScope: verified && filePackage(path) };
}

// Require an action on a UI transition, not two keywords somewhere in a task.
// Only grammatical modifiers may sit between the effect and the affected surface.
const motionProfile = { owner: 'product-ui', path: 'skills/product-ui/references/motion.md' };
const motionSurface = '(?:ui|css|website|site|interfaces?|apps?|pages?|screens?|modals?|dialogs?|buttons?|menus?|dropdowns?|drawers?|tabs?|интерфейс[а-яё]*|сайт[а-яё]*|приложени[а-яё]*|экран[а-яё]*|страниц[а-яё]*|модальн[а-яё]* (?:окн[а-яё]*|окон)|диалог[а-яё]*|кноп[а-яё]*|меню|вклад[а-яё]*)';
const motionEffect = '(?:animations?|transitions?|(?:reduced[- ])?motion|micro[- ]?interactions?|(?:ux|interaction)[- ]polish|анимаци[а-яё]*|переход[а-яё]*|микро[- ]?взаимодействи[а-яё]*|ux[- ]полировк[а-яё]*)';
const motionMods = '(?:(?:the|a|an|in|on|of|for|to|between|existing|current|checkout|smooth|opening|closing|entry|exit|hover|state|при|в|на|для|у|между|плавн[а-яё]*|открыти[а-яё]*|закрыти[а-яё]*|существующ[а-яё]*) +){0,5}';
const motionObject = new RegExp(`^${motionMods}(?:${motionSurface} +${motionMods}${motionEffect}|${motionEffect} +${motionMods}${motionSurface})(?![\\p{L}\\p{N}_])`, 'iu');
const animatedControl = new RegExp(`^(?:animate|анимируй) +${motionMods}${motionSurface}(?![\\p{L}\\p{N}_])`, 'iu');
function requestsUiMotion(clause) {
  const subject = clause.replace(/^(?:(?:please|пожалуйста)\s+)?/iu, '');
  // The target may be a depicted control rather than an interactive product.
  if (/(?:\b(?:in|for|of|to) (?:the |an? )?(?:video|poster|screenshot|illustration|readme|documentation)\b|(?:для |на |в )(?:видео|ролик|постер|скриншот|иллюстраци|документаци))/iu.test(subject)) return false;
  const action = /^(?:add|build|create|implement|fix|audit|check|review|verify|improve|polish|make|adjust|reduce|smooth out|добавь|реализуй|исправь|проверь|оцени|проанализируй|улучши|сделай|настрой)\s+/iu.exec(subject);
  const target = action ? subject.slice(action[0].length).replace(new RegExp('^' + motionEffect + ' (?:и|and) (?=' + motionEffect + ')', 'iu'), '') : subject;
  // “Build an animation app” names the product, not an interaction to animate.
  if (/^(?:(?:the|an?|new) )*(?:animation|motion) (?:apps?|websites?|sites?|pages?)\b/iu.test(target)) return false;
  const match = (action ? motionObject : animatedControl).exec(target);
  // “Fix the CSS animation parser” targets a parser, not the animation itself.
  return Boolean(match && !/^ (?:pars(?:er|ing)|logs?|logging|docs?|documentation|guides?|tutorials?|articles?|labels?|copy|settings? page)\b/iu.test(target.slice(match[0].length)));
}

// Keep quoted examples inert, except a literal path serving as the object of an
// edit (fileEdit still verifies unknown/extensionless names relative to cwd).
function requestText(text) {
  let probes = 0;
  return text.replace(/`[^`]*`|"[^"]*"|«[^»]*»|“[^”]*”|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu, (quote, at) => {
    const file = quote.slice(1, -1);
    const edit = /(?:^|[,;.!?]\s*)(?:please |only |только )?(?:edit|fix|change|update|правь|исправь|измени|обнови) (?:only |только )?(?:the |в )?(?:file |файл(?:е)? )?$/iu;
    if (edit.test(text.slice(0, at)) && /^[\p{L}\p{N}_@./ -]{1,512}$/u.test(file)
        && (/[./]/u.test(file) || (!file.includes(' ') && ++probes <= 4 && regularTaskFile([file])))) return quote;
    return ' '.repeat(quote.length);
  });
}

const planInterview = /^(?:(?:please|пожалуйста) )?(?:(?:grill|stress[- ]test|challenge|прожарь|разбери|допроси) (?:me about |меня по |the |this |my |our |этот |мой |наш )?(?:план|решени|допущени|plan\b|decision|assumption)|(?:interview me|задай (?:мне )?вопросы) (?:about |о |по ).{0,30}(?:plan|решени|план))/iu;
const impactLookup = /^(?:(?:please|пожалуйста) )?(?:найди|покажи|find|locate|trace|list) (?:все[х]? |the |all |all the )?(?:потребител(?:ей|я|и)|места вызова|вызовы|callers?|consumers?|usages?) .{0,45}(?:api|функци|метод|function|endpoint|method)/iu;
const caseEdit = /^(?:convert|change|преобразуй|переведи|приведи) .{0,80}(?:to (?:upper|lower)case|(?:в|к) (?:верхн|нижн|строчн|заглавн)[а-яё]* (?:регистр|букв))/iu;
const unitConversion = /^(?:сколько |how many )(?:грамм|килограмм|метр|сантиметр|миллиметр|литр|миллилитр|час|минут|секунд|grams?|kilograms?|meters?|centimeters?|hours?|minutes?|seconds?)[\p{L}]* (?:в|in|are in) .{0,48}(?:грамм|метр|литр|час|минут|секунд|grams?|meters?|liters?|hours?|minutes?|seconds?)[\p{L}]*[?!. ]*$/iu;
const tinyArithmetic = /^(?:(?:сколько (?:будет|получится)|what(?:'s| is)|calculate|посчитай) )?[-+]?\d+(?:[.,]\d+)?(?:\s*[-+*/×÷]\s*[-+]?\d+(?:[.,]\d+)?)+[?!., ]*$/iu;
// A delegation workflow starts from a real card. The fields describe routing
// shape, not authorization for their commands, paths or contents.
function executorCard(text) {
  if (!/^(?:GOAL:\s|(?:выполни|execute) (?:эту |this |the )?(?:карточку поручения|task card)[^\n]{0,80}\n+GOAL:\s)/iu.test(text)) return null;
  const get = label => new RegExp('^' + label + ': ([^\n]+)', 'imu').exec(text)?.[1]?.trim();
  const goal = get('GOAL'), cwd = get('CWD'), read = get('(?:READ|FILES)'), write = get('WRITE'), check = get('CHECK');
  if (![goal,cwd,read,write,check].every(Boolean)) return null;
  if ([goal,cwd,read,write,check].some(v => /^<[^>]+>$/u.test(v))) return null;
  return { goal, readOnly: /^(?:none|нет|—)$/iu.test(write) };
}

function codeOperation(first, clauses) {
  // Diagnosis without an edit request is read-only routing. A later positive
  // request to repair the defect takes precedence.
  const diagnostic = /^(?:(?:нужно|надо|требуется|please|we need to) )?(?:найди (?:причину|ошибку)|выясни|диагностируй|установи причину|почему|из-за чего|откуда|объясни|проанализир(?:уй|овать)|разберись,? почему|провер(?:ь|ить)|сопостав(?:ь|ить)|свер(?:ь|ить)|diagnose|find (?:the cause|the bug)|why|explain|investigate|verify|inspect|check|trace|compare)(?:\s|$)/iu;
  const edit = /(?:^|(?:\b(?:then|and)\b|и|затем) )(?:(?:please|пожалуйста) )?(?:исправь|почини|поправь|измени|добавь|реализуй|оптимизируй|обнови|перепиши|fix|patch|change|update|implement|add|optimi[sz]e|repair|rewrite)(?![\p{L}\p{N}_])/iu;
  const sourceInspect = /^(?:како[йяе] (?:реквизит|поле|регистр|измерение)|проверь (?:актуальн[а-яё]* )?(?:xml|метаданн)|which (?:field|attribute|register)|inspect (?:the )?(?:xml|metadata))/iu;
  return (clauses.some(c => diagnostic.test(c)) || sourceInspect.test(first)) && !clauses.some(c => edit.test(c)) ? 'diagnose' : null;
}

function onecReference(text) {
  const match = /(?:запрос|скд|срезпоследних|схем[а-яё]* компоновк|набор данных|группировк|виртуальн[а-яё]* таблиц|остат[а-яё]*|измерени[а-яё]*|оборот[а-яё]*|query|dataset)/iu.test(text) ? 'queries'
    : /(?:расширени|БСП|перехват|фоновые задания|(?:background|scheduled) job|extension)/iu.test(text) ? 'architecture'
    : /(?:проведени|движени[а-яё]* документ|posting|register movement)/iu.test(text) ? 'posting'
    : /(?:RLS|права доступа|прав[а-яё]* рол|диагностик|конфигуратор|compile|permissions)/iu.test(text) ? 'checks'
    : null;
  return match && { owner: 'onec-development', path: 'skills/onec-development/references/' + match + '.md' };
}

// Universal routing is opt-in. Unlike legacy --query, ambient stack hints cannot turn an
// unrelated request into project work. Hints are editable, bilingual and never run tools.
function classifyTask(text, requested, changedKeys) {
  const hints = JSON.parse(readFileSync(new URL('../assets/capabilities.json', import.meta.url), 'utf8'));
  const modes = new Map(hints.intents.map(rule => [rule.id, rule]));
  modes.set('direct', { id: 'direct' });
  modes.set('setup', { id: 'setup' });
  if (requested !== undefined && !modes.has(requested)) throw new Error('Unknown --intent: ' + requested);
  // A unicode word boundary avoids "edit" inside "credit" and supports Cyrillic stems.
  const word = pattern => new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${pattern})`, 'iu');
  const normal = text.normalize('NFKC').replace(/[’‘]/gu, "'").replace(/[^\S\n]+/gu, ' ').trim();
  if (!normal) throw new Error('--task requires non-empty text');
  // A bounded hint is optional; never silently classify just a prefix of a long brief.
  if (normal.length > 32_768) {
    if (!requested) return { intent: 'direct', decision: 'unknown_or_abstain', reason: 'input_budget', keys: [], positiveQuery: '', useProjectContext: false };
    // Honour an explicit family without treating a truncated example as the task.
    return classifyTask('(explicit intent)', requested, changedKeys);
  }
  const clean = requestText(normal).replace(/^(?:(?:could|can|would) you (?:please )?|(?:можешь|можете) (?:пожалуйста )?|(?:please|пожалуйста)[:,]?\s+)/iu, '').trim();
  const card = !requested && executorCard(clean);
  // Only the goal is routing evidence; do not infer skills from READ/WRITE paths,
  // CHECK commands or forbidden examples in the rest of the card.
  const entry = routeEntry(card ? card.goal : clean);
  // A later deliverable isn't part of the current routing step.
  const positiveClauses = t => t.replace(/\s+(?:without|без) (?!макета(?:\s|$)|(?:a |the )?(?:mockup|design)(?:\s|$))[^,;.!?\n]*/giu, ' ').split(/\s*(?:[,;!?\n]|\.\s+|\s(?:but|а|но)\s|\s(?:and|и)\s(?=не\s|do not\s|don't\s|never\s|without\s))\s*/iu)
    .filter(clause => clause && !new RegExp(hints.negatedStart, 'iu').test(clause));
  const creativeText = !['direct', 'setup'].includes(requested) && !entry.needsClarification && !entry.setup && !entry.review
    ? originalityRequest(entry.firstStep) : null;
  const clauses = positiveClauses(creativeText ?? entry.firstStep);
  // A prior problem statement may supply the actual technical object for a
  // follow-up diagnosis. Require source-oriented evidence, not the domain
  // name alone (e.g. comparing 1C products is not software maintenance).
  const onecTechnical = word('(?:запрос[а-яё]*|реквизит[а-яё]*|метаданн[а-яё]*|регистр[а-яё]*|набор данных|схем[а-яё]* компоновк[а-яё]*|обработчик[а-яё]*|модул[а-яё]*|выгрузк[а-яё]* конфигурац[а-яё]*|процедур[а-яё]*|виртуальн[а-яё]* таблиц[а-яё]*|СКД|query|metadata|register|dataset|handler|module)(?![\\p{L}\\p{N}_])');
  const onecContext = clauses.join(' ');
  const onecSeen = word(hints.onec.marker).test(onecContext);
  const onecSubject = onecSeen && onecTechnical.test(onecContext);
  const sourceInspect = /^(?:(?:нужно|надо|требуется|please|we need to) )?(?:(?:провер(?:ь|ить)|проанализир(?:уй|овать)|сопостав(?:ь|ить)|свер(?:ь|ить)|проследи|объясни|inspect|analy[sz]e|verify|trace|compare|explain))(?:\s|$)/iu;
  const sourceQuestion = /^(?:как (?:в|из|на|формир[а-яё]*|заполня[а-яё]*|получа[а-яё]*|вычисл[а-яё]*)|где (?:в|из)|из-за чего|откуда|почему)(?:\s|$)/iu;
  const onecQuestion = /^(?:(?:почему|откуда)(?:\s|$)|найди (?:причину|источник ошибки|реализаци|место ошибки|ошибку|запрос|модул|обработчик)|объясни (?:запрос|параметр|обработчик)|выясни причину|проверь (?:актуальн[а-яё]* )?(?:xml|метаданн)|како[йяе] (?:реквизит|поле|регистр|измерение)|why(?:\s|$)|find (?:the cause|source of the error|the implementation|the handler)|explain (?:the )?query|inspect (?:the )?(?:xml|metadata)|which (?:field|attribute|register))/iu;
  const first = clauses[0] ?? '';
  if (!entry.review && first && first !== entry.firstStep) {
    const current = routeEntry(first);
    if (current.review) { entry.scope = current.scope; entry.review = true; entry.remoteReview = entry.remoteRepo || current.remoteReview; }
  }
  const interview = planInterview.test(first);
  const scout = impactLookup.test(first);
  const image = modes.get('image');
  // A package can be the subject, not the deliverable: "Fix Acme: translate the
  // opening paragraph". Reclassify only an explicit second instruction; a symptom
  // ("the image is displaced") is not a request for a separate artifact.
  const colon = first.indexOf(':');
  if (!requested && colon > 0) {
    const rest = entry.text.slice(entry.text.indexOf(first) + colon + 1).trimStart();
    const directInstruction = new RegExp(hints.directStart, 'iu').test(rest)
      || new RegExp(hints.textOnlyStart, 'iu').test(rest) || domainProfile(rest, 'writing');
    const imageAction = /^(?:(?:please|пожалуйста)\s+)?/iu.exec(rest)[0].length;
    const imageInstruction = word(image.action).exec(rest)?.index === imageAction && word(image.target).test(rest);
    if ((directInstruction || imageInstruction) && namedRepair(first.slice(0, colon))) {
      const result = classifyTask(rest, undefined, changedKeys);
      if (result.intent !== 'code') return result;
    }
  }
  // Advice can benefit from a specialist, but a text-only request must never
  // recommend invoking a generator. Include constraints e.g. "don't edit the face".
  const imageContainer = new RegExp(image.containerOnly, 'iu').test(first);
  const imagePlan = !imageContainer && new RegExp(image.planOnly, 'iu').test(first);
  const imageAdvice = !imageContainer && ((new RegExp(image.promptOnly, 'iu').test(first) && word(image.target).test(entry.firstStep)) || imagePlan);
  const noRender = new RegExp(image.noRender, 'iu').test(entry.firstStep)
    || new RegExp(image.textArtifactOnly, 'iu').test(first);
  const code = modes.get('code');
  let fileScoped = false, packageScope = null, localKeys = [];
  let probes = 0;
  const exists = parts => ++probes <= 4 && regularTaskFile(parts);
  let chosen = card ? code : requested && modes.get(requested);
  const clarify = !requested && !card && entry.needsClarification;
  const specific = !requested && !card && !clarify && explicitOperation(first, clauses.join(' '), entry.firstStep);
  let profile = null, onec = false, briefDesign = false;
  if (specific) {
    chosen = modes.get(specific.intent);
    if (specific.id) profile = domainProfiles().find(p => p.intent === specific.intent && p.id === specific.id);
    else if (specific.intent === 'research') profile = domainProfile(first, specific.intent);
  }
  if (clarify) chosen = modes.get('direct');
  if (!chosen && entry.setup) chosen = modes.get('setup');
  if (!chosen && imageAdvice) chosen = image;
  if (!chosen && interview) chosen = modes.get('general');
  if (!chosen && scout) chosen = code;
  if (!chosen && new RegExp(modes.get('code').directException, 'iu').test(first)) chosen = modes.get('code');
  const direct = new RegExp(hints.directStart, 'iu').test(first);
  const textOnly = new RegExp(hints.textOnlyStart, 'iu').test(first);
  if (!chosen && direct && /^(?:please\s+)?what is (?:the )?(?:(?:current|latest|cheapest|safest)\s|(?:exchange rate|price|cost) (?:of|for|between)\s)/iu.test(first)) {
    profile = domainProfile(first, 'research');
    chosen = modes.get('research');
  }
  // Explicit prose artifacts win over words in their subject (an article about code
  // is not a request to edit code). Structured data/files and UI microcopy retain
  // their artifact workflows; writing can support a later step if actually needed.
  const structuredArtifact = /(?:(?:отч[её]т|таблиц[а-яё]*|выгрузк[а-яё]*) (?:в )?(?:xlsx|csv|pdf|docx)\b|\.(?:csv|xlsx?|docx?|pptx?|pdf|ods|odt)(?![\p{L}\p{N}])|(?:from|using|из|на основе|по данным)\s+(?:the\s+)?(?:csv|spreadsheet|таблиц|выгрузк|датасет)|(?:в формате|as (?:a )?)\s*(?:pdf|docx|xlsx)|внешн[а-я]* отч[её]т)/iu.test(entry.firstStep);
  const explicitTextOutput = /(?:только текст(?:ом)?|(?:текст|текстом) (?:[а-яё]+ ){0,2}отч[её]та|отч[её]т текстом|(?:report|summary) (?:in|as) (?:plain )?text|text of the report|(?:без|не создавай) файл[а-яё]*|without (?:creating )?a file)/iu.test(entry.firstStep);
  const explicitFileOutput = /(?:в формате|сохрани(?:ть)? (?:в |как )?|верни (?:в |как )?|as (?:a )?|save as |export (?:as|to) )(?:pdf|docx|xlsx|csv|pptx)\b/iu.test(entry.firstStep);
  const interfaceCopy = /^(?:(?:please|пожалуйста)\s+)?(?:напиши|перепиши|отредактируй|улучши|создай|write|rewrite|edit|improve|create)\s+(?:(?:коротк[а-я]*|понятн[а-я]*|нов[а-я]*|ещ[её]|мне|a|the|short|clear|new|concise)\s+)*(?:текст[а-я]* (?:в интерфейсе|кнопок|для кноп[а-я]*|ошибок|в форм[еах])|ui copy|button labels?|microcopy|interface copy)/iu.test(first);
  const uiMotion = !direct && !textOnly && !interfaceCopy && requestsUiMotion(first);
  if (!chosen && !direct && !interfaceCopy) {
    profile = domainProfile(first, 'writing');
    if (profile && structuredArtifact && (!explicitTextOutput || explicitFileOutput)) { chosen = modes.get('document'); profile = null; }
    else if (profile) chosen = modes.get('writing');
  }
  if (!chosen && interfaceCopy) {
    // A copy-only request does not need the ambient code stack. Named source
    // files still belong to engineering; the UI profile applies in both modes.
    chosen = /(?:\b[\p{L}\p{N}_-]+\.(?:tsx?|jsx?|vue|svelte|html|py|rb|kt|swift|dart|bsl)\b|(?:в файле|in file)\s)/iu.test(entry.firstStep) ? code : modes.get('ui-copy');
    profile = { owner: 'product-ui', path: 'skills/product-ui/references/ui-copy.md' };
  }
  if (!chosen && textOnly) {
    profile = domainProfile(first, 'general');
    if (profile) chosen = modes.get(profile.intent);
  }
  if (!chosen && !direct && !textOnly) {
    for (const [clauseIndex, clause] of clauses.entries()) {
      // Prefer the first requested artifact: "image of a website" vs "website for images".
      const candidates = hints.intents.flatMap(rule => {
        if (rule.id === 'image' && imageContainer) return [];
        const phrase = rule.phrases && word(rule.phrases).exec(clause);
        const brief = rule.briefPhrases && word(rule.briefPhrases).exec(clause);
        const action = rule.action && word(rule.action).exec(clause);
        const target = action && word(rule.target).exec(clause);
        if (!phrase && !target && !brief) {
          const secondary = rule.contextual && word(rule.contextual.action).test(clause)
            && word(rule.contextual.context).test(entry.firstStep);
          return secondary || (rule.standalone && word(rule.standalone).test(clause))
            ? [{ rule, at: Infinity }] : [];
        }
        return [{ rule, at: Math.min(phrase?.index ?? Infinity, target?.index ?? Infinity, brief?.index ?? Infinity), brief: Boolean(brief) }];
      });
      // A software artifact still wins when the product happens to be about travel,
      // finance or health. 1C is also a business product; the brand isn't code intent.
      const onecMarker = onecSeen || /\.bsl(?![\p{L}\p{N}_])/iu.test(clause);
      const onecTask = (onecMarker && word(hints.onec.action).test(clause)
        && (word(hints.onec.artifact).test(clause) || /\.bsl(?![\p{L}\p{N}_])/iu.test(clause)))
        || (onecSubject && (onecQuestion.test(clause)
          || (sourceQuestion.test(clause) && onecTechnical.test(clause))
          || (sourceInspect.test(clause) && (onecTechnical.test(clause)
            // "Check, how in this report ..." joins an imperative and its
            // subordinate question, not an earlier unrelated deliverable.
            || (sourceInspect.exec(clause)?.[0].trim() === clause.trim()
              && sourceQuestion.test(clauses[clauseIndex + 1] ?? '')
              && onecTechnical.test(clauses[clauseIndex + 1] ?? ''))))));
      if (onecTask) {
        candidates.push({ rule: code, at: 0 });
      }
      if (uiMotion && clause === first && !candidates.length) candidates.push({ rule: code, at: 0 });
      if (entry.review && clause === first) candidates.push({ rule: code, at: 0 });
      const file = fileEdit(clause, code, word, exists, candidates);
      if (file) candidates.push(file);
      // A verified repair target establishes scope, but not permission to override an
      // earlier requested non-code artifact. Inspect at most the initial clause.
      let best = candidates.sort((a, b) => a.at - b.at)[0];
      if (clause === first && !file && (!best || best.rule === code)) {
        packageScope = namedRepair(clause);
        if (packageScope && !best) best = { rule: code };
      }
      if (best) {
        chosen = best.rule;
        briefDesign = Boolean(best.brief);
        fileScoped = Boolean(file && best.rule === code);
        if (fileScoped) { localKeys = file.localKeys; packageScope = file.packageScope; }
      }
      // Never use a domain word as a reason to load a second workflow. Strong
      // software/design/artifact signals keep their existing precedence.
      if (!chosen || ['research','general'].includes(chosen.id)) {
        profile = domainProfile(clause, chosen?.id);
        if (profile) chosen = modes.get(profile.intent);
      }
      if (chosen) { onec = chosen.id === 'code' && onecTask; break; }
    }
  }
  if (['research','general','writing'].includes(requested)) profile = domainProfile(first, requested);
  chosen ||= modes.get('direct');
  if (requested === 'code' && !entry.remoteReview) {
    const file = fileEdit(first, code, word, exists, []);
    if (file) { fileScoped = true; localKeys = file.localKeys; packageScope = file.packageScope; }
    else packageScope = namedRepair(first);
  }
  const keys = [...(interview && chosen.id === 'general' ? ['task:grill'] : (chosen.key ? [chosen.key] : [])), ...localKeys];
  if (chosen.id === 'design' && (briefDesign || (requested && chosen.briefPhrases && word(chosen.briefPhrases).test(first)))) keys.push('task:design-from-brief');
  if (card) keys.push('task:execute');
  if (!card && scout && chosen.id === 'code') keys.push('task:scout');
  if (packageScope?.primary && !keys.includes(packageScope.primary)) keys.push(packageScope.primary);
  if (chosen.id === 'code' && uiMotion) profile = motionProfile;
  if (chosen.id === 'code' && (uiMotion || interfaceCopy || clauses.some(c => word(chosen.uiTarget).test(c)))) keys.push('concern:ui');
  if (chosen.id === 'code' && (onec || (requested && word(hints.onec.marker).test(first)))) keys.push('lang:1c');
  if (chosen.id === 'code' && entry.review && !card) keys.push('task:review');
  if (keys.includes('lang:1c') && !profile && !card) profile = onecReference(clauses.join(' '));
  if (creativeText !== null) keys.push('task:creative-originality');
  const positiveQuery = clauses.join('; ').toLowerCase();
  if (chosen.id === 'code' && !entry.remoteReview && !packageScope && !fileScoped) {
    // Named requirements need not wait for a manifest scan. Do not treat the
    // English verb “go” alone or incidental siblings as a technology signal.
    if (/\bgolang\b|\bgo (?:service|worker|backend|handler|consumer|сервис|обработчик)|(?:сервис[а-я]*|обработчик[а-я]*|worker|service) (?:на |in )go\b/iu.test(positiveQuery)) keys.push('lang:go');
    if (/\b(?:postgres(?:ql)?|pgx)\b/iu.test(positiveQuery)) keys.push('db:postgresql');
  }
  const flow = chosen.workflow;
  // Risk and verification still cover the full engineering change, not only its first step.
  const riskQuery = flow && entry.firstStep !== entry.text ? positiveClauses(entry.text).join('; ').toLowerCase() : positiveQuery;
  const contextLevel = flow && codeContext(riskQuery, flow, entry.remoteReview ? [] : changedKeys, word);
  const workflow = chosen.id === 'setup' ? 'setup-agent-skills' : contextLevel === 'extended' ? flow.skill : null;
  const isolatedStack = fileScoped || onec;
  const decision = (chosen.id !== 'direct' || creativeText !== null) ? 'profile'
    : (!clarify && (requested === 'direct' || specific?.intent === 'direct' || direct || tinyArithmetic.test(clean) || caseEdit.test(clean) || unitConversion.test(clean))) ? 'direct_confirmed' : 'unknown_or_abstain';
  const reviewScope = chosen.id === 'code' && !card ? entry.scope : null;
  const coverage = reviewCoverage(positiveQuery, reviewScope);
  const diagnostic = chosen.id === 'code' && !card && !reviewScope && !scout && codeOperation(first, clauses);
  if (coverage === 'exhaustive') profile = { owner: 'code-review', path: 'skills/code-review/references/coverage.md' };
  const reason = requested ? 'explicit_intent' : card ? 'delegation_card' : specific ? specific.reason : clarify ? 'missing_deliverable' : decision === 'unknown_or_abstain' ? 'no_match'
    : interview ? 'decision_interview' : scout ? 'trace_consumers' : reviewScope ? 'review_target' : decision === 'profile' ? 'requested_artifact' : 'direct_operation';
  return { intent: chosen.id, decision, reason, operation: card ? 'execute_card' : diagnostic || specific?.operation, output: card ? 'scoped_report' : diagnostic ? 'findings' : specific?.output ?? (chosen.id === 'image' && imagePlan ? 'text' : undefined), readOnly: card?.readOnly || Boolean(diagnostic), reviewScope, coverage, useProjectContext: chosen.id === 'code' && !entry.remoteReview, keys, positiveQuery, workflow, contextLevel, isolatedStack, packageScope,
    profile, clarification: clarify ? entry.question : null, advisoryOnly: chosen.id === 'image' && (imageAdvice || noRender || imageContainer) };
}

// A scanner key describes the checkout, not necessarily this change. Narrow the
// ambient specialties using the requested surface; never filter explicit changes.
// No extra filesystem walk, manifest reads, or always-loaded instructions.
function codeSpecialties(task, ambient, changed) {
  const q = task.positiveQuery;
  const explicit = new Set(changed);
  const ui = task.keys.includes('concern:ui') || explicit.has('concern:ui');
  const data = /(?<![\p{L}\p{N}_])(?:sql\b|postgres(?:ql)?\b|database\b|schema migration|db\b|pgx\b|бд(?![а-я])|баз[аеуы] данных|миграци[а-я]* (?:схем|таблиц|данных)|запрос[а-я]* к баз)/iu.test(q)
    || changed.some(k => k.startsWith('db:') || k.startsWith('orm:') || k === 'concern:data');
  // “Preserve the public API” is equally normal in a parser or math library.
  // An API implementation target or a network boundary is different evidence.
  const api = /(?<![\p{L}\p{N}_])(?:rest(?:ful)?|web|service|server|network) api\b|\bapi(?: endpoints?| routes?| handlers?| gateway| server| service|\/\w)|\b(?:implement|build|create) (?:a |an |the )?(?:new )?api\b|(?:реализуй|создай|разработай) (?:новый )?api\b/iu.test(q);
  const backend = api || data || /(?<![\p{L}\p{N}_])(?:backend|back-end|http\b|https\b|grpc\b|endpoint|handler\b|middleware|server\b|worker\b|goroutine|channel\b|concurren|parallel|data race|race condition|deadlock|mutex|cancel(?:lation)?\b|timeout\b|io\.(?:reader|writer|copy|readall)|i\/o\b|file i\/o|network\b|б[эе]кенд|эндпоинт|обработчик|сервер|горути|конкурентн|параллельн|блокировк|чтени[ея] файл|запис[ьи] (?:в )?файл|ввод[-/]вывод)/iu.test(q)
    || task.contextLevel === 'extended' || explicit.has('concern:concurrency');
  // Don't borrow an arbitrary language, database or web framework from siblings.
  const candidates = [...ambient, ...changed];
  const unique = (key, family) => !candidates.some(k => k !== key && family(k));
  const web = k => ['framework:nextjs','framework:sveltekit'].includes(k);
  const next = /\b(?:next\.?js|app router|pages router|react)\b/iu.test(q);
  const svelte = /\bsvelte(?:kit)?\b/iu.test(q);
  const db = k => k.startsWith('db:');
  const oneGo = task.keys.includes('lang:go') || /\b(?:golang|go)\b/iu.test(q)
    || (!ui && unique('lang:go', k => k.startsWith('lang:')));
  return key => {
    if (key === 'concern:ui') return ui;
    if (key === 'lang:go') return backend && oneGo;
    if (key.startsWith('framework:') || db(key) || key.startsWith('orm:')) {
      const name = key.split(':')[1];
      const named = new RegExp('(?<![\\p{L}\\p{N}_])' + escapeRegex(name) + '(?![\\p{L}\\p{N}_])', 'iu').test(q);
      if (named || (key === 'db:postgresql' && /\b(?:postgres|pgx)\b/iu.test(q))) return true;
      if (web(key)) {
        if (next || svelte) return key === 'framework:nextjs' ? next : svelte;
        return ui && unique(key, web);
      }
      if (db(key)) return data && unique(key, db);
      return false;
    }
    return true;
  };
}

function routeSkills(approved, args, values) {
  let changedArgKeys = values['changed-key'] ?? [];
  if (args.some(key => !stackKey.test(key)) || changedArgKeys.some(key => !stackKey.test(key))) {
    throw new Error('Invalid routing key');
  }
  if (values.task !== undefined && values.query !== undefined) throw new Error('Choose --task or --query, not both');
  if (values.intent !== undefined && values.task === undefined) throw new Error('--intent requires --task');
  const task = values.task === undefined ? null : classifyTask(values.task, values.intent, changedArgKeys);
  if (task && !task.useProjectContext) { args = []; changedArgKeys = []; }
  // A named-file fallback is not evidence that a sibling package's stack applies.
  // Actual change keys and explicit task triggers still participate in scoring.
  if (task?.isolatedStack && !task.packageScope) args = [];
  if (task?.packageScope) args = args.filter(key => task.packageScope.allowed?.includes(key));
  const relevant = task?.useProjectContext ? codeSpecialties(task, args, changedArgKeys) : null;
  if (relevant) args = args.filter(relevant);
  const routingConfig = JSON.parse(readFileSync(triggersFile, 'utf8'));
  const queryText = task ? ((task.useProjectContext || task.intent === 'design') ? task.positiveQuery : '') : (values.query ?? '').toLowerCase();
  const inferredKeys = (task?.keys ?? []).filter(key => !relevant || relevant(key));

  if (queryText) {
    for (const rule of routingConfig.queryTriggers ?? []) {
      // A software request about image handling is not an image-generation request.
      if (task?.intent === 'code' && rule.key === 'task:build-from-design'
          && !/(?:по (?:этому |готовому |исходному )?(?:макету|скрин|дизайну)|сверста[йть].{0,55}(?:макет|figma)|макет.{0,45}в (?:код|html|jsx)|(?:implement|build|code|convert|translate|match|reproduce) .{0,60}(?:figma (?:mockup|design|screen|frame)|(?:mockup|design|screen) (?:in code )?from .{0,25}figma|(?:mockup|figma) (?:in)?to (?:code|html|jsx))|from .{0,30}(?:screenshot|mockup)|mockup to code)/iu.test(queryText)) continue;
      if (task && ['task:grill','task:execute'].includes(rule.key)) continue; // An interview, not a rhetorical “roast” of code.
      if (task?.intent === 'code' && rule.key === 'task:visual-assets') continue;
      // In task mode the bundled UI reference covers motion. Don't suggest unrelated
      // external tools for an animation keyword; explicit keys/legacy --query still work.
      if (task && rule.key === 'task:motion') continue;
      // Parsers and authentication also have tokens. “Theme” or bare “токены”
      // is design evidence only when the requested/changed surface really is UI.
      if (task?.intent === 'code' && rule.key === 'task:design-system') {
        if (/(?<![\p{L}\p{N}_])(?:design[- ](?:tokens?|systems?)\b|дизайн[- ](?:токен|систем)|токен[а-яё]* дизайн|темизаци|цветов[а-яё]+ токен)/iu.test(queryText)) {
          inferredKeys.push(rule.key);
          continue;
        }
        if (!inferredKeys.includes('concern:ui') && !changedArgKeys.includes('concern:ui')) continue;
      }
      if (rule.terms.some(term => matchesTerm(queryText, term))) {
        inferredKeys.push(rule.key);
      }
    }
  }

  if (task?.intent === 'design' && queryText.includes('figma') && !inferredKeys.some(key => key.startsWith('task:figma-'))
      && /(?:create|design|создай|спроектируй)/u.test(queryText)) inferredKeys.push('task:figma-create');
  const creating = task?.intent === 'design' || inferredKeys.some(key => key.startsWith('task:figma-') || key === 'task:code-connect' || (key === 'task:design-from-brief' && queryText.includes('без макета')));
  if (creating && inferredKeys.includes('task:build-from-design')) inferredKeys.splice(inferredKeys.indexOf('task:build-from-design'), 1);
  if (!creating && inferredKeys.includes('task:build-from-design') && inferredKeys.includes('task:design-from-brief')) {
    inferredKeys.splice(inferredKeys.indexOf('task:design-from-brief'), 1);
  }
  const positionalSet = new Set(args);
  const changedSet = new Set(changedArgKeys);
  const inferredSet = new Set(inferredKeys);
  const keys = new Set([...args, ...changedArgKeys, ...inferredKeys]);
  const loaded = new Set(values.loaded);
  const isOverlay = skill => inferredSet.has('task:creative-originality') && skill.source === 'bundle' && skill.name === 'creative-originality';
  const allApproved = [...approved.values()];
  const optionalExternal = [];
  // In task mode choose the bounded working set before subtracting active skills.
  // Otherwise a warm reroute promotes deferred skills, inflating context each turn.
  const matches = allApproved
    .map((skill, idx) => {
      if ((!task && loaded.has(skill.name)) || (skill.explicit && (!task || skill.source === 'bundle'))) return null;
      // A compound engineering risk can benefit from the bundled delivery workflow;
      // explicit review/design/etc. triggers still rank above this fallback.
      let score = task?.workflow === skill.name && skill.source === 'bundle' ? 4 : 0;
      for (const key of skill.keys) {
        if (changedSet.has(key)) score += 10;
        if (inferredSet.has(key)) score += 6;
        if (positionalSet.has(key)) score += 2;
      }
      if (queryText && skill.triggers?.some(t => matchesTerm(queryText, t))) {
        score += 6;
      }
      if (task && score > 0 && skill.source !== 'bundle' && !values['allow-external']?.includes(skill.name)) {
        optionalExternal.push(skill.name);
        return null;
      }
      return score > 0 && (!skill.explicit || (task && values['allow-external']?.includes(skill.name))) ? { skill, score, idx } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map(entry => entry.skill);

  const allMatchedNames = matches.map(skill => skill.name);
  const explicitLimit = values.limit !== undefined ? Number(values.limit) : null;
  if (explicitLimit !== null && (!Number.isInteger(explicitLimit) || explicitLimit < 1)) {
    throw new Error('--limit must be a positive integer');
  }

  if (!values.detail && !task) {
    const out = explicitLimit ? allMatchedNames.slice(0, explicitLimit) : allMatchedNames;
    console.log(JSON.stringify(out));
    return;
  }

  let selected = matches;
  let capWarning = null;
  if (explicitLimit !== null && !task) {
    if (matches.length > explicitLimit) {
      selected = matches.slice(0, explicitLimit);
      capWarning = `Matched ${matches.length} skills; capped to ${selected.length} (--limit ${explicitLimit})`;
    }
  } else {
    const isTaskOrTool = skill => task?.workflow === skill.name || (skill.keys.length > 0
      && skill.keys.every(k => k.startsWith('task:') || k.startsWith('tool:')));
    const stackSelected = matches.filter(s => !isTaskOrTool(s)).slice(0, 2);
    const taskSelected = matches.filter(s => isTaskOrTool(s) && !isOverlay(s)).slice(0, 1);
    const primary = new Set([...stackSelected, ...taskSelected].map(skill => skill.name));
    const chosenSet = new Set();
    const skipped = [];
    // --task is a recommendation, not a catalog listing. Keep the same bounded answer
    // with and without --detail; never recommend a parent without required companions.
    const overlay = matches.find(isOverlay);
    const candidates = matches.filter(skill => primary.has(skill.name));
    if (overlay) candidates.push(overlay);  // Never displace the primary workflow.
    let newCount = 0;
    for (const candidate of candidates) {
      if (candidate === overlay && skipped.length) break;
      const group = new Set();
      const queue = [candidate];
      let complete = true;
      while (queue.length) {
        const current = queue.pop();
        if (group.has(current.name) || chosenSet.has(current.name)) continue;
        group.add(current.name);
        for (const req of current.requires ?? []) {
          const dep = approved.get(req);
          if (dep && (!dep.explicit || loaded.has(req) || values['allow-external']?.includes(req))
              && (!task || dep.source === 'bundle' || loaded.has(req) || values['allow-external']?.includes(req))) queue.push(dep);
          else if (task) complete = false;
        }
      }
      const cost = [...group].filter(name => !loaded.has(name)).length;
      if (!complete || (explicitLimit !== null && newCount + cost > explicitLimit)) {
        skipped.push(candidate.name);
        continue;
      }
      newCount += cost;
      for (const name of group) chosenSet.add(name);
    }
    const matchedNamesSet = new Set(allMatchedNames);
    const extraCompanions = [...chosenSet]
      .filter(name => !matchedNamesSet.has(name))
      .map(name => approved.get(name));
    selected = [...matches.filter(s => chosenSet.has(s.name) && s !== overlay), ...extraCompanions];
    if (overlay && chosenSet.has(overlay.name)) selected.push(overlay);
    if (overlay && skipped.length === 1 && skipped[0] === overlay.name) {
      capWarning = 'Not selected (optional originality outside --limit or its requirements unavailable)';
    } else if (skipped.length) {
      capWarning = 'Not selected (required companion unavailable or outside --limit): ' + skipped.join(', ');
    } else if (matches.some(s => !chosenSet.has(s.name))) {
      capWarning = `Matched ${matches.length} skills; capped to ${selected.length} (max 2 stack + 1 task plus required companions)`;
    }
  }

  const selectedNames = new Set(selected.map(s => s.name));
  if (!values.detail) return console.log(JSON.stringify([...selectedNames].filter(n => !loaded.has(n))));
  const p = task?.profile;
  const owner = p && approved.get(p.owner);
  const profileRefs = owner?.source === 'bundle' && !owner.explicit && (selectedNames.has(p.owner) || loaded.has(p.owner))
    && !loaded.has(p.path) ? [p.path] : [];
  const deferredSkills = allMatchedNames.filter(name => !selectedNames.has(name));
  const selectedCoveredKeys = new Set(
    allApproved
      .filter(s => !s.explicit && (loaded.has(s.name) || selectedNames.has(s.name)))
      .flatMap(s => s.keys)
  );
  const allCoveredKeys = new Set(
    allApproved
      .filter(s => !s.explicit && (loaded.has(s.name) || allMatchedNames.includes(s.name)))
      .flatMap(s => s.keys)
  );
  const deferredKeys = [...keys].filter(k => allCoveredKeys.has(k) && !selectedCoveredKeys.has(k)).sort();
  const uncoveredKeys = [...keys].filter(k => !allCoveredKeys.has(k)).sort();
  const discoveryQueries = routingConfig.discoveryQueries ?? {};
  // A deferred framework is not a request for its integration. Explicit task/tool
  // hints may still identify native capabilities even without a bundled skill.
  const integrationKeys = [...keys].filter(k => !task || inferredSet.has(k) || changedSet.has(k)
    || selectedCoveredKeys.has(k) || k.startsWith('task:') || k.startsWith('tool:'));
  const integrations = [...new Set(integrationKeys.flatMap(key => routingConfig.integrations?.[key] ?? []))];
  if (keys.has('task:build-from-design') && queryText.includes('figma')) integrations.push('figma-design-to-code');
  const suggestedFinds = uncoveredKeys.filter(key => !routingConfig.integrations?.[key]?.some(name => loaded.has(name))).map(key => {
    const query = discoveryQueries[key] ?? key.split(':')[1] ?? key;
    return { key, query, command: `skill-lock.mjs find "${query}"` };
  });

  // Capabilities are requirements to check on the host. This router never claims
  // a tool exists, a file was read, or a recommendation authorizes an action.
  const shape = task && ({
    code: [task.reviewScope ? 'review' : task.keys.includes('task:scout') ? 'trace' : 'edit', task.reviewScope || task.keys.includes('task:scout') ? 'findings' : 'code_change', task.useProjectContext ? (task.readOnly || task.reviewScope || task.keys.includes('task:scout') ? 'project_read' : 'project_edit') : 'source_read'],
    research: ['verify', 'sourced_answer', 'source_read'], image: task.advisoryOnly ? ['draft','prompt','text'] : ['create_or_edit','image','image_tool'],
    document: ['transform','document_or_data','artifact_io'], '3d': ['model_or_measure','geometry','geometry_tool'],
    setup: ['configure','project_setup','project_write'], design: ['design','design_artifact','design_surface'],
    writing: ['draft_or_edit','text','text'], 'ui-copy': ['draft_or_edit','interface_copy','text'],
    general: [task.keys.includes('task:grill') ? 'interview' : 'solve', 'answer','text'],
    direct: [task.decision === 'unknown_or_abstain' ? 'unclassified' : 'answer','answer','text'],
  })[task?.intent];
  const relevantRefs = [p?.path].filter(x => x && owner?.source === 'bundle' && !owner.explicit && selectedNames.has(p.owner));
  const hasGuidance = selectedNames.size || relevantRefs.length || (!task?.advisoryOnly && integrations.length);
  const decision = task?.decision === 'profile' && !hasGuidance
    ? (capWarning || uncoveredKeys.length ? 'unknown_or_abstain' : 'direct_confirmed') : task?.decision;
  const reason = !task ? null : task.decision === decision ? task.reason : decision === 'direct_confirmed' ? 'no_specialist_needed' : 'no_eligible_profile';
  const active = new Set([...selectedNames, ...relevantRefs, ...(task?.advisoryOnly ? [] : integrations)]);
  console.log(JSON.stringify({
    ...(task ? { intent: task.intent, decision, reason,
      operation: task.operation ?? shape[0], output: task.output ?? shape[1], domain: p?.id ?? task.intent,
      // Unknown risk must never silently become "low".
      risk: task.contextLevel === 'extended' ? 'elevated' : 'not_assessed',
      capabilityNeeded: shape[2], ...(task.reviewScope ? { reviewScope: task.reviewScope, coverage: task.coverage } : {}),
      optionalExternal, delta: { reuse: [...loaded].filter(n => active.has(n)), inactive: [...loaded].filter(n => !active.has(n)) }, useProjectContext: task.useProjectContext, profileRefs,
      needsClarification: Boolean(task.clarification), ...(task.clarification ? { clarificationQuestion: task.clarification } : {}),
      ...(task.contextLevel ? { contextLevel: task.contextLevel } : {}),
      ...(task.advisoryOnly ? { advisoryOnly: true } : {}) } : {}),
    skills: selected.filter(s => !loaded.has(s.name)).map(s => s.name),
    allMatched: allMatchedNames,
    deferredSkills,
    deferredKeys,
    inferredKeys: [...new Set(inferredKeys)],
    uncoveredKeys,
    suggestedFinds,
    integrations: task?.advisoryOnly ? [] : integrations.filter(name => !loaded.has(name)),
    capWarning,
  }, null, 2));
}

function parseFindOutput(rawText) {
  const clean = rawText.replace(ansiPattern, '');
  const candidates = [];
  const seen = new Set();

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[-=─│┌┐└┘]+$/.test(line)) continue;

    let name = null;
    let owner = null;
    let repo = null;

    const atSkill = /([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)@([a-z0-9][a-z0-9-]*)/i.exec(line);
    const urlMatch = /https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)/i.exec(line);
    const repoMatch = /(?:^|\s)([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)(?:\s|$)/i.exec(line);

    if (atSkill) {
      [, owner, repo, name] = atSkill;
    } else if (urlMatch) {
      [, owner, repo] = urlMatch;
      repo = repo.replace(/\.git$/, '');
      const firstToken = line.split(/\s+/)[0];
      name = label.test(firstToken) ? firstToken : repo.toLowerCase();
    } else if (repoMatch) {
      [, owner, repo] = repoMatch;
      const tokens = line.split(/\s+/).filter(t => t !== `${owner}/${repo}`);
      const candidateName = tokens.find(t => label.test(t));
      name = candidateName ?? repo.toLowerCase();
    }

    if (!owner || !repo || !name || !label.test(name)) continue;
    const source = `https://github.com/${owner}/${repo}`;
    const key = `${source.toLowerCase()}#${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ name, owner, repo, source });
  }
  return candidates;
}

function sameRegistrySource(entry, source) {
  if (!entry) return false;
  const normalize = value => value.replace(/\.git$/i, '').toLowerCase();
  return normalize(entry.source === 'bundle' ? bundle : entry.source) === normalize(source);
}

function findSkills(args, values) {
  const query = args.join(' ').trim();
  if (!query && !values.input && !process.env.AGENT_SKILLS_FIND_OUTPUT) {
    throw new Error('Usage: skill-lock.mjs find "<query>" [--input FILE] [--limit N] [--json]');
  }
  const limit = Number(values.limit ?? '5');
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');

  let rawOutput;
  if (values.input) {
    rawOutput = readFileSync(values.input, 'utf8');
  } else if (process.env.AGENT_SKILLS_FIND_OUTPUT) {
    rawOutput = process.env.AGENT_SKILLS_FIND_OUTPUT;
  } else {
    if (!values.online) throw new Error('Online search sends the query to skills.sh. Use --input FILE offline or consent with --online and a public, generic query.');
    const res = spawnSync('npx', ['--yes', cliPackage(), 'find', query], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, DO_NOT_TRACK: '1', DISABLE_TELEMETRY: '1' } });
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error(`skills find failed: ${res.stderr?.trim() || res.status}`);
    rawOutput = res.stdout;
  }

  const trusted = JSON.parse(readFileSync(trustedFile, 'utf8'));
  const trustedSet = new Set((trusted.trustedOwners ?? []).map(o => o.toLowerCase()));
  const lockSource = existsSync(lockFile) ? readEntries(projectLockPath()) : readEntries(seed);

  const ranked = parseFindOutput(rawOutput)
    .map((item, idx) => ({
      ...item,
      trusted: trustedSet.has(item.owner.toLowerCase()),
      approved: sameRegistrySource(lockSource.get(item.name), item.source),
      revisionVerified: false, // Discovery output has no immutable ref or artifact digest.
      order: idx,
    }))
    .sort((a, b) => Number(b.trusted) - Number(a.trusted) || Number(b.approved) - Number(a.approved) || a.order - b.order)
    .slice(0, limit)
    .map(({ order, ...rest }) => rest);

  if (values.json) {
    console.log(JSON.stringify(ranked, null, 2));
    return;
  }
  if (!ranked.length) {
    console.log('No candidates found.');
    return;
  }
  console.log('NAME | SOURCE | TRUSTED | IN_LOCK');
  for (const row of ranked) {
    console.log(`${row.name} | ${row.source} | ${row.trusted ? 'yes' : 'no'} | ${row.approved ? 'yes' : 'no'}`);
  }
}

function approveSkill(values) {
  const name = values.name;
  const source = values.source?.replace(/\.git$/, '');
  const revision = values.revision;
  const license = values.license;
  const maxTokens = Number(values['max-tokens']);
  const keys = values.key ?? [];
  const triggers = values.trigger;

  if (!name || !source || !revision || !license || !Number.isSafeInteger(maxTokens) || !keys.length) {
    throw new Error('approve requires --name, --source, --revision, --license, --max-tokens, and at least one --key');
  }

  const ghMatch = github.exec(source);
  if (!ghMatch) throw new Error('approve requires a canonical GitHub URL https://github.com/owner/repo');
  if (values.auto) throw new Error('Auto-approval disabled: source, license, size, scripts or hooks have not been independently verified at the pinned revision.');

  const file = projectLockPath();
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  const entry = {
    name,
    source,
    revision,
    license,
    maxTokens,
    keys,
    ...(values.explicit ? { explicit: true } : {}),
    ...(triggers?.length ? { triggers } : {}),
  };

  const idx = lock.skills.findIndex(s => s.name === name);
  if (idx >= 0) lock.skills[idx] = entry;
  else lock.skills.push(entry);

  entries(lock);
  writeLockAtomic(file, lock, statSync(file).mode & 0o777);
  console.log(JSON.stringify(entry));
}

function verifyInstallation(action, approved, names, options) {
  const remaining = diagnose(approved, names, options).filter(skill => skill.status !== 'ok');
  if (remaining.length) throw new Error(action + ' verification failed: ' + remaining.map(skill => skill.name + ' (' + skill.status + ')').join(', '));
}

function main() {
  const { values, positionals: [action, ...args] } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      shared: { type: 'boolean' },
      expect: { type: 'string', multiple: true },
      with: { type: 'string', multiple: true },
      online: { type: 'boolean' },
      'allow-external': { type: 'string', multiple: true },
      revision: { type: 'string' },
      explicit: { type: 'boolean' },
      loaded: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' },
      query: { type: 'string' },
      task: { type: 'string' },
      intent: { type: 'string' },
      'changed-key': { type: 'string', multiple: true },
      detail: { type: 'boolean' },
      limit: { type: 'string' },
      input: { type: 'string' },
      json: { type: 'boolean' },
      name: { type: 'string' },
      source: { type: 'string' },
      license: { type: 'string' },
      'max-tokens': { type: 'string' },
      key: { type: 'string', multiple: true },
      trigger: { type: 'string', multiple: true },
      auto: { type: 'boolean' },
      'has-scripts': { type: 'boolean' },
      'has-hooks': { type: 'boolean' },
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
    // Standalone consultation is read-only. Never relax the project lock for install/update.
    const file = values.task !== undefined ? taskLockPath() : projectLockPath();
    routeSkills(readEntries(file), args, values);
  } else if (action === 'find') {
    findSkills(args, values);
  } else if (action === 'approve') {
    approveSkill(values);
  } else if (action === 'plan') {
    if (!args.length) throw new Error('plan requires at least one approved skill');
    const approved = readEntries(projectLockPath());
    const plan = installPlan(approved, args, values.with);
    const external = plan.selected.filter(name => approved.get(name).source !== 'bundle');
    console.log(JSON.stringify({ ...plan, external, ...(values.agent === 'generic' ? { mode: 'manual' } : {}) }, null, 2));
  } else if (action === 'install') {
    const approved = readEntries(projectLockPath());
    if (!args.length) throw new Error('install requires skill names');
    const before = diagnose(approved, args, values);
    const conflict = before.find(item => !['ok', 'missing'].includes(item.status));
    if (conflict) throw new Error(conflict.name + ': ' + conflict.status + ', check doctor before update');
    const missing = before.filter(item => item.status === 'missing').map(item => item.name);
    if (missing.length) {
      install(approved, missing, values);
      if (!values['dry-run']) verifyInstallation('Install', approved, args, values);
    } else if (values['dry-run']) console.log('[]');
  } else if (action === 'remove') {
    removeSkills(readEntries(projectLockPath()), args, values);
  } else if (action === 'doctor' || action === 'update') {
    const approved = readEntries(projectLockPath());
    if (action === 'update' && !args.length) throw new Error('update requires at least one approved skill');
    const before = diagnose(approved, action === 'doctor' ? [...args, ...(values.expect ?? [])] : args, values);
    if (action === 'doctor') {
      console.log(JSON.stringify(before, null, 2));
      if (!before.length) console.error('No approved installations checked; pass --expect SKILL.');
      if (!before.length || before.some(skill => skill.status !== 'ok')) process.exitCode = 1;
    } else {
      const blocked = before.filter(skill => !['ok', 'missing', 'revision-mismatch'].includes(skill.status));
      if (blocked.length) throw new Error('Resolve installed skill differences before update: ' + blocked.map(skill => skill.name + ' (' + skill.status + ')').join(', '));
      const pending = before.filter(skill => skill.status !== 'ok').map(skill => skill.name);
      if (!pending.length) return;
      install(approved, pending, values);
      if (!values['dry-run']) verifyInstallation('Update', approved, args, values);
    }
  } else if (action === 'validate') {
    const approved = readEntries(projectLockPath());
    installPlan(approved, [...approved.keys()]);
  } else {
    throw new Error('Usage: skill-lock.mjs init | validate | route [--loaded SKILL] [--query TEXT | --task TEXT [--intent MODE]] [--detail] [KEY...] | plan [--with SKILL] SKILL... | find [--online|--input FILE] "<query>" | approve ... | install|doctor|update|remove --agent ID [--revision SHA] [--explicit] [--dry-run] [SKILL...]');
  }
}

try {
  main();
} catch (error) {
  console.error('skill-lock: ' + error.message);
  process.exitCode = 1;
}
