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
MODES = UI + "modes.md"
ROUTING = "skills/deliver-feature/references/project-routing.md"
DISCOVERY = SETUP + "discovery.md"
SCENARIOS = {
    "local-fix": (450, [CORE]),
    "go-api": (1250, GO),
    "go-postgresql": (2050, [*GO, "skills/postgresql/SKILL.md", "skills/postgresql/references/patterns.md"]),
    "go-security": (1550, [*GO, SETUP + "change-risks.md", SETUP + "security.md"]),
    "nextjs-ui": (2500, [CORE, "skills/nextjs/SKILL.md", *PRODUCT_UI, UI + "visual-patterns.md"]),
    "new-ui": (3650, [CORE, *PRODUCT_UI, MODES, UI + "visual-patterns.md",
                      "skills/product-ui/templates/design.md", "skills/design-from-brief/SKILL.md",
                      "skills/design-from-brief/references/design-research.md"]),
    "debug": (1500, [CORE, "skills/deliver-feature/SKILL.md", "skills/deliver-feature/references/debug.md"]),
    "design-to-code": (3600, [CORE, "skills/build-from-design/SKILL.md", MODES, UI + "visual-verification.md",
                             "skills/build-from-design/references/layout.md", SETUP + "mockup-review.md", *PRODUCT_UI]),
    "mobile-reroute": (2800, [CORE, "skills/product-ui/SKILL.md", MODES, ROUTING, UI + "interaction.md",
                              DISCOVERY, SETUP + "concurrency.md"]),
    "engineering-with-ponytail": (2400, [*GO, VENDORED]),
    "architecture-change": (2200, [CORE, VENDORED, "skills/deliver-feature/SKILL.md",
                                  "skills/deliver-feature/references/architecture.md"]),
    "setup": (3400, [CORE, "skills/setup-agent-skills/SKILL.md", ROUTING,
                     *(SETUP + file for file in ("revision.md", "installation.md", "apply-rules.md", "client-delegation.md"))]),
    "delegated-execution": (1850, [CORE, "skills/deliver-feature/SKILL.md",
                                    "skills/deliver-feature/references/handoff.md", "skills/execute-task/SKILL.md"]),
    "scout-search": (1750, [CORE, "skills/deliver-feature/SKILL.md",
                            "skills/deliver-feature/references/handoff.md", "skills/scout/SKILL.md"]),
    "reviewer-audit": (1750, [CORE, "skills/deliver-feature/SKILL.md",
                              "skills/deliver-feature/references/handoff.md", "skills/code-review/SKILL.md"]),
}
EXTERNAL_ROUTES = {"design-to-code": (11600, ("unslop",))}


def main():
    parser = argparse.ArgumentParser(description="Check Agent Skills context budgets with o200k_base")
    parser.add_argument("--report", action="store_true", help="show per-file and scenario counts")
    report = parser.parse_args().report
    encoding = tiktoken.get_encoding("o200k_base")
    skills = json.loads((ROOT / "skills.lock").read_text(encoding="utf-8"))["skills"]
    bundle_limits = {item["name"]: item["maxTokens"] for item in skills if item["source"] == "bundle"}
    external_limits = {item["name"]: item["maxTokens"] for item in skills if item["source"] != "bundle"}
    counts = {}
    description_tokens = 0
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
            description_tokens += len(encoding.encode_ordinary(f"name: {path.parent.name}\n{description.group(0)}"))
            words = description.group(1).split()
            check(f"{name} description", sum(not re.fullmatch(r"[|>][+-]?", word) for word in words), 25, "words")

    check("always-loaded-metadata", counts[CORE] + description_tokens, 1200)

    for name, (limit, paths) in SCENARIOS.items():
        missing = [path for path in paths if path not in counts]
        if missing:
            errors.append(f"{name}: missing budgeted files: {', '.join(missing)}")
        else:
            internal = sum(counts[path] for path in set(paths))
            check(name, internal, limit)
            if name in EXTERNAL_ROUTES:
                total_limit, external = EXTERNAL_ROUTES[name]
                absent = [profile for profile in external if profile not in external_limits]
                if absent:
                    errors.append(f"{name}: missing external profiles: {', '.join(absent)}")
                else:
                    reserved = sum(external_limits[profile] for profile in external)
                    check(f"{name} (including {reserved} reserved external tokens)", internal + reserved, total_limit)

    if errors:
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
