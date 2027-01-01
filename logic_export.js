// KURG R3 v3 – Logic-pakket (fase L1): exporteert het Tracks-project als ZIP voor Logic Pro.
// Inhoud: één MIDI-bestand (SMF type 1: tempo, maatsoort, één MIDI-track per track met naam), per track een .aupreset
// voor de KURG R3 v3-plug-in (zelfde opbouw als de Logic-preset op Programma's) en optioneel audio-stems (24-bit WAV,
// droog = zonder volume/pan, start op maat 1). Plus LEESMIJ.txt met importstappen en mixerstanden.
// Los bestand: gebruikt alleen window.__kurgTracks (project, events, pcm, mode), window.__kurgApp en window.__kurgPreset.
// Engine, DSP, parameter-ID's en tracks.js blijven ongewijzigd.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PPQ = 960, STEM_LIMIT_MB = 150;
  const enc = new TextEncoder();

  // ---------- ZIP (opslaan zonder compressie, UTF-8-namen, CRC-32) ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(parts) { let c = 0xFFFFFFFF; for (const u of parts) for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(entries) {                       // entries: [{ name, parts: [Uint8Array…] }] → Blob
    const out = [], cen = []; let off = 0; const d = new Date();
    const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const e of entries) {
      const nm = enc.encode(e.name), size = e.parts.reduce((a, u) => a + u.length, 0), crc = crc32(e.parts);
      if (size >= 0xFFFFFFFF || off >= 0xFFFFFFFF) throw new Error('pakket groter dan 4 GB');
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dosT, true); h.setUint16(12, dosD, true);
      h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
      out.push(new Uint8Array(h.buffer), nm, ...e.parts);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dosT, true); c.setUint16(14, dosD, true);
      c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
      cen.push(new Uint8Array(c.buffer), nm); off += 30 + nm.length + size;
    }
    const cs = cen.reduce((a, u) => a + u.length, 0), z = new DataView(new ArrayBuffer(22));
    z.setUint32(0, 0x06054b50, true); z.setUint16(8, entries.length, true); z.setUint16(10, entries.length, true); z.setUint32(12, cs, true); z.setUint32(16, off, true);
    return new Blob([...out, ...cen, new Uint8Array(z.buffer)], { type: 'application/zip' });
  }

  // ---------- MIDI (SMF type 1) ----------
  const vlq = (n) => { const b = [n & 0x7F]; while ((n >>= 7)) b.unshift((n & 0x7F) | 0x80); return b; };
  const meta = (type, bytes) => [0xFF, type, ...vlq(bytes.length), ...bytes];
  const chunk = (id, body) => { const u = new Uint8Array(8 + body.length), v = new DataView(u.buffer); u.set(enc.encode(id)); v.setUint32(4, body.length); u.set(body, 8); return u; };
  function trackChunk(evs) {                    // evs: [{ t (ticks), b: [bytes] }] gesorteerd
    const body = []; let last = 0;
    for (const e of evs) { body.push(...vlq(Math.max(0, e.t - last)), ...e.b); last = Math.max(last, e.t); }
    body.push(0, 0xFF, 0x2F, 0); return chunk('MTrk', body);
  }
  function smf(P, tracks, events) {
    const us = Math.round(60e6 / P.bpm), den = Math.round(Math.log2(P.den));
    const head = [{ t: 0, b: meta(0x03, [...enc.encode('KURG tempo')]) }, { t: 0, b: meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]) },
      { t: 0, b: meta(0x58, [P.num, den, 24, 8]) }];
    const chunks = [trackChunk(head)];
    for (const t of tracks) {
      const evs = [{ t: 0, b: meta(0x03, [...enc.encode(t.name)]) }, { t: 0, b: meta(0x04, [...enc.encode('KURG R3 v3')]) }];
      const src = events(t).map((e, i) => ({ t: Math.max(0, Math.round(e.q * PPQ)), i, b: e.b.slice(0, (e.b[0] & 0xF0) === 0xC0 || (e.b[0] & 0xF0) === 0xD0 ? 2 : 3) }));
      // Gelijke tick: note-off vóór note-on (anders sluit een herhaalde noot zichzelf af), verder originele volgorde.
      const rank = (b) => ((b[0] & 0xF0) === 0x80 || ((b[0] & 0xF0) === 0x90 && b[2] === 0)) ? 0 : (b[0] & 0xF0) === 0x90 ? 2 : 1;
      src.sort((a, b) => a.t - b.t || rank(a.b) - rank(b.b) || a.i - b.i);
      chunks.push(trackChunk(evs.concat(src)));
    }
    const hdr = new Uint8Array(6), hv = new DataView(hdr.buffer); hv.setUint16(0, 1); hv.setUint16(2, chunks.length); hv.setUint16(4, PPQ);
    return [chunk('MThd', hdr), ...chunks];
  }

  // ---------- WAV (24-bit stereo) ----------
  function wav24(L, R, n, sr) {
    const u8 = new Uint8Array(44 + n * 6), v = new DataView(u8.buffer), str = (o, s) => u8.set(enc.encode(s), o);
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 6, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 6, true); v.setUint16(32, 6, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, n * 6, true);
    let o = 44, peak = 0;
    for (let i = 0; i < n; i++) for (const x of [L[i], R[i]]) { const a = Math.abs(x); if (a > peak) peak = a; const s = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388607))); u8[o++] = s & 255; u8[o++] = (s >> 8) & 255; u8[o++] = (s >> 16) & 255; }
    return { u8, peak };
  }

  // ---------- pakket ----------
  const safe = (s) => String(s).replace(/[\u0000-\u001f\/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Track';
  const db = (v) => v > 0 ? `${(20 * Math.log10(v)).toFixed(1).replace('.', ',')} dB` : '-inf dB';
  const panTxt = (p) => Math.abs(p) < 0.025 ? 'midden (0)' : `${p < 0 ? 'links' : 'rechts'} ${Math.round(Math.abs(p) * 64)}`;   // Logic-pan: -64…+63
  const onCount = (ev) => ev.filter((e) => (e.b[0] & 0xF0) === 0x90 && e.b[2] > 0).length;
  const note = (t) => { const el = $('trNote'); if (el) el.textContent = t; };
  async function build(withStems) {
    const K = window.__kurgTracks, A = window.__kurgApp, PR = window.__kurgPreset, P = K.project;
    if (!A || !A.eng || !PR || !PR.fromSound) throw new Error('start eerst de synth');
    const list = P.tracks.filter((t) => t.sound && K.events(t).length);
    if (!list.length) throw new Error('nog geen track met noten');
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0'), stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
    const root = `KURG Project ${stamp}/`, entries = [], rows = [], sr = A.ctx.sampleRate;
    entries.push({ name: `${root}KURG Project ${stamp}.mid`, parts: smf(P, list, K.events) });
    let i = 0;
    for (const t of list) {
      i++; const nn = `${p2(i)} ${safe(t.name)}`;
      const pr = PR.fromSound(safe(t.name).slice(0, 32), t.sound);
      entries.push({ name: `${root}Presets/${nn}.aupreset`, parts: [enc.encode(pr.plist)] });
      let stem = '';
      if (withStems) {
        note(`Logic-pakket: audio ${i}/${list.length} – ${t.name}…`);
        const x = await K.pcm(t);
        if (x) { const w = wav24(x.L, x.R, x.n, sr); entries.push({ name: `${root}Audio/${nn}.wav`, parts: [w.u8] }); stem = `Audio/${nn}.wav`; }
      }
      rows.push({ i, t, nn, pr, stem, notes: onCount(K.events(t)), take: t.takes[t.take] ? t.takes[t.take].name : '' });
    }
    const solo = P.tracks.some((t) => t.solo);
    const L = [];
    L.push(`KURG R3 v3 – Logic-pakket (${stamp})`, '', `Tempo ${P.bpm} BPM, maatsoort ${P.num}/${P.den}, samplerate audio ${sr} Hz, ${list.length} track(s).`, '',
      'IMPORTEREN IN LOGIC PRO', '1. Maak een nieuw, leeg project en sleep het .mid-bestand naar het werkgebied (of Archief › Importeer › MIDI-bestand).',
      '   Vraagt Logic om het tempo over te nemen: kies Importeer tempo. Elke track wordt een instrumenttrack met de juiste naam, vanaf maat 1.',
      '2. Zet op elke track als instrument: AU-instrumenten › One Buck Synt › KURG R3 v3.',
      '3. Laad per track de preset: in het plug-invenster › menu Instellingen (Setting) › Laad instelling… › map Presets › het bestand met hetzelfde nummer.',
      `   Tip: kopieer de .aupreset-bestanden naar ${PR.folder}/ om ze in de Bibliotheek te zien.`,
      '4. Zet volume en pan per track zoals hieronder (de MIDI bevat geen mixerinstellingen).',
      withStems ? '5. Audio (optioneel, ter referentie of zonder plug-in): sleep de WAV-bestanden uit Audio/ naar audiotracks op maat 1. Ze zijn droog: zonder volume en pan.' : '5. Dit pakket bevat geen audio-stems.',
      '', 'TRACKS EN MIXER', '');
    for (const r of rows) {
      const flags = [r.t.mute ? 'MUTE' : '', r.t.solo ? 'SOLO' : ''].filter(Boolean).join(' ');
      L.push(`${r.nn}`, `   klank:  ${r.t.sound.name || '-'} (programma ${Number.isInteger(r.t.sound.slot) ? r.t.sound.slot + 1 : '?'}), preset Presets/${r.nn}.aupreset (${r.pr.params} parameters)`,
        `   take:   ${r.take}, ${r.notes} noten`, `   mixer:  volume ${db(r.t.vol)}, pan ${panTxt(r.t.pan)}${flags ? ', ' + flags : ''}`, r.stem ? `   audio:  ${r.stem}` : '', '');
    }
    L.push(`Master: ${db(P.master)}.${solo ? ' Let op: er staat een track op solo in de app; zet dat in Logic ook zo als je hetzelfde wilt horen.' : ''}`,
      'De parameterwaarden in de presets zijn exact die van de track in de app (zelfde parameter-ID\'s als de plug-in). Globale instellingen (glob.*) zitten er niet in.');
    entries.push({ name: `${root}LEESMIJ.txt`, parts: [enc.encode(L.filter((x, k, a) => x !== '' || a[k - 1] !== '').join('\r\n') + '\r\n')] });
    const csv = ['nr;naam;klank;programma;volume_lin;volume_db;pan;mute;solo;noten;preset;audio'].concat(rows.map((r) =>
      [r.i, r.t.name, r.t.sound.name || '', Number.isInteger(r.t.sound.slot) ? r.t.sound.slot + 1 : '', r.t.vol, r.t.vol > 0 ? (20 * Math.log10(r.t.vol)).toFixed(2) : '-inf', r.t.pan, r.t.mute ? 1 : 0, r.t.solo ? 1 : 0, r.notes, `Presets/${r.nn}.aupreset`, r.stem]
        .map((x) => /[;"\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x)).join(';')));
    entries.push({ name: `${root}mixer.csv`, parts: [enc.encode(csv.join('\r\n') + '\r\n')] });
    const blob = zip(entries);
    return { file: new File([blob], `KURG_Logic_${stamp}.zip`, { type: 'application/zip' }), tracks: list.length, entries: entries.map((e) => e.name) };
  }
  function stemMB() {
    const K = window.__kurgTracks, P = K.project, sr = window.__kurgApp.ctx.sampleRate;
    const last = (t) => { const ev = K.events(t); return ev.length ? ev[ev.length - 1].q : 0; };
    return P.tracks.filter((t) => K.events(t).length).reduce((a, t) => a + (last(t) * 60 / P.bpm + 3) * sr * 6, 0) / 1048576;
  }
  let busy = false;
  async function run() {
    const K = window.__kurgTracks; if (busy || !K || K.mode !== 'idle') { note('Stop eerst afspelen of opnemen.'); return; }
    busy = true; ui();
    try {
      const est = stemMB(), stems = $('lxStems').checked && est <= STEM_LIMIT_MB;
      if ($('lxStems').checked && !stems) note(`Audio-stems overgeslagen: ca. ${Math.round(est)} MB (grens ${STEM_LIMIT_MB} MB op dit apparaat). MIDI en presets worden wel gemaakt.`);
      else note('Logic-pakket maken…');
      const r = await build(stems);
      window.__kurgLogicLast = { file: r.file, size: r.file.size, entries: r.entries, tracks: r.tracks };
      const mb = (r.file.size / 1048576).toFixed(1).replace('.', ',');
      $('lxShare').hidden = false; $('lxShare').onclick = () => window.__kurgApp.shareFile(r.file, 'application/zip', note);
      note(`Logic-pakket klaar: ${r.tracks} track(s), ${mb} MB (MIDI + presets${stems ? ' + audio' : ''} + LEESMIJ). Tik op Deel/bewaar pakket; op de Mac uitpakken en LEESMIJ.txt volgen.`);
      window.__kurgApp.log(true, `logic-pakket: ${r.entries.length} bestanden, ${r.file.size} bytes`);
    } catch (e) { note('Logic-pakket mislukt: ' + e.message); if (window.__kurgApp) window.__kurgApp.log(false, 'logic-pakket: ' + e.message); }
    finally { busy = false; ui(); }
  }
  function ui() { const b = $('lxMake'); if (b) b.disabled = busy || !window.__kurgApp; }
  function mount() {
    const ref = $('trExport'); if (!ref || $('lxMake')) return;
    const b = Object.assign(document.createElement('button'), { id: 'lxMake', type: 'button', textContent: 'Logic-pakket', disabled: true });
    b.title = 'MIDI + .aupreset per track (+ audio) als ZIP voor Logic Pro';
    const l = Object.assign(document.createElement('button'), { id: 'lxStems', type: 'button' }); l.checked = true;
    const lab = () => { l.textContent = l.checked ? '♫ met audio' : '♫ zonder audio'; l.setAttribute('aria-pressed', String(l.checked)); l.classList.toggle('on', l.checked); };
    l.title = 'Ook audio-stems (WAV per track) meenemen'; lab(); l.addEventListener('click', () => { l.checked = !l.checked; lab(); });
    const s = Object.assign(document.createElement('button'), { id: 'lxShare', type: 'button', textContent: 'Deel/bewaar pakket', hidden: true });
    const anchor = $('trShare') || ref; anchor.after(b, l, s);
    const st = document.createElement('style'); st.textContent = '#lxStems.on{border-color:var(--acc2);color:var(--hi)}'; document.head.appendChild(st);
    b.addEventListener('click', run);
    const ready = () => ui();
    if (window.__kurgApp) ready(); else addEventListener('kurg:ready', ready, { once: true });
  }
  window.__kurgLogic = { build, zip, smf, stemMB };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mount); else mount();
})();
