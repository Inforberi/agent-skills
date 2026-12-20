"""Compare affected-checks planning on a synthetic Python monorepo. No model or test runner is invoked."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import tempfile
import time

SCRIPT = Path('skills/setup-agent-skills/scripts/affected-checks.mjs')


def run(command, cwd):
    return subprocess.run(command, cwd=cwd, check=True, stdout=subprocess.PIPE, timeout=60).stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--repeat', type=int, default=7)
    args = parser.parse_args()
    if not 1 <= args.repeat <= 30:
        parser.error('--repeat must be 1..30')
    versions = {k: (v.resolve() / SCRIPT) for k, v in [('baseline', args.baseline), ('candidate', args.candidate)]}
    with tempfile.TemporaryDirectory(prefix='check-plan-eval-') as name:
        root = Path(name)
        (root / 'src').mkdir()
        (root / 'tests').mkdir()
        (root / 'pyproject.toml').write_text('[tool.pytest.ini_options]\n', encoding='utf-8')
        for i in range(400):
            (root / 'src' / f'mod_{i}.py').write_text('A=1\n', encoding='utf-8')
        for i in range(6000):
            (root / 'tests' / f'test_mod_{i}.py').write_text('pass\n', encoding='utf-8')
        run(['git', 'init', '-q', '--template='], root)
        run(['git', 'add', '-A'], root)
        run(['git', '-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'seed'], root)
        for i in range(400):
            (root / 'src' / f'mod_{i}.py').write_text('A=2\n', encoding='utf-8')
        results = {k: [] for k in versions}
        plans = {}
        for i in range(args.repeat):
            for k in (versions if i % 2 == 0 else reversed(versions)):
                start = time.perf_counter()
                result = json.loads(run(['node', str(versions[k]), '--json'], root))
                results[k].append((time.perf_counter() - start) * 1000)
                if k in plans and result != plans[k]:
                    raise RuntimeError(f'{k}: plan changed across repeats')
                plans[k] = result
        equal = plans['baseline'] == plans['candidate']
        print(json.dumps({'changed_modules': 400, 'tracked_tests': 6000, 'repeat': args.repeat,
                          'identical_plans': equal, 'milliseconds': {k: {'median': round(statistics.median(v), 1), 'min': round(min(v), 1), 'max': round(max(v), 1)} for k,v in results.items()}}, indent=2))
        if not equal:
            raise SystemExit('Plans differ; speed comparison does not imply equivalent behavior.')


if __name__ == '__main__':
    main()
