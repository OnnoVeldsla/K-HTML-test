// KURG R3 v3 – M0 prestatietest voor de multitrack-host. Geen invloed op de app zelf.
/* global KURG_WASM_B64, KURG_VERSION, KURG_WASM_SHA256, kurgInstantiate, kurgControl */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const bytes = Uint8Array.from(atob(KURG_WASM_B64), (c) => c.charCodeAt(0));
  const module = new WebAssembly.Module(bytes);
  const control = kurgControl(kurgInstantiate(module));
  const report = { app: KURG_VERSION, wasm: KURG_WASM_SHA256.slice(0, 16), ua: navigator.userAgent, when: new Date().toISOString(), sr: 0, timer: '', accuracy: null, offline: [], live: [] };
  const show = () => { $('rep').textContent = JSON.stringify(report, null, 1); };
  const SLOTS = [0, 60, 5, 20, 8, 33, 90, 120];
  const prog = (slot) => { control.select(slot); const s = control.snapshot(); return { vals: Array.from(s.val), hold: s.hold ? Array.from(s.hold) : null, name: control.name().trim() }; };
  // Testpatroon: 8 maten 4/4, akkoorden (halve noten) + zestienden-melodie; per track verschoven met een oneven aantal samples.
  function pattern(i, sr, bpm, bars) {
    const spb = sr * 60 / bpm, ev = [], root = 48 + (i % 4) * 5, off = 37 * i + 3;
    const chords = [[0, 4, 7, 11], [5, 9, 12, 16], [2, 5, 9, 12], [7, 11, 14, 17]];
    for (let bar = 0; bar < bars; bar++) {
      const ch = chords[bar % 4];
      for (let h = 0; h < 2; h++) { const f0 = Math.round((bar * 4 + h * 2) * spb) + off, f1 = Math.round((bar * 4 + h * 2 + 1.9) * spb) + off;
        for (const n of ch) { ev.push({ f: f0, b: [0x90, root + n, 90] }, { f: f1, b: [0x80, root + n, 0] }); } }
      for (let s = 0; s < 16; s++) { const n = root + 24 + ch[s % 4], f0 = Math.round((bar * 4 + s / 4) * spb) + off + 11;
        ev.push({ f: f0, b: [0x90, n, 70] }, { f: f0 + Math.round(spb / 4 * 0.6), b: [0x80, n, 0] }); }
    }
    return ev.sort((a, b) => a.f - b.f);
  }
  const tracks = (k, sr, bpm, bars) => Array.from({ length: k }, (_, i) => Object.assign(prog(SLOTS[i % SLOTS.length]), { id: i, ev: pattern(i, sr, bpm, bars), vol: 0.5 }));
  let ctx = null, node = null, worker = null, wid = 0; const waits = new Map();
  const render = (job) => new Promise((ok, no) => { const id = ++wid; waits.set(id, { ok, no }); worker.postMessage(Object.assign({ t: 'render', id, wasm: bytes.buffer.slice(0) }, job)); });
  $('start').addEventListener('click', async () => {
    $('start').disabled = true;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' }); await ctx.resume();
      await ctx.audioWorklet.addModule('./kurg-host-worklet.js');
      node = new AudioWorkletNode(ctx, 'kurg-host', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { wasmBytes: bytes.buffer.slice(0) } });
      await new Promise((ok, no) => { node.port.onmessage = (e) => { if (e.data.t === 'ready') { report.timer = e.data.timer; ok(); } else if (e.data.t === 'err') no(new Error(e.data.msg)); }; });
      node.port.onmessage = onStatus; node.connect(ctx.destination);
      worker = new Worker('./kurg-render-worker.js');
      worker.onmessage = (e) => { const d = e.data, w = waits.get(d.id); if (!w || d.t === 'progress') return; waits.delete(d.id); d.t === 'done' ? w.ok(d) : w.no(new Error(d.msg)); };
      report.sr = ctx.sampleRate; show();
      for (const id of ['acc', 'bench', 'play', 'click', 'copy', 'dl']) $(id).disabled = false;
      $('start').textContent = `Audio actief (${ctx.sampleRate} Hz)`;
    } catch (e) { $('start').disabled = false; $('start').textContent = 'Start mislukt: ' + e.message; }
  });
  // 2. Nauwkeurigheid
  $('acc').addEventListener('click', async () => {
    $('acc').disabled = true; $('accOut').textContent = 'Bezig…';
    try {
      const sr = ctx.sampleRate, frames = sr * 3, bpm = 120;
      const tr = tracks(2, sr, bpm, 2).map((t) => Object.assign(t, { ev: t.ev.filter((q) => q.f < frames - sr) }));
      const a = await render({ sr, frames, bpm, tracks: tr });
      const oc = new OfflineAudioContext(2, frames, sr); await oc.audioWorklet.addModule('./kurg-host-worklet.js');
      const on = new AudioWorkletNode(oc, 'kurg-host', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { wasmBytes: bytes.buffer.slice(0) } });
      on.connect(oc.destination);
      for (const t of tr) { on.port.postMessage({ t: 'add', id: t.id, vals: t.vals, hold: t.hold }); on.port.postMessage({ t: 'events', id: t.id, ev: t.ev }); on.port.postMessage({ t: 'mix', id: t.id, m: { vol: t.vol } }); }
      on.port.postMessage({ t: 'seek', f: 0 }); on.port.postMessage({ t: 'play', ack: 1 });
      await new Promise((ok) => { on.port.onmessage = (e) => { if (e.data.t === 'ack' || e.data.t === 'ready') { if (e.data.t === 'ack') ok(); } }; });
      const b = await oc.startRendering();
      let d = 0, e2 = 0; const bl = b.getChannelData(0), brr = b.getChannelData(1);
      for (let i = 0; i < frames; i++) { d = Math.max(d, Math.abs(bl[i] - a.L[i]), Math.abs(brr[i] - a.R[i])); e2 += a.L[i] * a.L[i]; }
      // Sample-nauwkeurigheid: één noot op 10037 en op 30101 (Init Saw); begin = eerste sample boven drempel.
      const p = prog(0), single = (f) => render({ sr, frames: sr, bpm, tracks: [Object.assign({}, p, { id: 0, ev: [{ f, b: [0x90, 60, 110] }, { f: f + 2000, b: [0x80, 60, 0] }] })] });
      const onset = (L) => { for (let i = 0; i < L.length; i++) if (Math.abs(L[i]) > 1e-6) return i; return -1; };
      const o1 = onset((await single(10037)).L), o2 = onset((await single(30101)).L);
      report.accuracy = { hostVsWorkerMaxDiff: d, signalEnergy: +e2.toFixed(2), onsetA: o1, onsetB: o2, onsetShiftOk: o2 - o1 === 30101 - 10037, offlineCtx: true };
      // Audiothread zet denormale getallen (< 1e-37) op nul, de worker niet: verschil daaronder = identiek (ver onder 24-bit LSB 1,2e-7).
      report.accuracy.identical = d < 1e-30; const ok = report.accuracy.identical && report.accuracy.onsetShiftOk && e2 > 0;
      $('accOut').innerHTML = `<span class="${ok ? 'ok' : 'nok'}">${ok ? 'OK' : 'NIET OK'}</span> · verschil host/worker ${d.toExponential(1)} (${d < 1e-30 ? 'identiek' : 'afwijking'}) · noot-afstand ${o2 - o1} samples (verwacht ${30101 - 10037}) · interne vertraging ${o1 - 10037} samples`;
    } catch (e) { $('accOut').textContent = 'Fout: ' + e.message; report.accuracy = { error: e.message }; }
    show(); $('acc').disabled = false;
  });
  // 3. Offline rekenkracht
  $('bench').addEventListener('click', async () => {
    $('bench').disabled = true; report.offline = []; const T = $('benchT'); while (T.rows.length > 1) T.deleteRow(1);
    const sr = ctx.sampleRate, secs = 10;
    for (const k of [1, 2, 3, 4, 6, 8]) {
      const r = T.insertRow(); r.innerHTML = `<td>${k}</td><td>…</td><td></td>`;
      try { const d = await render({ sr, frames: sr * secs, bpm: 120, tracks: tracks(k, sr, 120, 5) });
        const pct = d.ms / (secs * 1000) * 100; r.cells[1].textContent = pct.toFixed(1) + ' %'; r.cells[2].textContent = (pct / k).toFixed(1) + ' %';
        report.offline.push({ engines: k, pctRealtime: +pct.toFixed(2) }); }
      catch (e) { r.cells[1].textContent = 'fout: ' + e.message; break; }
      show();
    }
    $('bench').disabled = false;
  });
  // 4. Realtime
  let playing = false, click = false, samples = [], liveK = 0;
  function onStatus(e) {
    const s = e.data; if (s.t !== 's') return;
    $('live').textContent = `${s.playing ? 'speelt' : 'stil'} · ${s.engines} engine(s) · belasting ${(s.load * 100).toFixed(0)} % · max. blok ${s.maxMs.toFixed(2)} / ${s.budgetMs.toFixed(2)} ms · te laat ${s.over} · stemmen ${s.voices.join('/')}`;
    if (s.playing && liveK) samples.push(s);
  }
  async function stopLive() {
    node.port.postMessage({ t: 'stop' }); playing = false; $('play').textContent = '▶ Speel'; $('play').classList.remove('on');
    const use = samples.slice(4);   // eerste seconde overslaan (opwarmen)
    if (use.length) {
      const avg = use.reduce((a, s) => a + s.load, 0) / use.length, mx = Math.max(...use.map((s) => s.maxMs)), over = use.reduce((a, s) => a + s.over, 0);
      report.live.push({ engines: liveK, avgLoadPct: +(avg * 100).toFixed(1), maxBlockMs: +mx.toFixed(2), budgetMs: +use[0].budgetMs.toFixed(2), lateBlocks: report.timer === 'performance' ? over : null, coarseTimer: report.timer !== 'performance', seconds: use.length / 4 });
      const coarse = report.timer !== 'performance', r = $('liveT').insertRow();
      r.innerHTML = `<td>${liveK}</td><td>${(avg * 100).toFixed(0)} %</td><td>${coarse ? 'grove klok' : mx.toFixed(2) + ' ms'}</td><td class="${over && !coarse ? 'nok' : 'ok'}">${coarse ? 'n.v.t.' : over}</td>`; show();
    }
    for (let i = 0; i < liveK; i++) node.port.postMessage({ t: 'remove', id: i }); samples = []; liveK = 0;
  }
  $('play').addEventListener('click', async () => {
    if (playing) return stopLive();
    const k = +$('n').value, sr = ctx.sampleRate; liveK = k; samples = [];
    for (const t of tracks(k, sr, 120, 8)) { node.port.postMessage({ t: 'add', id: t.id, vals: t.vals, hold: t.hold }); node.port.postMessage({ t: 'events', id: t.id, ev: t.ev }); node.port.postMessage({ t: 'mix', id: t.id, m: { vol: 0.5 / Math.sqrt(k) } }); }
    node.port.postMessage({ t: 'set', v: { bpm: 120, loop: { start: 0, end: Math.round(sr * 16) } } });
    node.port.postMessage({ t: 'seek', f: 0 }); node.port.postMessage({ t: 'play' });
    playing = true; $('play').textContent = '■ Stop (na ≥ 15 s)'; $('play').classList.add('on');
  });
  $('click').addEventListener('click', () => { click = !click; node.port.postMessage({ t: 'set', v: { click } }); $('click').classList.toggle('on', click); });
  $('copy').addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(JSON.stringify(report, null, 1)).then(() => { $('copy').textContent = 'Gekopieerd'; }, () => {}); });
  $('dl').addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1)], { type: 'application/json' })); a.download = `KURG_M0_${Date.now()}.json`; a.click(); });
  window.__m0 = { report, tracks, render };
  show();
})();
