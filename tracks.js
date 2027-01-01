// KURG R3 v3 – Tracks-module (fase M1): multitrack-opname in een eigen tabblad.
// Model: per track een klank (parameter-snapshot) + noten (MIDI in kwartnoten) + takes; mixer in Web Audio.
// Opnemen: de geselecteerde track speelt live via de bestaande engine; de andere tracks zijn "bevroren":
// offline gerenderd door kurg-render-worker.js (dezelfde ongewijzigde WASM) en afgespeeld als audio.
// Engine, DSP en parameter-ID's blijven ongewijzigd; deze laag gebruikt alleen window.__kurgApp (PWA-T1).
/* global KURG_WASM_B64 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MAX_TRACKS = 8, MAX_BARS = 64, MAX_SEC = 180, TAIL_SEC = 3, MAX_TAKES = 8;
  const COLORS = ['#e45d72', '#5fb3e8', '#8fd16a', '#f0b64a', '#b58cf0', '#4fd1c5', '#f08a5d', '#d6d6d6'];
  const GRIDS = { '1': 1, '0.5': 0.5, '0.25': 0.25, 't8': 1 / 3, 't16': 1 / 6 };
  let app = null, wasm = null, worker = null, wid = 0; const waits = new Map();
  let P = null;                               // project
  let mode = 'idle';                          // idle | prep | play | rec
  let run = null;                             // { T0, nodes, q0, timer, raf, captured, clickQ }
  let pidsGlob = null;                        // indexen van glob.*-parameters (niet per track)
  const cache = new Map();                    // track-id -> { key, buf }
  const uid = () => Math.random().toString(36).slice(2, 9);

  // ---------- project ----------
  const newTrack = (i, sound) => ({ id: uid(), name: `Track ${i + 1}`, color: COLORS[i % COLORS.length], sound, vol: 0.8, pan: 0, mute: false, solo: false, takes: [], take: -1 });
  const blankProject = () => ({ v: 1, bpm: 120, num: 4, den: 4, click: true, countIn: 1, grid: '0.25', tracks: [], sel: null });
  const cur = () => P.tracks.find((t) => t.id === P.sel) || null;
  const events = (t) => (t && t.take >= 0 && t.takes[t.take]) ? t.takes[t.take].ev : [];
  const barQ = () => P.num * 4 / P.den;                                   // kwartnoten per maat
  const beatQ = () => 4 / P.den;                                          // kwartnoten per tel
  const qSec = () => 60 / P.bpm;
  const maxQ = () => Math.min(MAX_BARS * barQ(), MAX_SEC / qSec());
  const lastQ = () => Math.max(0, ...P.tracks.map((t) => { const ev = events(t); return ev.length ? ev[ev.length - 1].q : 0; }));

  // ---------- opslag (eigen IndexedDB, los van de opnames) ----------
  const idb = () => new Promise((ok, no) => { const r = indexedDB.open('kurg-tracks', 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function load() { try { const d = await idb(); return await new Promise((ok) => { const q = d.transaction('p').objectStore('p').get('current'); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); }); } catch { return null; } }
  let saveT = 0;
  const save = () => { clearTimeout(saveT); saveT = setTimeout(async () => { try { const d = await idb(); d.transaction('p', 'readwrite').objectStore('p').put(JSON.parse(JSON.stringify(P)), 'current'); } catch (e) { note('Opslaan mislukt: ' + e.message); } }, 300); };

  // ---------- klank per track (de geselecteerde track = de synth) ----------
  let applied = null;                          // { slot, name }: klanknaam blijft die van de track tot er een ander programma wordt gekozen
  function snapshot() { const c = app.eng.control, s = c.snapshot(), slot = c.slot(); return { vals: Array.from(s.val), hold: s.hold ? Array.from(s.hold) : null, name: applied && applied.slot === slot ? applied.name : c.name().trim() }; }
  function globIdx() { if (!pidsGlob) { pidsGlob = new Set(); const c = app.eng.control; for (let i = 0; i < c.count; i++) if (c.spec(i).id.startsWith('glob.')) pidsGlob.add(i); } return pidsGlob; }
  function commitSound() { const t = cur(); if (t && app && app.eng) { t.sound = snapshot(); save(); } }
  function applySound(t) {
    if (!t || !t.sound) return;
    const c = app.eng.control, g = globIdx(); let bad = 0;
    for (let i = 0; i < c.count && i < t.sound.vals.length; i++) if (!g.has(i) && c.set(i, t.sound.vals[i]) < 0) bad++;
    app.eng.sync(true); app.refreshPanel(); applied = { slot: c.slot(), name: t.sound.name };
    if (bad) note(`Let op: ${bad} parameters niet overgenomen (staat Protect aan?).`);
  }
  function select(id) {
    if (mode !== 'idle' || id === P.sel) return;
    commitSound(); P.sel = id; app.panic(); applySound(cur()); save(); draw();
  }

  // ---------- renderen (bevriezen) ----------
  const hash = (t) => { let h = 2166136261; const s = JSON.stringify([t.sound && t.sound.vals, t.sound && t.sound.hold, events(t), P.bpm]); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + s.length; };
  function ensureWorker() {
    if (worker) return;
    if (!wasm) wasm = Uint8Array.from(atob(KURG_WASM_B64), (c) => c.charCodeAt(0));
    worker = new Worker('./kurg-render-worker.js');
    worker.onmessage = (e) => { const d = e.data, w = waits.get(d.id); if (!w) return; if (d.t === 'progress') { w.prog && w.prog(d.done); return; } waits.delete(d.id); d.t === 'done' ? w.ok(d) : w.no(new Error(d.msg)); };
    worker.onerror = (e) => { for (const w of waits.values()) w.no(new Error('render-worker: ' + (e.message || 'fout'))); waits.clear(); worker = null; };
  }
  const renderJob = (job, prog) => new Promise((ok, no) => { ensureWorker(); const id = ++wid; waits.set(id, { ok, no, prog }); worker.postMessage(Object.assign({ t: 'render', id, wasm: wasm.buffer.slice(0) }, job)); });
  async function frozen(t, label) {
    const ev = events(t); if (!ev.length || !t.sound) return null;
    const key = hash(t), c = cache.get(t.id); if (c && c.key === key) return c.buf;
    const sr = app.ctx.sampleRate, f = (q) => Math.round(q * qSec() * sr);
    const frames = f(ev[ev.length - 1].q) + Math.round(TAIL_SEC * sr);
    const r = await renderJob({ sr, frames, bpm: P.bpm, click: false, tracks: [{ id: 0, vals: t.sound.vals, hold: t.sound.hold, ev: ev.map((e) => ({ f: f(e.q), b: e.b })), vol: 1, bal: 0 }] },
      (p) => note(`${label}: ${t.name} ${Math.round(p * 100)} %`));
    const buf = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: sr }); buf.copyToChannel(r.L, 0); buf.copyToChannel(r.R, 1);
    cache.set(t.id, { key, buf }); return buf;
  }
  async function freezeAll(list, label) {
    const out = [];
    for (let i = 0; i < list.length; i++) { note(`${label} ${i + 1}/${list.length}: ${list[i].name}`); const b = await frozen(list[i], label); if (b) out.push({ t: list[i], buf: b }); }
    return out;
  }
  const memMB = () => [...cache.values()].reduce((a, c) => a + c.buf.length * 8, 0) / 1048576;

  // ---------- mixer ----------
  const audible = (t) => !t.mute && (!P.tracks.some((x) => x.solo) || t.solo);
  function chain(ac, t, dest) { const g = ac.createGain(), p = ac.createStereoPanner(); g.gain.value = audible(t) ? t.vol : 0; p.pan.value = t.pan; g.connect(p).connect(dest); return { g, p }; }
  function applyMix() { if (!run) return; for (const n of run.nodes) { n.g.gain.setTargetAtTime(audible(n.t) ? n.t.vol : 0, app.ctx.currentTime, 0.01); n.p.pan.setTargetAtTime(n.t.pan, app.ctx.currentTime, 0.01); } }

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
      const k = run.clickK, q = k * beatQ(), at = run.T0 + q * qSec();
      if (at > horizon || q > run.endQ || (k >= 0 && !P.click)) break;   // zonder metronoom: alleen aftellen
      if (at >= ac.currentTime - 0.01) { const s = ac.createBufferSource(); s.buffer = (Math.round(q / beatQ()) % P.num === 0) ? cb.hi : cb.lo; s.connect(run.clickGain); s.start(Math.max(at, ac.currentTime)); }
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
  const posQ = () => run ? (heardNow() - run.T0) / qSec() : 0;

  // ---------- transport ----------
  async function start(rec) {
    if (mode !== 'idle' || !app) return;
    const t = cur(); if (rec && !t) { note('Maak eerst een track.'); return; }
    commitSound(); mode = 'prep'; ui();
    try {
      await app.ctx.resume();
      const list = P.tracks.filter((x) => !(rec && x.id === t.id) && events(x).length);
      const bufs = await freezeAll(list, rec ? 'Begeleiding voorbereiden' : 'Tracks voorbereiden');
      if (!rec && !bufs.length) { note('Nog niets opgenomen. Kies een track en tik op ● Opnemen.'); mode = 'idle'; ui(); return; }
      const ac = app.ctx, lead = rec ? P.countIn * barQ() * qSec() : 0;
      const T0 = ac.currentTime + 0.15 + lead;
      const endQ = rec ? maxQ() : Math.min(maxQ() + TAIL_SEC / qSec(), Math.max(...bufs.map((b) => b.buf.duration)) / qSec());
      run = { T0, nodes: [], srcs: [], rec, track: t, captured: [], endQ, click: true, clickK: rec ? -Math.round(P.countIn * P.num) : 0, clickGain: ac.createGain() };
      run.clickGain.gain.value = 1; run.clickGain.connect(ac.destination);
      for (const b of bufs) { const n = chain(ac, b.t, ac.destination); n.t = b.t; const s = ac.createBufferSource(); s.buffer = b.buf; s.connect(n.g); s.start(T0); run.nodes.push(n); run.srcs.push(s); }
      if (rec) {
        run.track.sound = snapshot();
        const ms = Math.max(0, (T0 - ac.currentTime) * 1000);
        run.trT = setTimeout(() => { if (run) app.eng.transport({ bpm: P.bpm, playing: true, ppq: 0 }); }, ms);
      }
      mode = rec ? 'rec' : 'play';
      { const h = heardNow(); app.log(null, `tracks: ${rec ? 'opname' : 'afspelen'} klok=${clk.src} ctx=${ac.currentTime.toFixed(3)} gehoord=${h.toFixed(3)} T0=${T0.toFixed(3)} latentie=${((ac.outputLatency || 0) + (ac.baseLatency || 0)).toFixed(3)}`); }
      run.timer = setInterval(tick, 50); tick(); ui();
      note(rec ? (P.countIn ? `Aftellen… opnemen op ${t.name}` : `Opnemen op ${t.name}`) : 'Afspelen');
    } catch (e) { note('Starten mislukt: ' + e.message); app.log(false, 'tracks: ' + e.message); stopAll(true); }
  }
  function tick() {
    if (!run) return;
    scheduleClicks();
    const q = posQ();
    $('trPos').textContent = fmtPos(Math.max(0, q));
    if (mode === 'rec' && q >= 0 && /Aftellen/.test($('trNote').textContent)) note(`Opnemen op ${run.track.name}`);
    if (q >= run.endQ) stop();
    drawHead(q);
  }
  function stopAll(silent) {
    if (!run) { mode = 'idle'; ui(); return; }
    clearInterval(run.timer); clearTimeout(run.trT);
    for (const s of run.srcs) { try { s.stop(); } catch {} }
    for (const n of run.nodes) { try { n.g.disconnect(); n.p.disconnect(); } catch {} }
    try { run.clickGain.disconnect(); } catch {}
    const r = run; run = null; mode = 'idle';
    if (r.rec) { app.eng.transport({ bpm: P.bpm, playing: false, ppq: -1 }); finishTake(r); }
    app.panic(); ui(); draw(); drawHead(-1);
    if (!silent && !r.rec) note('Gestopt.');
  }
  const stop = () => stopAll(false);

  // Opname: alle kanaalberichten naar de engine (toetsenbord, modwiel, Web MIDI), getimed op wat je hoort.
  function onMidi(a) {
    if (mode !== 'rec' || !run) return;
    const b = Array.from(a); if (!b.length || b[0] < 0x80 || b[0] >= 0xF0) return;
    if ((b[0] & 0xF0) === 0xB0 && b[1] >= 120) return;                  // all-notes-off e.d. niet opnemen
    let q = posQ(); if (!Number.isFinite(q)) { app.log(false, 'tracks: ongeldige tijd, noot overgeslagen'); return; } if (q < 0) q = 0;                                    // tijdens aftellen gespeeld = op tel 1
    if (q >= run.endQ) return;
    run.captured.push({ q, b });
  }
  function finishTake(r) {
    const ev = r.captured.slice(), endQ = Math.max(0, Math.min(r.endQ, posQ()));
    const open = new Map();                                               // noten die nog klinken: afsluiten bij stop
    for (const e of ev) { const s = e.b[0] & 0xF0, k = (e.b[0] & 15) * 128 + e.b[1]; if (s === 0x90 && e.b[2] > 0) open.set(k, (open.get(k) || 0) + 1); else if (s === 0x80 || (s === 0x90 && e.b[2] === 0)) { const c = (open.get(k) || 0) - 1; c > 0 ? open.set(k, c) : open.delete(k); } }
    const lastQ0 = ev.length ? ev[ev.length - 1].q : 0;
    for (const [k, c] of open) for (let i = 0; i < c; i++) ev.push({ q: Math.max(endQ, lastQ0), b: [0x80 | (k >> 7), k & 127, 0] });
    ev.sort((x, y) => x.q - y.q);
    const notes = ev.filter((e) => (e.b[0] & 0xF0) === 0x90 && e.b[2] > 0).length;
    if (!notes) { note('Geen noten gespeeld; er is geen take gemaakt.'); return; }
    const t = r.track; addTake(t, { name: `Take ${t.takes.length + 1}`, ev });
    const first = ev.find((e) => (e.b[0] & 0xF0) === 0x90 && e.b[2] > 0).q;
    note(`${t.name}: ${notes} noten opgenomen, eerste op ${fmtPos(first)}, opname tot ${fmtPos(endQ)}.`);
    app.log(true, `tracks: take ${t.name} ${notes} noten, eerste ${first.toFixed(3)} kwart, klok ${clk.src}${clk.bad ? ` (outputTimestamp ${clk.bad}× verworpen)` : ''}`);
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
    commitSound(); mode = 'prep'; ui();
    try {
      const bufs = await freezeAll(P.tracks.filter((t) => events(t).length), 'Mix renderen');
      if (!bufs.length) { note('Nog niets om te exporteren.'); return; }
      const sr = app.ctx.sampleRate, len = Math.max(...bufs.map((b) => b.buf.length));
      const oc = new OfflineAudioContext(2, len, sr);
      for (const b of bufs) { const n = chain(oc, b.t, oc.destination), s = oc.createBufferSource(); s.buffer = b.buf; s.connect(n.g); s.start(0); }
      note('Mix renderen…'); const mix = await oc.startRendering();
      const L = mix.getChannelData(0), R = mix.getChannelData(1);
      let end = len; while (end > sr && Math.abs(L[end - 1]) < 1e-5 && Math.abs(R[end - 1]) < 1e-5) end--;   // stille staart weg
      const wav = wav24(L, R, Math.min(len, end + Math.round(sr * 0.1)), sr);
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
      const file = new File([wav.data], `KURG_Tracks_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.wav`, { type: 'audio/wav' });
      window.__kurgTracksLast = { frames: wav.frames, sr, peak: wav.peak, size: file.size, name: file.name };
      $('trShare').hidden = false; $('trShare').onclick = () => app.shareFile(file, 'audio/wav', note);
      note(`WAV klaar: ${(wav.frames / sr).toFixed(1).replace('.', ',')} s, ${(file.size / 1048576).toFixed(1).replace('.', ',')} MB, piek ${wav.peak > 0 ? (20 * Math.log10(wav.peak)).toFixed(1).replace('.', ',') : '−∞'} dBFS${wav.peak >= 1 ? ' (clipping: zet volumes lager)' : ''}. Tik op Deel/bewaar.`);
    } catch (e) { note('Export mislukt: ' + e.message); }
    finally { mode = 'idle'; ui(); }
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
  const note = (t) => { $('trNote').textContent = t; };
  const fmtPos = (q) => { const b = Math.floor(q / barQ()), r = q - b * barQ(), bt = Math.floor(r / beatQ()); return `${b + 1}.${bt + 1}`; };
  function ui() {
    const busy = mode !== 'idle', ready = !!app;
    $('trPlay').textContent = mode === 'play' ? '■ Stop' : '▶ Speel'; $('trPlay').classList.toggle('on', mode === 'play');
    $('trRec').textContent = mode === 'rec' ? '■ Stop' : '● Opnemen'; $('trRec').classList.toggle('on', mode === 'rec');
    $('trPlay').disabled = !ready || mode === 'prep' || mode === 'rec'; $('trRec').disabled = !ready || mode === 'prep' || mode === 'play' || !cur();
    for (const id of ['trClick', 'trAdd', 'trExport', 'trNew', 'trBpm', 'trMeter', 'trCountIn', 'trQuant', 'trGrid', 'trBpmDn', 'trBpmUp']) $(id).disabled = !ready || busy;
    $('trAdd').disabled = $('trAdd').disabled || P.tracks.length >= MAX_TRACKS;
    $('trQuant').disabled = $('trQuant').disabled || !events(cur()).length;
    $('trClick').classList.toggle('on', P.click); $('trClick').setAttribute('aria-pressed', String(P.click));
    $('trBpm').value = P.bpm; $('trMeter').value = `${P.num}/${P.den}`; $('trCountIn').value = String(P.countIn); $('trGrid').value = P.grid;
    const lim = maxQ(); $('trLimit').textContent = `max. ${Math.floor(lim / barQ())} maten · ${Math.round(Math.min(MAX_SEC, MAX_BARS * barQ() * qSec()))} s · ${P.tracks.length}/${MAX_TRACKS} tracks · audio ${memMB().toFixed(0)} MB`;
    for (const row of document.querySelectorAll('#trList .trk')) for (const el of row.querySelectorAll('button,input,select')) if (!el.classList.contains('live')) el.disabled = busy;
  }
  function draw() {
    const ul = $('trList'); ul.textContent = '';
    if (!P.tracks.length) { const li = document.createElement('li'); li.className = 'empty muted'; li.textContent = 'Nog geen tracks. Tik op + Track: de track krijgt de klank die de synth nu heeft.'; ul.appendChild(li); }
    const span = Math.max(4 * barQ(), Math.ceil((lastQ() + 0.001) / barQ()) * barQ());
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
      const nOn = events(t).filter((e) => (e.b[0] & 0xF0) === 0x90 && e.b[2] > 0).length;
      const snd = el('div', { className: 'snd muted', textContent: (t.sound ? `♪ ${t.sound.name || 'klank'}` : '') + ` · ${nOn ? nOn + ' noten' : 'nog geen noten'}` });
      const rw = el('div', { className: 'rollw' }); const cv = el('canvas', { className: 'roll' }, rw); cv.setAttribute('aria-hidden', 'true'); cv.dataset.span = span; paint(cv, t, span);
      cv.addEventListener('click', () => select(t.id));
      const mix = el('div', { className: 'mx' });
      const rng = (lab, min, max, step, val, fn, fmt) => { const l = el('label', {}, mix); l.append(lab + ' '); const r = el('input', { type: 'range', min, max, step, value: val, className: 'live' }, l); const o = el('output', { textContent: fmt(val) }, l);
        r.addEventListener('input', () => { fn(+r.value); o.textContent = fmt(+r.value); applyMix(); }); r.addEventListener('change', save); };
      rng('Vol', 0, 1, 0.01, t.vol, (v) => { t.vol = v; }, (v) => v > 0 ? `${(20 * Math.log10(v)).toFixed(1).replace('.', ',')} dB` : '−∞');
      rng('Pan', -1, 1, 0.05, t.pan, (v) => { t.pan = v; }, (v) => Math.abs(v) < 0.025 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100));
      const tk = el('select', {}, mix); tk.setAttribute('aria-label', `Take ${t.name}`);
      if (!t.takes.length) tk.appendChild(new Option('geen take', '-1')); t.takes.forEach((x, k) => tk.appendChild(new Option(x.name, String(k))));
      tk.value = String(t.take); tk.addEventListener('change', () => { t.take = +tk.value; save(); draw(); });
      const del = el('button', { type: 'button', className: 'del', textContent: 'Verwijder' }, mix);
      del.addEventListener('click', () => { if (!confirm(`${t.name} verwijderen?`)) return; P.tracks.splice(P.tracks.indexOf(t), 1); cache.delete(t.id); if (P.sel === t.id) { P.sel = P.tracks.length ? P.tracks[0].id : null; if (P.sel) applySound(cur()); } save(); draw(); });
      ul.appendChild(li); void snd;
    });
    ui();
  }
  function paint(cv, t, span) {
    const w = cv.clientWidth || 600, h = cv.clientHeight || 34, dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); const g = cv.getContext('2d'); g.scale(dpr, dpr);
    g.fillStyle = '#0d0e0f'; g.fillRect(0, 0, w, h); g.strokeStyle = '#2b2e33';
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
  }

  // ---------- bediening ----------
  function wire() {
    $('trPlay').addEventListener('click', () => mode === 'play' ? stop() : start(false));
    $('trRec').addEventListener('click', () => mode === 'rec' ? stop() : start(true));
    $('trAdd').addEventListener('click', () => {
      if (P.tracks.length >= MAX_TRACKS || mode !== 'idle') return;
      commitSound(); const t = newTrack(P.tracks.length, snapshot()); P.tracks.push(t); P.sel = t.id; save(); draw();
      note(`${t.name} gemaakt met de klank ${t.sound.name || ''}. Kies een andere klank op Besturing of in de programmalijst; die hoort bij deze track.`);
    });
    const setBpm = (v) => { P.bpm = Math.min(300, Math.max(30, Math.round(v) || 120)); save(); ui(); };
    $('trBpm').addEventListener('change', () => setBpm(+$('trBpm').value));
    $('trBpmDn').addEventListener('click', () => setBpm(P.bpm - 1)); $('trBpmUp').addEventListener('click', () => setBpm(P.bpm + 1));
    $('trMeter').addEventListener('change', () => { const [n, d] = $('trMeter').value.split('/').map(Number); P.num = n; P.den = d; save(); draw(); });
    $('trCountIn').addEventListener('change', () => { P.countIn = +$('trCountIn').value; save(); });
    $('trClick').addEventListener('click', () => { P.click = !P.click; save(); ui(); });
    $('trGrid').addEventListener('change', () => { P.grid = $('trGrid').value; save(); });
    $('trQuant').addEventListener('click', () => { const t = cur(); if (t) quantize(t, P.grid); });
    $('trExport').addEventListener('click', exportWav);
    $('trNew').addEventListener('click', () => { if (mode !== 'idle' || (P.tracks.length && !confirm('Nieuw project? Alle tracks worden verwijderd.'))) return; P = blankProject(); cache.clear(); save(); draw(); note('Nieuw project.'); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && mode !== 'idle') { stopAll(false); note('Gestopt: de app ging naar de achtergrond. Wat al is opgenomen, is bewaard.'); } });
    let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (mode === 'idle') draw(); }, 200); });
  }

  // ---------- opstart ----------
  (async () => {
    P = Object.assign(blankProject(), (await load()) || {});
    wire(); draw(); note('Start de synth om tracks op te nemen.');
    const ready = () => {
      app = window.__kurgApp; app.onMidi(onMidi);
      if (cur()) applySound(cur());
      note(P.tracks.length ? `Project geladen: ${P.tracks.length} track(s). De synth heeft de klank van de geselecteerde track.` : 'Tik op + Track om te beginnen.');
      window.__kurgTracks = { get project() { return P; }, get mode() { return mode; }, start, stop, select, quantize: (g) => quantize(cur(), g), exportWav, posQ, cache, events };
      ui();
    };
    if (window.__kurgApp) ready(); else addEventListener('kurg:ready', ready, { once: true });
  })();
})();
