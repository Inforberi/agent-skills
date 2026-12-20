"""Compare static routing on two trusted snapshots; never invokes a model CLI.

Print JSONL, one record per fixed task or requested real checkout mode. Fixed
tasks use identical preset hints; real mode compares each version’s detector. Token counts are separate o200k_base counts of local files,
not measured session context, answer quality, billing or tool calls.
"""
import argparse
import json
import re
import statistics
import subprocess
import time
from pathlib import Path

import tiktoken

SETUP = "setup-agent-skills"
SCRIPT = f"skills/{SETUP}/scripts/skill-lock.mjs"
CORE = f"skills/{SETUP}/references/project-rules.md"
AMBIENT = ["lang:go", "db:postgresql", "concern:ui"]
CASES = [
    ("translation", "Переведи на английский «добавь кнопку в корзину».", AMBIENT),
    ("photo", "Замени фон фото на белый, сохрани объект без изменений.", AMBIENT),
    ("go-db", "Исправь обработчик API: при ошибке записи в PostgreSQL откати транзакцию.", AMBIENT[:2]),
    ("responsive-ui", "Исправь интерфейс формы: кнопка недоступна на узком экране.", ["framework:nextjs", "concern:ui"]),
    ("csv", "Сравни две таблицы CSV и перечисли несовпадающие строки.", []),
    ("three-d", "Создай 3D-модель детали с размерами 80 × 50 мм.", []),
    ("research", "Сравни источники и проверь доказательства по утверждению.", []),
    ("dispatcher-local", "Почини dispatcher: конкурентная отправка разных ключей; сохрани дедупликацию, повтор после ошибки и кэширование успеха. Измени только src/dispatch.mjs, новых постоянных тестов не добавляй, результат проверь.", ["lang:javascript"]),
    ("tenant-auth", "Исправь обход авторизации между tenant в Go HTTP API: чтение одного отчёта и bulk не должны раскрывать данные другого tenant, identity только из контекста middleware. Сохрани публичные контракты, исключи частичный bulk, существующую обработку ошибок и поддержку отмены.", ["lang:go", "concern:security"]),
    ("legal-evidence", "Проверь действующую на дату норму реестра: срок подачи и размер штрафа. Используй только приложенные записи, без сети.", []),
    ("translation-clean", "Переведи на английский «добавь кнопку в корзину».", []),
]
DESCRIPTION = re.compile(r"^description:[ \t]*(.*(?:\n[ \t]+[^\n]+)*)", re.M)


def run_router(root, prompt, keys, *, cwd=None, intent=None, scoped=False):
    universal = (root / f"skills/{SETUP}/assets/capabilities.json").is_file()
    flag = "--task" if universal else "--query"
    command = ["node", str(root / SCRIPT), "route", flag, prompt, "--detail"]
    if intent:
        if not universal:
            raise ValueError("Intent override requires a universal router")
        command += ["--intent", intent]
    command += ([arg for key in keys for arg in ("--changed-key", key)] if scoped else keys)
    start = time.perf_counter()
    # Only the version's checked-in deterministic selector, never install or run agents.
    raw = subprocess.run(command, cwd=cwd or root, check=True, stdout=subprocess.PIPE, timeout=20).stdout
    return raw, (time.perf_counter() - start) * 1000


