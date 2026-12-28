// Region cut preview: caps, inserts, inside tests and the selection overlay
import * as THREE from 'three';
import * as C from '../core.js';
import * as R from '../region.js';
import { $, fmt, state, lassoLike } from './context.js';
import { applyOps, getRegionWorker, reg, regionWorkerCall, wandOpsKey } from './region-tool.js';
import { JOINT_TYPES } from './joint-tool.js';
import { capConn, CONN_TYPES, connOpts, connParams, capTypeAt, isPegLike, manualFor, placing, updatePlaceBox } from './connectors.js';
import { pushEdit } from './history.js';
import { previewGroup, scene } from './scene.js';
import { updatePlanePreview } from './cut-plane.js';
import { lineLoop } from './suggest.js';
import { drawLasso, screenDot, strokeLines } from './lasso.js';
import { brush } from './brush.js';
import { updateHint } from './modes.js';
import { syncWandPathUi } from './wand-path.js';
import { tl, tln } from '../i18n.js';
import { recutShown } from './recut.js';
import { setStubGhost, stubGhostWanted } from './stub-ghost.js';
import { addStubHandle } from './stub-handles.js';
import { cancelPreviewJobs, workerCallPreview } from './workers.js';
import { regionJobBase } from './cut.js';
import { hiArrays } from './mesh.js';
import { pointTri2 } from '../joints.js';

// Stub of a flat cut face at line i: switched by the user, otherwise on for the main seams only
export const stubOn = (cap, i) => !!(cap.flush && cap.flush.sunk && (reg.capStub[i] ?? cap.flush.auto ?? true));
export function insOpts() { return { depth: Number($('insDepth').value), angle: Number($('insAngle').value), tol: Number($('insTol').value) }; }
// Options of a flat separation line; tol is the clearance of the stub ("Gerade" with a stub length)
export function capOpts() {
  return { height: 8, taper: 8, size: 0.55, tol: Number($('plugTol').value), wall: Number($('connWall').value), key: false };
}

export function renderRegionPanel() {
  if (typeof updatePlaceBox === 'function' && $('connPlaceBox')) updatePlaceBox();
  const ul = $('capList'); if (!ul) return;
  ul.textContent = '';
  const plan = reg.plan;
  const nSel = reg.seeds.filter((s) => s.label === 1).length, nExc = reg.seeds.length - nSel;
  $('seedInfo').textContent = tl('{a} auswählen · {b} ausschließen', { a: nSel, b: nExc });
  const ready = !!(plan && plan.caps.length);
  $('regionStep2').hidden = !(ready || recutShown()) || !!reg.paint;
  $('capListHelp').hidden = !(plan && plan.caps.length > 1);
  $('paintApply').disabled = !(reg.paint && reg.lab && reg.lab.some((v) => v));
  const st = $('stepper').children;
  st[0].className = ready ? 'done' : 'active'; st[1].className = ready ? 'active' : ''; st[2].className = '';
  if (!ready && recutShown()) { st[0].className = 'done'; st[1].className = 'done'; st[2].className = 'active'; }
  const partR = state.parts[reg.partIdx];
  if (reg.lab && partR?.topo) {
    const T = partR.topo; let a = 0, tot = 0; for (let f = 0; f < T.nT; f++) { tot += T.area[f]; if (reg.lab[f]) a += T.area[f]; }
    $('selInfo').textContent = tl('Auswahl: {p} % der Oberfläche', { p: fmt(100 * a / tot, 100 * a / tot < 1 ? 2 : 100 * a / tot < 10 ? 1 : 0) });
  } else $('selInfo').textContent = tl('Noch nichts ausgewählt');
  if (state.mode === 'region') updateHint();
  syncWandPathUi();
  if (!plan) return;
  const part = state.parts[reg.partIdx];
  plan.caps.forEach((cap, i) => {
    const pv = capPreviewCached(part.topo, plan, cap, capOpts());
    const li = document.createElement('li'); li.className = 'caprow';
    const t = document.createElement('span'); t.className = 'sugtitle'; t.textContent = tl('Trennlinie {i}', { i: i + 1 });
    const d = document.createElement('span'); d.className = 'sugdesc';
    const ty = capTypeAt(i);
    const sunk = !!(cap.flush && cap.flush.sunk && ty !== 'insert'), stub = sunk && stubOn(cap, i);
    const noPlug = ty === 'plug' && part.mesh && !plugFits(part, pv);
    let extra = '';
    if (CONN_TYPES.includes(ty) && part.mesh && manualFor(cap)) { const co = capConn(ty, cap); const ps = capPins(part, cap, co); const nb = ps.filter((x) => x.bad).length; extra = ' · ' + (nb ? tl('{n} {what} selbst gesetzt, {bad} davon mit zu wenig Wand (rot)', { n: ps.length, what: connParams[ty].name, bad: nb }) : tl('{n} {what} selbst gesetzt', { n: ps.length, what: connParams[ty].name })); if (nb) d.classList.add('warn'); }
    else if (CONN_TYPES.includes(ty) && part.mesh) { const co = connOpts(ty); const n = capPins(part, cap, co).length; extra = ' · ' + (n ? tl('{k} von {n} {what} passen', { k: Math.min(n, co.count), n: co.count, what: connParams[ty].name }) : ty === 'magnet' ? tl('Fläche zu gewölbt oder zu klein für Magnete (brauchen eine ebene Auflage)') : tl('zu wenig Platz für {what}', { what: connParams[ty].name })); if (!n) d.classList.add('warn'); }
    if (ty === 'insert') { const io = insOpts(); extra += ' · ' + tl('Einsatz {d} mm tief, {a}°, Toleranz {t} mm', { d: fmt(io.depth), a: fmt(io.angle, 0), t: fmt(io.tol, 2) }); }
    const flushTxt = cap.columnCut && ty !== 'insert' ? ' · ' + tl('Auswahl liegt tiefer als der Stummel reicht: wird als Stück mit geraden Wänden geschnitten, ohne Stummel') : !cap.flush || ty === 'insert' || (sunk && !stub) ? '' : cap.flush.plane && cap.flush.tooSmall ? ' · ' + (cap.flush.steep ? tl('kein Stummel: Linie zu steil, er würde neben der Linie durch die Oberfläche brechen') : tl('Stummel zu klein, bitte Größe erhöhen')) : cap.flush.plane ? ' · ' + tl('Stummel {d} mm unter der Linie', { d: fmt(cap.flush.depth) }) + (cap.flush.angle > 0 ? ', ' + tl('Wand {a}°', { a: fmt(cap.flush.angle, 0) }) : '') + (cap.flush.tilted ? ', ' + tl('geneigt') : '') + (cap.flush.round ? ', ' + tl('rund') : '') + (cap.flush.place ? ', ' + (!cap.flush.place.oval ? tl('Rechteck {w} × {h} mm', { w: fmt(cap.flush.place.w), h: fmt(cap.flush.place.h) }) : Math.abs(cap.flush.place.w - cap.flush.place.h) < 0.05 * Math.max(cap.flush.place.w, cap.flush.place.h) ? tl('Kreis Ø {w} mm, kann sich drehen', { w: fmt(cap.flush.place.w) }) : tl('Oval {w} × {h} mm', { w: fmt(cap.flush.place.w), h: fmt(cap.flush.place.h) })) + (cap.flush.rectLimited ? ', ' + tl('verkleinert') : '') : '') + (cap.flush.size < 1 && !cap.flush.place ? `, ${fmt(cap.flush.size * 100, 0)} %` : '') + (cap.flush.shift ? ', ' + (cap.flush.shiftLimited ? tl('verschoben, begrenzt') : tl('verschoben')) : '') : ' · ' + tl('bündig mit der Fläche darunter');
    // Straight cut chosen, but this line gets no stub: say why before cutting
    const noStubTxt = !cap.flush && ty !== 'insert' && cap.noStub ? ' · ' + tl('kein Stummel möglich, die Schnittfläche folgt der Linie') : !cap.flush && ty !== 'insert' && cap.flatNoStub ? ' · ' + tl('Linie fast eben, kein Stummel nötig') : '';
    if (cap.noStub && !cap.flush && ty !== 'insert') d.classList.add('warn');
    d.textContent = tl('Fläche {a} cm² · Ø innen {d} mm', { a: fmt(pv.area / 100), d: fmt(pv.inscribedR * 2, 0) }) + noStubTxt + (flushTxt || (cap.film || cap.dome ? ' · ' + tl('gewölbt') : '')) + (noPlug ? ' · ' + tl('zu dünn für einen Zapfen, bleibt flach') : '') + extra;
    if (noPlug || (sunk && stub && cap.flush.tooSmall)) d.classList.add('warn');
    li.append(t);
    if (plan.caps.length > 1) { // with several lines each one can be cut as an insert or flat
      const sel = document.createElement('select'); sel.setAttribute('aria-label', tl('Schnittart Trennlinie {i}', { i: i + 1 }));
      for (const [v, l] of [['flat', $('cutFace').value === 'plane' ? tl('Gerade') : tl('Folgt der Linie')], ['insert', tl('Einsatz')]]) { const o = document.createElement('option'); o.value = v; o.textContent = l; sel.append(o); }
      sel.value = ty === 'insert' ? 'insert' : 'flat';
      sel.onchange = () => { pushEdit(tl('Schnittart {i}', { i: i + 1 })); reg.capTypes[i] = sel.value; renderRegionPanel(); updatePlanePreview(); };
      li.append(sel);
    }
    if (sunk) { // stub on or off for this line
      const lb = document.createElement('label'); lb.className = 'inline'; lb.title = tl('Stummel an dieser Trennlinie. Aus: Die Schnittfläche folgt hier der Linie.');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = stub; cb.setAttribute('aria-label', tl('Stummel an Trennlinie {i}', { i: i + 1 }));
      cb.onchange = () => { pushEdit(tl('Stummel {i}', { i: i + 1 })); reg.capStub[i] = cb.checked; renderRegionPanel(); updatePlanePreview(); };
      lb.append(cb, ' ' + tl('Stummel')); li.append(lb);
    }
    li.append(d); ul.append(li);
  });
}

