import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const detector = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/detect-stack.mjs', import.meta.url));
const checkUI = fileURLToPath(new URL('../skills/product-ui/scripts/check-ui.mjs', import.meta.url));
const template = readFileSync(new URL('../skills/product-ui/templates/design.md', import.meta.url), 'utf8');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-skills-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    put(file, content) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
    git(...args) {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    },
    run(script, ...args) {
      const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
      assert.ifError(result.error);
      return result;
    },
  };
}

function stack(project, ...args) {
  const result = project.run(detector, '--json', ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('detects monorepo modules and scoped commands without executing them', t => {
  const project = fixture(t);
  project.git('init');
  project.put('pnpm-lock.yaml', 'lockfileVersion: "9.0"\n');
  project.put('apps/web app/package.json', JSON.stringify({
    dependencies: { next: '15.4.0', react: '^19.0', tailwindcss: '^4.0' },
    devDependencies: { typescript: '^5.0' },
    scripts: { check: 'touch RUN_UNEXPECTED', build: 'next build' },
  }));
  project.put('apps/web app/tokens.css', ':root { --radius: 8px; }\n');
  project.put('api/go.mod', 'module example.invalid/api\n\ngo 1.24.0\nrequire github.com/jackc/pgx/v5 v5.0.0\n');
  project.put('api/Makefile', 'check:\n\ttouch RUN_UNEXPECTED\n');
  project.put('.gitignore', 'ignored/\n');
  project.put('ignored/package.json', '{"dependencies":{"vue":"*"}}');
  project.put('.github/workflows/release.yml', 'jobs:\n  test:\n    defaults:\n      run:\n        working-directory: api\n    steps:\n      - run: make test\n');

  const all = stack(project);
  assert.deepEqual(all.keys, ['ci:github-actions', 'concern:ui', 'db:postgresql', 'framework:nextjs',
    'framework:react', 'lang:go', 'lang:typescript', 'ui:tailwind', 'ui:tokens']);
  assert.equal(all.context.architecture, 'multi-module');
  assert.deepEqual(all.modules.map(module => module.path), ['.', 'api', 'apps/web app']);
  assert.deepEqual(all.modules[0].checks, []);
  assert.equal(all.modules[1].stacks.go, '1.24.0');
  assert.deepEqual(all.modules[1].checks, ['make check']);
  assert.equal(all.modules[2].stacks.nextjs, '15.4.0');
  assert.deepEqual(all.modules[2].layers, ['tailwind', 'tokens']);
  assert.deepEqual(all.modules[2].checks, ['pnpm run check', 'pnpm run build']);

  const selected = stack(project, '--write', 'apps/web app');
  assert.deepEqual(selected.keys, ['ci:github-actions', 'concern:ui', 'framework:nextjs', 'framework:react',
    'lang:typescript', 'ui:tailwind', 'ui:tokens']);
  assert.deepEqual(JSON.parse(readFileSync(join(project.root, '.agent/stack.json'), 'utf8')), selected);
  assert.ok(!existsSync(join(project.root, 'RUN_UNEXPECTED')));
  assert.equal(project.run(detector, 'apps/web app').stdout.trimEnd().split('\n').length, 5);
});

test('detects staged, unstaged and untracked changes in the requested scope', t => {
  const project = fixture(t);
  project.git('init');
  project.put('api/main.go', 'package api\n');
  project.put('api/session.go', 'package api\n');
  project.put('web/app.tsx', '<div />\n');
  project.git('add', '.');
  project.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  const clean = stack(project);
  assert.deepEqual(clean.concerns, []);
  assert.deepEqual(clean.keys, ['concern:ui']);

  project.put('api/main.go', 'package api\nfunc work() { go func() {}() }\n');
  project.git('add', 'api/main.go');
  rmSync(join(project.root, 'api/session.go'));
  project.put('api/migrations/change.sql', 'SELECT 1;\n');
  project.put('web/app.tsx', '<main />\n');
  assert.deepEqual(stack(project, 'api').concerns, ['concurrency', 'data', 'security']);
  assert.deepEqual(stack(project, 'web').concerns, ['ui']);
});

test('a clean library with HTML documentation is not a UI change; actual UI evidence still routes', t => {
  const project = fixture(t);
  project.git('init');
  project.put('include/format.hpp', 'struct format {};\n');
  project.put('docs/index.html', '<title>Format reference</title>\n');
  project.git('add', '.');
  project.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false','commit','-qm','seed');
  const router = fileURLToPath(new URL('../skills/setup-agent-skills/scripts/skill-lock.mjs', import.meta.url));
  const route = (q, ...args) => {
    const r = project.run(router,'route','--task',q,'--intent','code', ...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const clean = stack(project);
  assert.ok(clean.keys.includes('concern:ui'));
  assert.deepEqual(clean.context.changedKeys, []);
  assert.deepEqual(route('Fix C++ serialization of a local class using macros', ...clean.keys), []);
  assert.deepEqual(route('Fix the CSS button alignment', ...clean.keys), ['product-ui']);
  assert.deepEqual(route('Edit docs/index.html', ...clean.keys), ['product-ui']);
  project.put('docs/index.html', '<title>Updated</title>\n');
  const diff = stack(project, 'docs/index.html');
  assert.ok(diff.context.changedKeys.includes('concern:ui'));
  assert.deepEqual(route('Apply the requested modification', ...diff.context.changedKeys.flatMap(k => ['--changed-key',k])), ['product-ui']);
});

test('scans mixed staged and unstaged batches without confusing paths and source types', t => {
  const project = fixture(t);
  project.git('init');
  const files = ['app/a.js', 'app/b [literal].js', 'app/main.go', 'app/view.css', 'outside/worker.js'];
  for (const file of files) project.put(file, 'original\n');
  project.git('add', '.');
  project.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  project.put(files[0], 'export const page = () => import("next");\n');
  project.put(files[1], 'const Scene = require("three");\n');
  project.git('add', '--', files[0], files[1]);
  project.put(files[2], 'func check() { go func() {}() }\n');
  project.put(files[3], '/* permissions */\n');
  project.put(files[4], 'const pg = require("pg");\n');
  const result = stack(project, 'app');
  assert.deepEqual(result.context.changedPaths, [files[0], files[1], files[2], files[3]]);
  assert.deepEqual(result.context.changedKeys, ['concern:concurrency', 'concern:ui', 'framework:nextjs', 'graphics:threejs']);
});

test('detects language versions in folders without Git and writes no snapshot by default', t => {
  const project = fixture(t);
  project.put('worker/pyproject.toml', '[project]\nrequires-python = ">=3.12"\n');
  project.put('native/Cargo.toml', '[package]\nrust-version = "1.85"\n');
  project.put('db/compose.yaml', 'services:\n  db:\n    image: postgres:17\n');
  project.put('db/Taskfile.yml', 'version: "3"\ntasks:\n  check:\n    cmds: [echo checking]\n');
  const result = stack(project);
  assert.deepEqual(result.keys, ['db:postgresql', 'infra:docker', 'lang:python', 'lang:rust']);
  assert.equal(result.modules[0].stacks.postgresql, null);
  assert.deepEqual(result.modules[0].checks, ['task check']);
  assert.equal(result.modules[1].stacks.rust, '1.85');
  assert.equal(result.modules[2].stacks.python, '>=3.12');
  const python = stack(project, 'worker');
  assert.deepEqual(python.modules.map(module => module.stacks), [{ python: '>=3.12' }]);
  assert.deepEqual(python.keys, ['lang:python']);
  assert.ok(!existsSync(join(project.root, '.agent')));
});

test('check-ui accepts token styles, design scales, and sourced claims', t => {
  const project = fixture(t);
  project.git('init');
  project.put('design.md', template.replace('"claims": {}', '"claims": {"99,9%":"https://example.invalid/report"}'));
  project.put('tokens.css', ':root { --accent: oklch(0.55 0.18 250); --radius-m: 8px; --font-size: 16px; --font-body: Inter, sans-serif; }\n');
  project.put('page.css', '.row { color: var(--accent); margin: -4px 8px; padding: 8px; border-radius: var(--radius-m); font-family: var(--font-body), sans-serif; background: url(illustration.svg#abc); }\n');
  project.put('page.tsx', '<div className="sm:gap-4 text-base bg-brand-500 [&>svg]:p-2 rounded-[var(--radius-m)]" style={{ fontSize: 16, padding: dynamic }}><p>Доступность 99,9%</p></div>\n');
  project.put('node_modules/local/bad.css', '.a { color: #fff; }\n');

  const result = project.run(checkUI);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('check-ui reports violations in styles and rendered markup with file locations', t => {
  const project = fixture(t);
  project.put('design.md', template);
  project.put('other.css', '.row {\n  color: #aabbcc;\n  font-family: "Papyrus";\n  gap: 7px;\n  font-size: 19px;\n  border-radius: 12px 8px;\n  background: linear-gradient(red, blue);\n  backdrop-filter: blur(2px);\n  @apply rounded-3xl;\n}\n');
  project.put('bad.tsx', '<div className="text-transparent bg-clip-text hover:shadow-2xl bg-[#aabbcc] text-2xl gap-5" style={{ fontSize: 19 }}>\n<p>{"🚀 Lorem John Doe, 10x"}</p><small> 99,9% </small>\n</div>\n');
  project.put('section.svelte', '<div style="padding: 7px">Text</div>\n<style>div { color: rgb(0,0,0) }</style>\n');
  project.put('ignored.css', '.x { color: #fff; }\n');

  const result = project.run(checkUI, '--', 'other.css', 'bad.tsx', 'section.svelte');
  assert.equal(result.status, 1, result.stderr);
  for (const [file, messages] of Object.entries({
    'other.css': ['2: use a color token', '3: font family', '4: spacing', '5: font size', '6: radius', '7: gradient', '8: gradient', '9: decorative utility'],
    'bad.tsx': ['1: transparent clipped text', '1: arbitrary utility value', '1: font size utility', '1: spacing utility', '1: font size is outside', '2: emoji', '2: placeholder copy', '2: record the source for 10x', '2: record the source for 99,9%'],
    'section.svelte': ['1: spacing', '2: use a color token'],
  })) {
    for (const message of messages) assert.ok(result.stderr.includes(file + ':' + message), result.stderr);
  }
  assert.ok(!result.stderr.includes('ignored.css'), result.stderr);
});

test('check-ui rejects a missing or invalid contract', t => {
  const project = fixture(t);
  assert.equal(project.run(checkUI).status, 1);
  project.put('design.md', template.replace('"radius": "8px"', '"radius": ["8px","12px"]'));
  const invalid = project.run(checkUI);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /define fonts, spacing, fontSizes and one radius/);
});

test('check-ui inspects static classes in helpers, cva variants and templates', t => {
  const project = fixture(t);
  project.put('design.md', template);
  project.put('good.tsx', [
    '// cn("shadow-2xl") is a note',
    'const note = "Mentioning cn(\'shadow-2xl\') in plain source"; // cn("bg-gradient-to-r")',
    'const variants = cva("gap-4", { variants: { intent: { main: "bg-accent", quiet: "text-base" } } });',
    'const card = clsx("p-2", enabled && "bg-brand-500");',
    '<div className={`text-base ${enabled ? "gap-4" : "gap-2"}`} />',
  ].join('\n'));
  const good = project.run(checkUI, 'good.tsx');
  assert.equal(good.status, 0, good.stderr);
  project.put('bad.ts', [
    'const hero = cn("text-transparent", "bg-clip-text", nested());',
    'const classes = clsx("p-2", active && "backdrop-blur-lg");',
    'const variants = cva("p-4", { variants: { tone: { bright: "bg-[#f0f]" } } });',
    'const card = cn(`text-base ${active ? "shadow-2xl" : "gap-4"}`);',
  ].join('\n'));
  const bad = project.run(checkUI, 'bad.ts');
  assert.equal(bad.status, 1, bad.stderr);
  for (const [line, reason] of [[1, 'transparent clipped text'], [2, 'backdrop-blur-lg'], [3, 'arbitrary utility'], [4, 'shadow-2xl']]) {
    assert.ok(bad.stderr.includes(`bad.ts:${line}:`) && bad.stderr.includes(reason), bad.stderr);
  }
});

test('detects an added graphics dependency, separates installed versions, and excludes fixtures', t => {
  const project = fixture(t);
  project.git('init');
  project.put('.gitignore', 'node_modules/\n');
  project.put('package.json', '{"dependencies":{"next":"^15.0.0","pg":"8","@prisma/client":"6"}}');
  project.put('node_modules/next/package.json', '{"version":"15.4.0"}');
  project.put('src/scene.js', 'export function scene() {}\n');
  project.put('fixtures/foreign/go.mod', 'module example.invalid/fixture\n\ngo 1.24\n');
  project.put('k8s/service.yaml', 'apiVersion: v1\nkind: Service\n');
  project.put('.mcp.json', '{"mcpServers":{"figma":{}}}');
  project.put('components.json', '{"$schema":"https://ui.shadcn.com/schema.json"}');
  project.git('add', '.');
  project.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  const initial = stack(project);
  assert.ok(!initial.keys.includes('lang:go'));
  assert.deepEqual(initial.context.changedKeys, []);
  assert.equal(initial.modules[0].stacks.nextjs, '^15.0.0');
  assert.equal(initial.modules[0].installed.nextjs, '15.4.0');
  for (const key of ['orm:prisma', 'infra:kubernetes', 'tool:figma', 'ui:shadcn']) {
    assert.ok(initial.keys.includes(key), initial.keys.join(', '));
  }
  project.put('package.json', '{"dependencies":{"next":"^15.0.0","pg":"8","@prisma/client":"6","three":"^0.177"}}');
  project.put('src/scene.js', 'import { Scene } from "three";\nexport const scene = new Scene();\n');
  const update = stack(project);
  assert.equal(update.context.manifestsChanged, true);
  assert.deepEqual(update.context.changedKeys, ['graphics:threejs']);
  assert.deepEqual(stack(project, 'src').context.changedPaths, ['src/scene.js']);
});

test('check-ui allows a documented effect without disabling unrelated checks', t => {
  const project = fixture(t);
  project.put('design.md', template.replace('"claims": {}',
    '"claims": {}, "allowedEffects": [{"file":"hero.css","effect":"gradient","reason":"Approved reference"}]'));
  project.put('hero.css', '.hero { background: linear-gradient(var(--start), var(--end)); }\n');
  project.put('panel.css', '.panel { background: linear-gradient(var(--start), var(--end)); }\n');
  assert.equal(project.run(checkUI, 'hero.css').status, 0);
  assert.match(project.run(checkUI, 'panel.css').stderr, /panel.css:1: gradient/);
  project.put('hero.css', '.hero { background: linear-gradient(#fff, var(--end)); }\n');
  assert.match(project.run(checkUI, 'hero.css').stderr, /use a color token/);
});

test('reports literal dynamic imports and net dependency changes in the selected module', t => {
  const project = fixture(t);
  project.git('init');
  project.put('app/package.json', '{"dependencies":{"removed-package":"1","kept-package":"1"}}');
  project.put('app/features.js', 'export const original = true;\n');
  project.put('app/composer.json', '{"require":{"vendor/old":"^1"}}');
  project.put('neighbor/package.json', '{"dependencies":{"old":"1"}}');
  project.git('add', '.');
  project.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  project.put('app/package.json', '{"dependencies":{"kept-package":"2"},"optionalDependencies":{"added-package":"1"}}');
  project.git('add', 'app/package.json');
  project.put('app/features.js', [
    'const preview = () => import("three/addons");',
    'const adapter = wrap(require("@prisma/client"));',
    'const note = "import(\'express\')"; // require("next")',
  ].join('\n'));
  rmSync(join(project.root, 'app/composer.json'));
  project.put('app/tools/package.json', '{"devDependencies":{"vitest":"4"}}');
  project.put('neighbor/package.json', '{"dependencies":{"vite":"1"}}');

  const { context } = stack(project, 'app');
  assert.deepEqual(context.changedKeys, ['graphics:threejs', 'orm:prisma', 'test:vitest']);
  assert.deepEqual(context.dependencyChanges, [
    { file: 'app/composer.json', added: [], removed: ['vendor/old'] },
    { file: 'app/package.json', added: ['added-package'], removed: ['removed-package'] },
    { file: 'app/tools/package.json', added: ['vitest'], removed: [] },
  ]);
});
