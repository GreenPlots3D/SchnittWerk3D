// Connectors after the cut: seams, pin suggestions, editing pins and applying them
import * as THREE from 'three';
import * as C from '../core.js';
import * as J from '../joints.js';
import { $, fmt, reportError, state, status } from './context.js';
import { assignConnParams, connAutoUi, connOpts, connParams, isPegLike, isSided, saveConnFields, setConnState, showConnFields, updateConnBox } from './connectors.js';
import { connSnapshot, gcParts, pushConnEdit, pushEdit, snapCut, snapEdit, trimHistory, updateUndoButtons } from './history.js';
import { camera, controls, previewGroup, renderer } from './scene.js';
import { fromArrays, hiArrays, meshArrays, realFromArrays } from './mesh.js';
import { exportArrays } from './paint.js';
import { applyExplode, buildPartMesh, rebuildMeshes } from './view.js';
import { hitAt, objGrid } from './pointer.js';
import { rayGridHit } from '../raygrid.js';
import { seamNo, selectPart, setSeamNo } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { spaceDown } from './brush.js';
import { pointInside } from './region-preview.js';
import { refreshAll } from './modes.js';
import { getWorker, workerCall, workerCallSeams, workerCallSide, cancelSideJobs, workerCallChecks, cancelCheckJobs, Cancelled } from './workers.js';
import { tl, tln } from '../i18n.js';

