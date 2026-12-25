#!/usr/bin/env python3
"""Real local Chromium smoke checks on a handwritten HTML fixture, never model output."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / 'fixtures/design-v1/geometry.html'

MEASURE = """() => {
  const box = s => document.querySelector(s).getBoundingClientRect().toJSON();
  const css = s => getComputedStyle(document.querySelector(s));
  const pad = s => ['Top','Right','Bottom','Left'].map(side=>parseFloat(css(s)['padding'+side]));
  const button = box('#dropdown'), arrow = box('#arrow'), value = box('#value');
  const shell = box('#shell'), cards = [...document.querySelectorAll('article')].map(e=>e.getBoundingClientRect().toJSON());
  const grid = box('#cards'), divider=box('hr');
  const outline = parseFloat(css('#dropdown').outlineWidth)+parseFloat(css('#dropdown').outlineOffset);
  let clip = false;
  for(let parent=document.querySelector('#dropdown').parentElement;parent;parent=parent.parentElement) {
    const s=getComputedStyle(parent), r=parent.getBoundingClientRect();
    const clipsX=['hidden','clip','scroll','auto'].includes(s.overflowX), clipsY=['hidden','clip','scroll','auto'].includes(s.overflowY);
    if ((clipsX && (button.x-outline<r.x || button.right+outline>r.right)) ||
        (clipsY && (button.y-outline<r.y || button.bottom+outline>r.bottom))) clip=true;
  }
  return {button,arrow,value,shell,cards,grid,divider,padding:pad('#dropdown'),articlePadding:pad('article'),
    actionPadding:pad('article button'),cardGap:parseFloat(css('#cards').gap),focusVisible:document.querySelector('#dropdown').matches(':focus-visible'),
    outline,focusClipped:clip,overflow:document.documentElement.scrollWidth>innerWidth,
    viewport: innerWidth};
}"""


def geometry(m):
    near = lambda a,b: abs(a-b) <= 1.5
    b,a,v = m['button'],m['arrow'],m['value']
    errors=[]
    if m['padding'] != [8,16,8,16] or not near(b['right']-a['right'],17) or not near(v['x']-b['x'],17):
        errors.append('control padding / chevron alignment')
    if a['x']-v['right'] < 14.5 or not near(a['y']+a['height']/2,b['y']+b['height']/2):
        errors.append('value overlaps arrow / vertical balance')
    g,d,c,d2=m['grid'],m['divider'],m['cards'][0],m['cards'][1]
    expected=16 if m['viewport']<=640 else 24
    gap=d2['y']-c['bottom'] if m['viewport']<=640 else d2['x']-c['right']
    if (m['articlePadding']!=[16,16,16,16] or m['actionPadding']!=[8,16,8,16] or m['cardGap']!=expected or not near(gap,expected)
        or not near(c['x'],g['x']) or not near(d2['right'],g['right']) or not near(d['x'],g['x']) or not near(d['right'],g['right'])
        or (m['viewport']>640 and not near(c['width'],d2['width']))):
        errors.append('card grid / divider spacing')
    if not m['focusVisible'] or m['outline']<=0 or m['focusClipped']:
        errors.append('keyboard focus clipped or invisible')
    if m['overflow']:
        errors.append('horizontal viewport overflow')
    return errors


def measure(page):
    # Keyboard, rather than injecting focus-visible or fabricating a screenshot.
    page.keyboard.press('Tab')
    if page.evaluate("document.activeElement.id")!='dropdown':
        raise AssertionError('first keyboard focus not dropdown')
    return page.evaluate(MEASURE)


def snapshot(page, out, name):
    path=out/name
    page.screenshot(path=str(path), animations='disabled')
    return {'path':name,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}


def run(args):
    out=args.out.resolve()
    out.mkdir(parents=True,exist_ok=False)
    report={'mode':'synthetic DOM/browser pilot; NOT model output', 'status':'blocked',
            'model_calls':0,'image_generations':0,'results':[]}
    def finish(code):
        (out/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps(report,ensure_ascii=False,indent=2))
        return code
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        report['reason']=str(exc)
        return finish(2)
    binary=args.chromium or os.environ.get('CHROMIUM') or shutil.which('chromium')
    if not binary or not Path(binary).is_file():
        report['reason']='local Chromium executable unavailable'
        return finish(2)
    with sync_playwright() as pw:
        try:
            browser=pw.chromium.launch(executable_path=binary,headless=True,
                args=['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'])
        except Exception as exc:
            report['reason']='local Chromium launch unavailable: '+str(exc)[:1000]
            return finish(2)
        report['chromium_version']=browser.version
        try:
            for width in (1280,375):
                page=browser.new_page(viewport={'width':width,'height':900})
                # No network access required or permitted in this synthetic page.
                page.route('**/*',lambda route: route.continue_() if route.request.url.startswith('file:') else route.abort())
                page.goto(FIXTURE.as_uri())
                observed=measure(page)
                errs=geometry(observed)
                if errs: raise AssertionError('positive geometry: '+str(errs))
                if page.get_by_role('button',name='Обивка Песочная ткань с длинным уточнением фактуры').count()!=1:
                    raise AssertionError('accessible label/value missing')
                files=[snapshot(page,out,f'{width}-focus.png')]
                page.keyboard.press('Enter')
                if page.locator('#dropdown').get_attribute('aria-expanded')!='true' or not page.locator('#options').is_visible():
                    raise AssertionError('dropdown failed to open')
                files.append(snapshot(page,out,f'{width}-open.png'))
                page.get_by_role('button',name='Графитовая ткань',exact=True).click()
                if page.locator('#value').inner_text()!='Графитовая ткань' or page.evaluate('document.activeElement.id')!='dropdown':
                    raise AssertionError('choice/focus not restored')
                page.evaluate('invalid()')
                if page.locator('#dropdown').get_attribute('aria-invalid')!='true' or not page.locator('#error').is_visible():
                    raise AssertionError('error state missing')
                files.append(snapshot(page,out,f'{width}-error.png'))
                page.keyboard.press('Enter')
                page.keyboard.press('Escape')
                if page.locator('#options').is_visible(): raise AssertionError('Escape failed')
                page.evaluate("document.querySelector('#dropdown').disabled = true")
                if not page.locator('#dropdown').is_disabled(): raise AssertionError('disabled state missing')
                page.evaluate("document.querySelector('#dropdown').click()")
                if page.locator('#options').is_visible(): raise AssertionError('disabled dropdown opens')
                files.append(snapshot(page,out,f'{width}-disabled.png'))
                negatives=[]
                for name,css,expected in [
                    ('arrow','#dropdown {padding-right:0!important}', 'control padding / chevron alignment'),
                    ('gap','#cards {gap:13px!important}', 'card grid / divider spacing'),
                    ('focus','#shell {overflow:hidden!important}', 'keyboard focus clipped or invisible')]:
                    page.goto(FIXTURE.as_uri()); page.add_style_tag(content=css)
                    bad=measure(page)
                    failed=geometry(bad)
                    if expected not in failed: raise AssertionError('negative accepted: '+name)
                    files.append(snapshot(page,out,f'{width}-negative-{name}.png'))
                    negatives.append({'mutation':name,'errors':failed})
                report['results'].append({'width':width,'geometry':observed,'states':['focus','open','selection','error','escape','disabled'],
                                          'negative_controls':negatives,'screenshots':files})
                page.close()
            report['status']='synthetic_browser_checks_pass'
            return finish(0)
        except Exception as exc:
            report['status']='synthetic_browser_checks_fail'; report['reason']=str(exc)
            return finish(1)
        finally:
            browser.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',required=True,type=Path)
    parser.add_argument('--chromium')
    sys.exit(run(parser.parse_args()))
