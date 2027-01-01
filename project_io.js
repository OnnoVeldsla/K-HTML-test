// KURG R3 v3 – Project downloaden en weer inladen (fase P1).
// Bestand: JSON (.kurg.json) met het volledige Tracks-project: tempo, maatsoort, locators, mixer, per track de klank
// (parameter-snapshot), alle takes met noten/CC/pitchbend. Bevroren audio zit er níet in: die wordt na het laden
// opnieuw gerenderd met dezelfde (ongewijzigde) engine. Inladen controleert en begrenst alles vóór het project vervangt.
// Los bestand: gebruikt window.__kurgTracks (project, replaceProject, commit, limits, mode) en window.__kurgApp.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const FORMAT = 'KURG-R3-PROJECT', VERSION = 1, MAX_FILE_MB = 25;
  const METERS = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8'], GRIDS = ['1', '0.5', '0.25', 't8', 't16'];
  const note = (t) => { const el = $('trNote'); if (el) el.textContent = t; };
  const num = (v, lo, hi, d) => { v = +v; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const str = (v, d, n = 40) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : d);
  const uid = () => Math.random().toString(36).slice(2, 9);
  const safe = (s) => String(s).replace(/[\u0000-\u001f\/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'KURG project';

  // ---------- opslaan ----------
  function serialize(name) {
    const K = window.__kurgTracks; K.commit();                 // klank van de geselecteerde track = huidige synthstand
    const P = JSON.parse(JSON.stringify(K.project)); P.name = name;
    const A = window.__kurgApp, c = A && A.eng && A.eng.control;
    return { format: FORMAT, version: VERSION, app: 'KURG R3 v3 PWA', saved: new Date().toISOString(), params: c ? c.count : null, project: P };
  }
  function makeFile(name) {
    const d = new Date(), pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
    const json = JSON.stringify(serialize(name));
    return new File([json], `${safe(name)} ${stamp}.kurg.json`, { type: 'application/json' });
  }

  // ---------- inladen: controleren en normaliseren ----------
  function sanitize(doc, paramCount) {
    if (!doc || typeof doc !== 'object' || doc.format !== FORMAT) throw new Error('geen KURG-projectbestand');
    if (!Number.isInteger(doc.version) || doc.version > VERSION) throw new Error(`projectversie ${doc.version} is nieuwer dan deze app (${VERSION}); werk de app bij`);
    const S = doc.project, L = window.__kurgTracks.limits, warn = [];
    if (!S || typeof S !== 'object' || !Array.isArray(S.tracks)) throw new Error('projectgegevens ontbreken');
    if (S.tracks.length > L.MAX_TRACKS) throw new Error(`${S.tracks.length} tracks; maximaal ${L.MAX_TRACKS}`);
    const meter = METERS.includes(`${S.num}/${S.den}`) ? [S.num, S.den] : (warn.push('onbekende maatsoort → 4/4'), [4, 4]);
    const P = { v: 3, name: str(S.name, 'KURG project'), master: num(S.master, 0, 1, 1), bpm: Math.round(num(S.bpm, 30, 300, 120)), num: meter[0], den: meter[1],
      click: S.click !== false, countIn: [0, 1, 2].includes(S.countIn) ? S.countIn : 1, grid: GRIDS.includes(S.grid) ? S.grid : '0.25', tracks: [], sel: null,
      cyc: { on: !!(S.cyc && S.cyc.on), l: num(S.cyc && S.cyc.l, 1, 999, 1), r: num(S.cyc && S.cyc.r, 2, 1000, 5) },
      pun: { on: !!(S.pun && S.pun.on), l: num(S.pun && S.pun.l, 1, 999, 2), r: num(S.pun && S.pun.r, 2, 1000, 3) } };
    const ids = new Set(); let evN = 0;
    S.tracks.forEach((t, i) => {
      if (!t || typeof t !== 'object') throw new Error(`track ${i + 1} ongeldig`);
      const s = t.sound;
      if (!s || !Array.isArray(s.vals) || !s.vals.length || !s.vals.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`track ${i + 1}: klank (parameters) ontbreekt of is ongeldig`);
      if (paramCount && s.vals.length !== paramCount) warn.push(`track ${i + 1}: ${s.vals.length} i.p.v. ${paramCount} parameters`);
      const sound = { vals: s.vals.slice(), hold: Array.isArray(s.hold) && s.hold.every((x) => typeof x === 'number' && Number.isFinite(x)) ? s.hold.slice() : null,
        slot: Number.isInteger(s.slot) && s.slot >= 0 ? s.slot : null, name: str(s.name, 'Klank', 60) };
      let id = str(t.id, '', 20); if (!id || ids.has(id)) id = uid(); ids.add(id);
      const takes = (Array.isArray(t.takes) ? t.takes : []).slice(-L.MAX_TAKES).map((k, j) => {
        const ev = (Array.isArray(k && k.ev) ? k.ev : []).filter((e) => e && Number.isFinite(+e.q) && +e.q >= 0 && Array.isArray(e.b) && e.b.length >= 2 && e.b.length <= 3
          && e.b.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) && e.b[0] >= 0x80 && e.b.slice(1).every((x) => x < 128))
          .map((e) => ({ ...e, q: +e.q, b: e.b.slice() })).sort((a, b) => a.q - b.q);
        const lost = (Array.isArray(k && k.ev) ? k.ev.length : 0) - ev.length; if (lost) warn.push(`track ${i + 1}, take ${j + 1}: ${lost} ongeldige gebeurtenis(sen) overgeslagen`);
        evN += ev.length; return { ...k, id: str(k && k.id, uid(), 20), name: str(k && k.name, `Take ${j + 1}`), ev };
      });
      if (Array.isArray(t.takes) && t.takes.length > L.MAX_TAKES) warn.push(`track ${i + 1}: alleen de laatste ${L.MAX_TAKES} takes geladen`);
      const take = Number.isInteger(t.take) && t.take >= 0 && t.take < takes.length ? t.take : takes.length - 1;
      P.tracks.push({ id, name: str(t.name, `Track ${i + 1}`), color: /^#[0-9a-f]{3,8}$/i.test(t.color) ? t.color : '#e5a050', sound,
        vol: num(t.vol, 0, 1, 0.8), pan: num(t.pan, -1, 1, 0), mute: !!t.mute, solo: !!t.solo, takes, take });
    });
    P.sel = P.tracks.some((t) => t.id === S.sel) ? S.sel : (P.tracks[0] ? P.tracks[0].id : null);
    return { P, warn, events: evN };
  }
  async function readFile(file) {
    if (file.size > MAX_FILE_MB * 1048576) throw new Error(`bestand groter dan ${MAX_FILE_MB} MB`);
    let doc; try { doc = JSON.parse(await file.text()); } catch { throw new Error('bestand is geen geldige JSON'); }
    const A = window.__kurgApp, c = A && A.eng && A.eng.control;
    return sanitize(doc, c ? c.count : 0);
  }
  async function loadFile(file, ask = true) {
    const K = window.__kurgTracks;
    if (!K || !window.__kurgApp) throw new Error('start eerst de synth');
    if (K.mode !== 'idle') throw new Error('stop eerst afspelen of opnemen');
    const r = await readFile(file);
    if (ask && K.project.tracks.length && !confirm(`Project “${r.P.name}” (${r.P.tracks.length} tracks) openen? Het huidige project wordt vervangen; download het eerst als je het wilt bewaren.`)) return null;
    K.replaceProject(r.P);
    window.__kurgApp.log(r.warn.length ? null : true, `project geladen: ${r.P.tracks.length} tracks, ${r.events} gebeurtenissen${r.warn.length ? '; ' + r.warn.join('; ') : ''}`);
    note(`Project “${r.P.name}” geladen: ${r.P.tracks.length} track(s), ${r.P.bpm} BPM, ${r.P.num}/${r.P.den}. Audio wordt opnieuw opgebouwd.${r.warn.length ? ' Let op: ' + r.warn[0] + (r.warn.length > 1 ? ` (+${r.warn.length - 1})` : '') + '.' : ''}`);
    return r;
  }

  // ---------- UI ----------
  let busy = false;
  function ui() { const ok = !!window.__kurgApp && !!window.__kurgTracks && !busy; for (const id of ['pjSave', 'pjOpen']) { const b = $(id); if (b) b.disabled = !ok; } }
  function mount() {
    const ref = $('trNew'); if (!ref || $('pjSave')) return;
    const mk = (id, txt, title) => { const b = Object.assign(document.createElement('button'), { id, type: 'button', textContent: txt, disabled: true }); b.title = title; return b; };
    const sv = mk('pjSave', 'Project downloaden', 'Volledig project (klanken, takes, mixer) als .kurg.json bewaren');
    const op = mk('pjOpen', 'Project openen', 'Eerder gedownload .kurg.json-project inladen');
    const inp = Object.assign(document.createElement('input'), { id: 'pjFile', type: 'file', accept: '.json,application/json', hidden: true });
    ref.after(sv, op, inp);
    sv.addEventListener('click', () => {
      const K = window.__kurgTracks; if (!K || K.mode !== 'idle') { note('Stop eerst afspelen of opnemen.'); return; }
      if (!K.project.tracks.length) { note('Er is nog niets om te downloaden: maak eerst een track.'); return; }
      const v = prompt('Naam van het project', K.project.name || 'KURG project'); if (v === null) return;
      try {
        const f = makeFile(str(v, 'KURG project', 60)); K.project.name = str(v, 'KURG project', 60); window.__kurgProjectLast = f;
        window.__kurgApp.shareFile(f, 'application/json', (t) => note(`${t} Project “${K.project.name}” (${(f.size / 1024).toFixed(0)} kB). Openen kan later met Project openen.`));
        window.__kurgApp.log(true, `project gedownload: ${f.name}, ${f.size} bytes`);
      } catch (e) { note('Downloaden mislukt: ' + e.message); }
    });
    op.addEventListener('click', () => { const K = window.__kurgTracks; if (K && K.mode !== 'idle') { note('Stop eerst afspelen of opnemen.'); return; } inp.value = ''; inp.click(); });
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0]; if (!f) return; busy = true; ui();
      try { await loadFile(f); } catch (e) { note('Project openen mislukt: ' + e.message + '. Het huidige project is niet gewijzigd.'); if (window.__kurgApp) window.__kurgApp.log(false, 'project openen: ' + e.message); }
      finally { busy = false; ui(); }
    });
    const ready = () => { const w = () => (window.__kurgTracks ? ui() : setTimeout(w, 200)); w(); };
    if (window.__kurgApp) ready(); else addEventListener('kurg:ready', ready, { once: true });
  }
  window.__kurgProject = { serialize, makeFile, sanitize, readFile, loadFile, FORMAT, VERSION };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mount); else mount();
})();
