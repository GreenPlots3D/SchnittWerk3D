// Magnetic lasso for region selection
import * as THREE from 'three';
import * as R from '../region.js';
import { $, state, status } from './context.js';
import { clearRegion, getRegionWorker, recomputeRegion, reg, regionTarget, regionWorkerCall, regionWorkerKey, setRegionWorkerKey, topoOf } from './region-tool.js';
import { pushEdit, restoring, snapEdit, trimHistory, updateUndoButtons } from './history.js';
import { camera, controls, previewGroup, renderer } from './scene.js';
import { meshArrays } from './mesh.js';
import { hitAt } from './pointer.js';
import { clearPreview, updatePlanePreview } from './cut-plane.js';
import { prepInsideGrid, renderRegionPanel, renderRegionPreview, topoNormals } from './region-preview.js';
import { updateHint } from './modes.js';
import { tl } from '../i18n.js';
import { facesCamera, glassHit } from './path-glass.js';
import { pathGlassWanted } from './stub-ghost.js';
import { activateNear, bandRegion, curveDelete, curveInsert, curveMeta, curveRespan, isCurve, otherAnchors } from './wand-path.js';

// Place points on the model; between them the line snaps into the creases (shortest path, creases are cheap).
// Closed, the line becomes the separation line exactly where you want it. Points can be dragged, inserted (click
// on the closed line) and deleted (Alt+click or right-click on the point).
const LASSO_PX = 14;
export function lassoReset() { reg.lasso = { pts: [], segs: [], closed: false, flip: false, op: reg.lasso ? reg.lasso.op : 'add', opRef: -1 }; }
function screenOf(part, p) {
  const v = new THREE.Vector3(...p).add(part.mesh.position).project(camera);
  const r = renderer.domElement.getBoundingClientRect();
  return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height, v.z];
}
function lassoPointAt(part, e) {
  let best = -1, bd = LASSO_PX;
  const curve = isCurve(reg.lasso);
  const glass = pathGlassWanted(), T = glass ? topoOf(part) : null;
  // see-through view: points on the far side cannot be grabbed
  reg.lasso.pts.forEach((q, i) => { if (curve && !q.anchor) return; if (glass && !facesCamera(part, T, q.p, q.v)) return; const s = screenOf(part, q.p); const d = Math.hypot(s[0] - e.clientX, s[1] - e.clientY); if (d < bd) { bd = d; best = i; } });
  return best;
}
// Segment of the line drawn near the mouse (screen distance), or -1; used to insert a point between two others
function lassoSegAt(part, T, e) {
  const L = reg.lasso; let best = -1, bd = LASSO_PX;
  const glass = pathGlassWanted();
  L.segs.forEach((s, i) => {
    if (!s || s.length < 2) return;
    if (glass) { const v = s[s.length >> 1]; if (!facesCamera(part, T, [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]], v)) return; }
    const step = Math.max(1, Math.floor(s.length / 64)), q = [];
    for (let k = 0; k < s.length; k += step) q.push(screenOf(part, [T.pos[s[k] * 3], T.pos[s[k] * 3 + 1], T.pos[s[k] * 3 + 2]]));
    const last = s[s.length - 1]; q.push(screenOf(part, [T.pos[last * 3], T.pos[last * 3 + 1], T.pos[last * 3 + 2]]));
    for (let k = 0; k + 1 < q.length; k++) {
      const a = q[k], b = q[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((e.clientX - a[0]) * dx + (e.clientY - a[1]) * dy) / l2));
      const d = Math.hypot(e.clientX - a[0] - t * dx, e.clientY - a[1] - t * dy);
      if (d < bd) { bd = d; best = i; }
    }
  });
  return best;
}
// Segment i connects point i with point i+1 (closed: the last with the first)
function lassoSegCount() { const n = reg.lasso.pts.length; return reg.lasso.closed ? n : Math.max(0, n - 1); }
// Path tool: a stroke is straight as seen on the screen, like a line in a drawing program. Its plane passes
// through both points and the camera position at the time the newer of the two points was set or moved. Without
// that (no camera stored, or looking along the stroke) the plane stands upright on the surface.
let viewStamp = 0;
export function viewOf(part) { return { eye: part.mesh.worldToLocal(camera.position.clone()).toArray(), t: Date.now() + (++viewStamp % 1000) / 1000 }; }
function strokePlane(T, qa, qb) {
  const q = (qa.t || 0) >= (qb.t || 0) ? qa : qb;
  if (q.eye) {
    const a = new THREE.Vector3(...qa.p), b = new THREE.Vector3(...qb.p), ab = b.clone().sub(a);
    const e = new THREE.Vector3(...q.eye).sub(a.clone().add(b).multiplyScalar(0.5)), c = ab.clone().cross(e);
    if (c.length() > 0.05 * ab.length() * e.length()) { c.normalize(); return [c.x, c.y, c.z, ...qa.p]; }
  }
  return R.pathPlaneNormal(T, qa.v, qb.v, qa.p, qb.p);
}
export function lassoUpdateSegs(T, which = null) {
  const L = reg.lasso, n = L.pts.length, m = lassoSegCount();
  L.segs.length = m;
  // path tool: each stroke keeps to its own plane (normal per stroke, also used on the original and for the cut)
  const path = reg.tool === 'path';
  if (path) { if (!L.nrm) L.nrm = []; L.nrm.length = m; } else L.nrm = null;
  for (let i = 0; i < m; i++) {
    const qa = L.pts[i], qb = L.pts[(i + 1) % n];
    if (path) L.nrm[i] = strokePlane(T, qa, qb);
    if (which && !which.has(i) && L.segs[i]) continue;
    L.segs[i] = R.lassoPath(T, [qa.v, qb.v], false, null, $('lassoFree').checked, path ? [L.nrm[i] || true] : false)[0];
  }
}
function lassoLoop() { const out = []; for (const s of reg.lasso.segs) for (let i = 0; i < s.length - 1; i++) out.push(s[i]); return out; }
// The closed lasso is one step of the shared selection (like a magic wand click or brush stroke): it adds or
// subtracts, and magic wand and brush then keep working on the same selection.
export function lassoRegion(part) {
  const T = topoOf(part), L = reg.lasso;
  const dropOp = () => { if (L.opRef >= 0 && reg.ops[L.opRef] && reg.ops[L.opRef].kind === 'lasso') reg.ops.splice(L.opRef, 1); L.opRef = -1; };
  if (!L.closed || L.pts.length < 3) {
    if (L.opRef >= 0) { dropOp(); recomputeRegion(); } else { renderRegionPanel(); updatePlanePreview(); updateHint(); }
    return;
  }
  // Determine the area inside the line in the worker
  const loop = lassoLoop(), flip = L.flip, seq = ++lassoSeq, line = loop.map((v) => [T.pos[v * 3], T.pos[v * 3 + 1], T.pos[v * 3 + 2]]);
  const pts = L.pts.map((q) => q.p.slice()), opKind = L.op, free = $('lassoFree').checked, straight = reg.tool === 'path' && L.nrm ? L.nrm.map((q) => q && q.slice()) : false, meta = curveMeta(L);
  // the view each point was set from: a path made editable again later gets the same strokes
  const eyes = L.pts.map((q) => (q.eye ? [...q.eye, q.t || 0] : null));
  updatePlanePreview();
  if (meta && bandRegion(T, L, loop, pts, line, straight, meta, eyes)) return;
  lassoFacesBg(part, T, loop, flip, () => seq !== lassoSeq).then((faces) => {
    if (seq !== lassoSeq || state.parts[reg.partIdx] !== part || reg.lasso !== L || !L.closed) return;
    if (!faces) { status(tl('Die Linie trennt nichts ab. Punkte rund um das Teil setzen, das ab soll.'), 'warn'); renderRegionPanel(); updatePlanePreview(); return; }
    const op = { kind: 'lasso', faces, op: opKind, pts, line, flip, free, straight, eyes };
    if (meta) { op.meta = meta; op.src = L.src; }
    if (L.opRef >= 0 && reg.ops[L.opRef] && reg.ops[L.opRef].kind === 'lasso') reg.ops[L.opRef] = op;
    else { reg.ops.push(op); L.opRef = reg.ops.length - 1; }
    recomputeRegion();
  });
}
let lassoSeq = 0;
async function lassoFacesBg(part, T, loop, flip, stale = null) {
  if (getRegionWorker()) {
    try {
      for (let tries = 0; tries < 2; tries++) {
        const msg = { job: 'lassoRegion', key: T.uid, loop: Int32Array.from(loop), flip }, tr = [msg.loop.buffer];
        if (regionWorkerKey !== T.uid || tries) { const a = meshArrays(part.m); msg.lo = a; tr.push(a.pos.buffer, a.tri.buffer); }
        const r = await regionWorkerCall(msg, tr, null, stale);
        if (r.stale) return null;
        setRegionWorkerKey(T.uid);
        if (r.needTopo) continue;
        return r.faces ? Array.from(r.faces) : null;
      }
    } catch (e) { console.warn('Lasso im Hintergrund fehlgeschlagen, rechne hier weiter', e); }
  }
  const lab = R.regionFromLoop(T, loop);
  if (!lab) return null;
  const faces = []; for (let f = 0; f < T.nT; f++) if (lab[f] ? !flip : flip) faces.push(f);
  return faces;
}
export function lassoClick(idx, hit, e) {
  const before = snapEdit(tl('Lasso-Punkt'));
  const commit = (label) => { if (restoring) return; before.label = label; state.history.push(before); state.redo = []; trimHistory(); updateUndoButtons(); };
  if (reg.partIdx !== idx) { regionTarget(idx); lassoReset(); }
  const L = reg.lasso;
  const part = state.parts[idx], T = topoOf(part); prepInsideGrid(part);
  const P = hit.point.clone().sub(part.mesh.position).toArray();
  const at = lassoPointAt(part, e);
  // converted magic wand selection: a click on another of its lines edits that one
  if (at < 0 && reg.tool === 'path' && !(e.altKey || e.button === 2) && lassoSegAt(part, T, e) < 0 && activateNear(part, T, e, screenOf, LASSO_PX)) return;
  if ((e.altKey || e.button === 2) && isCurve(L)) {
    if (at < 0) return;
    commit(tl('Lasso-Punkt löschen'));
    if (curveDelete(T, L, at)) lassoRegion(part); else status(tl('Ein Pfad braucht mindestens drei Punkte.'), 'info');
    return;
  }
  if (e.altKey || e.button === 2) {
    if (at < 0) return;
    commit(tl('Lasso-Punkt löschen'));
    L.pts.splice(at, 1);
    if (L.pts.length < 3) L.closed = false;
    L.segs = []; lassoUpdateSegs(T); lassoRegion(part); return;
  }
  if (!L.closed && at === 0 && L.pts.length >= 3) { commit(tl('Lasso schließen')); L.closed = true; lassoUpdateSegs(T, new Set([L.pts.length - 1])); lassoRegion(part); return; }
  if (at >= 0) return;
  const v = R.nearestVertex(T, P, hit.faceIndex);
  // A click on the drawn line inserts the point there, also while the line is still open
  const onSeg = lassoSegAt(part, T, e);
  if (!L.closed && onSeg >= 0) {
    commit(tl('Lasso-Punkt einfügen'));
    L.pts.splice(onSeg + 1, 0, { p: P, v, ...viewOf(part) });
    L.segs.splice(onSeg + 1, 0, null);
    lassoUpdateSegs(T, new Set([onSeg, onSeg + 1]));
    renderRegionPanel(); updatePlanePreview(); updateHint();
    return;
  }
  commit(L.closed ? tl('Lasso-Punkt einfügen') : tl('Lasso-Punkt'));
  if (!L.closed) {
    L.pts.push({ p: P, v, ...viewOf(part) }); lassoUpdateSegs(T, new Set([L.pts.length - 2]));
    renderRegionPanel(); updatePlanePreview(); updateHint();
    status(L.pts.length < 3 ? tl('Weitere Punkte entlang der gewünschten Schnittlinie setzen.') : tl('Zum Schließen auf den ersten Punkt klicken oder Enter drücken.'), 'info');
    return;
  }
  // Closed: insert a new point into the segment under the mouse, else into the nearest one
  let bi = onSeg, bd = onSeg >= 0 ? -1 : Infinity;
  if (bd > 0) L.segs.forEach((s, i) => { for (let k = 0; k < s.length; k += Math.max(1, s.length >> 5)) { const q = s[k]; const d = Math.hypot(T.pos[q * 3] - P[0], T.pos[q * 3 + 1] - P[1], T.pos[q * 3 + 2] - P[2]); if (d < bd) { bd = d; bi = i; } } });
  if (isCurve(L)) { curveInsert(T, L, bi, P, v, viewOf(part)); lassoRegion(part); return; }
  L.pts.splice(bi + 1, 0, { p: P, v, ...viewOf(part) });
  L.segs.splice(bi + 1, 0, null);
  lassoUpdateSegs(T, new Set([bi, bi + 1]));
  lassoRegion(part);
}
export function lassoClose() {
  const L = reg.lasso, part = state.parts[reg.partIdx];
  if (!part || L.closed || L.pts.length < 3) return false;
  pushEdit(tl('Lasso schließen'));
  L.closed = true; lassoUpdateSegs(topoOf(part), new Set([L.pts.length - 1])); lassoRegion(part); return true;
}
export function lassoUndoPoint() {
  const L = reg.lasso, part = state.parts[reg.partIdx];
  if (!part || !L.pts.length) return;
  if (isCurve(L)) { status(tl('Punkte eines umgewandelten Pfads mit Alt + Klick löschen, Strg+Z macht Schritte rückgängig.'), 'info'); return; }
  pushEdit(tl('Lasso-Punkt zurück'));
  if (L.closed) L.closed = false; else L.pts.pop();
  lassoUpdateSegs(topoOf(part)); lassoRegion(part);
}
// Dragging a point
export const lassoDrag = { i: -1, raf: 0, ev: null };
export function lassoDown(e) {
  if (e.button !== 0 || e.altKey) return false;
  const part = state.parts[reg.partIdx]; if (!part) return false;
  const i = lassoPointAt(part, e); if (i < 0) return false;
  lassoDrag.i = i; lassoDrag.at = [e.clientX, e.clientY]; lassoDrag.moved = false; lassoDrag.snap = snapEdit(tl('Lasso-Punkt verschieben')); controls.enabled = false; return true;
}
export function lassoMove(e) {
  // a press on a point only becomes a drag once the mouse really moves (a plain click on the first point closes)
  if (!lassoDrag.moved && Math.hypot(e.clientX - lassoDrag.at[0], e.clientY - lassoDrag.at[1]) <= 4) return;
  lassoDrag.moved = true;
  lassoDrag.ev = e;
  if (lassoDrag.raf) return;
  lassoDrag.raf = requestAnimationFrame(() => {
    lassoDrag.raf = 0;
    const part = state.parts[reg.partIdx], hit = pathGlassWanted() ? glassHit(lassoDrag.ev) : hitAt(lassoDrag.ev);
    if (!part || !hit || hit.object.userData.index !== reg.partIdx) return;
    const T = topoOf(part), L = reg.lasso, i = lassoDrag.i, n = L.pts.length;
    const P = hit.point.clone().sub(part.mesh.position).toArray();
    const was = L.pts[i];
    L.pts[i] = { p: P, v: R.nearestVertex(T, P, hit.faceIndex), ...viewOf(part), ...(was.anchor ? { anchor: true, sharp: !!was.sharp, hand: true } : {}) };
    const ch = (was.anchor && curveRespan(T, L, i)) || new Set([i, (i - 1 + n) % n].filter((k) => k < lassoSegCount()));
    lassoUpdateSegs(T, ch);
    clearPreview(); renderRegionPreview();
  });
}
export function lassoUp() {
  const i = lassoDrag.i;
  controls.enabled = true; lassoDrag.i = -1;
  if (!lassoDrag.moved) {
    // a click without moving: on the first point of an open line it closes the line, otherwise nothing changes
    lassoDrag.snap = null;
    if (lassoDrag.raf) { cancelAnimationFrame(lassoDrag.raf); lassoDrag.raf = 0; }
    if (i === 0 && !reg.lasso.closed && reg.lasso.pts.length >= 3) lassoClose();
    return;
  }
  if (lassoDrag.snap) { state.history.push(lassoDrag.snap); state.redo = []; trimHistory(); updateUndoButtons(); lassoDrag.snap = null; }
  if (lassoDrag.raf) { cancelAnimationFrame(lassoDrag.raf); lassoDrag.raf = 0; }
  const part = state.parts[reg.partIdx]; if (part) lassoRegion(part);
}
let dotTex = null;
// A round dot of fixed screen size (pixels) at a point: does not grow with the model or the zoom
export function screenDot(p, color, size) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, map: dotTexture(), alphaTest: 0.5, transparent: true, depthTest: false }));
}
function dotTexture() {
  if (dotTex) return dotTex;
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath(); g.arc(16, 16, 14, 0, Math.PI * 2); g.fill();
  dotTex = new THREE.CanvasTexture(c); return dotTex;
}
function smoothPath(pts, it = 8) {
  let a = pts;
  for (let k = 0; k < it; k++) a = a.map((p, i) => (i === 0 || i === a.length - 1 ? p : p.clone().multiplyScalar(0.5).addScaledVector(a[i - 1], 0.25).addScaledVector(a[i + 1], 0.25)));
  return a;
}
export function drawLasso(part, T, off, r) {
  const L = reg.lasso; if (!L.pts.length) return;
  const vn = topoNormals(T), lift = T.refLen * 0.8;
  // Closed, the preview shows the real separation line (white); open, the snapped line, slightly smoothed
  // (path tool: exactly where the stroke's plane crosses the surface, like the cut will be)
  if (!L.closed) L.segs.forEach((s, i) => {
    if (!s) return;
    const nr = L.nrm && L.nrm[i];
    if (nr) { previewGroup.add(strokeLines(T, L.pts[i].p, L.pts[i + 1].p, nr, s, off, 0xffd23f, 14)); return; }
    const pts = smoothPath(s.map((v) => new THREE.Vector3(T.pos[v * 3] + vn[v * 3] * lift, T.pos[v * 3 + 1] + vn[v * 3 + 1] * lift, T.pos[v * 3 + 2] + vn[v * 3 + 2] * lift)), 6).map((p) => p.add(off));
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffd23f, depthTest: false }));
    l.renderOrder = 14; previewGroup.add(l);
  });
  // Points as small round dots of fixed screen size (they do not grow with zoom and do not hide the line)
  const curve = isCurve(L);
  const others = otherAnchors();
  if (others.length) { const mk = screenDot(others, 0xc9a227, 5); mk.position.copy(off); mk.renderOrder = 15; previewGroup.add(mk); }
  L.pts.forEach((q, i) => {
    if (curve && !q.anchor) return;
    const first = i === 0 && !L.closed;
    // lifted like the line, so the dot sits on it
    // (path tool: the strokes are drawn on the surface itself, so the dots stay there too)
    const v = q.v, lp = v >= 0 && !L.nrm ? [q.p[0] + vn[v * 3] * lift, q.p[1] + vn[v * 3 + 1] * lift, q.p[2] + vn[v * 3 + 2] * lift] : q.p;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    const mk = new THREE.Points(g, new THREE.PointsMaterial({ color: first ? 0xff7a1a : 0xffd23f, size: first ? 10 : 7, sizeAttenuation: false, map: dotTexture(), alphaTest: 0.5, transparent: true, depthTest: false }));
    mk.position.copy(off); mk.renderOrder = 15; previewGroup.add(mk);
  });
}
// The crossing of a stroke with the surface only changes when the stroke does: cached while points are dragged
const strokeCache = new Map();
export function strokeLines(T, a, b, nr, verts, off, color, order) {
  const key = [T.uid, ...a, ...b, ...nr].join(',');
  let arr = strokeCache.get(key);
  if (!arr) { arr = R.strokeCurve(T, a, b, nr, verts, 0); if (strokeCache.size > 400) strokeCache.clear(); strokeCache.set(key, arr); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false })); l.position.copy(off); l.renderOrder = order; return l;
}
export function syncLassoOpButtons() { document.querySelectorAll('[data-lassoop]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lassoop === reg.lasso.op))); }

// Wire up event handlers and initial state; called once from app.js
export function setupLasso() {
  lassoReset();
  document.querySelectorAll('[data-lassoop]').forEach((b) => (b.onclick = () => {
    pushEdit(tl('Lasso-Modus')); reg.lasso.op = b.dataset.lassoop; syncLassoOpButtons();
    const part = state.parts[reg.partIdx]; if (part && reg.lasso.closed) lassoRegion(part);
  }));
  $('lassoFlip').onclick = () => { pushEdit(tl('Seite tauschen')); reg.lasso.flip = !reg.lasso.flip; const part = state.parts[reg.partIdx]; if (part) lassoRegion(part); };
  $('lassoUndo').onclick = lassoUndoPoint;
  $('lassoClear').onclick = () => { pushEdit(tl('Lasso neu')); lassoReset(); reg.wandPath = null; clearRegion(); updatePlanePreview(); updateHint(); };
}
