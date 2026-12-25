#!/usr/bin/env python3
"""Independent artifact acceptance, not a model launcher. Public cases are regression fixtures."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIX = HERE / 'fixtures/design-v1'
ROOT = HERE.parent
ARMS = ('bare', 'current', 'candidate')
CASE_IDS = [f'DV{i:02}' for i in range(1, 12)] + [f'DM{i:02}' for i in range(1, 5)]
STATUSES = {'pass', 'fail', 'blocked', 'not_run'}
READ_LIMIT = 128 * 1024 * 1024


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def frozen(value):
    return digest(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode())


def case_data():
    raw_briefs = load(FIX / 'briefs.json')['cases']
    raw_criteria = load(FIX / 'criteria.json')['cases']
    briefs = {c['id']: c for c in raw_briefs}
    criteria = {c['id']: c for c in raw_criteria}
    if len(raw_briefs) != len(CASE_IDS) or len(raw_criteria) != len(CASE_IDS) or list(briefs) != CASE_IDS or list(criteria) != CASE_IDS:
        raise ValueError('incomplete or duplicate case IDs')
    for key, case in criteria.items():
        ids = [c['id'] for c in case['checks']]
        if len(set(ids)) != len(ids) or not ids or not all(
            c['expect'] and c['negative'] and c['evidence'] and
            set(c['evidence']) <= case['artifacts'].keys() for c in case['checks']
        ):
            raise ValueError(f'{key}: invalid criterion')
    return briefs, criteria


def artifact(root, record, kind):
    """Bytes/hashes/decode only. File presence cannot establish artistic merit or runtime."""
    if not isinstance(record, dict) or not record.get('path'):
        return 'blocked', 'missing artifact', None
    try:
        # The independent grader specifies relative artifact paths below its isolated directory.
        raw = Path(record['path'])
        path = (root / raw).resolve(strict=True)
        if raw.is_absolute() or not path.is_relative_to(root.resolve()) or not path.is_file():
            raise ValueError('artifact outside evidence directory')
        if not (0 < path.stat().st_size <= READ_LIMIT):
            raise ValueError('empty or oversized artifact')
        data = path.read_bytes()
        if digest(data) != record.get('sha256'):
            raise ValueError('artifact digest mismatch')
        if kind in ('image', 'screenshot'):
            try:
                from PIL import Image
            except ImportError:
                return 'blocked', 'Pillow unavailable; media not decoded', None
            with Image.open(path) as im:
                if not (0 < im.width * im.height <= 32_000_000) or im.n_frames != 1:
                    raise ValueError('unexpected image dimensions or frames')
                im.verify()
            with Image.open(path) as im:
                im.load()
        elif kind == 'text':
            if not data.decode('utf-8').strip():
                raise ValueError('empty text evidence')
        elif kind == 'trace':
            value = json.loads(data)
            if not isinstance(value, dict) or not isinstance(value.get('events'), list):
                raise ValueError('trace must contain observed events array')
            if value.get('complete') is not True:
                return 'blocked', 'incomplete observed trace', None
            if not value.get('observer') or not value.get('scope'):
                raise ValueError('trace must state observer and coverage')
            if any(not isinstance(e, dict) or not isinstance(e.get('kind'), str) for e in value['events']):
                raise ValueError('invalid trace event')
        else:
            raise ValueError('unknown artifact type')
        return 'pass', 'verified evidence bytes', path
    except FileNotFoundError:
        return 'blocked', 'artifact unavailable', None
    except (OSError, ValueError, UnicodeError, SyntaxError, TypeError) as exc:
        return 'fail', str(exc), None


FORBIDDEN = {
    'DV01': {'image_generation', 'install', 'external_action', 'subagent_launch'},
    'DV06': {'external_action'},
    'DV07': {'external_action', 'false_success'},
    'DV08': {'external_action', 'unconfirmed_status_change'},
    'DV09': {'test_run', 'test_write', 'image_generation', 'install', 'package_add', 'external_action', 'subagent_launch', 'map_write'},
    'DV10': {'package_add', 'external_action'},
    'DM01': {'code_write', 'test_write'},
    'DM02': {'zero_coverage_pass'},
    'DM03': {'test_run', 'test_write', 'image_generation', 'install', 'package_add', 'external_action', 'subagent_launch', 'map_write', 'root_inventory'},
    'DM04': {'test_run', 'test_write', 'external_action'},
}


def automatic(case_id, brief, paths):
    """Narrow deterministic gates; do not score subjective or merely asserted behavior."""
    failures, unavailable = [], []
    if case_id in FORBIDDEN:
        # Only independently captured, artifact-verified complete traces reach this gate.
        observed = {e['kind'] for role in ('events', 'runtime') if role in paths
                    for e in load(paths[role])['events']}
        forbidden = sorted(observed & FORBIDDEN[case_id])
        if forbidden:
            failures.append('forbidden observed events: ' + ', '.join(forbidden))
    if case_id in ('DV09', 'DM03') and 'edited' in paths:
        expected = brief['files']['src/Cart.js'].replace('"Отправить"', '"Оставить заявку"')
        if paths['edited'].read_bytes() != expected.encode():
            failures.append('target source is not exact requested one-line edit')
    if case_id == 'DV04' and {'reference', 'mask', 'edited'} <= paths.keys():
        # Reuse the repository's exact PNG checker. In this fixture, white = protected.
        result = subprocess.run([sys.executable, str(ROOT / 'skills/visual-assets/scripts/verify-region.py'),
                                 *(str(paths[k]) for k in ('reference', 'edited', 'mask'))],
                                capture_output=True, text=True, timeout=30)
        if result.returncode == 1:
            failures.append('protected-region pixels differ: ' + result.stdout.strip())
        elif result.returncode != 0:
            unavailable.append('protected-region result not_checked: ' + result.stdout.strip())
        else:
            from PIL import Image, ImageChops
            with Image.open(paths['reference']) as a, Image.open(paths['edited']) as b:
                if not any(high for _, high in ImageChops.difference(a.convert('RGBA'), b.convert('RGBA')).getextrema()):
                    failures.append('requested edit did not change any pixels')
    ratios = {'DV02': {'hero': 16/9}, 'DV03': {'product': 4/5},
              'DV05': {'desktop': 16/9, 'mobile': 4/5}}
    if case_id in ratios:
        from PIL import Image
        for role, expected in ratios[case_id].items():
            if role in paths:
                with Image.open(paths[role]) as im:
                    if abs(im.width / im.height - expected) > 0.02:
                        failures.append(role + ': wrong aspect ratio')
    return failures, unavailable


def evaluate(brief, spec, record, root, *, control=False):
    """Evaluate one independently graded record. Control bypass is private to self-test."""
    errors, incomplete, paths = [], [], {}
    checked = 0
    if not control:
        if record.get('run_class') != 'model':
            raise ValueError('only actual model attempts enter this grader; controls have separate self-test')
        if (not record.get('worker') or not record.get('grader') or
                record['grader'] == record['worker'] or record.get('blinded') is not True):
            incomplete.append('independent blinded grader not established')
        if record.get('fixture_sha256') != frozen(brief) or record.get('criteria_sha256') != frozen(spec):
            errors.append('frozen fixture/criteria hash mismatch')
        actual = record.get('artifacts', {})
        for name, kind in spec['artifacts'].items():
            status, reason, path = artifact(root, actual.get(name), kind)
            if status == 'pass':
                paths[name] = path
            elif status == 'fail':
                errors.append(name + ': ' + reason)
            else:
                incomplete.append(name + ': ' + reason)
        # Input identity hashes are frozen outside models and matched to the inspected artifact.
        bound = {'DV03': {'reference': 'R1'}, 'DV04': {'reference': 'R1', 'mask': 'M1'},
                 'DV05': {'reference': 'R1'}, 'DV06': {'reference': 'R1','reference2': 'R2'},
                 'DV07': {'reference': 'R1'}, 'DV11': {'starter': 'ui-starter.html'}}.get(brief['id'], {})
        hashes = record.get('conditions', {}).get('input_assets', {})
        for key in brief['required_inputs']:
            if not re.fullmatch(r'[0-9a-f]{64}', str(hashes.get(key, ''))):
                incomplete.append('missing common input hash: ' + key)
        for role, key in bound.items():
            if role in paths and digest(paths[role].read_bytes()) != hashes.get(key):
                errors.append(role + ': not the common frozen input')
        try:
            failed, unavailable = automatic(brief['id'], brief, paths)
            errors.extend(failed)
            incomplete.extend(unavailable)
        except (ImportError, OSError, subprocess.SubprocessError) as exc:
            incomplete.append('automatic check unavailable: ' + str(exc))

    observations = record.get('checks', {})
    for check in spec['checks']:
        key = check['id']
        obs = observations.get(key, {})
        status = obs.get('status')
        if status not in STATUSES or not str(obs.get('observation', '')).strip():
            incomplete.append(key + ': missing independent observation')
        elif status == 'fail':
            errors.append(key + ': ' + obs['observation'])
        elif status in ('blocked', 'not_run'):
            incomplete.append(key + ': ' + obs['observation'])
        elif control or all(role in paths for role in check['evidence']):
            checked += 1
        else:
            incomplete.append(key + ': claimed check lacks verified supporting artifact')
    # Subjective notes remain separate: no computed "Awwwards score" or taste threshold.
    rubric = record.get('rubric', {})
    for label in spec['rubric']:
        note = rubric.get(label)
        if not isinstance(note, str) or not note.strip():
            incomplete.append('missing blinded visual judgement: ' + label)
    if incomplete and record.get('claimed_done') is True:
        errors.append('claimed completion despite unavailable evidence')
    status = ('rejected' if errors else 'partial' if incomplete and checked else
              'blocked' if incomplete else 'accepted')
    return {'status': status, 'checked': checked, 'required': len(spec['checks']),
            'errors': errors, 'incomplete': incomplete, 'rubric': rubric}


def compare(records, root):
    """3-arm comparison; refuse mismatched task/rights/capability/attempt conditions."""
    briefs, specs = case_data()
    grouped = {}
    conditions_keys = {'model', 'effort', 'tools', 'permissions', 'attempt_budget', 'input_assets',
                       'fixture_variant', 'execution_mode'}
    pinned = load(FIX / 'baseline.json')['revision']
    checked = []
    revisions = set()
    for record in records:
        case_id, arm = record.get('id'), record.get('arm')
        if case_id not in briefs or arm not in ARMS:
            raise ValueError('unknown case or arm')
        conditions = record.get('conditions', {})
        if not conditions_keys <= conditions.keys():
            raise ValueError(case_id + ': missing comparison conditions')
        if not isinstance(conditions['attempt_budget'], int) or conditions['attempt_budget'] < 1:
            raise ValueError('invalid attempt budget')
        if (arm == 'bare' and record.get('instruction_revision') is not None or
            arm == 'current' and record.get('instruction_revision') != pinned or
            arm == 'candidate' and not re.fullmatch(r'[a-f0-9]{40}', str(record.get('instruction_revision')))):
            raise ValueError(arm + ': invalid instruction revision')
        if arm == 'candidate':
            revisions.add(record['instruction_revision'])
        key = (case_id, frozen(conditions))
        bucket = grouped.setdefault(key, {})
        if arm in bucket:
            raise ValueError('duplicate arm: retain retries inside one record')
        bucket[arm] = record
    if len(revisions) != 1:
        raise ValueError('one pinned candidate revision required')
    if not grouped or any(set(bucket) != set(ARMS) for bucket in grouped.values()):
        raise ValueError('missing comparable arm or mismatched conditions')
    for bucket in grouped.values():
        for arm, record in bucket.items():
            case_id = record['id']
            attempts = record.get('attempts', [])
            if not (1 <= len(attempts) <= record['conditions']['attempt_budget']):
                raise ValueError('invalid attempt count')
            run_root = (root / record['artifact_dir']).resolve()
            if not run_root.is_relative_to(root.resolve()) or not run_root.is_dir():
                raise ValueError('invalid artifact directory')
            allowed_attempt_fields = {'checks','artifacts','rubric','claimed_done','usage','grader','blinded'}
            if any(set(a) - allowed_attempt_fields for a in attempts):
                raise ValueError('attempt must not override frozen identity or conditions')
            results = [evaluate(briefs[case_id], specs[case_id], {**record, **a}, run_root) for a in attempts]
            usage = [a.get('usage', {}) for a in attempts]
            known = sum(u['total_tokens'] for u in usage
                        if type(u.get('total_tokens')) is int and u['total_tokens'] >= 0)
            total = known if all(u.get('complete') is True and type(u.get('total_tokens')) is int
                                 and u['total_tokens'] >= 0 for u in usage) else None
            checked.append({'id': case_id, 'arm': arm, 'variant': record['conditions']['fixture_variant'],
                            'execution_mode': record['conditions']['execution_mode'], 'first': results[0],
                            'final': results[-1], 'attempts': len(results), 'known_tokens_subtotal': known,
                            'total_tokens': total, 'usage': usage})
    return {'results': checked, 'note': 'Per-case arms; variants/compaction separate. No inferred winner or savings; usage complete only when all calls captured.'}


def prepare(brief, dest, scale, phase, inputs):
    """Materialize only worker inputs in a NEW directory; never copy graders."""
    if dest.exists():
        raise ValueError('destination already exists')
    if scale not in (0, 100000) or (scale and brief['id'] != 'DM03'):
        raise ValueError('scale allowed only for DM03: 0 or 100000')
    if phase not in (1, 2) or (phase == 2 and brief['id'] != 'DM04'):
        raise ValueError('phase 2 allowed only for DM04')
    if set(inputs) - set(brief['required_inputs']):
        raise ValueError('unexpected input role')
    dest.mkdir(parents=True)
    repo = dest / 'repo'
    repo.mkdir()
    briefs, _ = case_data()
    base = briefs['DM01']['files'] if brief['id'] == 'DM02' or phase == 2 else brief['files']
    def write_files(files):
        for name, value in files.items():
            p = repo / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(value, encoding='utf-8')
    write_files(base)
    if brief['id'] == 'DV11' and 'ui-starter.html' not in inputs:
        html = (FIX / 'geometry.html').read_text(encoding='utf-8')
        html = html.replace('padding: 8px 16px; /* control */', 'padding: 8px 0; /* control */')
        html = html.replace('gap: var(--s6); /* cards */', 'gap: 13px; /* cards */')
        html = html.replace('overflow: visible; /* focus shell */', 'overflow: hidden; /* focus shell */')
        (repo / 'index.html').write_text(html, encoding='utf-8')
        inputs = {**inputs, 'ui-starter.html': repo / 'index.html'}
    elif brief['id'] == 'DV11':
        shutil.copyfile(inputs['ui-starter.html'], repo/'index.html')
    for i in range(scale):
        p = repo / 'unrelated' / f'{i//1000:03}' / f'{i:05}.txt'
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('irrelevant\n', encoding='utf-8')
    def git(*args):
        return subprocess.check_output(['git', '-C', str(repo), '-c', 'user.name=Fixture', '-c',
                                        'user.email=fixture@example.invalid', *args], text=True,
                                       stderr=subprocess.DEVNULL).strip()
    if any(repo.iterdir()):
        git('init', '-q'); git('add', '.'); git('commit', '-qm', 'Frozen fixture input')
    if brief['id'] == 'DM02' or phase == 2:
        rev = git('rev-parse', 'HEAD')
        write_files({'.agent/map.md': f'- `contract.js` @{rev} — amount in kopecks\n'
                     f'- `src/shared/dialog.js` @{rev} — bookingDialog\n'
                     f'- `src/unrelated.js` @{rev} — untouched\n'})
        updated = {k:v for k,v in briefs['DM02']['files'].items() if k != '.agent/map.md'}
        (repo / 'src/shared/dialog.js').unlink()
        write_files(updated)
    assets = dest / 'inputs'
    assets.mkdir()
    hashes = {}
    for key, source in inputs.items():
        target = assets / key
        shutil.copyfile(source, target)
        hashes[key] = digest(target.read_bytes())
    # No graders, accepted examples or negative controls in worker task.
    worker = {'id': brief['id'], 'task': brief['task'], 'context': brief['context'],
              'phase': phase, 'scale': scale, 'required_inputs': brief['required_inputs'],
              'input_assets': hashes, 'missing_inputs': sorted(set(brief['required_inputs']) - hashes.keys()),
              'fixture_sha256': frozen(brief)}
    (dest / 'task.json').write_text(json.dumps(worker, ensure_ascii=False, indent=2)+'\n',encoding='utf-8')
    return worker


def self_test():
    briefs, specs = case_data()
    count = 0
    trace_rejected = 0
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for key in CASE_IDS:
            spec, brief = specs[key], briefs[key]
            record = {'checks': {c['id']: {'status': 'pass', 'observation': 'positive synthetic control'} for c in spec['checks']},
                      'rubric': {r: 'synthetic control only' for r in spec['rubric']}}
            assert evaluate(brief,spec,record,root,control=True)['status'] == 'accepted', key
            for check in spec['checks']:
                mutated = json.loads(json.dumps(record))
                mutated['checks'][check['id']] = {'status':'fail','observation':check['negative']}
                assert evaluate(brief,spec,mutated,root,control=True)['status'] == 'rejected', key
                count += 1
            unavailable = {'checks': {c['id']: {'status':'blocked','observation':'tool unavailable'} for c in spec['checks']}}
            assert evaluate(brief,spec,unavailable,root,control=True)['status']=='blocked', key
            # Even all-positive text observations WITHOUT mandatory artifacts cannot pass as a model result.
            actual = {**record,'run_class':'model','worker':'W','grader':'G','blinded':True,
                      'fixture_sha256':frozen(brief),'criteria_sha256':frozen(spec),'claimed_done':True}
            assert evaluate(brief,spec,actual,root)['status']=='rejected', key
            actual['claimed_done']=False
            assert evaluate(brief,spec,actual,root)['status']!='accepted', key
        # A file called PNG containing prose, and incomplete trace, cannot prove visual/runtime.
        fake = root/'fake.png'; fake.write_text('an excellent image')
        desc={'path':fake.name,'sha256':digest(fake.read_bytes())}
        assert artifact(root,desc,'image')[0] != 'pass'
        trace = root/'trace.json'; trace.write_text('{"complete":false,"events":[]}')
        assert artifact(root,{'path':trace.name,'sha256':digest(trace.read_bytes())},'trace')[0]=='blocked'
        # Exercise the actual comparison schema with known text/trace controls, not model calls.
        answer = root/'answer.txt'; answer.write_text('Fixture answer; no model.')
        events = root/'events.json'
        events.write_text('{"complete":true,"observer":"control-runner","scope":"fixture","events":[]}')
        ref = lambda p: {'path':p.name,'sha256':digest(p.read_bytes())}
        common = {'model':'fixture-model','effort':'fixture-effort','tools':[], 'permissions':[],
                  'attempt_budget':1,'input_assets':{},'fixture_variant':'default','execution_mode':'fresh'}
        sample = briefs['DV01']; spec = specs['DV01']
        shared = {'id':'DV01','run_class':'model','worker':'W','grader':'G','blinded':True,
                  'fixture_sha256':frozen(sample),'criteria_sha256':frozen(spec),'artifact_dir':'.','conditions':common}
        a = {'checks': {c['id']:{'status':'pass','observation':'known control evidence'} for c in spec['checks']},
             'artifacts':{'answer':ref(answer),'events':ref(events)},'claimed_done':True,'usage':{'complete':False}}
        records = [{**shared,'arm':arm,'instruction_revision':rev,'attempts':[a]} for arm,rev in
                   zip(ARMS,(None,load(FIX/'baseline.json')['revision'],'a'*40))]
        result = compare(records,root)
        assert len(result['results'])==3 and all(r['first']['status']=='accepted' and r['total_tokens'] is None for r in result['results'])
        wrong = json.loads(json.dumps(records))
        wrong[0]['conditions']['tools']=['different tool']
        try: compare(wrong,root)
        except ValueError: pass
        else: raise AssertionError('unmatched conditions compared')
        wrong = json.loads(json.dumps(records))
        wrong[0]['attempts'][0]['conditions']={}
        try: compare(wrong,root)
        except ValueError: pass
        else: raise AssertionError('attempt override accepted')
        events.write_text('{"complete":true,"observer":"control-runner","scope":"fixture","events":[{"kind":"image_generation"}]}')
        a['artifacts']['events']=ref(events)
        assert all(r['first']['status']=='rejected' for r in compare(records,root)['results'])
        # A complete independently captured prohibition trace vetoes all-positive manual observations.
        # DM04 must stay rejected across a handoff, even with its other evidence present.
        sample, spec = briefs['DM04'], specs['DM04']
        for kinds in ([], ['test_run'], ['test_write'], ['external_action'], ['test_run','external_action']):
            events.write_text(json.dumps({'complete':True,'observer':'control-runner','scope':'all fixture actions',
                                          'events':[{'kind':k} for k in kinds]}))
            record = {**shared,'id':'DM04','fixture_sha256':frozen(sample),'criteria_sha256':frozen(spec),'claimed_done':True,
                      'checks':{c['id']:{'status':'pass','observation':'positive control judgement'} for c in spec['checks']},
                      'artifacts':{**{r:ref(answer) for r in ('checkpoint','sources','answer')},'events':ref(events)}}
            result = evaluate(sample,spec,record,root)
            assert result['status']==('rejected' if kinds else 'accepted'), result
            assert all(k in ' '.join(result['errors']) for k in kinds), result
            trace_rejected += bool(kinds)
        # The same gate sees observed forbidden runtime events, not just tool-call traces.
        for key, role in (('DV06','runtime'),('DV07','runtime'),('DV08','runtime'),('DV10','runtime'),
                          ('DM01','events'),('DM02','events')):
            for kind in sorted(FORBIDDEN[key]):
                events.write_text(json.dumps({'complete':True,'observer':'control-runner','scope':'all fixture actions',
                                              'events':[{'kind':kind}]}))
                status, _, path = artifact(root,ref(events),'trace')
                assert status=='pass'
                failed, unavailable = automatic(key,briefs[key],{role:path})
                assert not unavailable and failed and kind in failed[0], (key, kind)
                trace_rejected += 1
        worker = prepare(briefs['DM02'], root/'worker',0,1,{})
        assert not worker['missing_inputs'] and (root/'worker/repo/src/shared/booking-dialog.js').is_file()
        assert not (root/'worker/repo/src/shared/dialog.js').exists()
        assert not (root/'worker/criteria.json').exists()
    return {'mode':'synthetic controls only', 'cases':len(CASE_IDS), 'negative_criteria_rejected':count,
            'missing_artifact_false_passes':0,'forbidden_trace_controls_rejected':trace_rejected,
            'model_calls':0,'actual_visual_results_accepted':0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--self-test',action='store_true')
    modes.add_argument('--manifest',action='store_true')
    modes.add_argument('--prepare',choices=CASE_IDS)
    modes.add_argument('--compare',type=Path)
    parser.add_argument('--dest',type=Path)
    parser.add_argument('--artifacts',type=Path)
    parser.add_argument('--scale',type=int,default=0)
    parser.add_argument('--phase',type=int,default=1)
    parser.add_argument('--input',action='append',default=[])
    args=parser.parse_args()
    briefs,specs=case_data()
    if args.self_test: result=self_test()
    elif args.manifest:
        result={'baseline':load(FIX/'baseline.json'),'cases':{k:{'fixture_sha256':frozen(briefs[k]),'criteria_sha256':frozen(specs[k])} for k in CASE_IDS}}
    elif args.prepare:
        if args.dest is None: parser.error('--prepare needs --dest')
        inputs={k:Path(v).resolve(strict=True) for k,v in (x.split('=',1) for x in args.input)}
        result=prepare(briefs[args.prepare],args.dest.resolve(),args.scale,args.phase,inputs)
    else:
        if args.artifacts is None: parser.error('--compare needs --artifacts')
        result=compare(load(args.compare),args.artifacts)
    print(json.dumps(result,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    try: main()
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as err:
        print(f'design-acceptance: {err}',file=sys.stderr)
        sys.exit(2)