// Is a point inside the part? (ray upward, count intersections)
export const insideRay = new THREE.Raycaster();
// Point inside the model? Vertical ray upward; triangles are looked up via a grid in the top view, so the test
// does not check every triangle.
export function insideGrid(part) {
  const obj = part.pick || part.mesh, g = obj.geometry;
  if (part._ins && part._ins.g === g) return part._ins;
  const P = g.getAttribute('position').array, I = g.index ? g.index.array : null;
  const r = R.buildInsideGrid(P, I);
  part._ins = Object.assign(r, { g, P, vid: I ? (t, k) => I[t * 3 + k] : (t, k) => t * 3 + k });
  return part._ins;
}
// Build the grid for "point inside the model?" once in the worker before the first separation lines appear, so
// it does not block the window on the first lasso/magic wand.
export function prepInsideGrid(part) {
  const obj = part && (part.pick || part.mesh); if (!obj) return;
  const g = obj.geometry;
  if ((part._ins && part._ins.g === g) || part._insPending === g || !getRegionWorker()) return;
  part._insPending = g;
  const P = g.getAttribute('position').array, I = g.index ? g.index.array : null;
  const msg = { job: 'insideGrid', P: Float32Array.from(P), I: I ? Uint32Array.from(I) : null }, tr = [msg.P.buffer];
  if (msg.I) tr.push(msg.I.buffer);
  regionWorkerCall(msg, tr).then((r) => {
    if (part._insPending === g) part._insPending = null;
    if ((part.pick || part.mesh)?.geometry !== g || (part._ins && part._ins.g === g)) return;
    part._ins = Object.assign(r.grid, { g, P, vid: I ? (t, k) => I[t * 3 + k] : (t, k) => t * 3 + k });
  }).catch(() => { if (part._insPending === g) part._insPending = null; });
}
export function pointInside(part, pLocal) {
  const S = insideGrid(part);
  // offset by a tiny amount so the ray never hits an edge or vertex exactly
  const x = pLocal[0] + S.sx * 1.234e-4, y = pLocal[1] + S.sy * 2.345e-4, z = pLocal[2];
  const i = Math.floor((x - S.x0) / S.sx), j = Math.floor((y - S.y0) / S.sy);
  if (i < 0 || j < 0 || i >= S.G || j >= S.G) return false;
  const c = j * S.G + i, P = S.P; let n = 0;
  for (let q = S.start[c]; q < S.start[c + 1]; q++) {
    const t = S.list[q], a = S.vid(t, 0) * 3, b = S.vid(t, 1) * 3, d = S.vid(t, 2) * 3;
    const ax = P[a] - x, ay = P[a + 1] - y, bx = P[b] - x, by = P[b + 1] - y, cx = P[d] - x, cy = P[d + 1] - y;
    const w0 = bx * cy - by * cx, w1 = cx * ay - cy * ax, w2 = ax * by - ay * bx;
    if (!((w0 > 0 && w1 > 0 && w2 > 0) || (w0 < 0 && w1 < 0 && w2 < 0))) continue;
    const zz = (w0 * P[a + 2] + w1 * P[b + 2] + w2 * P[d + 2]) / (w0 + w1 + w2);
    if (zz > z) n++;
  }
  return n % 2 === 1;
}
export const capPrevCache = new Map();
// The cap as it is cut: where it would cross air outside the model (a line over a groove), the cut keeps the model's
// own surface there, so those triangles are left out of the preview as well
const capOutCache = new WeakMap();
function capInside(T, plan, cap) {
  if (cap.flushTris) return R.capPositions(T, plan, cap);
  let out = capOutCache.get(cap.tris);
  if (out === undefined) { out = R.capOutsideBody(plan, cap, undefined, true); capOutCache.set(cap.tris, out); }
  return out ? out.keep : R.capPositions(T, plan, cap);
}
export function capPrevKey(T, o, cap) { return (T.uid || 0) + '|' + JSON.stringify(o) + '|' + cap.loop.join(','); }
function capPreviewCached(T, plan, cap, o) {
  const key = capPrevKey(T, o, cap);
  let pv = capPrevCache.get(key);
  if (!pv) { pv = R.capPreview(T, plan, cap, o); if (capPrevCache.size > 60) capPrevCache.delete(capPrevCache.keys().next().value); capPrevCache.set(key, pv); }
  return pv;
}
export function topoNormals(T) { return T.vnCache || (T.vnCache = R.vertexNormals(T)); }
// Coarse pre-check for the preview: centre and tip of the pin must lie inside the model
function plugFits(part, pv) {
  for (const t of [0.5, 0.95]) { const q = pv.base.map((x, k) => x + pv.dir[k] * pv.h * t); if (!pointInside(part, q)) return false; }
  return pv.r0 >= 1;
}

