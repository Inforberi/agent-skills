import argparse
import json
import re
from pathlib import Path

try:
    import tiktoken
except ModuleNotFoundError:
    raise SystemExit("Install tiktoken==0.12.0 before running make check") from None


ROOT = Path(__file__).resolve().parents[1]
CORE = "skills/setup-agent-skills/references/project-rules.md"
VENDORED = "skills/ponytail/SKILL.md"
SETUP = "skills/setup-agent-skills/references/"
UI = "skills/product-ui/references/"
GO = [CORE, "skills/go-backend/SKILL.md", "skills/go-backend/references/idioms.md"]
PRODUCT_UI = ["skills/product-ui/SKILL.md", UI + "design.md", UI + "release-check.md"]
SCENARIOS = {
    "local-fix": (450, [CORE]),
    "go-api": (1250, GO),
    "go-postgresql": (2050, [*GO, "skills/postgresql/SKILL.md", "skills/postgresql/references/patterns.md"]),
    "go-security": (1550, [*GO, SETUP + "change-risks.md", SETUP + "security.md"]),
    "nextjs-ui": (2500, [CORE, "skills/nextjs/SKILL.md", *PRODUCT_UI, UI + "visual-patterns.md"]),
    "new-ui": (2700, [CORE, *PRODUCT_UI, UI + "visual-patterns.md", "skills/product-ui/templates/design.md"]),
    "debug": (1500, [CORE, "skills/deliver-feature/SKILL.md", "skills/deliver-feature/references/debug.md"]),
    "design-to-code": (2700, [CORE, "skills/build-from-design/SKILL.md",
                             "skills/build-from-design/references/layout.md", SETUP + "mockup-review.md", *PRODUCT_UI]),
    "setup": (2800, [CORE, "skills/setup-agent-skills/SKILL.md",
                     *(SETUP + file for file in ("revision.md", "installation.md", "apply-rules.md", "client-delegation.md"))]),
}


def main():
    parser = argparse.ArgumentParser(description="Check Agent Skills context budgets with o200k_base")
    parser.add_argument("--report", action="store_true", help="show per-file and scenario counts")
    report = parser.parse_args().report
    encoding = tiktoken.get_encoding("o200k_base")
    skills = json.loads((ROOT / "skills.lock").read_text(encoding="utf-8"))["skills"]
    bundle_limits = {item["name"]: item["maxTokens"] for item in skills if item["source"] == "bundle"}
    counts = {}
    errors = []

    def check(label, actual, limit, unit="tokens"):
        if report:
            print(f"{label}: {actual}/{limit} {unit}")
        if actual > limit:
            errors.append(f"{label}: {actual} {unit}, limit {limit}")

    paths = [ROOT / "AGENTS.md", *sorted((ROOT / "skills").rglob("*.md"))]
    for path in paths:
        name = path.relative_to(ROOT).as_posix()
        if name == VENDORED:
            limit = bundle_limits["ponytail"]
        elif name in ("AGENTS.md", CORE):
            limit = 450
        elif path.name == "SKILL.md":
            limit = min(700, bundle_limits[path.parent.name])
        else:
            limit = 600
        content = path.read_text(encoding="utf-8")
        counts[name] = len(encoding.encode_ordinary(content))
        check(name, counts[name], limit)
        if path.name == "SKILL.md" and name != VENDORED:
            frontmatter = content.removeprefix("---\n").partition("\n---\n")[0]
            description = re.search(r"^description:[ \t]*(.*(?:\n[ \t]+[^\n]+)*)", frontmatter, re.M)
            if not description or not description.group(1).strip():
                errors.append(f"{name}: description is missing")
                continue
            words = description.group(1).split()
            check(f"{name} description", sum(not re.fullmatch(r"[|>][+-]?", word) for word in words), 25, "words")

    for name, (limit, paths) in SCENARIOS.items():
        missing = [path for path in paths if path not in counts]
        if missing:
            errors.append(f"{name}: missing budgeted files: {', '.join(missing)}")
        else:
            check(name, sum(counts[path] for path in paths), limit)

    if errors:
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
