// Magic wand selection to path: every separation line of the current selection becomes a closed path of the path
// tool. The line is smoothed first (strength set with a slider, sharp corners stay), then reduced to a few anchors
// with a round curve between them. The anchors can be dragged, inserted and deleted like the points of a path.
// Internally a path keeps the curve as many short straight strokes (anchors plus points between them that are not
// shown), so selection, preview and cut follow it exactly the way they follow any path.
import * as R from '../region.js';
import { $, state, status } from './context.js';
import { recomputeRegion, reg, setKeepRegion, topoOf } from './region-tool.js';
import { pushEdit } from './history.js';
import { lassoReset, lassoUpdateSegs } from './lasso.js';
import { renderRegionPanel } from './region-preview.js';
import { setTool } from './modes.js';
import { updatePlanePreview } from './cut-plane.js';
import { tl, tln } from '../i18n.js';

// Flags of a point of a curved path, kept in the operation (meta) so a path can be edited again later
const F_ANCHOR = 1, F_SHARP = 2, F_HAND = 4;
export const isCurve = (L) => !!(L && L.pts.length && L.pts[0].anchor !== undefined);

// Smoothing settings from the slider (0..100, 50 = default) and the size of the line
function smoothOpts(strength, perim, refLen) {
  const s0 = Math.min(1.0, Math.max(1.5 * refLen, 0.02 * perim));
  const sigma = (strength / 50) * s0;
  return { sigma, maxDev: 0.8 * sigma + 0.5 * refLen, cornerDeg: 60, tol: Math.max(0.12 * s0, 0.4 * refLen) };
}
// Number of hidden points between two anchors: strokes of about 1.5 working mesh edges, at most 24 per stretch
const subCount = (a, b, refLen) => Math.min(24, Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / (1.5 * refLen))));

// Points of the curve between anchor j and the next one (anchors given as {p, v, sharp}), laid onto the surface
function spanPoints(T, A, j, n) {
  const m = A.length, a = A[(j - 1 + m) % m], b = A[j], c = A[(j + 1) % m], d = A[(j + 2) % m], out = [];
  let v = b.v;
  for (let k = 1; k < n; k++) {
    const q = R.curvePoint(a.p, b.p, c.p, d.p, k / n, !!b.sharp, !!c.sharp), r = R.projectNear(T, q, v);
    v = r.v; out.push({ p: r.x, v, anchor: false });
  }
  return out;
}
// Expanded point list of a closed curved path from its anchors; n[j] = number of strokes in stretch j
function expand(T, A, n) {
  const pts = [];
  A.forEach((a, j) => { pts.push({ p: a.p, v: a.v, anchor: true, sharp: !!a.sharp, hand: !!a.hand, ...(a.eye ? { eye: a.eye, t: a.t } : {}) }); for (const q of spanPoints(T, A, j, n[j])) pts.push(q); });
  return pts;
}
const anchorsOf = (L) => { const A = [], at = []; L.pts.forEach((q, i) => { if (q.anchor) { A.push(q); at.push(i); } }); return { A, at }; };
const strokeCounts = (L, at) => at.map((i, j) => (j + 1 < at.length ? at[j + 1] : L.pts.length) - i);

