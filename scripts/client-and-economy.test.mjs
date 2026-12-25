import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const setup = new URL('../skills/setup-agent-skills/', import.meta.url);
const script = name => fileURLToPath(new URL('scripts/' + name + '.mjs', setup));
const revision = '1234567890abcdef1234567890abcdef12345678';

function tempRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-skills-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    put(rel, content) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      return target;
    },
    run(name, args = [], options = {}) {
      const res = spawnSync(process.execPath, [script(name), ...args], {
        cwd: dir,
        encoding: 'utf8',
        ...options,
      });
      assert.ifError(res.error);
      return res;
    },
  };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'AGENT_SKILLS_CLIENT', 'CODEX_SANDBOX', 'CODEX_CI', 'CODEX_THREAD_ID',
    'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'GEMINI_CLI',
    'ANTIGRAVITY_CLI', 'AGY_ACCOUNT', 'CURSOR_TRACE_ID', 'CURSOR_AGENT',
    'COPILOT_AGENT', 'OPENCODE',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

test('detect-client identifies explicit, env, marker, and generic clients and writes models.json', t => {
  const repo = tempRepo(t);

  const generic = repo.run('detect-client', ['--json'], { env: cleanEnv() });
  assert.equal(generic.status, 0, generic.stderr);
  assert.equal(JSON.parse(generic.stdout).client, 'generic');
  assert.equal(JSON.parse(generic.stdout).confidence, 'low');

  const gemini = repo.run('detect-client', ['--json'], { env: cleanEnv({ GEMINI_CLI: '1' }) });
  assert.equal(gemini.status, 0, gemini.stderr);
  assert.equal(JSON.parse(gemini.stdout).client, 'gemini-cli');
  assert.equal(JSON.parse(gemini.stdout).confidence, 'high');

  repo.put('.cursor/settings.json', '{}');
  const cursor = repo.run('detect-client', ['--json'], { env: cleanEnv() });
  assert.equal(cursor.status, 0, cursor.stderr);
  assert.equal(JSON.parse(cursor.stdout).client, 'cursor');
  assert.equal(JSON.parse(cursor.stdout).confidence, 'medium');

  const defaultClaude = repo.run('detect-client', ['--client', 'claude-code', '--json'], { env: cleanEnv() });
  assert.equal(defaultClaude.status, 0, defaultClaude.stderr);
  assert.match(JSON.parse(defaultClaude.stdout).modelsWarning, /inherit/);

  const written = repo.run('detect-client', [
    '--client', 'claude-code',
    '--models', 'orchestrator=opus,executor=haiku,scout=haiku',
    '--write',
    '--json',
  ], { env: cleanEnv() });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(JSON.parse(written.stdout).modelsWarning, null);
  const clientJson = JSON.parse(readFileSync(join(repo.dir, '.agent', 'client.json'), 'utf8'));
  const modelsJson = JSON.parse(readFileSync(join(repo.dir, '.agent', 'models.json'), 'utf8'));
  assert.equal(clientJson.client, 'claude-code');
  assert.equal(clientJson.confidence, 'explicit');
  assert.deepEqual(modelsJson.tiers, {
    orchestrator: 'opus',
    executor: 'haiku',
    scout: 'haiku',
    reviewer: 'inherit',
  });

  const invalid = repo.run('detect-client', ['--models', 'bad=model'], { env: cleanEnv() });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Unknown tier/);
});

