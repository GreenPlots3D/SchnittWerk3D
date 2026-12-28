// Part meshes in the scene, exploded view, print-plate layout and camera framing
import * as THREE from 'three';
import * as C from '../core.js';
import * as J from '../joints.js';
import { $, fmt, state, status } from './context.js';
import { asug, autoPartsStale, renderAutoPanel } from './region-tool.js';
import { ensureSeams, joint, jointShow, seamsMissing, seamsOf } from './joint-tool.js';
import { chop, chopClear } from './split.js';
import { camera, controls, grid, requestRender, world } from './scene.js';
import { geomFromArrays, geomFromManifold, hiArrays, meshArrays } from './mesh.js';
import { addPaintOverlay } from './paint.js';
import { handMark } from './hand-tool.js';
import { xfAdjust, xfm } from './transform.js';
import { pullArrowsSync } from './pull-arrow.js';
import { partLabelsSync } from './part-labels.js';
import { freeDirections, pickRoot } from '../explode-tree.js';
import { cur, partYaw, yawBox } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { getWorker } from './workers.js';
import { tl, tln } from '../i18n.js';

// Build the mesh for one part (separate function so cuts can do it part by part with pauses)
export function buildPartMesh(p) {
  if (p.mesh) return;
  const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide });
  const hiA = hiArrays(p);
  p.mesh = new THREE.Mesh(hiA ? geomFromArrays(hiA, true, p._disp) : p._disp ? geomFromArrays(p.m, false, p._disp) : geomFromManifold(p.m), mat); p._disp = null;
  if (hiA) { const la = meshArrays(p.m), pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(la.pos, 3)); pg.setIndex(new THREE.BufferAttribute(la.tri, 1)); p.pick = new THREE.Mesh(pg, new THREE.MeshBasicMaterial()); p.pick.visible = false; }
  addPaintOverlay(p);
  const b = C.bbox(p.m);
  p.center = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}
export function rebuildMeshes() {
  if (chop.part && !state.parts.includes(chop.part)) chopClear();
  world.clear();
  world.add(plateGroup); // clear() also removes the plate outlines
  state.parts.forEach((p, i) => {
    buildPartMesh(p);
    p.mesh.userData.index = i;
    if (p.pick) { p.pick.userData.index = i; world.add(p.pick); }
    p.mesh.material.emissive = new THREE.Color(i === state.selected && state.parts.length > 1 ? 0x222222 : 0x000000);
    p.mesh.material.opacity = 1;
    world.add(p.mesh);
  });
  applyExplode();
  handMark();
  if (state.mode === 'joint' && joint.a >= 0) jointShow();
  if (asug.partIdx >= 0 && autoPartsStale()) renderAutoPanel();
}

