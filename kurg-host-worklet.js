// KURG R3 v3 Web – import stubs for the standalone WASM module (ADR-W02). Shared by worklet, main thread and tests.
// Only names in this allowlist are accepted; anything else means the build pulled in an unexpected dependency.
const KURG_ALLOWED_IMPORTS = new Set([
  'wasi_snapshot_preview1.proc_exit', 'wasi_snapshot_preview1.fd_write', 'wasi_snapshot_preview1.fd_close',
  'wasi_snapshot_preview1.fd_seek', 'wasi_snapshot_preview1.fd_read', 'wasi_snapshot_preview1.environ_sizes_get',
  'wasi_snapshot_preview1.environ_get', 'wasi_snapshot_preview1.clock_time_get', 'wasi_snapshot_preview1.args_sizes_get',
  'wasi_snapshot_preview1.args_get', 'env.emscripten_notify_memory_growth', 'env.emscripten_resize_heap',
  'env._abort_js', 'env.abort', 'env._emscripten_memcpy_js', 'env.emscripten_memcpy_js', 'env.emscripten_date_now',
]);
function kurgImports(module) {
  const imports = {}; const unknown = [];
  for (const imp of WebAssembly.Module.imports(module)) {
    const key = `${imp.module}.${imp.name}`;
    if (imp.kind !== 'function' || !KURG_ALLOWED_IMPORTS.has(key)) { unknown.push(`${key} (${imp.kind})`); continue; }
    // proc_exit/abort trap; every other WASI call fails with EBADF (8) so libc never retries (a 'success' with
    // 0 bytes written makes fd_write loop forever).
    (imports[imp.module] ||= {})[imp.name] = imp.name === 'proc_exit' || imp.name.includes('abort')
      ? () => { throw new Error(`KURG WASM ${imp.name}`); }
      : imp.module === 'wasi_snapshot_preview1' ? () => 8 : () => 0;
  }
  return { imports, unknown };
}
function kurgInstantiate(module) {
  const { imports, unknown } = kurgImports(module);
  if (unknown.length) throw new Error('KURG WASM: unexpected imports: ' + unknown.join(', '));
  const x = new WebAssembly.Instance(module, imports).exports;
  if (x._initialize) x._initialize();                 // reactor: run static constructors once
  return x;
}


// KURG R3 v3 – multitrack audio-host, kern (fase M0). Gedeeld door de host-worklet (realtime) en de render-worker (offline).
// Gebruikt de ONGEWIJZIGDE WASM-engine via dezelfde exports als de beschermde worklet (kurg_init/prepare/midi/transport/process).
// Verschil met de baseline-worklet: noten hebben een absolute sampletijd en worden sample-nauwkeurig in het blok gezet
// (kurg_midi(offset, ...)), meerdere engines per thread, mixer (volume, balans, mute, solo) en metronoom.
class KurgHostCore {
  constructor(module, sampleRate) {
    this.module = module; this.sr = sampleRate; this.eng = []; this.pos = 0; this.playing = false;
    this.bpm = 120; this.beats = 4; this.click = false; this.clickLevel = 0.25; this.loop = null;   // loop: {start, end} in frames
    this.clickT = -1; this.clickHz = 1000; this.peak = [0, 0];
  }
  addEngine(id, vals, hold) {
    const x = kurgInstantiate(this.module); x.kurg_init();
    const count = x.kurg_param_count();
    new Float32Array(x.memory.buffer, x.kurg_params_ptr(), count).set(vals);
    x.kurg_prepare(this.sr);
    const e = { id, x, count, sp: x.kurg_scratch_ptr(), ss: x.kurg_scratch_size(), max: x.kurg_max_frames(),
      ev: [], k: 0, live: [], vol: 1, bal: 0, mute: false, solo: false };
    if (hold && hold.length === 32) { new Uint8Array(x.memory.buffer, e.sp, 32).set(hold); x.kurg_formant_hold(e.sp); }
    this.eng.push(e); return e;
  }
  get(id) { return this.eng.find((e) => e.id === id); }
  removeEngine(id) { this.eng = this.eng.filter((e) => e.id !== id); }
  setParams(id, vals) { const e = this.get(id); if (e && vals.length === e.count) new Float32Array(e.x.memory.buffer, e.x.kurg_params_ptr(), e.count).set(vals); }
  setEvents(id, ev) { const e = this.get(id); if (!e) return; e.ev = ev.slice().sort((a, b) => a.f - b.f); e.k = this.idx(e.ev, this.pos); }
  setMix(id, m) { const e = this.get(id); if (e) Object.assign(e, m); }
  idx(ev, f) { let lo = 0, hi = ev.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ev[m].f < f) lo = m + 1; else hi = m; } return lo; }
  midiNow(id, b) { const e = this.get(id); if (e && e.live.length < 256) e.live.push(b); }
  allOff() { for (const e of this.eng) this.send(e, 0, [0xB0, 123, 0]); }
  seek(f) { this.pos = Math.max(0, f | 0); for (const e of this.eng) { e.k = this.idx(e.ev, this.pos); this.send(e, 0, [0xB0, 123, 0]); } }
  send(e, at, b) { if (b.length > e.ss) return; new Uint8Array(e.x.memory.buffer, e.sp, b.length).set(b); e.x.kurg_midi(at, e.sp, b.length); }
  // Rendert n frames (n <= 128 aanbevolen) in L/R. Tijdens spelen: noten op exacte offset binnen het blok.
  process(n, L, R) {
    L.fill(0); R.fill(0);
    const solo = this.eng.some((e) => e.solo), p0 = this.pos, spb = this.sr * 60 / this.bpm;
    let end = p0 + n; if (this.playing && this.loop && p0 < this.loop.end && end > this.loop.end) end = this.loop.end;   // blok splitsen bij loopeinde
    const m = end - p0;
    for (const e of this.eng) {
      const x = e.x;
      for (let i = 0; i < e.live.length; i++) this.send(e, 0, e.live[i]); e.live.length = 0;
      if (this.playing) { const ev = e.ev; while (e.k < ev.length && ev[e.k].f < end) { const q = ev[e.k++]; if (q.f >= p0) this.send(e, q.f - p0, q.b); } }
      x.kurg_transport(this.bpm, this.playing ? p0 / spb : -1, this.playing ? 1 : 0);
      x.kurg_process(m, 0);
      if (e.mute || (solo && !e.solo)) continue;
      const a = new Float32Array(x.memory.buffer, x.kurg_io_ptr(0), m), b = new Float32Array(x.memory.buffer, x.kurg_io_ptr(1), m);
      const gl = e.vol * (e.bal > 0 ? 1 - e.bal : 1), gr = e.vol * (e.bal < 0 ? 1 + e.bal : 1);
      for (let i = 0; i < m; i++) { L[i] += a[i] * gl; R[i] += b[i] * gr; }
    }
    if (this.playing && this.click) this.metronome(p0, m, spb, L, R);
    for (let i = 0; i < m; i++) { const l = L[i] < 0 ? -L[i] : L[i], r = R[i] < 0 ? -R[i] : R[i]; if (l > this.peak[0]) this.peak[0] = l; if (r > this.peak[1]) this.peak[1] = r; }
    if (this.playing) { this.pos = end; if (this.loop && this.pos >= this.loop.end) this.seek(this.loop.start); }
    return m;   // aantal geschreven frames (< n alleen bij loopeinde; de aanroeper vult de rest met een tweede aanroep)
  }
  metronome(p0, m, spb, L, R) {
    const len = Math.round(this.sr * 0.03);
    for (let i = 0; i < m; i++) {
      const f = p0 + i, beat = Math.floor(f / spb), start = Math.round(beat * spb);
      if (f === start) { this.clickT = 0; this.clickHz = beat % this.beats === 0 ? 1500 : 1000; }
      if (this.clickT >= 0 && this.clickT < len) { const v = Math.sin(2 * Math.PI * this.clickHz * this.clickT / this.sr) * this.clickLevel * (1 - this.clickT / len); L[i] += v; R[i] += v; this.clickT++; }
    }
  }
}