test('install-project-rules supports gemini-cli, cursor, github-copilot, and multi-client runs', t => {
  const repo = tempRepo(t);
  const res = repo.run('install-project-rules', ['--client', 'gemini-cli', '--client', 'cursor', '--client', 'github-copilot']);
  assert.equal(res.status, 0, res.stderr);

  assert.ok(existsSync(join(repo.dir, 'AGENTS.md')));
  assert.equal(readFileSync(join(repo.dir, 'GEMINI.md'), 'utf8'), '@AGENTS.md\n');
  const mdc = readFileSync(join(repo.dir, '.cursor', 'rules', 'agent-skills.mdc'), 'utf8');
  assert.match(mdc, /^---\ndescription: Agent Skills project rules\nalwaysApply: true\n---/);
  assert.match(mdc, /<!-- Inforberi\/agent-skills:start -->/);
  const copilot = readFileSync(join(repo.dir, '.github', 'copilot-instructions.md'), 'utf8');
  assert.match(copilot, /<!-- Inforberi\/agent-skills:start -->/);

  // Idempotent repeat
  const repeat = repo.run('install-project-rules', ['--client', 'gemini-cli', '--client', 'cursor', '--client', 'github-copilot']);
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(readFileSync(join(repo.dir, '.cursor', 'rules', 'agent-skills.mdc'), 'utf8'), mdc);
  assert.equal(readFileSync(join(repo.dir, '.github', 'copilot-instructions.md'), 'utf8'), copilot);
});

test('quiet-run prints one line on pass and bounded tail on failure or timeout', t => {
  const repo = tempRepo(t);
  const noisy = repo.put('noisy.mjs', 'console.log("INNER_STDOUT_NOISE");\n');
  const ok = repo.run('quiet-run', ['--', process.execPath, noisy]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trimEnd().split('\n').length, 1);
  assert.match(ok.stdout, /^ok: /);
  assert.ok(!ok.stdout.includes('INNER_STDOUT_NOISE'));

  const fail = repo.run('quiet-run', ['--tail', '3', '--', process.execPath, '-e', 'for (let i=1;i<=10;i++) console.log("line-"+i); process.exit(4);']);
  assert.equal(fail.status, 4);
  assert.match(fail.stderr, /fail \(4,/);
  assert.ok(!fail.stderr.includes('line-1\n'));
  assert.ok(fail.stderr.includes('line-10'));

  const log = join(repo.dir, 'diagnostic.txt');
  const failure = message => repo.run('quiet-run', ['--log', log, '--', process.execPath, '-e',
    'console.error(process.argv[1]);process.exitCode=7', message]);
  assert.equal(failure('original').status, 7);
  assert.equal(failure('replacement').status, 7);
  assert.equal(readFileSync(log, 'utf8'), 'original');

  const timedOut = repo.run('quiet-run', ['--timeout', '150', '--', process.execPath, '-e', 'setTimeout(() => {}, 5000);']);
  assert.equal(timedOut.status, 124);
  assert.match(timedOut.stderr, /timeout/);
});

test('context-pack extracts ranges, symbols, signatures, related tests, and uses sha cache', t => {
  const repo = tempRepo(t);
  repo.put('src/calc.mjs', [
    'export function helper(x) {',
    '  return x * 2;',
    '}',
    '',
    'export function add(a, b) {',
    '  return a + b;',
    '}',
  ].join('\n'));
  repo.put('src/calc.test.mjs', 'import { add } from "./calc.mjs";\n');
  repo.put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }));

  const sym = repo.run('context-pack', ['--json', 'src/calc.mjs#add']);
  assert.equal(sym.status, 0, sym.stderr);
  const parsed = JSON.parse(sym.stdout);
  assert.equal(parsed.items[0].kind, 'symbol');
  assert.match(parsed.items[0].snippet, /return a \+ b/);
  assert.deepEqual(parsed.relatedTests, ['src/calc.test.mjs']);
  assert.equal(parsed.checkCommand, null);
  assert.equal(parsed.checkSource, 'candidate');
  assert.deepEqual(parsed.checks, [{ cwd: '.', command: 'npm run test' }]);
  assert.equal(parsed.cacheHits, 0);

  const cached = repo.run('context-pack', ['--json', 'src/calc.mjs']);
  assert.equal(cached.status, 0, cached.stderr);
  const summary = JSON.parse(cached.stdout);
  assert.equal(summary.cacheHits, 1);
  assert.equal(summary.items[0].kind, 'summary');
  assert.match(summary.items[0].snippet, /1: export function helper/);

  const card = repo.run('context-pack', ['--card', '--goal', 'Fix add', 'src/calc.mjs:5-7']);
  assert.equal(card.status, 0, card.stderr);
  assert.match(card.stdout, /^GOAL: Fix add/m);
  assert.match(card.stdout, /^FILES: src\/calc\.mjs:5-7/m);
  assert.match(card.stdout, /^CHECK: none$/m);
  assert.match(card.stdout, /^CHECK CANDIDATES \(not authorized\): npm run test$/m);
  assert.ok(!card.stdout.includes('--- CONTEXT'));

  const embedded = repo.run('context-pack', ['--card', '--embed', '--goal', 'Fix add', 'src/calc.mjs:5-7']);
  assert.equal(embedded.status, 0, embedded.stderr);
  assert.match(embedded.stdout, /--- CONTEXT/);
  assert.match(embedded.stdout, /return a \+ b/);

  const traversal = repo.run('context-pack', ['../outside.txt']);
  assert.equal(traversal.status, 1);
});

