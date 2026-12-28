// Error report: a short text about the current state that the user copies and pastes where they want to report a
// problem. The program never sends anything. The text holds no file names, paths, part names or geometry of the
// model; only the numbers needed to repeat the last cut (line points, brush strokes, settings).
import * as THREE from 'three';
import { $, fmt, recentMessages, state, status } from './context.js';
import { reg } from './region-tool.js';
import { camera, renderer } from './scene.js';
import { partTriCount } from './mesh.js';
import { matDensity } from './materials.js';
import { tl, tlNum, locale } from '../i18n.js';

// Replaced by build.mjs with the version from package.json
const APP_VERSION = typeof __SCHNITTWERK_VERSION__ === 'string' ? __SCHNITTWERK_VERSION__ : '';
const BUILD_NUMBER = typeof __SCHNITTWERK_BUILD__ === 'string' ? __SCHNITTWERK_BUILD__ : '';
const REPORT_URL = 'github.com/GreenPlots3D/SchnittWerk3D/issues';
const MAX_DATA = 24000; // characters of the data block; longer strokes are thinned
const MAX_STAMPS = 160, MAX_POINTS = 400;

let lastCut = null; // what the last cut was run with (small numbers only)
const issues = []; // uncaught errors of the window, newest last

// ---- Removing everything that identifies a person or a file -----------------------------------------------------
function scrubber() {
  const names = state.parts.map((p, i) => [p.name, tl('Teil {n}', { n: i + 1 })]).filter(([n]) => n && String(n).length > 1);
  if (state.modelName && state.modelName !== 'modell' && String(state.modelName).length > 1) names.push([state.modelName, tl('Modell')]);
  names.sort((a, b) => String(b[0]).length - String(a[0]).length);
  return (s) => {
    let t = String(s ?? '');
    for (const [n, r] of names) t = t.split(n).join(r);
    return t
      .replace(/file:\/\/\S*/gi, '…')
      .replace(/[A-Za-z]:[\\/][^"'<>|*?\r\n]*/g, '…') // C:\Users\name\... (to the end of the line: names may hold spaces)
      .replace(/\\\\[^\s"'<>|*?]+/g, '…') // network paths
      .replace(/(?:^|[\s("'])((?:\/[^\s/"']+){2,})/g, (m, p) => m.replace(p, '…')) // /some/dir/...
      .replace(/[\w.@%+()[\] -]+\.(?:stl|3mf|obj|step|stp|schnittwerk|gcode)\b/gi, '…')
      .replace(/https?:\/\/\S+/gi, (u) => u.replace(/\/\/[^/@\s]*@/, '//'));
  };
}

// ---- Small numbers only: rounding and size limits ----------------------------------------------------------------
const rnd = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v);
function small(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return rnd(v, 3);
  if (typeof v === 'string') return v.length <= 40 ? v : undefined;
  if (ArrayBuffer.isView(v) || depth > 3) return undefined;
  if (Array.isArray(v)) {
    if (v.length > 64) return undefined;
    const a = v.map((x) => small(x, depth + 1));
    return a.some((x) => x === undefined) ? undefined : a;
  }
  if (typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) { const c = small(x, depth + 1); if (c !== undefined) o[k] = c; }
    return o;
  }
  return undefined;
}
// Thin a long list of points to at most n entries, always keeping the first and the last
function thin(list, n) {
  if (list.length <= n) return { list, from: 0 };
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1))]);
  return { list: out, from: list.length };
}
const pt = (q, d = 2) => (Array.isArray(q) ? q.map((x) => rnd(x, d)) : q);

// The selection tools as they stand in the region state (before or after a cut): what the user marked, no triangles
function regionOps(ops, lassosOverride) {
  const out = [];
  const notes = [];
  for (const o of ops) {
    if (o.kind === 'wand') out.push({ k: 'wand', face: o.face, op: o.op, tol: rnd(o.tol, 2), follow: rnd(o.fol, 2), ...(o.alt ? { alt: 1 } : {}) });
    else if (o.kind === 'part') out.push({ k: 'part', op: o.op });
    else if (o.kind === 'brush') {
      const t = thin(o.stamps || [], MAX_STAMPS);
      if (t.from) notes.push(`brush ${t.from}→${t.list.length}`);
      out.push({ k: 'brush', op: o.op, r: rnd(o.r, 2), stamps: t.list.map((q) => pt(q)) });
    } else if (o.kind === 'lasso') {
      const t = thin(o.pts || [], MAX_POINTS);
      if (t.from) notes.push(`line ${t.from}→${t.list.length}`);
      out.push({ k: Array.isArray(o.straight) ? 'path' : 'lasso', op: o.op, ...(o.grp >= 0 ? { grp: o.grp } : {}), ...(o.meta ? { anchors: o.meta.filter((m) => m & 1).length, hand: o.meta.filter((m) => m & 4).length } : {}), faces: o.faces ? o.faces.length : 0, ...(o.free ? { free: 1 } : {}), ...(o.flip ? { flip: 1 } : {}), pts: t.list.map((q) => pt(q)), ...(Array.isArray(o.straight) && !t.from ? { nrm: o.straight.map((q) => pt(q, 3)) } : {}) });
    }
  }
  return { ops: out, notes };
}

function camState() {
  try {
    const t = new THREE.Vector3(); camera.getWorldDirection(t);
    return { pos: pt(camera.position.toArray(), 1), dir: pt(t.toArray(), 3), fov: rnd(camera.fov, 1) };
  } catch { return null; }
}
const tools = () => ({ mode: state.mode, ...(state.mode === 'region' ? { tool: reg.tool } : {}), view: state.view });

// Face and stub settings the tools had at that moment (all from fields of the panel, numbers only)
function fieldNums() {
  const num = (id) => { const e = $(id); return e ? rnd(Number(e.value), 3) : undefined; };
  const chk = (id) => { const e = $(id); return e ? (e.checked ? 1 : 0) : undefined; };
  const o = {
    face: $('cutFace') ? $('cutFace').value : undefined, stubDepth: num('cutDepth'), angle: num('cutAngle'), size: num('cutSize'), tiltF: num('cutTiltF'), tiltS: num('cutTiltS'),
    shape: $('cutShape') ? $('cutShape').value : undefined, shiftS: num('cutShiftS'), shiftV: num('cutShiftV'), rectW: num('cutRectW'), rectH: num('cutRectH'), rectRot: num('cutRectRot'),
    insDepth: num('insDepth'), insAngle: num('insAngle'), insTol: num('insTol'), plugTol: num('plugTol'), wall: num('connWall'),
    follow: num('follow'), snapEdge: chk('snapEdge'), smooth: chk('smoothCut'), lassoFree: chk('lassoFree'), pathGlass: chk('pathGlass'),
  };
  for (const k of Object.keys(o)) if (o[k] === undefined || (typeof o[k] === 'number' && Number.isNaN(o[k]))) delete o[k];
  return o;
}

// How much of the part the selection holds now: triangles and share of the surface
function selFacts(part) {
  try {
    const T = part && part.topo, L = reg.lab; if (!T || !L) return null;
    let n = 0, a = 0, A = 0; for (let f = 0; f < T.nT; f++) { A += T.area[f]; if (L[f]) { n++; a += T.area[f]; } }
    return { tris: n, pct: rnd((100 * a) / (A || 1), 1) };
  } catch { return null; }
}

function partFacts(p) {
  if (!p) return null;
  let size = null;
  try {
    const pos = p.m.pos; let lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30];
    for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    size = [0, 1, 2].map((k) => rnd(hi[k] - lo[k], 1));
  } catch { /* no size */ }
  let vol = null; try { vol = rnd(p.m.volume() / 1000, 1); } catch { /* no volume */ }
  return { tris: p.m.numTri(), orig: p.hi ? partTriCount(p) : 0, size, cm3: vol };
}

// Called at the start of every cut: remember what it is run with. Never throws, never slows the cut noticeably
// (only small numbers are copied, no mesh data).
export function noteCut(job, part, idx) {
  try {
    const rec = { at: Date.now(), kind: job.kind, idx, part: partFacts(part), ...tools(), fields: fieldNums(), cam: camState(), state: 'läuft' };
    const data = {};
    for (const [k, v] of Object.entries(job)) {
      if (['lo', 'hi', 'lab', 'plan', 'wandLab', 'lassos', 'brushes', 'conn', 'paint', 'caps', 'line', 'look'].includes(k)) continue;
      const c = small(v); if (c !== undefined) data[k] = c;
    }
    if (job.caps) data.caps = job.caps.map((c) => ({ at: pt(c.center), opt: small(c.opt) }));
    if (job.line) { const { paths, brushes, ...rest } = job.line; data.line = small(rest); }
    if (Array.isArray(job.pts)) data.pts = thin(job.pts, MAX_POINTS).list.map((q) => pt(q));
    rec.job = data;
    if (job.kind === 'region') { const r = regionOps(reg.ops); rec.ops = r.ops; rec.thinned = r.notes; rec.sel = selFacts(part); rec.capTypes = reg.capTypes.slice(); rec.capStub = reg.capStub.slice(); }
    lastCut = rec;
    return rec;
  } catch { return {}; }
}
export function noteCutDone(rec, parts, secs, info) { if (rec) { rec.state = 'ok'; rec.parts = parts; rec.secs = secs; if (info) { rec.dev = info.dev || null; rec.lineMode = info.lineMode || null; } } }
export function noteCutFail(rec, e) { if (rec) { rec.state = 'Fehler'; rec.err = String((e && e.message) || e).slice(0, 300); } }

// Test hook: what the report makes of a text
export const scrubText = (s) => scrubber()(s);

// ---- The text ----------------------------------------------------------------------------------------------------
function osName() {
  const ua = navigator.userAgent || '';
  if (/Windows NT 10/.test(ua)) return 'Windows 10/11';
  if (/Windows NT 6\.3/.test(ua)) return 'Windows 8.1';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Linux/.test(ua)) return 'Linux';
  return tl('unbekannt');
}
function engineName() {
  const ua = navigator.userAgent || '';
  const el = /Electron\/([\d.]+)/.exec(ua), ch = /Chrome\/([\d.]+)/.exec(ua);
  return (el ? `Electron ${el[1]}` : '') + (ch ? `${el ? ', ' : ''}Chromium ${ch[1]}` : '') || tl('unbekannt');
}
function gpuName() {
  try {
    const gl = renderer.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info');
    const g = x ? String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)) : '';
    // keep whole parts: cut at the last comma or space before the limit instead of in the middle of a word
    if (g.length <= 100) return g;
    const cut = g.slice(0, 100), at = Math.max(cut.lastIndexOf(','), cut.lastIndexOf(' '));
    return (at > 40 ? cut.slice(0, at) : cut) + ' …';
  } catch { return ''; }
}
function ago(ms) { const s = Math.round((Date.now() - ms) / 1000); return s < 90 ? tl('vor {n} s', { n: s }) : tl('vor {n} Min.', { n: Math.round(s / 60) }); }
const KIND_NAME = () => ({ region: tl('Bereich schneiden'), plane: tl('Ebene'), contour: tl('Kontur'), pick: tl('Engstelle'), auto: tl('Aufteilen'), chop: tl('Aufteilen'), xform: tl('Drehen') });
const TOOL_NAME = () => ({ wand: tl('Zauberstab'), brush: tl('Pinsel'), lasso: tl('Magnet-Lasso'), path: tl('Pfad'), auto: tl('Punkte'), plane: tl('Ebene'), contour: tl('Kontur'), pick: tl('Engstelle'), hand: tl('Teile'), joint: tl('Verbinder'), xform: tl('Druckplatte'), paint: tl('Einfärben'), text: tl('Text'), build: tl('Grundkörper') });
const FACE_NAME = () => ({ line: tl('folgt der Linie'), plane: tl('gerade'), insert: tl('Einsatz') });

