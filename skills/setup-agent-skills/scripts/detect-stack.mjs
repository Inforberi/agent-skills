import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const ignored = /(^|\/)(?:\.[^/]+|node_modules|vendor|dist|build|target|coverage|__pycache__)(\/|$)/;
const source = /\.(?:go|[cm]?[jt]sx?|py|rs|java|kt|cs|php|exs?|sql|css|scss|html|svelte|vue)$/i;
const ui = /\.(?:[jt]sx|css|scss|html|svelte|vue)$/i;
const data = /(?:\.(?:sql|prisma)$|(?:^|\/)(?:migrations|prisma)\/|(?:^|\/)sqlc\.ya?ml$)/i;
const security = /(?:^|[\W_])(?:auth(?:entication|orization)?|tokens?|sessions?|permissions?|csrf|jwt)(?=$|[\W_])|(?:auth|verify|validate)(?:Token|Session|Permission)/i;
const concurrency = /\b(?:go\s+(?:func\b|\w+(?:\.\w+)*\s*\()|sync\.\w+|errgroup\.|async\b|await\b|(?:std::)?thread::|threading\.)/;
const compose = /^(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml$/;
const databases = new Set(['postgresql', 'mysql']);
const frameworks = new Set(['nextjs', 'sveltekit', 'svelte', 'react', 'vue', 'fastapi']);
const checkCommand = /^(?:(?:make|just|task|composer) [\w:-]+|(?:npm|pnpm|yarn|bun) run [\w:-]+|go (?:test|vet) \.\/\.\.\.|cargo (?:check|test|clippy)|(?:uv run |python(?:3)? -m )?pytest|python(?:3)? -m unittest discover|(?:dotnet|mix) test)$/;

function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}

function walk(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !ignored.test(entry.name) || ['.github', '.justfile'].includes(entry.name))
    .flatMap(entry => {
      const path = prefix + entry.name;
      if (entry.isDirectory()) return walk(join(directory, entry.name), path + '/');
      return entry.isFile() ? [path] : [];
    });
}