test('project-hook before-read warns on duplicate unchanged reads and resets on edit or session', t => {
  const repo = tempRepo(t);
  execFileSync('git', ['init', '-q'], { cwd: repo.dir });
  const bigLines = Array.from({ length: 320 }, (_, i) => `const v${i} = ${i};`).join('\n');
  const file = repo.put('big.js', bigLines);

  const readEvent = (extra = {}) => JSON.stringify({
    cwd: repo.dir, session_id: 'known',
    hook_event_name: 'BeforeTool',
    tool_name: 'read_file',
    tool_input: { file_path: file, ...extra },
  });

  const name = 'read-ledger-' + createHash('sha256').update(JSON.stringify(['known',null])).digest('hex').slice(0,24) + '.json';
  const first = repo.run('project-hook', ['before-read'], { input: readEvent() });
  assert.equal(first.status, 0, first.stderr);
  assert.match(JSON.parse(first.stdout).hookSpecificOutput.additionalContext, /320 строк/);

  const record = (extra, content) => repo.run('project-hook', ['after-read'], {
    input: JSON.stringify({ ...JSON.parse(readEvent(extra)), hook_event_name: 'AfterTool', tool_response: { content } }),
  });
  assert.equal(record({}, 'truncated').status, 0);
  assert.equal(existsSync(join(repo.dir, '.agent', name)), false);
  repo.put('.agent/' + name, JSON.stringify({ version: 1,
    files: { 'big.js': { sha256: createHash('sha256').update(bigLines).digest('hex'), ranges: [[1,320]] } },
  }));
  assert.doesNotMatch(repo.run('project-hook', ['before-read'], { input: readEvent() }).stdout, /не менялся/);
  assert.equal(record({}, bigLines).status, 0);
  const second = repo.run('project-hook', ['before-read'], { input: readEvent() });
  assert.equal(second.status, 0, second.stderr);
  assert.match(JSON.parse(second.stdout).hookSpecificOutput.additionalContext, /не менялся с прошлого чтения/);

  // Modify file: next read should not warn about unchanged duplicate
  writeFileSync(file, bigLines + '\nconst extra = 1;\n');
  const afterChange = repo.run('project-hook', ['before-read'], { input: readEvent({ start_line: 300, end_line: 321 }) });
  assert.equal(afterChange.status, 0, afterChange.stderr);
  assert.match(afterChange.stdout, /321-321/);

  // Session start resets read-ledger
  const session = repo.run('project-hook', ['session'], {
    input: JSON.stringify({ cwd: repo.dir, session_id: 'known', hook_event_name: 'SessionStart' }),
  });
  assert.equal(session.status, 0, session.stderr);
  assert.equal(existsSync(join(repo.dir, '.agent', name)), false);

  // Unbound legacy notes are not injected or deleted, even for an apparently matching branch.
  record({ start_line: 1, end_line: 10 }, bigLines.split('\n').slice(0, 10).join('\n'));
  assert.ok(existsSync(join(repo.dir, '.agent', name)));
  repo.put('.agent/task-state.md', 'STATUS: done\nNEXT: private legacy note\n');
  for (const [action,event] of [['pre-compact','PreCompact'], ['post-compact','PostCompact']]) {
    const r = repo.run('project-hook', [action], { input: JSON.stringify({cwd:repo.dir,session_id:'known',hook_event_name:event}) });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /private legacy note/);
    assert.match(r.stdout, /load --task KEY/);
  }
  assert.ok(!existsSync(join(repo.dir, '.agent', name)));
  assert.ok(existsSync(join(repo.dir, '.agent/task-state.md')));

});

