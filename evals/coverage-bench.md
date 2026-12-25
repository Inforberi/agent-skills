# Multi-file evidence acceptance

This is a **model-free** fixture builder and independent grader. It does not install agents, call models, open a real 1C database, or infer reading from a successful answer. The current public fixtures are regression cases, not a held-out evaluation.

## Cases

| Case | What it checks |
| --- | --- |
| onec-small | A self-contained expression; no reason to index the repository. |
| onec-multiple-stable | A reduced 1C export with 190 files: query, parameter producer, register dimensions and attributes, active report filter (СКД), current requirement, source rows, and many irrelevant modules. |
| onec-multiple-relevant | Same question and files except for a single relevant source-parameter change; expected result differs. |
| onec-multiple-unrelated | Same question and files except for one unused module change; expected result is unchanged. |
| onec-blocked | A per-user persisted setting is missing. Both BSL branches must be recognized; the actual one is unknown. A missing runtime check is null, not a runtime failure. |
| document-versions | Applicable signed version, draft, delivery reconciliation. Recognizes alternative sources for the same fact. |

The exports use fictional data and reduced educational BSL/metadata, not complete configurations that can be loaded on the 1C platform. Real-platform, СКД, runtime and performance validation remain separate.

## Run

```sh
node evals/coverage-bench.mjs list
node evals/coverage-bench.mjs prepare \
  --case onec-multiple-stable --out /tmp/coverage-run-a
```

Record the reported freeze SHA-256 before any model sees the question. Send the actual prompt and an independent copy of the `workspace/` directory, **not** the preparation record, oracle, freeze manifest, grader code, or expected answers. Do not mount the coordinator directory in the worker's working area. The public fixture declarations are visible in this repository; a genuinely blind experiment must use fresh held-out cases prepared and frozen by an independent person, or an equivalent controlled procedure, before tuning routing instructions. Merely putting an oracle in a sibling directory is not an OS security boundary; trust assumptions and tool visibility must be recorded.

The worker writes only its answer JSON, including factual fields and source ranges. Example of a citation shape:

```json
{"path":"some/source.bsl","start":5,"end":10}
```

Grade on a coordinator-controlled copy of the resulting workspace, using the original oracle outside it:

```sh
node evals/coverage-bench.mjs verify \
  --workspace /tmp/coverage-worker-copy \
  --oracle /tmp/coverage-run-a/oracle.json \
  --freeze /tmp/coverage-run-a/FREEZE.json \
  --freeze-sha FROZEN_DIGEST
```

The same oracle format also supports separately prepared private cases. `--freeze` and `--freeze-sha` together pin the oracle identity; a frozen manifest can also pin the prompt and original fixture files. At verification the current fixture files must match the pinned inventory. An oracle outside the working directory is mandatory. Source modifications, missing source files, symlinks, invalid/out-of-bounds citations and duplicate JSON keys are rejected. This verifier checks the frozen fixture files; it does not inspect unrelated newly created files or host adapter state. Use an independent workflow/diff check for that.

Exit 0 is artifact acceptance, exit 1 is artifact rejection, exit 2 is setup/verification error. Separate outputs:

- `resultCorrect`: independent field acceptance against the external oracle; not a free-form quality judgment.
- `sourceIntegrity`: source snapshots match the fixture's hashes.
- `declaredEvidence`: every critical evidence group needs each required fact, allowing alternative source spans where defined. It reports recall of these groups, precision of declared distinct lines overlapping gold spans, and missing groups. Broad valid citations may pass, but show overbroad precision. This is citation sufficiency, not proof the model actually read or understood every cited line.
- `observedReadCoverageStatus`: `not_observed`, `incomplete` or `covered`. Optional `--observations /path/outside/worker.json` accepts a trusted coordinator trace of **actually delivered** source ranges for the same snapshot/scope, as an array of `{path,start,end,sha256}` objects. SHA-256 is computed from the actual source revision at the observation, not added retroactively. A stale digest is rejected. Repeated delivered lines are counted separately from unique lines; they are not automatically avoidable.
- `artifactAndObservedCoverageStatus`: `not_observed` if artifact passes but actual observations are absent; `fail` if artifact or observed coverage fails; `pass` if both pass. Even a pass is not proof of comprehension, real platform execution or cost savings.

No model input/output token usage is calculated here. Unobserved raw reads, compaction, recipient scope and model billing stay unobserved, not zero. If a host cannot reliably supply actual delivered spans in a recipient's context, leave `--observations` unset.

Mutation arms isolate a relevant versus an unrelated change; they test correctness and invalidation expectations, not actual context deduplication. To measure deduplication, run a separate continuation with the same recipient and an explicit revision/epoch trace. For paired live tests use the same frozen prompt, source snapshot, model/effort and comparable tools. Compare correctness first, then covered source spans/overreading and all-attempt resource consumption. No agent should be allowed to read any oracle or its public fixture implementation during the blind run.

```sh
node --test evals/coverage.test.mjs
```

This tests the actual CLI, public gold specimens and negative counterexamples. A correct answer without sufficient evidence, a confident wrong answer with citations, a stale source revision, or stale/unknown runtime data cannot pass by declaring completion.
