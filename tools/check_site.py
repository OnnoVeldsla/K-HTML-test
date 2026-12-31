#!/usr/bin/env python3
"""Statische publicatiecontrole van site/. Faalt (exit 1) bij elke overtreding."""
import json, os, re, sys
SITE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'site')
errs = []; ok = lambda m: print('OK ', m)
def need(c, m): (ok(m) if c else errs.append(m))
for f in ('index.html', 'manifest.webmanifest', 'sw.js', '.nojekyll'): need(os.path.isfile(os.path.join(SITE, f)), f'{f} aanwezig')
try:
    man = json.load(open(os.path.join(SITE, 'manifest.webmanifest'), encoding='utf-8')); ok('manifest is geldige JSON')
except Exception as e:
    man = {}; errs.append(f'manifest ongeldig: {e}')
for k in ('name', 'short_name', 'start_url', 'scope', 'display', 'theme_color', 'id', 'icons'): need(k in man, f'manifest.{k}')
need(man.get('start_url') == './' and man.get('scope') == './', 'start_url/scope = ./')
need(man.get('display') == 'standalone', 'display = standalone')
sizes = {i.get('sizes') for i in man.get('icons', [])}; need({'192x192', '512x512'} <= sizes, 'iconen 192 en 512')
need(any('maskable' in i.get('purpose', '') for i in man.get('icons', [])), 'maskable-icoon')
for i in man.get('icons', []): need(os.path.isfile(os.path.join(SITE, i['src'])), f"icoon bestaat: {i['src']}")
sw = open(os.path.join(SITE, 'sw.js'), encoding='utf-8').read()
pre = json.loads(re.search(r'const PRECACHE = (\[.*?\]);', sw).group(1))
for u in pre:
    need(u.startswith('./'), f'precache relatief: {u}')
    if u != './': need(os.path.isfile(os.path.join(SITE, u[2:])), f'precache bestaat: {u}')
need(re.search(r"const CACHE = 'kurg-pwa-' \+ VERSION", sw) is not None, 'versienummer in cachenaam')
html = open(os.path.join(SITE, 'index.html'), encoding='utf-8').read()
for t in ('viewport-fit=cover', 'apple-touch-icon', 'apple-mobile-web-app-capable', 'apple-mobile-web-app-title', 'apple-mobile-web-app-status-bar-style', 'rel="manifest"'):
    need(t in html, f'index.html bevat {t}')
from PIL import Image
im = Image.open(os.path.join(SITE, 'icons/apple-touch-icon-180.png')); need(im.size == (180, 180) and im.mode == 'RGB', 'apple-touch-icon 180x180 zonder alfa')
text_files = [os.path.join(dp, f) for dp, _, fs in os.walk(SITE) for f in fs if f.endswith(('.html', '.js', '.webmanifest', '.css'))]
for p in text_files:
    s = open(p, encoding='utf-8').read(); rel = os.path.relpath(p, SITE)
    s_nob64 = re.sub(r'KURG_WASM_B64="[^"]+"', '', s)
    ext = sorted(set(re.findall(r'https?://[^\s"\'`)<>]+', s_nob64)))
    need(not ext, f'{rel}: geen externe URL\'s' + (f' (gevonden: {ext[:5]})' if ext else ''))
    absp = re.findall(r'''(?:src|href)\s*=\s*["'](/[^"']*)''', s_nob64) + re.findall(r'''register\(\s*['"](/[^'"]*)''', s_nob64)
    need(not absp, f'{rel}: alle paden relatief' + (f' (absoluut: {absp})' if absp else ''))
if errs:
    print('\nFOUTEN:'); [print('NOK', e) for e in errs]; sys.exit(1)
print('\nAlle controles geslaagd.')
