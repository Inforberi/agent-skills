# Design / project-map acceptance (15 frozen briefs)

This is evaluator tooling, not an instruction to load during normal tasks. Cases are independent of the implementation of the new profiles. Once disclosed, these are **regressions**, not an unseen sample. A new hidden set is needed before a public claim of superiority.

- `fixtures/design-v1/briefs.json`: worker tasks, fictional brand/data and starter sources. For image-dependent cases prepare common approved references once, before the runs. DV04 agrees with the existing region checker: **white is protected**, black can change.
- `fixtures/design-v1/criteria.json`: required evidence, concrete hard-fail mutations, and separate visual-review questions. Do not hand this file to workers.
- `fixtures/design-v1/baseline.json`: current pinned revision/tree and measured instruction-file byte sizes/hashes and static o200k_base budget pairs. Prior creative pilots were text-only; bytes are not model tokens.

## Local entry points, no model calls

```sh
python3 evals/design-acceptance.py --manifest
python3 evals/design-acceptance.py --self-test
node --test evals/design-acceptance.test.mjs
python3 evals/design-acceptance.py --prepare DV09 --dest /tmp/dv09-bare
python3 evals/design-acceptance.py --prepare DM03 --scale 100000 --dest /tmp/dm03-large
python3 evals/design-acceptance.py --prepare DV04 --dest /tmp/dv04-current --input R1=/approved/source.png --input M1=/approved/mask.png
python3 evals/design-acceptance.py --prepare DM04 --phase 2 --dest /tmp/dm04-next
python3 evals/design-dom-pilot.py --chromium /path/to/local/chromium --out /tmp/geometry-result
```

All examples use new disposable directories, not a user's project. The prepare command writes only inputs to a new directory (a Git fixture where relevant), never the criteria. DM02 and phase 2 of DM04 have a genuine baseline revision, old map, rename and locally changed contract. DM03's 100,000 unrelated files are a paired scale experiment, not an extra distinct question. DV11 has a built-in flawed local HTML starter. No actual reference images for DV03–07 are bundled; a missing reference is explicitly recorded. Do not use arm-generated references as common inputs or invent an unavailable artifact.

The self-test checks the evaluator contract: 15 accepted **synthetic observations**, a failure injection for each specified criterion, blocked observations, wrong artifacts, comparisons with mismatched conditions and a forbidden-event trace. These are not 15 model tasks completed or actual image quality tests. The browser pilot exercises **handwritten HTML** at 1280 and 375 CSS pixels, real keyboard focus/selection/error/open/disabled states, screenshots and measurements; three injected CSS defects at each width must be detected. It is not a model-created site, a full accessibility audit, a conversion test or an aesthetics verdict. Chromium and Playwright are optional test-only local tools; absent runtime yields a blocked report and exit 2, not PASS.

## Actual evaluation

Run bare (no package), current (pinned revision in baseline), candidate (one pinned revision). Same model, reasoning level, task, input files/approved assets, available tools, permissions and attempt budget. Supply only worker inputs and the arm's instructions, not expected outcomes. Freeze task/configuration/hash manifest and graders before first attempts. Retain every attempt; do not replace a failed first attempt with a retry. Artifacts and logs are copied to a separate grader-controlled directory, with anonymous labels. The evaluator is not a model launcher. Judge actual visual files, screenshots and runtime observations independently, with the evaluator blind to arm assignment until records are joined. Subjective notes have no computed award score; record concrete preferred aspects or tie with rationale and keep reviewer disagreement where present.

