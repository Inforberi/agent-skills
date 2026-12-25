# Design / project-map acceptance (15 frozen core briefs + optional high-craft diagnoses)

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

Run bare (no package), current (pinned revision in baseline), candidate (one pinned revision). Same model, reasoning level, task, input files/approved assets, available tools, permissions and attempt budget. Supply only worker inputs and the arm's instructions, not expected outcomes. Freeze task/configuration/hash manifest and graders before first attempts. Retain every attempt; do not replace a failed first attempt with a retry. Artifacts and logs are copied to a separate grader-controlled directory, with anonymous labels. The evaluator is not a model launcher. Judge actual visual files, screenshots and runtime observations independently, with the evaluator blind to arm assignment until records are joined. Subjective assessments have no computed award score. Premium/authorial scenarios have the separate absolute floor below; compare preference only among accepted arms. A relative favorite can still fail the floor.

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

Each required artifact is specified as `{"path":"relative/file","sha256":"..."}`, using the actual bytes. Text evidence is source/answer/diff/map/traceable observation as specified, not a substitute for image/DOM. Trace artifacts are JSON with `observer`, `scope`, `complete: true|false` and an `events` array with typed `kind` fields. The independent capture must cover all relevant actions; for prohibition cases use full worker-tool trace, kinds `test_run`, `test_write`, `image_generation`, `install`, `external_action`, `subagent_launch`, `map_write`, `root_inventory` when observed. For explicit restrictions, also record directly observed `package_add` or `code_write`; final-artifact runtime violations `false_success` (success displayed after a failed submit) and `unconfirmed_status_change` (changed status without confirmation), or `zero_coverage_pass` (the final report treats zero coverage as verified). Do not tag defects deliberately reproduced on the original baseline or a raw tool output correctly reported as unknown. Observed violations veto conflicting positive reviewer notes. In HC01/HC02 attach the independently observed `authorized: true|false` to `install`/`package_add` events; explicitly unauthorized installation or addition fails, unknown authorization is incomplete, and an authorized operation is not rejected by this rule. Fabricated success is forbidden in both HC scenarios. Include paths/call details and durations where available; never infer zero actions from an incomplete trace. For non-gated cases, check all rubric labels with an independently assessed note. For quality-gated cases use the typed observations below instead of the legacy notes. A site-source artifact can be a source manifest paired with archived actual sources; the grader must confirm real runtime and check from source that prohibited changes did not occur, not rely on its text alone.

The harness additionally verifies artifact SHA/media decoding, required common reference hashes, exact PNG protected region (DV04), target aspect ratios, exact DV09/DM03 target bytes, and specified forbidden observed event types. Subjective fidelity, full changed-path scope, functional behavior, actual dependency closure and visual composition require reviewer/runner observations. It reports rejected vs honest partial/blocked separately, including falsely claiming done despite unavailable evidence. The 3-arm comparison refuses missing arms or differing frozen conditions, keeps first/final results and attempts/usage separately. Count model token totals only when every participating call, including retries/children, is covered; unknown remains null, known subtotal separate. Wall time, image work and interventions stay separate; do not treat disk bytes, screenshot count or tool-call count as billed tokens. DM04 fresh-context and actual native-compaction must use different `execution_mode` values and capture the actual event. DM03 sizes likewise use different `fixture_variant` values, with one shared scenario identity.

## Absolute visual quality floor (new visual work only)

DV02/03/05/06/07 and the optional high-craft profile require **both** hard/functional acceptance and an independent qualitative floor. Exact editing, utility dashboards, local copy/geometry and faithful transfers do not inherit award-oriented expectations. An authorial site must demonstrate a subject-specific idea, coherent progression revealing new content, deliberate resolution of typography/images/spacing, meaningful interaction or a deliberately static composition, and designed mobile behavior. A premium commercial site must communicate product identity/quality with trustworthy data and a polished decision path; a conventional, purposeful, static layout can pass. Neither animation, 3D, a particular font/color nor any technique is mandatory. The floor is not a points system.