// A dragged anchor moved: the curve changes in the two stretches before and after it (the curve of a stretch
// depends on four anchors). The number of points stays, so the strokes keep their indices. Returns the changed
// strokes.
export function curveRespan(T, L, i) {
  const { A, at } = anchorsOf(L), n = strokeCounts(L, at), m = A.length, j0 = at.indexOf(i);
  if (j0 < 0) return null;
  const changed = new Set();
  for (let dj = -2; dj <= 1; dj++) {
    const j = (j0 + dj + m) % m, sp = spanPoints(T, A, j, n[j]);
    sp.forEach((q, k) => { L.pts[at[j] + 1 + k] = q; });
    for (let k = 0; k < n[j]; k++) changed.add((at[j] + k) % L.pts.length);
  }
  return changed;
}
// A new anchor at P in the stroke s (clicked on the line); the stretch is split in two
export function curveInsert(T, L, s, P, v) {
  const { A, at } = anchorsOf(L); let j = 0; while (j + 1 < at.length && at[j + 1] <= s) j++;
  A.splice(j + 1, 0, { p: P, v, anchor: true, hand: true });
  rebuild(T, L, A);
}
// Remove anchor i (index into the points) and join its two stretches
export function curveDelete(T, L, i) {
  const { A, at } = anchorsOf(L), j = at.indexOf(i); if (j < 0 || A.length <= 3) return false;
  A.splice(j, 1); rebuild(T, L, A); return true;
}
function rebuild(T, L, A) {
  const n = A.map((a, j) => subCount(a.p, A[(j + 1) % A.length].p, T.refLen));
  L.pts = expand(T, A, n); L.segs = []; lassoUpdateSegs(T);
}

// The loop of vertices the strokes of a path run along
function loopOf(L) { const out = []; for (const s of L.segs) if (s) for (let i = 0; i < s.length - 1; i++) out.push(s[i]); return out; }

// Path from one separation line: smooth, choose anchors, expand into strokes. fixed: anchors set by hand (kept).
function pathFromLine(T, P, strength, fixed = []) {
  let perim = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; perim += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
  const o = smoothOpts(strength, perim, T.refLen || 0.5);
  const c = R.smoothContour(T, P, { ...o, fixed: fixed.map((q) => q.p) }); if (!c) return null;
  const an = R.contourAnchors(c, o.tol);
  const fixedAt = new Map(c.fixed.map((di, k) => [di, fixed[k]]));
  const v0 = R.nearestVertex(T, c.dense[an.idx[0]]);
  let v = v0;
  const A = an.idx.map((di) => {
    const h = fixedAt.get(di); if (h) return { p: h.p.slice(), v: h.v, sharp: !!h.sharp, hand: true };
    const r = R.projectNear(T, c.dense[di], v); v = r.v; return { p: r.x, v: r.v, sharp: an.sharp.has(di) };
  });
  const n = A.map((a, j) => subCount(a.p, A[(j + 1) % A.length].p, T.refLen));
  return { L: { pts: expand(T, A, n), segs: [], closed: true, flip: false, op: 'add', opRef: -1 }, dev: c.dev };
}
// Faces on the default side of a closed path (the side the path tool takes without "swap side")
function defaultFaces(T, loop) { return R.regionFromLoop(T, loop); }
// Operation of the path tool from a finished path (same fields as a closed path of the path tool)
function opOf(T, L, faces, opKind, src) {
  const loop = loopOf(L);
  return { kind: 'lasso', faces, op: opKind, pts: L.pts.map((q) => q.p.slice()), line: loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]), flip: L.flip, free: false, straight: L.nrm.map((q) => q && q.slice()),
    meta: L.pts.map((q) => (q.anchor ? F_ANCHOR : 0) | (q.sharp ? F_SHARP : 0) | (q.hand ? F_HAND : 0)), src, lv: loop };
}
export const curveMeta = (L) => (isCurve(L) ? L.pts.map((q) => (q.anchor ? F_ANCHOR : 0) | (q.sharp ? F_SHARP : 0) | (q.hand ? F_HAND : 0)) : null);

