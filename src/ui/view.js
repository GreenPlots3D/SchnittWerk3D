// Part meshes in the scene, exploded view, print-plate layout and camera framing
import * as THREE from 'three';
import * as C from '../core.js';
import * as J from '../joints.js';
import { $, fmt, state, status } from './context.js';
import { asug, autoPartsStale, renderAutoPanel } from './region-tool.js';
import { ensureSeams, joint, jointShow, seamsMissing, seamsOf } from './joint-tool.js';
import { chop, chopClear } from './split.js';
import { camera, controls, grid, world } from './scene.js';
import { geomFromArrays, geomFromManifold, hiArrays, meshArrays } from './mesh.js';
import { addPaintOverlay } from './paint.js';
import { handMark } from './hand-tool.js';
import { xfAdjust, xfm } from './transform.js';
import { pullArrowsSync } from './pull-arrow.js';
import { pickRoot } from '../explode-tree.js';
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
// Nearest main axis (signed) when the direction clearly points along one; oblique directions stay as they are
// Direction a part comes off a cut face. With a stub or insert exactly along its axis (also when it is tilted),
// otherwise like a mould; in axis mode a free face snaps to the nearest main axis.
function pullOf(cap, mode, partner) {
  const d0 = J.capPullDir(cap), plug = J.capPlugDir(cap, d0);
  if (plug) return plug;
  // the other side of the same seam sees the same stub from its socket
  const p = partner && J.capPlugDir(partner); if (p) return p.map((x) => -x);
  return mode === 'axis' ? snapToAxis(d0) : d0;
}
// The cap of the same seam seen from the other part (nearest by centre)
function partnerCap(i, s) {
  let best = null, bd = Infinity;
  for (const t of seamsOf(s.b)) { if (t.b !== i) continue; const d = Math.hypot(t.cap.center[0] - s.cap.center[0], t.cap.center[1] - s.cap.center[1], t.cap.center[2] - s.cap.center[2]); if (d < bd) { bd = d; best = t.cap; } }
  return best;
}
function snapToAxis(d) {
  let k = 0; for (let j = 1; j < 3; j++) if (Math.abs(d[j]) > Math.abs(d[k])) k = j;
  if (Math.abs(d[k]) < 0.55) return d;
  const r = [0, 0, 0]; r[k] = Math.sign(d[k]); return r;
}
// "Together" view: everything at its assembled place for a quick comparison; any change of the explosion ends it
export let explodeTogether = false;
export function setExplodeTogether(v) {
  explodeTogether = !!v;
  const b = $('explodeToggle'); if (b) { b.textContent = tl(explodeTogether ? 'Auseinander' : 'Zusammen'); b.setAttribute('aria-pressed', explodeTogether ? 'true' : 'false'); }
}
function explodeDirs(mode) {
  const key = mode + '|' + state.parts.map((p) => p.m.numTri() + ':' + (p.center || []).join(',')).join(';');
  if (explodeCache.key === key) return explodeCache.dirs;
  const n = state.parts.length, c = state.modelCenter;
  const dirs = state.parts.map(() => [0, 0, 0]);
  const cutLike = mode === 'cut' || mode === 'axis';
  if (cutLike && n > 1 && seamsMissing().length && getWorker()) {
    // Seams still missing: search in the worker, show collapsed meanwhile, then redistribute
    const pr = ensureSeams(); if (pr) pr.then(() => { explodeCache.key = null; applyExplode(); updatePlanePreview(); });
    return dirs;
  }
  if (cutLike && n > 1) {
    // Each cut face should open by exactly one unit: (d_j - d_i)*n = 1 for every seam i->j. Least squares (CG on
    // the normal equations); the largest part stays put.
    const E = [];
    state.parts.forEach((A, i) => { for (const s of seamsOf(i)) if (s.b > i) E.push({ i, j: s.b, n: pullOf(s.cap, mode, partnerCap(i, s)) }); });
    const vol = state.parts.map((p) => p.m.volume());
    // The part that stays put: the lowest of the large ones (a base or the feet), so that a new cut never makes the
    // whole figure shift because another part became the largest
    const root = pickRoot(state.parts.map((p, i) => { const b = C.bbox(p.m); return { min: b.min, max: b.max, vol: vol[i] }; }));
    const lam = 1e-3, N3 = 3 * n;
    const mul = (x) => { const y = new Float64Array(N3); for (let k = 0; k < N3; k++) y[k] = lam * x[k];
      for (const e of E) { let t = 0; for (let k = 0; k < 3; k++) t += (x[3 * e.j + k] - x[3 * e.i + k]) * e.n[k]; for (let k = 0; k < 3; k++) { y[3 * e.j + k] += t * e.n[k]; y[3 * e.i + k] -= t * e.n[k]; } }
      return y; };
    const rhs = new Float64Array(N3); for (const e of E) for (let k = 0; k < 3; k++) { rhs[3 * e.j + k] += e.n[k]; rhs[3 * e.i + k] -= e.n[k]; }
    const x = new Float64Array(N3), r = rhs.slice(), q = r.slice(); let rr = r.reduce((s2, v) => s2 + v * v, 0);
    for (let it = 0; it < 4 * N3 && rr > 1e-12; it++) { const Aq = mul(q); let qa = 0; for (let k = 0; k < N3; k++) qa += q[k] * Aq[k]; const al = rr / qa;
      for (let k = 0; k < N3; k++) { x[k] += al * q[k]; r[k] -= al * Aq[k]; } const rn = r.reduce((s2, v) => s2 + v * v, 0); for (let k = 0; k < N3; k++) q[k] = r[k] + (rn / rr) * q[k]; rr = rn; }
    const touched = new Array(n).fill(false); for (const e of E) touched[e.i] = touched[e.j] = true;
    for (let i = 0; i < n; i++) dirs[i] = touched[i] ? [0, 1, 2].map((k) => x[3 * i + k] - x[3 * root + k]) : [0, 0, 0];
    // Parts without a cut face to the others: away from the centre
    state.parts.forEach((p, i) => { if (!touched[i] && p.center) { const v = p.center.map((t, k) => t - c[k]); const l = Math.hypot(...v) || 1; dirs[i] = v.map((t) => t / l); } });
  } else if (mode === 'up') {
    // Layers by bottom edge; parts at the same height stay side by side
    const zs = state.parts.map((p, i) => [C.bbox(p.m).min[2], i]).sort((a, b) => a[0] - b[0]);
    // Layers from the cut solution (z level), so parts of one layer sit at the same height
    const cd = n > 1 ? explodeDirs('cut') : null;
    const zk = (i) => Math.round(cd[i][2] * 2) / 2;
    const levels = cd && cd.some((d) => Math.abs(d[2]) > 0.25) ? [...new Set(state.parts.map((p, i) => zk(i)))].sort((a, b) => a - b) : null;
    let r = -1, last = -Infinity;
    for (const [z, i] of zs) {
      if (levels) r = levels.indexOf(zk(i)); else if (z - last > 1) { r++; last = z; }
      dirs[i] = [cd ? cd[i][0] * 0.4 : 0, cd ? cd[i][1] * 0.4 : 0, r];
    }
  } else {
    const flat = mode === 'flat';
    const vs = state.parts.map((p) => { const v = (p.center || c).map((x, k) => x - c[k]); if (flat) v[2] = 0; return v; });
    const R = Math.max(1e-9, ...vs.map((v) => Math.hypot(...v)));
    vs.forEach((v, i) => { dirs[i] = v.map((x) => (x / R) * 2); });
    if (!flat && n > 1) {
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
  const dirs = !lay && !explodeTogether && state.parts.length > 1 ? explodeDirs(mode) : null;
  const moved = state.parts.some((p) => p.userOff || (lay && p.plateOff));
  const tg = $('explodeToggle'); if (tg) tg.disabled = !!lay || !(gap > 0 || anyPull || explodeTogether || moved);
  state.parts.forEach((p, i) => {
    if (!p.center || !p.mesh) return;
    p.mesh.visible = !p.hidden && !(chop.part === p && chop.sel >= 0);
    const yaw = lay && lay.yaws ? lay.yaws[i] || 0 : 0;
    for (const o of [p.mesh, p.pick]) if (o) o.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), yaw);
    if (lay) { p.mesh.position.set(...platePos(lay, i)); if (p.pick) p.pick.position.copy(p.mesh.position); return; }
    const d = dirs ? dirs[i] : [0, 0, 0], u = explodeTogether ? [0, 0, 0] : p.userOff || [0, 0, 0];
    // Own pull (set after a cut, dragged at the arrow): extra distance along the part's own direction
    // A negative pull pushes the part back towards its seat, but never past it
    const dl = Math.hypot(...d), pl = p.pull && dl > 1e-9 ? Math.max(-gap, p.pull / dl) : 0;
    p._pullDir = dl > 1e-9 ? d.map((x) => x / dl) : null; p._pullUnit = dl;
    p.mesh.position.set(d[0] * (gap + pl) + u[0], d[1] * (gap + pl) + u[1], d[2] * (gap + pl) + u[2]);
    if (p.pick) p.pick.position.copy(p.mesh.position);
  });
  syncPlaceButtons();
  pullArrowsSync();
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

export function frameCamera() {
  const all = new THREE.Box3();
  // Use the part data rather than the display geometry: display meshes may still be filled in the background
  state.parts.forEach((p) => {
    if (p.hidden) return;
    const b = C.bbox(p.m), o = p.mesh ? p.mesh.position : new THREE.Vector3();
    all.expandByPoint(new THREE.Vector3(...b.min).add(o)); all.expandByPoint(new THREE.Vector3(...b.max).add(o));
  });
  if ($('explodeMode').value === 'plate' && plateGroup.children.length) all.expandByObject(plateGroup); // show whole plates
  if (all.isEmpty()) return;
  const size = all.getSize(new THREE.Vector3()), cen = all.getCenter(new THREE.Vector3());
  const r = size.length() * 0.5;
  const d = r / Math.sin((camera.fov * Math.PI) / 360) * 1.15;
  camera.position.set(cen.x + d * 0.55, cen.y - d * 0.75, cen.z + d * 0.45);
  controls.target.copy(cen);
  camera.near = d / 100; camera.far = d * 20; camera.updateProjectionMatrix();
  grid.position.set(cen.x, cen.y, all.min.z);
  const gs = Math.ceil(Math.max(size.x, size.y) * 2 / 10) * 10 || 200;
  grid.scale.setScalar(gs / 400);
}

// Contour tool: the 3D view looks from the same direction as the drawing, so the preview lines up with the
// drawn line. Orbiting afterwards stays possible.
export function contourCamera() {
  const p = cur(); if (!p || !p.mesh) return;
  const V = C.VIEWS[state.view], b = C.bbox(p.m), o = p.mesh.position;
  const cen = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2).add(o);
  // fit the bounding sphere into the narrower of the two view directions (the 3D pane is narrow while drawing)
  const ext = (ax) => Math.abs(ax[0]) * b.size[0] + Math.abs(ax[1]) * b.size[1] + Math.abs(ax[2]) * b.size[2];
  const t = Math.tan((camera.fov * Math.PI) / 360), asp = camera.aspect || 1;
  const d = Math.max(ext(V.v) / 2 / t, ext(V.u) / 2 / (t * asp)) * 1.3 + ext(V.w) / 2;
  // straight from above is a degenerate orbit pole for a z-up camera: tilt a hair towards -v so that v points up
  const dir = new THREE.Vector3(...V.w).addScaledVector(new THREE.Vector3(...V.v), state.view === 'top' ? -1e-3 : 0).normalize();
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
export function setupView() {
  world.add(plateGroup);
  $('explode').oninput = () => {
    if ($('explodeMode').value === 'plate') { plateGap = Number($('explode').value); try { localStorage.setItem('schnittwerk.plateGap', String(plateGap)); } catch { /* storage unavailable */ } }
    setExplodeTogether(false); applyExplode(); updatePlanePreview();
  };
  $('explodeToggle').onclick = () => { setExplodeTogether(!explodeTogether); applyExplode(); updatePlanePreview(); };
  $('explodeMode').onchange = () => {
    setExplodeTogether(false);
    // Parts move a lot between plate view and the other views, so re-frame the camera
    if ($('explodeMode').value === 'plate') { applyExplode(); updatePlanePreview(); frameCamera(); plateStatus(); return; }
    applyExplode();
    if (Number($('explode').value) < 1 && !state.parts.some((p) => p.pull > 0)) $('explode').value = Math.max(3, Math.round(Number($('explode').max) * 0.15));
    applyExplode(); updatePlanePreview(); frameCamera();
  };
}
