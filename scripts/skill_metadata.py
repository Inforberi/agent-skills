"""Validate the public identity the host will actually discover, not just filenames."""
from pathlib import Path
import re
import yaml


class UniqueKeys(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        result = {}
        for key_node, value_node in node.value:
            key = self.construct_object(key_node, deep=True)
            if not isinstance(key, str) or key in result:
                raise ValueError(f"duplicate or non-text key: {key!r}")
            result[key] = self.construct_object(value_node, deep=deep)
        return result


def metadata_errors(skills):
    errors, names = [], set()
    for path in sorted(skills.glob("*/SKILL.md")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
            if lines[:1] != ["---"]:
                raise ValueError("missing YAML frontmatter")
            close = lines.index("---", 1)
            data = yaml.load("\n".join(lines[1:close]), Loader=UniqueKeys)
            if not isinstance(data, dict):
                raise ValueError("frontmatter must be a mapping")
            name = data.get("name")
            if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name):
                raise ValueError("invalid name")
            if name in names:
                errors.append(f"{path}: duplicate skill name {name}")
            names.add(name)
            if name != path.parent.name:
                errors.append(f"{path}: name {name} differs from directory")
            if not isinstance(data.get("description"), str) or not data["description"].strip():
                raise ValueError("missing description")
        except (ValueError, yaml.YAMLError) as exc:
            errors.append(f"{path}: {exc}")
    return errors


if __name__ == "__main__":
    import sys
    problems = metadata_errors(Path(sys.argv[1]))
    if problems:
        raise SystemExit("\n".join(problems))