test('detect-stack detects django/terraform, caches per scope without untracked churn, and invalidates on dirty source edits', t => {
  const repo = tempRepo(t);
  execFileSync('git', ['init', '-q'], { cwd: repo.dir });
  repo.put('requirements.txt', 'Django==5.1\npytest\n');
  repo.put('infra/main.tf', 'terraform {}\n');
  repo.put('app.go', 'package main\n');
  execFileSync('git', ['add', '-A'], { cwd: repo.dir });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'init'], { cwd: repo.dir });

  const first = repo.run('detect-stack', ['--write', '--json']);
  assert.equal(first.status, 0, first.stderr);
  const parsed = JSON.parse(first.stdout);
  assert.ok(parsed.keys.includes('framework:django'));
  assert.ok(parsed.keys.includes('infra:terraform'));
  assert.ok(existsSync(join(repo.dir, '.agent', 'cache', 'stack-cache.json')));

  // .agent/stack.json must not falsely trigger antigravity client detection
  const clientAfter = repo.run('detect-client', ['--json'], { env: cleanEnv() });
  assert.equal(clientAfter.status, 0, clientAfter.stderr);
  assert.equal(JSON.parse(clientAfter.stdout).client, 'generic');

  // Repeated --write runs keep 1 entry per scope even when .agent/ is untracked
  const second = repo.run('detect-stack', ['--write', '--json']);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout), parsed);
  const cacheObj = JSON.parse(readFileSync(join(repo.dir, '.agent', 'cache', 'stack-cache.json'), 'utf8'));
  assert.equal(Object.keys(cacheObj.entries).length, 1);

  // Two quick dirty edits to a source file must invalidate cache and update concerns
  repo.put('app.go', 'package main\nvar x = 1\n');
  const dirty1 = JSON.parse(repo.run('detect-stack', ['--json']).stdout);
  assert.deepEqual(dirty1.concerns, []);
  repo.put('app.go', 'package main\nfunc f() { go func() {}() }\n');
  const dirty2 = JSON.parse(repo.run('detect-stack', ['--json']).stdout);
  assert.deepEqual(dirty2.concerns, ['concurrency']);
});

