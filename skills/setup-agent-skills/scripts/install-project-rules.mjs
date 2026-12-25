import {
  accessSync, chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const start = '<!-- Inforberi/agent-skills:start -->';
const end = '<!-- Inforberi/agent-skills:end -->';
const lock = '.agent-skills-install.lock';
const manual = 'Install manually using skills/setup-agent-skills/SKILL.md in the source revision.';
const clientsPath = new URL('../assets/clients.json', import.meta.url);
const cursorFrontmatter = '---\ndescription: Agent Skills project rules\nalwaysApply: true\n---\n\n';

function loadClients() {
  const data = JSON.parse(readFileSync(clientsPath, 'utf8'));
  return new Map(data.clients.map(client => [client.id, client]));
}

function assertNoSymlinkParents(filePath) {
  const parts = filePath.split('/').slice(0, -1);
  let current = '';
  for (const part of parts) {
    if (!part || part === '.') continue;
    current = current ? `${current}/${part}` : part;
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new Error(`${filePath}: parent "${current}" must be a regular directory without symbolic links. ${manual}`);
    }
  }
}

function readProjectFile(path) {
  assertNoSymlinkParents(path);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { path, text: '' };
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new Error(`${path}: expected a regular file without symbolic or hard links. ${manual}`);
  }
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error(`${path}: expected UTF-8 text`);
  return { path, text, stat };
}

function newlineOf(text) {
  return text.match(/\r?\n/)?.[0] ?? '\n';
}

function append(text, block, newline) {
  const separator = text ? (text.endsWith(newline) ? newline : newline.repeat(2)) : '';
  return text + separator + block + newline;
}

function markdownLines(text) {
  const lines = [];
  let offset = 0;
  let fence;
  for (const rawLine of text.split('\n')) {
    const bomLength = offset === 0 && rawLine.startsWith('\uFEFF') ? 1 : 0;
    const line = rawLine.slice(bomLength).replace(/\r$/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length
        && !marker[2].trim()) fence = undefined;
    } else if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
    } else {
      lines.push({ line, offset: offset + bomLength });
    }
    offset += rawLine.length + 1;
  }
  return { lines, openFence: Boolean(fence) };
}

function updateRules(text, rules, fileLabel = 'AGENTS.md') {
  const starts = [];
  const ends = [];
  const { lines, openFence } = markdownLines(text);
  for (const { line, offset } of lines) {
    if (/^[ \t]*<!--[ \t]*Inforberi\/agent-skills\b/i.test(line)) {
      if (line === start) starts.push(offset);
      else if (line === end) ends.push(offset);
      else throw new Error(`${fileLabel}: malformed agent-skills block marker`);
    }
  }
  const newline = starts.length === 1
    ? newlineOf(text.slice(starts[0]))
    : newlineOf(text);
  const block = [start, (rules ?? '').replace(/\r?\n/g, newline), end].join(newline);
  if (!starts.length && !ends.length) {
    if (rules === null) return text;
    if (openFence) throw new Error(`${fileLabel}: close the unfinished Markdown fence before adding project rules. ${manual}`);
    return append(text, block, newline);
  }
  if (starts.length !== 1 || ends.length !== 1 || starts[0] >= ends[0]) {
    throw new Error(`${fileLabel}: expected one ordered pair of agent-skills block markers`);
  }
  if (rules === null) {
    const after = text.slice(ends[0] + end.length).replace(/^\r?\n/, '');
    return text.slice(0, starts[0]) + after;
  }
  return text.slice(0, starts[0]) + block + text.slice(ends[0] + end.length);
}