// Exploded view: distance in mm, selectable direction.
// cut - each part moves away from its neighbour perpendicular to its cut face (the largest part stays put, parts
// further out move further, so chains like head-neck-torso stay separated)
// axis - like cut, but every cut face pulls along the nearest main axis (a hat goes up, an eye or a beak goes
// forward, a tail goes back), so pieces leave in a direction that is easy to read
// center - away from the model centre
// up - stacked, upward only
// flat - horizontally away from the centre only
// In addition each part can be moved by hand (Ctrl + drag, Ctrl + double-click resets).
export let explodeCache = { key: '', dirs: null };
// Directions a part can be given by hand: along an axis of the model (the sign follows the automatic direction)
export const DIR_AXES = [null, [1, 0, 0], [0, 1, 0], [0, 0, 1]];
export const DIR_NAMES = ['automatisch', 'zur Seite', 'nach vorn', 'nach oben'];
// Nearest main axis (signed) when the direction clearly points along one; oblique directions stay as they are
// Direction a part comes off a cut face. With a stub or insert exactly along its axis (also when it is tilted),
// otherwise like a mould; in axis mode a free face snaps to the nearest main axis.
function pullOf(cap, mode, partner) {
  const d0 = J.capPullDir(cap), plug = J.capPlugDir(cap, d0);
  const mark = (v, sure) => { if (v) v.sure = sure; return v; };
  if (plug) { plug.plug = !plug.loose; return mark(plug, true); }
  // the other side of the same seam sees the same stub from its socket
  const p = partner && J.capPlugDir(partner); if (p) { const r = p.map((x) => -x); r.plug = !p.loose; return mark(r, true); }
  if (mode !== 'axis') return mark(d0, false);
  const r = snapToAxis(d0);
  return mark(r, r !== d0);
}
// The cap of the same seam seen from the other part (nearest by centre)
function partnerCap(i, s) {
  let best = null, bd = Infinity;
  for (const t of seamsOf(s.b)) { if (t.b !== i) continue; const d = Math.hypot(t.cap.center[0] - s.cap.center[0], t.cap.center[1] - s.cap.center[1], t.cap.center[2] - s.cap.center[2]); if (d < bd) { bd = d; best = t.cap; } }
  return best;
}
function snapToAxis(d) {
  let k = 0; for (let j = 1; j < 3; j++) if (Math.abs(d[j]) > Math.abs(d[k])) k = j;
  if (Math.abs(d[k]) < 0.85) return d;
  const r = [0, 0, 0]; r[k] = Math.sign(d[k]); return r;
}
// "Together" view: everything at its assembled place for a quick comparison; any change of the explosion ends it
export let explodeTogether = false;
export function setExplodeTogether(v) {
  explodeTogether = !!v;
  const b = $('explodeToggle'); if (b) { b.textContent = tl(explodeTogether ? 'Auseinander' : 'Zusammen'); b.setAttribute('aria-pressed', explodeTogether ? 'true' : 'false'); }
}
function explodeDirs(mode) {
  const key = mode + '|' + state.parts.map((p) => p.m.numTri() + ':' + (p.center || []).join(',') + ':' + (p.dirMode || 0)).join(';');
  if (explodeCache.key === key) return explodeCache.dirs;
  const n = state.parts.length, c = state.modelCenter;
  const dirs = state.parts.map(() => [0, 0, 0]);
  const cutLike = mode === 'axis';
  if (cutLike && n > 1 && seamsMissing().length && getWorker()) {
    // Seams still missing: search in the worker, show collapsed meanwhile, then redistribute
    const pr = ensureSeams(); if (pr) pr.then(() => { explodeCache.key = null; applyExplode(); updatePlanePreview(); });
    return dirs;
  }
  if (cutLike && n > 1) {
    // The parts form a tree: starting from the part that stays put, the largest cut face to a part not yet placed
    // decides which part comes next, and that part leaves its parent by exactly one unit along the direction of that
    // face. What is attached to a part (eyes on a head, a pupil on an eye) therefore moves with it and keeps its own
    // direction relative to it; seams that close a loop do not take part.
    const vol = state.parts.map((p) => p.m.volume());
    // The part that stays put: the lowest of the large ones (a base or the feet), so that a new cut never makes the
    // whole figure shift because another part became the largest
    const root = pickRoot(state.parts.map((p, i) => { const b = C.bbox(p.m); return { min: b.min, max: b.max, vol: vol[i] }; }));
    const placed = new Array(n).fill(false); placed[root] = true; dirs[root] = [0, 0, 0];
    // Each part's own step relative to its parent: the pull handle and the parts attached to it use this
    const own = [], parent = new Array(n).fill(-1), order = []; dirs.own = own; dirs.parent = parent;
    const edges = [];
    state.parts.forEach((A, i) => { for (const s of seamsOf(i)) edges.push({ i, j: s.b, area: s.cap.area, n: () => pullOf(s.cap, mode, partnerCap(i, s)) }); });
    // Choose the parent by seam size. A seam whose direction is only a guess does not outrank a clear one by size alone,
    // and a part that continues straight along the way its neighbour came off (a stub tip reaching through that neighbour
    // into the next part) hangs on that neighbour rather than on the part behind it.
    for (const q of edges) { const v = q.n(); q.rank = q.area * (v && v.sure === false ? 0.4 : 1); }
    edges.sort((a, b) => b.rank - a.rank);
    const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
    for (let left = n - 1; left > 0; left--) {
      // a face whose direction cannot be worked out is left out
      let e = null, d = null, best = 0;
      for (const q of edges) {
        if (!placed[q.i] || placed[q.j] || q.bad) continue;
        const v = q.n(); if (!(v && v.every(Number.isFinite) && Math.hypot(...v) > 1e-6)) { q.bad = true; continue; }
        const o = own[q.i], inline = o && unit(o).reduce((t, x, k) => t + x * unit(v)[k], 0) > 0.9;
        const r = q.rank * (inline ? 2 : 1);
        if (r > best) { best = r; e = q; d = v; }
      }
      if (!e) break;
      dirs[e.j] = [0, 1, 2].map((k) => dirs[e.i][k] + d[k]); placed[e.j] = true; own[e.j] = d; parent[e.j] = e.i; order.push(e.j);
    }
    const recompute = () => { for (const j of order) dirs[j] = [0, 1, 2].map((k) => dirs[parent[j]][k] + own[j][k]); };
    freeDirections(n, edges, parent, own, state.parts, mode === 'axis' ? snapToAxis : null);
    recompute();
    // A direction the user chose for a part (double click on its handle) replaces the automatic one; what hangs on the
    // part keeps its own step relative to it
    if (state.parts.some((p, j) => p.dirMode && parent[j] >= 0)) {
      state.parts.forEach((p, j) => {
        if (!p.dirMode || parent[j] < 0) return;
        const ax = DIR_AXES[p.dirMode], k = ax.findIndex((x) => x), auto = own[j];
        let sg = Math.abs(auto[k]) > 0.1 ? Math.sign(auto[k]) : Math.sign(((p.center || c)[k] - (state.parts[parent[j]].center || c)[k]) || 1);
        own[j] = ax.map((x) => x * sg);
      });
      recompute();
    }
    const touched = placed;
    for (let i = 0; i < n; i++) if (!touched[i]) dirs[i] = [0, 0, 0];
    // Parts without a cut face to the others: away from the centre
    state.parts.forEach((p, i) => { if (!touched[i] && p.center) { const v = p.center.map((t, k) => t - c[k]); const l = Math.hypot(...v) || 1; dirs[i] = v.map((t) => t / l); } });
  } else {
    const vs = state.parts.map((p) => (p.center || c).map((x, k) => x - c[k]));
    const R = Math.max(1e-9, ...vs.map((v) => Math.hypot(...v)));
    vs.forEach((v, i) => { dirs[i] = v.map((x) => (x / R) * 2); });
    if (n > 1) {
      // A piece cut out of a surface (an insert in an ear, a patch on a shield) lies on the line from the model
      // centre through the part it came from, so moving straight away from the centre slides it along its own cut
      // face and it stays hidden in its pocket. Each part therefore also has to come off its largest cut face
      // towards a bigger part: the movement relative to that part keeps its direction from the centre but gets at
      // least PULL of its length along the face's pull direction.
      if (seamsMissing().length && getWorker()) { const pr = ensureSeams(); if (pr) pr.then(() => { explodeCache.key = null; applyExplode(); updatePlanePreview(); }); }
      else {
        const PULL = 0.7, vol = state.parts.map((p) => p.m.volume());
        const order = state.parts.map((_, i) => i).sort((a, b) => vol[b] - vol[a]);
        for (const i of order) {
          const s = seamsOf(i).find((x) => vol[x.b] > vol[i]); if (!s) continue;
          const nn = pullOf(s.cap, mode).map((x) => -x); // the cap belongs to i and points towards the bigger part
          const rel = dirs[i].map((x, k) => x - dirs[s.b][k]), L = Math.hypot(...rel) || 2 * Math.hypot(...vs[i]) / R || 0.5;
          const along = rel[0] * nn[0] + rel[1] * nn[1] + rel[2] * nn[2];
          if (along >= PULL * L) continue;
          // keep the sideways part, set the part along the pull direction, keep the length
          const side = rel.map((x, k) => x - along * nn[k]), ls = Math.hypot(...side);
          const a = PULL * L, sl = Math.sqrt(Math.max(0, L * L - a * a));
          const nr = side.map((x, k) => (ls > 1e-9 ? (x / ls) * sl : 0) + a * nn[k]);
          dirs[i] = nr.map((x, k) => x + dirs[s.b][k]);
        }
      }
    }
  }
  explodeCache = { key, dirs };
  return dirs;
}
// "On the build plate" view: all parts, unrotated, side by side on plates of build-volume size
const plateGroup = new THREE.Group();
let plateCache = { key: '', lay: null };
// Gap between parts in the plate view; the explode slider edits it while that view is active.
export let plateGap = (() => { try { const v = Number(localStorage.getItem('schnittwerk.plateGap')); return v >= 0 && v <= 40 && localStorage.getItem('schnittwerk.plateGap') !== null ? v : 8; } catch { return 8; } })();
let explodeKeep = 0;
// Bounding box of the rotate-tool preview (rotated about the part centre), so the plate layout uses the new
// footprint.
function xfPreviewBox(p) {
  const key = xfm.q.toArray().join(',') + '|' + p.m.numTri();
  if (xfm.boxKey === key) return xfm.box;
  const P = p.m.pos, c = xfm.c, e = new THREE.Matrix4().makeRotationFromQuaternion(xfm.q).elements;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i] - c[0], y = P[i + 1] - c[1], z = P[i + 2] - c[2];
    const v = [e[0] * x + e[4] * y + e[8] * z + c[0], e[1] * x + e[5] * y + e[9] * z + c[1], e[2] * x + e[6] * y + e[10] * z + c[2]];
    for (let k = 0; k < 3; k++) { if (v[k] < mn[k]) mn[k] = v[k]; if (v[k] > mx[k]) mx[k] = v[k]; }
  }
  xfm.boxKey = key; xfm.box = { min: mn, max: mx, size: [0, 1, 2].map((k) => mx[k] - mn[k]) };
  return xfm.box;
}
// Parts are turned flat on the plate when that is the only way they fit (yaw about the origin). The editing tools
// work in unturned part coordinates, so the part being edited stays unturned in the view (the 3MF still turns
// it).
export function plateYawOf(p, i, forExport = false) {
  if (!forExport) {
    if (state.mode === 'xform' && xfm.idx === i) return 0;
    if (state.mode !== 'hand' && (i === state.selected || (state.mode === 'joint' && (i === joint.a || i === joint.b)))) return 0;
  }
  return partYaw(p).yaw;
}
function plateBoxes() {
  const pv = state.mode === 'xform' && xfm.idx >= 0 && Math.abs(xfm.q.w) < 0.99999 ? xfm.idx : -1;
  return state.parts.map((p, i) => { if (i === pv) return xfPreviewBox(p); const y = plateYawOf(p, i); return y ? yawBox(p, y) : C.bbox(p.m); });
}
export function currentPlateLayout() {
  const bed = [Number($('bvx').value), Number($('bvy').value)];
  const boxes = plateBoxes();
  const key = bed.join(',') + '|' + plateGap + '|' + boxes.map((b) => b.min.concat(b.max).map((v) => v.toFixed(2)).join(',')).join(';');
  const yaws = state.parts.map((p, i) => plateYawOf(p, i));
  if (plateCache.key !== key) {
    const lay = C.plateLayout(boxes, bed, plateGap);
    // Centre plate 1 under the model
    for (const it of lay.items) { it.off[0] -= bed[0] / 2; it.off[1] -= bed[1] / 2; }
    for (const r of lay.rects) { r.x0 -= bed[0] / 2; r.x1 -= bed[0] / 2; r.cx -= bed[0] / 2; r.y0 -= bed[1] / 2; r.y1 -= bed[1] / 2; r.cy -= bed[1] / 2; }
    // A part shown unturned while it is being edited still counts as fitting when it fits turned (as in the 3MF)
    for (const r of lay.rects) if (r.over) r.over = r.parts.some((i) => i >= state.parts.length || !partYaw(state.parts[i]).fits);
    dropCollidingPlateOffsets(lay, boxes);
    plateCache = { key, lay: { ...lay, bed, yaws } };
  }
  return plateCache.lay;
}
// Manual plate positions are offsets from the automatic place. When the layout changes (cut, rotation, other
// printer), a moved part could end up inside another one; such offsets are dropped.
function dropCollidingPlateOffsets(lay, boxes) {
  const rect = (i, withOff) => {
    const b = boxes[i], o = lay.items[i].off, u = withOff && state.parts[i].plateOff ? state.parts[i].plateOff : [0, 0];
    return [b.min[0] + o[0] + u[0], b.min[1] + o[1] + u[1], b.max[0] + o[0] + u[0], b.max[1] + o[1] + u[1]];
  };
  const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  let dropped = 0;
  state.parts.forEach((p, i) => {
    if (!p.plateOff || !lay.items[i]) return;
    const a = rect(i, true);
    if (state.parts.some((q, j) => j !== i && lay.items[j] && hit(a, rect(j, true)))) { p.plateOff = null; dropped++; }
  });
  lay.droppedOffsets = dropped;
}
// Position of a part in the plate view: automatic place plus the manual offset on the plate (x/y only, so a part
// always lies on the plate)
export function platePos(lay, i) {
  const o = lay.items[i].off, u = state.parts[i].plateOff || [0, 0];
  return [o[0] + u[0], o[1] + u[1], o[2]];
}
function drawPlates(lay) {
  plateGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  plateGroup.clear();
  if (!lay) return;
  for (const r of lay.rects) {
    // The plate itself (bed size) in the middle of its slot. A part that is too large for the bed gets a red
    // outline of its footprint around it, so it is obvious that it does not fit.
    const x0 = r.cx - lay.bed[0] / 2, y0 = r.cy - lay.bed[1] / 2, x1 = x0 + lay.bed[0], y1 = y0 + lay.bed[1];
    const col = r.over ? 0xff5a4f : 0x38d6ff;
    // Translucent plate surface plus outline, slightly above the grid so the grid does not hide it
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(lay.bed[0], lay.bed[1]), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide }));
    fill.position.set(r.cx, r.cy, 0.02); fill.renderOrder = -1; plateGroup.add(fill);
    const loop = (a, b, c, d, opacity) => {
      const g = new THREE.BufferGeometry().setFromPoints([[a, b], [c, b], [c, d], [a, d]].map(([x, y]) => new THREE.Vector3(x, y, 0.1)));
      plateGroup.add(new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity })));
    };
    loop(x0, y0, x1, y1, 0.9);
    if (r.over) loop(r.x0, r.y0, r.x1, r.y1, 0.5);
  }
}
export function applyExplode() {
  if (glide.id) { cancelAnimationFrame(glide.id); glide.id = 0; }
  if (!['axis', 'center', 'plate'].includes($('explodeMode').value)) $('explodeMode').value = 'axis'; // directions of older versions
  const gap = Number($('explode').value), mode = $('explodeMode').value;
  // In plate view the slider sets the gap between parts; the explode distance is kept and restored afterwards.
  const ex = $('explode');
  if (mode === 'plate' && (!ex.dataset.plate || ex.max !== '40')) { explodeKeep = Number(ex.value); ex.dataset.plate = '1'; ex.max = 40; ex.value = plateGap; }
  else if (mode !== 'plate' && ex.dataset.plate) { delete ex.dataset.plate; ex.max = explodeMax(); ex.value = explodeKeep; }
  ex.title = mode === 'plate' ? tl('Abstand zwischen den Teilen auf der Druckplatte') : tl('Abstand der Explosion');
  $('explodeVal').textContent = mode === 'plate' ? tl('Abstand {v} mm', { v: fmt(plateGap, 0) }) : fmt(gap, 0) + ' mm';
  ex.disabled = false;
  const lay = mode === 'plate' && state.parts.length ? currentPlateLayout() : null;
  drawPlates(lay);
  const anyPull = state.parts.some((p) => p.pull);
  // The directions are needed at distance 0 too, so that the selected part keeps its handle (cached per layout)
  const dirs = !lay && state.parts.length > 1 ? explodeDirs(mode) : null;
  const moved = state.parts.some((p) => p.userOff || (lay && p.plateOff));
  // Everything already sits in place without "Together" (slider at 0, nothing pulled or moved): the button then pulls
  // the parts apart, so that it works right after opening a file
  const assembled = !explodeTogether && !(gap > 0 || anyPull || moved);
  const tg = $('explodeToggle');
  if (tg) { tg.disabled = !!lay || (assembled && state.parts.length < 2); tg.textContent = tl(explodeTogether || assembled ? 'Auseinander' : 'Zusammen'); }
  const ownOf = (i) => (dirs ? (dirs.own && dirs.own[i]) || dirs[i] : null);
  const sums = [];
  const pullSum = (i) => {
    if (sums[i]) return sums[i];
    const q = state.parts[i], par = dirs && dirs.parent ? dirs.parent[i] : -1, ov = ownOf(i), ol = ov ? Math.hypot(...ov) : 0;
    const out = par >= 0 ? pullSum(par).slice() : [0, 0, 0];
    // A negative pull pushes the part back towards its seat, but never past it
    if (q.pull && ol > 1e-9) { const pl = Math.max(-gap * ol, q.pull); for (let k = 0; k < 3; k++) out[k] += ov[k] / ol * pl; }
    return (sums[i] = out);
  };
  state.parts.forEach((p, i) => {
    if (!p.center || !p.mesh) return;
    p.mesh.visible = !p.hidden && !(chop.part === p && chop.sel >= 0);
    const yaw = lay && lay.yaws ? lay.yaws[i] || 0 : 0;
    for (const o of [p.mesh, p.pick]) if (o) o.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw);
    if (lay) { p.mesh.position.set(...platePos(lay, i)); if (p.pick) p.pick.position.copy(p.mesh.position); return; }
    // "Together" keeps every part in place; the directions are still worked out so that a chosen part has its handle
    const d = dirs && !explodeTogether ? dirs[i] : [0, 0, 0], u = explodeTogether ? [0, 0, 0] : p.userOff || [0, 0, 0];
    // Own pull (set after a cut, dragged at the arrow): extra distance along the part's own direction
    // A negative pull pushes the part back towards its seat, but never past it
    // The pull follows the part's own step relative to its parent (the direction it is put in), not the sum of its
    // parents' steps, and the parts attached to it move along
    const ov = ownOf(i), ol = ov ? Math.hypot(...ov) : 0;
    p._pullDir = ol > 1e-9 ? ov.map((x) => x / ol) : null; p._pullUnit = ol;
    const a = explodeTogether ? [0, 0, 0] : pullSum(i);
    p.mesh.position.set(d[0] * gap + u[0] + a[0], d[1] * gap + u[1] + a[1], d[2] * gap + u[2] + a[2]);
    if (p.pick) p.pick.position.copy(p.mesh.position);
  });
  syncPlaceButtons();
  pullArrowsSync();
  partLabelsSync();
  xfAdjust();
}
// "Back to place" buttons: visible only while parts are moved by hand in the current view
export function syncPlaceButtons() {
  const k = $('explodeMode').value === 'plate' ? 'plateOff' : 'userOff';
  const moved = state.parts.map((p) => !!p[k]);
  const n = moved.filter(Boolean).length;
  const all = $('placesReset'); if (all) { all.disabled = n === 0; all.textContent = ''; all.insertAdjacentHTML('beforeend', '<svg style="width:13px;height:13px;vertical-align:-2px"><use href="#i-undo"/></svg>'); all.append(' ' + (n === 1 ? tl('Teil zurück') : tl('Alle zurück'))); }
  for (const b of document.querySelectorAll('#parts .resetpart')) b.hidden = !moved[Number(b.dataset.i)];
}
// Reach of the slider for all parts together; single parts go further at their arrow
export function explodeMax() { return state.modelDiag ? Math.max(10, Math.round(state.modelDiag * 0.2)) : 50; }

