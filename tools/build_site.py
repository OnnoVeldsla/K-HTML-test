#!/usr/bin/env python3
"""Bouwt site/ (GitHub Pages-PWA) uit de beschermde H2-baseline.
Neemt de WASM-, worklet- en hostruntime-blokken ongewijzigd over; enige ingreep is een
gelabelde, getoetste patch in kurgStartEngine zodat een in de tap-handler gemaakte AudioContext
kan worden doorgegeven (iOS-unlock). De UI-laag van de baseline wordt vervangen door pwa/app.js."""
import base64, hashlib, json, os, re, shutil, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.environ.get('KURG_SOURCE_HTML', os.path.join(ROOT, 'pwa/source/KURG_R3v3_Web_H2.html'))
OUT = os.path.join(ROOT, 'site')
EXPECT_WASM = '7da03aaaeedbf02572aaedf86c74d257205a74c1e368546e945b4c2879fa44c0'

def die(m): print('BUILD FAIL:', m); sys.exit(1)
src = open(SRC, encoding='utf-8').read()
a = src.find('<script>const KURG_WASM_B64=')
b = src.find('// KURG R3 v3 Web – dev/spike page logic')
if a < 0 or b < 0: die('baseline-markers niet gevonden; bron afwijkend, stop.')
engine = src[a:b]
wasm = base64.b64decode(re.search(r'KURG_WASM_B64="([^"]+)"', engine).group(1))
h = hashlib.sha256(wasm).hexdigest()
if h != EXPECT_WASM: die(f'WASM-hash {h} wijkt af van baseline')
# Patch P1 (audio-opstart, geen DSP): optionele ctx-parameter
OLD1 = "async function kurgStartEngine({ sampleRate = 0, onStatus, onError } = {}) {"
NEW1 = "async function kurgStartEngine({ sampleRate = 0, onStatus, onError, ctx: givenCtx = null } = {}) {  // PWA-P1"
OLD2 = "  const ctx = new AudioContext(sampleRate ? { sampleRate, latencyHint: 'interactive' } : { latencyHint: 'interactive' });"
NEW2 = "  const ctx = givenCtx || new AudioContext(sampleRate ? { sampleRate, latencyHint: 'interactive' } : { latencyHint: 'interactive' });  // PWA-P1"
for o, n in ((OLD1, NEW1), (OLD2, NEW2)):
    if engine.count(o) != 1: die('patch P1 past niet op de baseline')
    engine = engine.replace(o, n)
engine += '</script>\n'
tpl = open(os.path.join(ROOT, 'pwa/template.html'), encoding='utf-8').read()
html = tpl.replace('<!--__ENGINE__-->', engine)
if os.path.isdir(OUT): shutil.rmtree(OUT)
os.makedirs(os.path.join(OUT, 'icons'))
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(html)
shutil.copy(os.path.join(ROOT, 'pwa/app.js'), OUT)
for f in os.listdir(os.path.join(ROOT, 'pwa/icons')): shutil.copy(os.path.join(ROOT, 'pwa/icons', f), os.path.join(OUT, 'icons'))
shutil.copy(os.path.join(ROOT, 'pwa/manifest.webmanifest'), OUT)
open(os.path.join(OUT, '.nojekyll'), 'w').close()
files = ['./', './index.html', './app.js', './manifest.webmanifest'] + sorted('./icons/' + f for f in os.listdir(os.path.join(OUT, 'icons')))
dig = hashlib.sha256()
for f in files[1:]: dig.update(open(os.path.join(OUT, f[2:]), 'rb').read())
ver = re.search(r'KURG_VERSION="([^"]+)"', engine).group(1)
build = f'{ver}-{dig.hexdigest()[:10]}'
sw = open(os.path.join(ROOT, 'pwa/sw.template.js'), encoding='utf-8').read().replace('__BUILD__', build).replace('__PRECACHE__', json.dumps(files))
open(os.path.join(OUT, 'sw.js'), 'w', encoding='utf-8').write(sw)
print('BUILD OK', build, 'wasm', h[:16], 'files', len(files))