// Connector preview on a separation line (no boolean operations, wall thickness checked via ray tests)
// Wall thickness check via ray tests: both ends (plus wall) and four rim points must lie inside the model
// Show magnets individually at real size in the preview: one per part, each at the cut face
export function magnetPair(m, co) {
  if (co.mode !== 'magnet') return;
  const ax = new THREE.Vector3(0, 1, 0).applyQuaternion(m.quaternion);
  m.position.addScaledVector(ax, -(co.length / 2 + co.tol));
  const m2 = m.clone(); m2.material = m.material.clone(); m2.position.addScaledVector(ax, co.length + 2 * co.tol); previewGroup.add(m2);
}
export function pinFits(part, pin, co) {
  const span = co.mode === 'magnet' ? co.length + co.tol : co.length / 2 + co.depthExtra;
  const ref = Math.abs(pin.axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = new THREE.Vector3(...ref).cross(new THREE.Vector3(...pin.axis)).normalize(), v = new THREE.Vector3(...pin.axis).cross(u);
  const r = co.radius + co.tol + co.wall;
  const pts = [];
  for (const sg of [1, -1]) pts.push(pin.p.map((x, k) => x + pin.axis[k] * sg * (span + co.wall)));
  for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const sg of [0.9, -0.9]) pts.push(pin.p.map((x, k) => x + pin.axis[k] * sg * span + (u.getComponent(k) * a + v.getComponent(k) * b) * r));
  return pts.every((q) => pointInside(part, q));
}
export function capPins(part, cap, co) {
  const key = JSON.stringify(co);
  cap.pinCache = cap.pinCache || {};
  if (cap.pinCache[key]) return cap.pinCache[key];
  const raw = R.capPinPreview(part.topo, reg.plan, cap, co);
  const ok = co.pins && co.pins.length ? raw.map((pin) => ({ ...pin, bad: !pinFits(part, pin, co) })) : raw.filter((pin) => pinFits(part, pin, co)).slice(0, co.count);
  cap.pinCache[key] = ok;
  return ok;
}