// Short, readable part: what a person reads first
function readable(sc, withData = true) {
  const L = [];
  L.push(tl('Schnittwerk 3D · Fehlerbericht'));
  L.push(`${tl('Version')}: ${APP_VERSION || '–'}${BUILD_NUMBER ? ` (${tl('Testversion')} v${BUILD_NUMBER})` : ''}`);
  L.push(`${tl('System')}: ${osName()} · ${engineName()} · ${tl('Sprache')} ${locale}`);
  const gpu = gpuName(), mem = navigator.deviceMemory;
  L.push(`${tl('Rechner')}: ${tl('{n} Kerne', { n: navigator.hardwareConcurrency || '?' })}${mem ? ` · ${tl('{n} GB Arbeitsspeicher', { n: mem })}` : ''} · ${tl('Bildschirm')} ${screen.width}×${screen.height} (${rnd(window.devicePixelRatio || 1, 2)}×)${gpu && withData ? ` · ${sc(gpu)}` : ''}`);
  // printer and material: only the built-in names, own names could be anything
  const pr = $('printer') && $('printer').value, mat = matDensity().name;
  const builtinMat = $('matTop') && [...$('matTop').querySelectorAll('optgroup')].some((g) => g.label !== tl('Eigene') && [...g.children].some((o) => o.value === mat));
  L.push(`${tl('Drucker')}: ${pr ? sc(pr) : tl('eigene Maße')} (${['bvx', 'bvy', 'bvz'].map((i) => $(i).value).join(' × ')} mm) · ${tl('Material')}: ${builtinMat ? mat : tl('eigenes Material')}`);
  L.push('');
  const tn = TOOL_NAME();
  L.push(`${tl('Werkzeug')}: ${tn[state.mode === 'region' ? reg.tool : state.mode] || state.mode}`);
  const P = state.parts, cur = P[state.selected];
  if (P.length) {
    L.push(`${tl('Modell')}: ${tl('{n} Teile', { n: P.length })}, ${tl('{n} Dreiecke zusammen', { n: tlNum(P.reduce((s, p) => s + p.m.numTri(), 0)) })}`);
    const f = partFacts(cur);
    if (f) L.push(`${tl('Ausgewähltes Teil')} (${sc(cur.name)}): ${tl('{n} Dreiecke', { n: tlNum(f.tris) })}${f.orig ? ` (${tl('Original')} ${tlNum(f.orig)})` : ''}${f.size ? ` · ${f.size.join(' × ')} mm` : ''}${f.cm3 !== null ? ` · ${tlNum(f.cm3)} cm³` : ''}`);
  } else L.push(`${tl('Modell')}: ${tl('keins geladen')}`);
  if (lastCut) {
    const c = lastCut, kn = KIND_NAME();
    let w = `${tl('Letzter Schnitt')} (${ago(c.at)}): ${kn[c.kind] || c.kind}`;
    if (c.fields && c.fields.face) w += `, ${tl('Schnittart')} ${FACE_NAME()[c.fields.face] || c.fields.face}${c.fields.face === 'plane' && c.fields.stubDepth ? `, ${tl('Stummel')} ${c.fields.stubDepth} mm` : ''}${c.fields.face === 'insert' ? `, ${tl('Tiefe')} ${c.fields.insDepth} mm` : ''}`;
    if (c.part) w += ` · ${tl('Teil davor')}: ${tl('{n} Dreiecke', { n: tlNum(c.part.tris) })}${c.part.size ? `, ${c.part.size.join(' × ')} mm` : ''}`;
    w += ` → ${c.state === 'ok' ? tl('{n} Teile in {s} s', { n: c.parts, s: fmt(c.secs, 1) }) : c.state === 'Fehler' ? tl('Fehler: {m}', { m: sc(c.err) }) : c.state === 'läuft' ? tl('ohne Ergebnis') : c.state}`;
    L.push(w);
  } else L.push(`${tl('Letzter Schnitt')}: ${tl('noch keiner in dieser Sitzung')}`);
  if (lastCut && lastCut.state === 'ok') {
    const c = lastCut;
    if (c.sel) L.push(`${tl('Auswahl')}: ${tlNum(c.sel.tris)} ${tl('Dreiecke')} (${fmt(c.sel.pct, 1)} % ${tl('der Oberfläche')})`);
    if (c.lineMode) L.push(`${tl('Linien auf dem Original')}: ${c.lineMode === 'exact' ? tl('exakt gelegt') : tl('an Kanten eingerastet (nicht exakt)')}`);
    if (c.dev) {
      const d = c.dev;
      L.push(`${tl('Schnittkante gegen Linie')}: ${d.lines.map((l, i) => [l, i]).filter(([l], _, a) => withData || l.max === Math.max(...a.map(([x]) => x.max))).slice(0, withData ? 99 : 1).map(([l, i]) => `${tl('Linie')} ${i + 1} ${tl('bis')} ${l.max >= (d.cap || 12) ? '≥' + (d.cap || 12) : fmt(l.max, 1)} mm`).join(', ')}`);
      L.push(`${tl('Schnittkante abseits aller Linien')}: ${d.far === 0 ? tl('keine Stelle über {mm} mm', { mm: fmt(d.stray || 3, 1) }) : `${tl('{n} Stellen über {lim} mm, am weitesten {mm} mm bei', { n: d.far, lim: fmt(d.stray || 3, 1), mm: d.strayMax >= (d.cap || 12) ? '≥' + (d.cap || 12) : fmt(d.strayMax, 1) })} (${d.strayAt ? d.strayAt.join(', ') : '–'})`}`);
    }
  }
  const msgs = recentMessages();
  if (msgs.length) {
    L.push('');
    L.push(tl('Letzte Meldungen (neueste zuletzt)') + ':');
    for (const m of [...msgs.slice(0, -3).filter((x) => x.kind === 'warn' || x.kind === 'error').slice(-2), ...(withData ? msgs.slice(-3) : msgs.slice(-3).filter((x, i, a) => x.kind === 'warn' || x.kind === 'error' || i === a.length - 1))]) L.push(`  [${({ error: tl('Fehler'), warn: tl('Warnung'), ok: 'ok', info: 'Info' })[m.kind] || m.kind}, ${ago(m.t)}] ${sc(m.msg).slice(0, withData ? 220 : 110)}`);
  }
  if (issues.length) {
    L.push('');
    L.push(tl('Interne Fehler des Fensters') + ':');
    for (const e of issues.slice(-3)) L.push(`  ${ago(e.t)} ${sc(e.msg).slice(0, 300)}${e.at ? ` @ ${sc(e.at)}` : ''}`);
  }
  if (parts) {
    L.push('');
    const w = $('reportWhat');
    if (w && w.value) L.push(`${tl('Was sieht falsch aus?')} ${w.options[w.selectedIndex].textContent}`);
    L.push(tl('Was wolltest du tun?') + ' ');
    L.push(tl('Was ist stattdessen passiert?') + ' ');
  }
  return L.join('\n');
}