// Path through every point of a separation line as it is (no smoothing)
const RAW_MAX = 80;
function rawPath(T, verts) {
  // points at the middle of the line's edges, not on the vertices: a point exactly on a vertex cannot be split
  // along cleanly
  const n = verts.length, A = verts.map((v, i) => { const w = verts[(i + 1) % n]; return { p: [0, 1, 2].map((k) => (T.pos[v * 3 + k] + T.pos[w * 3 + k]) / 2), v, sharp: true }; });
  return { pts: expand(T, A, A.map(() => 1)), segs: [], closed: true, flip: false, op: 'add', opRef: -1 };
}
// Faces between a line and further lines that border it too, taking the parts mostly inside sel (labels)
function bandFaces(T, loop, sel, others) {
  const lab = R.regionFromLoop(T, loop, sel, others); if (!lab) return null;
  const faces = []; for (let f = 0; f < T.nT; f++) if (lab[f]) faces.push(f);
  return faces.length ? faces : null;
}
// A path of a band changed: its operation is updated here, and the band (carried by the first path of the group)
// is found again between all its lines. Returns true when the path belongs to a band.
export function bandRegion(T, L, loop, pts, line, straight, meta) {
  const o = L.opRef >= 0 ? reg.ops[L.opRef] : null; if (!o || !(o.grp >= 0)) return false;
  Object.assign(o, { pts, line, straight, meta, lv: loop });
  const grp = reg.ops.filter((x) => x.kind === 'lasso' && x.grp === o.grp), head = grp.find((x) => x.op === 'add');
  if (!head) return true;
  const prev = new Uint8Array(T.nT); for (const f of head.faces) prev[f] = 1;
  const band = bandFaces(T, head.lv, prev, grp.filter((x) => x !== head).map((x) => x.lv));
  if (band) head.faces = band; else status(tl('Die Linie trennt nichts ab. Punkte rund um das Teil setzen, das ab soll.'), 'warn');
  recomputeRegion();
  return true;
}
// Paths for all separation lines of the selection. A selection with several lines is put together from the
// sides of the paths: one part bounded by several lines (a band) is the side of its first path minus the far
// sides of the others; separate parts are added. The result is checked against the selection; if it does not
// match (several bands at once), nothing is changed and the reason is reported.
function buildPaths(T, lab, lines, strength, fixedPer = []) {
  const area = (fs) => { let a = 0; for (const f of fs) a += T.area[f]; return a; };
  // parts of the selection (connected faces)
  const comp = new Int32Array(T.nT).fill(-1); let nc = 0;
  for (let f = 0; f < T.nT; f++) {
    if (!lab[f] || comp[f] >= 0) continue;
    const st = [f]; comp[f] = nc;
    while (st.length) { const x = st.pop(); for (let k = 0; k < 3; k++) { const g = T.nbr[x * 3 + k]; if (g >= 0 && lab[g] && comp[g] < 0) { comp[g] = nc; st.push(g); } } }
    nc++;
  }
  const VF = R.vertexFaces(T), items = [];
  let nLess = 0;
  for (let k = 0; k < lines.length; k++) {
    // the path must split the surface cleanly (preview and cut follow it exactly); where strong smoothing makes
    // the line touch itself, it is smoothed less
    let r = null;
    for (const s of strength > 0 ? [strength, strength / 2, 0] : [0]) {
      r = pathFromLine(T, lines[k].P, s, fixedPer[k] || []); if (!r) break;
      reg.lasso = r.L; lassoUpdateSegs(T);
      let ok = false; try { ok = !!R.splitAlongPaths(T, [{ pts: r.L.pts.map((q) => q.p), nrm: r.L.nrm }]); } catch (e) { ok = false; }
      if (ok) break;
      if (s > 0) nLess++;
    }
    if (!r) return { err: tl('Eine Trennlinie ließ sich nicht in einen Pfad umwandeln.') };
    const L = reg.lasso;
    const loop = loopOf(L), def = defaultFaces(T, loop);
    let selFlip = false;
    if (def) {
      let inS = 0, aS = 0, inC = 0, aC = 0;
      for (let f = 0; f < T.nT; f++) { const a = T.area[f]; if (def[f]) { aS += a; if (lab[f]) inS += a; } else { aC += a; if (lab[f]) inC += a; } }
      selFlip = inC / Math.max(aC, 1e-12) > inS / Math.max(aS, 1e-12);
    }
    // the part of the selection this line borders
    const votes = new Map();
    for (const v of lines[k].verts) for (let i = VF.off[v]; i < VF.off[v + 1]; i++) { const f = VF.f[i]; if (lab[f]) votes.set(comp[f], (votes.get(comp[f]) || 0) + 1); }
    let c = -1, best = 0; for (const [id, n] of votes) if (n > best) { best = n; c = id; }
    items.push({ L, loop, def, selFlip, comp: c, src: k, dev: r.dev });
  }
  const groups = new Map(); for (const it of items) { if (!groups.has(it.comp)) groups.set(it.comp, []); groups.get(it.comp).push(it); }
  const order = [...groups.values()].sort((a, b) => b.length - a.length), ops = [];
  let grp = 0, nRaw = 0;
  for (const g of order) {
    if (g.length > 1 && g.some((it) => !it.def)) {
      // a band whose lines do not each divide the surface (e.g. an arm attached above and below it): the lines
      // are borders together; the first path carries the band, the others only border it
      const id = grp++;
      // the band must match this part of the selection (a line moved off its neck divides off something else)
      const fit = (fs) => { if (!fs) return null; let both = 0, a = 0, b = 0; for (const f of fs) { a += T.area[f]; if (comp[f] === g[0].comp) both += T.area[f]; } for (let f = 0; f < T.nT; f++) if (comp[f] === g[0].comp) b += T.area[f]; return both / (a + b - both) >= 0.85 ? fs : null; };
      let band = fit(bandFaces(T, g[0].loop, lab, g.slice(1).map((it) => it.loop)));
      // smoothing can move a very short line off a narrow neck it runs around; such lines are kept as they are
      for (const it of [...g].sort((a, b) => a.loop.length - b.loop.length)) {
        if (band || lines[it.src].verts.length > RAW_MAX) break;
        it.L = rawPath(T, lines[it.src].verts); reg.lasso = it.L; lassoUpdateSegs(T); it.loop = loopOf(it.L); it.dev = 0; nRaw++;
        band = fit(bandFaces(T, g[0].loop, lab, g.slice(1).map((x) => x.loop)));
      }
      if (!band) return { err: tl('Eine Trennlinie ließ sich nicht in einen Pfad umwandeln.') };
      g.forEach((it, i) => { it.L.flip = false; it.op = opOf(T, it.L, i ? [] : band, i ? 'sub' : 'add', it.src); it.op.grp = id; ops.push(it.op); });
      continue;
    }
    for (const it of g) if (!it.def) return { err: tl('Eine Trennlinie ließ sich nicht in einen Pfad umwandeln.') };
    g.forEach((it, i) => {
      const sub = i > 0, flip = sub ? !it.selFlip : it.selFlip;
      it.L.flip = flip;
      const faces = []; for (let f = 0; f < T.nT; f++) if (it.def[f] ? !flip : flip) faces.push(f);
      it.op = opOf(T, it.L, faces, sub ? 'sub' : 'add', it.src); ops.push(it.op);
    });
  }
  // check: the paths must give the selection again (apart from the smoothed border)
  const sim = new Uint8Array(T.nT); for (const o of ops) for (const f of o.faces) sim[f] = o.op === 'sub' ? 0 : 1;
  let both = 0, either = 0; for (let f = 0; f < T.nT; f++) { if (sim[f] && lab[f]) both += T.area[f]; if (sim[f] || lab[f]) either += T.area[f]; }
  if (!(either > 0) || both / either < 0.85) return { err: tl('Diese Auswahl lässt sich nicht als Pfade darstellen (mehrere ringförmige Bereiche auf einmal). Bitte die Bereiche einzeln umwandeln und schneiden.') };
  return { ops, items, nRaw, nLess, dev: Math.max(...items.map((it) => it.dev)) };
}

