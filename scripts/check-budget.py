import argparse
import json
import re
from pathlib import Path

try:
    import tiktoken
except ModuleNotFoundError:
    raise SystemExit("tiktoken is missing: run `make setup` (installs requirements-dev.txt into .venv)") from None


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
# Measured ceilings before the engineering changes (9417e25), including shared files once.
SCENARIOS = {
    "local-fix": (389, [CORE]),
    "go-api": (1143, GO),
    "go-postgresql": (1974, [*GO, "skills/postgresql/SKILL.md", "skills/postgresql/references/patterns.md"]),
    "go-security": (1442, [*GO, SETUP + "change-risks.md", SETUP + "security.md"]),
    "nextjs-ui": (2422, [CORE, "skills/nextjs/SKILL.md", *PRODUCT_UI, UI + "visual-patterns.md"]),
    "new-ui": (3439, [CORE, *PRODUCT_UI, MODES, UI + "visual-patterns.md",
                      "skills/product-ui/templates/design.md", "skills/design-from-brief/SKILL.md",
                      "skills/design-from-brief/references/design-research.md"]),
    "debug": (1185, [CORE, "skills/deliver-feature/SKILL.md", "skills/deliver-feature/references/debug.md"]),
    "design-to-code": (3554, [CORE, "skills/build-from-design/SKILL.md", MODES, UI + "visual-verification.md",
                             "skills/build-from-design/references/layout.md", SETUP + "mockup-review.md", *PRODUCT_UI]),
    "mobile-reroute": (2227, [CORE, "skills/product-ui/SKILL.md", MODES, ROUTING, UI + "interaction.md",
                              DISCOVERY, SETUP + "concurrency.md"]),
    "engineering-with-ponytail": (1887, [*GO, VENDORED]),
    "architecture-change": (1912, [CORE, VENDORED, "skills/deliver-feature/SKILL.md",
                                  "skills/deliver-feature/references/architecture.md",
                                 "skills/deliver-feature/references/capabilities.md"]),
    "setup": (2646, [CORE, "skills/setup-agent-skills/SKILL.md", ROUTING,
                     *(SETUP + file for file in ("revision.md", "installation.md", "apply-rules.md", "client-delegation.md"))]),
    "delegated-execution": (1661, [CORE, "skills/deliver-feature/SKILL.md",
                                    "skills/deliver-feature/references/handoff.md", "skills/execute-task/SKILL.md"]),
    "scout-search": (1560, [CORE, "skills/deliver-feature/SKILL.md",
                            "skills/deliver-feature/references/handoff.md", "skills/scout/SKILL.md"]),
    "reviewer-audit": (1624, [CORE, "skills/deliver-feature/SKILL.md",
                              "skills/deliver-feature/references/handoff.md", "skills/code-review/SKILL.md"]),
}
# Runtime workflows added with project memory and verification; ceilings keep ~5% headroom.
DELIVER = [CORE, "skills/deliver-feature/SKILL.md"]
SCENARIOS |= {
    "visual-assets": (939, [CORE, "skills/visual-assets/SKILL.md"]),
    "impact": (1890, [*DELIVER, "skills/deliver-feature/references/architecture.md",
                      "skills/deliver-feature/references/capabilities.md", "skills/deliver-feature/references/impact-analysis.md"]),
    "grill": (1214, [CORE, "skills/grilling/SKILL.md", "skills/grilling/references/domain-modeling.md"]),
    "verified-delivery": (1290, [*DELIVER, "skills/deliver-feature/references/verification.md"]),
    "memory": (1300, [*DELIVER, "skills/deliver-feature/references/memory.md"]),
    "specs": (1460, [*DELIVER, "skills/deliver-feature/references/specs.md"]),
    "long-work": (1235, [*DELIVER, "skills/deliver-feature/references/long-work.md"]),
}
# Additional opt-in paths. Each models a distinct request, not the entire catalogue.
# Retain the historical coding ceilings above.
SCENARIOS |= {
    "universal-task": (950, [CORE, "skills/solve-task/SKILL.md"]),
    "photo-edit": (1200, [CORE, "skills/visual-assets/SKILL.md", "skills/visual-assets/references/protected-region.md"]),
    "geometry-3d": (950, [CORE, "skills/geometry-3d/SKILL.md"]),
    "research-evidence": (950, [CORE, "skills/research-evidence/SKILL.md"]),
    "document-data": (950, [CORE, "skills/document-data/SKILL.md"]),
}
# Lazy reference packets are measured independently; they are not added to the native discovery budget.
DOMAIN_REFS = {
    "research-evidence": ("travel-local", "find-compare", "legal", "health", "finance", "science"),
    "solve-task": ("writing-learning", "calculation-decision"),
}
for owner, domains in DOMAIN_REFS.items():
    for domain in domains:
        SCENARIOS[f"domain-{domain}"] = (900, [CORE, f"skills/{owner}/SKILL.md", f"skills/{owner}/references/{domain}.md"])