test('skill-lock supports query routing, trusted find ranking, multi-client doctor, and approve policy', t => {
  const repo = tempRepo(t);
  assert.equal(repo.run('skill-lock', ['init']).status, 0);

  const route = repo.run('skill-lock', ['route', '--query', 'Сверстай экран по макету из figma и проверь миграцию', '--detail', 'lang:go', 'framework:nextjs', 'framework:sveltekit', 'infra:terraform']);
  assert.equal(route.status, 0, route.stderr);
  const detail = JSON.parse(route.stdout);
  assert.ok(detail.inferredKeys.includes('task:build-from-design'));
  assert.deepEqual(detail.skills, ['build-from-design', 'go-backend', 'nextjs']);
  assert.deepEqual(detail.deferredSkills, ['unslop', 'sveltekit']);
  assert.ok(detail.capWarning);
  assert.ok(detail.uncoveredKeys.includes('infra:terraform'));
  assert.ok(detail.suggestedFinds.some(f => f.key === 'infra:terraform' && f.query === 'terraform hcl'));

  // Find with offline fixture output
  const findOutput = repo.put('find.txt', [
    '\u001b[32msome-other/repo@custom-tf\u001b[0m',
    'hashicorp/terraform-skills@terraform-hcl',
    'vercel-labs/agent-skills@react-perf',
  ].join('\n'));
  const found = repo.run('skill-lock', ['find', 'terraform', '--input', findOutput, '--json']);
  assert.equal(found.status, 0, found.stderr);
  const rows = JSON.parse(found.stdout);
  assert.equal(rows[0].owner, 'hashicorp');
  assert.equal(rows[0].trusted, true);
  assert.equal(rows[1].trusted, true);
  assert.equal(rows.at(-1).trusted, false);

  // Auto-approval blocked by default
  const blockedNoPolicy = repo.run('skill-lock', [
    'approve', '--auto', '--name', 'terraform-hcl',
    '--source', 'https://github.com/hashicorp/terraform-skills',
    '--revision', revision, '--license', 'MIT', '--max-tokens', '500', '--key', 'infra:terraform',
  ]);
  assert.equal(blockedNoPolicy.status, 1);

  repo.put('.agent/discovery-policy.json', JSON.stringify({ autoApproveTrusted: true }));
  const blockedScripts = repo.run('skill-lock', [
    'approve', '--auto', '--has-scripts', '--name', 'terraform-hcl',
    '--source', 'https://github.com/hashicorp/terraform-skills',
    '--revision', revision, '--license', 'MIT', '--max-tokens', '500', '--key', 'infra:terraform',
  ]);
  assert.equal(blockedScripts.status, 1);
  assert.match(blockedScripts.stderr, /scripts or hooks/);

  const unverified = repo.run('skill-lock', ['approve', '--auto', '--name', 'terraform-hcl', '--source', 'https://github.com/hashicorp/terraform-skills', '--revision', revision, '--license', 'MIT', '--max-tokens', '500', '--key', 'infra:terraform']);
  assert.equal(unverified.status, 1);
  const approved = repo.run('skill-lock', [
    'approve', '--name', 'terraform-hcl',
    '--source', 'https://github.com/hashicorp/terraform-skills',
    '--revision', revision, '--license', 'MIT', '--max-tokens', '500', '--key', 'infra:terraform',
  ]);
  assert.equal(approved.status, 0, approved.stderr);

  // Multi-client doctor for gemini-cli
  const skillDir = join(repo.dir, '.agents', 'skills', 'terraform-hcl');
  mkdirSync(skillDir, { recursive: true });
  const content = '# Terraform\n';
  writeFileSync(join(skillDir, 'SKILL.md'), content);
  repo.put('skills-lock.json', JSON.stringify({
    version: 1,
    skills: {
      'terraform-hcl': {
        source: 'hashicorp/terraform-skills',
        ref: revision,
        computedHash: createHash('sha256').update('SKILL.md').update(content).digest('hex'),
      },
    },
  }));
  const doc = repo.run('skill-lock', ['doctor', '--agent', 'gemini-cli', 'terraform-hcl']);
  assert.equal(doc.status, 0, doc.stderr);
  assert.equal(JSON.parse(doc.stdout)[0].status, 'ok');
});