function updateAtImport(targetName, existing, agents) {
  // Conservatively leave import graphs for manual review instead of opening user-selected paths.
  if (/(?:^|[\s\x60("'\[>])@[^\s@"'`]/m.test(agents)) {
    throw new Error(`AGENTS.md: contains a possible @path import. Review the import chain before importing AGENTS.md to avoid a cycle. ${manual}`);
  }
  const { lines, openFence } = markdownLines(existing);
  const imports = lines.map(({ line }) => line).join('\n');
  const simpleImports = [...imports.matchAll(/^@(?:\.\/)?AGENTS\.md[ \t]*$/gm)];
  const mentions = [...imports.matchAll(/(?:^|[\s("'>\[])@(?:[^\s@"'`]|\\ )*?AGENTS\.md\b/gim)];
  if (simpleImports.length === 1 && mentions.length === 1) return existing;
  if (openFence) throw new Error(`${targetName}: close the unfinished Markdown fence before adding an import. ${manual}`);
  if (mentions.length) {
    throw new Error(`${targetName}: review the existing AGENTS.md import before adding another. ${manual}`);
  }
  return append(existing, '@AGENTS.md', newlineOf(existing));
}

function updateCursorRule(existing, rules, fileLabel) {
  if (rules === null) return updateRules(existing, null, fileLabel);
  const base = existing || cursorFrontmatter;
  return updateRules(base, rules, fileLabel);
}

function safeTempName(filePath, suffix) {
  return filePath.replaceAll('/', '__') + suffix;
}

function stagedFile(path, text, stat, created) {
  const descriptor = openSync(path, 'wx', stat ? 0o600 : 0o666);
  created.add(path);
  try {
    writeFileSync(descriptor, text, 'utf8');
  } finally {
    closeSync(descriptor);
  }
  if (stat) chmodSync(path, stat.mode & 0o777);
}

function warnLegacyRules(file) {
  const legacy = /дождись прямого указания на самостоятельное выполнение|простую локальную правку передавай одному исполнителю/iu;
  for (const [index, line] of file.next.split(/\r?\n/).entries()) {
    if (legacy.test(line)) {
      console.warn(`${file.path}:${index + 1}: review a possible conflict with adaptive delegation. User instructions were kept.`);
    }
  }
}

function assertUnchanged(before) {
  const current = readProjectFile(before.path);
  if (current.text !== before.text || current.stat?.ino !== before.stat?.ino
    || current.stat?.dev !== before.stat?.dev || current.stat?.mode !== before.stat?.mode) {
    throw new Error(`${before.path}: changed during installation. Review the current file and retry.`);
  }
}

function applyChanges(files, created) {
  const applied = [];
  try {
    for (const file of files) assertUnchanged(file);
    for (const file of files) {
      if (file.next === file.text) continue;
      if (file.stat) accessSync(file.path, constants.W_OK);
      file.temp = join(lock, safeTempName(file.path, '.new'));
      stagedFile(file.temp, file.next, file.stat, created);
      if (file.stat) {
        file.backup = join(lock, safeTempName(file.path, '.original'));
        stagedFile(file.backup, file.text, file.stat, created);
      }
    }
    for (const file of files) {
      if (!file.temp) continue;
      assertUnchanged(file);
      const parent = dirname(file.path);
      if (parent !== '.') {
        mkdirSync(parent, { recursive: true });
      }
      renameSync(file.temp, file.path);
      created.delete(file.temp);
      applied.push(file);
    }
  } catch (error) {
    const failures = [];
    for (const file of applied.reverse()) {
      try {
        if (readProjectFile(file.path).text !== file.next) {
          throw new Error('changed during installation');
        }
        if (file.backup) {
          renameSync(file.backup, file.path);
          created.delete(file.backup);
        } else {
          unlinkSync(file.path);
        }
      } catch (rollbackError) {
        if (file.backup) created.delete(file.backup);
        const recovery = file.backup ? `Original saved in ${file.backup}.` : 'The file did not exist before installation.';
        failures.push(`${file.path}: ${rollbackError.message}. ${recovery}`);
      }
    }
    if (failures.length) throw new Error(`${error.message}\nRollback incomplete:\n${failures.join('\n')}`);
    throw error;
  }
}

function resolveClients(rawArgs, registry) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: rawArgs,
      allowPositionals: true,
      options: {
        remove: { type: 'boolean' },
        shared: { type: 'boolean' },
        'claude-import': { type: 'boolean' },
        client: { type: 'string', multiple: true },
      },
    }));
  } catch {
    throw new Error('Usage: node install-project-rules.mjs [--claude-import] [--client <id>...] (from the project root)');
  }
  if (positionals.length) {
    throw new Error('Usage: node install-project-rules.mjs [--claude-import] [--client <id>...] (from the project root)');
  }
  const requested = new Set(values.client ?? []);
  if (values['claude-import']) requested.add('claude-code');
  for (const id of requested) {
    if (!registry.has(id)) {
      throw new Error(`Unknown client "${id}". Known: ${[...registry.keys()].join(', ')}`);
    }
  }
  return {
    remove: values.remove,
    shared: values.shared,
    clients: [...requested],
    legacyClaudeOnly: Boolean(values['claude-import']) && !values.client?.length,
  };
}

try {
  const registry = loadClients();
  const { clients, legacyClaudeOnly, remove, shared } = resolveClients(process.argv.slice(2), registry);
  if (shared && !remove) throw new Error('--shared is only valid with --remove');
  if (remove && !clients.length && !shared) throw new Error('Specify --client ID or --shared (all consumers of AGENTS.md).');
  const rules = remove ? null : readFileSync(new URL('../references/project-rules.md', import.meta.url), 'utf8').trimEnd();
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Installation is in progress or ${lock} remains from a previous failure. Review it before retrying.`);
  }

  const created = new Set();
  const touched = [];
  try {
    const agents = readProjectFile('AGENTS.md');
    agents.next = remove && !shared ? agents.text : updateRules(agents.text, rules, 'AGENTS.md');
    const files = [agents];
    const seenPaths = new Set(['AGENTS.md']);

    for (const id of clients) {
      const client = registry.get(id);
      // Existing imports have no ownership marker, preserve them on removal.
      if (remove && client.importMode === 'at-import') continue;
      if (client.importMode === 'at-import' && client.instructionsFile && !seenPaths.has(client.instructionsFile)) {
        const target = readProjectFile(client.instructionsFile);
        target.next = updateAtImport(client.instructionsFile, target.text, agents.next);
        files.push(target);
        seenPaths.add(client.instructionsFile);
        touched.push(client.instructionsFile);
      } else if (client.importMode === 'mdc' && client.cursorRuleFile && !seenPaths.has(client.cursorRuleFile)) {
        const target = readProjectFile(client.cursorRuleFile);
        target.next = updateCursorRule(target.text, rules, client.cursorRuleFile);
        files.push(target);
        seenPaths.add(client.cursorRuleFile);
        touched.push(client.cursorRuleFile);
      } else if (client.importMode === 'managed-copy' && client.secondaryInstructionsFile && !seenPaths.has(client.secondaryInstructionsFile)) {
        const target = readProjectFile(client.secondaryInstructionsFile);
        target.next = updateRules(target.text, rules, client.secondaryInstructionsFile);
        files.push(target);
        seenPaths.add(client.secondaryInstructionsFile);
        touched.push(client.secondaryInstructionsFile);
      }
    }

    applyChanges(files, created);
    for (const file of files) warnLegacyRules(file);
  } finally {
    for (const path of created) unlinkSync(path);
    try {
      rmdirSync(lock);
    } catch (error) {
      if (error.code !== 'ENOTEMPTY') throw error;
    }
  }
  if (remove) {
    console.log('Removed requested managed blocks. ' + (shared ? 'Included shared AGENTS.md. ' : 'Preserved shared AGENTS.md. ') + 'Preserved unmarked imports and files.');
  } else if (legacyClaudeOnly) {
    console.log('Verified AGENTS.md and CLAUDE.md import');
  } else if (touched.length) {
    console.log(`Verified AGENTS.md and ${touched.join(', ')}`);
  } else {
    console.log('Verified AGENTS.md');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
