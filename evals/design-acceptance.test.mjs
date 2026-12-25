import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./design-acceptance.py', import.meta.url));

test('design/map evaluator rejects every frozen hard-fail control and missing artifacts', () => {
  const result = JSON.parse(execFileSync(process.env.PYTHON || 'python3', [script, '--self-test'], { encoding: 'utf8' }));
  assert.equal(result.mode, 'synthetic controls only');
  assert.equal(result.cases, 15);
  assert.ok(result.negative_criteria_rejected >= 30);
  assert.equal(result.missing_artifact_false_passes, 0);
  assert.equal(result.forbidden_trace_controls_rejected, 14);
  assert.equal(result.absolute_quality_schema_controls, 50);
  assert.equal(result.optional_high_craft_cases, 2);
  assert.equal(result.model_calls, 0);
  assert.equal(result.actual_visual_results_accepted, 0);
});