test('skill-lock prioritizes changed-key relevance, separates deferredSkills, respects word boundaries, and keeps unslop adaptive', t => {
  const repo = tempRepo(t);
  assert.equal(repo.run('skill-lock', ['init']).status, 0);

  // --changed-key framework:nextjs should beat positional lang:go and db:postgresql
  const prioritized = JSON.parse(repo.run('skill-lock', [
    'route', '--detail', '--changed-key', 'framework:nextjs', 'lang:go', 'db:postgresql', 'framework:nextjs',
  ]).stdout);
  assert.ok(prioritized.skills.includes('nextjs'));
  assert.equal(prioritized.skills[0], 'nextjs');
  assert.equal(prioritized.deferredSkills.length, 1);
  assert.ok(['go-backend', 'postgresql'].includes(prioritized.deferredSkills[0]));
  assert.equal(prioritized.deferredKeys.length, 1);
  assert.deepEqual(prioritized.uncoveredKeys, []);
  assert.deepEqual(prioritized.suggestedFinds, []);

  // Word-boundary check: "address" must not trigger "adr" -> task:docs
  const addressRoute = JSON.parse(repo.run('skill-lock', ['route', '--detail', '--query', 'Update address field in form']).stdout);
  assert.ok(!addressRoute.inferredKeys.includes('task:docs'));
  const adrRoute = JSON.parse(repo.run('skill-lock', ['route', '--detail', '--query', 'Write ADR for queue retry']).stdout);
  assert.ok(adrRoute.inferredKeys.includes('task:docs'));

  // Adaptive unslop: minor tweak stays off task:mockup, full mockup review enables it
  const minorTweak = JSON.parse(repo.run('skill-lock', ['route', '--detail', '--query', 'визуальная правка отступа кнопки']).stdout);
  assert.ok(!minorTweak.inferredKeys.includes('task:mockup'));
  const mockupReview = JSON.parse(repo.run('skill-lock', ['route', '--detail', '--query', 'проведи ревью макета']).stdout);
  assert.ok(mockupReview.inferredKeys.includes('task:mockup'));
  assert.ok(mockupReview.skills.includes('unslop'));

  // A local build no longer requires approval/installation of an external critique profile.
  const designBuild = JSON.parse(repo.run('skill-lock', ['route', '--detail', 'task:build-from-design', 'concern:ui']).stdout);
  assert.deepEqual(designBuild.skills, ['product-ui', 'build-from-design']);
  assert.deepEqual(designBuild.deferredSkills, ['unslop']);
  assert.match(designBuild.capWarning, /capped to 2/);

  // Bundled code-review routes cleanly for reviewer tasks
  const reviewRoute = JSON.parse(repo.run('skill-lock', ['route', '--detail', '--query', 'проведи код-ревью PR']).stdout);
  assert.ok(reviewRoute.inferredKeys.includes('task:review'));
  assert.deepEqual(reviewRoute.skills, ['code-review']);
  assert.deepEqual(reviewRoute.uncoveredKeys, []);
});

test('read coverage is scoped, merged and reset only for the compacting agent', t => {
  const repo = tempRepo(t);
  const file = repo.put('test.txt', 'a\nb\nc\nd\n');
  function hook(action, agent, start = 1, end = 4, response) {
    const event = { cwd: repo.dir, session_id: 's', agent_id: agent, tool_name: 'Read',
      hook_event_name: { 'after-read': 'PostToolUse', 'before-read': 'PreToolUse', 'pre-compact': 'PreCompact' }[action],
      tool_input: { file_path: file, start_line: start, end_line: end }, tool_response: response };
    const r = repo.run('project-hook', [action], { input: JSON.stringify(event) });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }
  hook('after-read', 'a', 1, 2, {content:'a\nb', is_error:true});
  hook('after-read', 'a', 1, 2, {content:'a\nb', truncated:true});
  assert.equal(hook('before-read','a'), '');
  hook('after-read','a',1,2,{content:'a\nb\n'});
  hook('after-read','a',3,3,{content:'c'});
  assert.match(hook('before-read','a'), /4-4/);
  assert.match(hook('before-read','a',1,3), /не менялся/);
  assert.equal(hook('before-read','b'), '');
  hook('pre-compact','b');
  assert.match(hook('before-read','a',2,3), /не менялся/);
  hook('pre-compact','a');
  assert.equal(hook('before-read','a'), '');
});

test('card omits overlapping lines, flags overloads and never borrows a sibling check', t => {
  const repo = tempRepo(t);
  repo.put('src/Foo.kt', 'class Foo {\n  public suspend fun save() {\n    persist()\n  }\n}\n');
  repo.put('.agent/stack.json', JSON.stringify({ modules: [{ path: 'web', checks: ['npm run test'] }] }));
  const r = repo.run('context-pack', ['--embed','--card','src/Foo.kt:1-3','src/Foo.kt:2-5','src/Foo.kt:1-3']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.match(/persist\(\)/g).length, 1);
  assert.match(r.stdout, /src\/Foo.kt:4-5/);
  assert.doesNotMatch(r.stdout, /npm run test/);
  const summary = repo.run('context-pack', ['--json','src/Foo.kt']);
  assert.ok(JSON.parse(summary.stdout).items[0].symbols.some(s => s.name === 'save'));
  repo.put('src/Foo.kt', 'fun save() {}\nfun save(x: Int) {}');
  const ambiguous = repo.run('context-pack', ['src/Foo.kt#save']);
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /Ambiguous/);
});