// Data to repeat the cut: the last cut and, if there is one, the selection that is open right now
function nachstellen() {
  const out = { v: 1, ui: BUILD_NUMBER || APP_VERSION };
  if (lastCut) {
    const c = lastCut;
    out.cut = { kind: c.kind, mode: c.mode, ...(c.tool ? { tool: c.tool } : {}), view: c.view, part: c.idx, tris: c.part && c.part.tris, size: c.part && c.part.size, fields: c.fields, job: c.job, ...(c.ops ? { ops: c.ops, capTypes: c.capTypes, capStub: c.capStub } : {}), ...(c.sel ? { sel: c.sel } : {}), ...(c.lineMode ? { lineMode: c.lineMode } : {}), ...(c.dev ? { dev: c.dev } : {}), cam: c.cam, result: c.state === 'ok' ? { parts: c.parts, s: rnd(c.secs, 1) } : c.state };
    if (c.thinned && c.thinned.length) out.cut.thinned = c.thinned;
  }
  // The selection that is open now (not cut yet): this is what a problem during selecting needs
  const live = {};
  if (state.mode === 'region' && reg.ops.length) { const r = regionOps(reg.ops); live.ops = r.ops; live.sel = selFacts(state.parts[reg.partIdx]); if (r.notes.length) live.thinned = r.notes; }
  if (state.mode === 'region' && reg.lasso && reg.lasso.pts && reg.lasso.pts.length && !reg.ops.some((o) => o.kind === 'lasso')) live.openPts = reg.lasso.pts.slice(0, MAX_POINTS).map((q) => pt(q.p));
  if ((state.mode === 'contour' || state.mode === 'plane') && state.pts && state.pts.length) live.pts = state.pts.slice(0, MAX_POINTS).map((q) => pt(q));
  if (Object.keys(live).length) { out.open = { mode: state.mode, ...(state.mode === 'region' ? { tool: reg.tool } : {}), part: state.mode === 'region' ? reg.partIdx : state.selected, fields: fieldNums(), cam: camState(), ...live }; }
  return out;
}
export function reportData() {
  let s = JSON.stringify(nachstellen());
  // A very long stroke is thinned further instead of making the text unwieldy
  for (let n = MAX_STAMPS; s.length > MAX_DATA && n > 20; n = Math.floor(n / 2)) {
    const d = nachstellen();
    const cut = (ops) => ops && ops.forEach((o) => { for (const k of ['stamps', 'pts', 'nrm']) if (o[k] && o[k].length > n) { const t = thin(o[k], n); o[k] = t.list; o.thinnedFrom = t.from; } });
    if (d.cut) cut(d.cut.ops); if (d.open) cut(d.open.ops);
    s = JSON.stringify(d);
  }
  return s;
}

