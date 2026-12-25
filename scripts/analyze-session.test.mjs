import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeTranscript } from './analyze-session.mjs';

const evalRun = fileURLToPath(new URL('../evals/run.mjs', import.meta.url));
const analyzeCli = fileURLToPath(new URL('./analyze-session.mjs', import.meta.url));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-skills-telemetry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('analyze-session parses Claude Code JSONL and tracks duplicates, unbounded reads, and redundant checks', t => {
  const dir = tempDir(t);
  const log = join(dir, 'claude.jsonl');
  const lines = [
    JSON.stringify({
      type: 'assistant',
      message: {
        usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens:0, output_tokens: 50 },
        content: [
          { type: 'tool_use', id: 'r1', resultLines:1, name: 'Read', input: { file_path: 'skills/go-backend/SKILL.md' } },
          { type: 'tool_use', id: 'r2', name: 'Read', input: { file_path: 'src/app.go' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'r2', content: Array.from({ length: 350 }, (_, i) => `line ${i}`).join('\n') },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        usage: { input_tokens: 200, cache_read_input_tokens: 1000, cache_creation_input_tokens:0, output_tokens: 60 },
        content: [
          { type: 'tool_use', id: 'r3', resultLines:50, name: 'Read', input: { file_path: 'src/app.go', offset: 1, limit: 50 } },
          { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'go test ./...' } },
          { type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'go test ./...' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      agentId: 'executor-1',
      message: {
        usage: { input_tokens: 40, cache_read_input_tokens: 200, cache_creation_input_tokens:0, output_tokens: 20 },
        content: [
          { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'src/app.go' } },
          { type: 'tool_use', id: 'r4', name: 'Read', input: { file_path: 'src/app.go', offset: 1, limit: 50 } },
          { type: 'tool_use', id: 'b3', name: 'Bash', input: { command: 'go test ./...' } },
        ],
      },
    }),
  ];
  writeFileSync(log, lines.join('\n') + '\n');

  const report = analyzeTranscript(log);
  assert.equal(report.format, 'claude');
  assert.equal(report.tokens.input, 2440);
  assert.equal(report.tokens.cached, 2100);
  assert.equal(report.tokens.output, 130);
  assert.equal(report.tokens.toolCalls, 8);
  assert.deepEqual(report.loadedSkills, ['go-backend']);
  assert.equal(report.waste.duplicateReads, 1);
  assert.equal(report.waste.unboundedReads, 1);
  assert.equal(report.waste.redundantChecks, 1);
  assert.ok(report.participants['executor-1']);
});

test('analyze-session parses Codex and Gemini JSONL formats and rejects unknown formats', t => {
  const dir = tempDir(t);

  const codexLog = join(dir, 'codex.jsonl');
  writeFileSync(codexLog, [
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'file_change', path: 'index.js' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 40 } }),
  ].join('\n'));
  const codex = analyzeTranscript(codexLog);
  assert.equal(codex.format, 'codex');
  assert.equal(codex.tokens.input, 500);
  assert.equal(codex.tokens.cached, 300);
  assert.equal(codex.tokens.uncached, 200);
  assert.equal(codex.waste.redundantChecks, 0);

  const geminiLog = join(dir, 'gemini.jsonl');
  writeFileSync(geminiLog, [
    JSON.stringify({ tool: 'read_file', resultLines:1, args: { file_path: 'skills/scout/SKILL.md' }, usageMetadata: { promptTokenCount: 250, cachedContentTokenCount: 100, candidatesTokenCount: 30 } }),
    JSON.stringify({ tool: 'read_file', resultLines:20, args: { file_path: 'README.md', start_line: 1, end_line: 20 } }),
    JSON.stringify({ tool: 'read_file', resultLines:20, args: { file_path: 'README.md', start_line: 1, end_line: 20 } }),
  ].join('\n'));
  const gemini = analyzeTranscript(geminiLog);
  assert.equal(gemini.format, 'gemini');
  assert.equal(gemini.tokens.input, 250);
  assert.equal(gemini.tokens.cached, 100);
  assert.equal(gemini.tokens.uncached, 150);
  assert.deepEqual(gemini.loadedSkills, ['scout']);
  assert.equal(gemini.waste.duplicateReads, 1);

  const badLog = join(dir, 'bad.txt');
  writeFileSync(badLog, 'not json\n');
  assert.throws(() => analyzeTranscript(badLog), /Unsupported session transcript format/);

  const cli = spawnSync(process.execPath, [analyzeCli, '--json', geminiLog], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).format, 'gemini');
});

test('evals/run.mjs --dry-run validates all scenarios end-to-end', () => {
  const res = spawnSync(process.execPath, [evalRun, '--client', 'generic', '--scenario', 'all', '--dry-run'], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr + '\n' + res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.allPassed, true);
  assert.equal(out.results.length, 33);
  assert.equal(out.results.filter(r => r.rejectedWrong).length, 28);
  for (const name of ['research-gap', 'travel-conflict', 'compare-offers', 'health-gap', 'finance-gap', 'onec-metadata', 'python-minimum-api', 'onec-query-semantics', 'health-research-uncertainty', 'professional-report', 'ui-copy-safe-recovery']) {
    assert.equal(out.results.find(r => r.scenario === name)?.rejectedWrong, true, name);
  }
  assert.deepEqual(out.results.find(r => r.scenario === 'module-series').steps.map(s => s.accepted), [true,true,true]);
  assert.ok(out.results.every(r => r.failedBefore && r.rejectedExtra && r.rejectedStaged && r.passedAfter && r.accepted));
});