export const joint = { a: -1, b: -1, k: 0, cap: null, seams: [], pins: [], sel: -1, drag: -1, dragSnap: null, moved: false, flip: false, auto: true, done: '', builtSel: null };
export const JOINT_TYPES = ['magnet', 'dowel', 'peg', 'square', 'ball', 'swivel', 'screw'];
// Cut first, then decide on the real cut face where magnets, dowels and pins go. Only the selected part with its
// cut face is shown, from the front; connectors can be dragged, tilted, added and removed. Drilling happens only
// on "Apply connectors".
export function partLoArrays(p) { if (!p._arr) p._arr = meshArrays(p.m); return p._arr; }
export function seamsOf(idx) {
  const A = state.parts[idx]; if (!A) return [];
  A._seams = A._seams || new Map();
  const out = [];
  state.parts.forEach((B, j) => {
    if (j === idx) return;
    let caps = A._seams.get(B.m);
    if (caps === undefined) {
      // Find the face on the original: both sides come from the same cut and lie on top of each other (exactly, or
      // with the clearance of an insert or stub between them).
      // Several separate pieces (e.g. two separation lines) are offered individually.
      const aa = hiArrays(A) || partLoArrays(A), ab = hiArrays(B) || partLoArrays(B);
      caps = J.seamCaps(aa, ab);
      A._seams.set(B.m, caps);
    }
    caps.forEach((cap, k) => out.push({ b: j, k, cap }));
  });
  return out.sort((x, y) => y.cap.area - x.cap.area);
}
// Find all missing seams in the worker and store them on the part, so the exploded view "at cut face" and the
// connector tool are available instantly instead of blocking the window for every pair of parts.
let seamRun = null;
export function seamsMissing() {
  const P = state.parts, miss = [];
  const bb = P.map((p) => C.bbox(p.m));
  for (let i = 0; i < P.length; i++) for (let j = 0; j < P.length; j++) {
    if (i === j || (P[i]._seams && P[i]._seams.has(P[j].m))) continue;
    // Parts whose bounding boxes do not touch certainly have no seam
    const a = bb[i], b = bb[j], e = J.SEAM_GAP + 0.05;
    if ([0, 1, 2].some((k) => a.min[k] > b.max[k] + e || b.min[k] > a.max[k] + e)) { P[i]._seams = P[i]._seams || new Map(); P[i]._seams.set(P[j].m, []); continue; }
    miss.push([i, j]);
  }
  return miss;
}
// only: part indices; when given, only pairs that involve one of them are searched
export function ensureSeams(only = null) {
  if (seamRun && !only) return seamRun;
  const miss = seamsMissing().filter(([i, j]) => !only || only.includes(i) || only.includes(j)); if (!miss.length) return null;
  if (!getWorker()) return null;
  const P = state.parts.slice(), used = [...new Set(miss.flat())], at = new Map(used.map((i, k) => [i, k]));
  const parts = used.map((i) => { const a = hiArrays(P[i]) || partLoArrays(P[i]); return { pos: a.pos, tri: a.tri }; });
  const run = workerCallSeams({ job: 'seams', parts, pairs: miss.map(([i, j]) => [at.get(i), at.get(j)]) }).then((r) => {
    r.out.forEach(({ i, j, caps }) => { const A = P[used[i]], B = P[used[j]]; A._seams = A._seams || new Map(); A._seams.set(B.m, caps); });
  }).catch((e) => {
    console.warn('Nahtsuche im Hintergrund fehlgeschlagen', e);
    // Without a result the pairs count as having no seam, so the view neither waits for them nor searches again
    for (const [i, j] of miss) { const A = P[i]; A._seams = A._seams || new Map(); if (!A._seams.has(P[j].m)) A._seams.set(P[j].m, []); }
  }).finally(() => { if (seamRun === run) seamRun = null; });
  if (!only) seamRun = run;
  return run;
}
// After connectors were built in or taken out, the shared faces of the new parts are taken over from the old
// parts instead of searching millions of triangles again: connectors change the parts only inside their zone,
// and the cut face as it was (without holes and pins) is what placing further connectors needs; every connector
// is checked against the real parts anyway. swaps: [[old part, new part], ...]. The faces are copied without the
// trimmed neighbourhood and checks that belong to the old parts.
function carrySeams(swaps) {
  const oldOf = new Map(swaps.map(([o, n]) => [n, o])), newOf = new Map(swaps);
  const fresh = (caps) => caps.map(({ crop, capKey, _slideKey, ...c }) => c);
  for (const [old, nu] of swaps) {
    if (!old._seams) continue;
    nu._seams = nu._seams || new Map();
    for (const Y of state.parts) {
      if (Y === nu) continue;
      const Y0 = oldOf.get(Y) || Y, caps = old._seams.get(Y0.m);
      if (caps === undefined) continue;
      nu._seams.set(Y.m, fresh(caps));
      // the other side: a part that was not changed keeps its faces towards the new part as well
      if (!newOf.has(Y) && Y._seams && Y._seams.has(old.m)) Y._seams.set(nu.m, fresh(Y._seams.get(old.m)));
    }
  }
}
export function jointConn() {
  const m = $('connMode').value;
  const co = connOpts(JOINT_TYPES.includes(m) ? m : 'magnet');
  // size from the inscribed circle of the cut face
  const r = co && co.autoSize && joint.cap ? C.autoConnDims(co, J.capInRadius(joint.cap)) : co;
  // Insert or stub with clearance: the break-out check starts beyond the gap between the parts
  return r && joint.cap && joint.cap.gap > 0.3 ? { ...r, margin: joint.cap.gap + 0.1 } : r;
}
// radius around the axis that the hole occupies (rectangular pins: half the diagonal)
function jointRh(co) { return (co.mode === 'square' ? Math.hypot(co.hx, co.hy) : co.radius) + co.tol; }
// Head bore of the current screws, before applying
function screwPreviewText(co, own, sp, pending) {
  if (!own) { if (!pending) screwProbeSchedule(); return ' ' + tl('Messe die Bohrung für den Kopf …'); }
  const P = state.parts, head = P[joint.flip ? joint.b : joint.a], other = P[joint.flip ? joint.a : joint.b];
  if (!head || !other) return '';
  const n = own.length, at = (c) => (c === n ? tl('allen Stellen') : c === 1 ? tl('einer Stelle') : tl('{n} Stellen', { n: c }));
  const deep = Math.max(...own.map((q) => q.bore));
  let t = ' ' + (deep > 0 ? tl('Kopf in {name}, Bohrung von außen bis {d} mm tief.', { name: head.name, d: fmt(deep, 0) }) : tl('Kopf in {name}, liegt außen auf (Teil dünner als {d} mm).', { name: head.name, d: fmt(co.screw.clamp, 0) }));
  const side = own.filter((q) => q.side > 0).length;
  if (side) t += ' ' + tl('An {at} tritt diese Bohrung seitlich aus dem Teil aus (rot).', { at: at(side) });
  const fb = own.filter((q) => q.fallback).length;
  if (fb) t += ' ' + tl('An {at} liegt die Mutter mehr als {d} mm von der Außenseite entfernt (dort kommt man zum Einschieben nicht hin), deshalb wird dort ein Gewindeeinsatz vorgesehen. Er wird von der Schnittfläche aus eingeschmolzen.', { at: at(fb), d: C.NUT_SLOT_MAX });
  if (!joint.autoFlipped && (side || deep > 20)) {
    const alt = sp.map((x) => (joint.flip ? x.a : x.b)), od = Math.max(...alt.map((q) => q.bore)), as = alt.filter((q) => q.side > 0).length;
    t += ' ' + (as ? tl('Mit dem Kopf in {name} wäre es nicht besser (an {at} seitlich offen).', { name: other.name, at: at(as) }) : tl('Mit dem Kopf in {name} wäre es nicht besser ({d} mm tief).', { name: other.name, d: fmt(od, 0) }));
  }
  if (joint.autoFlipped) { const alt = sp.map((x) => (joint.flip ? x.a : x.b)), od = Math.max(...alt.map((q) => q.bore)); t += ' ' + (alt.some((q) => q.side > 0) ? tl('Seite automatisch gewählt: in {name} wäre die Bohrung seitlich offen.', { name: other.name }) : tl('Seite automatisch gewählt: in {name} wäre die Bohrung {d} mm tief.', { name: other.name, d: fmt(od, 0) })); }
  if (side) t += ' ' + tl('Die rote Stelle verschieben, z. B. weiter in die Mitte, oder Magnete bzw. Zapfen verwenden.');
  return t;
}
// Result of a screw connection: what was built, the shopping list and notes on unusual spots
function screwDoneMsg(list, co, A, B) {
  list = list || []; const n = list.length; if (!n) return '';
  const at = (k) => (k === n ? tl('allen Stellen') : k === 1 ? tl('einer Stelle') : tl('{n} Stellen', { n: k }));
  const M = co.screw.m, byLen = new Map(), byKind = { nut: 0, insert: 0 };
  for (const q of list) { byLen.set(q.len, (byLen.get(q.len) || 0) + 1); byKind[q.kind]++; }
  const screws = [...byLen].sort((a, b) => a[0] - b[0]).map(([L, c]) => `${c} × M${M} × ${L}`).join(', ');
  const hold = [byKind.nut ? tl('{n} × Mutter M{m} (ISO 4032)', { n: byKind.nut, m: M }) : '', byKind.insert ? tl('{n} × Gewindeeinsatz M{m}', { n: byKind.insert, m: M }) : ''].filter(Boolean).join(', ');
  const where = byKind.nut && !byKind.insert ? tl('Muttertasche mit Einschub von der Seite') : !byKind.nut ? tl('Loch für den Gewindeeinsatz') : tl('Mutter bzw. Gewindeeinsatz');
  let msg = tln(n, '1 Schraube: Kopf in {a}, {where} in {b}. Du brauchst {screws} (Zylinderkopf, ISO 4762) und {hold}.', '{n} Schrauben: Kopf in {a}, {where} in {b}. Du brauchst {screws} (Zylinderkopf, ISO 4762) und {hold}.', { a: A.name, b: B.name, where, screws, hold });
  const thin = list.filter((q) => q.T > 0 && q.T < co.screw.clamp + 1).length;
  if (thin) msg += ' ' + tl('An {at} ist {name} dünner als eingestellt, der Kopf liegt dort außen auf.', { at: at(thin), name: A.name });
  const deep = Math.max(...list.map((q) => q.bore));
  if (deep > 20) msg += ' ' + tl('Der Kopf sitzt bis zu {d} mm tief in seiner Bohrung, dafür braucht es einen langen Inbusschlüssel. Ein größerer Wert bei „Kopf bis Schnittfläche“ macht die Bohrung kürzer (dann längere Schraube).', { d: fmt(deep, 0) });
  const side = list.filter((q) => q.side > 0).length;
  if (side) msg += ' ' + tl('Achtung: An {at} tritt die Bohrung für den Kopf schon nach {d} mm seitlich aus {a} aus. Bitte ansehen; „{button}“ oder eine andere Stelle ist dann meist besser.', { at: at(side), d: fmt(Math.min(...list.filter((q) => q.side > 0).map((q) => q.side)), 0), a: A.name, button: tl('{what} an {name} setzen', { what: tl('Schraubenkopf'), name: B.name }) });
  const fb = list.filter((q) => q.fallback).length;
  if (fb) msg += ' ' + tl('An {at} lag die Mutter mehr als {d} mm von der Außenseite entfernt, dort ist stattdessen ein Loch für einen Gewindeeinsatz (von der Schnittfläche aus einschmelzen).', { at: at(fb), d: C.NUT_SLOT_MAX });
  return msg;
}
export function jointPinsFull(co) {
  return joint.pins.map((pin) => {
    const axis = J.pinAxis(pin);
    const fr = J.localFrame(joint.cap, pin.p, jointRh(co), axis);
    const jp = { p: pin.p, axis, amin: fr.amin, amax: fr.amax };
    if (co.mode === 'square') jp.dir = J.pinDir(joint.cap, axis, pin.rot || 0);
    return jp;
  });
}
// Wall thickness check: everything on side A must lie in A, everything on side B in B
// Exact check via volumes (break-out, minimum wall), runs shortly after releasing
const jointExact = new Map(); let jointExactTimer = 0;
function jointExactKey(jp, co) { return JSON.stringify([state.parts[joint.a] && state.parts[joint.a].m.numTri(), joint.a, joint.b, joint.flip, jp.p.map((x) => x.toFixed(2)), jp.axis.map((x) => x.toFixed(3)), jp.dir ? jp.dir.map((x) => x.toFixed(3)) : 0, co]); }
function jointExactGet(jp, co) { return jointExact.get(jointExactKey(jp, co)); }
// For the exact check both parts are trimmed in the worker to the neighbourhood of the cut face (on the
// full-resolution original). After that a check takes only a fraction of a second.
// Reach of the trimmed neighbourhood around the cut face: the farthest a connector reaches into a part, with a
// quarter more so small changes to its size do not need a new trim (a larger value trims again)
function jointCropSize(co) { return Math.max(20, 1.25 * ((co ? co.length + jointRh(co) * 2 + co.wall : 0) + 4)); }
// Trimming and the exact check run in the worker, so the window never stands still.
let jointCropSeq = 0;
function jointCrop() {
  const cap = joint.cap, co = jointConn(); if (!cap) return null;
  const E = jointCropSize(co);
  if (cap.crop && cap.crop.E >= E && cap.crop.b === joint.b) return cap.crop.ready ? cap.crop : null;
  if (cap.crop && cap.crop.busy) return null;
  const A = state.parts[joint.a], B = state.parts[joint.b];
  // The box is aligned with the cut face (frame rows u, v, w with w = face normal), so a slanted face does not
  // drag in half the part: across the face it reaches the margin, along the face its extent plus the margin.
  const { u, v, w } = C.basisFromW(cap.normal), frame = [u, v, w];
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const q of cap.tris) for (const p of [q.A, q.B, q.C]) for (let k = 0; k < 3; k++) { const d = p[0] * frame[k][0] + p[1] * frame[k][1] + p[2] * frame[k][2]; mn[k] = Math.min(mn[k], d); mx[k] = Math.max(mx[k], d); }
  const Er = Math.max(E, 20);
  const box = { min: mn.map((x) => x - Er), max: mx.map((x) => x + Er), frame };
  const crop = cap.crop = { E: Er, b: joint.b, busy: true, ready: false, key: ++jointCropSeq }; window.__cropJobs = (window.__cropJobs || 0) + 1;
  workerCallChecks({ job: 'jointPrep', key: crop.key, a: hiArrays(A) || partLoArrays(A), b: hiArrays(B) || partLoArrays(B), box })
    .then(() => { crop.ready = true; crop.busy = false; if (cap === joint.cap) { if (joint.auto && !joint.done) jointSuggestExact(); renderJointPanel(); jointRedraw(); } })
    .catch((e) => { crop.busy = false; if (e instanceof Cancelled) { if (cap.crop === crop) cap.crop = null; return; } console.warn('Zuschneiden fehlgeschlagen', e); crop.failed = true; status('Die genaue Prüfung der Verbinder ließ sich nicht vorbereiten: ' + (e.message || e), 'warn'); });
  return null;
}
function jointCapPlain(cap) { return { tris: cap.tris, area: cap.area, gap: cap.gap || 0, center: cap.center, normal: cap.normal, edges: cap.edges, faces: cap.faces }; }
function jointExactStore(jp, co, r) {
  if (jointExact.size > 300) { for (const v of jointExact.values()) v.shapes = null; jointExact.clear(); }
  jointExact.set(jointExactKey(jp, co), { out: r.out, wall: r.wall, shapes: r.shapes });
}
let jointExactBusy = false;
function jointExactSchedule() {
  clearTimeout(jointExactTimer);
  jointExactTimer = setTimeout(async () => {
    if (state.mode !== 'joint' || !joint.cap || joint.drag >= 0) return;
    if (jointExactBusy) { jointExactSchedule(); return; }
    const co = jointConn(); if (!co) return;
    const full = jointPinsFull(co);
    const todo = full.filter((jp) => !jointExactGet(jp, co));
    // nothing to check (e.g. right after building in): do not trim the parts, that would only hold up the queue
    if (!todo.length) return;
    const crop = jointCrop(); if (!crop) return; // trimming still running, redraw afterwards
    const cap = joint.cap, flip = joint.flip;
    jointExactBusy = true;
    try {
      const r = await workerCallChecks({ job: 'jointExact', key: crop.key, pins: todo, co, flip });
      if (r.missing) { if (cap.crop === crop) cap.crop = null; jointExactSchedule(); return; }
      if (cap !== joint.cap || flip !== joint.flip) return;
      r.res.forEach((x, i) => jointExactStore(todo[i], co, x));
    } catch (e) { if (!(e instanceof Cancelled)) console.warn('Prüfung fehlgeschlagen', e); }
    finally { jointExactBusy = false; }
    if (state.mode === 'joint') { renderJointPanel(); jointRedraw(); }
  }, 150);
}
// Screws: head bore for both choices of the head side, measured in the worker on the whole parts (the trimmed
// neighbourhood is too small for long bores). One connector per call, so other checks are not held up for long.
const screwProbeCache = new Map(); let screwProbeBusy = false, screwProbeTimer = 0;
function screwProbeKey(jp, co) { return JSON.stringify([joint.a, joint.b, state.parts[joint.a] && state.parts[joint.a].m.numTri(), jp.p.map((x) => x.toFixed(2)), jp.axis.map((x) => x.toFixed(3)), co.screw, co.tol, co.wall]); }
function screwProbeSchedule() {
  clearTimeout(screwProbeTimer);
  screwProbeTimer = setTimeout(async () => {
    if (state.mode !== 'joint' || !joint.cap || joint.drag >= 0) return;
    if (screwProbeBusy) { screwProbeSchedule(); return; }
    const co = jointConn(); if (!co || co.mode !== 'screw') return;
    const todo = jointPinsFull(co).find((jp) => !screwProbeCache.has(screwProbeKey(jp, co)));
    if (!todo) return;
    const crop = jointCrop(); if (!crop) return;
    const cap = joint.cap, key = screwProbeKey(todo, co);
    screwProbeBusy = true;
    try {
      const r = await workerCallChecks({ job: 'screwProbe', key: crop.key, pins: [todo], co });
      if (r.missing) { if (cap.crop === crop) cap.crop = null; return; }
      if (screwProbeCache.size > 200) screwProbeCache.clear();
      screwProbeCache.set(key, r.res[0]);
    } catch (e) { if (!(e instanceof Cancelled)) { console.warn('Messung der Schraubenbohrung fehlgeschlagen', e); screwProbeCache.set(key, null); } }
    finally { screwProbeBusy = false; }
    if (state.mode === 'joint') { screwAutoSide(co); renderJointPanel(); jointRedraw(); screwProbeSchedule(); }
  }, 300);
}
// Measured plans for all current screws ({a: head in part a, b: head in part b}), or null while still measuring
function screwProbes(co) {
  const r = jointPinsFull(co).map((jp) => screwProbeCache.get(screwProbeKey(jp, co)));
  return r.length && r.every(Boolean) ? r : null;
}
// Lower is better: a bore that breaks out sideways is ruled out first, then a nut that has no way in, then depth
const screwSideScore = (plans) => plans.reduce((s, q) => s + (q.side > 0 ? 1000 : 0) + (q.fallback ? 30 : 0) + q.bore, 0);
function screwAutoSide(co) {
  if (joint.flipUser || !joint.pins.length) return;
  const pr = screwProbes(co); if (!pr) return;
  const sa = screwSideScore(pr.map((x) => x.a)), sb = screwSideScore(pr.map((x) => x.b));
  const want = sb + 5 < sa ? true : sa + 5 < sb ? false : joint.flip;
  if (want !== joint.flip) { joint.flip = want; joint.autoFlipped = true; }
}
// Place connectors automatically, checked exactly in the worker. The result applies only if nothing has changed
// in the meantime (values, part, flip, manual moves).
let jointSugSeq = 0, jointSugBusy = false, jointSugAgain = false;
async function jointSuggestExact() {
  // While a check is running, do not queue more: run once afterwards with the then current values
  if (jointSugBusy) { jointSugAgain = true; return; }
  jointSugBusy = true;
  try { await jointSuggestExactRun(); } finally { jointSugBusy = false; }
  if (state.mode === 'joint') jointRedraw(); // the hint below the pins depends on whether the search is still running
  if (jointSugAgain) { jointSugAgain = false; if (state.mode === 'joint' && joint.auto && !joint.done) jointSuggestExact(); }
}
async function jointSuggestExactRun() {
  const co = jointConn(); if (!co || !joint.cap) return;
  const crop = jointCrop(); if (!crop) return;
  const seq = ++jointSugSeq, cap = joint.cap, flip = joint.flip, snap = JSON.stringify(co);
  try {
    const r = await workerCallChecks({ job: 'jointSuggest', key: crop.key, capKey: cap.capKey || (cap.capKey = 'c' + (++jointCropSeq)), cap: jointCapPlain(cap), co, flip });
    if (r.missing) { if (cap.crop === crop) cap.crop = null; return; }
    J.setSugMemo(cap, r.memo);
    for (const x of r.checked) jointExactStore(x.jp, co, x);
    if (seq !== jointSugSeq || cap !== joint.cap || flip !== joint.flip || JSON.stringify(jointConn()) !== snap || !joint.auto || joint.done || state.mode !== 'joint') return;
    joint.pins = r.pins; joint.sel = Math.min(joint.sel, joint.pins.length - 1);
    renderJointPanel(); jointRedraw();
    if (joint.pins.length && SLIDE_MODES.includes(co.mode)) jointSlideRun(true);
  } catch (e) { if (!(e instanceof Cancelled)) console.warn('Verbinder-Vorschlag fehlgeschlagen', e); }
}
const jointCheckCache = new Map();
function jointPinCheck(jp, co) {
  const key = JSON.stringify([joint.a, joint.b, joint.flip, jp.p.map((x) => x.toFixed(2)), jp.axis.map((x) => x.toFixed(3)), jp.amin.toFixed(2), jp.amax.toFixed(2), jp.dir ? jp.dir.map((x) => x.toFixed(3)) : 0, co]);
  if (jointCheckCache.has(key)) return jointCheckCache.get(key);
  if (jointCheckCache.size > 2000) jointCheckCache.clear();
  const r = jointPinCheckRaw(jp, co); jointCheckCache.set(key, r); return r;
}
function jointPinCheckRaw(jp, co) {
  const A = state.parts[joint.a], B = state.parts[joint.b];
  const flat = jp.amax - jp.amin;
  if (co.mode === 'magnet' && flat > 0.8) return 'uneben';
  let spanA = co.mode === 'magnet' ? co.length + co.tol - jp.amin : isPegLike(co.mode) || co.mode === 'screw' ? 1 + co.tol : co.length / 2 + co.depthExtra;
  let spanB = co.mode === 'magnet' ? co.length + co.tol + jp.amax : co.mode === 'ball' || co.mode === 'swivel' ? C.jointReach(co) : co.mode === 'screw' ? co.length : co.length / 2 + co.depthExtra;
  if (isSided(co.mode) && joint.flip) [spanA, spanB] = [spanB, spanA];
  const ax = jp.axis, sq = co.mode === 'square';
  // rectangular pin: probe along its sides and corners (u = long side)
  const { u, v } = sq ? C.rectFrame(ax, jp.dir) : J.capBasis(ax);
  const r = co.radius + co.tol + co.wall, rx = sq ? co.hx + co.tol + co.wall : r, ry = sq ? co.hy + co.tol + co.wall : r;
  const at = (s, a, b) => jp.p.map((x, k) => x + ax[k] * s + u[k] * a * rx + v[k] * b * ry);
  const ptsA = [at(-(spanA + co.wall), 0, 0)], ptsB = [at(spanB + co.wall, 0, 0)];
  for (const [a, b] of sq ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [0.5, 1], [-0.5, 1], [0.5, -1], [-0.5, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
    ptsA.push(at(-Math.max(0.3, spanA * 0.9), a, b)); ptsB.push(at(Math.max(0.3, spanB * 0.9), a, b));
  }
  if (!ptsA.every((q) => pointInside(A, q)) || !ptsB.every((q) => pointInside(B, q))) return 'wand';
  return '';
}
export function jointShow() {
  // Focus on the two parts of a seam only when there is a seam; otherwise (e.g. a part without cut face, or
  // freshly added fit-test pieces) all parts stay visible
  const on = state.mode === 'joint' && !!state.parts[joint.a] && !!state.parts[joint.b];
  state.parts.forEach((p, i) => {
    if (!p.mesh) return;
    const show = !on || i === joint.a || (i === joint.b && $('jointGhost').checked);
    p.mesh.visible = show && (!p.hidden || (on && (i === joint.a || i === joint.b)));
    const ghost = on && i === joint.b;
    p.mesh.material.transparent = ghost; p.mesh.material.opacity = ghost ? 0.22 : 1; p.mesh.material.depthWrite = !ghost;
    p.mesh.renderOrder = ghost ? 5 : 0;
  });
  if (on) {
    // Counterpart in its place at the part (without explosion), also the working mesh for the wall check
    const B = state.parts[joint.b], A = state.parts[joint.a];
    for (const o of [B.mesh, B.pick]) if (o) { o.position.copy(A.mesh.position); o.quaternion.copy(A.mesh.quaternion); o.updateMatrixWorld(); }
  }
}
function jointFocus() {
  const A = state.parts[joint.a]; if (!A || !joint.cap) return;
  A.mesh.updateMatrixWorld();
  const c = A.mesh.localToWorld(new THREE.Vector3(...joint.cap.center)), n = new THREE.Vector3(...joint.cap.normal).applyQuaternion(A.mesh.quaternion);
  const size = Math.max(10, Math.sqrt(joint.cap.area) * 1.6);
  const d = size / Math.tan((camera.fov * Math.PI) / 360);
  const side = Math.abs(n.z) > 0.9 ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(0, 0, 1);
  camera.position.copy(c).addScaledVector(n, d).addScaledVector(side, d * 0.35);
  controls.target.copy(c); camera.near = d / 100; camera.far = d * 50; camera.updateProjectionMatrix(); controls.update();
}
// Select the part for connectors; b: counterpart (otherwise the largest cut face)
export const jprof = {};
export function jointEnter(idx = state.selected, b = null, keepPins = false) {
  let tp = performance.now();
  joint.seams = seamsOf(idx); jprof.seams = performance.now() - tp; tp = performance.now();
  joint.a = idx; joint.sel = -1; joint.drag = -1; joint.builtSel = null;
  const s = joint.seams.find((x) => x.b === b && x.k === (joint.k || 0)) || joint.seams.find((x) => x.b === b) || joint.seams[0];
  joint.b = s ? s.b : -1; joint.k = s ? s.k : 0; joint.cap = s ? s.cap : null;
  if (!keepPins) { joint.pins = []; joint.flip = false; joint.flipUser = false; joint.autoFlipped = false; joint.auto = true; joint.editLabel = null; if (joint.cap && !joint.done && !builtRecs(joint.a, joint.b).length) jointSuggest(); else if (joint.cap && !joint.done) joint.auto = false; }
  jprof.suggest = performance.now() - tp; tp = performance.now();
  jointShow(); renderJointPanel(); updatePlanePreview();
  jprof.render = performance.now() - tp;
  if (joint.cap && !keepPins) jointFocus();
  // build the ray grid of the part for the visibility test now, not on the first drag
  if (joint.cap) setTimeout(() => { const A = state.parts[joint.a]; const o = A && (A.pick || A.mesh); if (state.mode === 'joint' && o) objGrid(o); }, 400);
}
// After switching to another part or seam: replace a message about the previous seam (e.g. "3 magnet holes
// drilled"), so it is not read as being about this face
export function jointSeamStatus() {
  if (state.mode !== 'joint' || !joint.cap) return;
  const n = joint.seams.length;
  const v = { a: state.parts[joint.a].name, b: state.parts[joint.b].name, area: fmt(joint.cap.area / 100), n };
  status(n > 1 ? tl('{a}: Schnittfläche zu {b} ({area} cm²), eine von {n} Schnittflächen dieses Teils, die anderen links zur Auswahl.', v) : tl('{a}: Schnittfläche zu {b} ({area} cm²).', v), 'info');
}
export function jointSuggest() {
  const co = jointConn(); if (!co || !joint.cap) { joint.pins = []; return; }
  // Immediately: coarse ray check (fast, in the window). Then checked exactly in the worker (jointSuggestExact).
  const quick = J.suggestPins(joint.cap, co, (c) => !jointPinCheck({ p: c.p, axis: c.normal, amin: 0, amax: c.flat }, co), true);
  // The first time (no precomputed data for this face yet) the suggestion comes only from the worker
  if (quick) joint.pins = quick; else if (!getWorker()) joint.pins = J.suggestPins(joint.cap, co, (c) => !jointPinCheck({ p: c.p, axis: c.normal, amin: 0, amax: c.flat }, co));
  joint.auto = true;
  jointSuggestExact();
}
export function jointExit() {
  cancelCheckJobs(); // frees the trimmed parts held for the checks
  joint.a = joint.b = -1; joint.cap = null; joint.pins = []; joint.sel = -1; joint.done = '';
  state.parts.forEach((p) => { if (p.mesh) { p.mesh.visible = !p.hidden; p.mesh.material.transparent = false; p.mesh.material.opacity = 1; p.mesh.material.depthWrite = true; } });
  applyExplode();
}
export function renderJointPanel() {
  const A = state.parts[joint.a];
  connAutoUi();
  const list = $('jointSeams'); list.innerHTML = '';
  if (!A) { $('jointInfo').textContent = tl('Erst schneiden, dann ein Teil anklicken.'); }
  else if (!joint.seams.length) $('jointInfo').textContent = tl('{name} hat keine Schnittfläche zu einem anderen Teil. Erst schneiden, dann hier die Verbinder setzen.', { name: A.name });
  else {
    $('jointInfo').textContent = joint.done || (!joint.pins.length && builtRecs(joint.a, joint.b).length ? tl('An dieser Schnittfläche sind schon Verbinder eingebaut (orange Ringe, Liste unten). Ring anklicken und Entf nimmt einen heraus; in der Liste bearbeiten, entfernen oder reparieren. „Automatisch verteilen“ setzt zusätzliche.') : '')
      || (builtRecs(joint.a, joint.b).length ? tl('Verbinder ziehen zum Verschieben. Klick auf die grüne Fläche setzt einen neuen, Alt+Klick oder Entf entfernt einen. Eingebaute (orange Ringe): anklicken, dann Entf. Ansicht drehen: rechte Maustaste.') : tl('Verbinder ziehen zum Verschieben. Klick auf die grüne Fläche setzt einen neuen, Alt+Klick oder Entf entfernt einen. Ansicht drehen: rechte Maustaste.'));
    if (joint.seams.length > 1) for (const s of joint.seams) {
      const bt = document.createElement('button'); bt.type = 'button';
      const multi = joint.seams.filter((x) => x.b === s.b).length > 1;
      bt.textContent = (multi ? tl('Schnittfläche {k} zu {name}', { k: s.k + 1, name: state.parts[s.b].name }) : tl('Schnittfläche zu {name}', { name: state.parts[s.b].name })) + ` · ${fmt(s.cap.area / 100)} cm²`;
      bt.setAttribute('aria-pressed', String(s.b === joint.b && s.k === joint.k));
      bt.onclick = () => { if (s.b !== joint.b || s.k !== joint.k) { pushEdit(tl('Schnittfläche wählen')); joint.done = ''; joint.k = s.k; jointEnter(joint.a, s.b); jointSeamStatus(); } };
      list.appendChild(bt);
    }
  }
  $('jointInfo').classList.toggle('warn', !!A && !joint.seams.length);
  const has = !!joint.cap;
  renderBuilt(has);
  $('jointTools').hidden = !has; $('jointApply').hidden = !has; $('connBox').hidden = !(state.mode === 'joint' && has);
  const lab = has && $('jointNum').checked ? jointLabel() : null;
  $('jointNumInfo').textContent = !has || !$('jointNum').checked ? '' : lab && lab.text ? tl('Nummer {text} ({h} mm hoch, {d} mm tief) kommt an die freieste Stelle beider Flächen. Gleiche Nummer = gehört zusammen.', { text: lab.text, h: fmt(lab.size, 1), d: fmt(lab.depth, 1) }) : tl('Für eine Nummer ist auf dieser Fläche zu wenig Platz (mindestens 2,5 mm Schrifthöhe neben den Verbindern).');
  $('jointNumInfo').hidden = !$('jointNumInfo').textContent;
  if (!joint.slideBusy && (!joint.slide || joint.slide.cap !== joint.cap)) { $('jointSlideInfo').hidden = true; $('jointSlideTilt').hidden = true; joint.slide = null; }
  $('jointSlide').hidden = !has;
  $('jointApply').disabled = (!joint.pins.length && !(lab && lab.text)) || state.working;
  if (!joint.pins.some((p) => p.bad === 'außen' || p.bad === 'uneben')) joint.confirm = false;
  { const nb = !joint.pins.length && has ? builtRecs(joint.a, joint.b).length : 0;
    $('jointClear').textContent = nb ? tl('Eingebaute entfernen') : tl('Alle entfernen');
    $('jointClear').title = nb ? tl('Nimmt alle eingebauten Verbinder dieser Schnittfläche heraus („Rückgängig“ holt sie zurück)') : tl('Entfernt alle noch nicht übernommenen Verbinder');
    $('jointClear').disabled = state.working || (!joint.pins.length && !nb); }
  $('jointApply').textContent = joint.confirm ? tl('Trotzdem übernehmen') : !joint.pins.length && lab && lab.text ? tl('Nur Nummer einprägen') : tl('Verbinder übernehmen');
  $('jointApply').classList.toggle('danger', !!joint.confirm);
  const co = jointConn();
  $('jointSwap').hidden = !has || !co || !isSided(co.mode);
  { const w = co && co.mode === 'ball' ? tl('Kugel') : co && co.mode === 'swivel' ? tl('Drehzapfen') : co && co.mode === 'screw' ? tl('Schraubenkopf') : tl('Zapfen'); $('jointSwap').textContent = tl('{what} an {name} setzen', { what: w, name: joint.flip ? (A ? A.name : '') : (state.parts[joint.b] ? state.parts[joint.b].name : '') }); }
  const pin = joint.pins[joint.sel];
  $('jointPinBox').hidden = !pin;
  if (pin) {
    $('jointPinTitle').textContent = tl('Verbinder {i} von {n}', { i: joint.sel + 1, n: joint.pins.length });
    $('jointTilt').value = pin.tilt; $('jointDir').value = pin.tiltDir;
    $('jointTiltVal').textContent = `${pin.tilt}°`; $('jointDirVal').textContent = `${pin.tiltDir}°`;
    $('jointDir').disabled = !pin.tilt;
    // rectangular pins: turn around the axis (0° = along the long direction of the cut face)
    const sq = !!co && co.mode === 'square';
    $('jointRotRow').hidden = !sq;
    if (sq) { $('jointRot').value = pin.rot || 0; $('jointRotVal').textContent = `${pin.rot || 0}°`; }
    $('jointStraight').textContent = sq ? tl('Gerade setzen') : tl('Senkrecht');
    $('jointStraight').title = sq ? tl('Senkrecht zur Schnittfläche und längs zur Fläche ausrichten (Kippen und Drehung auf 0°)') : tl('Senkrecht zur Schnittfläche ausrichten');
  }
}
// Frustum of a rectangular pin: base half sizes (x0, y0) at z = 0, top (x1, y1) at z = h
function rectPinGeometry(x0, y0, x1, y1, h) {
  const v = [[-x0, -y0, 0], [x0, -y0, 0], [x0, y0, 0], [-x0, y0, 0], [-x1, -y1, h], [x1, -y1, h], [x1, y1, h], [-x1, y1, h]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const pos = new Float32Array(f.length * 9);
  f.forEach((t, i) => t.forEach((j, k) => pos.set(v[j], i * 9 + k * 3)));
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.computeVertexNormals();
  return g;
}
let jointRaf = 0;
export function jointRedraw() { if (!jointRaf) jointRaf = requestAnimationFrame(() => { jointRaf = 0; updatePlanePreview(); }); }
export function renderJointPreview() {
  const A = state.parts[joint.a]; if (!A || !joint.cap) { $('jointStat').textContent = ''; return; }
  if (!joint.pins.length && joint.done) $('jointStat').textContent = '';
  // Everything is drawn in a group that follows the part (offset of the exploded or plate view and the turn of a part
  // laid flat on the plate), so the face and the connectors stay on the part in every view.
  const jg = new THREE.Group(); A.mesh.updateMatrixWorld(); jg.position.copy(A.mesh.position); jg.quaternion.copy(A.mesh.quaternion); previewGroup.add(jg);
  const off = new THREE.Vector3(), co = jointConn();
  // Cut face
  const t = joint.cap.tris, pos = new Float32Array(t.length * 9);
  t.forEach((q, i) => { pos.set(q.A, i * 9); pos.set(q.B, i * 9 + 3); pos.set(q.C, i * 9 + 6); });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const cm = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x2ee59d, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  cm.position.copy(off); cm.renderOrder = 8; cm.userData.jointCap = true; jg.add(cm);
  // Built-in connectors of this face: an orange ring around each, to click on (red: selected)
  for (const rec of builtRecs(joint.a, joint.b)) rec.pins.forEach((pin, k) => {
    const sel = joint.builtSel && joint.builtSel.rec === rec && joint.builtSel.pin === k;
    const r = builtRadius(rec), ax = new THREE.Vector3(...J.pinAxis(pin));
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, Math.max(0.25, r * (sel ? 0.16 : 0.09)), 8, 48), new THREE.MeshBasicMaterial({ color: sel ? 0xff3d3d : 0xffa63d, depthTest: false, transparent: true, opacity: 0.95 }));
    ring.quaternion.copy(q); ring.position.set(...pin.p).add(off); ring.renderOrder = 14; ring.userData.builtRec = rec; ring.userData.builtPin = k; jg.add(ring);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(r * 1.1, 32), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    disc.quaternion.copy(q); disc.position.copy(ring.position); disc.userData.builtRec = rec; disc.userData.builtPin = k; jg.add(disc);
  });
  if (joint.slide && joint.slide.cap === joint.cap && joint.slide.hit) {
    const a = joint.slide.hit, g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(a.pos, 3)); g2.setIndex(new THREE.BufferAttribute(a.tri, 1));
    const hm = new THREE.Mesh(g2, new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
    hm.position.copy(off); hm.renderOrder = 15; jg.add(hm);
  }
  if (!co) return;
  let nb = 0, nu = 0, no = 0, pending = 0;
  const rh = jointRh(co), full = jointPinsFull(co);
  const sp = co.mode === 'screw' && joint.drag < 0 ? screwProbes(co) : null, own = sp ? sp.map((x) => (joint.flip ? x.b : x.a)) : null;
  joint.pins.forEach((pin, i) => {
    const jp = full[i];
    const ex = joint.drag === i ? null : jointExactGet(jp, co);
    let why = co.mode === 'magnet' && jp.amax - jp.amin > 0.8 ? 'uneben' : '';
    if (!why && ex) why = ex.out > 0 ? 'außen' : ex.wall > 0 ? 'wand' : '';
    if (!why && own && own[i].side > 0) why = 'außen';
    if (!ex && joint.drag !== i) pending++;
    pin.bad = why; if (why === 'wand') nb++; if (why === 'uneben') nu++; if (why === 'außen') no++;
    if (ex && ex.shapes) for (const a of ex.shapes) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a.pos, 3)); g.setIndex(new THREE.BufferAttribute(a.tri, 1)); g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
      m.position.copy(off); m.renderOrder = 15; jg.add(m);
    }
    const ax = new THREE.Vector3(...jp.axis), P = new THREE.Vector3(...jp.p).add(off);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), ax);
    const col = why ? 0xff4d4d : 0xffffff;
    const cyl = (r, h, center, opts) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 32), new THREE.MeshStandardMaterial({ color: col, emissive: why ? 0x550000 : 0x333333, roughness: 0.5, ...opts }));
      m.quaternion.copy(q); m.position.copy(P).addScaledVector(ax, center); m.userData.pinIdx = i; jg.add(m); return m;
    };
    if (co.mode === 'magnet') {
      const d = co.length + co.tol * 2, lo = Math.min(0, jp.amin) - d, hi = Math.max(0, jp.amax) + d;
      // Magnet in the counterpart: sits visibly on the face, at real size
      cyl(co.radius, co.length, hi - co.length / 2 - 0.02, {});
      // Magnet in this part: below the face, translucent
      const m = cyl(co.radius, co.length, lo + co.length / 2 + 0.02, { transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }); m.renderOrder = 12;
    } else if (co.mode === 'dowel') {
      cyl(co.radius, co.length, 0, {});
    } else if (co.mode === 'ball') {
      // Neck and ball at real size
      const s = joint.flip ? -1 : 1, c = Math.max(co.length, co.radius * 1.2);
      cyl(co.radius * 0.55, c, s * c / 2, {});
      const sp = new THREE.Mesh(new THREE.SphereGeometry(co.radius, 32, 16), new THREE.MeshStandardMaterial({ color: col, emissive: why ? 0x550000 : 0x333333, roughness: 0.5 }));
      sp.position.copy(P).addScaledVector(ax, s * c); sp.userData.pinIdx = i; jg.add(sp);
    } else if (co.mode === 'swivel') {
      const s = joint.flip ? -1 : 1;
      cyl(co.radius, co.length, s * co.length / 2, {});
    } else if (co.mode === 'screw') {
      // Screw at real size: head below the clamp length in this part, nut or insert in the counterpart
      const s = joint.flip ? 1 : -1, D = C.screwDims(co);
      cyl(D.d / 2, D.len, s * (D.clamp - D.len / 2), {});
      cyl(D.s.head / 2, D.s.headH, s * (D.clamp + D.s.headH / 2), {});
      if (D.kind === 'insert') { const m = cyl(D.rIns, D.s.insL, -s * D.s.insL / 2, { transparent: true, opacity: 0.6 }); m.material.color.set(why ? 0xff4d4d : 0xe0b050); }
      else { const m = new THREE.Mesh(new THREE.CylinderGeometry(D.s.nutF / 2 / Math.cos(Math.PI / 6), D.s.nutF / 2 / Math.cos(Math.PI / 6), D.s.nutH, 6), new THREE.MeshStandardMaterial({ color: why ? 0xff4d4d : 0xb8c4d0, roughness: 0.4, metalness: 0.3 })); m.quaternion.copy(q); m.position.copy(P).addScaledVector(ax, -s * (D.n0 + D.nutT / 2)); m.userData.pinIdx = i; jg.add(m); }
    } else if (co.mode === 'square') {
      // rectangular pin at real size, side walls leaning inwards
      const s = joint.flip ? -1 : 1, h = co.length / 2, k = C.rectSlope(co), F = C.rectFrame(jp.axis, jp.dir);
      const g = rectPinGeometry(co.hx, co.hy, co.hx - k * h, co.hy - k * h, h);
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: col, emissive: why ? 0x550000 : 0x333333, roughness: 0.5 }));
      const fu = new THREE.Vector3(...F.u), fv = new THREE.Vector3(...F.v).multiplyScalar(s), fw = ax.clone().multiplyScalar(s);
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(fu, fv, fw)); m.position.copy(P); m.userData.pinIdx = i; jg.add(m);
    } else {
      const s = joint.flip ? -1 : 1, half = co.length / 2;
      cyl(co.radius, half, s * half / 2, {});
    }
    // Ring: hole (inner) and minimum wall (outer), the selected connector in orange
    const sel = i === joint.sel;
    if (co.mode === 'square') {
      // outline of the pocket (inner) and of the minimum wall (outer)
      const F = C.rectFrame(jp.axis, jp.dir), rot = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...F.u), new THREE.Vector3(...F.v), ax));
      for (const [e, o] of [[co.tol, 0.95], [co.tol + co.wall, sel ? 0.95 : 0.4]]) {
        const w = sel ? 0.18 : 0.1, sh = new THREE.Shape(), hl = new THREE.Path(), X = co.hx + e, Y = co.hy + e;
        sh.moveTo(-X, -Y); sh.lineTo(X, -Y); sh.lineTo(X, Y); sh.lineTo(-X, Y); sh.closePath();
        hl.moveTo(-X + w, -Y + w); hl.lineTo(-X + w, Y - w); hl.lineTo(X - w, Y - w); hl.lineTo(X - w, -Y + w); hl.closePath(); sh.holes.push(hl);
        const ring = new THREE.Mesh(new THREE.ShapeGeometry(sh), new THREE.MeshBasicMaterial({ color: sel ? 0xff9f1c : why ? 0xff4d4d : 0xffffff, transparent: true, opacity: o, side: THREE.DoubleSide, depthTest: false }));
        ring.quaternion.copy(rot); ring.position.copy(P).addScaledVector(ax, Math.max(0, jp.amax) + 0.05); ring.renderOrder = 14; jg.add(ring);
      }
    } else for (const [r, o] of [[rh, 0.95], [rh + co.wall, sel ? 0.95 : 0.4]]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r - (sel ? 0.18 : 0.1), r, 48), new THREE.MeshBasicMaterial({ color: sel ? 0xff9f1c : why ? 0xff4d4d : 0xffffff, transparent: true, opacity: o, side: THREE.DoubleSide, depthTest: false }));
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax); ring.position.copy(P).addScaledVector(ax, Math.max(0, jp.amax) + 0.05); ring.renderOrder = 14; jg.add(ring);
    }
    // invisible grab surface
    const grab = new THREE.Mesh(new THREE.CircleGeometry(rh + co.wall, 24), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    grab.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax); grab.position.copy(P).addScaledVector(ax, Math.max(0, jp.amax) + 0.1); grab.userData.pinIdx = i; jg.add(grab);
  });
  const name = connParams[co.mode].name, k = joint.pins.length;
  const area = fmt(joint.cap.area / 100);
  let txt = co.mode === 'square' ? tl('{k} {name} auf {area} cm² Schnittfläche. Tasche {w} × {h} mm', { k, name, area, w: fmt(2 * (co.hx + co.tol), 2), h: fmt(2 * (co.hy + co.tol), 2) }) : tl('{k} {name} auf {area} cm² Schnittfläche. Loch Ø {d} mm', { k, name, area, d: fmt(rh * 2, 2) });
  if (co.mode === 'magnet') txt += ', ' + tl('{d} mm tief je Teil', { d: fmt(co.length + co.tol * 2, 1) });
  if (co.mode === 'screw') { const D = C.screwDims(co); txt = tl('{k} {name} M{d} × {len} auf {area} cm² Schnittfläche', { k, name, d: D.d, len: D.len, area }) + ', ' + (D.kind === 'insert' || (own && own.every((q) => q.fallback)) ? tl('Gewindeeinsatz Ø {d} mm', { d: fmt(D.s.insD, 1) }) : own && own.some((q) => q.fallback) ? tl('Mutter mit Einschub von der Seite bzw. Gewindeeinsatz') : tl('Mutter mit Einschub von der Seite')); }
  txt += '.';
  if (no) txt += ' ' + tln(no, '1 ragt aus dem Modell heraus, das gäbe ein Loch in der Außenwand (rot, Durchbruch rot ausgefüllt).', '{n} ragen aus dem Modell heraus, das gäbe ein Loch in der Außenwand (rot, Durchbruch rot ausgefüllt).');
  if (nb) txt += ' ' + tl('{n} mit weniger als {w} mm Wand (rot).', { n: nb, w: fmt(co.wall, 1) });
  if (pending) { jointExactSchedule(); txt += ' ' + tl('Prüfe Wandstärke und Durchbrüche …'); }
  if (co.mode === 'screw' && k && joint.drag < 0) txt += screwPreviewText(co, own, sp, pending);
  if (nu) txt += ' ' + tl('{n} auf unebener Stelle, Magnete brauchen eine ebene Fläche (rot).', { n: nu });
  // If magnets are too tall, tell the user how tall they may be at most here
  if (co.mode === 'magnet' && !k && !pending && joint.cap) txt += magnetNoneReason(co, rh);
  if (co.mode === 'square' && !k && !pending && joint.cap) txt += ' ' + tl('Hier ist kein Platz für {w} × {h} mm mit {wall} mm Wand rundherum. Länge oder Breite kleiner einstellen oder selbst auf die grüne Fläche klicken.', { w: fmt(2 * co.hx, 1), h: fmt(2 * co.hy, 1), wall: fmt(co.wall, 1) });
  if (co.mode === 'magnet' && (no || nb)) { const h = jointMagnetMaxH(co, full); txt += ' ' + (h >= 1 ? tl('An diesen Stellen passen Magnete bis etwa {h} mm Höhe.', { h: fmt(h, 1) }) : tl('Hier ist für Magnete kaum Tiefe, besser eine andere Stelle oder Zapfen wählen.')); }
  // While the automatic placement is still running, say so instead of "0 …"
  if (!k && jointSearching()) txt = tl('{name}: suche passende Stellen …', { name });
  $('jointStat').textContent = k || !joint.done ? txt : ''; $('jointStat').classList.toggle('warn', !!(nb || nu || no));
}
function jointSearching() {
  const cap = joint.cap;
  return !!(cap && joint.auto && !joint.done && (jointSugBusy || (!(cap.crop && cap.crop.ready) && !(cap.crop && cap.crop.failed))));
}
// No magnet on the face: name the actual reason, measured at the most open spot of the face with its local
// surface direction (curvature, depth, width). While the automatic placement is still running, say so instead.
function magnetNoneReason(co, rh) {
  const cap = joint.cap;
  if (jointSearching()) return ' ' + tl('Suche Stellen für die Magnete …');
  const sp = cap._free || (cap._free = J.capFreeSpot(cap));
  if (!sp.p || sp.d < co.radius + co.tol + co.wall) return ' ' + tl('Die Fläche ist für Magnete mit diesem Durchmesser zu schmal.');
  const fr = J.localFrame(cap, sp.p, rh);
  if (fr.amax - fr.amin > 0.8) return ' ' + tl('Die Fläche ist zu gewölbt: Auf {w} mm Breite weicht sie um {d} mm von einer Ebene ab, ein Magnet läge nicht plan auf. Kleinere Magnete, Dübel oder Zapfen wählen.', { w: fmt(rh * 2, 0), d: fmt(fr.amax - fr.amin, 1) });
  const h = jointMagnetMaxH(co, [{ p: sp.p, axis: fr.normal, amin: fr.amin, amax: fr.amax }]);
  if (h < 1) return ' ' + tl('Hier ist für Magnete kaum Tiefe.');
  if (h < co.length) return ' ' + tl('Mit {l} mm Magnethöhe passt hier keiner, bis etwa {h} mm ginge es.', { l: fmt(co.length, 1), h: fmt(h, 1) });
  return ' ' + tl('Automatisch fand sich keine Stelle, an der alle Prüfungen passen. Mit einem Klick auf die grüne Fläche lässt sich ein Magnet von Hand setzen; rot heißt, er passt dort nicht.');
}
// Largest magnet height that still leaves the minimum wall on both sides at all placed spots (on the working
// mesh, in 0.25 mm steps along the axis, hole rim plus wall at 8 points)
const magnetHCache = new Map();
function jointMagnetMaxH(co, full) {
  const key = JSON.stringify([joint.a, joint.b, full.map((q) => [q.p.map((x) => x.toFixed(2)), q.axis.map((x) => x.toFixed(3))]), co.radius, co.tol, co.wall]);
  if (magnetHCache.has(key)) return magnetHCache.get(key);
  const A = state.parts[joint.a], B = state.parts[joint.b];
  let best = Infinity;
  for (const jp of full) {
    const ax = jp.axis, { u, v } = J.capBasis(ax), r = co.radius + co.tol + co.wall;
    const at = (s, a, b) => jp.p.map((x, k) => x + ax[k] * s + (u[k] * a + v[k] * b) * r);
    for (const [P, sg, base] of [[A, -1, Math.min(0, jp.amin)], [B, 1, Math.max(0, jp.amax)]]) {
      let d = 0;
      // check only from 0.8 mm depth: right at the cut face the working-mesh parts only roughly meet
      for (let s = 0.8; s <= 40; s += 0.25) {
        const z = base + sg * s;
        const ok = pointInside(P, at(z, 0, 0)) && [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]].every(([a, b]) => pointInside(P, at(z, a, b)));
        if (!ok) break; d = s;
      }
      best = Math.min(best, d - co.wall - 2 * co.tol);
    }
  }
  const h = Math.floor(Math.max(0, best) * 2) / 2;
  if (magnetHCache.size > 200) magnetHCache.clear();
  magnetHCache.set(key, h);
  return h;
}
const jointRay = new THREE.Raycaster();
function jointHit(e, filter) {
  const r = renderer.domElement.getBoundingClientRect();
  jointRay.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const objs = []; previewGroup.updateMatrixWorld(true); previewGroup.traverse((o) => { if (o !== previewGroup && filter(o)) objs.push(o); });
  return jointRay.intersectObjects(objs, false)[0];
}
function jointNormalAt(p, skip = -1) {
  const co = jointConn();
  // pins/dowels always parallel to the others (otherwise the part cannot be pushed on)
  const others = joint.pins.filter((q, i) => i !== skip);
  if (co && (co.mode === 'peg' || co.mode === 'square' || co.mode === 'dowel') && others.length) return J.commonAxis(others);
  return J.localFrame(joint.cap, p, co ? jointRh(co) : 2).normal;
}
export function jointDown(e) {
  if (e.button !== 0 || spaceDown || !joint.cap) return false;
  const h = jointHit(e, (o) => o.userData.pinIdx !== undefined);
  if (!h) return false;
  const i = h.object.userData.pinIdx;
  if (e.altKey) { pushEdit(tl('Verbinder entfernen')); joint.pins.splice(i, 1); joint.sel = -1; joint.auto = false; renderJointPanel(); jointRedraw(); return true; }
  joint.sel = i; joint.drag = i; joint.moved = false; joint.dragSnap = snapEdit(tl('Verbinder verschieben'));
  controls.enabled = false; renderJointPanel(); jointRedraw();
  return true;
}
// Hit on the cut face only where it is actually visible. The face lies partly hidden behind the part itself (a seat
// inside a collar, a face seen at a slant); a ray through the part would otherwise place the connector behind its
// surface, where it can no longer be seen or grabbed. The part is tested on its working mesh, so its own cut face
// may lie slightly in front of the exact face: a small tolerance keeps those hits.
function jointCapHit(e) {
  const h = jointHit(e, (o) => o.userData.jointCap); if (!h) return null;
  const A = state.parts[joint.a], obj = A && (A.pick || A.mesh); if (!obj) return h;
  obj.updateMatrixWorld();
  const r = jointRay.ray.clone().applyMatrix4(obj.matrixWorld.clone().invert());
  const hp = rayGridHit(objGrid(obj), r.origin.toArray(), r.direction.toArray(), h.distance);
  if (!hp) return h;
  if (!A._jointTol || A._jointTol.m !== A.m) { const b = C.bbox(A.m); A._jointTol = { m: A.m, d: Math.max(0.3, Math.hypot(...b.size) * 0.004) }; }
  return hp.t < h.distance - A._jointTol.d ? null : h;
}
// World point -> coordinates of the part (connector positions are stored without the view offset and turn)
function jointLocal(pt) { const o = state.parts[joint.a].mesh; o.updateMatrixWorld(); return o.worldToLocal(pt.clone()).toArray(); }
export function jointMove(e) {
  // over a hidden part of the face the connector stays at its last visible spot, as it does beyond the face edge
  const h = jointCapHit(e); if (!h) return;
  const p = jointLocal(h.point);
  const pin = joint.pins[joint.drag]; pin.p = p; pin.normal = jointNormalAt(p, joint.drag); joint.moved = true;
  jointRedraw();
}
export function jointUp() {
  controls.enabled = true;
  if (joint.moved && joint.dragSnap) { state.history.push(joint.dragSnap); state.redo = []; trimHistory(); updateUndoButtons(); joint.auto = false; }
  joint.drag = -1; joint.dragSnap = null; joint.confirm = false; renderJointPanel(); jointRedraw();
}
// Take out every built-in group of the current face, one after the other
async function jointRemoveAllBuilt(recs) {
  if (state.working || builtBusy) return;
  for (const rec of recs) { if (!builtRecs(joint.a, joint.b).includes(rec)) continue; await jointBuiltAction(rec, 'remove'); }
}
// Del in the connector tool: a selected built-in connector is taken out. Returns true when handled.
export function jointDeleteBuilt() {
  const bs = joint.builtSel; if (!bs || state.working || builtBusy) return false;
  if (!builtRecs(joint.a, joint.b).includes(bs.rec)) { joint.builtSel = null; return false; }
  jointBuiltAction(bs.rec, 'removeOne', bs.pin);
  return true;
}
// Radius of the ring that marks a built-in connector (from its settings; with automatic size a typical value)
function builtRadius(rec) { const q = rec.params || {}; return Math.max(1.5, (rec.mode === 'square' ? Math.hypot(q.dia || 10, q.wid || 6) : q.dia || 6) / 2 + 0.6); }
// A click on the ring of a built-in connector selects it (Del then takes it out); it never adds a new one there
function builtHit(e) {
  const h = jointHit(e, (o) => o.userData.builtRec !== undefined);
  return h ? { rec: h.object.userData.builtRec, pin: h.object.userData.builtPin } : null;
}
export function jointClick(e) {
  if (!joint.cap) { const hit = hitAt(e); if (hit) { selectPart(hit.object.userData.index); } return; }
  const bh = builtHit(e);
  if (bh) {
    joint.builtSel = bh; joint.sel = -1;
    const n = bh.rec.pins.length;
    status(n > 1 ? tl('{name} (eingebaut) ausgewählt. Entf nimmt ihn heraus, die anderen {k} bleiben. „Bearbeiten“ in der Liste links lädt alle zusammen zum Verschieben und Ändern.', { name: recName1(bh.rec), k: n - 1 }) : tl('{name} (eingebaut) ausgewählt. Entf nimmt ihn heraus. „Bearbeiten“ in der Liste links lädt ihn zum Verschieben und Ändern.', { name: recName1(bh.rec) }), 'info');
    renderJointPanel(); jointRedraw(); return;
  }
  if (joint.builtSel) { joint.builtSel = null; renderJointPanel(); jointRedraw(); }
  const h = jointCapHit(e);
  if (!h) { if (joint.sel >= 0) { joint.sel = -1; renderJointPanel(); jointRedraw(); } return; }
  const p = jointLocal(h.point);
  pushEdit(tl('Verbinder hinzufügen'));
  joint.pins.push({ p, normal: jointNormalAt(p), tilt: 0, tiltDir: 0, rot: 0 }); joint.sel = joint.pins.length - 1; joint.auto = false;
  renderJointPanel(); jointRedraw();
}
export function jointSnapshot() { return { a: joint.a, b: joint.b, k: joint.k, pins: JSON.parse(JSON.stringify(joint.pins)), sel: joint.sel, flip: joint.flip, auto: joint.auto, done: joint.done, editLabel: joint.editLabel || null }; }
export function jointRestore(s) {
  if (!s || s.a < 0 || !state.parts[s.a]) { if (state.mode === 'joint') jointEnter(state.selected); return; }
  joint.done = s.done || ''; joint.k = s.k || 0;
  jointEnter(s.a, s.b, true);
  joint.pins = JSON.parse(JSON.stringify(s.pins)); joint.sel = s.sel; joint.flip = s.flip; joint.auto = s.auto; joint.editLabel = s.editLabel || null;
  renderJointPanel(); updatePlanePreview();
}
// Seam numbering: engrave the same number into both sides of a seam, so after printing you can see which parts
// belong together. Position: farthest from the edge and from the connectors. Text height 2.5-8 mm depending on
// space, 0.6 mm deep (readable when printed lying flat, does not affect the fit).
function jointLabel() {
  const cap = joint.cap; if (!cap) return null;
  const co = jointConn(), text = joint.editLabel || String(seamNo + 1);
  const avoid = co ? joint.pins.map((q) => ({ p: q.p, r: co.radius + co.tol + co.wall + (co.mode === 'ball' || co.mode === 'swivel' ? 2 : 0.5) })) : [];
  const key = text + '|' + JSON.stringify(avoid.map((a) => [a.p.map((x) => x.toFixed(1)), a.r.toFixed(2)]));
  if (cap._lab && cap._lab.key === key) return cap._lab.v;
  const sp = J.capFreeSpot(cap, avoid);
  // text width = 0.7 x height per digit: the text's bounding circle must fit into the free distance
  const k = 0.5 * Math.hypot(0.7 * text.length, 1);
  const size = Math.min(8, Math.floor(((sp.d - 0.8) / k) * 2) / 2);
  let v = null;
  if (sp.p && size >= 2.5) {
    const fr = J.localFrame(cap, sp.p, size * k, cap.normal);
    let n = fr.normal; if (n[0] * cap.normal[0] + n[1] * cap.normal[1] + n[2] * cap.normal[2] < 0) n = n.map((x) => -x);
    v = { text, size, depth: 0.6, p: sp.p, n };
  }
  cap._lab = { key, v };
  return v;
}