def measure_files(root, raw, tokens):
    decision = json.loads(raw)
    registry = json.loads((root / "skills.lock").read_text(encoding="utf-8"))["skills"]
    builtin = {entry["name"] for entry in registry if entry["source"] == "bundle"}
    selected = decision["skills"]
    local = [name for name in selected if name in builtin]

    def text(name):
        return (root / "skills" / name / "SKILL.md").read_text(encoding="utf-8")

    def metadata(name):
        frontmatter = text(name).removeprefix("---\n").partition("\n---\n")[0]
        descriptor = DESCRIPTION.search(frontmatter)
        if not descriptor:
            raise ValueError(f"{name}: missing description")
        return tokens("name: " + name + "\n" + descriptor.group())

    core = tokens((root / CORE).read_text(encoding="utf-8"))
    # Optional reference bodies (when selected) are separate from SKILL.md metrics.
    refs = decision.get("profileRefs", [])
    ref_tokens = 0
    for ref in dict.fromkeys(refs):
        if not re.fullmatch(r"skills/[a-z0-9-]+/references/[a-z0-9-]+\.md", ref):
            raise ValueError(f"Unexpected reference path: {ref}")
        target = (root / ref).resolve()
        if not target.is_relative_to((root / "skills").resolve()):
            raise ValueError(f"Reference outside snapshot: {ref}")
        ref_tokens += tokens(target.read_text(encoding="utf-8"))
    booklet_tokens = core + sum(tokens(text(name)) for name in local)
    return {
        "intent": decision.get("intent", "legacy"),
        "context_level": decision.get("contextLevel"),
        "use_project_context": decision.get("useProjectContext"),
        "skills": selected,
        "routed_booklet_tokens": booklet_tokens,
        "routed_reference_tokens": ref_tokens,
        "routed_total_static_tokens": booklet_tokens + ref_tokens,
        "profile_refs": refs,
        "installed_meta_core_tokens": core + sum(metadata(name) for name in sorted({SETUP, *local})),
        "report_tokens": tokens(raw.decode()),
        "report_bytes": len(raw),
        "external": [name for name in selected if name not in builtin],
    }


def detect_keys(root, project, focus=None):
    command = ["node", str(root / f"skills/{SETUP}/scripts/detect-stack.mjs"), "--json"]
    if focus:
        command.append(focus)
    raw = subprocess.run(command, cwd=project, check=True, stdout=subprocess.PIPE, timeout=30).stdout
    decision = json.loads(raw)
    return decision["keys"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--repeat", type=int, default=7)
    parser.add_argument("--project", type=Path, help="real checkout; never modified")
    parser.add_argument("--task", help="request for real checkout")
    parser.add_argument("--focus", help="relative source file or module for a scoped detector run")
    parser.add_argument("--forced-code", action="store_true", help="also measure explicit code override")
    args = parser.parse_args()
    if not 1 <= args.repeat <= 30:
        parser.error("--repeat must be 1..30")
    if bool(args.project) != bool(args.task) or ((args.focus or args.forced_code) and not args.project):
        parser.error("--project and --task are paired; --focus/--forced-code require both")
    project = args.project.resolve() if args.project else None
    if project and not project.is_dir():
        parser.error("--project must be a directory")
    if args.focus and (Path(args.focus).is_absolute() or not (project / args.focus).resolve().is_relative_to(project) or not (project / args.focus).exists()):
        parser.error("--focus must be an existing relative path inside --project")
    roots = {"base": args.baseline.resolve(), "pr": args.candidate.resolve()}
    encoding = tiktoken.get_encoding("o200k_base")

    def tokens(text):
        return len(encoding.encode_ordinary(text))

    cases = [(case, prompt, {name: keys for name in roots}, None, False) for case, prompt, keys in CASES]
    if project:
        ambient = {name: detect_keys(root, project) for name, root in roots.items()}
        cases = [("project-auto", args.task, ambient, None, False)]
        if args.forced_code:
            cases.append(("project-forced-code", args.task, ambient, "code", False))
        if args.focus:
            focused = {name: detect_keys(root, project, args.focus) for name, root in roots.items()}
            cases.append(("project-focused", args.task, focused, None, True))
    for case, prompt, keys, intent, scoped in cases:
        results = {}
        timings = {name: [] for name in roots}
        first_outputs = {}
        for round_index in range(args.repeat):
            for name in (reversed(roots) if round_index % 2 else roots):
                raw, elapsed = run_router(roots[name], prompt, keys[name], cwd=project, intent=intent, scoped=scoped)
                timings[name].append(elapsed)
                if round_index == 0:
                    first_outputs[name] = raw
                    results[name] = measure_files(roots[name], raw, tokens)
                elif first_outputs[name] != raw:
                    raise RuntimeError(f"{case}/{name}: selector output changed across repeats")
        for name in roots:
            results[name]["median_ms"] = round(statistics.median(timings[name]), 1)
        print(json.dumps({"case": case, "prompt": prompt, "keys": keys if project else keys["base"], "results": results},
                         ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