test('telemetry merges adjacent reads per participant and skips failed reads', t => {
  const log = join(tempDir(t), 'reads.jsonl');
  const read = (participant, offset, limit, is_error = false) => JSON.stringify({
    tool: 'read_file', participant, args: { path: 'api', offset, limit }, resultLines:limit, is_error,
  });
  writeFileSync(log, [read('a',1,5),read('a',6,5),read('a',3,6),read('b',1,10,true),read('b',1,10)].join('\n'));
  assert.equal(analyzeTranscript(log).waste.duplicateReads, 1);
});

test('compaction invalidates duplicate-read estimates and command starts are not completions', t => {
  const log = join(tempDir(t), 'codex.jsonl');
  const read = { type: 'item.completed', item: { tool_name: 'Read', tool_input: { path: 'a' } } };
  const command = { type: 'command_execution', command: 'go test ./...' };
  writeFileSync(log, [read, { type: 'context_compacted' }, read,
    { type: 'item.started', item: command }, { type: 'item.completed', item: command },
  ].map(event => JSON.stringify(event)).join('\n'));
  const report = analyzeTranscript(log);
  assert.equal(report.tokens.toolCalls, 3);
  assert.equal(report.waste.duplicateReads, 0);
  assert.equal(report.waste.redundantChecks, 0);
});

test('reports consecutive failures without exposing identifiers or command data', t => {
  const log = join(tempDir(t), 'secret-file.json');
  const failure = { tool:'shell', participant:'secret-id', args:{command:'check secret-command'}, is_error:true };
  writeFileSync(log,JSON.stringify([failure,failure,{tool:'Read',args:{path:'secret-skill/SKILL.md'}}]));
  const cli = spawnSync(process.execPath,[analyzeCli,'--json',log],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert.doesNotMatch(cli.stdout,/secret/);
  assert.equal(JSON.parse(cli.stdout).observations.failureLoops,1);
});

test('no telemetry is unknown; true zero survives; partial totals stay separate', t => {
  const file=join(tempDir(t),'units.jsonl');
  const run = events => { writeFileSync(file,JSON.stringify(events)); return analyzeTranscript(file); };
  const shell = {type:'item.completed',item:{type:'command_execution',command:'cat x',exit_code:0}};
  const no = run([shell]);
  assert.deepEqual(no.tokens,{input:null,cached:null,uncached:null,output:null,toolCalls:1});
  assert.equal(no.readCoverage.missingExtent,1);
  assert.equal(no.readCoverage.observedResultBytes,null);
  const turn = usage => ({type:'turn.completed',usage});
  const partial=run([turn({input_tokens:10,cached_input_tokens:0,output_tokens:2}),{type:'turn.started'},turn({input_tokens:0,output_tokens:0})]);
  assert.deepEqual(partial.tokens,{input:10,cached:null,uncached:null,output:2,toolCalls:0});
  assert.deepEqual(partial.knownSubtotal,{input:10,cached:0,uncached:10,output:2});
  const interrupted=run([turn({input_tokens:10,cached_input_tokens:0,output_tokens:2}),{type:'turn.started'}]);
  assert.equal(interrupted.tokens.input,null);assert.equal(interrupted.knownSubtotal.input,10);
  const missingChild=run([turn({input_tokens:10,cached_input_tokens:0,output_tokens:2}),{...shell,subagent_id:'another'}]);
  assert.equal(missingChild.tokens.output,null);assert.equal(missingChild.knownSubtotal.output,2);
  const claude=run([{type:'assistant',message:{id:'m',usage:{input_tokens:1,output_tokens:2}}},{type:'assistant',message:{id:'m',usage:{input_tokens:1,output_tokens:3}}}]);
  assert.equal(claude.tokens.input,null);assert.equal(claude.tokens.output,3);
});
test('shell reads measure only returned text and separate partial overlap, compaction, invalidation',t=>{
  const file=join(tempDir(t),'reads.jsonl');
  const cmd=(command,output,extra={})=>({type:'item.completed', item:{type:'command_execution',command,aggregated_output:output,exit_code:0,...extra}});
  writeFileSync(file,JSON.stringify([
    cmd('head -n 3 x','а\nb\nc\n'),cmd("sed -n '3,4p' x",'c\nd\n'),
    {type:'context_compacted'},cmd('head -n 2 x','а\nb\n'),
    cmd('cat x','not measured',{truncated:true}),cmd('cat x',undefined),cmd('cat y','failure',{exit_code:1}),
    cmd('rg api src','opaque'),cmd('head -n 2 x','а\nb\n')
  ]));
  const r=analyzeTranscript(file), c=r.readCoverage;
  assert.equal(c.confirmed,4);assert.equal(c.partialOverlaps,1);assert.equal(c.sameEpochOverlapLines,1);assert.equal(c.priorEpochOverlapLines,2);
  assert.equal(c.contextBoundaries,1);assert.equal(c.truncated,1);assert.equal(c.failed,1);assert.equal(c.missingExtent,1);assert.equal(c.unknownShell,1);
  assert.equal(c.invalidations,1);assert.equal(c.observedResultBytes,Buffer.byteLength('а\nb\nc\nc\nd\nа\nb\nа\nb\n'));
});