// Tilt every connector onto direction t (axis from A to B)
function tiltPinsTo(t) {
  for (const pin of joint.pins) {
    const { u, v, n } = J.capBasis(pin.normal);
    const c = Math.max(-1, Math.min(1, t[0] * n[0] + t[1] * n[1] + t[2] * n[2]));
    pin.tilt = Math.round(Math.acos(c) * 180 / Math.PI);
    const d = Math.atan2(t[0] * v[0] + t[1] * v[1] + t[2] * v[2], t[0] * u[0] + t[1] * u[1] + t[2] * u[2]) * 180 / Math.PI;
    pin.tiltDir = Math.round((d + 360) % 360);
  }
}

// ---- Built-in connectors: edit, remove, repair ----
// Every apply keeps a record: the settings, the pins, the zone the connectors changed, and both parts as they
// were inside that zone. Removing puts that material back (worker job jointRemove), so the connectors can be
// changed and built in again. A part lists the records it carries in p.jrecs; an entry is valid while the part
// still has the mesh it was built into (undo, colouring and copies keep it, any later change of the geometry
// ends it).
export function jrecsOf(p) { return p && p.jrecs ? p.jrecs.filter((e) => e.m === p.m) : []; }
export function builtRecs(ia, ib) {
  const A = state.parts[ia], B = state.parts[ib]; if (!A || !B) return [];
  const eb = jrecsOf(B);
  return jrecsOf(A).filter((e) => eb.some((f) => f.rec === e.rec)).map((e) => e.rec);
}
function arrBox(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max };
}
const boxHit = (a, b) => !!a && !!b && [0, 1, 2].every((k) => a.min[k] <= b.max[k] && b.min[k] <= a.max[k]);
// Hand the records of the old part on to the new one; records whose zone touches the zone just changed (box)
// can no longer be restored exactly and are dropped
function carryRecs(old, nu, box) { nu.jrecs = jrecsOf(old).filter((e) => !boxHit(recZoneBox(e.rec), box)).map((e) => ({ rec: e.rec, role: e.role, m: nu.m })); }
// Box of everything a record changes: the zone and the parts as they were (which reach a little beyond it)
function recZoneBox(rec) {
  let b = rec.box;
  for (const x of [rec.before.A.hi, rec.before.B.hi]) if (x && x.pos.length) { const c = arrBox(x.pos); b = { min: b.min.map((v, k) => Math.min(v, c.min[k])), max: b.max.map((v, k) => Math.max(v, c.max[k])) }; }
  return b;
}
function recPart(rec, role) { return state.parts.findIndex((p) => jrecsOf(p).some((e) => e.rec === rec && e.role === role)); }
function recName(rec) { const p = connParams[rec.mode]; return p ? p.name : tl('Verbinder'); }
const SINGULAR = { dowel: tl('Dübel'), peg: tl('Zapfen'), square: tl('Vierkant-Zapfen'), magnet: tl('Magnet'), ball: tl('Kugelgelenk'), swivel: tl('Drehzapfen'), screw: tl('Schraube') };
function recName1(rec) { return SINGULAR[rec.mode] || tl('Verbinder'); }
// Take the connectors of a record out of both parts. Pushes one undo step. Returns the part indices.
async function jointRemoveRec(rec, label) {
  const ia = recPart(rec, 'A'), ib = recPart(rec, 'B');
  if (ia < 0 || ib < 0) throw new Error(tl('Diese Verbinder lassen sich nicht mehr herausnehmen: ein Teil wurde inzwischen verändert.'));
  if (!getWorker()) throw new Error(tl('Verbinder herausnehmen braucht die Hintergrund-Berechnung, die hier nicht verfügbar ist.'));
  cancelSideJobs(); cancelCheckJobs();
  const A = state.parts[ia], B = state.parts[ib];
  const r = await workerCall({ job: 'jointRemove', zone: rec.zone, beforeA: rec.before.A, beforeB: rec.before.B, a: exportArrays(A), b: exportArrays(B), la: A.hi ? meshArrays(A.m) : null, lb: B.hi ? meshArrays(B.m) : null, paintA: A.paint || null, paintB: B.paint || null, dispA: !!A.hi, dispB: !!B.hi });
  const snap = snapCut(label); snap.edit.joint = jointSnapshot();
  state.history.push(snap); state.redo = []; trimHistory();
  const nz = (x) => (x && x.some((v) => v) ? x : null);
  const mk = (P, x, lo, paint, disp) => ({ m: fromArrays(P.hi ? lo : x), hi: P.hi ? { mesh: x, man: null } : null, name: P.name, color: P.color, mesh: null, conn: P.conn, paint: nz(paint), _disp: disp });
  state.parts[ia] = mk(A, r.a, r.la, r.paintA, r.dispA); state.parts[ib] = mk(B, r.b, r.lb, r.paintB, r.dispB);
  carryRecs(A, state.parts[ia], recZoneBox(rec)); carryRecs(B, state.parts[ib], recZoneBox(rec));
  carrySeams([[A, state.parts[ia]], [B, state.parts[ib]]]);
  if (rec.dowel) state.dowels = state.dowels.filter((d) => d !== rec.dowel);
  for (const x of [state.parts[ia], state.parts[ib]]) { buildPartMesh(x); await new Promise((res) => setTimeout(res, 0)); }
  rebuildMeshes(); refreshAll();
  { const pr = ensureSeams([ia, ib]); if (pr) await pr; }
  return { ia, ib };
}
// Load a record's settings and connectors into the tool, as before applying them
function jointLoadRec(rec, ia, ib) {
  const ua = rec.uiA === 'A' ? ia : ib, ub = rec.uiA === 'A' ? ib : ia;
  const near = seamsOf(ua).filter((s) => s.b === ub).sort((x, y) => Math.hypot(...x.cap.center.map((v, k) => v - rec.capCenter[k])) - Math.hypot(...y.cap.center.map((v, k) => v - rec.capCenter[k])))[0];
  joint.k = near ? near.k : 0; joint.done = '';
  jointEnter(ua, ub, true);
  saveConnFields();
  $('connMode').value = rec.mode;
  assignConnParams(rec.mode, JSON.parse(JSON.stringify(rec.params)));
  $('connKey').checked = !!rec.ui.key; $('connAutoSize').checked = !!rec.ui.autoSize; $('connWall').value = rec.ui.wall;
  showConnFields(rec.mode); updateConnBox(); setConnState(connSnapshot());
  joint.pins = JSON.parse(JSON.stringify(rec.pins)); joint.flip = rec.flip; joint.flipUser = true; joint.autoFlipped = false; joint.auto = false; joint.sel = -1; joint.confirm = false;
  joint.editLabel = rec.label; $('jointNum').checked = !!rec.label;
  renderJointPanel(); updatePlanePreview();
}
let builtBusy = false;
async function jointBuiltAction(rec, what, pinIdx = 0) {
  if (state.working || builtBusy) return;
  builtBusy = true;
  try {
    if (what === 'repair') {
      // First check with the connectors in place; only when the part jams are they rebuilt
      const s1 = await jointSlideRun(false);
      if (!s1) return;
      if (s1.free || s1.snap) { status(s1.free ? tl('Nichts zu reparieren: das Teil lässt sich mit diesen Verbindern gerade aufstecken.') : tl('Nichts zu reparieren: Kugelgelenk bzw. Drehzapfen schnappen absichtlich ein.'), 'ok'); return; }
    }
    const t0 = performance.now();
    state.working = true; document.body.classList.add('is-busy', 'working'); renderJointPanel();
    status(what === 'remove' || what === 'removeOne' ? tl('Nehme die Verbinder heraus …') : tl('Nehme die Verbinder zum Ändern heraus …'), 'busy');
    let ia, ib;
    try { ({ ia, ib } = await jointRemoveRec(rec, what === 'remove' || what === 'removeOne' ? tl('Verbinder herausnehmen') : what === 'repair' ? tl('Verbinder reparieren') : tl('Verbinder bearbeiten'))); }
    finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); }
    const sec = fmt((performance.now() - t0) / 1000, 1);
    joint.builtSel = null;
    if (what === 'removeOne' && rec.pins.length > 1) {
      // take out one connector of a group: the group comes out, the others go back in (one undo step)
      jointLoadRec(rec, ia, ib);
      joint.pins.splice(Math.min(pinIdx, joint.pins.length - 1), 1); joint.sel = -1;
      const hist = state.history.length;
      const ok = await jointApplyRun();
      if (ok && state.history.length > hist) { state.history.pop(); updateUndoButtons(); }
      if (ok) status(tl('{name} herausgenommen, die anderen {k} sind wieder eingebaut ({s} s). „Rückgängig“ holt ihn zurück.', { name: recName1(rec), k: rec.pins.length - 1, s: fmt((performance.now() - t0) / 1000, 1) }), 'ok');
      return;
    }
    if (what === 'remove' || what === 'removeOne') {
      joint.done = ''; jointEnter(joint.a, joint.b, true); joint.pins = []; joint.sel = -1; joint.editLabel = null; renderJointPanel(); updatePlanePreview();
      const what = (rec.count ? `${rec.count} ${recName(rec)}` : tl('Verbinder')) + (rec.label ? ' ' + tl('und Nummer {label}', { label: rec.label }) : '');
      status(tl('{what} herausgenommen, die Schnittflächen sind wieder wie vorher ({s} s). „Rückgängig“ holt sie zurück.', { what, s: sec }), 'ok');
      return;
    }
    jointLoadRec(rec, ia, ib);
    if (what === 'edit') {
      status(tl('Verbinder zum Ändern geladen ({s} s): verschieben, kippen, drehen, Maße ändern, dann „Verbinder übernehmen“.', { s: sec }) + (rec.label ? ' ' + tl('Die Nummer {label} bleibt.', { label: rec.label }) : ''), 'info');
      return;
    }
    // Repair: check again on the clean parts along the connectors; tilt them onto the free direction and rebuild
    const s2 = await jointSlideRun(false);
    if (!s2) return;
    if (!s2.free && !s2.tiltTo) { status(tl('Automatisch reparieren geht hier nicht: auch schräg bis 30° lässt sich das Teil nicht aufstecken. Die Verbinder sind zum Bearbeiten geladen; sonst die Trennlinie anders legen.'), 'warn'); return; }
    let msg = tl('Die Verbinder standen schon richtig, neu eingebaut.');
    if (s2.tiltTo) { tiltPinsTo(s2.tiltTo); msg = tl('Verbinder um {a}° auf die freie Steckrichtung gekippt und neu eingebaut.', { a: s2.tiltDeg }); }
    renderJointPanel(); jointRedraw();
    const ok = await jointApplyRun();
    if (ok) {
      const s3 = await jointSlideRun(false);
      status(`${msg} ${s3 && s3.free ? tl('Steckprüfung: passt jetzt gerade.') : tl('Achtung: die Steckprüfung meldet weiterhin ein Hindernis, bitte die Verbinder prüfen.')} ${tl('(„Rückgängig“ holt den alten Stand zurück.)')}`, s3 && s3.free ? 'ok' : 'warn');
    }
  } catch (e) { reportError(e); }
  finally { builtBusy = false; renderJointPanel(); }
}
function renderBuilt(has) {
  const recs = has ? builtRecs(joint.a, joint.b) : [];
  const box = $('jointBuilt'), list = $('jointBuiltList');
  box.hidden = !recs.length; list.textContent = '';
  for (const rec of recs) {
    const row = document.createElement('div'); row.className = 'stack';
    const pa = state.parts[recPart(rec, 'A')];
    const t = document.createElement('p'); t.className = 'hint';
    const isSel = joint.builtSel && joint.builtSel.rec === rec;
    t.textContent = [rec.count ? (isSided(rec.mode) && pa ? tl('{n} {what} an {name}', { n: rec.count, what: recName(rec), name: pa.name }) : `${rec.count} ${recName(rec)}`) : '', rec.label ? tl('Nummer {label}', { label: rec.label }) : '', isSel ? tl('einer ausgewählt (rot), Entf nimmt ihn heraus') : ''].filter(Boolean).join(' · ');
    if (isSel) row.classList.add('built-sel');
    const br = document.createElement('div'); br.className = 'row';
    const mk = (txt, what, title) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt; b.title = title; b.disabled = state.working || builtBusy; b.dataset.built = what; b.onclick = () => jointBuiltAction(rec, what); br.appendChild(b); };
    mk(tl('Bearbeiten'), 'edit', tl('Nimmt diese Verbinder heraus und lädt sie mit ihren Maßen zum Verschieben, Kippen und Drehen. Danach „Verbinder übernehmen“.'));
    if (rec.count && SLIDE_MODES.includes(rec.mode)) mk(tl('Automatisch reparieren'), 'repair', tl('Klemmt das Teil beim Aufstecken, werden die Verbinder auf die freie Steckrichtung gekippt und neu eingebaut.'));
    mk(tl('Entfernen'), 'remove', tl('Nimmt diese Verbinder (und die Nummer) heraus, die Schnittflächen sind danach wieder flach.'));
    row.append(t, br); list.appendChild(row);
  }
}

