// Plan file availability, not prompt activation. Optional siblings never expand by default.
export function installPlan(approved, requested, withNames = []) {
  const selected = new Set(), visiting = new Set(), available = new Set();
  function visit(name) {
    if (visiting.has(name)) throw new Error('Dependency cycle: ' + [...visiting, name].join(' -> '));
    if (selected.has(name)) return;
    const skill = approved.get(name);
    if (!skill) throw new Error('Skill is not approved in skills.lock: ' + name);
    visiting.add(name);
    for (const dep of new Set([...(skill.installRequires ?? []), ...(skill.requires ?? [])])) visit(dep);
    for (const dep of skill.optional ?? []) available.add(dep);
    visiting.delete(name);
    selected.add(name);
  }
  for (const name of requested) visit(name);
  // A requested optional may itself expose another optional; input order is immaterial.
  const extras = new Set(withNames);
  for (;;) {
    const next = [...extras].sort().find(name => available.has(name));
    if (!next) break;
    extras.delete(next); visit(next);
  }
  if (extras.size) throw new Error('Not an optional dependency of the selected skills: ' + [...extras].join(', '));
  return { selected: [...selected], optional: [...available].filter(name => !selected.has(name)).sort() };
}
