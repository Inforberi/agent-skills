"""Opt-in local router probe: python3 scripts/check-routing-scale.py (no dependencies)."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import tempfile
import time

CLI = Path(__file__).resolve().parents[1] / 'skills/setup-agent-skills/scripts/skill-lock.mjs'
# Count project-scoped synchronous Node fs calls, not kernel IO, model tokens or API usage.
PROBE = """
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {resolve, sep} from 'node:path';
const cwd = process.cwd(), calls = {};
for (const name of ['readFileSync','readdirSync','opendirSync','lstatSync','statSync','openSync','realpathSync']) {
  const orig = fs[name];
  fs[name] = function(p, ...args) {
    if (typeof p === 'string' && (resolve(p) === cwd || resolve(p).startsWith(cwd + sep)))
      calls[name] = (calls[name] || 0) + 1;
    return orig.call(this, p, ...args);
  };
}
syncBuiltinESMExports();
process.on('exit', () => process.stderr.write(JSON.stringify(calls)));
"""


def sample(cwd, extra_files, trials, probe):
    cwd.mkdir()
    (cwd / 'Widget.zig').write_text('pub fn ready() bool { return true; }\n')
    (cwd / 'go.mod').write_text('module example.org/unrelated\n')
    for start in range(0, extra_files, 1000):
        group = cwd / str(start)
        group.mkdir()
        for i in range(min(1000, extra_files - start)):
            (group / str(i)).touch()
    times, counts = [], None
    for _ in range(trials):
        now = time.perf_counter()
        run = subprocess.run(['node', '--import', str(probe), str(CLI), 'route', '--task',
                              'Only edit Widget.zig.', '--detail', 'lang:go', 'db:postgresql'],
                             cwd=cwd, capture_output=True, text=True, check=True)
        times.append(1000 * (time.perf_counter() - now))
        decision, observed = json.loads(run.stdout), json.loads(run.stderr)
        if decision['skills'] or decision['contextLevel'] != 'local' or decision['decision'] != 'direct_confirmed':
            raise ValueError(f'Unrelated profiles or nonlocal context: {decision}')
        if counts is not None and counts != observed:
            raise ValueError(f'Unstable access counts: {counts} versus {observed}')
        if observed.get('readdirSync') or observed.get('opendirSync'):
            raise ValueError(f'Unexpected directory listing: {observed}')
        counts = observed
    print(json.dumps(dict(extraFiles=extra_files, trials=trials, processMedianMs=round(statistics.median(times), 1),
                          projectSyncCalls=counts, skills=decision['skills'])))
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--files', default=100_000, type=int)
    parser.add_argument('--trials', default=9, type=int)
    args = parser.parse_args()
    if not (1 <= args.files <= 100_000 and 1 <= args.trials <= 30):
        parser.error('Use 1..100000 files and 1..30 trials.')
    with tempfile.TemporaryDirectory(prefix='route-scale-') as name:
        tmp = Path(name)
        probe = tmp / 'probe.mjs'
        probe.write_text(PROBE)
        if sample(tmp/'small', 0, args.trials, probe) != sample(tmp/'large', args.files, args.trials, probe):
            raise ValueError('Project access counts changed with unrelated files.')


if __name__ == '__main__':
    main()