// Box around all visible parts (plate groups included while the plate view is on)
function visibleBounds() {
  const all = new THREE.Box3();
  // Use the part data rather than the display geometry: display meshes may still be filled in the background
  state.parts.forEach((p) => {
    if (p.hidden) return;
    const b = C.bbox(p.m), o = p.mesh ? p.mesh.position : new THREE.Vector3();
    all.expandByPoint(new THREE.Vector3(...b.min).add(o)); all.expandByPoint(new THREE.Vector3(...b.max).add(o));
  });
  if ($('explodeMode').value === 'plate' && plateGroup.children.length) all.expandByObject(plateGroup); // show whole plates
  return all;
}
const fitDistance = (size) => size.length() * 0.5 / Math.sin((camera.fov * Math.PI) / 360) * 1.15;

// Zoom out to the whole figure: same viewing direction, same selection and tool, only the camera distance and
// the orbit centre change (the button next to the view and the Home key)
export function zoomToFit() {
  const all = visibleBounds(); if (all.isEmpty()) return false;
  const size = all.getSize(new THREE.Vector3()), cen = all.getCenter(new THREE.Vector3()), d = fitDistance(size);
  const dir = camera.position.clone().sub(controls.target); if (dir.lengthSq() < 1e-12) dir.set(0.55, -0.75, 0.45);
  camera.position.copy(cen).addScaledVector(dir.normalize(), d);
  controls.target.copy(cen);
  camera.near = d / 100; camera.far = d * 20; camera.updateProjectionMatrix();
  controls.update(); requestRender();
  return true;
}

