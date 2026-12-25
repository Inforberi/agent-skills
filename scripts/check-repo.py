import json
import re
from pathlib import Path
import sys
sys.dont_write_bytecode = True
from skill_metadata import metadata_errors


root = Path(__file__).resolve().parents[1]
skills = root / "skills"
errors = metadata_errors(skills)
seed = skills / "setup-agent-skills/assets/skills.lock"
if (root / "skills.lock").resolve() != seed:
    errors.append("skills.lock must point to the seed distributed with setup-agent-skills")
lock = json.loads(seed.read_text(encoding="utf-8"))
registered = {item["name"] for item in lock["skills"] if item["source"] == "bundle"}
bundled = {path.parent.name for path in skills.glob("*/SKILL.md")}
if registered != bundled:
    errors.append(f"Bundle profiles differ from skills.lock: {', '.join(sorted(registered ^ bundled))}")

# Keep each cross-package Markdown reference classified as required files or
# an optional capability. Only required edges are installed by default.
dependencies = {row["name"]: set(row.get("installRequires", [])) | set(row.get("optional", [])) | set(row.get("requires", []))
                for row in lock["skills"] if row["source"] == "bundle"}
for owner in registered:
    for path in (skills / owner).rglob("*.md"):
        for link in re.findall(r"\]\(([^\s)]+)\)", path.read_text(encoding="utf-8")):
            target = link.split("#", 1)[0]
            if not target.startswith("../"):
                continue
            sibling = (path.parent / target).resolve()
            if sibling.is_relative_to(skills):
                parts = sibling.relative_to(skills).parts
                if parts and parts[0] != owner and parts[0] not in dependencies[owner]:
                    errors.append(f"{path.relative_to(root)}: undeclared sibling {parts[0]} for {owner}")
markdown = list(root.glob("*.md"))
for folder in ("docs", "evals", "examples", "skills"):
    markdown.extend((root / folder).rglob("*.md"))

for path in sorted(markdown):
    for link in re.findall(r"\]\(([^\s)]+)\)", path.read_text(encoding="utf-8")):
        target = link.split("#", 1)[0]
        if target and not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
            if not (path.parent / target).exists():
                errors.append(f"{path.relative_to(root)}: missing link target {link}")

# Bootstrap is installed on its own first. Required setup instructions must
# not assume that sibling skills already exist in the target directory.
bootstrap = skills / "setup-agent-skills"
bootstrap_required = [bootstrap / "SKILL.md", *(bootstrap / "references" / name for name in (
    "installation.md", "revision.md", "apply-rules.md", "client-delegation.md", "discovery.md"))]
for path in bootstrap_required:
    for link in re.findall(r"\]\(([^\s)]+)\)", path.read_text(encoding="utf-8")):
        target = link.split("#", 1)[0]
        if target and not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
            resolved = (path.parent / target).resolve()
            if not resolved.is_relative_to(bootstrap.resolve()) or not resolved.exists():
                errors.append(f"{path.relative_to(root)}: unavailable in standalone bootstrap: {link}")

for name in ("onec-development", "professional-writing"):
    standalone = skills / name
    for path in standalone.rglob("*.md"):
        for link in re.findall(r"\]\(([^\s)]+)\)", path.read_text(encoding="utf-8")):
            target = link.split("#", 1)[0]
            if target and not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
                resolved = (path.parent / target).resolve()
                if not resolved.is_relative_to(standalone.resolve()) or not resolved.is_file():
                    errors.append(f"{path.relative_to(root)}: unavailable in standalone skill: {link}")

external = set()
catalog = root / "docs/catalog.md"
integrations = catalog.read_text(encoding="utf-8").split("## Дизайн и проверка\n", 1)[1]
for line in integrations.split("\n## ", 1)[0].splitlines():
    if line.startswith("| `"):
        external.update(re.findall(r"`([a-z0-9-]+)`", line.split("|")[1]))

routing = skills / "deliver-feature/references/project-routing.md"
for path in (skills / "setup-agent-skills/SKILL.md", routing):
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.lstrip().startswith("|"):
            continue
        for profile in re.findall(r"`([a-z0-9-]+)`", line):
            if path == routing and profile in external:
                continue
            if not (skills / profile / "SKILL.md").is_file():
                errors.append(f"{path.relative_to(root)}: unknown profile {profile}")

assets_dir = skills / "setup-agent-skills/assets"
clients_cfg = json.loads((assets_dir / "clients.json").read_text(encoding="utf-8"))
if clients_cfg.get("version") != 1 or not isinstance(clients_cfg.get("clients"), list) or not clients_cfg["clients"]:
    errors.append("clients.json: invalid version or empty clients list")
else:
    for entry in clients_cfg["clients"]:
        for req in ("id", "instructionsFile", "skillsDir", "importMode", "subagents", "hooks"):
            if req not in entry:
                errors.append(f"clients.json: {entry.get('id', '?')} missing {req}")

trusted_cfg = json.loads((assets_dir / "trusted-sources.json").read_text(encoding="utf-8"))
if trusted_cfg.get("version") != 1 or not trusted_cfg.get("trustedOwners") or not trusted_cfg.get("allowedLicenses"):
    errors.append("trusted-sources.json: missing required fields")

triggers_cfg = json.loads((assets_dir / "routing-triggers.json").read_text(encoding="utf-8"))
if triggers_cfg.get("version") != 1 or not triggers_cfg.get("queryTriggers") or not triggers_cfg.get("discoveryQueries"):
    errors.append("routing-triggers.json: missing required fields")

neutral_targets = [root / "AGENTS.md", skills / "setup-agent-skills/references/project-rules.md", *sorted(skills.glob("*/SKILL.md"))]
for path in neutral_targets:
    text = path.read_text(encoding="utf-8")
    rel = path.relative_to(root)
    if re.search(r"\b(?:Codex|Claude Code|Gemini CLI)\b", text):
        errors.append(f"{rel}: must stay client-neutral (avoid naming Codex/Claude Code/Gemini CLI)")
    if path.name != "AGENTS.md":
        if re.search(r"\b202\d-\d{2}-\d{2}\b", text) or re.search(r"\b[0-9a-f]{40}\b", text):
            errors.append(f"{rel}: contains volatile date or 40-hex SHA")

if errors:
    raise SystemExit("\n".join(errors))

print("Markdown links, workflow profiles and bundle lock verified")