SCENARIOS["onec-development"] = (1000, [CORE, "skills/onec-development/SKILL.md"])
for topic in ("bsl", "queries", "posting", "architecture", "checks"):
    SCENARIOS[f"onec-{topic}"] = (1200, [CORE, "skills/onec-development/SKILL.md", f"skills/onec-development/references/{topic}.md"])
SCENARIOS["api-evidence"] = (1400, [*DELIVER, "skills/setup-agent-skills/references/api-evidence.md"])
SCENARIOS["api-source-index"] = (1800, [*DELIVER, "skills/setup-agent-skills/references/api-evidence.md", "skills/setup-agent-skills/references/source-index.md"])
SCENARIOS["ui-copy"] = (1250, [CORE, "skills/product-ui/SKILL.md", UI + "ui-copy.md"])
# Load these only for a matching visual task; preserve the pre-existing working-set limits.
SCENARIOS["ui-geometry"] = (1250, [CORE, "skills/product-ui/SKILL.md", UI + "visual-geometry.md"])
SCENARIOS["image-direction"] = (1350, [CORE, "skills/visual-assets/SKILL.md", "skills/visual-assets/references/image-direction.md"])
SCENARIOS["art-direction"] = (1150, [CORE, "skills/design-from-brief/SKILL.md", "skills/design-from-brief/references/art-direction.md"])

# Motion is a lazy reference, only for UI tasks that change motion/feedback.
SCENARIOS["ui-motion"] = (1250, [CORE, "skills/product-ui/SKILL.md", UI + "motion.md"])
SCENARIOS["professional-writing"] = (750, [CORE, "skills/professional-writing/SKILL.md"])
for genre in ("article", "academic", "report", "business", "technical", "editing"):
    SCENARIOS[f"writing-{genre}"] = (1000, [CORE, "skills/professional-writing/SKILL.md", f"skills/professional-writing/references/{genre}.md"])
# Add-on read only on a creative request; never part of ordinary coding scenarios.
SCENARIOS["creative-ideation"] = (620, [CORE, "skills/creative-originality/SKILL.md"])
TOTAL_LIMITS = {"design-to-code": 11554}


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

    paths = [ROOT / "AGENTS.md", ROOT / "START.md", ROOT / "START-lite.md", ROOT / "ROUTES.md", ROOT / "HANDOFF.md", *sorted((ROOT / "skills").rglob("*.md"))]
    for path in paths:
        name = path.relative_to(ROOT).as_posix()
        if name == VENDORED:
            limit = bundle_limits["ponytail"]
        elif name == "START-lite.md":
            limit = 240  # Self-contained no-tools entry, separate from the linked START.
        elif name == "START.md":
            limit = 360  # Portable copy/paste entry; not added to native metadata.
        elif name in ("ROUTES.md", "HANDOFF.md"):
            limit = 550  # Optional catalog/template; not added to native metadata.
        elif any(name == f"skills/{owner}/references/{domain}.md"
                 for owner, domains in DOMAIN_REFS.items() for domain in domains):
            limit = 250
        elif name in ("AGENTS.md", CORE):
            limit = 450
        elif path.name == "SKILL.md":
            limit = min(700, bundle_limits[path.parent.name])
        else:
            limit = 600
        content = path.read_text(encoding="utf-8")
        counts[name] = len(encoding.encode_ordinary(content))
        check(name, counts[name], limit)
        if path.name == "SKILL.md":
            frontmatter = content.removeprefix("---\n").partition("\n---\n")[0]
            description = re.search(r"^description:[ \t]*(.*(?:\n[ \t]+[^\n]+)*)", frontmatter, re.M)
            if not description or not description.group(1).strip():
                errors.append(f"{name}: description is missing")
                continue
            description_tokens += len(encoding.encode_ordinary(f"name: {path.parent.name}\n{description.group(0)}"))
            words = description.group(1).split()
            check(f"{name} description", sum(not re.fullmatch(r"[|>][+-]?", word) for word in words), 25, "words")

    check("bundle-metadata-estimate (all profiles, incl. opt-in; name+description)", counts[CORE] + description_tokens, 992)
    companions = {item["name"]: item.get("requires", []) for item in skills}

    for name, (limit, paths) in SCENARIOS.items():
        missing = [path for path in paths if path not in counts]
        if missing:
            errors.append(f"{name}: missing budgeted files: {', '.join(missing)}")
        else:
            included = set(paths)
            pending = [Path(path).parent.name for path in paths if path.endswith("/SKILL.md")]
            visited = set()
            reserved = 0
            while pending:
                profile = pending.pop()
                if profile in visited:
                    continue
                visited.add(profile)
                pending.extend(companions.get(profile, []))
                if profile in external_limits:
                    reserved += external_limits[profile]
                elif profile in bundle_limits:
                    included.add(f"skills/{profile}/SKILL.md")
                else:
                    errors.append(f"{name}: unknown companion {profile}")
            internal = sum(counts[path] for path in included)
            check(name, internal, limit)
            if reserved:
                check(f"{name} (including {reserved} reserved external tokens)",
                      internal + reserved, TOTAL_LIMITS.get(name, limit))

    if errors:
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