export function buildReport(withData = true) {
  const sc = scrubber();
  let t = readable(sc, withData);
  if (withData) t += `\n\n--- ${tl('Zum Nachstellen')} ---\n${sc(reportData())}`;
  return t;
}

// ---- Dialog ------------------------------------------------------------------------------------------------------
function refresh() {
  const t = buildReport($('reportData').checked);
  $('reportText').value = t;
  $('reportLen').textContent = tl('{n} Zeichen', { n: tlNum(t.length) });
  $('reportCopy').textContent = tl('In die Zwischenablage kopieren');
}
export function openReport() {
  const dlg = $('reportDlg');
  if (!dlg.open) dlg.showModal();
  refresh();
  $('reportText').focus();
  $('reportText').setSelectionRange(0, 0); $('reportText').scrollTop = 0;
}
async function copyReport() {
  const ta = $('reportText'), text = ta.value;
  let ok = false;
  // The old way first: it needs no permission, which the desktop app does not give to the page
  try { ta.focus(); ta.select(); ok = document.execCommand('copy'); } catch { ok = false; }
  if (!ok && navigator.clipboard) { try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = false; } }
  ta.setSelectionRange(0, 0); ta.scrollTop = 0;
  if (ok) {
    $('reportCopy').textContent = tl('Kopiert ✓');
    status(tl('Fehlerbericht kopiert ({n} Zeichen). Jetzt dort einfügen, wo du ihn melden willst (Strg+V).', { n: tlNum(text.length) }), 'ok');
  } else status(tl('Kopieren hat nicht geklappt. Den Text im Fenster markieren (Strg+A) und mit Strg+C kopieren.'), 'warn');
}