// Slide-in check: can the smaller part be pulled straight out of the other one (no undercut)? Before applying,
// the common axis of the placed pins/dowels is the insertion direction. auto: run by itself after a suggestion;
// then it only reports when the parts jam, and offers to tilt the connectors when an oblique direction is free.
const SLIDE_MODES = ['peg', 'square', 'dowel'];
async function jointSlideRun(auto) {
  const cap = joint.cap, A = state.parts[joint.a], B = state.parts[joint.b], co = jointConn();
  if (!cap || !A || !B || state.working || joint.slideBusy) return;
  const movB = B.m.volume() <= A.m.volume(), mov = movB ? B : A, fix = movB ? A : B;
  let dir = movB ? cap.normal.slice() : cap.normal.map((x) => -x), along = tl('senkrecht zur Schnittfläche');
  // With built-in pins/dowels their direction is the insertion direction. insAxis of the fixed part points
  // towards the moving one.
  if (fix.insAxis && fix.insAxis.to === mov) { dir = fix.insAxis.ax.slice(); along = tl('in Richtung der Verbinder'); }
  else if (co && SLIDE_MODES.includes(co.mode) && joint.pins.length) {
    const s3 = [0, 0, 0]; for (const pin of joint.pins) { const a = J.pinAxis(pin); for (let k = 0; k < 3; k++) s3[k] += a[k]; }
    const l = Math.hypot(...s3) || 1; dir = s3.map((x) => (movB ? x : -x) / l); along = tl('in Richtung der Verbinder');
  }
  const key = dir.map((x) => x.toFixed(3)).join(',');
  if (auto && cap._slideKey === key) return;
  cap._slideKey = key;
  joint.slideBusy = true; joint.slide = null; $('jointSlide').disabled = true; $('jointSlideTilt').hidden = true;
  $('jointSlideInfo').hidden = false; $('jointSlideInfo').classList.remove('warn');
  $('jointSlideInfo').textContent = (auto ? tl('Steckprüfung läuft mit: prüfe, ob sich {a} aus {b} ziehen lässt …', { a: mov.name, b: fix.name }) : tl('Prüfe, ob sich {a} aus {b} ziehen lässt …', { a: mov.name, b: fix.name }));
  try {
    const r = await workerCallSide({ job: 'slideCheck', mov: exportArrays(mov), fix: exportArrays(fix), dir });
    if (cap !== joint.cap) return;
    const st = r.straight, b = r.best;
    let txt, warn = false, tiltTo = null;
    if (st.free === Infinity) txt = tl('Passt: {a} lässt sich gerade ({along}) aus {b} ziehen und genauso einsetzen.', { a: mov.name, b: fix.name, along });
    else if (mov.snapWith === fix || fix.snapWith === mov) {
      txt = tl('Klemmt beim geraden Herausziehen, das ist hier gewollt: Kugelgelenk bzw. Drehzapfen werden eingeschnappt (rot: die Stelle, die beim Einsetzen nachgeben muss). Liegt das Rot nur an Kugel bzw. Zapfen, passt alles.');
    } else {
      warn = true;
      txt = tl('Klemmt: {a} stößt {along} nach {d} mm an {b} an (rot: die Stelle, die im Weg ist).', { a: mov.name, b: fix.name, along, d: fmt(st.free, 1) });
      if (b.free === Infinity) {
        txt += ' ' + tl('Schräg um {a}° geht es; beim Einsetzen das Teil entsprechend kippen.', { a: b.tilt });
        // connectors not built in yet: offer to tilt them onto the free direction (axis from A to B)
        if (co && SLIDE_MODES.includes(co.mode) && joint.pins.length && !(fix.insAxis && fix.insAxis.to === mov)) {
          tiltTo = movB ? b.dir.slice() : b.dir.map((x) => -x);
          txt += ' ' + tl('Mit dem Knopf darunter stehen die Verbinder in dieser Richtung, dann lässt sich das Teil gerade aufstecken (schräge Zapfen sind etwas schwächer).');
        }
      } else txt += ' ' + tl('Auch schräg bis 30° geht es nicht (bestenfalls {d} mm frei). Die Trennlinie anders legen oder das Teil weiter teilen.', { d: fmt(b.free, 1) });
    }
    txt += ` (${fmt(r.ms / 1000, 1)} s${r.ms > 0 && b.free !== Infinity && st.free !== Infinity ? ', ' + tl('{n} Richtungen', { n: r.tried }) : ''})`;
    joint.slide = { cap, hit: st.hit, warn, tiltTo, tiltDeg: b.tilt, free: st.free === Infinity, snap: !warn && st.free !== Infinity };
    $('jointSlideInfo').textContent = txt; $('jointSlideInfo').classList.toggle('warn', warn);
    $('jointSlideTilt').hidden = !tiltTo; if (tiltTo) $('jointSlideTilt').textContent = tl('Verbinder um {a}° kippen', { a: b.tilt });
    // also after the automatic run: the worker progress set the status line to busy
    status(txt, warn ? 'warn' : 'ok');
    jointRedraw();
    return joint.slide;
  } catch (e) {
    // stopped because connectors are being built in or taken out: no message, the check runs again afterwards
    if (e instanceof Cancelled) { $('jointSlideInfo').hidden = true; cap._slideKey = null; return null; }
    const m = tl('Die Steckprüfung ist fehlgeschlagen: {msg}', { msg: e.message || e }); $('jointSlideInfo').textContent = m; status(m, 'warn'); return null;
  }
  finally { joint.slideBusy = false; $('jointSlide').disabled = false; }
}
export function setupJointTool() {
  $('jointGhost').onchange = () => { jointShow(); };
  $('jointTilt').oninput = () => { const pin = joint.pins[joint.sel]; if (!pin) return; pushConnEdit(); pin.tilt = Number($('jointTilt').value); joint.auto = false; renderJointPanel(); jointRedraw(); };
  $('jointDir').oninput = () => { const pin = joint.pins[joint.sel]; if (!pin) return; pushConnEdit(); pin.tiltDir = Number($('jointDir').value); joint.auto = false; renderJointPanel(); jointRedraw(); };
  $('jointRot').oninput = () => { const pin = joint.pins[joint.sel]; if (!pin) return; pushConnEdit(); pin.rot = Number($('jointRot').value); joint.auto = false; renderJointPanel(); jointRedraw(); };
  $('jointStraight').onclick = () => { const pin = joint.pins[joint.sel]; if (!pin) return; pushEdit(tl('Verbinder senkrecht')); pin.tilt = 0; pin.rot = 0; renderJointPanel(); jointRedraw(); };
  $('jointDel').onclick = () => { if (joint.sel < 0) return; pushEdit(tl('Verbinder entfernen')); joint.pins.splice(joint.sel, 1); joint.sel = -1; joint.auto = false; renderJointPanel(); jointRedraw(); };
  $('jointAutoBtn').onclick = () => { pushEdit(tl('Verbinder automatisch')); joint.done = ''; jointSuggest(); joint.sel = -1; renderJointPanel(); jointRedraw(); };
  $('jointClear').onclick = () => {
    // without new connectors the button takes out the built-in ones of this face
    if (!joint.pins.length) { const recs = builtRecs(joint.a, joint.b); if (recs.length) jointRemoveAllBuilt(recs); return; }
    pushEdit(tl('Verbinder entfernen')); joint.pins = []; joint.sel = -1; joint.auto = false; renderJointPanel(); jointRedraw();
  };
  $('jointSwap').onclick = () => { pushEdit(tl('Zapfen-Seite')); joint.flip = !joint.flip; joint.flipUser = true; joint.autoFlipped = false; renderJointPanel(); jointRedraw(); };
  $('jointNum').addEventListener('change', () => { if (state.mode === 'joint') renderJointPanel(); });
  // Slide-in check: the smaller part is pulled out of the larger one along the face normal in the worker; if it
  // jams, the result shows the spot (red) and whether it works at an angle (up to 30°).
  $('jointSlide').onclick = () => jointSlideRun(false);
  $('jointSlideTilt').onclick = () => {
    const sl = joint.slide; if (!sl || sl.cap !== joint.cap || !sl.tiltTo || !joint.pins.length) return;
    pushEdit(tl('Verbinder kippen'));
    tiltPinsTo(sl.tiltTo);
    joint.auto = false; joint.slide = null; $('jointSlideTilt').hidden = true;
    status(tl('Verbinder auf die freie Steckrichtung gekippt ({a}°). „Steckprüfung“ prüft es noch einmal.', { a: sl.tiltDeg }), 'ok');
    renderJointPanel(); jointRedraw();
  };
  $('jointApply').onclick = () => jointApplyRun();
}
// Build the current connectors into both parts (in the worker). Returns true when done.
async function jointApplyRun() {
  {
    const co = jointConn(); if (!co || state.working) return false;
    const label = $('jointNum').checked ? jointLabel() : null;
    if (!joint.pins.length && !label) return false;
    const outN = joint.pins.filter((p) => p.bad === 'außen').length, unevenN = joint.pins.filter((p) => p.bad === 'uneben').length;
    if ((outN || unevenN) && !joint.confirm) {
      joint.confirm = true; renderJointPanel();
      const why = [outN ? tln(outN, '1 Verbinder ragt aus dem Modell heraus, das gibt ein Loch in der Außenwand', '{n} Verbinder ragen aus dem Modell heraus, das gibt ein Loch in der Außenwand') : '', unevenN ? tln(unevenN, '1 Magnet liegt auf einer gewölbten Stelle und sitzt dann nicht bündig', '{n} Magnete liegen auf einer gewölbten Stelle und sitzen dann nicht bündig') : ''].filter(Boolean).join('; ');
      status(tl('Achtung: {why} (rot). Verschieben oder nochmals klicken, um trotzdem zu übernehmen.', { why }), 'warn');
      return false;
    }
    joint.confirm = false;
    let ia = joint.a, ib = joint.b;
    let jp = jointPinsFull(co);
    const badWhy = { wand: tl('zu wenig Wand'), 'außen': tl('Durchbruch nach außen'), uneben: tl('gewölbte Stelle') };
    const bad = joint.pins.filter((p) => p.bad).length, badTxt = [...new Set(joint.pins.filter((p) => p.bad).map((p) => badWhy[p.bad] || p.bad))].join(', ');
    // The pin is fixed to A: when swapping sides, swap parts and direction
    let flipped = false;
    if (isSided(co.mode) && joint.flip) { flipped = true; [ia, ib] = [ib, ia]; jp = jp.map((q) => ({ p: q.p, axis: q.axis.map((x) => -x), dir: q.dir, amin: -q.amax, amax: -q.amin })); }
    const lab = label ? { ...label, n: flipped ? label.n.map((x) => -x) : label.n } : null;
    const A = state.parts[ia], B = state.parts[ib];
    const t0 = performance.now();
    // a slide-in check still running along would only be about the connectors before this change
    cancelSideJobs(); cancelCheckJobs();
    state.working = true; document.body.classList.add('is-busy', 'working'); renderJointPanel();
    status(tl('Baue die Verbinder ein …'), 'busy');
    await new Promise((r) => setTimeout(r, 30));
    try {
      // Everything in the worker: drill the original or the working mesh, and for parts with an original also
      // their working mesh
      if (!getWorker()) throw new Error(tl('Verbinder einbauen braucht die Hintergrund-Berechnung, die hier nicht verfügbar ist.'));
      const sp = co.mode === 'screw' ? screwProbes(co) : null;
      const conn = sp ? { ...co, screwPlan: sp.map((x) => (flipped ? x.b : x.a)) } : co;
      const r = await workerCall({ job: 'joint', a: exportArrays(A), b: exportArrays(B), la: A.hi ? meshArrays(A.m) : null, lb: B.hi ? meshArrays(B.m) : null, pins: jp, conn, label: lab, paintA: A.paint || null, paintB: B.paint || null, dispA: !!A.hi, dispB: !!B.hi });
      const hiA = A.hi ? { mesh: r.a, man: null } : null, hiB = B.hi ? { mesh: r.b, man: null } : null, clashes = r.clashes;
      const spread = (co.mode === 'peg' || co.mode === 'square' || co.mode === 'dowel') && joint.pins.length > 1 ? J.axisSpread(joint.pins) : 0;
      const lo = { A: fromArrays(A.hi ? r.la : r.a), B: fromArrays(B.hi ? r.lb : r.b), dowel: r.dowel ? realFromArrays(r.dowel) : null };
      const paintA = r.paintA, paintB = r.paintB, dispA = r.dispA, dispB = r.dispB;
      const snap = snapCut(tl('Verbinder einbauen'));
      const keepSnap = jointSnapshot();
      snap.edit.joint = keepSnap;
      state.history.push(snap); state.redo = []; trimHistory();
      const nz = (x) => (x && x.some((v) => v) ? x : null);
      state.parts[ia] = { m: lo.A, hi: hiA, name: A.name, color: A.color, mesh: null, conn: true, paint: nz(paintA), _disp: dispA };
      state.parts[ib] = { m: lo.B, hi: hiB, name: B.name, color: B.color, mesh: null, conn: true, paint: nz(paintB), _disp: dispB };
      // Record for changing these connectors later (see jointRemoveRec)
      const rec = r.zone ? { mode: co.mode, params: JSON.parse(JSON.stringify(connParams[co.mode])), ui: { key: $('connKey').checked, autoSize: $('connAutoSize').checked, wall: $('connWall').value },
        pins: JSON.parse(JSON.stringify(joint.pins.map(({ bad, ...q }) => q))), flip: joint.flip, label: lab ? lab.text : null, uiA: flipped ? 'B' : 'A', capCenter: joint.cap.center.slice(), count: jp.length,
        zone: r.zone.mesh, before: { A: r.zone.a, B: r.zone.b }, box: arrBox(r.zone.mesh.pos), dowel: null } : null;
      carryRecs(A, state.parts[ia], rec && recZoneBox(rec)); carryRecs(B, state.parts[ib], rec && recZoneBox(rec));
      if (rec) { state.parts[ia].jrecs.push({ rec, role: 'A', m: state.parts[ia].m }); state.parts[ib].jrecs.push({ rec, role: 'B', m: state.parts[ib].m }); }
      carrySeams([[A, state.parts[ia]], [B, state.parts[ib]]]);
      // Remember the insertion direction (for the slide-in check): averaged axis of the connectors, pointing from
      // ia to ib
      // Remember ball joints/pivot pins: there the undercut is intended (they snap in)
      if (jp.length && (co.mode === 'ball' || co.mode === 'swivel')) { state.parts[ia].snapWith = state.parts[ib]; state.parts[ib].snapWith = state.parts[ia]; }
      if (jp.length && (co.mode === 'peg' || co.mode === 'square' || co.mode === 'dowel')) { const s3 = [0, 0, 0]; for (const q of jp) for (let k = 0; k < 3; k++) s3[k] += q.axis[k]; const l = Math.hypot(...s3) || 1; const ax = s3.map((x) => x / l); state.parts[ia].insAxis = { to: state.parts[ib], ax }; state.parts[ib].insAxis = { to: state.parts[ia], ax: ax.map((x) => -x) }; }
      if (lo.dowel) { const dw = { m: lo.dowel, count: jp.length, r: co.radius, label: `Ø${fmt(co.radius * 2)} × ${fmt(co.length, 0)} mm` }; state.dowels.push(dw); if (rec) rec.dowel = dw; }
      for (const x of [state.parts[ia], state.parts[ib]]) { buildPartMesh(x); await new Promise((r) => setTimeout(r, 0)); }
      rebuildMeshes(); refreshAll();
      { const pr = ensureSeams([ia, ib]); if (pr) await pr; } // find seams of the new parts in the worker, not in the window
      const what = { dowel: tl('Dübellöcher'), peg: tl('Zapfen'), magnet: tl('Magnetlöcher') }[co.mode];
      const v = { a: A.name, b: B.name, what, total: jp.length * 2 };
      let msg = co.mode === 'screw' ? screwDoneMsg(r.screws, co, A, B)
        : co.mode === 'ball' ? tln(jp.length, '1 Kugelgelenk: Kugel an {a}, Pfanne in {b}. Nach dem Druck die Kugel in die Pfanne drücken.', '{n} Kugelgelenke: Kugel an {a}, Pfanne in {b}. Nach dem Druck die Kugel in die Pfanne drücken.', v)
        : co.mode === 'swivel' ? tln(jp.length, '1 Drehzapfen an {a}, Loch mit Hinterschnitt in {b}. Nach dem Druck einschnappen.', '{n} Drehzapfen an {a}, Loch mit Hinterschnitt in {b}. Nach dem Druck einschnappen.', v)
        : co.mode === 'peg' ? tl('{n} Zapfen an {a} eingebaut, Gegenlöcher in {b}.', { ...v, n: jp.length })
        : co.mode === 'square' ? tl('{n} Vierkant-Zapfen an {a} eingebaut, passende Taschen in {b}.', { ...v, n: jp.length })
        : tl('{n} {what} je Teil gebohrt ({total} insgesamt, in {a} und {b}).', { ...v, n: jp.length });
      if (!jp.length) msg = '';
      if (lab) { if (!joint.editLabel) setSeamNo(seamNo + 1); msg += (msg ? ' ' : '') + tl('Nummer {label} in beide Schnittflächen eingeprägt.', { label: lab.text }); }
      msg += ` (${fmt((performance.now() - t0) / 1000, 1)} s${r.ms ? tl(', davon Berechnung {s} s', { s: fmt(r.ms / 1000, 1) }) : ''}${r.miss ? tl('; ganzes Teil gerechnet, weil lokal nicht möglich: {why}', { why: r.miss }) : ''})`;
      if (bad) msg += ' ' + tln(bad, 'Achtung: 1 davon war rot markiert ({why}), bitte prüfen.', 'Achtung: {n} davon waren rot markiert ({why}), bitte prüfen.', { why: badTxt });
      if (clashes) msg += ' ' + tl('Achtung: Mindestens ein Verbinder passt nicht sauber in sein Gegenloch.');
      if (spread > 2) msg += ' ' + tl('Achtung: Die Verbinder stehen nicht parallel (bis {a}°), dann lässt sich das Teil nicht aufstecken. „Senkrecht“ bei jedem Verbinder richtet sie wieder gleich aus.', { a: fmt(spread, 0) });
      joint.done = msg + ' ' + tl('Für eine weitere Schnittfläche ein anderes Teil rechts wählen.');
      joint.editLabel = null;
      jointEnter(joint.a, joint.b, true); joint.pins = []; joint.sel = -1; renderJointPanel(); updatePlanePreview();
      status(msg, bad || clashes ? 'warn' : 'ok');
      return true;
    } catch (e) { reportError(e); return false; }
    finally { state.working = false; document.body.classList.remove('is-busy', 'working'); gcParts(); renderJointPanel(); }
  }
}