function read(root, path) {
  try {
    const file = resolve(root, path);
    return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : '';
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function packageJson(contents) {
  try {
    return JSON.parse(contents) ?? {};
  } catch {
    return {};
  }
}

function inScope(path, scope) {
  return scope === '.' || path === scope || path.startsWith(scope + '/');
}

function inspect(file, path, text, files) {
  const marker = file.slice(file.lastIndexOf('/') + 1);
  const stacks = {};
  const checks = [];
  const layers = [];
  const version = (pattern) => text.match(pattern)?.[1] ?? null;

  if (marker === 'go.mod') stacks.go = version(/^go\s+(\S+)/m);
  if (marker === 'Cargo.toml') stacks.rust = version(/^rust-version\s*=\s*"([^"]+)"/m);
  if (marker === 'pyproject.toml') {
    stacks.python = version(/^\s*requires-python\s*=\s*["']([^"']+)/m);
    if (/["']fastapi(?=[\s"'\[=<>!~;])|^\s*fastapi\s*=/im.test(text)) stacks.fastapi = null;
  }
  if (/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(marker)) stacks.jvm = null;
  if (marker.endsWith('.csproj')) stacks.dotnet = version(/<TargetFrameworks?>([^<]+)/);
  if (marker === 'composer.json') stacks.php = packageJson(text).require?.php ?? null;
  if (marker === 'mix.exs') stacks.elixir = version(/\belixir:\s*"([^"]+)"/);
  if (marker === 'package.json') {
    const pkg = packageJson(text);
    const declared = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies };
    stacks[declared.typescript || files.has(posix.join(path, 'tsconfig.json')) ? 'typescript' : 'javascript'] = pkg.engines?.node ?? null;
    for (const [dependency, framework] of [['next', 'nextjs'], ['@sveltejs/kit', 'sveltekit'], ['svelte', 'svelte'], ['react', 'react'], ['vue', 'vue']]) {
      if (typeof declared[dependency] === 'string') stacks[framework] = declared[dependency];
    }
    if (declared.pg || declared.postgres || declared['@neondatabase/serverless']) stacks.postgresql = null;
    if (declared.mysql || declared.mysql2) stacks.mysql = null;
    if (declared.tailwindcss) layers.push('tailwind');
    let manager = typeof pkg.packageManager === 'string' ? pkg.packageManager.match(/^(npm|pnpm|yarn|bun)@/)?.[1] : undefined;
    for (let directory = path; !manager; directory = posix.dirname(directory)) {
      manager = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']]
        .find(([lock]) => files.has(posix.join(directory, lock)))?.[1];
      if (directory === '.') break;
    }
    for (const name of ['check', 'test', 'lint', 'typecheck', 'build']) {
      if (typeof pkg.scripts?.[name] === 'string') checks.push(`${manager ?? 'npm'} run ${name}`);
    }
  }
  if (marker === 'go.mod' && /github\.com\/(?:jackc\/pgx|lib\/pq)(?:\/|\s)/.test(text)) stacks.postgresql = null;
  if (/^tailwind\.config\./.test(marker)) layers.push('tailwind');
  if (marker === 'tokens.css') layers.push('tokens');
  if (data.test(file)) layers.push('data');
  if (marker === 'schema.prisma' || /^sqlc\.ya?ml$/.test(marker) || compose.test(marker)) {
    if (/\b(?:postgresql|image:\s*["']?(?:[^\s"']+\/)?postgres)(?=[:\s"'\n]|$)/i.test(text)) stacks.postgresql = null;
    if (/\b(?:mysql|image:\s*["']?(?:[^\s"']+\/)?mysql)(?=[:\s"'\n]|$)/i.test(text)) stacks.mysql = null;
  }
  if (marker === 'AGENTS.md') {
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      if (checkCommand.test(match[1])) checks.push(match[1]);
    }
  }
  if (/^(?:GNUmakefile|[Mm]akefile|\.?[Jj]ustfile|Taskfile\.ya?ml)$/.test(marker)) {
    const runner = marker.startsWith('Taskfile') ? 'task' : /justfile$/i.test(marker) ? 'just' : 'make';
    for (const name of ['check', 'test', 'lint', 'typecheck', 'build']) {
      const pattern = runner === 'task' ? `^ +${name}:\\s*(?:$|[#\\[{])` : `^${name}:(?!=)`;
      if (new RegExp(pattern, 'm').test(text)) checks.push(`${runner} ${name}`);
    }
  }
  if (file.startsWith('.github/workflows/') && !/\bworking-directory\s*:/.test(text)) {
    for (const line of text.matchAll(/^[ \t]*(?:-[ \t]*)?run:[ \t]*([^\n]+)$/gm)) {
      const command = line[1].trim().replace(/^(["'])(.*)\1$/, '$2');
      if (checkCommand.test(command)) checks.push(command);
    }
  }
  const priority = marker === 'AGENTS.md' ? 0 : marker === 'package.json' ? 2 : file.startsWith('.github/') ? 4 : 1;
  return { stacks, checks, layers, priority };
}

function writeSnapshot(root, result) {
  const directory = join(root, '.agent');
  try {
    mkdirSync(directory);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (!lstatSync(directory).isDirectory()) throw new Error('.agent must be a regular directory');
  const draft = mkdtempSync(join(directory, '.stack-'));
  const file = join(draft, 'stack.json');
  try {
    writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
    renameSync(file, join(directory, 'stack.json'));
  } finally {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(draft);
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, write: { type: 'boolean' } },
  });
  let root = process.cwd();
  let repository = false;
  try {
    root = git(['rev-parse', '--show-toplevel']).replace(/\r?\n$/, '');
    repository = true;
  } catch (error) {
    if (error.code !== 'ENOENT' && !/not a git repository/i.test(error.stderr ?? '')) throw error;
  }
  const scopes = positionals.map(path => relative(root, resolve(path)).split(sep).join('/') || '.');
  if (scopes.some(path => path === '..' || path.startsWith('../') || /^[A-Za-z]:/.test(path))) throw new Error('Scope must be inside the project');

  const untracked = repository ? git(['ls-files', '-z', '--others', '--exclude-standard'], root).split('\0').filter(Boolean) : [];
  const tracked = repository ? git(['ls-files', '-z', '--cached'], root).split('\0').filter(Boolean) : walk(root);
  const files = new Set([...tracked, ...untracked].filter(file => !ignored.test(file) || file.startsWith('.github/workflows/') || /(?:^|\/)\.justfile$/.test(file)));
  const marker = /(?:^|\/)(?:AGENTS\.md|go\.mod|Cargo\.toml|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|composer\.json|mix\.exs|package\.json|GNUmakefile|[Mm]akefile|\.?[Jj]ustfile|Taskfile\.ya?ml|schema\.prisma|sqlc\.ya?ml|tailwind\.config\.[\w]+|tokens\.css|(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml)$/;
  const modules = new Map();
  const touches = file => !scopes.length || scopes.some(scope => inScope(file, scope));
  for (const file of [...files].sort()) {
    if (!marker.test(file) && !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) continue;
    const path = file.startsWith('.github/workflows/') ? '.' : posix.dirname(file);
    if (scopes.length && !scopes.some(scope => inScope(path, scope) || inScope(scope, path))) continue;
    const text = read(root, file);
    if (!text) continue;
    const { stacks, checks, layers, priority } = inspect(file, path, text, files);
    const previous = modules.get(path) ?? { path, stacks: {}, checks: [], layers: [], markers: [] };
    Object.assign(previous.stacks, Object.fromEntries(Object.entries(stacks).filter(([name, version]) => version || !(name in previous.stacks))));
    previous.checks.push(...checks.map(command => ({ command, priority })));
    previous.layers = [...new Set([...previous.layers, ...layers])];
    previous.markers.push(file);
    modules.set(path, previous);
  }

  const concerns = new Set();
  const inspectChange = (file, lines) => {
    if (!touches(file) || ignored.test(file)) return;
    if (ui.test(file)) concerns.add('ui');
    if (data.test(file) || lines.some(line => /\b(?:SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|ALTER TABLE|DELETE FROM)\b/.test(line))) concerns.add('data');
    if (source.test(file) && !/\.(?:css|scss|html)$/.test(file)
        && (security.test(file) || lines.some(line => security.test(line.replace(/--(?:space|color)-[\w-]+/g, ''))))) concerns.add('security');
    if (lines.some(line => concurrency.test(line))) concerns.add('concurrency');
  };
  if (repository) {
    for (const args of [[], ['--cached']]) {
      const base = ['diff', ...args, '--no-renames', '--no-ext-diff', '--no-textconv'];
      const changed = git([...base, '--name-only', '-z', '--'], root).split('\0').filter(Boolean);
      for (const file of changed) {
        if (!touches(file) || ignored.test(file)) continue;
        const lines = source.test(file)
          ? git([...base, '--unified=0', '--', `:(literal)${file}`], root).split('\n')
            .filter(line => /^[+-](?!\+\+ |-- )/.test(line)).map(line => line.slice(1))
          : [];
        inspectChange(file, lines);
      }
    }
  }
  for (const file of untracked) {
    if (touches(file) && !ignored.test(file)) inspectChange(file, source.test(file) ? read(root, file).split('\n') : []);
  }

  const stacks = new Set([...modules.values()].flatMap(module => Object.keys(module.stacks)));
  const layers = new Set([...modules.values()].flatMap(module => module.layers));
  for (const file of files) {
    if (!touches(file)) continue;
    if (ui.test(file)) layers.add('ui');
    if (data.test(file)) layers.add('data');
  }
  const keys = new Set([...stacks].map(stack => (databases.has(stack) ? 'db:' : frameworks.has(stack) ? 'framework:' : 'lang:') + stack));
  if (['ui', 'tokens', 'tailwind'].some(layer => layers.has(layer))) keys.add('concern:ui');
  for (const concern of concerns) keys.add('concern:' + concern);
  const defaults = { go: 'go test ./...', rust: 'cargo test', python: 'python -m unittest discover', dotnet: 'dotnet test', elixir: 'mix test' };
  for (const module of modules.values()) {
    if (!module.checks.some(check => check.priority < 3)) {
      const standard = Object.keys(module.stacks).map(stack => defaults[stack]).filter(Boolean);
      module.checks.push(...standard.map(command => ({ command, priority: 3 })));
    }
    module.checks = [...new Set(module.checks.sort((a, b) => a.priority - b.priority).map(check => check.command))];
  }
  const result = { modules: [...modules.values()], layers: [...layers].sort(), concerns: [...concerns].sort(), keys: [...keys].sort() };
  if (values.write) writeSnapshot(root, result);
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else {
    const summarize = items => items.slice(0, 4).join(', ') + (items.length > 4 ? ` (+${items.length - 4})` : '');
    const checks = result.modules.filter(module => module.checks.length).map(module => {
      return `${JSON.stringify(module.path)}: ${module.checks[0]}`;
    });
    console.log(`Стек: ${summarize([...stacks, ...layers]) || 'не определён'}\nКлючи: ${summarize(result.keys) || '—'}\nПо diff: ${summarize(result.concerns) || '—'}\nПроверки: ${summarize(checks) || 'не найдены'}\nПодробнее: ${values.write ? '.agent/stack.json' : '--json'}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`detect-stack: ${error.message}`);
  process.exitCode = 1;
}