export function frameCamera() {
  const all = visibleBounds();
  if (all.isEmpty()) return;
  const size = all.getSize(new THREE.Vector3()), cen = all.getCenter(new THREE.Vector3());
  const d = fitDistance(size);
  camera.position.set(cen.x + d * 0.55, cen.y - d * 0.75, cen.z + d * 0.45);
  controls.target.copy(cen);
  camera.near = d / 100; camera.far = d * 20; camera.updateProjectionMatrix();
  grid.position.set(cen.x, cen.y, all.min.z);
  const gs = Math.ceil(Math.max(size.x, size.y) * 2 / 10) * 10 || 200;
  grid.scale.setScalar(gs / 400);
}

// Contour tool: the 3D view looks from the same direction as the drawing, so the preview lines up with the
// drawn line. Orbiting afterwards stays possible.
export function contourCamera(view = state.view) {
  const p = cur(), V = C.viewFrame(view); if (!p || !p.mesh || !V) return;
  const b = C.bbox(p.m), o = p.mesh.position;
  const cen = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2).add(o);
  // fit the bounding sphere into the narrower of the two view directions (the 3D pane is narrow while drawing)
  const ext = (ax) => Math.abs(ax[0]) * b.size[0] + Math.abs(ax[1]) * b.size[1] + Math.abs(ax[2]) * b.size[2];
  const t = Math.tan((camera.fov * Math.PI) / 360), asp = camera.aspect || 1;
  const d = Math.max(ext(V.v) / 2 / t, ext(V.u) / 2 / (t * asp)) * 1.3 + ext(V.w) / 2;
  // straight from above or below is a degenerate orbit pole for a z-up camera: tilt a hair towards -v so that v points up
  const dir = new THREE.Vector3(...V.w).addScaledVector(new THREE.Vector3(...V.v), Math.abs(V.w[2]) > 0.9999 ? -1e-3 * Math.sign(V.w[2]) : 0).normalize();
  camera.position.copy(cen).addScaledVector(dir, d);
  controls.target.copy(cen); controls.update();
}
export function plateStatus() {
  const lay = currentPlateLayout(), over = lay.rects.filter((r) => r.over).length;
  const one = state.parts.length === 1, v = { n: state.parts.length, p: lay.plates, w: lay.bed[0], d: lay.bed[1], gap: fmt(plateGap, 0) };
  let txt = lay.plates === 1
    ? (one ? tl('Das Teil liegt auf der Druckplatte ({w} × {d} mm). So wird es auch als 3MF gespeichert.', v) : tl('Alle {n} Teile liegen auf der Druckplatte ({w} × {d} mm), das größte im Kern, die anderen mit {gap} mm Abstand eng drumherum. Der Regler unten stellt den Abstand ein. So werden sie auch als 3MF gespeichert.', v))
    : (one ? tl('Das Teil liegt auf {p} Druckplatten ({w} × {d} mm). So wird es auch als 3MF gespeichert.', v) : tl('Alle {n} Teile liegen auf {p} Druckplatten ({w} × {d} mm), das größte im Kern, die anderen mit {gap} mm Abstand eng drumherum. Der Regler unten stellt den Abstand ein. So werden sie auch als 3MF gespeichert.', v));
  if (over) txt += ' ' + tln(over, '1 Teil ist größer als die Druckplatte (rot umrandet) und muss vor dem Druck weiter geteilt werden.', '{n} Teile sind größer als die Druckplatte (rot umrandet) und müssen vor dem Druck weiter geteilt werden.');
  if (lay.droppedOffsets) txt += ' ' + tln(lay.droppedOffsets, 'Ein von Hand verschobenes Teil lag jetzt in einem anderen und liegt wieder auf dem automatischen Platz.', '{n} von Hand verschobene Teile lagen jetzt in einem anderen und liegen wieder auf dem automatischen Platz.');
  status(txt, over ? 'warn' : 'info');
}
export function setExplodeCache(v) { explodeCache = v; return v; }

