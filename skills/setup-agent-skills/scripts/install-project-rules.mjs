import {
  accessSync, chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const start = '<!-- Inforberi/agent-skills:start -->';
const end = '<!-- Inforberi/agent-skills:end -->';
const lock = '.agent-skills-install.lock';
const manual = 'Install manually using skills/setup-agent-skills/SKILL.md in the source revision.';

function readProjectFile(path) {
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

function updateRules(text, rules) {
  const starts = [];
  const ends = [];
  const { lines, openFence } = markdownLines(text);
  for (const { line, offset } of lines) {
    if (/^[ \t]*<!--[ \t]*Inforberi\/agent-skills\b/i.test(line)) {
      if (line === start) starts.push(offset);
      else if (line === end) ends.push(offset);
      else throw new Error('AGENTS.md: malformed agent-skills block marker');
    }
  }
  const newline = starts.length === 1
    ? newlineOf(text.slice(starts[0]))
    : newlineOf(text);
  const block = [start, rules.replace(/\r?\n/g, newline), end].join(newline);
  if (!starts.length && !ends.length) {
    if (openFence) throw new Error(`AGENTS.md: close the unfinished Markdown fence before adding project rules. ${manual}`);
    return append(text, block, newline);
  }
  if (starts.length !== 1 || ends.length !== 1 || starts[0] >= ends[0]) {
    throw new Error('AGENTS.md: expected one ordered pair of agent-skills block markers');
  }
  return text.slice(0, starts[0]) + block + text.slice(ends[0] + end.length);
}

function updateClaude(claude, agents) {
  // Conservatively leave import graphs for manual review instead of opening user-selected paths.
  if (/(?:^|[\s\x60("'\[>])@[^\s@"'`]/m.test(agents)) {
    throw new Error(`AGENTS.md: contains a possible @path import. Review the import chain before importing AGENTS.md to avoid a cycle. ${manual}`);
  }
  const { lines, openFence } = markdownLines(claude);
  const imports = lines.map(({ line }) => line).join('\n');
  const simpleImports = [...imports.matchAll(/^@(?:\.\/)?AGENTS\.md[ \t]*$/gm)];
  const mentions = [...imports.matchAll(/(?:^|[\s("'>\[])@(?:[^\s@"'`]|\\ )*?AGENTS\.md\b/gim)];
  if (simpleImports.length === 1 && mentions.length === 1) return claude;
  if (openFence) throw new Error(`CLAUDE.md: close the unfinished Markdown fence before adding an import. ${manual}`);
  if (mentions.length) {
    throw new Error(`CLAUDE.md: review the existing AGENTS.md import before adding another. ${manual}`);
  }
  return append(claude, '@AGENTS.md', newlineOf(claude));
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
      file.temp = join(lock, file.path + '.new');
      stagedFile(file.temp, file.next, file.stat, created);
      if (file.stat) {
        file.backup = join(lock, file.path + '.original');
        stagedFile(file.backup, file.text, file.stat, created);
      }
    }
    for (const file of files) {
      if (!file.temp) continue;
      assertUnchanged(file);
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

try {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--claude-import')) {
    throw new Error('Usage: node install-project-rules.mjs [--claude-import] (from the project root)');
  }
  const rules = readFileSync(new URL('../references/project-rules.md', import.meta.url), 'utf8').trimEnd();
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Installation is in progress or ${lock} remains from a previous failure. Review it before retrying.`);
  }

  const created = new Set();
  try {
    const agents = readProjectFile('AGENTS.md');
    agents.next = updateRules(agents.text, rules);
    const files = [agents];
    if (args.length) {
      const claude = readProjectFile('CLAUDE.md');
      claude.next = updateClaude(claude.text, agents.next);
      files.push(claude);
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
  console.log(args.length ? 'Verified AGENTS.md and CLAUDE.md import' : 'Verified AGENTS.md');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