// KURG R3 v3 – host-worklet (fase M0): realtime-kant van KurgHostCore. Meet de belasting per seconde.
class KurgHostWorklet extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.core = new KurgHostCore(new WebAssembly.Module(o.processorOptions.wasmBytes), sampleRate);
    this.L = new Float32Array(128); this.R = new Float32Array(128);
    this.now = (globalThis.performance && performance.now) ? () => performance.now() : () => Date.now();
    this.busy = 0; this.maxMs = 0; this.blocks = 0; this.over = 0;
    this.port.onmessage = (e) => this.msg(e.data);
    this.port.postMessage({ t: 'ready', sr: sampleRate, timer: globalThis.performance ? 'performance' : 'date' });
  }
  msg(d) {
    const c = this.core;
    try {
      switch (d.t) {
        case 'add': c.addEngine(d.id, d.vals, d.hold); break;
        case 'remove': c.removeEngine(d.id); break;
        case 'params': c.setParams(d.id, d.vals); break;
        case 'events': c.setEvents(d.id, d.ev); break;
        case 'mix': c.setMix(d.id, d.m); break;
        case 'midi': c.midiNow(d.id, d.b); break;
        case 'play': c.playing = true; break;
        case 'stop': c.playing = false; c.allOff(); break;
        case 'seek': c.seek(d.f); break;
        case 'set': Object.assign(c, d.v); break;
      }
      if (d.ack) this.port.postMessage({ t: 'ack', ack: d.ack });
    } catch (err) { this.port.postMessage({ t: 'err', msg: String(err && err.message || err) }); }
  }
  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, t0 = this.now();
    let done = 0;
    while (done < n) {
      const L = this.L.subarray(0, n - done), R = this.R.subarray(0, n - done);
      const m = this.core.process(n - done, L, R);
      out[0].set(L.subarray(0, m), done); if (out[1]) out[1].set(R.subarray(0, m), done); done += m;
    }
    const ms = this.now() - t0, budget = n / sampleRate * 1000;
    this.busy += ms; if (ms > this.maxMs) this.maxMs = ms; if (ms > budget) this.over++;
    if (++this.blocks >= Math.round(sampleRate / n / 4)) {   // 4x per seconde
      const c = this.core;
      this.port.postMessage({ t: 's', load: this.busy / (this.blocks * budget), maxMs: this.maxMs, budgetMs: budget, over: this.over,
        engines: c.eng.length, pos: c.pos, playing: c.playing, peak: c.peak.slice(), voices: c.eng.map((e) => e.x.kurg_active_voices()) });
      this.busy = 0; this.maxMs = 0; this.blocks = 0; this.over = 0; c.peak[0] = c.peak[1] = 0;
    }
    return true;
  }
}
registerProcessor('kurg-host', KurgHostWorklet);
