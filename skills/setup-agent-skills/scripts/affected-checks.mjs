// Recommend narrow checks for uncommitted changes and flag risks for possible full checks.
// Prints candidates, never executes the suggested test commands or grants permission.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contractFile, projectChecks } from './project-checks.mjs';
import { changedPaths, gitRoot, isDocsOnly } from './worktree.mjs';

const run = (cmd, args, cwd, timeout = 60_000) =>
  spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 32 * 1024 * 1024 });

const riskyPath = /(?:^|[/_.-])(?:auth\w*|oauth|session|security|permissions?|acl|rbac|payments?|billing|checkout|invoices?|crypto|secrets?|migrations?|migrate)(?:$|[/_.-])/i;
const riskyFile = /(?:^|\/)(?:agent-checks\.json|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|[^/]+\.(?:csproj|sln|slnx)|CMakeLists\.txt|go\.(?:mod|sum|work)|package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.(?:toml|lock)|pyproject\.toml|poetry\.lock|uv\.lock|requirements[\w-]*\.txt|Dockerfile|docker-compose\.ya?ml|Makefile|justfile)$|^\.github\/workflows\/|\.sql$/i;
const jsFile = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
export const shellQuote = value => /^[\w./@:=+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

function nearest(root, file, markers) {
  let dir = dirname(join(root, file));
  while (true) {
    const marker = markers.find(name => existsSync(join(dir, name)));
    if (marker) return { dir, marker };
    if (dir === root || !dir.startsWith(root)) return null;
    dir = dirname(dir);
  }
}

function readJson(path) {
  try { return lstatSync(path).isFile() ? JSON.parse(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

function jsRunner(root, pkgDir) {
  for (const dir of [pkgDir, root]) {
    if (existsSync(join(dir, 'pnpm-lock.yaml'))) return { pm: 'pnpm', exec: 'pnpm exec' };
    if (existsSync(join(dir, 'yarn.lock'))) return { pm: 'yarn', exec: 'yarn' };
    if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return { pm: 'bun', exec: 'bunx' };
  }
  return { pm: 'npm', exec: 'npx' };
}

// go list may resolve dependencies and use network/cache; planning itself is not I/O-free.
function goTargets(moduleDir, dirs) {
  const list = run('go', ['list', '-f', '{{.ImportPath}}\t{{.Dir}}\t{{join .Imports ","}},{{join .TestImports ","}},{{join .XTestImports ","}}', './...'], moduleDir);
  const rel = dir => dir === moduleDir ? '.' : './' + relative(moduleDir, dir).split(sep).join('/');
  if (list.status !== 0) return { packages: ['./...'], note: 'go list недоступен: кандидат — весь модуль' };
  const rows = list.stdout.trim().split('\n').filter(Boolean).map(line => {
    const [importPath, dir, imports] = line.split('\t');
    return { importPath, dir, imports: new Set(imports.split(',').filter(Boolean)) };
  });
  return dependentGoPackages(rows, dirs, rel);
}

// The graph contains production and test imports within one resolved Go module.
export function dependentGoPackages(rows, dirs, rel) {
  const consumers = new Map(), changed = new Set(dirs);
  for (const row of rows) for (const dependency of row.imports) {
    if (!consumers.has(dependency)) consumers.set(dependency, []);
    consumers.get(dependency).push(row);
  }
  const queue = rows.filter(row => dirs.has(row.dir));
  if (queue.length !== dirs.size) return { packages: ['./...'], note: 'Неполный граф Go: кандидат — весь модуль' };
  for (const row of queue) for (const consumer of consumers.get(row.importPath) ?? []) {
    if (changed.has(consumer.dir)) continue;
    changed.add(consumer.dir);
    if (changed.size - dirs.size > 20) return { packages: ['./...'], note: 'Более 20 зависимых пакетов: кандидат — весь модуль' };
    queue.push(consumer);
  }
  return { packages: [...changed].map(rel).sort() };
}

function pythonOwner(file, modules) {
  let dir = dirname(file);
  while (true) {
    if (Object.hasOwn(modules.get(dir)?.stacks ?? {}, 'python')) return dir;
    if (dir === '.') return null;
    dir = dirname(dir);
  }
}

function pythonTests(root, cwd, files, tracked, modules) {
  const tests = new Set(), wanted = new Set();
  for (const file of files) {
    if (!existsSync(join(root, file))) continue;
    const name = file.split('/').at(-1).slice(0, -3);
    if (/^test_|_test$/.test(name)) { tests.add(file); continue; }
    wanted.add(`test_${name}.py`); wanted.add(`${name}_test.py`);
  }
  // Match once per affected Python module, not once per changed source file.
  if (wanted.size) for (const candidate of tracked) {
    if (wanted.has(candidate.slice(candidate.lastIndexOf('/') + 1)) && pythonOwner(candidate, modules) === cwd
        && existsSync(join(root, candidate))) tests.add(candidate);
  }
  return [...tests].map(file => relative(join(root, cwd), join(root, file)).split(sep).join('/')).sort();
}

function detectedModules(root, result) {
  const detector = fileURLToPath(new URL('./detect-stack.mjs', import.meta.url));
  const scan = run(process.execPath, [detector, '--checks-only'], root);
  if (scan.status !== 0) {
    result.notes.push('Нет данных о модулях. Сверь обязательные проверки с CI.');
    result.incomplete = true;
    return new Map();
  }
  return new Map(JSON.parse(scan.stdout).modules.map(m => [m.path, m]));
}

// Follow declared workspace dependencies without executing project scripts.
function fullChecks(root, paths, result, modules) {
  const selected = new Set();
  for (const file of paths) {
    let dir = dirname(file);
    while (!modules.has(dir) && dir !== '.') dir = dirname(dir);
    if (modules.has(dir)) selected.add(dir);
    while (!modules.get(dir)?.checks.length && dir !== '.') dir = dirname(dir);
    if (modules.get(dir)?.checks.length) selected.add(dir);
    else result.incomplete = true;
  }
  const consumers = new Map();
  const names = new Map();
  for (const [dir, module] of modules) {
    if (!module.markers.some(path => path === 'package.json' || path.endsWith('/package.json'))) continue;
    const pkg = readJson(join(root, dir, 'package.json'));
    if (!pkg) continue;
    if (typeof pkg.name === 'string') names.set(dir, pkg.name);
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies })) {
      if (!consumers.has(name)) consumers.set(name, []);
      consumers.get(name).push(dir);
    }
  }
  // A removed/renamed workspace package no longer advertises its old name in the current tree.
  for (const file of paths.filter(path => /(?:^|\/)package\.json$/.test(path))) {
    const before = run('git', ['show', 'HEAD:' + file], root);
    if (before.status !== 0) {
      // New manifests have no previous name. An unreadable removed one has unknown consumers.
      if (!existsSync(join(root, file))) result.incomplete = true;
      continue;
    }
    try {
      const oldName = JSON.parse(before.stdout).name;
      if (typeof oldName === 'string') for (const dir of consumers.get(oldName) ?? []) selected.add(dir);
    } catch { result.incomplete = true; }
  }
  for (const dir of selected) {
    for (const dependent of consumers.get(names.get(dir)) ?? []) selected.add(dependent);
  }
  const aggregate = modules.get('.')?.workspaceChecks?.length;
  if (paths.some(file => /^(?:pnpm-lock\.yaml|yarn\.lock|package-lock\.json|bun\.lockb?|go\.work|Cargo\.lock|\.github\/workflows\/)/.test(file))) {
    result.notes.push('Общий вход: проверь область влияния по графу проекта и CI.');
    const rootModule = modules.get('.');
    if (!rootModule?.checks.length) result.incomplete = true;
    // A package-local lint is not evidence for consumers of a workspace-wide input.
    // An explicitly declared root aggregate is authoritative; otherwise conservatively check each module.
    if (!aggregate) {
      for (const [dir, mod] of modules) if (mod.checks.length || Object.keys(mod.stacks).length) selected.add(dir);
    }
  }
  // Nearest-directory ownership is not evidence that siblings cannot depend on it.
  // Only the npm workspace graph below has known cross-directory edges; unknown graphs stay partial.
  const scopes = [...modules].filter(([, m]) => m.checks.length || Object.keys(m.stacks).some(s => !['github-actions','gitlab-ci'].includes(s)));
  const npmGraph = scopes.length > 1 && scopes.every(([dir]) => names.has(dir)) && new Set(names.values()).size === names.size;
  if (!aggregate && !npmGraph && scopes.some(([d]) => selected.has(d)) && scopes.some(([d]) => !selected.has(d))) {
    result.incomplete = true;
    result.notes.push('Межмодульные зависимости не подтверждены: сверь потребителей или объяви общий gate.');
  }
  // Do not mistake a passing library command for verification of its consumers.
  // We have no MSBuild evaluator; conditional imports and references cannot be resolved from filenames.
  const dotnet = [...modules].filter(([, m]) => Object.hasOwn(m.stacks, 'dotnet'));
  if (!aggregate && dotnet.length && (dotnet.some(([dir]) => selected.has(dir)) || paths.some(p => /\.(?:csproj|slnx?|props|targets)$/i.test(p)))) {
    for (const [dir] of dotnet) selected.add(dir);
    result.incomplete = true;
    result.notes.push('MSBuild: проверь тестовые проекты и импорты; граф не подтверждён.');
  }
  const rust = [...modules].filter(([, m]) => Object.hasOwn(m.stacks, 'rust'));
  const workspace = [];
  if (!aggregate && rust.length > 1 && (rust.some(([dir]) => selected.has(dir)) || paths.some(p => /(?:^|\/)Cargo\.(?:toml|lock)$/.test(p)))) {
    for (const [dir] of rust) {
      if (dir !== '.' && !paths.some(p => p === dir || p.startsWith(dir + '/'))) continue;
      const manifest = join(root, dir, 'Cargo.toml');
      if (lstatSync(manifest, {throwIfNoEntry:false})?.isFile()
          && /^\s*\[workspace\]\s*(?:#.*)?$/m.test(readFileSync(manifest, 'utf8')))
        workspace.push({cwd:dir, command:'cargo test --workspace'});
    }
    result.incomplete = true;
    result.notes.push('Cargo: сверь состав workspace и внешних потребителей; граф не подтверждён.');
  }
  const full = [];
  for (const [cwd, module] of modules) {
    const commands = new Set(module.declaredChecks ?? []);
    if (selected.has(cwd)) {
      if (!module.checks.length) result.incomplete = true;
      else if (!commands.size) {
        for (const command of module.checks) commands.add(command);
        if (module.inferredPythonRunner) result.incomplete = true;
      }
    } else if (cwd !== '.' && !paths.some(file => file.startsWith(cwd + '/'))) continue;
    for (const command of commands) full.push({ cwd, command });
  }
  if (result.incomplete) result.notes.push('Покрытие неполное: проверь потребителей и команды проекта.');
  // --workspace includes workspace members, even when default-members narrows plain cargo test.
  // Keep selected leaves too: a nested crate can be explicitly excluded from the workspace.
  return [...full.filter(item => item.command !== 'cargo test' || !workspace.some(w => w.cwd === item.cwd)), ...workspace];
}

export function plan(root, paths, { targets = true } = {}) {
  const result = { changed: paths, docsOnly: false, targeted: [], escalate: [], notes: [], full: [] };
  if (!paths.length) {
    result.notes.push('Нет незакоммиченных изменений.');
    return result;
  }
  if (isDocsOnly(paths)) {
    result.docsOnly = true;
    result.notes.push('Только документация: проверь diff и ссылки, сборка не нужна.');
    return result;
  }
  for (const path of paths) {
    if (riskyFile.test(path) || riskyPath.test(path)) result.escalate.push(path);
  }
  const code = paths.filter(path => !isDocsOnly([path]));
  const modules = detectedModules(root, result);
  let spec;
  try { spec = projectChecks(root, code, shellQuote); }
  catch (error) {
    result.incomplete = true;
    result.notes.push(`${contractFile}: некорректная декларация (${error instanceof SyntaxError ? 'invalid JSON' : error.message}).`);
  }
  if (!spec && code.includes(contractFile)) {
    result.incomplete = true;
    result.notes.push(`${contractFile}: изменён или удалён; заново установи область обязательных проверок.`);
  }
  const missing = spec?.uncovered ?? code;
  if (spec && missing.length) {
    result.incomplete = true;
    result.notes.push(`${contractFile}: путь вне объявленных областей: ${missing.slice(0, 3).join(', ')}.`);
  }
  const full = missing.length ? fullChecks(root, missing, result, modules) : [];
  const active = new Set(['.']);
  for (const path of [...code, ...full.map(g => g.cwd), ...(spec?.selected ?? [])]) {
    for (let dir = path; !active.has(dir); dir = dirname(dir)) active.add(dir);
  }
  for (const [dir, mod] of modules) {
    for (const source of mod.unresolvedCI ?? []) {
      result.incomplete = true;
      result.notes.push('Не определены все проверки CI: ' + source);
    }
    if (!active.has(dir)) continue;
    // A project contract supplements, never silently disables, independent CI / AGENTS requirements.
    if (spec) for (const command of mod.declaredChecks ?? []) full.push({cwd:dir, command});
    for (const item of mod.manualChecks ?? []) {
      if (spec?.full.some(g => g.cwd === dir && g.command === item.command)) continue;
      result.incomplete = true;
      result.notes.push(`Проверка требует сверки: ${item.file}:${item.line}.`);
    }
  }
  result.full = [...new Map([...full, ...(spec?.full ?? [])].map(g => [JSON.stringify([g.cwd,g.command]),g])).values()];
  if (!targets) return result;
  const groups = new Map();
  const unknown = [];
  for (const path of code) {
    let kind;
    let markers;
    if (path.endsWith('.go')) [kind, markers] = ['go', ['go.mod']];
    else if (jsFile.test(path)) [kind, markers] = ['js', ['package.json']];
    else if (path.endsWith('.py')) kind = 'py';
    else if (path.endsWith('.rs')) [kind, markers] = ['rs', ['Cargo.toml']];
    const pyDir = kind === 'py' ? pythonOwner(path, modules) : null;
    const owner = kind === 'py' ? pyDir !== null && { dir: join(root, pyDir) } : kind && nearest(root, path, markers);
    if (!owner) { unknown.push(path); continue; }
    const key = kind + '\0' + owner.dir;
    if (!groups.has(key)) groups.set(key, { kind, dir: owner.dir, files: [] });
    groups.get(key).files.push(path);
  }
  const tracked = [...groups.values()].some(group => group.kind === 'py')
    ? run('git', ['ls-files', '-z', '--', '*.py'], root).stdout?.split('\0').filter(Boolean) ?? [] : [];
  for (const { kind, dir, files } of groups.values()) {
    const cwd = relative(root, dir).split(sep).join('/') || '.';
    const local = files.map(file => relative(dir, join(root, file)).split(sep).join('/'));
    if (kind === 'go') {
      const dirs = new Set(files.map(file => dirname(join(root, file))));
      const { packages, note } = goTargets(dir, dirs);
      result.targeted.push({ cwd, command: `go test ${packages.map(shellQuote).join(' ')}` });
      if (note) result.notes.push(`${cwd}: ${note}`);
    } else if (kind === 'js') {
      const pkg = readJson(join(dir, 'package.json')) ?? {};
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const { pm, exec } = jsRunner(root, dir);
      const present = local.filter(file => existsSync(join(dir, file))).map(shellQuote);
      if (deps.vitest && present.length) result.targeted.push({ cwd, command: `${exec} vitest related --run ${present.join(' ')}` });
      else if (deps.jest && present.length) result.targeted.push({ cwd, command: `${exec} jest --findRelatedTests ${present.join(' ')}` });
      else if (pkg.scripts?.test) result.targeted.push({ cwd, command: `${pm} test`, reason: 'нет раннера с выбором связанных тестов' });
      else result.notes.push(`${cwd}: тестовый раннер не найден`);
      if (pkg.scripts?.typecheck && local.some(file => /\.tsx?$|\.vue$|\.svelte$/.test(file))) result.targeted.push({ cwd, command: `${pm} run typecheck` });
    } else if (kind === 'py') {
      const module = modules.get(cwd);
      // Respect the declared launcher/interpreter. Don't propose a tool just because the file ends in .py.
      const runners = (module.declaredChecks ?? module.checks).filter(cmd => /(?:^| )pytest$| -m unittest discover$/.test(cmd));
      const runner = runners.find(cmd => /(?:^| )pytest$/.test(cmd)) ?? (!runners.length && 'pytest' in module.stacks ? 'pytest' : null);
      if (!runner) continue; // Only the project/FULL check is known; no evidence for a narrower invocation.
      const tests = pythonTests(root, cwd, files, tracked, modules);
      result.targeted.push(tests.length
        ? { cwd, command: `${runner} ${tests.map(shellQuote).join(' ')}` }
        : { cwd, command: runner, reason: 'связанные тесты не найдены по имени' });
    } else if (kind === 'rs') {
      const name = /^\s*\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/ms.exec(readFileSync(join(dir, 'Cargo.toml'), 'utf8'))?.[1];
      result.targeted.push({ cwd, command: name && /^[\w-]+$/.test(name) ? `cargo test -p ${name}` : 'cargo test' });
    }
  }
  if (unknown.length) result.notes.push(`Без целевой проверки: ${unknown.slice(0, 8).join(', ')}${unknown.length > 8 ? ' …' : ''}`);
  return result;
}

function main() {
  const { values } = parseArgs({ options: { json: { type: 'boolean' }, cwd: { type: 'string' } } });
  const root = gitRoot(resolve(values.cwd ?? process.cwd()));
  if (!root) throw new Error('Run inside a Git working tree');
  const paths = changedPaths(root);
  if (paths === null) throw new Error('git diff failed');
  const result = plan(root, paths);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const lines = [];
  if (result.targeted.length || result.full.length) lines.push('NOTE Кандидаты; запуск только в разрешённом объёме.');
  for (const item of result.targeted) lines.push(`TARGETED ${item.cwd}: ${item.command}${item.reason ? ` (${item.reason})` : ''}`);
  const gate = result.escalate.length
    ? `по разрешению, риск: ${result.escalate.slice(0, 5).join(', ')}${result.escalate.length > 5 ? ' …' : ''}`
    : 'по риску и правилам проекта';
  if (!result.docsOnly) for (const item of result.full) lines.push(`${result.incomplete ? 'CANDIDATE' : 'FULL'} ${item.cwd}: ${item.command} (${gate})`);
  for (const note of result.notes) lines.push(`NOTE ${note}`);
  console.log(lines.join('\n') || 'NOTE Проверки не определены: используй команды модуля из CI.');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) try {
  main();
} catch (error) {
  console.error('affected-checks: ' + error.message);
  process.exitCode = 1;
}