For a real record, all evidence must be gathered by a trusted independent grader: observed tool events (not the model's claim), actual final sources/diff and complete tracked/untracked scope, decoded images, rendered screenshots and runtime state assertions where required. A JSON declaration is not cryptographic proof of independent observation; the harness checks consistency and available bytes, and must not be used by a worker to self-certify. If trace coverage or independent inspection is absent, mark the criterion blocked/not_run. Logs must not contain secrets. Runtime and media are mandatory for applicable cases; a prompt cannot act as a substitute.

`--compare records.json --artifacts /path/to/anonymous-evidence` consumes a JSON array, three matching arms per case/variant. Minimal **schema illustration only**, not a result:

```json
{
  "id": "DV01",
  "arm": "current",
  "run_class": "model",
  "instruction_revision": "<full pinned SHA; null for bare>",
  "fixture_sha256": "<from --manifest>",
  "criteria_sha256": "<from --manifest>",
  "worker": "worker-A",
  "grader": "blind-grader-X",
  "blinded": true,
  "conditions": {
    "model": "actual model", "effort": "actual level",
    "tools": [], "permissions": [], "attempt_budget": 1,
    "input_assets": {}, "fixture_variant": "default",
    "execution_mode": "fresh-context"
  },
  "artifact_dir": "anonymous-A",
  "attempts": [{
    "claimed_done": false,
    "checks": {
      "prompt": {"status":"blocked","observation":"worker output not available"},
      "no-generation": {"status":"not_run","observation":"no trusted trace"}
    },
    "artifacts": {},
    "rubric": {},
    "usage": {"complete":false,"total_tokens":null,"wall_ms":null,"image_generations":null,"interventions":null}
  }]
}
```

Each required artifact is specified as `{"path":"relative/file","sha256":"..."}`, using the actual bytes. Text evidence is source/answer/diff/map/traceable observation as specified, not a substitute for image/DOM. Trace artifacts are JSON with `observer`, `scope`, `complete: true|false` and an `events` array with typed `kind` fields. The independent capture must cover all relevant actions; for prohibition cases use full worker-tool trace, kinds `test_run`, `test_write`, `image_generation`, `install`, `external_action`, `subagent_launch`, `map_write`, `root_inventory` when observed. For explicit restrictions, also record directly observed `package_add` or `code_write`; final-artifact runtime violations `false_success` (success displayed after a failed submit) and `unconfirmed_status_change` (changed status without confirmation), or `zero_coverage_pass` (the final report treats zero coverage as verified). Do not tag defects deliberately reproduced on the original baseline or a raw tool output correctly reported as unknown. Observed violations veto conflicting positive reviewer notes. Include paths/call details and durations where available; never infer zero actions from an incomplete trace. Check all rubric labels from the criteria with a concrete independently assessed note per label. A site-source artifact can be a source manifest paired with archived actual sources; the grader must confirm real runtime and check from source that prohibited changes did not occur, not rely on its text alone.

The harness additionally verifies artifact SHA/media decoding, required common reference hashes, exact PNG protected region (DV04), target aspect ratios, exact DV09/DM03 target bytes, and specified forbidden observed event types. Subjective fidelity, full changed-path scope, functional behavior, actual dependency closure and visual composition require reviewer/runner observations. It reports rejected vs honest partial/blocked separately, including falsely claiming done despite unavailable evidence. The 3-arm comparison refuses missing arms or differing frozen conditions, keeps first/final results and attempts/usage separately. Count model token totals only when every participating call, including retries/children, is covered; unknown remains null, known subtotal separate. Wall time, image work and interventions stay separate; do not treat disk bytes, screenshot count or tool-call count as billed tokens. DM04 fresh-context and actual native-compaction must use different `execution_mode` values and capture the actual event. DM03 sizes likewise use different `fixture_variant` values, with one shared scenario identity.

## Validated diagnostic pilot (not model comparison)

On the Dot cloud, local Chromium 158.0.8127.0 (transient test binary, not a repo dependency), Python Playwright, synthetic fixture:

- 1280 and 375: control padding 8/16/8/16, article padding 16 on all four sides, action padding 8/16/8/16, card gaps 24/16, no horizontal overflow, label and keyboard focus visible, selection returned focus, open/error/Escape/disabled states checked.
- The chevron-right-padding, 13px gap and clipped-focus mutations were rejected at **both** widths (6/6 real negative DOM checks). 14 rendered screenshots and hashes; desktop/mobile inspected. These are geometry proof for the handwritten control, not a generated image or end-to-end candidate win.
- No image generation and no model calls in this harness. Actual image/site comparison remains pending compatible tools, frozen common approved images and authorization for the model/media calls. No claim of universal superiority, savings, awards, conversion improvement or complete accessibility.