export function canConvert() { return state.mode === 'region' && reg.tool === 'wand' && !reg.paint && !reg.pending && !!(reg.plan && reg.plan.loops.length && reg.lab); }
// "In Pfad umwandeln"
export function convertToPath() {
  if (!canConvert()) return false;
  const part = state.parts[reg.partIdx], T = topoOf(part), PP = reg.plan.T.pos, lab = reg.lab;
  const lines = reg.plan.loops.map((loop) => ({ verts: loop, P: loop.map((v) => [PP[v * 3], PP[v * 3 + 1], PP[v * 3 + 2]]) }));
  const strength = Number($('wpSmooth').value);
  const wandOps = reg.ops.slice(), lasso0 = reg.lasso, tool0 = reg.tool;
  // the path tool's strokes are computed while the tool is "path"
  reg.tool = 'path';
  const r = buildPaths(T, lab, lines, strength);
  reg.tool = tool0; reg.lasso = lasso0;
  if (r.err) { status(r.err, 'warn'); return false; }
  pushEdit(tl('In Pfad umwandeln'));
  setTool('path');
  reg.wandPath = { wandOps, lines: lines.map((l) => ({ P: l.P, verts: l.verts })), lab: Uint8Array.from(lab) };
  reg.ops = r.ops;
  activate(T, reg.ops.length - 1);
  const nA = r.ops.reduce((s, o) => s + o.meta.filter((x) => x & F_ANCHOR).length, 0);
  const msg = () => status(tln(r.ops.length, 'In 1 Pfad umgewandelt ({a} Punkte). Punkte ziehen, einfügen (Klick auf die Linie) oder löschen (Alt + Klick). Klick auf eine andere Linie bearbeitet diese.', 'In {n} Pfade umgewandelt ({a} Punkte). Punkte ziehen, einfügen (Klick auf die Linie) oder löschen (Alt + Klick). Klick auf eine andere Linie bearbeitet diese.', { a: nA }) + (r.nRaw ? ' ' + tl('Eine sehr kurze Linie um eine enge Stelle bleibt ungeglättet, sonst würde sie nichts mehr abtrennen.') : '') + (r.nLess ? ' ' + tl('An einer Stelle berührte sich die geglättete Linie selbst, dort wurde weniger geglättet.') : ''), 'ok');
  Promise.resolve(recomputeRegion()).then(() => { if (reg.wandPath && reg.plan) msg(); });
  return true;
}
// Make path operation i the one being edited (its anchors are shown and can be dragged)
function activate(T, i) {
  const o = reg.ops[i]; if (!o || !o.meta) return;
  let v = R.nearestVertex(T, o.pts[0]);
  const pts = o.pts.map((p, k) => { const r = R.projectNear(T, p, v); v = r.v; const m = o.meta[k]; return { p: p.slice(), v: r.v, anchor: !!(m & F_ANCHOR), sharp: !!(m & F_SHARP), hand: !!(m & F_HAND) }; });
  reg.lasso = { pts, segs: [], closed: true, flip: o.flip, op: o.op, opRef: i, src: o.src };
  lassoUpdateSegs(T);
}
// A click near the line of another converted path makes that one editable. Returns true when it did.
export function activateNear(part, T, e, screenOf, px) {
  if (!reg.wandPath) return false;
  let best = -1, bd = px;
  reg.ops.forEach((o, i) => {
    if (i === reg.lasso.opRef || o.kind !== 'lasso' || !o.meta || !o.line) return;
    const step = Math.max(1, Math.floor(o.line.length / 200));
    for (let k = 0; k < o.line.length; k += step) { const s = screenOf(part, o.line[k]); const d = Math.hypot(s[0] - e.clientX, s[1] - e.clientY); if (d < bd) { bd = d; best = i; } }
  });
  if (best < 0) return false;
  activate(T, best); renderRegionPanel(); updatePlanePreview();
  return true;
}
// Anchors of the converted paths that are not being edited (drawn small, so every path can be found)
export function otherAnchors() {
  if (!reg.wandPath) return [];
  const out = [];
  reg.ops.forEach((o, i) => { if (i !== reg.lasso.opRef && o.kind === 'lasso' && o.meta) o.pts.forEach((p, k) => { if (o.meta[k] & F_ANCHOR) out.push(...p); }); });
  return out;
}
const handEdited = () => reg.ops.some((o) => o.meta && o.meta.some((m) => m & F_HAND)) || (isCurve(reg.lasso) && reg.lasso.pts.some((q) => q.hand));