test('native manifests and project checks work without stack-specific skills', t => {
  const repo = tempRepo(t);
  for (const [file, text] of Object.entries({
    'app/Package.swift': 'import PackageDescription', 'web/Gemfile': 'gem "rake"',
    'native/CMakeLists.txt': 'project(app)', 'lib/build.zig': 'const std = @import("std");',
    'api/build.sbt': 'name := "api"', 'mobile/pubspec.yaml': 'name: mobile',
  })) repo.put(file, text);
  repo.put('app/Makefile', 'check:\n\tswift test\n');
  const r = repo.run('detect-stack',['--json']);
  assert.equal(r.status,0,r.stderr);
  const stack = JSON.parse(r.stdout);
  for (const key of ['lang:swift','lang:ruby','tool:cmake','lang:zig','lang:scala','lang:dart']) assert.ok(stack.keys.includes(key), key);
  assert.equal(stack.modules.find(m => m.path === 'app').checks[0], 'make check');
});

test('diagnostic keeps first error and final status within tail budget', t => {
  const repo = tempRepo(t);
  const r = repo.run('quiet-run', ['--tail','3','--',process.execPath,'-e',
    'console.log("error: root"); for(let i=0;i<100;i++) console.log(i); process.exitCode=9', 'private-argument']);
  assert.equal(r.status,9);
  assert.match(r.stderr,/error: root/);
  assert.match(r.stderr,/99\n$/);
  assert.doesNotMatch(r.stderr,/private-argument/);
  assert.equal(r.stderr.trim().split('\n').length,4);
});

test('worker model and effort are preferences scoped to the current client, never proof of a launch',t=>{
  const r=tempRepo(t),detect=(id,...flags)=>r.run('detect-client',['--client',id,'--json',...flags],{env:cleanEnv()});
  const read=(id,...flags)=>{const a=detect(id,...flags);assert.equal(a.status,0,a.stderr);return JSON.parse(a.stdout)};
  const claude=read('claude-code','--write','--models','executor=example-claude','--efforts','executor=high');
  assert.deepEqual([claude.delegation.availability,claude.delegation.launch,claude.delegation.observedModel,claude.delegation.observedEffort],
    ['unverified','not_attempted',null,null]);
  assert.equal(claude.delegation.requested.efforts.executor,'high');
  const codex=read('codex','--write');assert.equal(codex.models.executor,'inherit');assert.equal(codex.efforts.executor,null);
  assert.equal(read('claude-code').models.executor,'example-claude','other client settings were not overwritten');
  const generic=read('generic','--write');assert.equal(generic.delegation.availability,'unsupported');
  assert.equal(generic.models.executor,'current');assert.equal(generic.delegation.launch,'not_attempted');
  const invalid=detect('generic','--models','executor=example-claude');assert.equal(invalid.status,1);assert.match(invalid.stderr,/Unsupported/);
});

test('ambiguous environment never activates an arbitrary client model profile',t=>{
  const repo=tempRepo(t);const r=repo.run('detect-client',['--json'],{env:cleanEnv({CLAUDECODE:'1',GEMINI_CLI:'1'})});
  assert.equal(r.status,0,r.stderr);const out=JSON.parse(r.stdout);
  assert.equal(out.client,'generic');assert.equal(out.delegation.availability,'unsupported');
});

test('legacy generic snapshots cannot resurrect model overrides on an unsupported runtime',t=>{
  const r=tempRepo(t);r.put('.agent/models.json',JSON.stringify({version:1,client:'generic',tiers:{executor:'foreign-model'}}));
  const result=r.run('detect-client',['--client','generic','--write','--json'],{env:cleanEnv()});
  assert.equal(result.status,0,result.stderr);const out=JSON.parse(result.stdout);
  assert.equal(out.models.executor,'current');assert.equal(out.delegation.availability,'unsupported');
  assert.equal(JSON.parse(readFileSync(join(r.dir,'.agent','models.json'))).tiers.executor,'current');
});