// Wire up event handlers and initial state; called once from app.js
let explodeSaved = 0; // slider value before "together", restored by "apart"
// Smooth move of the parts from the positions they had before a change to the ones applyExplode just set
const glide = { id: 0 };
function glideFrom(prev) {
  if (window.__noExplodeAnim || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  const to = state.parts.map((p) => (p.mesh ? p.mesh.position.clone() : null));
  if (!prev.some((q, i) => q && to[i] && q.distanceToSquared(to[i]) > 1e-6)) return;
  const t0 = performance.now(), D = 280, set = (f) => { state.parts.forEach((p, i) => { if (!p.mesh || !prev[i] || !to[i]) return; p.mesh.position.lerpVectors(prev[i], to[i], f); if (p.pick) p.pick.position.copy(p.mesh.position); }); pullArrowsSync(); partLabelsSync(); xfAdjust(); };
  set(0);
  const step = () => {
    const x = Math.min(1, (performance.now() - t0) / D), f = x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    set(f); glide.id = x < 1 ? requestAnimationFrame(step) : 0;
  };
  glide.id = requestAnimationFrame(step);
}
export function setupView() {
  world.add(plateGroup);
  $('zoomFit3d').onclick = () => { zoomToFit(); };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Home' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea')) return;
    if (zoomToFit()) e.preventDefault();
  });
  $('explode').oninput = () => {
    if ($('explodeMode').value === 'plate') { plateGap = Number($('explode').value); try { localStorage.setItem('schnittwerk.plateGap', String(plateGap)); } catch { /* storage unavailable */ } }
    setExplodeTogether(false); applyExplode(); updatePlanePreview();
  };
  $('explodeToggle').onclick = () => {
    const prev = state.parts.map((p) => (p.mesh ? p.mesh.position.clone() : null));
    // Everything already in place at slider 0 (e.g. right after opening a file): the button pulls apart
    const assembled = !explodeTogether && Number($('explode').value) <= 0 && !state.parts.some((p) => p.pull || p.userOff);
    if (explodeTogether || assembled) {
      // "Apart" always starts from a clean state: earlier pulls belong to directions that may have changed since, and
      // a slider at zero would show nothing sensible
      for (const q of state.parts) q.pull = 0;
      const back = explodeSaved >= 1 ? explodeSaved : Math.max(3, Math.round(Number($('explode').max) * 0.15));
      if ($('explodeMode').value !== 'plate') $('explode').value = back;
    } else if ($('explodeMode').value !== 'plate') {
      // while everything sits together the slider shows no distance that does not apply
      explodeSaved = Number($('explode').value); $('explode').value = 0;
    }
    setExplodeTogether(assembled ? false : !explodeTogether); applyExplode(); updatePlanePreview(); glideFrom(prev);
  };
  $('explodeMode').onchange = () => {
    setExplodeTogether(false);
    // A pull is a distance along the direction of the previous mode, so it does not carry over
    for (const q of state.parts) q.pull = 0;
    // Parts move a lot between plate view and the other views, so re-frame the camera
    if ($('explodeMode').value === 'plate') { applyExplode(); updatePlanePreview(); frameCamera(); plateStatus(); return; }
    applyExplode();
    if (Number($('explode').value) < 1 && !state.parts.some((p) => p.pull > 0)) $('explode').value = Math.max(3, Math.round(Number($('explode').max) * 0.15));
    applyExplode(); updatePlanePreview(); frameCamera();
  };
}