// Wire up event handlers and initial state; called once from app.js
export function setupReport() {
  $('reportBtn').onclick = () => openReport();
  if ($('reportAbout')) $('reportAbout').onclick = () => openReport();
  $('reportData').onchange = refresh;
  if ($('reportWhat')) $('reportWhat').onchange = refresh;
  $('reportCopy').onclick = copyReport;
  $('reportClose').onclick = $('reportClose2').onclick = () => $('reportDlg').close();
  $('reportDlg').addEventListener('click', (e) => { if (e.target === $('reportDlg')) $('reportDlg').close(); });
  $('reportWhere').textContent = tl('Einfügen zum Beispiel als neues Issue unter {url} oder als Nachricht an GreenPlots3D auf Instagram.', { url: REPORT_URL });
  // the link in the status line after an error
  $('status').addEventListener('click', (e) => { if (e.target.closest('[data-report]')) openReport(); });
  window.addEventListener('error', (ev) => { issues.push({ t: Date.now(), msg: ev.message || String(ev.error), at: ev.error && ev.error.stack ? String(ev.error.stack).split('\n').slice(1, 3).map((l) => l.replace(/\(.*[\\/]/, '(').replace(/^\s*at\s+/, '')).join(' < ') : '' }); if (issues.length > 8) issues.shift(); });
  window.addEventListener('unhandledrejection', (ev) => { const r = ev.reason; issues.push({ t: Date.now(), msg: String((r && r.message) || r), at: '' }); if (issues.length > 8) issues.shift(); });
}