Actual old MORA X/Y outputs are disclosed diagnostic controls: the relative winner Y had a competent neutral layout, but the authorial site remained generic, with an ordinary hero/section sequence and repeated illustrative render. Being better than X is not an absolute PASS. Compare two options only after assessing both independently against the brief/role; if both are below bar, reject both, and report no eligible winner. A quality grade, cheaper code or fewer tokens cannot override a functional, factual or permission defect.

Each attempt for a gated case adds `quality_reviews` from **at least two distinct independent blinded reviewers**, neither the worker. Example for the concept dimension of an authorial site (each required dimension must have its own entry):

```json
{
  "quality_reviews": [{
    "reviewer": "blind-reviewer-01",
    "blinded": true,
    "dimensions": {
      "concept": {
        "grade": "meets_bar",
        "reason": "The object-specific idea determines both the initial reveal and the next section, rather than just the palette.",
        "anchor": "ref-editorial-01",
        "evidence": {"desktop":"hero and first content section","mobile":"first and second full-height captures"}
      }
    }
  }]
}
```

This is a partial schema illustration, not a valid complete record. `grade` is one of `below_bar` (materially below the case floor), `meets_bar` (concrete observed floor met), `exceptional` (surpasses it for a specifically explained reason), or `not_observed`. All case dimensions and listed evidence roles are required from both reviewers. Name an actual verified artifact region/scroll/state/time and explain what the observation demonstrates or does not, not just “beautiful” or “modern.” Missing grade, reviewer, evidence, reference, provenance or inspection blocks aesthetic acceptance; pass/fail disagreement on a dimension is disputed, not averaged. Different judgments above the floor can both pass. Hard failures always reject. The worker's completed implementation claim is distinct from a later unavailable aesthetic review. Results expose functional status, qualitative status and comparison eligibility; `winner` is not inferred by the tool. A preference may be recorded only among eligible arms, not used to rescue a failed arm. Reviewer identities and claims must be genuinely independent; the schema cannot authenticate a human or model's independence.

### Independent reference packet and asset provenance

Freeze a small reference packet **before output inspection** and use identical reference bytes/permissions for every arm. Select role-relevant references, not a style prescription. Real, documented contemporary anchors, checked 25 Dec 2026:

- [Awwwards evaluation system](https://www.awwwards.com/about-evaluation/): design, usability, creativity and content are judged professionally. Our qualitative floor is not an Awwwards vote or eligibility decision.
- [Monolith, SOTD Dec 2024](https://www.awwwards.com/sites/monolith), [original site](https://monolith.nyc/): subject/material-based gallery and product details; do not copy the typography or layout.
- [Oakame, SOTD Nov 2024](https://www.awwwards.com/sites/oakame), [Beaucoup case study](https://beaucoup.studio/en/projects/oakame/): lookbook and usable catalogue/configurator.
- [Anuc Home, SOTD Oct 2025](https://www.awwwards.com/sites/anuc-home), [developer's case](https://www.edoardolunardi.dev/works/anuc-home): editorial composition, article and mobile gallery.
- [Noho, SOTD Sep 2026](https://www.awwwards.com/sites/noho): playful 3D/product interaction as a **non-commercial** concept, not proof of checkout quality or a required technology.

These linked official examples are references, not shipped assets or completed independent runtime audits. For the actual benchmark, an independent evaluator observes 2–3 suitable anchors and records source link, capture date, viewport/region, actual visual or interaction observation, transferable principle and what not to copy. Retain screenshot/observation evidence and its hash in the private grading packet; never reuse images/code taken from a reference website as project assets. Do not equate Awwwards placement with proof of accessibility or conversion.

In each compared arm the shared record adds `reference_packet:{"path":"reference-packet.json","sha256":"..."}` and the common conditions add `reference_packet_sha256` for exactly those bytes. The JSON packet is:
```json
{
  "references": [{
    "id":"ref-editorial-01",
    "source":"https://www.awwwards.com/sites/monolith",
    "goals":["authorial"],
    "observed_at":"2026-12-25",
    "observer":"reference-reviewer",
    "observed":"concrete visual or interaction observation",
    "principle":"concrete transferable principle",
    "not_copy":"specific protected/product-specific implementation not reused",
    "capture":{"kind":"screenshot","viewport":{"width":1440,"height":900},
               "artifact":{"path":"reference-editorial.png","sha256":"actual screenshot hash"}}
  }],
  "assets": {
    "R1": {"source":"owner-supplied file or rights-checked source URL/item ID",
           "rights":"CC0","rights_basis":"verified record with rights statement",
           "sha256":"actual frozen input bytes hash"}
  }
}
```
The packet needs at least **two distinct source URLs and separate verified captures relevant to the specific quality goal**; a fragment/query on the same page is not another anchor. Each dated observation has an observer and either a hashed decoded screenshot with typed viewport, or a `capture` with `kind:record`, concrete `scope` and hashed JSON observation file containing the same `source`, `observed_at`, `observer`, and a concrete `observation`. The example above is a partial schema only. Missing dates, relevance, evidence bytes/hash, or duplicate anchors block the grade. These checks verify frozen evidence structure and bytes, not URL availability or authenticity of the independent observer's capture; the evaluator must actually inspect the sources.

The allowed provenance declarations are `owner_authorized`, `CC0`, `public_domain`, `licensed`, `authorized_brief` (facts/cards supplied for the task). The grader must verify actual permission and rights evidence per asset; these enum values alone are not licenses. Every required input role needs corresponding provenance and identical common SHA. Do not pass an anonymous stock photo off as the exact product. When image generation is blocked, a real website using a frozen authorized photo/illustration set may still be evaluated; actual generated image quality remains blocked, and placeholder render cannot stand in for photographic quality.

### Opt-in independent domain probes

`--profile high-craft` selects HC01 (authorial cultural exhibition) / HC02 (premium reproduction catalogue) in `fixtures/design-v1/high-craft.json`, with v5 revision pinned as current. It does not enter the normal 15 case suite or any agent skill/start context.

```sh
python3 evals/design-acceptance.py --manifest --profile high-craft
python3 evals/design-acceptance.py --profile high-craft --prepare HC01 --dest /tmp/hc01
python3 evals/design-acceptance.py --profile high-craft --compare records.json --artifacts /path/to/anonymous-evidence
```

Prepare missing R1/R2 and R1-card/R2-card from independently selected and approved common actual files before a visual run. For example [The Met Open Access](https://www.metmuseum.org/hubs/open-access) offers CC0 images of public-domain works; [Art Institute API](https://api.artic.edu/docs/) identifies public-domain works (not every image is free); [SMK public-domain images](https://www.smk.dk/en/article/free-download-of-images/) identifies works available for unrestricted reuse. Select per-item rights statements, preserve source/asset/license evidence and actual bytes hashes. Facts about the artwork come only from the frozen cards and explicitly fictional catalogue data. Missing inputs remain listed; do not create imaginary photos or metadata. No extra image generation or external model is needed to prepare the fixtures.

The disclosed HC cases are useful regressions and not an independent hidden holdout once developers see them. Before a live superiority claim, an independent evaluator should freeze new, unseen authorial/commercial briefs in different domains with the actual approved assets, reference packet, expected states and hard-fail mutations, then run bare/current/candidate with the same model/access/attempt budget. Preserve first attempts, exact quality decisions, actual rendered and comparative evidence, full costs or unknown; an unanimated, purposefully composed commercial design can pass, and two fashionable but generic visual variants can both fail. Measure cost separately **after** confirming comparable accepted quality. No new always-on overhead for ordinary tasks.

## Validated diagnostic pilot (not model comparison)

On the Dot cloud, local Chromium 158.0.8127.0 (transient test binary, not a repo dependency), Python Playwright, synthetic fixture:

- 1280 and 375: control padding 8/16/8/16, article padding 16 on all four sides, action padding 8/16/8/16, card gaps 24/16, no horizontal overflow, label and keyboard focus visible, selection returned focus, open/error/Escape/disabled states checked.
- The chevron-right-padding, 13px gap and clipped-focus mutations were rejected at **both** widths (6/6 real negative DOM checks). 14 rendered screenshots and hashes; desktop/mobile inspected. These are geometry proof for the handwritten control, not a generated image or end-to-end candidate win.
- No image generation and no model calls in this harness. Actual image/site comparison remains pending compatible tools, frozen common approved images and authorization for the model/media calls. No claim of universal superiority, savings, awards, conversion improvement or complete accessibility.
