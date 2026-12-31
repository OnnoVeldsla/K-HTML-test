// KURG R3 v3 Web – iPhone/PWA UI-laag (feature/pwa-pages). Alleen UI, audio-opstart, opslag en publicatie.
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
  const held = new Map();        // note -> aantal bronnen (pointers/toetsen)
  const noteOn = (n) => { if (!eng || n < 0 || n > 127) return; const c = held.get(n) || 0; held.set(n, c + 1); if (!c) eng.midi([0x90 | ch, n, 100]); };
  const noteOff = (n) => { if (!eng || !held.has(n)) return; const c = held.get(n) - 1; if (c > 0) { held.set(n, c); return; } held.delete(n); eng.midi([0x80 | ch, n, 0]); };
  const pointers = new Map();    // pointerId -> {key, note}
  const panic = () => {
    for (const p of pointers.values()) p.key.classList.remove('down');
    pointers.clear();
    if (!eng) { held.clear(); return; }
    for (const n of held.keys()) eng.midi([0x80 | ch, n, 0]);
    held.clear(); eng.midi([0xB0 | ch, 123, 0]);
  };

  // ---------- Octaaf en tempo ----------
  const setOct = (v) => { settings.oct = Math.min(7, Math.max(1, v | 0)); $('octv').textContent = `Oct ${settings.oct}`; saveSettings(); labelKeys(); };
  const setBpm = (v) => { settings.bpm = Math.min(300, Math.max(20, Math.round(v) || 120)); $('bpmv').textContent = `${settings.bpm} BPM`; saveSettings(); if (eng) eng.transport({ bpm: settings.bpm }); };
  $('octDn').addEventListener('click', () => setOct(settings.oct - 1));
  $('octUp').addEventListener('click', () => setOct(settings.oct + 1));
  // Ingedrukt houden versnelt tempo-stappen
  for (const [id, d] of [['bpmDn', -1], ['bpmUp', 1]]) {
    let t = null; const stop = () => { clearInterval(t); t = null; };
    $(id).addEventListener('pointerdown', () => { setBpm(settings.bpm + d); stop(); let k = 0; t = setInterval(() => setBpm(settings.bpm + d * (++k > 8 ? 5 : 1)), 140); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $(id).addEventListener(ev, stop);
  }

  // ---------- Toetsenbord: 2 octaven, multi-touch, glissando per pointerId ----------
  const kb = $('kb'); const black = new Set([1, 3, 6, 8, 10]);
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const whites = []; const keys = [];
  for (let i = 0; i < 25; i++) if (!black.has(i % 12)) whites.push(i);
  for (let i = 0; i < 25; i++) {
    const k = document.createElement('div'); k.dataset.i = i; k.setAttribute('aria-hidden', 'true');
    if (black.has(i % 12)) {
      k.className = 'b'; const left = whites.indexOf(i - 1) + 1;
      k.style.left = `calc(${(left / whites.length) * 100}% - ${(0.6 / whites.length) * 50}%)`; k.style.width = `${(0.6 / whites.length) * 100}%`;
    } else k.className = 'w';
    keys.push(k); kb.appendChild(k);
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
  // iOS: voorkom scroll, pinch-zoom en loep op het speelvlak (niet-passief)
  for (const el of [kb, $('wheel')]) for (const ev of ['touchstart', 'touchmove']) el.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

  // QWERTY blijft voor desktop/externe toetsenborden
  const qmap = 'awsedftgyhujk';
  addEventListener('keydown', (e) => {
    if (e.repeat || /INPUT|SELECT|BUTTON/.test(e.target.tagName) || e.target.getAttribute('role') === 'slider') return;
    if (e.key === 'z') return setOct(settings.oct - 1);
    if (e.key === 'x') return setOct(settings.oct + 1);
    const i = qmap.indexOf(e.key.toLowerCase()); if (i >= 0) noteOn(12 * (settings.oct + 1) + i);
  });
  addEventListener('keyup', (e) => { const i = qmap.indexOf(e.key.toLowerCase()); if (i >= 0) noteOff(12 * (settings.oct + 1) + i); });

  // ---------- Fader: relatieve sleep met pointer capture, dubbeltik = standaard ----------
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
      if (vertical) put(min + span * (1 - (e.clientY - r.top) / r.height));   // modwiel: absolute positie
      el.classList.add('drag');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (vertical) { const r = el.getBoundingClientRect(); put(min + span * (1 - (e.clientY - r.top) / r.height)); return; }
      const fine = Math.abs(e.clientY - drag.y) > 60 ? 0.25 : 1;          // vinger omlaag/omhoog weg = fijnregeling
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

  // ---------- Tabbladen ----------
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => {
    for (const o of document.querySelectorAll('.tab')) { o.setAttribute('aria-selected', String(o === t)); $(o.dataset.pane).hidden = o !== t; }
  });

  // ---------- H2-paneel (zelfde marshaling als de H2-baseline) ----------
  let panelSlot = -1;
  const h2 = (id) => $('h2' + id);
  const say = (text) => { h2('note').textContent = text; };
  const result = (r, ok) => say(r === -2 ? 'Protect staat aan.' : r < 0 ? (eng.control.message() || 'Bewerking niet uitgevoerd.') : ok);
  const fxIds = new Set(['t1.ifx1.type', 't1.ifx2.type', 't2.ifx1.type', 't2.ifx2.type', 'mfx.type']);
  for (let s = 1; s <= 20; s++) h2('sel').add(new Option(String(s), s));
  const faders = new Map();
  function panel(force = false) {
    if (!eng) return;
    const c = eng.control, pg = +h2('page').value, t = +h2('t').value, sel = Math.max(1, Math.min(20, +h2('sel').value || 1));
    const root = h2('knobs');
    if (force || panelSlot !== c.slot()) h2('name').value = c.name().trimEnd();
    panelSlot = c.slot();
    for (let k = 1; k <= 4; k++) {
      const r = c.resolve(pg, k, t, sel - 1, Math.max(1, sel - 1), Math.max(1, sel - 1), Math.max(1, sel - 1), sel - 1);
      let card = root.children[k - 1];
      const key = `${r.param}/${r.select}/${r.label}`;
      if (!card || card.dataset.key !== key) {
        const box = document.createElement('div'); box.className = 'h2knob'; box.dataset.key = key;
        const label = document.createElement('span'); label.textContent = `${k} · ${r.label || 'Niet toegewezen'}`;
        const out = document.createElement('output'); box.append(label, out);
        if (r.param < c.count) {
          const spec = c.spec(r.param), el = document.createElement('div');
          el.className = 'fader ctl'; el.setAttribute('role', 'slider'); el.tabIndex = 0; el.setAttribute('aria-label', r.label || spec.name); el.innerHTML = '<i></i>';
          const p = r.param;
          faders.set(box, fader(el, { min: spec.min, max: spec.max, step: spec.type === 0 ? 0 : 1, def: spec.def, get: () => eng.values[p],
            set: (v) => { if (fxIds.has(spec.id)) { if (c.fxType(p, v) > 0) eng.sync(); } else eng.setParam(p, v); updateCard(box, p); } }));
          box.append(el, document.createElement('small'));
        }
        if (card) card.replaceWith(box); else root.append(box); card = box;
      }
      if (r.param < c.count) updateCard(card, r.param);
      else card.querySelector('output').textContent = r.select ? `Context ${sel}` : 'Niet beschikbaar';
    }
  }
  function updateCard(card, p) {
    const c = eng.control, v = eng.values[p];
    card.querySelector('output').textContent = c.format(p, v);
    card.querySelector('small').textContent = c.original(p) ? 'Originele waarde' : 'Gewijzigd';
    const f = faders.get(card); if (f) f.show();
  }
  function progLabels() { for (let s = 0; s < 128; s++) $('prog').options[s].textContent = `${String.fromCharCode(65 + (s >> 3))}${(s & 7) + 1}  ${eng.control.name(s)}`; }
  function initPanel() {
    for (let p = 1; p <= 46; p++) { const name = eng.control.page(p); if (name) h2('page').add(new Option(`${p} · ${name}`, p)); }
    if (settings.page && [...h2('page').options].some((o) => +o.value === settings.page)) h2('page').value = settings.page;
    h2('panel').disabled = false; panel(true);
  }
  for (const id of ['page', 't', 'sel']) h2(id).addEventListener('change', () => { if (id === 'page') { settings.page = +h2('page').value; saveSettings(); } panel(); });

  // ---------- Opslag: bank als .syx (C++-encoder) in localStorage, JSON-back-up ----------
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

  // ---------- Status (4 Hz, gepauzeerd op achtergrond of als Info verborgen is) ----------
  let worst = 0, last = null;
  const onStatus = (s) => { last = s; if (eng) { const sl = eng.control.slot(); if (+$('prog').value !== sl) $('prog').value = sl; if (panelSlot !== sl && !h2('panel').disabled) panel(); }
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

  // ---------- Audio-opstart (iOS): context synchroon in de tap-handler maken en hervatten ----------
  const overlay = $('overlay'), ovErr = $('ovErr');
  const showOverlay = (label, msg) => { $('start').textContent = label; $('ovMsg').textContent = msg; ovErr.textContent = ''; $('start').disabled = false; overlay.hidden = false; };
  function makeContext() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}   // Safari 16.4+: negeer stilteschakelaar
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
      if (ctx.state !== 'running') { panic(); if (!document.hidden) showOverlay('Tik om te hervatten', 'De audio is onderbroken (bijvoorbeeld door een telefoontje of melding).'); }
    });
  }
  $('start').addEventListener('click', () => {
    if (eng) {                                            // hervatten na onderbreking: resume direct in de tap
      const p = ctx.resume(); $('start').disabled = true;
      p.then(() => { if (ctx.state === 'running') { overlay.hidden = true; wake(); } else { ovErr.textContent = `Audio blijft '${ctx.state}'. Tik nogmaals.`; $('start').disabled = false; } },
             (e) => { ovErr.textContent = 'Hervatten mislukt: ' + e.message; $('start').disabled = false; });
      return;
    }
    $('start').disabled = true; $('start').textContent = 'Starten…';
    try { if (!ctx || ctx.state === 'closed') { ctx = makeContext(); watchContext(); } } catch (e) { ovErr.textContent = 'Audio niet beschikbaar: ' + e.message; $('start').disabled = false; return; }
    const unlocked = ctx.resume();                         // synchroon binnen de gebruikersaanraking
    settings.sr = +$('sr').value; saveSettings();
    const t0 = performance.now();
    (async () => {
      try {
        await unlocked;
        eng = await kurgStartEngine({ ctx, onStatus, onError: (m) => log(false, 'worklet: ' + m) });
        window.__kurg = eng;
        if (ctx.state !== 'running') throw new Error(`audio blijft '${ctx.state}'`);
        log(true, `WASM gecompileerd, worklet geladen, ${ctx.sampleRate} Hz, opstart ${(performance.now() - t0).toFixed(0)} ms`);
        const sel = $('prog');
        for (let p = 0; p < 128; p++) sel.appendChild(new Option('', p));
        restoreBank(); progLabels();
        eng.loadFactory(0); initPanel(); eng.transport({ bpm: settings.bpm });
        for (const id of ['prog', 'panic', 'mic', 'play']) $(id).disabled = false;
        if (navigator.requestMIDIAccess) {                // optioneel op desktop; geen functionaliteit hangt hiervan af
          navigator.requestMIDIAccess({ sysex: false }).then((acc) => {
            const hook = () => { let k = 0; for (const inp of acc.inputs.values()) { inp.onmidimessage = (m) => eng.midi(m.data); k++; } return k; };
            log(true, `Web MIDI: ${hook()} ingang(en)`); acc.onstatechange = hook;
          }, (e) => log(false, 'Web MIDI geweigerd: ' + e.message));
        } else log(null, 'Web MIDI niet beschikbaar (verwacht op iPhone); gebruik het schermtoetsenbord');
        overlay.hidden = true; wake();
      } catch (e) {
        log(false, 'start mislukt: ' + e.message);
        if (eng && ctx.state !== 'running') { showOverlay('Tik om te hervatten', ''); ovErr.textContent = 'Audio staat nog op pauze. Tik opnieuw.'; return; }
        eng = null; try { ctx.close(); } catch {} ctx = null;
        $('start').textContent = 'Tik om te starten'; $('start').disabled = false; ovErr.textContent = 'Starten mislukt: ' + e.message;
      }
    })();
  });

  // ---------- Onderbrekingen ----------
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { panic(); return; }
    if (eng && ctx.state !== 'running') showOverlay('Tik om te hervatten', 'Tik om de audio te hervatten.');
    else if (eng) wake();
  });
  addEventListener('pagehide', panic); addEventListener('blur', () => { if (pointers.size) panic(); });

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

  // ---------- Init ----------
  $('sr').value = String(settings.sr || 0); if (!$('sr').value) $('sr').value = '0';
  setOct(settings.oct); setBpm(settings.bpm);

  // ---------- Service worker + updatemelding ----------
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
})();