// Display field per vertex (0..1) of the selection. With base, only that label (the brush strokes are drawn
// exactly on top, see exactBrush).
function selectionField(T, base = null) {
  const L = base || reg.lab;
  const nV = T.pos.length / 3, sum = new Float32Array(nV), tot = new Float32Array(nV);
  for (let f = 0; f < T.nT; f++) { const a = T.area[f]; for (let k = 0; k < 3; k++) { const v = T.tri[f * 3 + k]; tot[v] += a; if (L[f]) sum[v] += a; } }
  let w = new Float32Array(nV); for (let v = 0; v < nV; v++) w[v] = tot[v] ? sum[v] / tot[v] : 0;
  // average once, only at the boundary
  const acc = new Float32Array(nV), cnt = new Float32Array(nV);
  for (let f = 0; f < T.nT; f++) { const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2]; const m = (w[a] + w[b] + w[c]) / 3; acc[a] += m; acc[b] += m; acc[c] += m; cnt[a]++; cnt[b]++; cnt[c]++; }
  for (let v = 0; v < nV; v++) if (w[v] > 0 && w[v] < 1 && cnt[v]) w[v] = 0.5 * w[v] + 0.5 * acc[v] / cnt[v];
  if (base) return w;
  // Painted strokes: their real brush field instead of triangle averaging (also after releasing)
  let lastOther = -1; reg.ops.forEach((o, i) => { if (o.kind !== 'brush') lastOther = i; });
  const exact = true;
  reg.ops.forEach((o, i) => {
    if (!exact || o.kind !== 'brush' || !o.fv) return;
    const free = i > lastOther; // no magic wand/lasso came afterwards: the stroke applies without restriction
    if (o.op === 'sub') { for (let j = 0; j < o.fv.length; j++) { const v = o.fv[j]; if (v < nV && (free || w[v] < 1)) w[v] = Math.min(w[v], 1 - o.fval[j]); } }
    else for (let j = 0; j < o.fv.length; j++) { const v = o.fv[j]; if (v < nV && (free || w[v] > 0) && o.fval[j] > w[v]) w[v] = o.fval[j]; }
  });
  // While painting: real brush distance
  const painting = brush.active && brush.field && brush.part === reg.partIdx;
  if (painting) {
    const bf = brush.field;
    if (brush.op === 'sub') { for (let v = 0; v < nV; v++) if (bf[v] > 0) w[v] = Math.min(w[v], 1 - bf[v]); }
    else for (let v = 0; v < nV; v++) if (bf[v] > w[v]) w[v] = bf[v];
  }
  // Edge of the brush strokes: the selection consists of whole triangles, whose corners stick out of the round
  // brush edge as teeth. Along the edge, the distance to the stroke itself decides (as on the original when
  // cutting); only strokes no magic wand or lasso came after
  const freeOps = reg.ops.filter((o, i) => o.kind === 'brush' && i > lastOther && o.stamps);
  const strokes = freeOps.map((o) => ({ stamps: o.stamps, r: o.r, op: o.op }));
  if (painting && brush.stamps && brush.stamps.length) strokes.push({ stamps: brush.stamps, r: brush.r, op: brush.op });
  const bd = strokes.length ? R.brushDistance(strokes, 2.5 * (T.refLen || 0.5)) : null;
  if (bd) {
    const soft = 0.75 * (T.refLen || 0.5), P = T.pos;
    // Only where the strokes painted (their triangles plus one ring): the distance is measured straight through
    // space, so elsewhere it would also reach neighbouring surfaces the brush never touched
    const foot = new Uint8Array(T.nT), mark = (f) => { foot[f] = 1; for (let k = 0; k < 3; k++) { const g = T.nbr[f * 3 + k]; if (g >= 0) foot[g] = 1; } };
    for (const o of freeOps) for (const f of o.faces) if (f < T.nT) mark(f);
    if (painting) for (const f of brush.faces) if (f < T.nT) mark(f);
    // along the edge plus one ring of triangles around it (teeth whose corners are fully selected)
    const near = new Uint8Array(nV);
    for (let f = 0; f < T.nT; f++) {
      if (!foot[f]) continue;
      const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2];
      const lo = Math.min(w[a], w[b], w[c]), hi = Math.max(w[a], w[b], w[c]);
      if (hi > 0 && lo < 1) { near[a] = 1; near[b] = 1; near[c] = 1; }
    }
    for (let v = 0; v < nV; v++) {
      if (!near[v]) continue;
      const phi = bd(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); if (phi === null) continue;
      w[v] = Math.min(1, Math.max(0, 0.5 - phi / (2 * soft)));
    }
  }
  return w;
}
// Brush strokes with their exact round edge: each triangle under the strokes is clipped at the edge on a fine grid
// (only for the display, see strokePatch), so the coloured area and the line end where the brush really painted,
// also when the brush is smaller than the triangles of the working mesh. Below the strokes lies what the magic wand selected
// (snapped as when cutting). Returns null where that is not known (lasso or earlier strokes below), then the
// triangle display applies; so it does for brushes far larger than the triangles.
const objIds = new WeakMap(); let objNext = 1;
const objId = (o) => { if (!o) return 0; let i = objIds.get(o); if (!i) { i = objNext++; objIds.set(o, i); } return i; };
let exactCache = null;
// Distance field per stroke, kept between frames
const fieldCache = new WeakMap();
function strokeFieldOf(s, reach) {
  const c = fieldCache.get(s.stamps);
  // the field takes on brush points added to a stroke being painted by itself
  if (c && c.r === s.r && c.reach === reach) return c.f;
  const f = R.strokeField(s.stamps, s.r, reach); fieldCache.set(s.stamps, { r: s.r, reach, f });
  return f;
}
function exactBase(T, lastOther) {
  if (lastOther < 0) return exactBase.zero && exactBase.zero.length === T.nT ? exactBase.zero : (exactBase.zero = new Uint8Array(T.nT));
  for (let i = 0; i <= lastOther; i++) if (reg.ops[i].kind !== 'wand' && reg.ops[i].kind !== 'part') return null;
  const key = wandOpsKey(T);
  if (reg.wandBase && reg.wandBase.key === key && reg.wandBase.lab.length === T.nT) return reg.wandBase.lab;
  if (!(exactBase.raw && exactBase.raw.key === key)) exactBase.raw = { key, lab: applyOps(T, true) };
  return exactBase.raw.lab;
}
function exactInputs(T) {
  let lastOther = -1; reg.ops.forEach((o, i) => { if (o.kind !== 'brush') lastOther = i; });
  const ops = reg.ops.filter((o, i) => o.kind === 'brush' && i > lastOther && o.stamps && o.stamps.length && o.r > 0);
  const strokes = ops.map((o) => ({ stamps: o.stamps, r: o.r, op: o.op, faces: o.faces }));
  if (brush.active && brush.part === reg.partIdx && brush.stamps && brush.stamps.length) strokes.push({ stamps: brush.stamps, r: brush.r, op: brush.op, faces: brush.faces });
  if (!strokes.length || ops.length !== reg.ops.filter((o) => o.kind === 'brush').length) return null;
  // A brush much larger than the triangles already shows a round edge on the triangle display (and costs less
  // per frame); the exact edge is needed where the brush comes close to the triangle size
  if (Math.min(...strokes.map((s) => s.r)) > 4 * T.refLen) return null;
  const base = exactBase(T, lastOther); if (!base) return null;
  return { strokes, base };
}
function exactBrush(part, T, { strokes, base }) {
  const reach = 3 * (T.refLen || 0.5);
  const fs = strokes.map((s) => ({ f: strokeFieldOf(s, reach + s.r), sub: s.op === 'sub' }));
  const rMin = Math.min(...strokes.map((s) => s.r)), h = Math.max(T.refLen / 8, Math.min(rMin * 0.4, T.refLen));
  const lift = part.hi ? T.refLen * 0.3 : 0, liftLine = part.hi ? T.refLen * 0.35 : T.refLen * 0.05;
  // Per triangle the result is kept; while a stroke grows only the triangles near its new part are redone
  const key = T.uid + '|' + objId(base) + '|' + h + '|' + lift + '|' + strokes.map((s) => objId(s.stamps) + ':' + s.r + ':' + s.op).join(',');
  const lens = strokes.map((s) => s.stamps.length);
  let c = exactCache;
  const grown = c && c.key === key && lens.every((n, i) => n >= c.lens[i]);
  if (!grown) c = exactCache = { key, lens, parts: new Map(), res: null };
  const zone = R.faceRing(T, strokes.map((s) => s.faces));
  // boxes around the new parts of the strokes
  const boxes = [];
  if (grown) strokes.forEach((s, i) => {
    if (lens[i] === c.lens[i]) return;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], e = s.r + 2 * reach;
    for (let k = Math.max(0, c.lens[i] - 1); k < lens[i]; k++) for (let q = 0; q < 3; q++) { mn[q] = Math.min(mn[q], s.stamps[k][q] - e); mx[q] = Math.max(mx[q], s.stamps[k][q] + e); }
    boxes.push([mn, mx]);
  });
  const dirty = (f) => boxes.some(([mn, mx]) => { const x = T.cen[f * 3], y = T.cen[f * 3 + 1], z = T.cen[f * 3 + 2]; return x >= mn[0] && y >= mn[1] && z >= mn[2] && x <= mx[0] && y <= mx[1] && z <= mx[2]; });
  const vn = topoNormals(T);
  let changed = !grown || !c.res;
  for (let f = 0; f < T.nT; f++) {
    if (!zone[f]) { if (c.parts.has(f)) { c.parts.delete(f); changed = true; } continue; }
    if (c.parts.has(f) && !dirty(f)) continue;
    const fill = { pos: [], nrm: [] }, line = [];
    R.strokePatch(T, f, vn, fs, !!base[f], h, lift, liftLine, fill, line);
    c.parts.set(f, fill.pos.length || line.length ? { pos: fill.pos, nrm: fill.nrm, line } : null);
    changed = true;
  }
  c.lens = lens;
  if (!changed) return c.res;
  let nf = 0, nl = 0; for (const v of c.parts.values()) if (v) { nf += v.pos.length; nl += v.line.length; }
  const pos = new Float32Array(nf), nrm = new Float32Array(nf), line = new Float32Array(nl);
  let i = 0, j = 0; for (const v of c.parts.values()) if (v) { pos.set(v.pos, i); nrm.set(v.nrm, i); i += v.pos.length; line.set(v.line, j); j += v.line.length; }
  if (c.res && c.res.mesh) c.res.mesh.geometry.dispose();
  let mesh = null;
  if (nf) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    mesh = new THREE.Mesh(g, null); mesh.raycast = () => {}; mesh.frustumCulled = false; mesh.userData.sharedGeometry = true;
  }
  c.res = { zone, mesh, line };
  return c.res;
}
export let activeOverlay = null;
function regionOverlay(part, T) {
  if (T.ov) { activeOverlay = T.ov; return T.ov; }
  if (activeOverlay) { scene.remove(activeOverlay.mesh); activeOverlay.g.dispose(); activeOverlay.mesh.material.dispose(); if (activeOverlay.T) delete activeOverlay.T.ov; activeOverlay = null; }
  const vn0 = topoNormals(T), lift0 = part.hi ? T.refLen * 0.2 : 0, nV = T.pos.length / 3;
  const pos = new Float32Array(T.pos.length);
  for (let i = 0; i < T.pos.length; i++) pos[i] = T.pos[i] + vn0[i] * lift0;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(vn0), 3));
  const ca = new Uint8Array(nV * 4).fill(255);
  const col = new THREE.BufferAttribute(ca, 4, true); col.setUsage(THREE.DynamicDrawUsage); g.setAttribute('color', col);
  const idx = new THREE.BufferAttribute(new Uint32Array(T.nT * 3), 1); idx.setUsage(THREE.DynamicDrawUsage); g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x38d6ff, emissive: 0x0a4a5c, roughness: 0.6, vertexColors: true, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 }));
  mesh.raycast = () => {}; mesh.frustumCulled = false; mesh.visible = false;
  scene.add(mesh);
  T.ov = activeOverlay = { g, mesh, col, idx, T };
  return T.ov;
}
const pathOp = () => (reg.ops.length === 1 && reg.ops[0].kind === 'lasso' && reg.ops[0].op !== 'sub' && Array.isArray(reg.ops[0].straight) && reg.ops[0].straight.every(Boolean) ? reg.ops[0] : null);
const pathStrokes = () => reg.plan && reg.tool === 'path' && reg.lasso.closed && reg.lasso.nrm && reg.lasso.nrm.length === reg.lasso.segs.length && pathOp();
const pathOnly = () => pathStrokes() && !reg.plan.caps.some((c) => c.flushLine);
// Several paths (e.g. a converted magic wand selection with more than one line): shown the same exact way
const pathOpsAll = () => (reg.ops.length > 1 && reg.ops.every((o) => o.kind === 'lasso' && Array.isArray(o.straight) && o.straight.every(Boolean)) ? reg.ops : null);
// A path selection is shown on a copy of the working mesh whose triangles are split along the strokes, so the
// coloured area ends exactly at the line instead of at the nearest triangle edges
let pathArea = null;
function pathAreaMesh(part, T, ops) {
  const key = (T.uid || 0) + '|' + JSON.stringify(ops.map((o) => [o.pts, o.straight, o.op, o.grp, o.faces.length]));
  if (pathArea && pathArea.key === key) return pathArea.mesh;
  cancelHiPreview(); // a new edit: the exact computation on the original starts over after a pause
  if (pathArea && pathArea.mesh) { pathArea.mesh.geometry.dispose(); }
  pathArea = { key, mesh: null, lines: null, note: 'fail' };
  let sp = null;
  try { sp = R.splitAlongPaths(T, ops.map((o) => ({ pts: o.pts, nrm: o.straight }))); } catch (e) { sp = null; }
  if (!sp || ops.some((o, i) => !sp.loops[i])) { return null; }
  pathArea.note = sp.rough ? 'rough' : sp.loopsCut ? 'loop' : null; pathArea.rough = sp.rough || 0;
  const T2 = R.buildTopo({ numProp: 3, vertProperties: sp.pos, triVerts: sp.tri });
  let lab;
  if (ops.length === 1) {
    const pref = new Uint8Array(T2.nT); for (let f = 0; f < T2.nT; f++) pref[f] = reg.lab[sp.parent[f]] ? 1 : 0;
    lab = R.regionFromLoop(T2, sp.loops[0], pref);
    if (!lab || R.labelOverlap(T2, lab, pref) <= 0.5) { pathArea.note = 'fail'; return null; }
  } else {
    // same steps as the cut: every path takes the side its operation chose, in order, adding or subtracting;
    // the lines of a band are borders together
    lab = new Uint8Array(T2.nT);
    const inOp = new Uint8Array(T.nT);
    for (let i = 0; i < ops.length; i++) {
      const o = ops[i]; inOp.fill(0); for (const f of o.faces) inOp[f] = 1;
      const pref = new Uint8Array(T2.nT); for (let f = 0; f < T2.nT; f++) pref[f] = inOp[sp.parent[f]];
      const band = o.grp >= 0 ? ops.map((x, k) => (k !== i && x.grp === o.grp ? sp.loops[k] : null)).filter(Boolean) : null;
      let li = R.regionFromLoop(T2, sp.loops[i], pref, band);
      if (!li || R.labelOverlap(T2, li, pref) <= 0.5) { li = pref; pathArea.note = 'fail'; }
      for (let f = 0; f < T2.nT; f++) if (li[f]) lab[f] = o.op === 'sub' ? 0 : 1;
    }
  }
  // Normals from the unsplit triangles: the split leaves slivers whose own normals point anywhere, and lifting along
  // them made the area stick out past the line in a jagged seam. On the line itself the area is not lifted, so it
  // ends exactly there.
  const vn = new Float32Array(sp.pos.length);
  for (let f = 0; f < T2.nT; f++) { const pf = sp.parent[f]; for (let k = 0; k < 3; k++) { const v = sp.tri[f * 3 + k]; for (let j = 0; j < 3; j++) vn[v * 3 + j] += T.nrm[pf * 3 + j] * T.area[pf]; } }
  for (let v = 0; v < vn.length / 3; v++) { const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1; vn[v * 3] /= l; vn[v * 3 + 1] /= l; vn[v * 3 + 2] /= l; }
  const onLine = new Uint8Array(sp.pos.length / 3); for (const lp of sp.loops) for (const v of lp) onLine[v] = 1;
  const lift0 = part.hi ? T.refLen * 0.2 : 0, used = new Int32Array(sp.pos.length / 3).fill(-1), pos = [], nrm = [], idx = [];
  for (let f = 0; f < T2.nT; f++) {
    if (!lab[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = sp.tri[f * 3 + k];
      if (used[v] < 0) { used[v] = pos.length / 3; const lift = onLine[v] ? 0 : lift0; for (let j = 0; j < 3; j++) { pos.push(sp.pos[v * 3 + j] + vn[v * 3 + j] * lift); nrm.push(vn[v * 3 + j]); } }
      idx.push(used[v]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g.setIndex(idx);
  const mesh = new THREE.Mesh(g, null); mesh.raycast = () => {}; mesh.frustumCulled = false; mesh.userData.sharedGeometry = true;
  pathArea.mesh = mesh;
  // the lines exactly as they will be cut
  const ll = 0; // drawn without depth test, like the strokes of a single path
  pathArea.lines = sp.loops.map((lp) => lp.map((v) => [sp.pos[v * 3] + vn[v * 3] * ll, sp.pos[v * 3 + 1] + vn[v * 3 + 1] * ll, sp.pos[v * 3 + 2] + vn[v * 3 + 2] * ll]));
  scheduleHiPreview(part, T, key);
  return mesh;
}
// Exact preview on the original. The preview above is built on the working mesh and fast; once the edits have paused
// the worker makes the same transfer to the original as the cut will, and the coloured area and the lines are
// swapped for the result. Until then (or if it fails, or memory is short) the quick preview stays.
const HI_IDLE_MS = 600;
let hiTimer = 0, hiGen = 0;
export function cancelHiPreview() { hiGen++; clearTimeout(hiTimer); cancelPreviewJobs(); }
function scheduleHiPreview(part, T, key) {
  if (window.__noHiPreview || !part.hi || !part.hi.mesh) return;
  const gen = hiGen;
  hiTimer = setTimeout(() => runHiPreview(part, T, key, gen), HI_IDLE_MS);
}
async function runHiPreview(part, T, key, gen) {
  const live = () => gen === hiGen && !state.working && pathArea && pathArea.key === key && state.parts[reg.partIdx] === part && state.mode === 'region';
  if (!live()) return;
  const t0 = performance.now();
  try {
    const job = regionJobBase(part, T, { pos: T.pos, tri: T.tri }), h = hiArrays(part);
    const r = await workerCallPreview({ job: 'hiPreview', ...job, hi: { pos: h.pos, tri: h.tri } });
    window.__hiPreviewLast = { ms: Math.round(performance.now() - t0), worker: r.ms, tris: r.tris, mode: r.mode, rough: r.rough, none: !!r.none };
    if (r.none || !live()) return;
    const t1 = performance.now();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(r.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(r.nrm, 3)); g.setIndex(new THREE.BufferAttribute(r.idx, 1));
    const mesh = new THREE.Mesh(g, null); mesh.raycast = () => {}; mesh.frustumCulled = false; mesh.userData.sharedGeometry = true;
    if (pathArea.mesh) pathArea.mesh.geometry.dispose();
    pathArea.mesh = mesh;
    pathArea.lines = r.lines.map((a) => { const l = []; for (let i = 0; i < a.length; i += 3) l.push([a[i], a[i + 1], a[i + 2]]); return l; });
    pathArea.note = r.rough ? 'rough' : null; pathArea.rough = r.rough; pathArea.hi = true;
    updatePlanePreview();
    window.__hiPreviewLast.swap = Math.round(performance.now() - t1);
  } catch (e) { /* stays with the quick preview */ }
}

// A hint for the status line when the path line could not be followed exactly everywhere
export function pathPreviewNote() {
  if (!pathArea || !(pathOp() || pathOpsAll())) return '';
  if (pathArea.note === 'rough') return tln(pathArea.rough, 'An einer Stelle lässt sich die Linie nicht über die Fläche verfolgen (z. B. über eine scharfe Kante), dort folgt sie den Dreieckskanten. Einen Punkt dort verschieben oder einfügen.', 'An {n} Stellen lässt sich die Linie nicht über die Fläche verfolgen (z. B. über eine scharfe Kante), dort folgt sie den Dreieckskanten. Einen Punkt dort verschieben oder einfügen.');
  if (pathArea.note === 'loop') return tl('Die Linie kreuzt sich an einer Stelle selbst, die kleine Schlaufe dort wird weggelassen.');
  if (pathArea.note === 'fail') return tl('Die Linie kreuzt sich selbst oder eine andere Linie, die Vorschau zeigt sie deshalb nur ungefähr. Einen Punkt in der Nähe der Kreuzung verschieben.');
  return '';
}
// For tests: is the selection shown exactly along the path lines, and with how many lines
// Test helper: the lines of the exact path preview (points along each line)
export const pathPreviewLines = () => (pathArea && pathArea.lines ? pathArea.lines : null);
export const pathPreviewState = () => ({ hi: !!(pathArea && pathArea.hi), exact: !!(pathArea && pathArea.mesh && previewGroup.children.includes(pathArea.mesh)), lines: pathArea && pathArea.lines ? pathArea.lines.length : 0, note: pathArea ? pathArea.note : null });
// Test helper: how far the shown area and lines lie from the surface of the original (largest distance of sampled
// points), so a preview that sits on the working mesh instead is caught
export function pathPreviewOffOriginal() {
  const part = state.parts[reg.partIdx], h = part && part.hi && part.hi.mesh;
  if (!h || !pathArea || !pathArea.mesh || !pathArea.lines) return null;
  const P = h.pos, I = h.tri, nT = I.length / 3, pt = (v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  let el = 0; const n0 = Math.min(nT, 3000); for (let f = 0; f < n0; f++) { const a = pt(I[f * 3]), b = pt(I[f * 3 + 1]); el += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
  const cs = (el / n0) * 4, key = (x, y, z) => x + ',' + y + ',' + z, grid = new Map(), cell = (c) => Math.floor(c / cs);
  for (let f = 0; f < nT; f++) { const a = I[f * 3], b = I[f * 3 + 1], c = I[f * 3 + 2]; const k = key(cell((P[a * 3] + P[b * 3] + P[c * 3]) / 3), cell((P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3), cell((P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3)); let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(f); }
  const dist = (q) => {
    let best = Infinity; const cx = cell(q[0]), cy = cell(q[1]), cz = cell(q[2]);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const f of grid.get(key(cx + dx, cy + dy, cz + dz)) || []) { const d = pointTri2(q, pt(I[f * 3]), pt(I[f * 3 + 1]), pt(I[f * 3 + 2])); if (d < best) best = d; }
    return Math.sqrt(best);
  };
  let lineMax = 0, blueMax = 0, nl = 0, nb = 0;
  for (const l of pathArea.lines) { const st = Math.max(1, Math.floor(l.length / 150)); for (let i = 0; i < l.length; i += st) { lineMax = Math.max(lineMax, dist(l[i])); nl++; } }
  const bp = pathArea.mesh.geometry.attributes.position, st = Math.max(1, Math.floor(bp.count / 300));
  for (let i = 0; i < bp.count; i += st) { blueMax = Math.max(blueMax, dist([bp.getX(i), bp.getY(i), bp.getZ(i)])); nb++; }
  return { lineMax, blueMax, nl, nb, hi: !!pathArea.hi };
}
export function renderRegionPreview() {
  const part = state.parts[reg.partIdx];
  if (!part || !part.topo) return;
  const T = part.topo, off = part.mesh.position;
  const s = C.bbox(part.m).size; const rMark = Math.max(0.4, Math.hypot(...s) / 320);
  for (const sd of reg.tool === 'auto' ? reg.seeds : []) {
    const mk = screenDot([0, 0, 0], sd.label ? 0x22c55e : 0xef4444, 9);
    mk.position.set(...sd.p).add(off); mk.renderOrder = 12; previewGroup.add(mk);
  }
  if (lassoLike(reg.tool)) drawLasso(part, T, off, rMark);
  if (!reg.lab) return;
  // Colour the selected area
  // Smooth-shaded and slightly lifted above the surface, so it stays visible above the finer original
  // The area is a fixed mesh uploaded to the GPU only once; per frame only opacity and the triangle list change.
  const pop = pathOp(), pops = pop ? [pop] : pathOpsAll(), pm = pops && !(brush.active && brush.part === reg.partIdx) ? pathAreaMesh(part, T, pops) : null;
  const multiLines = pm && !pop && pathArea && pathArea.lines;
  if (pm) {
    if (activeOverlay) activeOverlay.mesh.visible = false;
    pm.material = new THREE.MeshStandardMaterial({ color: 0x38d6ff, emissive: 0x0a4a5c, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
    pm.position.copy(off); previewGroup.add(pm);
  }
  const ov = regionOverlay(part, T);
  const exIn = !pm && !window.__noExactBrush ? exactInputs(T) : null;
  let w = selectionField(T, exIn ? exIn.base : null), ex = null;
  if (exIn) { try { ex = exactBrush(part, T, exIn); } catch (e) { console.warn('exact brush preview failed', e); ex = null; w = selectionField(T); } }
  if (ex && ex.mesh) {
    ex.mesh.material = new THREE.MeshStandardMaterial({ color: 0x38d6ff, emissive: 0x0a4a5c, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
    ex.mesh.position.copy(off); previewGroup.add(ex.mesh);
  }
  const nV = w.length, col = ov.col.array, idx = ov.idx.array;
  for (let v = 0; v < nV; v++) col[v * 4 + 3] = Math.round(Math.min(1, Math.max(0, w[v])) * 255);
  let n = 0;
  const skip = ex ? ex.zone : null;
  for (let f = 0; f < T.nT; f++) { if (skip && skip[f]) continue; const a = T.tri[f * 3], b = T.tri[f * 3 + 1], c = T.tri[f * 3 + 2]; if (w[a] > 0.02 || w[b] > 0.02 || w[c] > 0.02) { idx[n++] = a; idx[n++] = b; idx[n++] = c; } }
  ov.col.needsUpdate = true;
  ov.idx.clearUpdateRanges(); ov.idx.addUpdateRange(0, Math.max(1, n)); ov.idx.needsUpdate = true;
  ov.g.setDrawRange(0, n);
  ov.mesh.position.copy(off); ov.mesh.visible = n > 0 && !pm;
  // Separation lines just above the surface
  const lift = T.refLen * 0.6;
  const hasBrush = reg.ops.some((o) => o.kind === 'brush');
  // The stub of a straight cut below its line, drawn for every kind of selection (also the brush, which draws its
  // own edge line): through the model; in the glass view (stub settings open) solid and shaded with its handles
  const drawSunkStub = (fc) => {
    const segs = (arr, mat, order) => { const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(arr, 3)); const l = new THREE.LineSegments(g2, mat); l.position.copy(off); l.renderOrder = order; previewGroup.add(l); };
    // The stub lies inside the model and is drawn through it: a faint body for direction and length, its end
    // and edges, and in front the outline where it enters the rest (the size of the receptacle), so it can be
    // judged against the line around it
    const n0 = previewGroup.children.length, ghost = stubGhostWanted();
    if (fc.flushSolid) {
      const g3 = new THREE.BufferGeometry(); g3.setAttribute('position', new THREE.BufferAttribute(fc.flushSolid, 3)); g3.computeVertexNormals();
      // in the glass view (stub settings open) the stub is drawn solid and shaded
      const sm = new THREE.Mesh(g3, ghost ? new THREE.MeshLambertMaterial({ color: 0xff8c1a, emissive: 0x552200, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: THREE.DoubleSide }) : new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
      sm.position.copy(off); sm.renderOrder = ghost ? 20 : 10; sm.userData.stubBody = true; previewGroup.add(sm);
      if (ghost) setStubGhost(true);
    }
    segs(fc.flushLine, new THREE.LineBasicMaterial({ color: 0xffb347, depthTest: false, transparent: true, opacity: 0.7 }), 10);
    if (fc.flushTop) segs(fc.flushTop, new THREE.LineBasicMaterial({ color: 0xffd27a, depthTest: false }), 11);
    // a rectangle stub gets handles; its body and edges follow a drag at once
    if (ghost && fc.flushSolid) addStubHandle(fc.flush, off, previewGroup.children.slice(n0));
  };
  if (hasBrush) {
    // With the brush: show the line where the round edge really lies (across the triangles)
    const vn = topoNormals(T), seg = R.isoSegments(T, w, 0.5, skip), nx = ex ? ex.line.length : 0, arr = new Float32Array(seg.length * 3 + nx);
    seg.forEach((p, i) => { const a = p[3], b = p[4]; for (let k = 0; k < 3; k++) arr[i * 3 + k] = p[k] + (vn[a * 3 + k] + vn[b * 3 + k]) * 0.5 * lift; });
    if (nx) arr.set(ex.line, seg.length * 3);
    const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const l = new THREE.LineSegments(g2, new THREE.LineBasicMaterial({ color: 0xffffff })); l.position.copy(off); l.renderOrder = 9; previewGroup.add(l);
    if (reg.plan) reg.plan.caps.forEach((fc, li) => { if (fc && fc.flushLine && fc.flush && fc.flush.sunk && capTypeAt(li) !== 'insert' && stubOn(fc, li)) drawSunkStub(fc); });
  } else if (pathOnly()) {
    // A line drawn with the path tool alone: show its strokes exactly as they will be cut
    const L = reg.lasso, n = L.pts.length;
    L.segs.forEach((sg, i) => { if (sg && L.nrm[i]) previewGroup.add(strokeLines(T, L.pts[i].p, L.pts[(i + 1) % n].p, L.nrm[i], sg, off, 0xffffff, 9)); });
  } else if (reg.plan) reg.plan.loops.forEach((loop, li) => {
    const vn = topoNormals(T);
    // Flush cut: the edge is where the model crosses the support surface, not the line itself
    const fc = reg.plan.caps[li];
    if (fc && fc.flushLine && capTypeAt(li) !== 'insert' && (!fc.flush.sunk || stubOn(fc, li))) {
      const sunk = fc.flush && fc.flush.sunk;
      const segs = (arr, mat, order) => { const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(arr, 3)); const l = new THREE.LineSegments(g2, mat); l.position.copy(off); l.renderOrder = order; previewGroup.add(l); };
      if (!sunk) segs(fc.flushLine, new THREE.LineBasicMaterial({ color: 0xffffff }), 9);
      else drawSunkStub(fc);
      if (!sunk) return; // sunk: the line itself stays the visible seam and is drawn as well
    }
    if (pathStrokes()) {
      // sunk stub with a path line: the visible seam is the drawn strokes themselves
      if (li === 0) { const L = reg.lasso, n = L.pts.length; L.segs.forEach((sg, i) => { if (sg && L.nrm[i]) previewGroup.add(strokeLines(T, L.pts[i].p, L.pts[(i + 1) % n].p, L.nrm[i], sg, off, 0xffffff, 9)); }); }
      return;
    }
    if (multiLines) {
      // several paths: the lines on the split surface instead of the triangle edges of the plan
      if (li === 0) for (const lp of multiLines) { const l = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(lp.map((q) => new THREE.Vector3(q[0], q[1], q[2]).add(off))), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })); l.renderOrder = 9; previewGroup.add(l); }
      return;
    }
    const Pp = reg.plan.T.pos;
    const pts = loop.map((v) => new THREE.Vector3(Pp[v * 3] + vn[v * 3] * lift, Pp[v * 3 + 1] + vn[v * 3 + 1] * lift, Pp[v * 3 + 2] + vn[v * 3 + 2] * lift).add(off));
    const l = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff }));
    l.renderOrder = 9; previewGroup.add(l);
  });
  // Cut faces and tapered pins
  if (reg.plan) reg.plan.caps.forEach((cap0, i) => {
    // Inserts are built from the line itself, also when the line sits on a support surface
    const cap = cap0.flush && (capTypeAt(i) === 'insert' || (cap0.flush.sunk && !stubOn(cap0, i))) ? R.withoutFlush(cap0) : cap0;
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(capInside(T, reg.plan, cap), 3)); cg.computeVertexNormals();
    // While placing, the cut face is drawn visibly above the model so you can see where you click
    const cm = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: 0x2ee59d, transparent: true, opacity: placing ? 0.9 : 0.75, side: THREE.DoubleSide, depthWrite: false, depthTest: !placing }));
    cm.position.copy(off); cm.renderOrder = placing ? 12 : 8; cm.userData.capIdx = i; previewGroup.add(cm);
    // The stub body already shows the end face
    // With a stub the cut face is the stub, not the cap over the line: on a steep line that cap can bulge out of
    // the surface beside the line and showed there as a green strip that is never cut
    if (!placing && cap.flush && cap.flush.sunk && (cap.flushSolid || !cap.flush.tooSmall)) cm.visible = false;
    const ty = capTypeAt(i);
    if (CONN_TYPES.includes(ty) && !JOINT_TYPES.includes(ty)) {
      const co = capConn(ty, cap);
      for (const pin of capPins(part, cap, co)) {
        const len = co.length;
        const m = new THREE.Mesh(new THREE.CylinderGeometry(co.radius, co.radius, len, 20), new THREE.MeshStandardMaterial({ color: pin.bad ? 0xff4d4d : 0xffffff, emissive: pin.bad ? 0x550000 : 0x444444, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false }));
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...pin.axis));
        const c0 = new THREE.Vector3(...pin.p); if (isPegLike(co.mode)) c0.addScaledVector(new THREE.Vector3(...pin.axis), len / 4);
        m.position.copy(c0).add(off); m.renderOrder = 13; previewGroup.add(m); magnetPair(m, co);
      }
    }
    if (ty === 'insert') {
      // Bottom of the pocket as a line (visible through the model)
      let loops = []; try { loops = R.insertOutline(cap, insOpts()); } catch { loops = []; }
      for (const lp of loops) {
        const l = lineLoop(lp, 0xffb020, off); previewGroup.add(l);
      }
    }
    if (ty === 'plug') {
      const pv = capPreviewCached(T, reg.plan, cap, capOpts());
      // Only show it when the pin sits in the material of the other part (otherwise it cannot fit anyway)
      if (!plugFits(part, pv)) return;
      const fg = new THREE.CylinderGeometry(pv.r1, pv.r0, pv.h, 40, 1);
      const fm = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ color: 0x2ee59d, emissive: 0x0b5d3c, roughness: 0.4, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }));
      fm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...pv.dir));
      fm.position.set(...pv.base).addScaledVector(new THREE.Vector3(...pv.dir), pv.h / 2).add(off);
      fm.renderOrder = 13; previewGroup.add(fm);
    }
  });
}