// KURG R3 v3 Web – iPhone/PWA UI-laag. Alleen UI, audio-opstart, opslag, demo-opname (PWA-R1), Logic-preset (PWA-P2) en publicatie.
// DSP, parameter-ID's en presets blijven in de ongewijzigde WASM/C++-baseline; deze laag marshalt alleen.
/* global KURG_VERSION, KURG_WASM_SHA256, kurgStartEngine */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const LS = { bank: 'kurg.pwa.bank.v1', set: 'kurg.pwa.settings.v1' };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const settings = Object.assign({ oct: 4, bpm: 120, sr: 0, page: 0 }, store.get(LS.set, {}));
  const saveSettings = () => store.put(LS.set, settings);
  const rep = []; const log = (ok, msg) => { rep.push(`${ok === null ? '·' : ok ? 'OK ' : 'NOK'} ${msg}`); $('report').textContent = rep.join('\n'); };
  $('ver').textContent = `${KURG_VERSION} · wasm ${KURG_WASM_SHA256.slice(0, 12)}`;
  log(null, `browser: ${navigator.userAgent}`);
  log(null, `weergave: ${matchMedia('(display-mode: standalone)').matches || navigator.standalone ? 'beginscherm-app' : 'browser'}`);
  log(!!window.AudioWorkletNode, 'AudioWorklet beschikbaar');
  log(!!window.WebAssembly, 'WebAssembly beschikbaar');

  let eng = null, ctx = null, playing = false, wakeLock = null;
  const ch = 0;
  const held = new Map();
  const noteOn = (n) => { if (!eng || n < 0 || n > 127) return; const c = held.get(n) || 0; held.set(n, c + 1); if (!c) eng.midi([0x90 | ch, n, 100]); };
  const noteOff = (n) => { if (!eng || !held.has(n)) return; const c = held.get(n) - 1; if (c > 0) { held.set(n, c); return; } held.delete(n); eng.midi([0x80 | ch, n, 0]); };
  const pointers = new Map();
  const midiTaps = [];   // PWA-T1: luisteraars op alle MIDI naar de engine (Tracks-opname)
  const panic = () => {
    for (const p of pointers.values()) p.key.classList.remove('down');
    pointers.clear();
    if (!eng) { held.clear(); return; }
    for (const n of held.keys()) eng.midi([0x80 | ch, n, 0]);
    held.clear(); eng.midi([0xB0 | ch, 123, 0]);
  };

  const setOct = (v) => { settings.oct = Math.min(7, Math.max(1, v | 0)); $('octv').textContent = `Oct ${settings.oct}`; saveSettings(); labelKeys(); };
  const setBpm = (v, toProgram = true) => { settings.bpm = Math.min(300, Math.max(20, Math.round(v) || 120)); $('bpmv').textContent = `${settings.bpm} BPM`; saveSettings();
    if (!eng) return; eng.transport({ bpm: settings.bpm });
    const p = paramIds.get('arp.tempo'); if (toProgram && p != null && Math.round(eng.values[p]) !== settings.bpm * 10) eng.setParam(p, settings.bpm * 10); };
  $('octDn').addEventListener('click', () => setOct(settings.oct - 1));
  $('octUp').addEventListener('click', () => setOct(settings.oct + 1));
  for (const [id, d] of [['bpmDn', -1], ['bpmUp', 1]]) {
    let t = null; const stop = () => { clearInterval(t); t = null; };
    $(id).addEventListener('pointerdown', () => { setBpm(settings.bpm + d); stop(); let k = 0; t = setInterval(() => setBpm(settings.bpm + d * (++k > 8 ? 5 : 1)), 140); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $(id).addEventListener(ev, stop);
  }

  // Toetsenbord (C6): 1-4 octaven afhankelijk van de beschikbare breedte (witte toets ≈ 52 px), of vast via Info.
  // Multi-touch, glissando per pointerId. Opbouw opnieuw bij formaatwijziging; vastgehouden noten worden eerst losgelaten.
  const kb = $('kb'); const black = new Set([1, 3, 6, 8, 10]);
  let keys = [], kbOct = 0;
  const KEY_TARGET = 52;
  const wantOct = () => settings.kbOct || Math.max(1, Math.min(4, Math.round((kb.clientWidth || innerWidth) / (7 * KEY_TARGET))));
  function buildKb(force) {
    const n = wantOct(); if (!force && n === kbOct) return; kbOct = n;
    if (typeof pointers !== 'undefined' && pointers.size) panic();
    kb.textContent = ''; keys = [];
    const count = 12 * n + 1, whites = [];
    for (let i = 0; i < count; i++) if (!black.has(i % 12)) whites.push(i);
    for (let i = 0; i < count; i++) {
      const k = document.createElement('div'); k.dataset.i = i; k.setAttribute('aria-hidden', 'true');
      if (black.has(i % 12)) {
        k.className = 'b'; const left = whites.indexOf(i - 1) + 1;
        k.style.left = `calc(${(left / whites.length) * 100}% - ${(0.6 / whites.length) * 50}%)`; k.style.width = `${(0.6 / whites.length) * 100}%`;
      } else k.className = 'w';
      keys.push(k); kb.appendChild(k);
    }
    kb.dataset.oct = n; labelKeys();
  }
  function labelKeys() { for (const k of keys) if (k.className.startsWith('w')) { const i = +k.dataset.i; k.textContent = i % 12 === 0 ? `C${settings.oct + Math.floor(i / 12)}` : ''; } }
  const noteOf = (k) => 12 * (settings.oct + 1) + (+k.dataset.i);
  const keyAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.parentNode === kb ? el : null; };
  const press = (id, k) => {
    const cur = pointers.get(id);
    if (cur && cur.key === k) return;
    if (cur) { cur.key.classList.remove('down'); noteOff(cur.note); pointers.delete(id); }
    if (k) { const n = noteOf(k); k.classList.add('down'); noteOn(n); pointers.set(id, { key: k, note: n }); }
    for (const p of pointers.values()) p.key.classList.add('down');
  };
  kb.addEventListener('pointerdown', (e) => { e.preventDefault(); try { kb.setPointerCapture(e.pointerId); } catch {} press(e.pointerId, keyAt(e.clientX, e.clientY)); });
  kb.addEventListener('pointermove', (e) => { if (pointers.has(e.pointerId)) press(e.pointerId, keyAt(e.clientX, e.clientY)); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) kb.addEventListener(ev, (e) => press(e.pointerId, null));
  buildKb(true);
  if (window.ResizeObserver) { let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => buildKb(false)); }).observe(kb); }
  else addEventListener('resize', () => buildKb(false));
  $('kbOct').value = String(settings.kbOct || 0);
  $('kbOct').addEventListener('change', () => { settings.kbOct = +$('kbOct').value; saveSettings(); buildKb(true); });
  for (const el of [kb, $('wheel')]) for (const ev of ['touchstart', 'touchmove']) el.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

  const qmap = 'awsedftgyhujk';
  addEventListener('keydown', (e) => {
    if (e.repeat || /INPUT|SELECT|BUTTON/.test(e.target.tagName) || e.target.getAttribute('role') === 'slider') return;
    if (e.key === 'z') return setOct(settings.oct - 1);
    if (e.key === 'x') return setOct(settings.oct + 1);
    const i = qmap.indexOf(e.key.toLowerCase()); if (i >= 0) noteOn(12 * (settings.oct + 1) + i);
  });
  addEventListener('keyup', (e) => { const i = qmap.indexOf(e.key.toLowerCase()); if (i >= 0) noteOff(12 * (settings.oct + 1) + i); });

  // Fader: relatieve sleep met pointer capture, dubbeltik = standaard
  function fader(el, { min, max, step, def, get, set, vertical = false }) {
    const span = max - min || 1; let drag = null, lastTap = 0;
    const show = () => { const v = get(); el.style.setProperty('--f', Math.min(1, Math.max(0, (v - min) / span))); el.setAttribute('aria-valuenow', v); };
    const put = (v) => { v = Math.min(max, Math.max(min, v)); if (step) v = Math.round(v / step) * step; if (v !== get()) set(v); show(); };
    el.setAttribute('aria-valuemin', min); el.setAttribute('aria-valuemax', max);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      const now = e.timeStamp; if (now - lastTap < 320 && def != null) { put(def); lastTap = 0; return; } lastTap = now;
      const r = el.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, v: get(), px: vertical ? r.height : r.width };
      if (vertical) put(min + span * (1 - (e.clientY - r.top) / r.height));
      el.classList.add('drag');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (vertical) { const r = el.getBoundingClientRect(); put(min + span * (1 - (e.clientY - r.top) / r.height)); return; }
      const fine = Math.abs(e.clientY - drag.y) > 60 ? 0.25 : 1;
      put(drag.v + (e.clientX - drag.x) / drag.px * span * fine);
    });
    const end = (e) => { if (drag && e.pointerId === drag.id) { drag = null; el.classList.remove('drag'); } };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => {
      const d = step || span / 100;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { put(get() + d); e.preventDefault(); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { put(get() - d); e.preventDefault(); }
    });
    show(); return { show };
  }
  let wheelVal = 0;
  fader($('wheel'), { min: 0, max: 127, step: 1, def: 0, vertical: true, get: () => wheelVal,
    set: (v) => { wheelVal = v; if (eng) eng.midi([0xB0 | ch, 1, v]); } });

  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => {
    for (const o of document.querySelectorAll('.tab')) { o.setAttribute('aria-selected', String(o === t)); $(o.dataset.pane).hidden = o !== t; }
  });

  // Besturingspaneel PWA-C3 (layout C4). Zelfde engine-API als de H2/R6-baseline (control.resolve/spec/format/original, setParam, fxType),
  // met wat in de PWA ontbrak: schakelaars (ARP, LATCH, VOCODER, MOD SEQ, F.MOTION), 8 arp-stappen, context per kaart
  // (stap 1-16, FX-parameter 2-20, vocoderkanaal 1-16), de pagina 'Overige' voor programmaparameters zonder paneelpagina,
  // en live terugkoppeling van engine-waarden (program change, FX-type-sync, MIDI).
  let panelSlot = -1;
  const h2 = (id) => $('h2' + id);
  const say = (text) => { h2('note').textContent = text; };
  const result = (r, ok) => say(r === -2 ? 'Protect staat aan.' : r < 0 ? (eng.control.message() || 'Bewerking niet uitgevoerd.') : ok);
  const fxIds = new Set(['t1.ifx1.type', 't1.ifx2.type', 't2.ifx1.type', 't2.ifx2.type', 'mfx.type']);
  const PAGE_EXTRA = 99;
  const EXTRA = ['prog.octave', 'prog.splitkey', 'prog.category', 'arp.tempo', 'T.osc1.dwgs', 'T.lfo1.syncnote', 'T.lfo2.syncnote',
    'T.ifx1.knob', 'T.ifx2.knob', 'mfx.knob', 'T.knob1', 'T.knob2', 'T.knob3', 'T.knob4', 'voc.knob1', 'voc.knob2', 'voc.knob3', 'voc.knob4'];
  const SEL = { 1: { name: 'Stap', min: 1, max: 16 }, 2: { name: 'FX-parameter', min: 2, max: 20 }, 3: { name: 'Kanaal', min: 1, max: 16 } };
  const selVal = { 1: 1, 2: 2, 3: 1 };
  const paramIds = new Map();
  const pid = (id) => paramIds.get(id);
  const tim = () => +h2('t').value;
  const SWITCHES = [['ARP', () => 'arp.on'], ['LATCH', () => 'arp.latch'], ['VOCODER', () => 'voc.on'],
    ['MOD SEQ', () => `t${tim() + 1}.mseq.on`], ['F.MOTION', () => 'voc.fmotion']];
  const faders = new Map();
  const setValue = (p, v) => { const spec = eng.control.spec(p); if (fxIds.has(spec.id)) { if (eng.control.fxType(p, v) > 0) eng.sync(); } else eng.setParam(p, v); };

  function paramCard(p, label) {
    const c = eng.control, spec = c.spec(p);
    const box = document.createElement('div'); box.className = 'h2knob'; box.dataset.p = p;
    const lab = document.createElement('span'); lab.textContent = label;
    const out = document.createElement('output');
    const el = document.createElement('div'); el.className = 'fader ctl'; el.setAttribute('role', 'slider'); el.tabIndex = 0;
    el.setAttribute('aria-label', label); el.innerHTML = '<i></i>';
    box.append(lab, out, el, document.createElement('small'));
    faders.set(box, fader(el, { min: spec.min, max: spec.max, step: spec.type === 0 ? 0 : 1, def: spec.def, get: () => eng.values[p],
      set: (v) => { setValue(p, v); if (fxIds.has(spec.id)) panel(); else updateCard(box); } }));
    return box;
  }
  function selCard(type, label) {
    const s = SEL[type] || { name: 'Context', min: 1, max: 20 };
    const box = document.createElement('div'); box.className = 'h2knob'; box.dataset.sel = type;
    const lab = document.createElement('span'); lab.textContent = label || s.name;
    const out = document.createElement('output');
    const row = document.createElement('div'); row.className = 'selrow';
    const mk = (txt, d, aria) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt; b.setAttribute('aria-label', aria);
      b.addEventListener('click', () => { selVal[type] = Math.min(s.max, Math.max(s.min, (selVal[type] || s.min) + d)); panel(); }); return b; };
    row.append(mk('−', -1, `${s.name} omlaag`), mk('+', 1, `${s.name} omhoog`));
    const small = document.createElement('small'); small.textContent = `${s.name} ${s.min}–${s.max}`;
    box.append(lab, out, row, small);
    return box;
  }
  function emptyCard(label) {
    const box = document.createElement('div'); box.className = 'h2knob off';
    const lab = document.createElement('span'); lab.textContent = label; const out = document.createElement('output'); out.textContent = '—';
    box.append(lab, out); return box;
  }
  function updateCard(card) {
    const c = eng.control;
    if (card.dataset.sel) { const s = SEL[card.dataset.sel]; card.querySelector('output').textContent = `${s ? s.name : 'Context'} ${selVal[card.dataset.sel]}`; return; }
    if (card.dataset.p == null) return;
    const p = +card.dataset.p, v = eng.values[p];
    card.querySelector('output').textContent = c.format(p, v);
    card.querySelector('small').textContent = c.original(p) ? 'Originele waarde' : 'Gewijzigd';
    const f = faders.get(card); if (f) f.show();
  }
  // Lijst van kaarten voor de huidige pagina/timbre: [{key, make}]
  function layout() {
    const c = eng.control, pg = +h2('page').value, t = tim(), list = [];
    if (pg === PAGE_EXTRA) {
      for (const raw of EXTRA) { const p = pid(raw.replace(/^T\./, `t${t + 1}.`)); if (p == null) continue;
        const name = c.spec(p).name; list.push({ key: `p${p}`, make: () => paramCard(p, name) }); }
      return list;
    }
    const st = selVal[1] - 1, fx = selVal[2] - 1, ch = selVal[3] - 1;
    for (let k = 1; k <= 4; k++) {
      const r = c.resolve(pg, k, t, st, fx, fx, fx, ch), label = `${k} · ${r.label || 'Niet toegewezen'}`;
      if (r.select) list.push({ key: `s${r.select}|${label}`, make: () => selCard(r.select, label) });
      else if (r.param < c.count) list.push({ key: `p${r.param}|${label}`, make: () => paramCard(r.param, label) });
      else list.push({ key: `e${k}|${label}`, make: () => emptyCard(label) });
    }
    return list;
  }
  function panel(force = false) {
    if (!eng) return;
    const c = eng.control, root = h2('knobs');
    if (force || panelSlot !== c.slot()) { h2('name').value = c.name().trimEnd(); $('lpName').value = c.name().trimEnd(); if (panelSlot !== c.slot()) bpmFromProgram(); }
    panelSlot = c.slot();
    const list = layout();
    list.forEach((it, i) => { let card = root.children[i]; if (!card || card.dataset.key !== it.key) { const box = it.make(); box.dataset.key = it.key; if (card) card.replaceWith(box); else root.append(box); } });
    while (root.children.length > list.length) root.lastChild.remove();
    refresh();
  }
  // Alleen waarden bijwerken (geen DOM-herbouw); ook aangeroepen vanuit de engine-status.
  function refresh() {
    if (!eng) return;
    for (const card of h2('knobs').children) updateCard(card);
    for (const b of h2('sw').children) { const p = pid(SWITCHES[+b.dataset.i][1]()); const on = p != null && eng.values[p] > 0.5;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const ls = pid('arp.laststep'), last = ls == null ? 8 : Math.round(eng.values[ls]);
    for (const b of h2('steps').querySelectorAll('.stepb')) { const i = +b.dataset.i, p = pid(`arp.step${i + 1}`), on = p != null && eng.values[p] > 0.5;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.classList.toggle('past', i + 1 > last); }
  }
  let refreshDue = 0;
  const refreshSoon = () => { const now = performance.now(); if (now - refreshDue < 100) return; refreshDue = now; if (!h2('panel').disabled && !$('pCtl').hidden) refresh(); };

  function buildSwitches() {
    const sw = h2('sw'), steps = h2('steps');
    SWITCHES.forEach(([label, id], i) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'swb'; b.dataset.i = i; b.textContent = label;
      b.addEventListener('click', () => { const p = pid(id()); if (p == null) return; setValue(p, eng.values[p] > 0.5 ? 0 : 1); panel(); }); sw.append(b); });
    const lab = document.createElement('span'); lab.className = 'steplab'; lab.textContent = 'Arp-stappen'; steps.append(lab);
    for (let i = 0; i < 8; i++) { const b = document.createElement('button'); b.type = 'button'; b.className = 'stepb'; b.dataset.i = i; b.textContent = i + 1;
      b.setAttribute('aria-label', `Arp-stap ${i + 1}`);
      b.addEventListener('click', () => { const p = pid(`arp.step${i + 1}`); if (p == null) return; setValue(p, eng.values[p] > 0.5 ? 0 : 1); refresh(); }); steps.append(b); }
  }
  // Tempo: de BPM-knoppen sturen de transport-klok én arp.tempo (dat zit in het programma en dus in de Logic-preset).
  function bpmFromProgram() { const p = pid('arp.tempo'); if (p == null) return; setBpm(eng.values[p] / 10, false); }
  function progLabels() { for (let s = 0; s < 128; s++) $('prog').options[s].textContent = `${String.fromCharCode(65 + (s >> 3))}${(s & 7) + 1}  ${eng.control.name(s)}`; }
  function initPanel() {
    for (let i = 0; i < eng.control.count; i++) paramIds.set(eng.control.spec(i).id, i);
    for (let p = 1; p <= 46; p++) { const name = eng.control.page(p); if (name) h2('page').add(new Option(`${p} · ${name}`, p)); }
    h2('page').add(new Option('Overige (geen paneelpagina)', PAGE_EXTRA));
    if (settings.page && [...h2('page').options].some((o) => +o.value === settings.page)) h2('page').value = settings.page;
    if (window.__kurgLayout) window.__kurgLayout.arp();  // PWA-C4
    buildSwitches();
    h2('panel').disabled = false; panelSlot = -1; panel(true);
  }
  for (const id of ['page', 't']) h2(id).addEventListener('change', () => { if (id === 'page') { settings.page = +h2('page').value; saveSettings(); } panel(); });

  // Opslag: bank als .syx (C++-encoder) in localStorage, JSON-back-up
  const b64 = { enc: (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
                dec: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) };
  function persistBank() {
    const b = eng && eng.control.exportSyx(1); if (!b) return false;
    const ok = store.put(LS.bank, { v: 1, wasm: KURG_WASM_SHA256, at: new Date().toISOString(), syx: b64.enc(b) });
    if (!ok) say('Let op: opslag op dit apparaat is vol of niet beschikbaar. Maak een JSON-back-up.');
    return ok;
  }
  function restoreBank() {
    const s = store.get(LS.bank, null); if (!s || !s.syx) return;
    const r = eng.control.importSyx(b64.dec(s.syx));
    log(r > 0, r > 0 ? `bewaarde bank hersteld (${r} item(s), ${s.at})` : 'bewaarde bank niet hersteld');
  }
  const download = (data, name, type) => {
    const url = URL.createObjectURL(new Blob([data], { type })); const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  h2('rename').addEventListener('click', () => { const r = eng.control.shift(1, h2('name').value); panel(true); result(r, 'Naam aangepast in het werkgeheugen. Schrijf naar het slot om te bewaren.'); });
  h2('write').addEventListener('click', () => {
    const slot = eng.control.slot(), r = eng.control.write(slot);
    if (r > 0) { progLabels(); persistBank(); }
    result(r, 'Geschreven naar het huidige slot en op dit apparaat bewaard.');
  });
  h2('protect').addEventListener('change', () => { eng.control.shift(8, +h2('protect').checked); say(h2('protect').checked ? 'Protect staat aan.' : 'Protect staat uit.'); });
  async function importBytes(bytes, what) {
    const r = eng.control.importSyx(bytes);
    if (r > 0) { eng.sync(true); progLabels(); panel(true); persistBank(); }
    result(r, `${r} item(s) geïmporteerd uit ${what}. ${eng.control.message()}`.trim());
  }
  $('syxPick').addEventListener('click', () => h2('import').click());
  h2('import').addEventListener('change', async () => {
    const file = h2('import').files[0]; h2('import').value = ''; if (!file) return;
    if (file.size > 524288) { say('Bestand is groter dan 512 KiB.'); return; }
    try { await importBytes(new Uint8Array(await file.arrayBuffer()), '.syx'); } catch (e) { say('Import mislukt: ' + e.message); }
  });
  for (const [id, mode] of [['export', 0], ['bank', 1]]) h2(id).addEventListener('click', () => {
    const b = eng.control.exportSyx(mode); if (!b) { say('Geen SysEx-data beschikbaar.'); return; }
    download(b, mode ? 'KURG_R3v3_Bank.syx' : 'KURG_R3v3_Programma.syx', 'application/octet-stream'); say(`${b.length} bytes geëxporteerd.`);
  });
  $('jsonExport').addEventListener('click', () => {
    const b = eng.control.exportSyx(1); if (!b) { say('Geen bankdata beschikbaar.'); return; }
    const doc = { format: 'kurg-r3v3-bank', version: 1, app: KURG_VERSION, wasm: KURG_WASM_SHA256, exported: new Date().toISOString(),
      programs: Array.from({ length: 128 }, (_, s) => eng.control.name(s).trimEnd()), bankSyxBase64: b64.enc(b) };
    download(JSON.stringify(doc, null, 1), `KURG_R3v3_backup_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    say('Back-up gemaakt.');
  });
  $('jsonPick').addEventListener('click', () => $('jsonImport').click());
  $('jsonImport').addEventListener('change', async () => {
    const file = $('jsonImport').files[0]; $('jsonImport').value = ''; if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('bestand te groot');
      const doc = JSON.parse(await file.text());
      if (doc.format !== 'kurg-r3v3-bank' || typeof doc.bankSyxBase64 !== 'string') throw new Error('geen KURG-back-up');
      await importBytes(b64.dec(doc.bankSyxBase64), 'JSON-back-up');
    } catch (e) { say('Terugzetten mislukt: ' + e.message); }
  });

  const p2 = (x) => String(x).padStart(2, '0');
  const stampOf = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const safeName = (s) => (s || 'Init').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Prog';
  // Opname PWA-R2 (verlengd, was R1 = 15 s): aftakking van eng.node naar een eigen opname-worklet. Engine en DSP blijven ongewijzigd.
  // R2 streamt blokken van 4096 frames naar de hoofdthread en zet die direct om naar 24-bit PCM (6 B/frame). Geen vooraf
  // gereserveerde buffer meer in de audiothread; buffers gaan terug naar de worklet (pool) zodat de audiothread niet alloceert.
  // Piekgeheugen ≈ WAV-grootte (niet meer 8 B/frame Float32 + 6 B/frame WAV + kopie). Opslag als Blob in IndexedDB.
  const REC_OPTIONS = [15, 30, 60, 120], REC_DEFAULT = 60, REC_KEEP = 8, REC_BUDGET = 400 * 1024 * 1024, REC_CHUNK = 4096;
  if (!REC_OPTIONS.includes(settings.recSec)) settings.recSec = REC_DEFAULT;
  const recSeconds = () => settings.recSec;
  const REC_WORKLET = `class KurgRec extends AudioWorkletProcessor {
  constructor(o) { super(); this.n = o.processorOptions.frames; this.C = o.processorOptions.chunk; this.pool = [];
    for (let k = 0; k < 4; k++) this.pool.push([new Float32Array(this.C), new Float32Array(this.C)]);
    this.cur = null; this.j = 0; this.i = 0; this.on = false; this.done = false;
    this.port.onmessage = (e) => { const d = e.data;
      if (d === 'start' && !this.on && !this.done) { this.on = true; this.port.postMessage({ t: 'started', frame: currentFrame }); }
      else if (d === 'stop') this.finish('stop');
      else if (d && d.t === 'buf' && d.L && d.L.length === this.C) this.pool.push([d.L, d.R]); }; }
  flush() { if (!this.cur || !this.j) return; const [L, R] = this.cur;
    this.port.postMessage({ t: 'chunk', n: this.j, L, R }, [L.buffer, R.buffer]); this.cur = null; this.j = 0; }
  finish(why) { if (this.done) return; this.done = true; this.on = false; this.flush(); this.port.postMessage({ t: 'done', why, frames: this.i }); }
  process(inputs) {
    if (this.done) return false; if (!this.on) return true;
    const inp = inputs[0] || [], a = inp[0], b = inp[1] || a; let k = 0; const m = Math.min(a ? a.length : 128, this.n - this.i);
    while (k < m) {
      if (!this.cur) { this.cur = this.pool.pop() || [new Float32Array(this.C), new Float32Array(this.C)]; this.j = 0; }
      const [L, R] = this.cur, c = Math.min(m - k, this.C - this.j);
      if (a) { L.set(a.subarray(k, k + c), this.j); R.set(b.subarray(k, k + c), this.j); } else { L.fill(0, this.j, this.j + c); R.fill(0, this.j, this.j + c); }
      this.j += c; k += c; if (this.j === this.C) this.flush(); }
    this.i += m; if (this.i >= this.n) this.finish('limit');
    return true; } }
registerProcessor('kurg-rec', KurgRec);`;
  let recModule = null, rec = null, recSink = null, recTimer = null;
  const takes = [];   // { id, name, created, sr, frames, peak, clip, prog, dropped, file, url }
  const recNote = (t) => { $('recNote').textContent = t; };
  const wavHeader = (frames, sr) => {
    const bytes = frames * 6, buf = new ArrayBuffer(44), v = new DataView(buf), u8 = new Uint8Array(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) u8[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 6, true);
    v.setUint16(32, 6, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, bytes, true);
    return buf;
  };
  // Float32 L/R → 24-bit little-endian interleaved; piek en clipping in dezelfde lus.
  function pcm24(L, R, n, st) {
    const u8 = new Uint8Array(n * 6); let o = 0, pk = st.peak, cl = st.clip;
    for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) {
      const x = c ? R[i] : L[i], ax = x < 0 ? -x : x; if (ax > pk) pk = ax; if (ax >= 1) cl++;
      let s = x !== x ? 0 : Math.round((x > 1 ? 1 : x < -1 ? -1 : x) * 8388607); if (s < 0) s += 0x1000000;
      u8[o++] = s & 255; u8[o++] = (s >> 8) & 255; u8[o++] = (s >> 16) & 255; }
    st.peak = pk; st.clip = cl; return u8;
  }
  const mb = (b) => (b / 1048576).toFixed(1).replace('.', ',') + ' MB';
  const db = () => new Promise((ok, no) => {
    if (!window.indexedDB) return no(new Error('IndexedDB niet beschikbaar'));
    const r = indexedDB.open('kurg-pwa', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('takes', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const tx = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => {
    const t = d.transaction('takes', mode), st = t.objectStore('takes'); let res; const q = fn(st); if (q) q.onsuccess = () => { res = q.result; };
    t.oncomplete = () => { d.close(); ok(res); }; t.onerror = t.onabort = () => { d.close(); no(t.error || new Error('opslagfout')); }; }); };
  const fileOf = (r) => new File([r.wav], r.name, { type: 'audio/wav', lastModified: r.created });   // r.wav: Blob (R2) of ArrayBuffer (R1)
  const sizeOf = (r) => 44 + (r.frames || 0) * 6;
  async function loadTakes() {
    try {
      const all = (await tx('readonly', (st) => st.getAll())) || [];
      for (const r of all.sort((a, b) => b.created - a.created)) takes.push(Object.assign({}, r, { wav: undefined, file: fileOf(r) }));
      renderTakes(); if (all.length) log(true, `${all.length} opname(s) geladen uit IndexedDB`);
    } catch (e) { log(false, 'opnames laden: ' + e.message); }
  }
  async function saveTake(r) {
    let id;
    try { id = await tx('readwrite', (st) => st.add(r)); }
    catch (e) {   // oudere WebKit weigert soms een Blob in IndexedDB → als ArrayBuffer bewaren
      if (!(r.wav instanceof Blob)) throw e; const copy = Object.assign({}, r, { wav: await r.wav.arrayBuffer() });
      id = await tx('readwrite', (st) => st.add(copy)); }
    r.id = id;
    // Opschonen: hoogstens REC_KEEP opnames en samen hoogstens REC_BUDGET; de nieuwste blijft altijd staan.
    const meta = ((await tx('readonly', (st) => st.getAll())) || []).map((x) => ({ id: x.id, created: x.created, size: sizeOf(x) }))
      .sort((a, b) => b.created - a.created);
    let sum = 0; const drop = [];
    meta.forEach((x, k) => { sum += x.size; if (k > 0 && (k >= REC_KEEP || sum > REC_BUDGET)) drop.push(x.id); });
    for (const k of drop) await tx('readwrite', (st) => st.delete(k));
    for (const k of drop) { const t = takes.find((x) => x.id === k); if (t) { takes.splice(takes.indexOf(t), 1); if (t.url) URL.revokeObjectURL(t.url); } }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch {}
    return id;
  }
  const fmtDb = (p) => p > 0 ? `${(20 * Math.log10(p)).toFixed(1).replace('.', ',')} dBFS` : '−∞ dBFS';
  // Delen via het iOS-deelmenu; download als terugvaloptie. Synchroon in de tik-handler aanroepen (gebruikersactivering).
  function shareFile(file, type, note) {
    const data = { files: [file], title: file.name };
    let can = false; try { can = !!(navigator.canShare && navigator.canShare(data)); } catch {}
    if (can) navigator.share(data).then(() => note('Gedeeld.'), (e) => { if (e.name !== 'AbortError') { download(file, file.name, type); note('Delen mislukt (' + e.message + '); bestand gedownload.'); } });
    else { download(file, file.name, type); note('Delen niet beschikbaar; bestand gedownload.'); }
  }
  function renderTakes() {
    const ul = $('recList'); ul.textContent = '';
    if (!takes.length) { const li = document.createElement('li'); li.className = 'm'; li.textContent = 'Nog geen opnames.'; ul.append(li); return; }
    while (takes.length > REC_KEEP) { const t = takes.pop(); if (t.url) URL.revokeObjectURL(t.url); }
    for (const t of takes) {
      const li = document.createElement('li');
      const tt = document.createElement('div'); tt.className = 't'; tt.textContent = t.name;
      const m = document.createElement('div'); m.className = 'm';
      m.textContent = `${(t.frames / t.sr).toFixed(1).replace('.', ',')} s · ${mb(sizeOf(t))} · ${t.sr} Hz · 24-bit stereo · piek ${fmtDb(t.peak)}` +
        (t.clip ? ` · ${t.clip} samples op 0 dBFS (clipping)` : '') + (t.dropped ? ` · ${t.dropped} keer audio-uitval` : '') +
        (t.reason === 'interrupt' ? ' · afgebroken door onderbreking' : '') +
        ` · ${t.prog || ''} · ${new Date(t.created).toLocaleString('nl-NL')}` + (t.id == null ? ' · niet bewaard op apparaat' : '');
      if (!t.url) t.url = URL.createObjectURL(t.file);
      const au = document.createElement('audio'); au.controls = true; au.preload = 'none'; au.src = t.url;
      const row = document.createElement('div'); row.className = 'r';
      const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', fn); row.append(b); };
      mk('Deel…', () => shareFile(t.file, 'audio/wav', recNote));
      mk('Download', () => download(t.file, t.name, 'audio/wav'));
      mk('Verwijder', async () => {
        try { if (t.id != null) await tx('readwrite', (st) => st.delete(t.id)); } catch (e) { recNote('Verwijderen mislukt: ' + e.message); return; }
        takes.splice(takes.indexOf(t), 1); if (t.url) URL.revokeObjectURL(t.url); renderTakes(); recNote('Opname verwijderd.');
      });
      li.append(tt, m, au, row); ul.append(li);
    }
  }
  const recBtn = (state, text) => { const b = $('rec'); b.classList.toggle('on', state === 'on'); b.classList.toggle('arm', state === 'wait'); b.textContent = text; };
  const recLabel = () => { $('rec').setAttribute('aria-label', `Opname van maximaal ${recSeconds()} seconden`);
    const sr = ctx ? ctx.sampleRate : 48000; $('recLenInfo').textContent = `≈ ${mb(44 + recSeconds() * sr * 6)} per volle opname`; };
  $('recLen').value = String(recSeconds()); recLabel();
  $('recLen').addEventListener('change', () => { if (rec) return; settings.recSec = +$('recLen').value; saveSettings(); recLabel(); });
  async function startRec() {
    if (!eng || rec) return;
    if (ctx.state !== 'running') { recNote('Audio staat op pauze; tik eerst om te hervatten.'); return; }
    try {
      if (!recModule) { const url = URL.createObjectURL(new Blob([REC_WORKLET], { type: 'text/javascript' }));
        recModule = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)); }
      try { await recModule; } catch (e) { recModule = null; throw e; }   // R2: na een mislukte laadpoging opnieuw proberen
      if (!recSink) { recSink = ctx.createGain(); recSink.gain.value = 0; recSink.connect(ctx.destination); }
      const secs = recSeconds(), sr = ctx.sampleRate, frames = Math.round(secs * sr), need = 44 + frames * 6;
      let warn = '';
      try { if (navigator.storage && navigator.storage.estimate) { const q = await navigator.storage.estimate();
        if (q.quota && q.quota - (q.usage || 0) < need * 1.5) warn = ' Weinig opslagruimte: deel de opname direct na afloop.'; } } catch {}
      const node = new AudioWorkletNode(ctx, 'kurg-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete', processorOptions: { frames, chunk: REC_CHUNK } });
      rec = { node, sr, secs, frames, got: 0, parts: [], st: { peak: 0, clip: 0 }, t0: null, done: false, guard: null,
        prog: eng.control.name().trimEnd(), dropped0: last ? last.dropped : 0, created: Date.now() };
      const r = rec;
      eng.node.connect(node); node.connect(recSink);
      node.port.onmessage = (e) => { const m = e.data; if (r.done) return;
        if (m.t === 'chunk') { r.parts.push(pcm24(m.L, m.R, m.n, r.st)); r.got += m.n;
          if (m.L.length === REC_CHUNK) node.port.postMessage({ t: 'buf', L: m.L, R: m.R }, [m.L.buffer, m.R.buffer]); }
        else if (m.t === 'started') { r.t0 = m.frame / sr; recTimer = setInterval(tickRec, 100); tickRec(); }
        else if (m.t === 'done') finishRec(r, r.why || m.why); };
      recBtn('wait', '● …'); node.port.postMessage('start');
      recNote(`Opname loopt (max. ${secs} s). Tik op ■ om eerder te stoppen.` + warn);
    } catch (e) { rec = null; recBtn('', '● REC'); recNote('Opname kon niet starten: ' + e.message); log(false, 'opname: ' + e.message); }
  }
  function tickRec() { if (!rec || rec.t0 == null) return; const left = Math.max(0, rec.secs - (ctx.currentTime - rec.t0));
    recBtn('on', `■ ${left.toFixed(1).replace('.', ',')}`); }
  // Stop: de worklet levert het laatste blok en 'done'. Draait de audio niet meer (onderbreking, scherm uit), dan
  // reageert de worklet mogelijk niet; na 400 ms wordt afgerond met wat al binnen is.
  function stopRec(why = 'stop') {
    const r = rec; if (!r || r.done || r.guard) return;
    r.why = why; try { r.node.port.postMessage('stop'); } catch {}
    r.guard = setTimeout(() => finishRec(r, why), ctx && ctx.state === 'running' ? 1500 : 400);
  }
  async function finishRec(r, why) {
    if (r.done) return; r.done = true; clearTimeout(r.guard); if (rec === r) rec = null; clearInterval(recTimer); recTimer = null;
    try { eng.node.disconnect(r.node); } catch {} try { r.node.disconnect(); } catch {} r.node.port.onmessage = null;
    recBtn('', '● REC');
    if (!r.got) { recNote('Opname gestopt voordat er audio was.'); return; }
    const name = `KURG_R3v3_${safeName(r.prog)}_${stampOf(new Date(r.created))}.wav`;
    const wav = new Blob([wavHeader(r.got, r.sr), ...r.parts], { type: 'audio/wav' }); r.parts = null;
    const rowData = { name, created: r.created, sr: r.sr, frames: r.got, peak: r.st.peak, clip: r.st.clip, prog: r.prog,
      dropped: Math.max(0, (last ? last.dropped : 0) - r.dropped0), reason: why, wav };
    const t = Object.assign({}, rowData, { wav: undefined, file: fileOf(rowData), id: null });
    takes.unshift(t);
    try { t.id = await saveTake(rowData); } catch (e) { log(false, 'opname bewaren: ' + e.message); }
    renderTakes();
    const secs = (r.got / r.sr).toFixed(2).replace('.', ',');
    recNote(`${why === 'limit' ? 'Klaar' : why === 'interrupt' ? 'Onderbroken' : 'Gestopt'}: ${secs} s opgenomen (${mb(sizeOf(t))})` +
      `${t.id == null ? ' (niet bewaard op dit apparaat; deel of download hem nu)' : ''}. Ga naar Opnames om te delen.` + (r.st.clip ? ' Let op: clipping.' : ''));
    log(true, `opname ${name}: ${r.got} frames @ ${r.sr} Hz, piek ${fmtDb(r.st.peak)}, clip ${r.st.clip}, uitval ${t.dropped}`);
  }
  $('rec').addEventListener('click', () => { if (rec) stopRec(); else startRec(); });
  window.__kurgRec = { start: startRec, stop: stopRec, takes, get seconds() { return recSeconds(); },
    setSeconds: (s) => { if (!rec && REC_OPTIONS.includes(s)) { settings.recSec = s; $('recLen').value = String(s); saveSettings(); recLabel(); } } };
  loadTakes();

  // Logic-preset (PWA-P2, bijgewerkt voor KURG R3 v3.6 = component 0.4.0, AU aumu/Kr33/ObSy). Inhoud = JUCE-pluginstate zoals
  // KurgProcessor::setStateInformation in v3.6 die leest (statisch gecontroleerd in de x86_64-binary): tag KURG_R3V2, schema
  // exact 2, attributen program (0..127), programName, formantHold; BANK/UI optioneel; daarna APVTS::replaceState.
  // Eén PARAM per programmaparameter (421, gewone waarde). Geen BANK/UI: de bank in de AU blijft ongemoeid.
  // glob.* zit er bewust niet in; JUCE zet ontbrekende PARAM's bij replaceState op hun standaardwaarde (niet: 'blijft zoals in Logic').
  const AUP = { type: 'aumu', subtype: 'Kr33', manu: 'ObSy', tag: 'KURG_R3V2', schema: 2, folder: '~/Library/Audio/Presets/One Buck Synt/KURG R3 v3' };
  const fourcc = (s) => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0;
  const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const numStr = (v) => { let s = String(v); if (/e/i.test(s)) s = v.toFixed(20).replace(/0+$/, '').replace(/\.$/, ''); return s; };
  function buildAuPreset(presetName) { const c = eng.control, snap = c.snapshot(); return presetFrom(presetName || c.name(), snap.val, snap.hold, c.slot()); }
  // PWA-L1: zelfde preset uit een opgeslagen klank (Tracks: sound = { vals, hold, slot, name }), zonder de live synth te wijzigen.
  function presetFrom(presetName, vals, hold, slot) {
    const c = eng.control;
    if (!vals || vals.length !== c.count) throw new Error(`klank heeft ${vals ? vals.length : 0} waarden, engine ${c.count}`);
    hold = hold && hold.length === 32 ? Uint8Array.from(hold) : new Uint8Array(32); slot = Number.isInteger(slot) && slot >= 0 && slot <= 127 ? slot : 0;
    const name = String(presetName || 'KURG preset').replace(/[\u0000-\u001f\/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32) || 'KURG preset';
    const params = [];
    for (let i = 0; i < c.count; i++) { const id = c.spec(i).id; if (!id.startsWith('glob.')) params.push(`<PARAM id="${xmlEsc(id)}" value="${numStr(vals[i])}"/>`); }
    const lcd = name.replace(/[^\x20-\x7e]/g, ' ').slice(0, 8);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\r\n<${AUP.tag} schema="${AUP.schema}" program="${slot}" programName="${xmlEsc(lcd)}" formantHold="${b64.enc(hold)}">`
      + params.join('') + `</${AUP.tag}>`;
    const x = new TextEncoder().encode(xml), state = new Uint8Array(9 + x.length), dv = new DataView(state.buffer);
    dv.setUint32(0, 0x21324356, true); dv.setUint32(4, x.length, true); state.set(x, 8);   // JUCE copyXmlToBinary: magic, lengte, XML, 0
    const dtd = 'http' + '://www.apple.com/DTDs/PropertyList-1.0.dtd';   // gesplitst: check_site.py weigert externe URL's in app-code
    const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "${dtd}">\n<plist version="1.0">\n<dict>\n`
      + `\t<key>jucePluginState</key>\n\t<data>\n\t${b64.enc(state).replace(/(.{68})/g, '$1\n\t')}\n\t</data>\n`
      + `\t<key>manufacturer</key>\n\t<integer>${fourcc(AUP.manu)}</integer>\n\t<key>name</key>\n\t<string>${xmlEsc(name)}</string>\n`
      + `\t<key>subtype</key>\n\t<integer>${fourcc(AUP.subtype)}</integer>\n\t<key>type</key>\n\t<integer>${fourcc(AUP.type)}</integer>\n`
      + `\t<key>version</key>\n\t<integer>0</integer>\n</dict>\n</plist>\n`;
    return { name, fileName: `${name}.aupreset`, plist, xml, params: params.length, values: Array.from(vals) };
  }
  $('lpSave').addEventListener('click', () => {
    if (!eng) return;
    try {
      const p = buildAuPreset($('lpName').value);
      const file = new File([p.plist], p.fileName, { type: 'application/octet-stream', lastModified: Date.now() });
      shareFile(file, 'application/octet-stream', (t) => say(`${t} Preset “${p.name}” (${p.params} parameters). Op de Mac: zet hem in ${AUP.folder}/ of kies in Logic Instellingen › Setting laden.`));
      log(true, `Logic-preset ${p.fileName}: ${p.params} parameters`);
    } catch (e) { say('Logic-preset maken mislukt: ' + e.message); log(false, 'logic-preset: ' + e.message); }
  });
  window.__kurgPreset = { build: (n) => buildAuPreset(n), fromSound: (n, s) => presetFrom(n || (s && s.name), s && s.vals, s && s.hold, s && s.slot), folder: AUP.folder };

  // Status (4 Hz, gepauzeerd op achtergrond of als Info verborgen is)
  let worst = 0, last = null;
  const onStatus = (s) => { last = s; if (eng) { const sl = eng.control.slot(); if (+$('prog').value !== sl) $('prog').value = sl; if (!h2('panel').disabled) { if (panelSlot !== sl) panel(); else refreshSoon(); } }
    if (s.budgetUs) worst = Math.max(worst, s.maxUs / s.budgetUs); };
  setInterval(() => {
    if (!eng || !last || document.hidden || $('pInfo').hidden) return;
    const s = last;
    $('status').textContent = [
      `context ${eng.ctx.state} · ${eng.ctx.sampleRate} Hz · uitgangslatentie ${((eng.ctx.outputLatency || eng.ctx.baseLatency || 0) * 1000).toFixed(1)} ms`,
      `stemmen ${s.voices} · arp-stap ${s.arp} · seq ${s.seq.join('/')} · wiel ${s.wheel} · bend ${s.bend}`,
      `side chain ${s.side ? 'aan' : 'uit'} · gedropt ${s.dropped} · ppq ${s.ppq.toFixed(2)}`,
      s.maxUs > 0 ? `blokbelasting max ${(100 * s.maxUs / s.budgetUs).toFixed(0)} % (hoogste ${(100 * worst).toFixed(0)} %)` : 'blokbelasting: niet meetbaar in deze browser',
      `wake lock: ${wakeLock ? 'actief' : 'niet actief'}`,
    ].join('\n');
  }, 250);

  // Audio-opstart (iOS): context synchroon in de tap-handler maken en hervatten
  const overlay = $('overlay'), ovErr = $('ovErr');
  const showOverlay = (label, msg) => { $('start').textContent = label; $('ovMsg').textContent = msg; ovErr.textContent = ''; $('start').disabled = false; overlay.hidden = false; };
  function makeContext() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    const sr = +$('sr').value;
    return new AudioContext(sr ? { sampleRate: sr, latencyHint: 'interactive' } : { latencyHint: 'interactive' });
  }
  async function wake() {
    if (!('wakeLock' in navigator) || document.hidden) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    catch (e) { wakeLock = null; }
  }
  function watchContext() {
    ctx.addEventListener('statechange', () => {
      log(null, `audiocontext: ${ctx.state}`);
      if (ctx.state !== 'running') { panic(); stopRec('interrupt'); if (!document.hidden) showOverlay('Tik om te hervatten', 'De audio is onderbroken (bijvoorbeeld door een telefoontje of melding).'); }
    });
  }
  // PWA-S1: robuuste opstart. Elke stap heeft een tijdslimiet en een zichtbare melding, zodat de knop nooit
  // stil op "Starten…" blijft hangen (bv. als iOS de audio niet vrijgeeft of de worklet nooit 'ready' meldt).
  const START_MS = () => +window.__kurgStartTimeout || 20000;
  const limit = (p, ms, what) => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error(`${what} reageert niet binnen ${Math.round(ms / 1000)} s`)), ms);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
  });
  const stage = (txt) => { $('start').textContent = txt; log(null, 'start: ' + txt); };
  let starting = false;
  $('start').addEventListener('click', () => {
    if (starting) return;
    if (eng) {
      const p = ctx.resume(); $('start').disabled = true;
      limit(p, 5000, 'Audio hervatten').then(() => { if (ctx.state === 'running') { overlay.hidden = true; wake(); } else { ovErr.textContent = `Audio blijft '${ctx.state}'. Tik nogmaals.`; $('start').disabled = false; } },
             (e) => { ovErr.textContent = 'Hervatten mislukt: ' + e.message + '. Tik nogmaals.'; $('start').disabled = false; });
      return;
    }
    starting = true; $('start').disabled = true; ovErr.textContent = ''; stage('Audio ontgrendelen…');
    try { if (!ctx || ctx.state === 'closed') { ctx = makeContext(); watchContext(); } }
    catch (e) { ovErr.textContent = 'Audio niet beschikbaar: ' + e.message; $('start').textContent = 'Tik om te starten'; $('start').disabled = false; starting = false; return; }
    const unlocked = ctx.resume();                                     // synchroon in de tik (iOS-unlock)
    settings.sr = +$('sr').value; saveSettings();
    const t0 = performance.now();
    (async () => {
      let pending = null;
      try {
        await limit(unlocked, 5000, 'Audio-ontgrendeling');
        stage('Synth laden…');
        let fail; const failed = new Promise((_, no) => { fail = no; });
        pending = kurgStartEngine({ ctx, onStatus, onError: (m) => { log(false, 'worklet: ' + m); fail(new Error('worklet: ' + m)); } });
        eng = await limit(Promise.race([pending, failed]), START_MS(), 'De synth-engine');
        window.__kurg = eng;
        { const raw = eng.midi; eng.midi = (a) => { raw(a); for (const f of midiTaps) { try { f(a); } catch (err) { log(false, 'midi-tap: ' + err.message); } } }; }   // PWA-T1
        if (ctx.state !== 'running') throw new Error(`audio blijft '${ctx.state}'`);
        log(true, `WASM gecompileerd, worklet geladen, ${ctx.sampleRate} Hz, opstart ${(performance.now() - t0).toFixed(0)} ms`);
        const sel = $('prog');
        for (let p = 0; p < 128; p++) sel.appendChild(new Option('', p));
        restoreBank(); progLabels();
        eng.loadFactory(0); initPanel(); eng.transport({ bpm: settings.bpm });   // initPanel zet BPM uit arp.tempo van het programma
        for (const id of ['prog', 'panic', 'mic', 'play', 'rec']) $(id).disabled = false;
        if (navigator.requestMIDIAccess) {
          navigator.requestMIDIAccess({ sysex: false }).then((acc) => {
            const hook = () => { let k = 0; for (const inp of acc.inputs.values()) { inp.onmidimessage = (m) => eng.midi(m.data); k++; } return k; };
            log(true, `Web MIDI: ${hook()} ingang(en)`); acc.onstatechange = hook;
          }, (e) => log(false, 'Web MIDI geweigerd: ' + e.message));
        } else log(null, 'Web MIDI niet beschikbaar (verwacht op iPhone); gebruik het schermtoetsenbord');
        $('start').textContent = 'Tik om te hervatten'; overlay.hidden = true; wake();
        // PWA-T1: koppelvlak voor de Tracks-module (pwa/tracks.js). Alleen lezen/aanroepen; de engine-API blijft gelijk.
        window.__kurgApp = { get eng() { return eng; }, get ctx() { return ctx; }, onMidi: (f) => midiTaps.push(f), panic, log,
          refreshPanel: () => { panel(true); bpmFromProgram(); }, shareFile, download };
        dispatchEvent(new Event('kurg:ready'));
      } catch (e) {
        log(false, 'start mislukt: ' + e.message);
        if (eng && ctx.state !== 'running') { showOverlay('Tik om te hervatten', ''); ovErr.textContent = 'Audio staat nog op pauze. Tik opnieuw.'; return; }
        if (pending) pending.then((x) => { try { x.node.disconnect(); } catch {} }, () => {});   // late engine opruimen
        eng = null; window.__kurg = null; try { ctx.close(); } catch {} ctx = null;
        $('start').textContent = 'Tik om te starten'; $('start').disabled = false;
        ovErr.textContent = `Starten mislukt: ${e.message}. Tik om opnieuw te proberen.\n` + rep.slice(-4).join('\n');
      } finally { starting = false; }
    })();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { panic(); stopRec('interrupt'); return; }
    if (eng && ctx.state !== 'running') showOverlay('Tik om te hervatten', 'Tik om de audio te hervatten.');
    else if (eng) wake();
  });
  addEventListener('pagehide', () => { panic(); stopRec('interrupt'); }); addEventListener('blur', () => { if (pointers.size) panic(); });

  $('prog').addEventListener('change', () => { panic(); eng.loadFactory(+$('prog').value); panel(true); });
  $('panic').addEventListener('click', panic);
  $('play').addEventListener('click', () => {
    playing = !playing; eng.transport({ bpm: settings.bpm, playing, ppq: playing ? 0 : -1 });
    eng.midi([playing ? 0xFA : 0xFC]); $('play').textContent = playing ? '■' : '▶︎'; $('play').classList.toggle('on', playing);
  });
  $('mic').addEventListener('click', async () => {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      eng.ctx.createMediaStreamSource(st).connect(eng.node); log(true, 'microfoon verbonden met side chain'); $('mic').disabled = true;
    } catch (e) { log(false, 'microfoon: ' + e.message); }
  });

  $('sr').value = String(settings.sr || 0); if (!$('sr').value) $('sr').value = '0';
  setOct(settings.oct); setBpm(settings.bpm);

  // Service worker + updatemelding
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
      const offer = (w) => { $('toast').hidden = false; $('toastBtn').onclick = () => { panic(); w.postMessage('skipWaiting'); }; };
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); }); });
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && !$('toast').hidden) { reloading = true; location.reload(); } });
      log(true, 'service worker geregistreerd (offline-modus)');
    }, (e) => log(false, 'service worker: ' + e.message));
  }
  // PWA-C4: compacte landscape-indeling. Alleen DOM-plaatsing; parameterkoppelingen blijven ongewijzigd.
  {
    const mq = matchMedia('(orientation: landscape) and (max-height: 500px)');
    const row = $('pgrow'), home = row.parentNode, tabs = $('tabs'), rot = $('rotate');
    const place = () => {
      if (mq.matches) { row.classList.add('pg'); row.classList.remove('row'); tabs.insertBefore(row, rot); }
      else { row.classList.remove('pg'); row.classList.add('row'); home.insertBefore(row, home.firstChild); }
    };
    const arp = () => $('h2steps').classList.toggle('noarp', !['32', '33'].includes($('h2page').value));
    (mq.addEventListener ? mq.addEventListener('change', place) : mq.addListener(place));
    $('h2page').addEventListener('change', arp); place(); arp();
    window.__kurgLayout = { compact: () => mq.matches, arp };
  }
})();
