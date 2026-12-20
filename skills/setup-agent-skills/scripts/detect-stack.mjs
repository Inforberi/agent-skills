import { hashFile } from './worktree.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const ignored = /(^|\/)(?:\.[^/]+|node_modules|vendor|dist|build|target|coverage|__pycache__|fixtures|__fixtures__)(\/|$)/;
const kubeManifest = /(?:^|\/)(?:k8s|kube|kubernetes|manifests)\/.*\.ya?ml$/;
const otherCI = /^(?:Jenkinsfile|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|\.travis\.ya?ml|\.circleci\/config\.ya?ml|\.buildkite\/pipeline\.ya?ml)$/;
const source = /\.(?:go|[cm]?[jt]sx?|py|rs|java|kt|swift|rb|c|cc|cpp|h|hpp|zig|scala|lua|dart|cs|php|exs?|sql|css|scss|html|svelte|vue)$/i;
const jsSource = /\.(?:[cm]?[jt]sx?|svelte|vue)$/i;
const ui = /\.(?:[jt]sx|css|scss|html|svelte|vue)$/i;
const data = /(?:\.(?:sql|prisma)$|(?:^|\/)(?:migrations|prisma)\/|(?:^|\/)sqlc\.ya?ml$)/i;
const security = /(?:^|[\W_])(?:auth(?:entication|orization)?|tokens?|sessions?|permissions?|csrf|jwt)(?=$|[\W_])|(?:auth|verify|validate)(?:Token|Session|Permission)/i;
const concurrency = /\b(?:go\s+(?:func\b|\w+(?:\.\w+)*\s*\()|sync\.\w+|errgroup\.|async\b|await\b|(?:std::)?thread::|threading\.)/;
const compose = /^(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml$/;
const categories = {
  framework: ['nextjs', 'sveltekit', 'svelte', 'react', 'react-native', 'nuxt', 'flutter', 'vue', 'fastapi', 'django', 'flask', 'angular', 'nestjs', 'express', 'strapi'],
  db: ['postgresql', 'mysql', 'sqlite', 'mongodb', 'redis'],
  orm: ['prisma', 'drizzle', 'typeorm', 'gorm', 'sqlalchemy'],
  ui: ['tailwind', 'shadcn', 'radix', 'tokens'],
  graphics: ['threejs', 'react-three-fiber', 'canvas', 'webgl'],
  test: ['vitest', 'jest', 'playwright', 'cypress', 'pytest'],
  infra: ['docker', 'kubernetes', 'terraform', 'nginx', 'traefik', 'pm2'],
  ci: ['github-actions', 'gitlab-ci'],
  tool: ['cmake', 'figma', 'openpencil'],
};
const technologyKeys = new Map(Object.entries(categories).flatMap(([category, names]) =>
  names.map(name => [name, category + ':' + name])));
const nodeTechnologies = {
  typescript: 'typescript', next: 'nextjs', '@sveltejs/kit': 'sveltekit', svelte: 'svelte', react: 'react', vue: 'vue', nuxt: 'nuxt', 'react-native': 'react-native',
  '@angular/core': 'angular', '@nestjs/core': 'nestjs', express: 'express', '@strapi/strapi': 'strapi',
  pg: 'postgresql', postgres: 'postgresql', '@neondatabase/serverless': 'postgresql', mysql: 'mysql', mysql2: 'mysql',
  'better-sqlite3': 'sqlite', sqlite3: 'sqlite', mongodb: 'mongodb', mongoose: 'mongodb', redis: 'redis', ioredis: 'redis',
  prisma: 'prisma', '@prisma/client': 'prisma', 'drizzle-orm': 'drizzle', typeorm: 'typeorm',
  tailwindcss: 'tailwind', 'radix-ui': 'radix', three: 'threejs', '@react-three/fiber': 'react-three-fiber',
  canvas: 'canvas', 'skia-canvas': 'canvas', regl: 'webgl', gl: 'webgl',
  vitest: 'vitest', jest: 'jest', '@playwright/test': 'playwright', playwright: 'playwright', cypress: 'cypress', pm2: 'pm2',
};
const languageMarkers = new Map([
  ['Package.swift', 'swift'], ['Gemfile', 'ruby'], ['build.zig', 'zig'], ['build.sbt', 'scala'],
  ['CMakeLists.txt', 'cmake'], ['pubspec.yaml', 'dart'],
]);
const extraMarkers = /(?:^|\/)(?:components\.json|(?:Dockerfile|Containerfile)(?:\.[\w-]+)?|nginx\.conf|traefik\.(?:ya?ml|toml)|ecosystem\.config\.\w+|\.mcp\.json|\.gitlab-ci\.ya?ml)$/;
const checkCommand = /^(?:(?:make|just|task|composer) [\w:-]+|(?:npm|pnpm|yarn|bun) run [\w:-]+|go (?:test|vet) \.\/\.\.\.|cargo (?:check|test|clippy)|(?:uv run |python(?:3)? -m )?pytest|python(?:3)? -m unittest discover|(?:dotnet|mix|swift|sbt|mvn|gradle|dart|flutter) test|zig build test)$/;

function isCheck(command) {
  // Recognize only simple, declared build invocations. Shell/YAML control flow remains opaque.
  if (/^(?:mvn|\.\/mvnw)(?: -(?:B|q|ntp))* (?:test|verify)$/.test(command)
      || /^(?:gradle|\.\/gradlew)(?: --(?:no-daemon|offline))* (?::?[\w:-]+:)?(?:test|check|build)$/.test(command)
      || /^(?:ctest --preset|cmake --build --preset) [\w.-]+$/.test(command)) return true;
  if (!checkCommand.test(command)) return false;
  const target = command.match(/^(?:make|just|task|composer|(?:npm|pnpm|yarn|bun) run) (.+)$/)?.[1];
  return !target || /(?:^|[:-])(?:check|test|typecheck|lint|vet|verify|build|ci)(?:$|[:-])/.test(target);
}

function git(args, cwd = process.cwd()) {
  // Fixed locale: error detection below matches Git's English messages.
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
}

function walk(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !ignored.test(entry.name) || ['.github', '.pytest.ini', '.circleci', '.buildkite', '.travis.yml', '.travis.yaml', '.justfile', '.gitlab-ci.yml', '.gitlab-ci.yaml', '.mcp.json'].includes(entry.name))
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

// Recognize exported Designer / EDT headers, not every file named Configuration.xml.
// Configuration exports can be large: sample only their opening bytes, never resolve XML entities.
const onecName = /(?:^|\/)Configuration\.(?:xml|mdo)$/;
const bslFile = /\.bsl$/i;
const manifestDir = file => /(?:^|\/)Configuration\/Configuration\.mdo$/.test(file)
  ? posix.dirname(posix.dirname(file)) : posix.dirname(file);
function onecManifest(root, file) {
  const path = resolve(root, file);
  let fd;
  try {
    if (!lstatSync(path).isFile()) return false;
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(8192);
    const header = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0))
      .replace(/^\s*(?:<\?xml\s[^?]*\?>\s*)?/, '');
    if (file.endsWith('.mdo')) return /^<mdclass:Configuration\b[^>]*\sxmlns:mdclass=(["'])http:\/\/g5\.1c\.ru\/v8\/dt\/metadata\/mdclass\1(?:\s|\/?>)/.test(header);
    return /^<MetaDataObject\b[^>]*\sxmlns=(["'])http:\/\/v8\.1c\.ru\/8\.3\/MDClasses\1[^>]*>\s*<Configuration(?:\s|>)/.test(header);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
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

function* patchLines(patch) {
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --')) inHunk = false;
    else if (line.startsWith('@@ ') || line.startsWith('@@@ ')) inHunk = true;
    else if (inHunk && (line[0] === '+' || line[0] === '-')) yield line.slice(1);
  }
}

function scanDiff(base, paths, root, inspect) {
  let patch;
  try {
    patch = git([...base, '--unified=0', '--', ...paths.map(file => `:(literal)${file}`)], root);
  } catch (error) {
    if (paths.length < 2 || !['E2BIG', 'ENOBUFS'].includes(error.code)) throw error;
    const middle = Math.floor(paths.length / 2);
    scanDiff(base, paths.slice(0, middle), root, inspect);
    scanDiff(base, paths.slice(middle), root, inspect);
    return;
  }
  inspect(patchLines(patch));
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
  let unresolvedCI = false;
  const manual = [], workspaceChecks = [];
  const version = (pattern) => text.match(pattern)?.[1] ?? null;

  if (marker === 'pubspec.yaml' && /^\s*flutter\s*:/m.test(text)) stacks.flutter = null;
  if (onecName.test(marker)) stacks['1c'] = null; // Only validated configuration headers reach inspect().
  if (marker === 'go.mod') stacks.go = version(/^go\s+(\S+)/m);
  if (languageMarkers.has(marker)) stacks[languageMarkers.get(marker)] = null;
  if (marker === 'Cargo.toml') stacks.rust = version(/^rust-version\s*=\s*"([^"]+)"/m);
  if (marker === 'pyproject.toml') {
    if (/^\s*\[tool\.pytest(?:\.|\])/m.test(text)) stacks.pytest = null;
    stacks.python = version(/^\s*requires-python\s*=\s*["']([^"']+)/m);
    if (/["']fastapi(?=[\s"'\[=<>!~;])|^\s*fastapi\s*=/im.test(text)) stacks.fastapi = null;
    for (const name of ['django', 'flask', 'sqlalchemy', 'pytest', 'redis', 'pymongo']) {
      if (new RegExp(`["']${name}(?=[\\s"'\\[=<>!~;])|^\\s*${name}\\s*=`, 'im').test(text)) stacks[name === 'pymongo' ? 'mongodb' : name] = null;
    }
  }
  if (marker === 'pytest.ini' || marker === '.pytest.ini') { stacks.python = null; stacks.pytest = null; }
  if (marker === 'setup.cfg' || marker === 'tox.ini') {
    stacks.python = null;
    const section = marker === 'setup.cfg' ? /^\s*\[tool:pytest\]\s*$/m : /^\s*\[pytest\]\s*$/m;
    if (section.test(text)) stacks.pytest = null;
  }
  if (/^requirements(?:-[\w-]+)?\.txt$/i.test(marker)) {
    stacks.python ??= null;
    for (const name of ['fastapi', 'django', 'flask', 'sqlalchemy', 'pytest', 'redis', 'pymongo']) {
      if (new RegExp(`^\\s*${name}(?:[\\s\\[=<>!~;]|$)`, 'im').test(text)) stacks[name === 'pymongo' ? 'mongodb' : name] = null;
    }
  }
  if (/\.tf$/i.test(marker)) stacks.terraform = null;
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
    for (const name of ['check', 'test', 'lint', 'typecheck', 'build', 'verify']) {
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
    for (const [index, line] of text.split('\n').entries()) for (const match of line.matchAll(/`([^`]+)`/g)) {
      if (isCheck(match[1])) {
        checks.push(match[1]);
        if (path === '.' && /(?:workspace verification|workspace check|проверка всего (?:workspace|проекта|репозитория)):\s*$/i.test(line.slice(0, match.index)))
          workspaceChecks.push(match[1]);
      }
      else if (/^\S+\s+\S/.test(match[1]) && /(?:^|[ /_.:-])(?:tests?|verify|checks?|lint|build)(?:$|[ /_.:-])/i.test(match[1]))
        manual.push({ file, line: index + 1, command: match[1] });
    }
  }
  if (/^(?:GNUmakefile|[Mm]akefile|\.?[Jj]ustfile|Taskfile\.ya?ml)$/.test(marker)) {
    const runner = marker.startsWith('Taskfile') ? 'task' : /justfile$/i.test(marker) ? 'just' : 'make';
    for (const name of ['check', 'test', 'lint', 'typecheck', 'build', 'verify']) {
      const pattern = runner === 'task' ? `^ +${name}:\\s*(?:$|[#\\[{])` : `^${name}:(?!=)`;
      if (new RegExp(pattern, 'm').test(text)) checks.push(`${runner} ${name}`);
    }
  }
  if (file.startsWith('.github/workflows/')) {
    // Without a YAML interpreter we cannot safely recover cwd, expressions, multi-line or reusable jobs.
    const scoped = /\bworking-directory\s*:/.test(text);
    unresolvedCI = scoped || /^\s*(?:matrix|container|services):/m.test(text) || /^\s*(?:-\s*)?uses:\s*(?!actions\/(?:checkout|setup-[\w-]+|cache)@)\S/m.test(text);
    if (!scoped) for (const line of text.matchAll(/^[ \t]*(?:-[ \t]*)?run:[ \t]*([^\n]+)$/gm)) {
      const command = line[1].trim().replace(/^(["'])(.*)\1$/, '$2');
      if (isCheck(command)) checks.push(command);
      else if (!/^(?:npm ci|pnpm install|yarn install|bun install)(?: --(?:frozen-lockfile|immutable))?$/.test(command)) unresolvedCI = true;
    }
    if (!checks.length) unresolvedCI = true;
  }
  if (/^\.gitlab-ci\.ya?ml$/.test(marker) || otherCI.test(file)) unresolvedCI = true;
  const priority = marker === 'AGENTS.md' ? 0 : marker === 'package.json' ? 2 : file.startsWith('.github/') ? 4 : 1;
  return { stacks, installed, checks, layers, priority, unresolvedCI, manual, workspaceChecks };
}

function writeJsonFile(directory, filename, data) {
  try {
    mkdirSync(directory, { recursive: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (!lstatSync(directory).isDirectory()) throw new Error('.agent must be a regular directory');
  const draft = mkdtempSync(join(directory, '.stack-'));
  const file = join(draft, filename);
  try {
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    renameSync(file, join(directory, filename));
  } finally {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(draft);
  }
}

function writeSnapshot(root, result) {
  writeJsonFile(join(root, '.agent'), 'stack.json', result);
}

function parsePorcelainZ(raw) {
  const tokens = raw.split('\0');
  const dirty = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    const path = token.slice(3);
    if (!path) continue;
    let origPath = null;
    if ((status[0] === 'R' || status[0] === 'C') && i + 1 < tokens.length) {
      origPath = tokens[++i];
    }
    if (path === '.agent' || path === '.agent/' || path.startsWith('.agent/')) continue;
    dirty.push({ status, path, origPath });
  }
  return dirty;
}

function computeFingerprint(root, repository, scopes, files, knownMarker, checkTools, onecManifests) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify({ version: 5, scopes, checkTools: Boolean(checkTools) }));
  if (repository) {
    try {
      hash.update(git(['rev-parse', '--verify', 'HEAD'], root));
    } catch {
      hash.update('no-head');
    }
    const dirty = parsePorcelainZ(git(['status', '--porcelain', '--untracked-files=all', '-z'], root));
    if (dirty.some(entry => ![' ', '?'].includes(entry.status[0]))) {
      hash.update(git(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', '--', '.', ':(exclude).agent'], root));
    }
    for (const entry of dirty) {
      hash.update(JSON.stringify([entry.status, entry.path, entry.origPath]));
      // Marker contents are hashed below. Assets irrelevant to line-level risk scanning need only their names.
      if (!files.has(entry.path) || !source.test(entry.path) || knownMarker(entry.path)) continue;
      if (scopes.length && !scopes.some(scope => inScope(entry.path, scope))) continue;
      try {
        const abs = resolve(root, entry.path);
        if (lstatSync(abs).isFile()) hashFile(hash, abs);
      } catch {
        hash.update('missing\0');
      }
    }
  }
  for (const file of [...files].sort()) {
    hash.update(file + '\0');
    if (onecManifests.has(file)) hash.update('onec-configuration\0'); // Only marker presence affects the snapshot.
    else if (knownMarker(file) || kubeManifest.test(file)) {
      try {
        const abs = resolve(root, file);
        if (lstatSync(abs).isFile()) hashFile(hash, abs);
      } catch {
        hash.update('missing\0');
      }
    }
  }
  return hash.digest('hex');
}

function readStackCache(root, scopeKey, fingerprint) {
  const cachePath = join(root, '.agent', 'cache', 'stack-cache.json');
  if (!existsSync(cachePath)) return null;
  try {
    const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
    const entry = cache?.version === 2 ? cache.entries?.[scopeKey] : null;
    if (entry && entry.fingerprint === fingerprint && entry.result) return entry.result;
  } catch {
    return null;
  }
  return null;
}

function writeStackCache(root, scopeKey, fingerprint, result) {
  const cacheDir = join(root, '.agent', 'cache');
  const cachePath = join(cacheDir, 'stack-cache.json');
  let cache = { version: 2, entries: {} };
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (parsed?.version === 2 && parsed.entries) cache = parsed;
    } catch {
      cache = { version: 2, entries: {} };
    }
  }
  cache.entries[scopeKey] = { fingerprint, result };
  writeJsonFile(cacheDir, 'stack-cache.json', cache);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'checks-only': { type: 'boolean' }, json: { type: 'boolean' }, write: { type: 'boolean' }, 'check-tools': { type: 'boolean' } },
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
  const included = file => otherCI.test(file) || !ignored.test(file) || file.startsWith('.github/workflows/')
    || /(?:^|\/)\.(?:justfile|pytest\.ini|gitlab-ci\.ya?ml|mcp\.json)$/.test(file)
    || scopes.some(scope => /(?:^|\/)(?:fixtures|__fixtures__)(?:\/|$)/.test(scope) && inScope(file, scope));
  const files = new Set([...tracked, ...untracked].filter(included));
  const marker = /(?:^|\/)(?:AGENTS\.md|go\.mod|Cargo\.toml|\.?pytest\.ini|setup\.cfg|tox\.ini|pyproject\.toml|requirements(?:-[\w-]+)?\.txt|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|composer\.json|mix\.exs|package\.json|GNUmakefile|[Mm]akefile|\.?[Jj]ustfile|Taskfile\.ya?ml|schema\.prisma|sqlc\.ya?ml|tailwind\.config\.[\w]+|tokens\.css|(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml)$/;
  const onecManifests = new Set([...files].filter(file => onecName.test(file)
    && (!scopes.length || scopes.some(scope => inScope(file, scope) || inScope(scope, manifestDir(file))))
    && onecManifest(root, file)));
  const isKnownMarker = file => onecManifests.has(file) || otherCI.test(file) || languageMarkers.has(posix.basename(file)) || marker.test(file) || extraMarkers.test(file) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) || /(?:^|\/)[^/]+\.tf$/i.test(file);
  const scopeKey = JSON.stringify({ scopes, checkTools: Boolean(values['check-tools']) });
  const cacheKey = values['checks-only'] ? null : computeFingerprint(root, repository, scopes, files, isKnownMarker, values['check-tools'], onecManifests);
  const cachedResult = cacheKey && readStackCache(root, scopeKey, cacheKey);
  if (cachedResult) {
    if (values.write) writeSnapshot(root, cachedResult);
    if (values.json) console.log(JSON.stringify(cachedResult, null, 2));
    else {
      const summarize = items => items.slice(0, 4).join(', ') + (items.length > 4 ? ` (+${items.length - 4})` : '');
      const checks = cachedResult.modules.filter(module => module.checks.length).map(module => `${JSON.stringify(module.path)}: ${module.checks[0]}`);
      const stackSummary = [...new Set(cachedResult.modules.flatMap(module => Object.keys(module.stacks))), ...cachedResult.layers];
      console.log(`Стек: ${summarize(stackSummary) || 'не определён'}\nКлючи: ${summarize(cachedResult.keys) || '—'}\nПо diff: ${summarize(cachedResult.concerns) || '—'}\nПроверки: ${summarize(checks) || 'не найдены'}\nПодробнее: ${values.write ? '.agent/stack.json' : '--json'}`);
    }
    return;
  }

  const modules = new Map();
  const touches = file => !scopes.length || scopes.some(scope => inScope(file, scope));
  for (const file of [...files].sort()) {
    const known = isKnownMarker(file);
    if (!known && !kubeManifest.test(file)) continue;
    const path = file.startsWith('.github/workflows/') || otherCI.test(file) ? '.' : manifestDir(file);
    if (scopes.length && !scopes.some(scope => inScope(path, scope) || inScope(scope, path))) continue;
    const text = onecManifests.has(file) ? '' : read(root, file);
    if (!text && !onecManifests.has(file) && (!/^(?:\.pytest\.ini|pytest\.ini)$/.test(posix.basename(file)) || !existsSync(join(root, file)))) continue;
    const { stacks, installed, checks, layers, priority, unresolvedCI, manual, workspaceChecks } = inspect(file, path, text, files, name => read(root, name));
    if (!known && !Object.keys(stacks).length) continue;
    const previous = modules.get(path) ?? { path, stacks: {}, checks: [], layers: [], markers: [] };
    Object.assign(previous.stacks, Object.fromEntries(Object.entries(stacks).filter(([name, version]) => version || !(name in previous.stacks))));
    if (Object.keys(installed).length) Object.assign(previous.installed ??= {}, installed);
    previous.checks.push(...checks.map(command => ({ command, priority })));
    previous.layers = [...new Set([...previous.layers, ...layers])];
    if (workspaceChecks.length) (previous.workspaceChecks ??= []).push(...workspaceChecks);
    if (manual.length) (previous.manualChecks ??= []).push(...manual);
    if (unresolvedCI) (previous.unresolvedCI ??= []).push(file);
    previous.markers.push(file);
    modules.set(path, previous);
  }

  const defaults = { flutter: 'flutter test', go: 'go test ./...', rust: 'cargo test', python: 'python -m unittest discover', dotnet: 'dotnet test', elixir: 'mix test', swift: 'swift test' };
  for (const module of modules.values()) {
    if (!module.checks.some(check => check.priority < 3)) {
      const standard = Object.keys(module.stacks).map(stack => stack === 'python' && 'pytest' in module.stacks ? 'pytest' : defaults[stack]).filter(Boolean);
      if (standard.includes('python -m unittest discover') && !module.checks.length) module.inferredPythonRunner = true;
      module.checks.push(...standard.map(command => ({ command, priority: 3 })));
    }
    const declared = module.checks.filter(item => [0, 4].includes(item.priority));
    if (declared.length) module.declaredChecks = [...new Set(declared.map(item => item.command))];
    module.checks = [...new Set(module.checks.sort((a, b) => a.priority - b.priority).map(check => check.command))];
  }
  if (values['checks-only']) {
    console.log(JSON.stringify({ modules: [...modules.values()] }));
    return;
  }
  const concerns = new Set();
  const changedPaths = new Set();
  const changedKeys = new Set();
  const dependencyChanges = [];
  const inspectPath = file => {
    changedPaths.add(file);
    if (bslFile.test(file) || onecManifests.has(file)) changedKeys.add('lang:1c');
    if (ui.test(file)) concerns.add('ui');
    if (data.test(file)) concerns.add('data');
    if (!source.test(file)) return null;
    if (/\.(?:css|scss|html)$/.test(file)) return 'markup';
    if (security.test(file)) concerns.add('security');
    return jsSource.test(file) ? 'js' : 'source';
  };
  const inspectLines = (lines, kind) => {
    for (const line of lines) {
      if (!concerns.has('data') && /\b(?:SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|ALTER TABLE|DELETE FROM)\b/.test(line)) concerns.add('data');
      if (!concerns.has('security') && kind !== 'markup' && security.test(line.replace(/--(?:space|color)-[\w-]+/g, ''))) concerns.add('security');
      if (!concerns.has('concurrency') && concurrency.test(line)) concerns.add('concurrency');
      if (/\bgetContext\s*\(\s*['"]2d['"]/.test(line)) changedKeys.add('graphics:canvas');
      if (/\bgetContext\s*\(\s*['"](?:webgl2?|experimental-webgl)['"]/.test(line)) changedKeys.add('graphics:webgl');
      if (kind !== 'js') continue;
      for (const name of importedPackages(line)) {
        const key = nodeKey(name);
        if (key) changedKeys.add(key);
      }
    }
  };
  if (repository) {
    for (const args of [[], ['--cached']]) {
      const base = ['diff', ...args, '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative',
        '--submodule=short', '--output-indicator-new=+', '--output-indicator-old=-'];
      const pathspec = scopes.includes('.') ? [] : scopes.map(scope => `:(literal)${scope}`);
      const changed = git([...base, '--name-only', '-z', '--', ...pathspec], root).split('\0').filter(Boolean);
      const groups = new Map();
      for (const file of changed) {
        if (!touches(file) || !included(file)) continue;
        const kind = inspectPath(file);
        if (!kind) continue;
        if (!groups.has(kind)) groups.set(kind, []);
        groups.get(kind).push(file);
      }
      for (const [kind, paths] of groups) {
        scanDiff(base, paths, root, lines => inspectLines(lines, kind));
      }
    }
  }
  for (const file of untracked) {
    if (!touches(file) || !included(file)) continue;
    const kind = inspectPath(file);
    if (kind) inspectLines(read(root, file).split('\n'), kind);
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
    if (bslFile.test(file)) stacks.add('1c'); // A loose BSL source identifies its language, not a platform release or a check.
    if (ui.test(file)) layers.add('ui');
    if (data.test(file)) layers.add('data');
  }
  const keys = new Set([...stacks, ...[...layers].filter(layer => technologyKeys.has(layer))]
    .map(stack => technologyKeys.get(stack) ?? 'lang:' + stack));
  if (['ui', 'tokens', 'tailwind'].some(layer => layers.has(layer))) keys.add('concern:ui');
  for (const concern of concerns) changedKeys.add('concern:' + concern);
  for (const key of changedKeys) keys.add(key);
  const moduleList = [...modules.values()];
  const appCount = moduleList.filter(module => Object.keys(module.stacks).some(stack => !/^(?:ci|infra|tool):/.test(technologyKeys.get(stack) ?? ''))).length;
  const result = { modules: moduleList, layers: [...layers].sort(), concerns: [...concerns].sort(), keys: [...keys].sort(),
    context: { scope: scopes, changedPaths: [...changedPaths].sort(), changedKeys: [...changedKeys].sort(), dependencyChanges,
      manifestsChanged: [...changedPaths].some(file => onecManifests.has(file) || languageMarkers.has(posix.basename(file)) || /(?:^|\/)(?:package\.json|go\.mod|Cargo\.toml|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|composer\.json|mix\.exs|[^/]+-lock\.(?:json|yaml)|Cargo\.lock|uv\.lock|yarn\.lock)$/.test(file)),
      architecture: appCount > 1 ? 'multi-module' : moduleList.length ? 'single-module' : 'unknown',
    },
  };
  if (values['check-tools']) {
    const paths = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    result.cli = ['git', 'node', 'go', 'python3', 'cargo', 'docker', 'kubectl', 'codex', 'claude', 'gemini', 'cursor', 'opencode'].filter(name =>
      paths.some(path => {
        const command = join(path, process.platform === 'win32' ? name + '.exe' : name);
        try {
          accessSync(command, constants.X_OK);
          return statSync(command).isFile();
        } catch { return false; }
      }));
  }
  if (values.write) {
    writeSnapshot(root, result);
    writeStackCache(root, scopeKey, cacheKey, result);
  } else if (existsSync(join(root, '.agent', 'cache', 'stack-cache.json'))) {
    writeStackCache(root, scopeKey, cacheKey, result);
  }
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