// Slider "Glättung": smooth all converted paths again; anchors set or moved by hand stay where they are
export function resmooth() {
  if (!reg.wandPath || reg.tool !== 'path') return;
  const part = state.parts[reg.partIdx]; if (!part) return;
  const T = topoOf(part), wp = reg.wandPath, strength = Number($('wpSmooth').value);
  // the edited path's current anchors count, not the stored operation
  const cur = reg.lasso.opRef >= 0 && isCurve(reg.lasso) ? reg.lasso : null;
  const fixedPer = wp.lines.map((_, k) => {
    const o = reg.ops.find((x) => x.meta && x.src === k); if (!o) return [];
    if (cur && reg.ops[cur.opRef] === o) return cur.pts.filter((q) => q.anchor && q.hand).map((q) => ({ p: q.p.slice(), v: q.v, sharp: q.sharp }));
    return o.pts.map((p, i) => ({ p, m: o.meta[i] })).filter((x) => x.m & F_HAND).map((x) => ({ p: x.p.slice(), v: R.nearestVertex(T, x.p), sharp: !!(x.m & F_SHARP) }));
  });
  const srcSel = wp.lab, lasso0 = reg.lasso, edited = cur ? cur.src : -1;
  const r = buildPaths(T, srcSel, wp.lines, strength, fixedPer);
  if (r.err) { reg.lasso = lasso0; status(r.err, 'warn'); return; }
  pushEdit(tl('Glättung'));
  reg.ops = r.ops;
  const ai = Math.max(0, reg.ops.findIndex((o) => o.src === edited));
  activate(T, edited >= 0 ? ai : reg.ops.length - 1);
  recomputeRegion();
}
// "Zurück zur Auswahl": the magic wand selection before the conversion (changes by hand are lost)
let backArmed = 0;
export function backToWand() {
  const wp = reg.wandPath; if (!wp) return;
  if (handEdited() && !backArmed) {
    backArmed = setTimeout(() => { backArmed = 0; syncWandPathUi(); }, 4000);
    status(tl('Von Hand geänderte Punkte gehen dabei verloren. Zum Bestätigen noch einmal klicken (Strg+Z holt alles zurück).'), 'warn');
    syncWandPathUi(); return;
  }
  clearTimeout(backArmed); backArmed = 0;
  pushEdit(tl('Zurück zur Auswahl'));
  setTool('wand');
  reg.ops = wp.wandOps.slice(); reg.wandPath = null; lassoReset(); setKeepRegion(true);
  recomputeRegion();
}
// Buttons and slider follow the state (called from renderRegionPanel)
export function syncWandPathUi() {
  const conv = $('wpConvert'); if (!conv) return;
  conv.disabled = !canConvert();
  const on = !!reg.wandPath && reg.tool === 'path' && !reg.paint;
  $('wpPathBox').hidden = !on;
  $('wpBack').textContent = backArmed ? tl('Wirklich zurück?') : tl('Zurück zur Auswahl');
  $('wpSmoothVal').textContent = smoothLabel(Number($('wpSmooth').value));
}
const smoothLabel = (v) => (v === 0 ? tl('aus') : v < 35 ? tl('leicht') : v <= 65 ? tl('mittel') : tl('stark'));

export function setupWandPath() {
  $('wpConvert').onclick = () => { if (!canConvert()) return; status(tl('Wandle die Auswahl in Pfade um …'), 'busy'); setTimeout(() => convertToPath(), 30); };
  $('wpBack').onclick = () => backToWand();
  $('wpSmooth').oninput = () => { $('wpSmoothVal').textContent = smoothLabel(Number($('wpSmooth').value)); };
  $('wpSmooth').onchange = () => { if (reg.wandPath && reg.tool === 'path') resmooth(); };
  syncWandPathUi();
}
