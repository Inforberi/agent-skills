import { execFileSync } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const ignored = /(^|\/)(?:\.[^/]+|node_modules|vendor|dist|build|target|coverage|__pycache__|fixtures|__fixtures__)(\/|$)/;
const source = /\.(?:go|[cm]?[jt]sx?|py|rs|java|kt|cs|php|exs?|sql|css|scss|html|svelte|vue)$/i;
const jsSource = /\.(?:[cm]?[jt]sx?|svelte|vue)$/i;
const ui = /\.(?:[jt]sx|css|scss|html|svelte|vue)$/i;
const data = /(?:\.(?:sql|prisma)$|(?:^|\/)(?:migrations|prisma)\/|(?:^|\/)sqlc\.ya?ml$)/i;
const security = /(?:^|[\W_])(?:auth(?:entication|orization)?|tokens?|sessions?|permissions?|csrf|jwt)(?=$|[\W_])|(?:auth|verify|validate)(?:Token|Session|Permission)/i;
const concurrency = /\b(?:go\s+(?:func\b|\w+(?:\.\w+)*\s*\()|sync\.\w+|errgroup\.|async\b|await\b|(?:std::)?thread::|threading\.)/;
const compose = /^(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml$/;
const categories = {
  framework: ['nextjs', 'sveltekit', 'svelte', 'react', 'vue', 'fastapi', 'angular', 'nestjs', 'express', 'strapi'],
  db: ['postgresql', 'mysql', 'sqlite', 'mongodb', 'redis'],
  orm: ['prisma', 'drizzle', 'typeorm', 'gorm', 'sqlalchemy'],
  ui: ['tailwind', 'shadcn', 'radix', 'tokens'],
  graphics: ['threejs', 'react-three-fiber', 'canvas', 'webgl'],
  test: ['vitest', 'jest', 'playwright', 'cypress', 'pytest'],
  infra: ['docker', 'kubernetes', 'nginx', 'traefik', 'pm2'],
  ci: ['github-actions', 'gitlab-ci'],
  tool: ['figma', 'openpencil'],
};
const technologyKeys = new Map(Object.entries(categories).flatMap(([category, names]) =>
  names.map(name => [name, category + ':' + name])));
const nodeTechnologies = {
  typescript: 'typescript', next: 'nextjs', '@sveltejs/kit': 'sveltekit', svelte: 'svelte', react: 'react', vue: 'vue',
  '@angular/core': 'angular', '@nestjs/core': 'nestjs', express: 'express', '@strapi/strapi': 'strapi',
  pg: 'postgresql', postgres: 'postgresql', '@neondatabase/serverless': 'postgresql', mysql: 'mysql', mysql2: 'mysql',
  'better-sqlite3': 'sqlite', sqlite3: 'sqlite', mongodb: 'mongodb', mongoose: 'mongodb', redis: 'redis', ioredis: 'redis',
  prisma: 'prisma', '@prisma/client': 'prisma', 'drizzle-orm': 'drizzle', typeorm: 'typeorm',
  tailwindcss: 'tailwind', 'radix-ui': 'radix', three: 'threejs', '@react-three/fiber': 'react-three-fiber',
  canvas: 'canvas', 'skia-canvas': 'canvas', regl: 'webgl', gl: 'webgl',
  vitest: 'vitest', jest: 'jest', '@playwright/test': 'playwright', playwright: 'playwright', cypress: 'cypress', pm2: 'pm2',
};
const extraMarkers = /(?:^|\/)(?:components\.json|(?:Dockerfile|Containerfile)(?:\.[\w-]+)?|nginx\.conf|traefik\.(?:ya?ml|toml)|ecosystem\.config\.\w+|\.mcp\.json|\.gitlab-ci\.ya?ml)$/;
const checkCommand = /^(?:(?:make|just|task|composer) [\w:-]+|(?:npm|pnpm|yarn|bun) run [\w:-]+|go (?:test|vet) \.\/\.\.\.|cargo (?:check|test|clippy)|(?:uv run |python(?:3)? -m )?pytest|python(?:3)? -m unittest discover|(?:dotnet|mix) test)$/;

function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}

function walk(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !ignored.test(entry.name) || ['.github', '.justfile', '.gitlab-ci.yml', '.gitlab-ci.yaml', '.mcp.json'].includes(entry.name))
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

function dependencyManifest(file, text) {
  if (!text) return {};
  try {
    const manifest = JSON.parse(text);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
    return file.endsWith('composer.json')
      ? { ...manifest.require, ...manifest['require-dev'] }
      : { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
  } catch {
    return null;
  }
}

function nodeKey(specifier) {
  const dependency = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  if (!Object.hasOwn(nodeTechnologies, dependency)) return null;
  const technology = nodeTechnologies[dependency];
  return technologyKeys.get(technology) ?? 'lang:' + technology;
}

function importedPackages(line) {
  const staticImport = line.match(/^\s*(?:import\b(?!\s*\()[^'"]*?|(?:export\s*(?:\*|{)[^'"]*|})\s+from\s+)['"]([^'"]+)['"]/);
  const packages = staticImport ? [staticImport[1]] : [];
  const tokens = /\b(?:import|require)\s*\(\s*(['"])([^'"\\]+)\1\s*\)|(["'`])(?:\\.|(?!\3)[^\\])*\3|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g;
  for (const match of line.matchAll(tokens)) {
    if (match[2]) packages.push(match[2]);
  }
  return packages;
}

function inScope(path, scope) {
  return scope === '.' || path === scope || path.startsWith(scope + '/');
}

function inspect(file, path, text, files, readText) {
  const marker = file.slice(file.lastIndexOf('/') + 1);
  const stacks = {};
  const checks = [];
  const layers = [];
  const installed = {};
  const version = (pattern) => text.match(pattern)?.[1] ?? null;

  if (marker === 'go.mod') stacks.go = version(/^go\s+(\S+)/m);
  if (marker === 'Cargo.toml') stacks.rust = version(/^rust-version\s*=\s*"([^"]+)"/m);
  if (marker === 'pyproject.toml') {
    stacks.python = version(/^\s*requires-python\s*=\s*["']([^"']+)/m);
    if (/["']fastapi(?=[\s"'\[=<>!~;])|^\s*fastapi\s*=/im.test(text)) stacks.fastapi = null;
    for (const name of ['sqlalchemy', 'pytest', 'redis', 'pymongo']) {
      if (new RegExp(`["']${name}(?=[\\s"'\\[=<>!~;])|^\\s*${name}\\s*=`, 'im').test(text)) stacks[name === 'pymongo' ? 'mongodb' : name] = null;
    }
  }
  if (/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(marker)) stacks.jvm = null;
  if (marker.endsWith('.csproj')) stacks.dotnet = version(/<TargetFrameworks?>([^<]+)/);
  if (marker === 'composer.json') stacks.php = packageJson(text).require?.php ?? null;
  if (marker === 'mix.exs') stacks.elixir = version(/\belixir:\s*"([^"]+)"/);
  if (marker === 'package.json') {
    const pkg = packageJson(text);
    const declared = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies };
    stacks[declared.typescript || files.has(posix.join(path, 'tsconfig.json')) ? 'typescript' : 'javascript'] = null;
    for (const [dependency, requested] of Object.entries(declared)) {
      const technology = Object.hasOwn(nodeTechnologies, dependency) ? nodeTechnologies[dependency]
        : dependency.startsWith('@radix-ui/') && /^@radix-ui\/[\w-]+$/.test(dependency) ? 'radix' : null;
      if (!technology || typeof requested !== 'string') continue;
      stacks[technology] ??= requested;
      for (let directory = path; ; directory = posix.dirname(directory)) {
        const actual = packageJson(readText(posix.join(directory, 'node_modules', dependency, 'package.json'))).version;
        if (typeof actual === 'string') {
          installed[technology] ??= actual;
          break;
        }
        if (directory === '.') break;
      }
    }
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
  if (marker === 'go.mod' && /\bgorm\.io\/gorm\s/.test(text)) stacks.gorm = version(/gorm\.io\/gorm\s+(\S+)/);
  if (/^tailwind\.config\./.test(marker)) layers.push('tailwind');
  if (marker === 'tokens.css') layers.push('tokens');
  if (marker === 'components.json' && /shadcn\.com\/schema\.json/.test(text)) layers.push('shadcn');
  if (/^(?:Dockerfile|Containerfile)(?:\.|$)/.test(marker) || compose.test(marker)) stacks.docker = null;
  if (marker === 'nginx.conf') stacks.nginx = null;
  if (/^traefik\.(?:ya?ml|toml)$/.test(marker)) stacks.traefik = null;
  if (/^ecosystem\.config\./.test(marker)) stacks.pm2 = null;
  if (/^\.gitlab-ci\.ya?ml$/.test(marker)) stacks['gitlab-ci'] = null;
  if (file.startsWith('.github/workflows/')) stacks['github-actions'] = null;
  if (/^apiVersion:\s*\S+/m.test(text) && /^kind:\s*\S+/m.test(text) && /\.ya?ml$/.test(marker)) stacks.kubernetes = null;
  if (marker === '.mcp.json') {
    for (const name of Object.keys(packageJson(text).mcpServers ?? {})) {
      if (/figma/i.test(name)) stacks.figma = null;
      if (/open.?pencil/i.test(name)) stacks.openpencil = null;
    }
  }
  if (data.test(file)) layers.push('data');
  if (marker === 'schema.prisma' || /^sqlc\.ya?ml$/.test(marker) || compose.test(marker)) {
    if (/\b(?:postgresql|image:\s*["']?(?:[^\s"']+\/)?postgres)(?=[:\s"'\n]|$)/i.test(text)) stacks.postgresql = null;
    if (/\b(?:mysql|image:\s*["']?(?:[^\s"']+\/)?mysql)(?=[:\s"'\n]|$)/i.test(text)) stacks.mysql = null;
    for (const name of ['mongo', 'redis', 'nginx', 'traefik', 'sqlite']) {
      if (new RegExp(`\\bimage:\\s*["']?(?:[^\\s"']+/)?${name}(?=[:\\s"'\\n]|$)`, 'i').test(text)
          || (marker === 'schema.prisma' && new RegExp(`provider\\s*=\\s*"${name}"`).test(text))) {
        stacks[name === 'mongo' ? 'mongodb' : name] ??= null;
      }
    }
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
  return { stacks, installed, checks, layers, priority };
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
    options: { json: { type: 'boolean' }, write: { type: 'boolean' }, 'check-tools': { type: 'boolean' } },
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
  const included = file => !ignored.test(file) || file.startsWith('.github/workflows/')
    || /(?:^|\/)\.(?:justfile|gitlab-ci\.ya?ml|mcp\.json)$/.test(file)
    || scopes.some(scope => /(?:^|\/)(?:fixtures|__fixtures__)(?:\/|$)/.test(scope) && inScope(file, scope));
  const files = new Set([...tracked, ...untracked].filter(included));
  const marker = /(?:^|\/)(?:AGENTS\.md|go\.mod|Cargo\.toml|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|composer\.json|mix\.exs|package\.json|GNUmakefile|[Mm]akefile|\.?[Jj]ustfile|Taskfile\.ya?ml|schema\.prisma|sqlc\.ya?ml|tailwind\.config\.[\w]+|tokens\.css|(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml)$/;
  const modules = new Map();
  const touches = file => !scopes.length || scopes.some(scope => inScope(file, scope));
  for (const file of [...files].sort()) {
    const known = marker.test(file) || extraMarkers.test(file) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file);
    if (!known && !/(?:^|\/)(?:k8s|kube|kubernetes|manifests)\/.*\.ya?ml$/.test(file)) continue;
    const path = file.startsWith('.github/workflows/') ? '.' : posix.dirname(file);
    if (scopes.length && !scopes.some(scope => inScope(path, scope) || inScope(scope, path))) continue;
    const text = read(root, file);
    if (!text) continue;
    const { stacks, installed, checks, layers, priority } = inspect(file, path, text, files, name => read(root, name));
    if (!known && !Object.keys(stacks).length) continue;
    const previous = modules.get(path) ?? { path, stacks: {}, checks: [], layers: [], markers: [] };
    Object.assign(previous.stacks, Object.fromEntries(Object.entries(stacks).filter(([name, version]) => version || !(name in previous.stacks))));
    if (Object.keys(installed).length) Object.assign(previous.installed ??= {}, installed);
    previous.checks.push(...checks.map(command => ({ command, priority })));
    previous.layers = [...new Set([...previous.layers, ...layers])];
    previous.markers.push(file);
    modules.set(path, previous);
  }

  const concerns = new Set();
  const changedPaths = new Set();
  const changedKeys = new Set();
  const dependencyChanges = [];
  const inspectChange = (file, lines) => {
    if (!touches(file) || !included(file)) return;
    changedPaths.add(file);
    if (ui.test(file)) concerns.add('ui');
    if (data.test(file) || lines.some(line => /\b(?:SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|ALTER TABLE|DELETE FROM)\b/.test(line))) concerns.add('data');
    if (source.test(file) && !/\.(?:css|scss|html)$/.test(file)
        && (security.test(file) || lines.some(line => security.test(line.replace(/--(?:space|color)-[\w-]+/g, ''))))) concerns.add('security');
    if (lines.some(line => concurrency.test(line))) concerns.add('concurrency');
    for (const line of lines) {
      if (/\bgetContext\s*\(\s*['"]2d['"]/.test(line)) changedKeys.add('graphics:canvas');
      if (/\bgetContext\s*\(\s*['"](?:webgl2?|experimental-webgl)['"]/.test(line)) changedKeys.add('graphics:webgl');
      if (!jsSource.test(file)) continue;
      for (const name of importedPackages(line)) {
        const key = nodeKey(name);
        if (key) changedKeys.add(key);
      }
    }
  };
  if (repository) {
    for (const args of [[], ['--cached']]) {
      const base = ['diff', ...args, '--no-renames', '--no-ext-diff', '--no-textconv'];
      const pathspec = scopes.includes('.') ? [] : scopes.map(scope => `:(literal)${scope}`);
      const changed = git([...base, '--name-only', '-z', '--', ...pathspec], root).split('\0').filter(Boolean);
      for (const file of changed) {
        if (!touches(file) || !included(file)) continue;
        const lines = source.test(file)
          ? git([...base, '--unified=0', '--', `:(literal)${file}`], root).split('\n')
            .filter(line => /^[+-](?!\+\+ |-- )/.test(line)).map(line => line.slice(1))
          : [];
        inspectChange(file, lines);
      }
    }
  }
  for (const file of untracked) {
    if (touches(file) && included(file)) inspectChange(file, source.test(file) ? read(root, file).split('\n') : []);
  }
  for (const file of [...changedPaths].sort()) {
    if (!/(?:^|\/)(?:package|composer)\.json$/.test(file)) continue;
    let previous = '';
    if (repository) {
      try {
        previous = git(['show', 'HEAD:' + file], root);
      } catch (error) {
        if (error.status !== 128 || !/(?:invalid object name 'HEAD'|path .* (?:does not exist|exists on disk, but not) in 'HEAD')/i.test(error.stderr ?? '')) throw error;
      }
    }
    const before = dependencyManifest(file, previous);
    const after = dependencyManifest(file, read(root, file));
    if (!before || !after) continue;
    const added = Object.keys(after).filter(name => !Object.hasOwn(before, name)).sort();
    const removed = Object.keys(before).filter(name => !Object.hasOwn(after, name)).sort();
    if (!added.length && !removed.length) continue;
    dependencyChanges.push({ file, added, removed });
    if (file.endsWith('package.json')) {
      for (const name of [...added, ...removed]) {
        const key = nodeKey(name);
        if (key) changedKeys.add(key);
      }
    }
  }

  const stacks = new Set([...modules.values()].flatMap(module => Object.keys(module.stacks)));
  const layers = new Set([...modules.values()].flatMap(module => module.layers));
  for (const file of files) {
    if (!touches(file)) continue;
    if (ui.test(file)) layers.add('ui');
    if (data.test(file)) layers.add('data');
  }
  const keys = new Set([...stacks, ...[...layers].filter(layer => technologyKeys.has(layer))]
    .map(stack => technologyKeys.get(stack) ?? 'lang:' + stack));
  if (['ui', 'tokens', 'tailwind'].some(layer => layers.has(layer))) keys.add('concern:ui');
  for (const concern of concerns) changedKeys.add('concern:' + concern);
  for (const key of changedKeys) keys.add(key);
  const defaults = { go: 'go test ./...', rust: 'cargo test', python: 'python -m unittest discover', dotnet: 'dotnet test', elixir: 'mix test' };
  for (const module of modules.values()) {
    if (!module.checks.some(check => check.priority < 3)) {
      const standard = Object.keys(module.stacks).map(stack => defaults[stack]).filter(Boolean);
      module.checks.push(...standard.map(command => ({ command, priority: 3 })));
    }
    module.checks = [...new Set(module.checks.sort((a, b) => a.priority - b.priority).map(check => check.command))];
  }
  const moduleList = [...modules.values()];
  const appCount = moduleList.filter(module => Object.keys(module.stacks).some(stack => !/^(?:ci|infra|tool):/.test(technologyKeys.get(stack) ?? ''))).length;
  const result = { modules: moduleList, layers: [...layers].sort(), concerns: [...concerns].sort(), keys: [...keys].sort(),
    context: { scope: scopes, changedPaths: [...changedPaths].sort(), changedKeys: [...changedKeys].sort(), dependencyChanges,
      manifestsChanged: [...changedPaths].some(file => /(?:^|\/)(?:package\.json|go\.mod|Cargo\.toml|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|composer\.json|mix\.exs|[^/]+-lock\.(?:json|yaml)|Cargo\.lock|uv\.lock|yarn\.lock)$/.test(file)),
      architecture: appCount > 1 ? 'multi-module' : moduleList.length ? 'single-module' : 'unknown',
    },
  };
  if (values['check-tools']) {
    const paths = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    result.cli = ['git', 'node', 'go', 'python3', 'cargo', 'docker', 'kubectl', 'codex', 'claude'].filter(name =>
      paths.some(path => {
        const command = join(path, process.platform === 'win32' ? name + '.exe' : name);
        try {
          accessSync(command, constants.X_OK);
          return statSync(command).isFile();
        } catch { return false; }
      }));
  }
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
