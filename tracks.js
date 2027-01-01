// KURG R3 v3 – Tracks-module (fase M1 + M2 + M3 + M4): multitrack-opname in een eigen tabblad.
// Model: per track een klank (parameter-snapshot) + noten (MIDI in kwartnoten) + takes; mixer in Web Audio.
// Opnemen: de geselecteerde track speelt live via de bestaande engine; de andere tracks zijn "bevroren":
// offline gerenderd door kurg-render-worker.js (dezelfde ongewijzigde WASM) en afgespeeld als audio.
// Engine, DSP en parameter-ID's blijven ongewijzigd; deze laag gebruikt alleen window.__kurgApp (PWA-T1).
/* global KURG_WASM_B64 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MAX_TRACKS = 8, MAX_BARS = 64, MAX_SEC = 180, TAIL_SEC = 3, MAX_TAKES = 16;
  const COLORS = ['#e45d72', '#5fb3e8', '#8fd16a', '#f0b64a', '#b58cf0', '#4fd1c5', '#f08a5d', '#d6d6d6'];
  const GRIDS = { '1': 1, '0.5': 0.5, '0.25': 0.25, 't8': 1 / 3, 't16': 1 / 6 };
  let app = null, wasm = null, worker = null, wid = 0; const waits = new Map();
  let P = null;                               // project
  let mode = 'idle';                          // idle | prep | play | rec
  let run = null;                             // { T0, nodes, q0, timer, raf, captured, clickQ }
  let pidsGlob = null;                        // indexen van glob.*-parameters (niet per track)
  const cache = new Map();                    // track-id -> { key, sr, frames, buf|null, stored }
  const uid = () => Math.random().toString(36).slice(2, 9);

  // ---------- project ----------
  const newTrack = (i, sound) => ({ id: uid(), name: `Track ${i + 1}`, color: COLORS[i % COLORS.length], sound, vol: 0.8, pan: 0, mute: false, solo: false, takes: [], take: -1 });
  const blankProject = () => ({ v: 3, master: 1, bpm: 120, num: 4, den: 4, click: true, countIn: 1, grid: '0.25', tracks: [], sel: null,
    cyc: { on: false, l: 1, r: 5 }, pun: { on: false, l: 2, r: 3 } });   // M3: locators in maatnummers (r = begin van de maat ná het gebied)
  const cur = () => P.tracks.find((t) => t.id === P.sel) || null;
  const events = (t) => (t && t.take >= 0 && t.takes[t.take]) ? t.takes[t.take].ev : [];
  const barQ = () => P.num * 4 / P.den;                                   // kwartnoten per maat
  const beatQ = () => 4 / P.den;                                          // kwartnoten per tel
  const qSec = () => 60 / P.bpm;
  const maxQ = () => Math.min(MAX_BARS * barQ(), MAX_SEC / qSec());
  // M3: cycle- en punchgebied in kwartnoten; null = uit of ongeldig
  const maxBars = () => Math.max(1, Math.floor(maxQ() / barQ() + 1e-9));
  function locQ(L) { if (!L || !L.on) return null; const a = (L.l - 1) * barQ(), b = Math.min((L.r - 1) * barQ(), maxQ()); return b > a + 1e-9 ? [a, b] : null; }
  function clampLoc(L) { const m = maxBars(); L.l = Math.min(m, Math.max(1, Math.round(+L.l) || 1)); L.r = Math.min(m + 1, Math.max(L.l + 1, Math.round(+L.r) || L.l + 1)); }
  const lastQ = () => Math.max(0, ...P.tracks.map((t) => { const ev = events(t); return ev.length ? ev[ev.length - 1].q : 0; }));

  // ---------- opslag (eigen IndexedDB, los van de opnames) ----------
  let dbP = null;   // M2: v2 = project ('p') + bevroren audio ('f') + metadata ('fm')
  const idb = () => dbP || (dbP = new Promise((ok, no) => { const r = indexedDB.open('kurg-tracks', 2);
    r.onupgradeneeded = () => { const d = r.result; for (const n of ['p', 'f', 'fm']) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbP = null; no(r.error); }; }));
  async function load() { try { const d = await idb(); return await new Promise((ok) => { const q = d.transaction('p').objectStore('p').get('current'); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); }); } catch { return null; } }
  let saveT = 0;
  const save = () => { clearTimeout(saveT); saveT = setTimeout(async () => { try { const d = await idb(); d.transaction('p', 'readwrite').objectStore('p').put(JSON.parse(JSON.stringify(P)), 'current'); } catch (e) { note('Opslaan mislukt: ' + e.message); } }, 300); };

  // ---------- klank per track (de geselecteerde track = de synth) ----------
  let applied = null;                          // { slot, name }: klanknaam blijft die van de track tot er een ander programma wordt gekozen
  function snapshot() { const c = app.eng.control, s = c.snapshot(), slot = c.slot(); return { vals: Array.from(s.val), hold: s.hold ? Array.from(s.hold) : null, slot, name: applied && applied.slot === slot ? applied.name : c.name().trim() }; }
  function globIdx() { if (!pidsGlob) { pidsGlob = new Set(); const c = app.eng.control; for (let i = 0; i < c.count; i++) if (c.spec(i).id.startsWith('glob.')) pidsGlob.add(i); } return pidsGlob; }
  function commitSound() { const t = cur(); if (t && app && app.eng) { t.sound = snapshot(); save(); } }
  function applySound(t) {
    if (!t || !t.sound) return;
    const c = app.eng.control, g = globIdx(); let bad = 0;
    if (Number.isInteger(t.sound.slot) && t.sound.slot !== c.slot()) c.select(t.sound.slot);   // M2: programmalijst toont het programma van de track
    for (let i = 0; i < c.count && i < t.sound.vals.length; i++) if (!g.has(i) && c.set(i, t.sound.vals[i]) < 0) bad++;
    app.eng.sync(true); app.refreshPanel(); if (window.__kurgApp && $('prog').options.length) $('prog').value = String(c.slot()); applied = { slot: c.slot(), name: t.sound.name };
    if (bad) note(`Let op: ${bad} parameters niet overgenomen (staat Protect aan?).`);
  }
  function select(id) {
    if (mode !== 'idle' || id === P.sel) return;
    commitSound(); P.sel = id; app.panic(); applySound(cur()); save(); draw(); applyMix(); prefreeze();
  }

  // ---------- bevriezen (M2) ----------
  // Elke track met noten wordt offline gerenderd (render-worker, ongewijzigde WASM) zonder mixer: droog, 0 dB, midden.
  // Resultaat: in het werkgeheugen zolang het budget het toelaat, en altijd in IndexedDB (store 'f' + metadata 'fm'),
  // zodat een herstart niet alles opnieuw rendert. Sleutel = klank + noten + tempo + samplerate.
  // Vooruit bevriezen: zodra de app stilstaat, worden niet-geselecteerde tracks alvast gerenderd.
  const RAM_MB = () => +window.__kurgTracksBudgetMB || (navigator.deviceMemory ? Math.min(400, navigator.deviceMemory * 64)
    : (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) || /iPad/.test(navigator.userAgent) ? 300 : 160);
  const hash = (t) => { let h = 2166136261; const s = JSON.stringify([t.sound && t.sound.vals, t.sound && t.sound.hold, events(t), P.bpm, app.ctx.sampleRate]); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + s.length; };
  const stats = { renders: 0, rtf: [] };   // rtf = rendertijd / audioduur
  function ensureWorker() {
    if (worker) return;
    if (!wasm) wasm = Uint8Array.from(atob(KURG_WASM_B64), (c) => c.charCodeAt(0));
    worker = new Worker('./kurg-render-worker.js');
    worker.onmessage = (e) => { const d = e.data, w = waits.get(d.id); if (!w) return; if (d.t === 'progress') { w.prog && w.prog(d.done); return; } waits.delete(d.id); d.t === 'done' ? w.ok(d) : w.no(new Error(d.msg)); };
    worker.onerror = (e) => { for (const w of waits.values()) w.no(new Error('render-worker: ' + (e.message || 'fout'))); waits.clear(); worker = null; };
  }
  const renderJob = (job, prog) => new Promise((ok, no) => { ensureWorker(); const id = ++wid; waits.set(id, { ok, no, prog }); worker.postMessage(Object.assign({ t: 'render', id, wasm: wasm.buffer.slice(0) }, job)); });
  const ramUsed = () => [...cache.values()].reduce((a, c) => a + (c.buf ? c.frames * 8 : 0), 0);
  const memMB = () => ramUsed() / 1048576;
  const fresh = (t) => { const c = cache.get(t.id); return !!(c && c.key === hash(t)); };
  const pend = new Map();                      // key -> Promise (geen dubbele renders)
  const busy = new Set();                      // track-id's die nu renderen
  const idbPut = async (store, val, key) => { const d = await idb(); return new Promise((ok, no) => { const tr = d.transaction(store, 'readwrite'); tr.objectStore(store).put(val, key); tr.oncomplete = () => ok(); tr.onerror = tr.onabort = () => no(tr.error || new Error('opslag')); }); };
  const idbGet = async (store, key) => { const d = await idb(); return new Promise((ok) => { const q = d.transaction(store).objectStore(store).get(key); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); }); };
  const idbDel = async (id) => { try { const d = await idb(); const tr = d.transaction(['f', 'fm'], 'readwrite'); tr.objectStore('f').delete(id); tr.objectStore('fm').delete(id); } catch {} };
  const idbClear = async () => { try { const d = await idb(); const tr = d.transaction(['f', 'fm'], 'readwrite'); tr.objectStore('f').clear(); tr.objectStore('fm').clear(); } catch {} };
  function keepInRam(entry, L, R) {
    if (ramUsed() + entry.frames * 8 > RAM_MB() * 1048576) return false;
    const b = new AudioBuffer({ numberOfChannels: 2, length: entry.frames, sampleRate: entry.sr }); b.copyToChannel(L, 0); b.copyToChannel(R, 1); entry.buf = b; return true;
  }
  function ensureFrozen(t, label) {
    const ev = events(t); if (!ev.length || !t.sound) return Promise.resolve(null);
    const key = hash(t), c = cache.get(t.id); if (c && c.key === key) return Promise.resolve(c);
    if (pend.has(key)) return pend.get(key);
    const p = (async () => {
      const sr = app.ctx.sampleRate, f = (q) => Math.round(q * qSec() * sr);
      const meta = await idbGet('fm', t.id).catch(() => null);
      if (meta && meta.key === key) { const e = { key, sr, frames: meta.frames, buf: null, stored: true }; cache.set(t.id, e); return e; }
      const frames = f(ev[ev.length - 1].q) + Math.round(TAIL_SEC * sr);
      busy.add(t.id); drawStatus();
      const r = await renderJob({ sr, frames, bpm: P.bpm, click: false, tracks: [{ id: 0, vals: t.sound.vals, hold: t.sound.hold, ev: ev.map((e) => ({ f: f(e.q), b: e.b })), vol: 1, bal: 0 }] },
        (x) => { if (label) note(`${label}: ${t.name} ${Math.round(x * 100)} %`); });
      stats.renders++; stats.rtf.push(r.ms / (frames / sr * 1000)); if (stats.rtf.length > 16) stats.rtf.shift();
      const e = { key, sr, frames, buf: null, stored: false };
      try { await idbPut('f', { key, L: r.L.buffer, R: r.R.buffer }, t.id); await idbPut('fm', { key, frames, sr }, t.id); e.stored = true; }
      catch (err) { app.log(false, 'tracks: bevroren audio niet opgeslagen: ' + err.message); }
      if (!keepInRam(e, r.L, r.R) && !e.stored) { const b = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: sr }); b.copyToChannel(r.L, 0); b.copyToChannel(r.R, 1); e.buf = b; }
      cache.set(t.id, e); app.log(null, `tracks: ${t.name} bevroren (${(frames / sr).toFixed(1)} s, ${(r.ms / 1000).toFixed(1)} s rendertijd, ${e.buf ? 'geheugen' : 'opslag'})`);
      return e;
    })().finally(() => { pend.delete(key); busy.delete(t.id); drawStatus(); });
    pend.set(key, p); return p;
  }
  async function pcm(t) {                      // { L, R } van een bevroren track (geheugen of opslag)
    const e = await ensureFrozen(t); if (!e) return null;
    if (e.buf) return { L: e.buf.getChannelData(0), R: e.buf.getChannelData(1), n: e.frames };
    const d = await idbGet('f', t.id); if (!d || d.key !== e.key) { cache.delete(t.id); await idbDel(t.id); return pcm(t); }
    const L = new Float32Array(d.L), R = new Float32Array(d.R); keepInRam(e, L, R); return { L, R, n: e.frames };
  }
  async function bufferOf(t) { const e = await ensureFrozen(t); if (!e) return null; if (e.buf) return e.buf; const x = await pcm(t); if (e.buf) return e.buf;
    const b = new AudioBuffer({ numberOfChannels: 2, length: x.n, sampleRate: e.sr }); b.copyToChannel(x.L, 0); b.copyToChannel(x.R, 1); return b; }
  // Vooruit bevriezen als de app stilstaat (niet de geselecteerde track: die verandert nog).
  let preT = 0;
  function prefreeze() {
    clearTimeout(preT); preT = setTimeout(async () => {
      if (mode !== 'idle' || !app) return;
      const t = P.tracks.find((x) => x.id !== P.sel && events(x).length && !fresh(x) && !busy.has(x.id));
      if (!t) return;
      try { await ensureFrozen(t, null); } catch (e) { app.log(false, 'tracks: vooruit bevriezen: ' + e.message); return; }
      prefreeze();
    }, 400);
  }

  // ---------- mixer ----------
  // Pan = StereoPannerNode-formule (Web Audio-spec, stereo-ingang), ook in de JS-mix; daardoor klinkt export/backing-mix
  // hetzelfde als afspelen met losse tracks.
  const audible = (t) => !t.mute && (!P.tracks.some((x) => x.solo) || t.solo);
  let bus = null;                              // { master, an, liveG, liveP, liveAn }
  function chain(ac, t, dest) { const g = ac.createGain(), p = ac.createStereoPanner(); g.gain.value = audible(t) ? t.vol : 0; p.pan.value = t.pan; g.connect(p).connect(dest); return { g, p }; }
  function applyMix() {
    const now = app ? app.ctx.currentTime : 0;
    if (bus) { bus.master.gain.setTargetAtTime(P.master, now, 0.01); const s = cur(); bus.liveG.gain.setTargetAtTime(s && s.mute ? 0 : (s ? s.vol : 1), now, 0.01); bus.liveP.pan.setTargetAtTime(s ? s.pan : 0, now, 0.01); }
    if (!run) return;
    if (run.mixed && !run.warned) { run.warned = true; note('Begeleiding speelt als één mix (geheugenbudget): mixerwijzigingen hoor je vanaf de volgende keer afspelen.'); }
    for (const n of run.nodes) { n.g.gain.setTargetAtTime(audible(n.t) ? n.t.vol : 0, now, 0.01); n.p.pan.setTargetAtTime(n.t.pan, now, 0.01); }
  }
  function panGains(p) { const x = p <= 0 ? p + 1 : p, a = x * Math.PI / 2; return { l: Math.cos(a), r: Math.sin(a), neg: p <= 0 }; }
  async function mixDown(list, len, withMaster, into) {   // één track tegelijk in het geheugen; into = {L,R} (bv. kanalen van een AudioBuffer)
    const L = into ? into.L : new Float32Array(len), R = into ? into.R : new Float32Array(len), m = withMaster ? P.master : 1;
    for (const t of list) {
      if (!audible(t)) continue;
      const x = await pcm(t); if (!x) continue;
      const g = t.vol * m, pg = panGains(t.pan), n = Math.min(len, x.n);
      if (pg.neg) for (let i = 0; i < n; i++) { const l = x.L[i] * g, r = x.R[i] * g; L[i] += l + r * pg.l; R[i] += r * pg.r; }
      else for (let i = 0; i < n; i++) { const l = x.L[i] * g, r = x.R[i] * g; L[i] += l * pg.l; R[i] += r + l * pg.r; }
      const e = cache.get(t.id); if (e && e.buf && ramUsed() > RAM_MB() * 1048576) e.buf = null;
    }
    return { L, R };
  }
  function setupBus() {                        // live synth via kanaalstrook van de geselecteerde track → master
    const ac = app.ctx, e = app.eng; if (bus && bus.ctx === ac) return;
    const master = ac.createGain(), an = ac.createAnalyser(), liveG = ac.createGain(), liveP = ac.createStereoPanner(), liveAn = ac.createAnalyser();
    an.fftSize = liveAn.fftSize = 512; master.connect(an); master.connect(ac.destination); liveG.connect(liveP).connect(master); liveP.connect(liveAn);
    try { e.node.disconnect(ac.destination); e.node.connect(liveG); } catch (err) { app.log(false, 'tracks: live-routing: ' + err.message); }
    bus = { ctx: ac, master, an, liveG, liveP, liveAn }; applyMix();
  }

  // ---------- metronoom (kleine klikbuffers, vooruit ingepland) ----------
  let clicks = null;
  function clickBufs(sr) {
    if (clicks && clicks.sr === sr) return clicks;
    const mk = (hz) => { const n = Math.round(sr * 0.03), b = new AudioBuffer({ numberOfChannels: 1, length: n, sampleRate: sr }), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.sin(2 * Math.PI * hz * i / sr) * 0.35 * (1 - i / n); return b; };
    clicks = { sr, hi: mk(1500), lo: mk(1000) }; return clicks;
  }
  function scheduleClicks() {
    if (!run) return;
    const ac = app.ctx, cb = clickBufs(ac.sampleRate), horizon = ac.currentTime + 0.6;
    while (true) {
      const k = run.clickK, e = k * beatQ(), at = run.T0 + e * qSec(), q = songQ(run, e);
      if (at > horizon || (!run.loop && q > run.endQ) || (k >= 0 && !P.click)) break;   // zonder metronoom: alleen aftellen
      const hi = e < 0 ? (((k % P.num) + P.num) % P.num === 0) : Math.abs(q / barQ() - Math.round(q / barQ())) < 1e-6;
      if (at >= ac.currentTime - 0.01) { const s = ac.createBufferSource(); s.buffer = hi ? cb.hi : cb.lo; s.connect(run.clickGain); s.start(Math.max(at, ac.currentTime)); }
      run.clickK++;
    }
  }

  // ---------- tijd: wat je NU hoort, in context-tijd (compenseert uitgangslatentie) ----------
  // T2: getOutputTimestamp wordt alleen gebruikt als hij plausibel is. Op sommige WebKit-versies ligt performanceTime
  // op een andere tijdlijn; dan kwamen noten tientallen maten te laat (buiten beeld, je hoorde alleen de klik).
  // Terugval: currentTime (loopt in blokken) geïnterpoleerd met performance.now, min. de gemelde uitgangslatentie.
  const clk = { src: '', ct: -1, pt: 0, bad: 0 };
  function heardNow() {
    const ac = app.ctx, ct = ac.currentTime, lat = (ac.outputLatency || 0) + (ac.baseLatency || 0), now = performance.now();
    try {
      const ts = ac.getOutputTimestamp && ac.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
        const e = ts.contextTime + (now - ts.performanceTime) / 1000;
        if (Number.isFinite(e) && e <= ct + 0.05 && e >= ct - Math.max(0.5, lat + 0.25)) { clk.src = 'outputTimestamp'; return e; }
        clk.bad++;
      }
    } catch { clk.bad++; }
    if (ct !== clk.ct) { clk.ct = ct; clk.pt = now; }
    clk.src = 'currentTime';
    return ct + Math.min(0.05, (now - clk.pt) / 1000) - lat;
  }
  // M3: run.T0 = context-tijd waarop 'verstreken' e = 0 klinkt (= songpositie run.startQ). Met cycle wordt e gevouwen
  // in [a, b): songQ = a + (e mod L); ronde = floor(e / L). Negatieve e = aftellen.
  const elQ = () => run ? (heardNow() - run.T0) / qSec() : 0;
  function songQ(r, e) { if (!r.loop) return r.startQ + e; const [a, b] = r.loop, L = b - a; return e < 0 ? a + e : a + (e - Math.floor(e / L) * L); }
  const passOf = (r, e) => r.loop && e > 0 ? Math.floor(e / (r.loop[1] - r.loop[0])) : 0;
  const posQ = () => run ? songQ(run, elQ()) : 0;

  // Afspeelbronnen: per bron een lijst segmenten [s, e) in songtijd. Zonder cycle één keer ingepland vanaf startQ;
  // met cycle per ronde opnieuw (AudioBufferSourceNode.start(when, offset, duur)), vooruit tot ~1 s.
  function schedule(r, horizon) {
    const ac = app.ctx, sec = qSec();
    const play = (src, when, s, e) => {
      let off = s * sec, dur = Number.isFinite(e) ? (e - s) * sec : Infinity;
      if (when < ac.currentTime) { const d = ac.currentTime - when; when += d; off += d; dur -= d; }
      if (dur <= 0.002 || off >= src.buf.duration) return;
      const n = ac.createBufferSource(); n.buffer = src.buf; n.connect(src.dest);
      Number.isFinite(dur) ? n.start(when, off, dur) : n.start(when, off);
      r.srcs.add(n); n.onended = () => { r.srcs.delete(n); try { n.disconnect(); } catch {} };
    };
    if (!r.loop) {
      if (r.sched) return; r.sched = true;
      for (const src of r.play) for (const [s0, e0] of src.segs) { const s = Math.max(s0, r.startQ); if (e0 > s) play(src, r.T0 + (s - r.startQ) * sec, s, e0); }
      return;
    }
    const [a, b] = r.loop, L = b - a;
    while (r.T0 + r.passK * L * sec < horizon) {
      for (const src of r.play) for (const [s0, e0] of src.segs) { const s = Math.max(s0, a), e = Math.min(e0, b); if (e > s) play(src, r.T0 + (r.passK * L + s - a) * sec, s, e); }
      r.passK++;
    }
  }

  // ---------- transport ----------
  async function start(rec) {
    if (mode !== 'idle' || !app) return;
    const t = cur(); if (rec && !t) { note('Maak eerst een track.'); return; }
    if (rec && ed) closeEditor();                        // M4: opnemen = terug naar de tracklijst (nieuwe take)
    clampLoc(P.cyc); clampLoc(P.pun);
    const loop = locQ(P.cyc), pun = rec ? locQ(P.pun) : null;
    let region = null;                                   // M3: opnamegebied (null = hele track, zoals M1)
    if (pun) { region = loop ? [Math.max(pun[0], loop[0]), Math.min(pun[1], loop[1])] : pun; if (region[1] <= region[0]) { note('Punch-gebied ligt buiten de cycle: pas de maten aan.'); return; } }
    else if (rec && loop) region = loop;
    if (P.cyc.on && !loop) { note('Cycle-gebied is leeg of ligt voorbij de projectlengte.'); return; }
    commitSound(); mode = 'prep'; ui(); clearTimeout(preT);
    try {
      await app.ctx.resume(); setupBus();
      const list = P.tracks.filter((x) => !(rec && x.id === t.id) && events(x).length);
      const base = rec ? events(t).slice() : [];
      const own = rec && region && base.length ? t : null;   // eigen track buiten het punchgebied hoorbaar (zoals Logic)
      const label = rec ? 'Begeleiding voorbereiden' : 'Tracks voorbereiden';
      const need = own ? list.concat([own]) : list;
      for (let i = 0; i < need.length; i++) { if (!fresh(need[i])) note(`${label} ${i + 1}/${need.length}: ${need[i].name}`); await ensureFrozen(need[i], label); }
      if (!rec && !list.length) { note('Nog niets opgenomen. Kies een track en tik op ● Opnemen.'); mode = 'idle'; ui(); return; }
      const ac = app.ctx, total = list.reduce((a, x) => a + cache.get(x.id).frames * 8, 0), len = Math.max(0, ...list.map((x) => cache.get(x.id).frames));
      const mixed = total > RAM_MB() * 1048576;
      const all = [[-Infinity, Infinity]], play = [], nodes = [];
      if (mixed) {
        note(`${label}: mix maken (${list.length} tracks)…`);
        const b = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: ac.sampleRate }); await mixDown(list, len, false, { L: b.getChannelData(0), R: b.getChannelData(1) });   // direct in de buffer: geen kopie
        play.push({ buf: b, dest: bus.master, segs: all });
      } else for (const x of list) {
        const n = chain(ac, x, bus.master); n.t = x; n.an = ac.createAnalyser(); n.an.fftSize = 512; n.p.connect(n.an); nodes.push(n);
        play.push({ buf: await bufferOf(x), dest: n.g, segs: all });
      }
      if (own) play.push({ buf: await bufferOf(own), dest: bus.liveG, segs: [[-Infinity, region[0]], [region[1], Infinity]] });
      const startQ = loop ? loop[0] : (pun ? Math.max(0, pun[0] - barQ()) : 0);   // punch zonder cycle: 1 maat voorloop
      const lead = rec ? P.countIn * barQ() * qSec() : 0, T0 = ac.currentTime + 0.15 + lead;
      const endQ = rec ? (pun && !loop ? Math.min(maxQ(), pun[1] + barQ()) : maxQ()) : Math.min(maxQ() + TAIL_SEC / qSec(), len / ac.sampleRate / qSec());
      run = { T0, startQ, loop, region, base, nodes, srcs: new Set(), play, passK: 0, sched: false, rec, track: t, captured: [], endQ,
        clickK: rec ? -Math.round(P.countIn * P.num) : 0, clickGain: ac.createGain(), mixed };
      run.clickGain.connect(ac.destination);
      schedule(run, ac.currentTime + 1);
      if (rec) {
        run.track.sound = snapshot();
        run.trT = setTimeout(() => { if (run) app.eng.transport({ bpm: P.bpm, playing: true, ppq: startQ }); }, Math.max(0, (T0 - ac.currentTime) * 1000));
      }
      mode = rec ? 'rec' : 'play';
      { const h = heardNow(); app.log(null, `tracks: ${rec ? 'opname' : 'afspelen'} klok=${clk.src} ctx=${ac.currentTime.toFixed(3)} gehoord=${h.toFixed(3)} T0=${T0.toFixed(3)} latentie=${((ac.outputLatency || 0) + (ac.baseLatency || 0)).toFixed(3)} ${mixed ? 'backing-mix' : list.length + ' losse tracks'} ${(total / 1048576).toFixed(0)} MB${loop ? ` cycle ${loop[0]}–${loop[1]}` : ''}${region ? ` gebied ${region[0]}–${region[1]}` : ''}`); }
      run.timer = setInterval(tick, 50); tick(); ui(); meters();
      const where = region ? (pun ? ` (punch maat ${P.pun.l}–${P.pun.r})` : ` (cycle maat ${P.cyc.l}–${P.cyc.r}: elke ronde = take)`) : '';
      note(rec ? (P.countIn ? `Aftellen… opnemen op ${t.name}${where}` : `Opnemen op ${t.name}${where}`) : (mixed ? 'Afspelen (begeleiding als één mix: geheugenbudget)' : 'Afspelen') + (loop && !rec ? ` · cycle maat ${P.cyc.l}–${P.cyc.r}` : ''));
    } catch (e) { note('Starten mislukt: ' + e.message); app.log(false, 'tracks: ' + e.message); stopAll(true); }
  }
  function tick() {
    if (!run) return;
    schedule(run, app.ctx.currentTime + 1); scheduleClicks();
    const e = elQ(), q = songQ(run, e);
    $('trPos').textContent = fmtPos(Math.max(0, q)) + (run.loop && e >= 0 ? ` ↻${passOf(run, e) + 1}` : '');
    if (mode === 'rec' && e >= 0 && /Aftellen/.test($('trNote').textContent)) note($('trNote').textContent.replace('Aftellen… o', 'O'));
    if (!run.loop && q >= run.endQ) stop();
    drawHead(q);
  }
  function stopAll(silent) {
    if (!run) { mode = 'idle'; ui(); return; }
    clearInterval(run.timer); clearTimeout(run.trT);
    const endE = Math.max(0, elQ());
    for (const s of run.srcs) { try { s.onended = null; s.stop(); s.disconnect(); } catch {} }
    for (const n of run.nodes) { try { n.g.disconnect(); n.p.disconnect(); n.an.disconnect(); } catch {} }
    cancelAnimationFrame(meterRaf);
    try { run.clickGain.disconnect(); } catch {}
    const r = run; run = null; mode = 'idle';
    if (r.rec) { app.eng.transport({ bpm: P.bpm, playing: false, ppq: -1 }); finishTake(r, endE); }
    app.panic(); ui(); draw(); drawHead(-1); prefreeze();
    if (!silent && !r.rec) note('Gestopt.');
  }
  const stop = () => stopAll(false);

  // Opname: alle kanaalberichten naar de engine (toetsenbord, modwiel, Web MIDI), getimed op wat je hoort.
  // M3: opgeslagen als verstreken tijd e; ronde en songpositie worden pas bij stop bepaald.
  function onMidi(a) {
    if (mode !== 'rec' || !run) return;
    const b = Array.from(a); if (!b.length || b[0] < 0x80 || b[0] >= 0xF0) return;
    if ((b[0] & 0xF0) === 0xB0 && b[1] >= 120) return;                  // all-notes-off e.d. niet opnemen
    let e = elQ(); if (!Number.isFinite(e)) { app.log(false, 'tracks: ongeldige tijd, noot overgeslagen'); return; } if (e < 0) e = 0;   // tijdens aftellen gespeeld = op de eerste tel
    if (!run.loop && songQ(run, e) >= run.endQ) return;
    run.captured.push({ e, b });
  }
  const isOn = (b) => (b[0] & 0xF0) === 0x90 && b[2] > 0, isOff = (b) => (b[0] & 0xF0) === 0x80 || ((b[0] & 0xF0) === 0x90 && b[2] === 0);
  const nkey = (b) => (b[0] & 15) * 128 + b[1];
  // Eén ronde (of de hele opname) → events in songtijd, beperkt tot het opnamegebied. Noten die aan het eind nog klinken,
  // worden afgesloten; note-offs zonder bijbehorende note-on (noot uit de vorige ronde of van vóór punch-in) vervallen.
  function passEvents(evs, q0, q1, region) {
    const lo = region ? region[0] : -Infinity, hi = region ? Math.min(region[1], q1) : q1, open = new Map(), out = [];
    for (const x of evs) {
      const q = x.q, b = x.b;
      if (isOn(b)) { if (q < lo || q >= hi) continue; const k = nkey(b); open.set(k, (open.get(k) || 0) + 1); out.push({ q, b: b.slice() }); }
      else if (isOff(b)) { const k = nkey(b), c = open.get(k) || 0; if (!c) continue; c > 1 ? open.set(k, c - 1) : open.delete(k); out.push({ q: Math.min(q, hi), b: b.slice() }); }
      else if (q >= lo && q < hi) out.push({ q, b: b.slice() });
    }
    const endQ = Math.max(hi === Infinity ? q1 : hi, q0);
    for (const [k, c] of open) for (let i = 0; i < c; i++) out.push({ q: Math.max(endQ, out.length ? out[out.length - 1].q : q0), b: [0x80 | (k >> 7), k & 127, 0] });
    return out.sort((x, y) => x.q - y.q);
  }
  // Basis-take buiten [a, b) behouden: noten die erin beginnen vervallen, noten die erin doorlopen worden bij a afgekapt.
  function outside(base, a, b) {
    const out = [], open = new Map();
    for (const x of base) {
      const k = nkey(x.b);
      if (isOn(x.b)) { const keep = x.q < a || x.q >= b; (open.get(k) || open.set(k, []).get(k)).push(keep ? x.q : null); if (keep) out.push({ q: x.q, b: x.b.slice() }); }
      else if (isOff(x.b)) { const l = open.get(k), s = l && l.shift(); if (s === undefined) { if (x.q < a || x.q >= b) out.push({ q: x.q, b: x.b.slice() }); } else if (s !== null) out.push({ q: s < a ? Math.min(x.q, a) : x.q, b: x.b.slice() }); }
      else if (x.q < a || x.q >= b) out.push({ q: x.q, b: x.b.slice() });
    }
    for (const [k, l] of open) for (const s of l) if (s !== null && s < a) out.push({ q: a, b: [0x80 | (k >> 7), k & 127, 0] });
    return out.sort((x, y) => x.q - y.q);
  }
  function finishTake(r, endE) {
    const t = r.track, passes = [];
    if (!r.loop) {
      const ev = r.captured.map((x) => ({ q: r.startQ + x.e, b: x.b }));
      passes.push({ n: 0, ev: passEvents(ev, r.startQ, Math.min(r.endQ, Math.max(r.startQ + endE, ev.length ? ev[ev.length - 1].q : 0)), r.region) });
    } else {
      const [a, b] = r.loop, L = b - a, last = passOf(r, endE);
      for (let k = 0; k <= last; k++) {
        const ev = r.captured.filter((x) => x.e >= k * L - 1e-9 && (x.e < (k + 1) * L || isOff(x.b))).map((x) => ({ q: a + x.e - k * L, b: x.b }));
        passes.push({ n: k, ev: passEvents(ev, a, k === last ? Math.min(b, a + endE - k * L) : b, r.region) });
      }
    }
    const made = [];
    for (const p of passes) {
      const notes = p.ev.filter((x) => isOn(x.b)).length; if (!notes) continue;
      const ev = r.region ? outside(r.base, r.region[0], r.region[1]).concat(p.ev).sort((x, y) => x.q - y.q) : p.ev;
      const tag = r.loop ? ` · ronde ${p.n + 1}` : (r.region ? ` · punch ${P.pun.l}–${P.pun.r}` : '');
      made.push({ notes, first: p.ev.find((x) => isOn(x.b)).q }); addTake(t, { name: `Take ${t.takes.length + 1}${tag}`, ev });
    }
    if (!made.length) { note(r.region ? 'Geen noten in het opnamegebied gespeeld; er is geen take gemaakt.' : 'Geen noten gespeeld; er is geen take gemaakt.'); return; }
    const n = made.reduce((s, x) => s + x.notes, 0), endQ = songQ(r, endE);
    note(made.length > 1 ? `${t.name}: ${made.length} takes opgenomen (${n} noten). De laatste ronde is actief; kies een andere in de takelijst.`
      : `${t.name}: ${n} noten opgenomen, eerste op ${fmtPos(made[0].first)}${r.loop ? '' : `, opname tot ${fmtPos(endQ)}`}.${r.region && r.base.length ? ' Buiten het gebied is de vorige take behouden.' : ''}`);
    app.log(true, `tracks: ${made.length} take(s) ${t.name} ${n} noten, eerste ${made[0].first.toFixed(3)} kwart, klok ${clk.src}${clk.bad ? ` (outputTimestamp ${clk.bad}× verworpen)` : ''}`);
  }
  function deleteTake(t, i) {
    if (!t.takes[i]) return; t.takes.splice(i, 1);
    t.take = t.takes.length ? Math.min(i, t.takes.length - 1) : -1;
    save(); draw(); prefreeze(); note(t.takes.length ? `Take verwijderd; actief: ${t.takes[t.take].name}.` : `Laatste take van ${t.name} verwijderd.`);
  }
  function addTake(t, take) {
    take.id = uid(); take.created = Date.now(); t.takes.push(take);
    while (t.takes.length > MAX_TAKES) { const drop = t.takes.findIndex((_, i) => i !== t.takes.length - 1); t.takes.splice(drop, 1); }
    t.take = t.takes.length - 1; save();
  }

  // ---------- bewerken ----------
  function quantize(t, grid) {
    const src = events(t); if (!src.length) { note('Deze track heeft nog geen noten.'); return; }
    const g = GRIDS[grid], snap = (q) => Math.max(0, Math.round(q / g) * g), pend = new Map(), out = [];
    for (const e of src) {
      const s = e.b[0] & 0xF0, k = (e.b[0] & 15) * 128 + e.b[1];
      if (s === 0x90 && e.b[2] > 0) { const d = snap(e.q) - e.q, n = { q: e.q + d, b: e.b.slice() }; out.push(n); (pend.get(k) || pend.set(k, []).get(k)).push({ d, on: n }); }
      else if (s === 0x80 || s === 0x90) { const l = pend.get(k), p = l && l.shift(); out.push({ q: p ? Math.max(p.on.q + g / 4, e.q + p.d) : e.q, b: e.b.slice() }); }
      else out.push({ q: e.q, b: e.b.slice() });
    }
    out.sort((x, y) => x.q - y.q);
    const name = $('trGrid').selectedOptions[0].textContent;
    addTake(t, { name: `${t.takes[t.take].name} · Q ${name}`, ev: out }); draw(); note(`${t.name}: gekwantiseerd op ${name} (nieuwe take; vorige blijft bewaard).`);
  }

  // ---------- export WAV (mix zoals de mixer staat) ----------
  async function exportWav() {
    if (mode !== 'idle') return;
    commitSound(); mode = 'prep'; ui(); clearTimeout(preT);
    try {
      const list = P.tracks.filter((t) => events(t).length);
      if (!list.length) { note('Nog niets om te exporteren.'); return; }
      for (let i = 0; i < list.length; i++) { if (!fresh(list[i])) note(`Mix renderen ${i + 1}/${list.length}: ${list[i].name}`); await ensureFrozen(list[i], 'Mix renderen'); }
      const sr = app.ctx.sampleRate, len = Math.max(...list.map((t) => cache.get(t.id).frames));
      note('Mix maken…'); const { L, R } = await mixDown(list, len, true);
      let end = len; while (end > sr && Math.abs(L[end - 1]) < 1e-5 && Math.abs(R[end - 1]) < 1e-5) end--;   // stille staart weg
      const wav = wav24(L, R, Math.min(len, end + Math.round(sr * 0.1)), sr);
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
      const file = new File([wav.data], `KURG_Tracks_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.wav`, { type: 'audio/wav' });
      window.__kurgTracksLast = { frames: wav.frames, sr, peak: wav.peak, size: file.size, name: file.name };
      $('trShare').hidden = false; $('trShare').onclick = () => app.shareFile(file, 'audio/wav', note);
      note(`WAV klaar: ${(wav.frames / sr).toFixed(1).replace('.', ',')} s, ${(file.size / 1048576).toFixed(1).replace('.', ',')} MB, piek ${wav.peak > 0 ? (20 * Math.log10(wav.peak)).toFixed(1).replace('.', ',') : '−∞'} dBFS${wav.peak >= 1 ? ' (clipping: zet master of volumes lager)' : ''}. Tik op Deel/bewaar.`);
    } catch (e) { note('Export mislukt: ' + e.message); }
    finally { mode = 'idle'; ui(); prefreeze(); }
  }
  function wav24(L, R, n, sr) {
    const buf = new ArrayBuffer(44 + n * 6), v = new DataView(buf), u8 = new Uint8Array(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) u8[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 6, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 6, true); v.setUint16(32, 6, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, n * 6, true);
    let o = 44, peak = 0;
    for (let i = 0; i < n; i++) for (const x of [L[i], R[i]]) { const a = Math.abs(x); if (a > peak) peak = a; const s = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388607))); u8[o++] = s & 255; u8[o++] = (s >> 8) & 255; u8[o++] = (s >> 16) & 255; }
    return { data: buf, frames: n, peak };
  }

  // ---------- UI ----------
  const nNotes = (t) => events(t).filter((e) => (e.b[0] & 0xF0) === 0x90 && e.b[2] > 0).length;
  const sndText = (t) => { const n = nNotes(t), st = !n ? '' : busy.has(t.id) ? ' · ⟳ rendert' : (t.id !== P.sel && fresh(t)) ? ' · ❄ bevroren' : '';
    return (t.sound ? `♪ ${t.sound.name || 'klank'}` : '') + ` · ${n ? n + ' noten' : 'nog geen noten'}` + st; };
  function drawStatus() { for (const li of document.querySelectorAll('#trList .trk')) { const t = P.tracks.find((x) => x.id === li.dataset.id), el = li.querySelector('.snd'); if (t && el) el.textContent = sndText(t); } if (mode === 'idle') ui(); }
  let meterRaf = 0; const tmp = new Float32Array(512);
  const level = (an) => { an.getFloatTimeDomainData(tmp); let m = 0; for (let i = 0; i < tmp.length; i++) { const a = Math.abs(tmp[i]); if (a > m) m = a; } return m; };
  const meterW = (pk) => pk <= 0 ? 0 : Math.max(0, Math.min(1, (20 * Math.log10(pk) + 48) / 48));   // −48…0 dBFS
  function meters() {
    cancelAnimationFrame(meterRaf);
    const step = () => {
      if (!bus) return;
      const m = level(bus.an); $('trMMeter').style.setProperty('--m', meterW(m)); if (m >= 1) $('trClip').hidden = false;
      const sel = document.querySelector('#trList .trk.sel .lv'); if (sel) sel.style.setProperty('--m', mode === 'play' ? 0 : meterW(level(bus.liveAn)));
      if (run) for (const n of run.nodes) { const el = document.querySelector(`#trList .trk[data-id="${n.t.id}"] .lv`); if (el) el.style.setProperty('--m', meterW(level(n.an))); }
      if (mode === 'play' || mode === 'rec') meterRaf = requestAnimationFrame(step);
      else for (const el of document.querySelectorAll('#trList .lv,#trMMeter')) el.style.setProperty('--m', 0);
    };
    meterRaf = requestAnimationFrame(step);
  }
  const note = (t) => { $('trNote').textContent = t; };
  const dbTxt = (v) => v > 0 ? `${(20 * Math.log10(v)).toFixed(1).replace('.', ',')} dB` : '−∞';
  const fmtPos = (q) => { const b = Math.floor(q / barQ()), r = q - b * barQ(), bt = Math.floor(r / beatQ()); return `${b + 1}.${bt + 1}`; };
  function ui() {
    const busy = mode !== 'idle', ready = !!app;
    $('trPlay').textContent = mode === 'play' ? '■ Stop' : '▶ Speel'; $('trPlay').classList.toggle('on', mode === 'play');
    $('trRec').textContent = mode === 'rec' ? '■ Stop' : '● Opnemen'; $('trRec').classList.toggle('on', mode === 'rec');
    $('trPlay').disabled = !ready || mode === 'prep' || mode === 'rec'; $('trRec').disabled = !ready || mode === 'prep' || mode === 'play' || !cur();
    for (const id of ['trMVol', 'trClick', 'trAdd', 'trExport', 'trNew', 'trBpm', 'trMeter', 'trCountIn', 'trQuant', 'trGrid', 'trBpmDn', 'trBpmUp', 'trCyc', 'trCycL', 'trCycR', 'trPun', 'trPunL', 'trPunR']) $(id).disabled = !ready || busy;
    for (const [k, id] of [['cyc', 'trCyc'], ['pun', 'trPun']]) { $(id).classList.toggle('on', P[k].on); $(id).setAttribute('aria-pressed', String(P[k].on)); $(id + 'L').value = P[k].l; $(id + 'R').value = P[k].r; $(id + 'L').max = maxBars(); $(id + 'R').max = maxBars() + 1; }
    $('trAdd').disabled = $('trAdd').disabled || P.tracks.length >= MAX_TRACKS;
    $('trQuant').disabled = $('trQuant').disabled || !events(cur()).length;
    $('trClick').classList.toggle('on', P.click); $('trClick').setAttribute('aria-pressed', String(P.click));
    $('trBpm').value = P.bpm; $('trMeter').value = `${P.num}/${P.den}`; $('trCountIn').value = String(P.countIn); $('trGrid').value = P.grid;
    const lim = maxQ(); $('trLimit').textContent = `max. ${Math.floor(lim / barQ())} maten · ${Math.round(Math.min(MAX_SEC, MAX_BARS * barQ() * qSec()))} s · ${P.tracks.length}/${MAX_TRACKS} tracks · geheugen ${memMB().toFixed(0)}/${RAM_MB()} MB${stats.rtf.length ? ` · render ${(stats.rtf.reduce((x, y) => x + y, 0) / stats.rtf.length).toFixed(2).replace('.', ',')}× realtime` : ''}`;
    $('trMVol').value = P.master; $('trMOut').textContent = dbTxt(P.master);
    for (const row of document.querySelectorAll('#trList .trk')) for (const el of row.querySelectorAll('button,input,select')) if (!el.classList.contains('live')) el.disabled = busy;
    edUi();
  }
  function draw() {
    const ul = $('trList'); ul.textContent = '';
    if (!P.tracks.length) { const li = document.createElement('li'); li.className = 'empty muted'; li.textContent = 'Nog geen tracks. Tik op + Track: de track krijgt de klank die de synth nu heeft.'; ul.appendChild(li); }
    const span = Math.max(4 * barQ(), Math.ceil((lastQ() + 0.001) / barQ()) * barQ(), ...[locQ(P.cyc), locQ(P.pun)].map((x) => x ? x[1] : 0));
    P.tracks.forEach((t, i) => {
      const li = document.createElement('li'); li.className = 'trk' + (t.id === P.sel ? ' sel' : ''); li.style.setProperty('--c', t.color); li.dataset.id = t.id;
      const el = (tag, props, parent = li) => { const e = Object.assign(document.createElement(tag), props); parent.appendChild(e); return e; };
      const head = el('div', { className: 'h' });
      const pick = el('button', { type: 'button', className: 'pick', textContent: String(i + 1), title: 'Selecteer track (laadt zijn klank in de synth)' }, head);
      pick.setAttribute('aria-pressed', String(t.id === P.sel)); pick.setAttribute('aria-label', `Selecteer ${t.name}`);
      pick.addEventListener('click', () => select(t.id));
      const nm = el('input', { type: 'text', value: t.name, maxLength: 24, className: 'nm', autocomplete: 'off', spellcheck: false, enterKeyHint: 'done' }, head);
      nm.setAttribute('aria-label', `Naam track ${i + 1}`); nm.addEventListener('change', () => { t.name = nm.value.trim() || `Track ${i + 1}`; save(); });
      const ms = (txt, key, aria) => { const b = el('button', { type: 'button', className: 'ms live' + (t[key] ? ' on' : ''), textContent: txt }, head); b.setAttribute('aria-pressed', String(t[key])); b.setAttribute('aria-label', aria);
        b.addEventListener('click', () => { t[key] = !t[key]; b.classList.toggle('on', t[key]); b.setAttribute('aria-pressed', String(t[key])); applyMix(); save(); }); };
      ms('M', 'mute', `Mute ${t.name}`); ms('S', 'solo', `Solo ${t.name}`);
      const snd = el('div', { className: 'snd muted', textContent: sndText(t) });
      const rw = el('div', { className: 'rollw' }); const cv = el('canvas', { className: 'roll' }, rw); el('i', { className: 'lv' }, rw); cv.setAttribute('aria-hidden', 'true'); cv.dataset.span = span; paint(cv, t, span);
      cv.addEventListener('click', () => select(t.id));
      const mix = el('div', { className: 'mx' });
      const rng = (lab, min, max, step, val, fn, fmt) => { const l = el('label', {}, mix); l.append(lab + ' '); const r = el('input', { type: 'range', min, max, step, value: val, className: 'live' }, l); const o = el('output', { textContent: fmt(val) }, l);
        r.addEventListener('input', () => { fn(+r.value); o.textContent = fmt(+r.value); applyMix(); }); r.addEventListener('change', save); };
      rng('Vol', 0, 1, 0.01, t.vol, (v) => { t.vol = v; }, (v) => v > 0 ? `${(20 * Math.log10(v)).toFixed(1).replace('.', ',')} dB` : '−∞');
      rng('Pan', -1, 1, 0.05, t.pan, (v) => { t.pan = v; }, (v) => Math.abs(v) < 0.025 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100));
      const tk = el('select', {}, mix); tk.setAttribute('aria-label', `Take ${t.name}`);
      if (!t.takes.length) tk.appendChild(new Option('geen take', '-1')); t.takes.forEach((x, k) => tk.appendChild(new Option(x.name, String(k))));
      tk.value = String(t.take); tk.addEventListener('change', () => { t.take = +tk.value; save(); draw(); prefreeze(); });
      const tkb = (txt, aria, fn) => { const b = el('button', { type: 'button', className: 'tkb', textContent: txt, disabled: !t.takes.length }, mix); b.setAttribute('aria-label', aria); b.addEventListener('click', fn); };
      tkb('✎', `Take hernoemen (${t.name})`, () => { const x = t.takes[t.take]; if (!x) return; const v = prompt('Naam van de take', x.name); if (v && v.trim()) { x.name = v.trim().slice(0, 40); save(); draw(); } });
      tkb('🗑', `Take verwijderen (${t.name})`, () => { const x = t.takes[t.take]; if (!x || !confirm(`${x.name} van ${t.name} verwijderen?`)) return; deleteTake(t, t.take); });
      const eb = el('button', { type: 'button', className: 'edb', textContent: '✎ Bewerk' }, mix); eb.setAttribute('aria-label', `${t.name} bewerken (regio's en pianorol)`);
      eb.addEventListener('click', () => openEditor(t.id, events(t).length ? 'reg' : 'roll'));
      const del = el('button', { type: 'button', className: 'del', textContent: 'Verwijder' }, mix);
      del.addEventListener('click', () => { if (!confirm(`${t.name} verwijderen?`)) return; P.tracks.splice(P.tracks.indexOf(t), 1); cache.delete(t.id); idbDel(t.id); if (P.sel === t.id) { P.sel = P.tracks.length ? P.tracks[0].id : null; if (P.sel) applySound(cur()); } save(); draw(); });
      ul.appendChild(li); void snd;
    });
    ui();
  }
  function paint(cv, t, span) {
    const w = cv.clientWidth || 600, h = cv.clientHeight || 34, dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); const g = cv.getContext('2d'); g.scale(dpr, dpr);
    g.fillStyle = '#0d0e0f'; g.fillRect(0, 0, w, h); g.strokeStyle = '#2b2e33';
    for (const [L, col] of [[locQ(P.cyc), 'rgba(240,182,74,.16)'], [locQ(P.pun), 'rgba(224,52,47,.22)']]) if (L) { g.fillStyle = col; g.fillRect(L[0] / span * w, 0, (L[1] - L[0]) / span * w, h); }
    for (let b = 0; b <= span / barQ(); b++) { const x = Math.round(b * barQ() / span * w) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    const ev = events(t); if (!ev.length) return;
    let lo = 127, hi = 0; for (const e of ev) if ((e.b[0] & 0xF0) === 0x90) { lo = Math.min(lo, e.b[1]); hi = Math.max(hi, e.b[1]); }
    const rows = Math.max(12, hi - lo + 1), on = new Map(); g.fillStyle = t.color;
    const bar = (n, q0, q1) => { const y = h - 3 - ((n - lo + 0.5) / rows) * (h - 6); g.fillRect(q0 / span * w, y - 1.5, Math.max(2, (q1 - q0) / span * w), 3); };
    for (const e of ev) { const s = e.b[0] & 0xF0; if (s === 0x90 && e.b[2] > 0) on.set(e.b[1], e.q); else if ((s === 0x80 || s === 0x90) && on.has(e.b[1])) { bar(e.b[1], on.get(e.b[1]), e.q); on.delete(e.b[1]); } }
  }
  function drawHead(q) {
    for (const cv of document.querySelectorAll('#trList canvas.roll')) {
      let hd = cv.parentNode.querySelector('.ph');
      if (!hd) { hd = document.createElement('i'); hd.className = 'ph'; cv.parentNode.appendChild(hd); }
      const span = +cv.dataset.span; hd.hidden = q < 0; if (q >= 0) hd.style.left = `calc(${Math.min(1, q / span) * 100}% - 1px)`;
    }
    edHead(q);
  }

  // ---------- bewerken (M4): regio's en pianorol ----------
  // Werkt op de actieve take van één track. De eerste wijziging maakt een kopie-take ("· bewerkt"), zodat het origineel
  // kiesbaar blijft; volgende wijzigingen in dezelfde sessie passen die kopie aan. Ongedaan maken/opnieuw: max. 60 stappen.
  // Noten intern als { n, v, ch, q0, q1 }; overige berichten (CC, pitchbend) als { q, b } en bewegen mee met regio's.
  let ed = null, clip = null;                  // clip = { len, notes, other } (relatief t.o.v. 0), blijft tussen tracks bewaard
  const ED_GRIDS = { '1': 1, '0.5': 0.5, '0.25': 0.25, '0.125': 0.125, 't8': 1 / 3, 't16': 1 / 6 };
  const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], isBlack = (n) => [1, 3, 6, 8, 10].includes(n % 12);
  const noteName = (n) => NN[n % 12] + (Math.floor(n / 12) - 1);
  function toNotes(ev) {
    const notes = [], other = [], open = new Map();
    for (const e of ev) {
      const k = nkey(e.b);
      if (isOn(e.b)) { const x = { n: e.b[1], v: e.b[2], ch: e.b[0] & 15, q0: e.q, q1: null }; notes.push(x); (open.get(k) || open.set(k, []).get(k)).push(x); }
      else if (isOff(e.b)) { const l = open.get(k), x = l && l.shift(); if (x) x.q1 = Math.max(e.q, x.q0 + 1 / 64); }
      else other.push({ q: e.q, b: e.b.slice() });
    }
    for (const x of notes) if (x.q1 == null) x.q1 = x.q0 + 0.25;
    return { notes, other };
  }
  function fromNotes(notes, other) {
    const ev = [];
    for (const x of notes) { ev.push({ q: x.q0, b: [0x90 | x.ch, x.n, x.v], o: 2 }, { q: x.q1, b: [0x80 | x.ch, x.n, 0], o: 0 }); }
    for (const e of other) ev.push({ q: e.q, b: e.b.slice(), o: 1 });
    ev.sort((a, b) => a.q - b.q || a.o - b.o);                              // gelijke tijd: eerst note-off, dan CC, dan note-on
    return ev.map((e) => ({ q: e.q, b: e.b }));
  }
  const edTrack = () => ed && P.tracks.find((t) => t.id === ed.tid);
  const edGrid = () => ED_GRIDS[ed.grid] || 0.25;
  function openEditor(id, m = 'reg') {
    if (mode === 'rec' || mode === 'prep') return;
    if (id !== P.sel) { if (mode !== 'idle') return; select(id); }
    const t = P.tracks.find((x) => x.id === id); if (!t) return;
    const d = toNotes(events(t));
    ed = { tid: id, mode: m, notes: d.notes, other: d.other, sel: new Set(), undo: [], redo: [], forked: false, range: null, anchor: -1, grid: P.grid in ED_GRIDS ? P.grid : '0.25', view: null, drag: null };
    let lo = 127, hi = 0; for (const x of ed.notes) { lo = Math.min(lo, x.n); hi = Math.max(hi, x.n); }
    const mid = ed.notes.length ? Math.round((lo + hi) / 2) : 60;
    ed.view = { q0: 0, span: Math.min(maxQ(), Math.max(4 * barQ(), Math.ceil((lastQ() + 0.001) / barQ()) * barQ())), top: Math.min(127, mid + 12) };
    $('pTrk').classList.add('ed'); document.body.classList.add('trEdit'); $('pTrk').scrollTop = 0; $('trEd').hidden = false; $('trEdName').textContent = t.name; $('trEdName').style.color = t.color;
    setEdMode(m);
  }
  function closeEditor() {
    if (!ed) return; ed = null; $('trEd').hidden = true; $('pTrk').classList.remove('ed'); document.body.classList.remove('trEdit');
    draw(); prefreeze(); dispatchEvent(new Event('resize'));
  }
  function setEdMode(m) {
    ed.mode = m; ed.drag = null;
    for (const [id, v] of [['trEdReg', 'reg'], ['trEdRoll', 'roll']]) { $(id).classList.toggle('on', m === v); $(id).setAttribute('aria-pressed', String(m === v)); }
    for (const el of document.querySelectorAll('#trEd [data-m]')) el.hidden = el.dataset.m !== m;
    if (m === 'roll' && ed.view.span > 8 * barQ()) ed.view.span = 4 * barQ();
    edSize();
    if (m === 'roll' && !ed.centered) {                                  // eerste keer: noten verticaal in beeld
      ed.centered = true; const g = geo(); let lo = 127, hi = 0; for (const x of ed.notes) { lo = Math.min(lo, x.n); hi = Math.max(hi, x.n); }
      ed.view.top = ed.notes.length ? Math.round((lo + hi) / 2 + g.rows / 2) : 60 + Math.round(g.rows / 2);
      const first = ed.notes.length ? Math.min(...ed.notes.map((x) => x.q0)) : 0; ed.view.q0 = Math.floor(first / barQ()) * barQ();
    }
    edUi(); edDraw();
  }
  function edSize() {
    if (!ed) return;
    const cv = $('trEdCv'), pane = $('pTrk'), top = cv.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    const h = Math.max(100, Math.min(560, pane.clientHeight - top - 8));
    cv.style.height = h + 'px';
  }
  // Toestand vastleggen vóór een wijziging; schrijven = kopie-take maken (eerste keer) of die bijwerken.
  const snap = () => JSON.stringify({ n: ed.notes, o: ed.other });
  function edBegin() { ed.undo.push(snap()); if (ed.undo.length > 60) ed.undo.shift(); ed.redo = []; }
  function edWrite() {
    const t = edTrack(); if (!t) return;
    const maxq = maxQ();
    ed.notes = ed.notes.filter((x) => x.q0 >= 0 && x.q0 < maxq && x.n >= 0 && x.n <= 127);
    for (const x of ed.notes) { x.q1 = Math.min(Math.max(x.q1, x.q0 + 1 / 64), maxq + TAIL_SEC / qSec()); x.v = Math.max(1, Math.min(127, Math.round(x.v))); }
    ed.other = ed.other.filter((e) => e.q >= 0 && e.q < maxq);
    const ev = fromNotes(ed.notes, ed.other);
    if (!ed.forked || !t.takes[t.take] || t.takes[t.take].id !== ed.takeId) {
      const base = t.takes[t.take]; addTake(t, { name: `${base ? base.name.replace(/ · bewerkt$/, '') : 'Take ' + (t.takes.length + 1)} · bewerkt`, ev }); ed.forked = true; ed.takeId = t.takes[t.take].id;
    } else { t.takes[t.take].ev = ev; save(); }
    edUi(); edDraw();
  }
  function edUndo(redo) {
    const from = redo ? ed.redo : ed.undo, to = redo ? ed.undo : ed.redo; if (!from.length) return;
    to.push(snap()); const s = JSON.parse(from.pop()); ed.notes = s.n; ed.other = s.o; ed.sel.clear(); edWrite();
    note(redo ? 'Opnieuw uitgevoerd.' : 'Ongedaan gemaakt.');
  }

  // --- regio's: maatbereik [a, b) ---
  // Knippen: noten die vóór a beginnen en erin doorlopen, worden bij a afgekapt; noten die in het bereik beginnen en
  // erna doorlopen, worden bij b afgekapt. Zo blijft alles buiten het bereik ongewijzigd (zoals splitsen in Logic).
  const rangeQ = () => ed.range ? [ed.range[0] * barQ(), (ed.range[1] + 1) * barQ()] : null;
  function extract(a, b, remove) {
    const keep = [], inN = [], inO = [];
    for (const x of ed.notes) {
      if (x.q0 >= a && x.q0 < b) { inN.push({ ...x, q0: x.q0 - a, q1: Math.min(x.q1, b) - a }); if (!remove) keep.push(x); }
      else { if (remove && x.q0 < a && x.q1 > a) x.q1 = a; keep.push(x); }
    }
    const keepO = [];
    for (const e of ed.other) { if (e.q >= a && e.q < b) { inO.push({ q: e.q - a, b: e.b.slice() }); if (!remove) keepO.push(e); } else keepO.push(e); }
    if (remove) { ed.notes = keep; ed.other = keepO; }
    return { len: b - a, notes: inN, other: inO };
  }
  function insert(c, at) {
    for (const x of c.notes) ed.notes.push({ ...x, q0: x.q0 + at, q1: x.q1 + at });
    for (const e of c.other) ed.other.push({ q: e.q + at, b: e.b.slice() });
  }
  function regOp(op) {
    if (mode !== 'idle') return;
    const r = rangeQ(), bars = ed.range ? ed.range[1] - ed.range[0] + 1 : 0, lab = ed.range ? `maat ${ed.range[0] + 1}${bars > 1 ? `–${ed.range[1] + 1}` : ''}` : '';
    if (op === 'paste') {
      if (!clip) { note('Klembord is leeg: kies eerst Knip of Kopieer.'); return; }
      const at = r ? r[0] : 0; edBegin(); insert(clip, at); edWrite();
      const nb = Math.round(clip.len / barQ()); ed.range = [Math.round(at / barQ()), Math.round(at / barQ()) + nb - 1]; edDraw();
      note(`Geplakt op maat ${Math.round(at / barQ()) + 1} (${clip.notes.length} noten). Bestaande noten blijven staan.`); return;
    }
    if (!r) { note('Tik eerst op een maat (en eventueel op een tweede maat voor een bereik).'); return; }
    if (op === 'copy') { clip = extract(r[0], r[1], false); note(`${lab} gekopieerd (${clip.notes.length} noten).`); edUi(); return; }
    edBegin();
    if (op === 'cut') { clip = extract(r[0], r[1], true); note(`${lab} geknipt (${clip.notes.length} noten). Tik op een maat en kies Plak, ook op een andere track.`); }
    else if (op === 'del') { const c = extract(r[0], r[1], true); note(`${lab} gewist (${c.notes.length} noten).`); }
    else if (op === 'dup') { const c = extract(r[0], r[1], false); if (r[1] >= maxQ()) { ed.undo.pop(); note('Geen ruimte meer na dit bereik.'); return; } insert(c, r[1]); ed.range = [ed.range[1] + 1, ed.range[1] + bars]; note(`${lab} gedupliceerd naar maat ${ed.range[0] + 1}.`); }
    else if (op === 'left' || op === 'right') {
      const d = op === 'left' ? -1 : 1; if (ed.range[0] + d < 0 || (ed.range[1] + 1 + d) * barQ() > maxQ() + 1e-9) { ed.undo.pop(); note('Kan niet verder verplaatsen.'); return; }
      const c = extract(r[0], r[1], true); insert(c, r[0] + d * barQ()); ed.range = [ed.range[0] + d, ed.range[1] + d]; note(`Verplaatst naar maat ${ed.range[0] + 1}.`);
    }
    edWrite();
  }

  // --- pianorol ---
  function geo() {
    const cv = $('trEdCv'), w = cv.clientWidth || 600, h = cv.clientHeight || 200, kw = ed.mode === 'roll' ? 38 : 0, ruler = 16;
    const rows = ed.mode === 'roll' ? Math.max(8, Math.floor((h - ruler) / Math.max(11, Math.min(18, (h - ruler) / 20)))) : 0;
    const rowH = ed.mode === 'roll' ? (h - ruler) / rows : 0, ppq = (w - kw) / ed.view.span;
    return { w, h, kw, ruler, rows, rowH, ppq,
      x: (q) => kw + (q - ed.view.q0) * ppq, q: (x) => ed.view.q0 + (x - kw) / ppq,
      y: (n) => ruler + (ed.view.top - n) * rowH, n: (y) => ed.view.top - Math.floor((y - ruler) / rowH) };
  }
  function clampView() {
    const v = ed.view, total = Math.max(maxQ(), v.span);
    v.span = Math.max(beatQ(), Math.min(total, v.span)); v.q0 = Math.max(0, Math.min(total - v.span, v.q0));
    if (ed.mode === 'roll') { const g = geo(); v.top = Math.max(g.rows - 1, Math.min(127, Math.round(v.top))); }
  }
  function edDraw() {
    if (!ed) return;
    clampView();
    const cv = $('trEdCv'), g = geo(), dpr = Math.min(2, devicePixelRatio || 1), t = edTrack(); if (!t) return;
    cv.width = Math.round(g.w * dpr); cv.height = Math.round(g.h * dpr); const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0d0e0f'; c.fillRect(0, 0, g.w, g.h);
    const q1 = ed.view.q0 + ed.view.span;
    if (ed.mode === 'roll') for (let n = ed.view.top; n > ed.view.top - g.rows; n--) { c.fillStyle = isBlack(n) ? '#121315' : '#191b1e'; c.fillRect(g.kw, g.y(n), g.w - g.kw, g.rowH); if (n % 12 === 0) { c.fillStyle = '#2b2e33'; c.fillRect(g.kw, g.y(n) + g.rowH - 1, g.w - g.kw, 1); } }
    for (const [L, col] of [[locQ(P.cyc), 'rgba(240,182,74,.12)'], [locQ(P.pun), 'rgba(224,52,47,.16)']]) if (L) { c.fillStyle = col; c.fillRect(g.x(L[0]), g.ruler, (L[1] - L[0]) * g.ppq, g.h); }
    const r = ed.mode === 'reg' && rangeQ(); if (r) { c.fillStyle = 'rgba(95,179,232,.22)'; c.fillRect(g.x(r[0]), 0, (r[1] - r[0]) * g.ppq, g.h); }
    const gr = edGrid(), fine = gr * g.ppq >= 6;
    for (let q = Math.floor(ed.view.q0 / gr) * gr; q <= q1 + 1e-9; q += gr) {
      const bar = Math.abs(q / barQ() - Math.round(q / barQ())) < 1e-6, beat = Math.abs(q / beatQ() - Math.round(q / beatQ())) < 1e-6;
      if (!bar && !beat && !fine) continue;
      c.fillStyle = bar ? '#4a4e55' : beat ? '#2b2e33' : '#1f2125'; c.fillRect(Math.round(g.x(q)), g.ruler, 1, g.h);
      if (bar) { c.fillStyle = '#a9adb3'; c.font = '11px system-ui,sans-serif'; c.fillText(String(Math.round(q / barQ()) + 1), g.x(q) + 3, 12); }
    }
    c.fillStyle = '#2b2e33'; c.fillRect(0, g.ruler - 1, g.w, 1);
    if (ed.mode === 'roll') {
      for (const x of ed.notes) {
        if (x.q1 < ed.view.q0 || x.q0 > q1 || x.n > ed.view.top || x.n <= ed.view.top - g.rows) continue;
        const s = ed.sel.has(x), X = g.x(x.q0), W = Math.max(3, (x.q1 - x.q0) * g.ppq - 1), Y = g.y(x.n) + 1, H = Math.max(3, g.rowH - 2);
        c.globalAlpha = 0.45 + 0.55 * x.v / 127; c.fillStyle = s ? '#ffffff' : t.color; c.fillRect(X, Y, W, H); c.globalAlpha = 1;
        if (s) { c.strokeStyle = t.color; c.lineWidth = 2; c.strokeRect(X + 1, Y + 1, W - 2, H - 2); }
        if (W > 14) { c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(X + W - 5, Y + 2, 2, H - 4); }
      }
      for (let n = ed.view.top; n > ed.view.top - g.rows; n--) { c.fillStyle = isBlack(n) ? '#222' : '#e8e8e8'; c.fillRect(0, g.y(n), g.kw - 2, g.rowH - (isBlack(n) ? 0 : 1)); if (n % 12 === 0 && g.rowH >= 9) { c.fillStyle = '#333'; c.font = `${Math.min(11, g.rowH - 1)}px system-ui,sans-serif`; c.fillText(noteName(n), 3, g.y(n) + g.rowH - 2); } }
    } else {
      let lo = 127, hi = 0; for (const x of ed.notes) { lo = Math.min(lo, x.n); hi = Math.max(hi, x.n); }
      const rows = Math.max(12, hi - lo + 1), H = g.h - g.ruler - 6; c.fillStyle = t.color;
      for (const x of ed.notes) { if (x.q1 < ed.view.q0 || x.q0 > q1) continue; const y = g.ruler + 3 + (hi - x.n + 0.5) / rows * H; c.fillRect(g.x(x.q0), y - 2, Math.max(2, (x.q1 - x.q0) * g.ppq), Math.max(3, H / rows - 1)); }
    }
    edHead(run ? posQ() : -1);
  }
  function edHead(q) {
    if (!ed) return; const h = $('trEdPh'); $('trEdPos').textContent = fmtPos(Math.max(0, q)); if (q < 0) { h.hidden = true; return; }
    const g = geo(), x = g.x(q); h.hidden = x < g.kw || x > g.w; h.style.left = `${x - 1}px`;
  }
  function edUi() {
    if (!ed) return; const busy = mode !== 'idle';
    $('trEdPlay').textContent = mode === 'play' ? '■' : '▶'; $('trEdPlay').disabled = mode === 'prep' || mode === 'rec'; $('trEdPlay').classList.toggle('on', mode === 'play');
    $('trEdUndo').disabled = busy || !ed.undo.length; $('trEdRedo').disabled = busy || !ed.redo.length;
    $('trEdPaste').disabled = busy || !clip;
    for (const id of ['trEdCut', 'trEdCopy', 'trEdDel', 'trEdDup', 'trEdL', 'trEdR']) $(id).disabled = busy || !ed.range;
    for (const id of ['trEdNDel', 'trEdQ', 'trEdVel']) $(id).disabled = busy || (!ed.sel.size && id !== 'trEdQ') || (id === 'trEdQ' && !ed.notes.length);
    const s = [...ed.sel]; $('trEdVel').value = s.length ? Math.round(s.reduce((a, x) => a + x.v, 0) / s.length) : 100; $('trEdVelO').textContent = s.length ? $('trEdVel').value : '–';
    $('trEdSel').textContent = ed.mode === 'reg' ? (ed.range ? `maat ${ed.range[0] + 1}${ed.range[1] > ed.range[0] ? '–' + (ed.range[1] + 1) : ''}` : 'geen maat') : (s.length === 1 ? `${noteName(s[0].n)} · ${fmtPos(s[0].q0)}` : `${s.length} noten`);
    $('trEdGrid').value = ed.grid;
  }
  let prevT = 0;
  function preview(n, v) { if (!app || !app.eng || mode !== 'idle') return; app.ctx.resume(); clearTimeout(prevT); app.panic(); app.eng.midi([0x90, n, v || 100]); prevT = setTimeout(() => app.eng && app.eng.midi([0x80, n, 0]), 220); }
  function hit(g, px, py) {
    const n = g.n(py), slop = 6;
    let best = null;
    for (const x of ed.notes) { if (x.n !== n) continue; const X0 = g.x(x.q0), X1 = Math.max(X0 + 3, g.x(x.q1)); if (px >= X0 - slop && px <= X1 + slop) { if (!best || Math.abs(px - (X0 + X1) / 2) < Math.abs(px - (g.x(best.q0) + g.x(best.q1)) / 2)) best = x; } }
    if (!best) return null;
    const X1 = g.x(best.q1), W = X1 - g.x(best.q0);
    return { x: best, edge: W > 18 && px > X1 - Math.min(16, W * 0.35) };
  }
  function pDown(e) {
    if (!ed) return; const cv = $('trEdCv'), b = cv.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top, g = geo();
    cv.setPointerCapture && cv.setPointerCapture(e.pointerId); e.preventDefault();
    const d = { id: e.pointerId, px, py, moved: false, q0: ed.view.q0, top: ed.view.top, kind: 'pan' };
    if (ed.mode === 'roll' && mode === 'idle') {
      if (px < g.kw) { if (py > g.ruler) preview(g.n(py)); d.kind = 'key'; }
      else if (py > g.ruler) { const h = hit(g, px, py); if (h) {
        if (!ed.sel.has(h.x)) { ed.sel.clear(); ed.sel.add(h.x); }
        d.kind = h.edge ? 'len' : 'move'; d.note = h.x; d.orig = [...ed.sel].map((x) => ({ x, q0: x.q0, q1: x.q1, n: x.n })); d.snap = snap(); preview(h.x.n, h.x.v); edUi(); edDraw();
      } }
    }
    ed.drag = d;
  }
  function pMove(e) {
    const d = ed && ed.drag; if (!d || d.id !== e.pointerId) return;
    const cv = $('trEdCv'), b = cv.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top, g = geo();
    if (!d.moved && Math.hypot(px - d.px, py - d.py) < 7) return; d.moved = true;
    if (d.kind === 'pan') { ed.view.q0 = d.q0 - (px - d.px) / g.ppq; if (ed.mode === 'roll') ed.view.top = d.top + Math.round((py - d.py) / g.rowH); edDraw(); return; }
    if (d.kind === 'key') return;
    const gr = edGrid(), dq = Math.round((px - d.px) / g.ppq / gr) * gr;
    if (d.kind === 'move') {
      const dn = -Math.round((py - d.py) / g.rowH), minQ0 = Math.min(...d.orig.map((o) => o.q0));
      const dqq = Math.max(-minQ0, dq);
      for (const o of d.orig) { o.x.q0 = o.q0 + dqq; o.x.q1 = o.q1 + dqq; o.x.n = Math.max(0, Math.min(127, o.n + dn)); }
      if (dn !== d.dn && d.orig.length) { d.dn = dn; preview(d.note.n, d.note.v); }
    } else for (const o of d.orig) o.x.q1 = Math.max(o.q0 + gr / 2, o.q1 + dq);
    edDraw();
  }
  function pUp(e) {
    const d = ed && ed.drag; if (!d || d.id !== e.pointerId) return; ed.drag = null;
    const cv = $('trEdCv'), b = cv.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top, g = geo();
    if (d.kind === 'move' || d.kind === 'len') {
      if (d.moved && d.orig.some((o) => o.x.q0 !== o.q0 || o.x.q1 !== o.q1 || o.x.n !== o.n)) { ed.undo.push(d.snap); if (ed.undo.length > 60) ed.undo.shift(); ed.redo = []; edWrite(); }
      edUi(); return;
    }
    if (d.moved || d.kind === 'key' || mode !== 'idle' || py < g.ruler && ed.mode === 'roll') { if (!d.moved && py < g.ruler && ed.mode === 'roll') { /* liniaal: niets */ } edDraw(); return; }
    if (ed.mode === 'reg') {                                        // tik = maat kiezen; tweede tik = bereik
      const bar = Math.floor(g.q(px) / barQ()); if (bar < 0 || bar * barQ() >= maxQ()) return;
      if (ed.range && ed.range[0] === bar && ed.range[1] === bar) { ed.range = null; ed.anchor = -1; }
      else if (ed.anchor >= 0 && ed.range && ed.range[0] === ed.range[1] && bar !== ed.anchor) { ed.range = [Math.min(ed.anchor, bar), Math.max(ed.anchor, bar)]; ed.anchor = -1; }
      else { ed.range = [bar, bar]; ed.anchor = bar; }
      edUi(); edDraw(); return;
    }
    if (ed.sel.size) { ed.sel.clear(); edUi(); edDraw(); return; }  // tik op leeg met selectie = deselecteren
    const gr = edGrid(), q = Math.floor(g.q(px) / gr + 1e-9) * gr, n = g.n(py);
    if (q < 0 || q >= maxQ() || n < 0 || n > 127) return;
    edBegin(); const x = { n, v: 100, ch: 0, q0: q, q1: q + gr }; ed.notes.push(x); ed.sel.clear(); ed.sel.add(x); edWrite(); preview(n);
    note(`Noot ${noteName(n)} op ${fmtPos(q)} toegevoegd.`);
  }
  function rollOp(op) {
    if (mode !== 'idle') return;
    if (op === 'all') { ed.sel = new Set(ed.notes); edUi(); edDraw(); return; }
    if (op === 'del') { if (!ed.sel.size) return; edBegin(); const n = ed.sel.size; ed.notes = ed.notes.filter((x) => !ed.sel.has(x)); ed.sel.clear(); edWrite(); note(`${n} noot/noten gewist.`); return; }
    if (op === 'q') { const list = ed.sel.size ? [...ed.sel] : ed.notes; if (!list.length) return; edBegin(); const gr = edGrid();
      for (const x of list) { const L = x.q1 - x.q0, q = Math.max(0, Math.round(x.q0 / gr) * gr); x.q0 = q; x.q1 = q + Math.max(gr / 2, L); }
      edWrite(); note(`${list.length} noten gekwantiseerd op ${$('trEdGrid').selectedOptions[0].textContent}.`); }
  }
  function edZoom(f) { const v = ed.view, mid = v.q0 + v.span / 2; v.span *= f; clampView(); v.q0 = mid - v.span / 2; edDraw(); }

  // ---------- bediening ----------
  function wire() {
    $('trPlay').addEventListener('click', () => mode === 'play' ? stop() : start(false));
    $('trRec').addEventListener('click', () => mode === 'rec' ? stop() : start(true));
    $('trAdd').addEventListener('click', () => {
      if (P.tracks.length >= MAX_TRACKS || mode !== 'idle') return;
      commitSound(); const t = newTrack(P.tracks.length, snapshot()); P.tracks.push(t); P.sel = t.id; save(); draw();
      note(`${t.name} gemaakt met de klank ${t.sound.name || ''}. Kies een andere klank op Besturing of in de programmalijst; die hoort bij deze track.`);
    });
    const setBpm = (v) => { P.bpm = Math.min(300, Math.max(30, Math.round(v) || 120)); clampLoc(P.cyc); clampLoc(P.pun); save(); ui(); };
    $('trBpm').addEventListener('change', () => setBpm(+$('trBpm').value));
    $('trBpmDn').addEventListener('click', () => setBpm(P.bpm - 1)); $('trBpmUp').addEventListener('click', () => setBpm(P.bpm + 1));
    $('trMeter').addEventListener('change', () => { const [n, d] = $('trMeter').value.split('/').map(Number); P.num = n; P.den = d; clampLoc(P.cyc); clampLoc(P.pun); save(); draw(); });
    $('trCountIn').addEventListener('change', () => { P.countIn = +$('trCountIn').value; save(); });
    $('trClick').addEventListener('click', () => { P.click = !P.click; save(); ui(); });
    $('trGrid').addEventListener('change', () => { P.grid = $('trGrid').value; save(); });
    $('trQuant').addEventListener('click', () => { const t = cur(); if (t) quantize(t, P.grid); });
    $('trExport').addEventListener('click', exportWav);
    for (const [k, id] of [['cyc', 'trCyc'], ['pun', 'trPun']]) {
      $(id).addEventListener('click', () => { P[k].on = !P[k].on; clampLoc(P[k]); save(); draw();
        if (P[k].on) note(k === 'cyc' ? `Cycle aan: maat ${P.cyc.l} tot ${P.cyc.r}. Afspelen herhaalt dit stuk; opnemen maakt per ronde een take.` : `Punch aan: opnemen vervangt alleen maat ${P.pun.l} tot ${P.pun.r}; de rest van de take blijft.`); });
      for (const side of ['L', 'R']) $(id + side).addEventListener('change', () => { const L = P[k], v = +$(id + side).value; if (side === 'L') { L.l = v; if (L.r <= L.l) L.r = L.l + 1; } else { L.r = v; if (L.l >= L.r) L.l = L.r - 1; } clampLoc(L); save(); draw(); });
    }
    $('trMVol').addEventListener('input', () => { P.master = +$('trMVol').value; $('trMOut').textContent = dbTxt(P.master); applyMix(); });
    $('trMVol').addEventListener('change', save);
    $('trClip').addEventListener('click', () => { $('trClip').hidden = true; });
    $('trNew').addEventListener('click', () => { if (mode !== 'idle' || (P.tracks.length && !confirm('Nieuw project? Alle tracks worden verwijderd.'))) return; P = blankProject(); cache.clear(); idbClear(); save(); applyMix(); draw(); note('Nieuw project.'); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && mode !== 'idle') { stopAll(false); note('Gestopt: de app ging naar de achtergrond. Wat al is opgenomen, is bewaard.'); } });
    let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (ed) { edSize(); edDraw(); } else if (mode === 'idle') draw(); }, 200); });
    // M4: editor
    const on = (id, f) => $(id).addEventListener('click', f);
    on('trEdClose', closeEditor); on('trEdPlay', () => mode === 'play' ? stop() : start(false)); on('trEdReg', () => setEdMode('reg')); on('trEdRoll', () => setEdMode('roll'));
    on('trEdUndo', () => edUndo(false)); on('trEdRedo', () => edUndo(true)); on('trEdZi', () => edZoom(0.5)); on('trEdZo', () => edZoom(2));
    for (const [id, op] of [['trEdCut', 'cut'], ['trEdCopy', 'copy'], ['trEdPaste', 'paste'], ['trEdDel', 'del'], ['trEdDup', 'dup'], ['trEdL', 'left'], ['trEdR', 'right']]) on(id, () => regOp(op));
    for (const [id, op] of [['trEdAll', 'all'], ['trEdNDel', 'del'], ['trEdQ', 'q']]) on(id, () => rollOp(op));
    $('trEdGrid').addEventListener('change', () => { ed.grid = $('trEdGrid').value; edDraw(); });
    $('trEdVel').addEventListener('input', () => { $('trEdVelO').textContent = $('trEdVel').value; });
    $('trEdVel').addEventListener('change', () => { if (!ed || !ed.sel.size || mode !== 'idle') return; edBegin(); for (const x of ed.sel) x.v = +$('trEdVel').value; edWrite(); });
    const cv = $('trEdCv'); cv.addEventListener('pointerdown', pDown); cv.addEventListener('pointermove', pMove); cv.addEventListener('pointerup', pUp);
    cv.addEventListener('pointercancel', () => { if (ed && ed.drag && ed.drag.snap) { const s = JSON.parse(ed.drag.snap); ed.notes = s.n; ed.other = s.o; ed.sel.clear(); } if (ed) { ed.drag = null; edDraw(); } });
    cv.addEventListener('wheel', (e) => { if (!ed) return; e.preventDefault(); const g = geo(); if (e.ctrlKey) edZoom(e.deltaY > 0 ? 1.25 : 0.8); else { ed.view.q0 += (e.deltaX || (e.shiftKey ? e.deltaY : 0)) / g.ppq; if (ed.mode === 'roll' && !e.shiftKey) ed.view.top -= Math.sign(e.deltaY); edDraw(); } }, { passive: false });
    document.addEventListener('keydown', (e) => { if (!ed || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return; if ((e.key === 'Delete' || e.key === 'Backspace') && ed.mode === 'roll') { e.preventDefault(); rollOp('del'); } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); edUndo(e.shiftKey); } });
  }

  // ---------- opstart ----------
  (async () => {
    P = Object.assign(blankProject(), (await load()) || {});
    const B = blankProject(); for (const k of ['cyc', 'pun']) P[k] = Object.assign(B[k], P[k] || {});
    wire(); draw(); note('Start de synth om tracks op te nemen.');
    const ready = () => {
      app = window.__kurgApp; app.onMidi(onMidi);
      try { setupBus(); } catch (e) { app.log(false, 'tracks: bus: ' + e.message); }
      if (P.master == null) P.master = 1;
      if (cur()) applySound(cur());
      note(P.tracks.length ? `Project geladen: ${P.tracks.length} track(s). De synth heeft de klank van de geselecteerde track.` : 'Tik op + Track om te beginnen.');
      prefreeze(); meters();
      const importTrack = (name, sound, ev) => { if (P.tracks.length >= MAX_TRACKS) return null; const t = newTrack(P.tracks.length, sound); t.name = name; P.tracks.push(t); addTake(t, { name: 'Import', ev }); draw(); prefreeze(); return t.id; };
      // P1: project vervangen door een (door project_io.js gecontroleerd) bestand; bevroren audio wordt opnieuw gemaakt.
      const replaceProject = (obj) => {
        if (mode !== 'idle') throw new Error('stop eerst afspelen of opnemen');
        if (ed) closeEditor(); app.panic();
        const B = blankProject(); P = Object.assign(B, obj); for (const k of ['cyc', 'pun']) P[k] = Object.assign(blankProject()[k], obj[k] || {});
        clampLoc(P.cyc); clampLoc(P.pun); if (!cur()) P.sel = P.tracks.length ? P.tracks[0].id : null;
        cache.clear(); idbClear(); applied = null; save(); if (cur()) applySound(cur()); applyMix(); draw(); ui(); prefreeze();
        return P.tracks.length;
      };
      window.__kurgTracks = { replaceProject, commit: commitSound, limits: { MAX_TRACKS, MAX_TAKES, MAX_BARS }, get project() { return P; }, get mode() { return mode; }, start, stop, select, elQ, openEditor, closeEditor, get ed() { return ed; }, get clip() { return clip; }, edGeo: () => geo(), regOp, rollOp, edUndo, toNotes, fromNotes, locQ: () => ({ cyc: locQ(P.cyc), pun: locQ(P.pun) }), deleteTake, quantize: (g) => quantize(cur(), g), exportWav, posQ, cache, events, stats, fresh, mixDown, pcm, get bus() { return bus; }, get budgetMB() { return RAM_MB(); }, importTrack, get run() { return run; } };
      ui();
    };
    if (window.__kurgApp) ready(); else addEventListener('kurg:ready', ready, { once: true });
  })();
})();
