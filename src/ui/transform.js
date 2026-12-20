// Rotate and move a part with the gizmo, lay a face flat, automatic orientation
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import * as C from '../core.js';
import { rayGridHit } from '../raygrid.js';
import { $, fmt, reportError, state, status } from './context.js';
import { camera, controls, renderer, scene } from './scene.js';
import { meshArrays } from './mesh.js';
import { runCut } from './cut.js';
import { boolFill } from './modeling.js';
import { applyExplode, frameCamera } from './view.js';
import { downAt, objGrid, ray, setDownAt } from './pointer.js';
import { selectPart } from './parts.js';
import { workerCall } from './workers.js';
import { poseText, posesOf, quatDown, rememberCuts } from './bed.js';
import { tl } from '../i18n.js';

// First only the display is rotated (instant, even with millions of triangles). "Apply rotation" then rotates
// the original and the working mesh in the worker, around the part centre, and puts the part back at the same
// height (build plate). Moving only changes the position in the view (like Ctrl+drag), not the geometry.
export const xfm = { tc: null, dummy: new THREE.Object3D(), idx: -1, q: new THREE.Quaternion(), t: new THREE.Vector3(), c: [0, 0, 0], faceMode: false, d0: null, t0: null, busy: false };
function xfInit() {
  if (xfm.tc) return;
  xfm.tc = new TransformControls(camera, renderer.domElement);
  xfm.tc.setMode('rotate'); xfm.tc.setSpace('world'); xfm.tc.setSize(1.1);
  scene.add(xfm.dummy); scene.add(xfm.tc.getHelper());
  xfm.tc.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; if (e.value) { setDownAt(null); xfm.d0 = xfm.dummy.position.clone(); xfm.t0 = xfm.t.clone(); } else xfInfo(); });
  xfm.tc.addEventListener('objectChange', () => {
    const p = state.parts[xfm.idx]; if (!p) return;
    if (xfm.tc.mode === 'translate' && xfm.d0) xfm.t.copy(xfm.t0).add(xfm.dummy.position.clone().sub(xfm.d0));
    else xfm.q.copy(xfm.dummy.quaternion);
    applyExplode();
  });
}
export function xfPending() { return Math.abs(xfm.q.w) < 0.99999 || xfm.t.lengthSq() > 1e-8; }
// After placement (explosion, build plate): show the rotation around the part centre and move the gizmo along
export function xfAdjust() {
  if (state.mode !== 'xform' || xfm.idx < 0) return;
  const p = state.parts[xfm.idx]; if (!p || !p.mesh) return;
  const c = new THREE.Vector3(...xfm.c), off = c.clone().sub(c.clone().applyQuaternion(xfm.q));
  if ($('explodeMode').value !== 'plate') off.z += xfLift(p); // on the plate the layout already places the rotated part
  off.add(xfm.t);
  for (const o of [p.mesh, p.pick]) if (o) { o.quaternion.copy(xfm.q); o.position.add(off); }
  if (!xfm.tc || !xfm.tc.dragging || xfm.tc.mode !== 'translate') xfm.dummy.position.copy(p.mesh.position).add(c.clone().applyQuaternion(xfm.q));
  if (!xfm.tc || !xfm.tc.dragging) xfm.dummy.quaternion.copy(xfm.q);
}
// Preview like the result: rotated and put back at the previous lowest height (on the working mesh, a few ms)
function xfLift(p) {
  const key = xfm.q.toArray().join(',');
  if (xfm.liftKey === key) return xfm.lift;
  const P = p.m.pos, q = xfm.q, c = xfm.c;
  // z row of the rotation matrix
  const r0 = 2 * (q.x * q.z - q.w * q.y), r1 = 2 * (q.y * q.z + q.w * q.x), r2 = 1 - 2 * (q.x * q.x + q.y * q.y);
  let z0 = Infinity, z1 = Infinity;
  for (let i = 0; i < P.length; i += 3) { const z = P[i + 2]; if (z < z0) z0 = z; const zr = r0 * (P[i] - c[0]) + r1 * (P[i + 1] - c[1]) + r2 * (z - c[2]) + c[2]; if (zr < z1) z1 = zr; }
  xfm.liftKey = key; xfm.lift = z0 - z1;
  return xfm.lift;
}
export function xfAttach(idx) {
  xfInit();
  const p = state.parts[idx]; if (!p) { xfm.tc.detach(); xfm.idx = -1; return; }
  xfFaceMark(null);
  xfm.idx = idx; xfm.q.identity(); xfm.t.set(0, 0, 0);
  const b = C.bbox(p.m); xfm.c = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
  applyExplode();
  xfm.tc.attach(xfm.dummy); xfm.tc.getHelper().visible = !xfm.faceMode; xfm.tc.setMode($('xfMove').getAttribute('aria-pressed') === 'true' ? 'translate' : 'rotate');
  xfInfo();
}
export function xfDetach() {
  if (!xfm.tc) return;
  const p = state.parts[xfm.idx];
  if (p && p.mesh) for (const o of [p.mesh, p.pick]) if (o) o.quaternion.identity();
  xfm.tc.detach(); xfm.idx = -1; xfm.q.identity(); xfm.t.set(0, 0, 0); xfSetFace(false);
  applyExplode();
}
export function xfMode(m) {
  if (m === 'text') $('connBox').hidden = true;
  if (m === 'xform') { $('connBox').hidden = true; if (state.parts.length) xfAttach(state.selected); return; }
  if (xfm.idx < 0) return;
  if (xfPending()) { const idx = xfm.idx, q = xfm.q.clone(), t = xfm.t.clone(); xfDetach(); xfApply(idx, q, t); } else xfDetach();
}
export function xfInfo() {
  const el = $('xfInfo'); if (!el) return;
  const p = state.parts[xfm.idx];
  const deg = Math.round((2 * Math.acos(Math.min(1, Math.abs(xfm.q.w))) * 180) / Math.PI);
  const mv = xfm.t.length();
  const what = deg && mv > 0.05 ? tl('um {deg}° gedreht und um {mv} mm verschoben', { deg, mv: fmt(mv, 1) }) : deg ? tl('um {deg}° gedreht', { deg }) : mv > 0.05 ? tl('um {mv} mm verschoben', { mv: fmt(mv, 1) }) : tl('verändert');
  el.textContent = !p ? tl('Kein Teil gewählt.') : xfPending() ? tl('{name} ist {what}, noch nicht übernommen.', { name: p.name, what }) : tl('{name}: am Anfasser ziehen oder unten eine Schnellwahl nehmen.', { name: p.name });
  $('xfApply').disabled = !xfPending() || state.working; $('xfReset').disabled = !xfPending();
  boolFill();
}
function xfSetFace(on, keepMark = false) {
  if (!keepMark) xfFaceMark(null);
  xfm.faceMode = on; const b = $('xfFace'); if (b) b.setAttribute('aria-pressed', String(on)); renderer.domElement.style.cursor = on ? 'crosshair' : '';
  // The rotate gizmo captures clicks inside its sphere (free rotation), so it is disabled and hidden while
  // picking a face.
  // only show the gizmo again while it is attached to a part (leaving the tool detaches it)
  if (xfm.tc) { xfm.tc.enabled = !on; xfm.tc.getHelper().visible = !on && !!xfm.tc.object; }
}
export function xfRot(axis, deg) {
  if (xfm.idx < 0) return;
  const a = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
  xfm.q.premultiply(new THREE.Quaternion().setFromAxisAngle(a, (deg * Math.PI) / 180)).normalize();
  applyExplode(); xfInfo();
}
// Click in the tool: select another part or (face down) put the clicked face onto the build plate
export function xfClick(idx, e) {
  if (!xfm.faceMode || idx !== xfm.idx) {
    if (idx !== xfm.idx) selectPart(idx);
    return;
  }
  const p = state.parts[idx], obj = p.pick || p.mesh;
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  obj.updateMatrixWorld();
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const o = ray.ray.origin.clone().applyMatrix4(inv), d = ray.ray.direction.clone().transformDirection(inv);
  const h = rayGridHit(objGrid(obj), o.toArray(), d.toArray(), Infinity);
  if (!h) return;
  const P = o.clone().addScaledVector(d, h.t);
  const n = xfFaceNormal(p, P, new THREE.Vector3(h.nx, h.ny, h.nz));
  xfm.q.setFromUnitVectors(n, new THREE.Vector3(0, 0, -1));
  xfFaceMark(p, P, n);
  xfSetFace(false, true); const sw = toPlateView(); applyExplode(); xfInfo(); if (sw) frameCamera();
  status(sw ? tl('Die angeklickte Fläche zeigt jetzt nach unten, alle Teile liegen auf der Druckplatte. Passt es, „Drehung übernehmen“.') : tl('Die angeklickte Fläche zeigt jetzt nach unten. Passt es, „Drehung übernehmen“.'), 'info');
}
// Ray from the pointer against the part in the rotate tool, in the part's own coordinates
function xfFaceHit(e) {
  const p = state.parts[xfm.idx]; if (!p || !p.mesh) return null;
  const obj = p.pick || p.mesh, r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  obj.updateMatrixWorld();
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const o = ray.ray.origin.clone().applyMatrix4(inv), d = ray.ray.direction.clone().transformDirection(inv);
  const h = rayGridHit(objGrid(obj), o.toArray(), d.toArray(), Infinity);
  return h ? { p, P: o.clone().addScaledVector(d, h.t), n0: new THREE.Vector3(h.nx, h.ny, h.nz), face: h.face } : null;
}
// Highlight of the face that will lie on the plate: triangles near the point whose normal is close to the
// averaged face normal (same radius as xfFaceNormal). Drawn as a child of the part mesh so it follows the
// rotation preview. Pass null to remove it.
const faceMarkMat = new THREE.MeshBasicMaterial({ color: 0xff7a3d, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
function xfFaceMark(p, P, n) {
  if (xfm.mark) { xfm.mark.removeFromParent(); xfm.mark.geometry.dispose(); xfm.mark = null; }
  if (!p || !p.mesh) return;
  const { pos, tri } = p.m, b = C.bbox(p.m), r = Math.hypot(...b.size) * 0.03, r2 = r * r, cosMax = Math.cos((15 * Math.PI) / 180);
  const out = [];
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, bb = tri[t + 1] * 3, cc = tri[t + 2] * 3;
    const cx = (pos[a] + pos[bb] + pos[cc]) / 3 - P.x, cy = (pos[a + 1] + pos[bb + 1] + pos[cc + 1]) / 3 - P.y, cz = (pos[a + 2] + pos[bb + 2] + pos[cc + 2]) / 3 - P.z;
    if (cx * cx + cy * cy + cz * cz > r2) continue;
    const ux = pos[bb] - pos[a], uy = pos[bb + 1] - pos[a + 1], uz = pos[bb + 2] - pos[a + 2], vx = pos[cc] - pos[a], vy = pos[cc + 1] - pos[a + 1], vz = pos[cc + 2] - pos[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx, L = Math.hypot(fx, fy, fz);
    if (L < 1e-12 || (fx * n.x + fy * n.y + fz * n.z) / L < cosMax) continue;
    for (const k of [a, bb, cc]) out.push(pos[k], pos[k + 1], pos[k + 2]);
  }
  if (!out.length) return;
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  xfm.mark = new THREE.Mesh(g, faceMarkMat); xfm.mark.renderOrder = 2; xfm.mark.raycast = () => {};
  p.mesh.add(xfm.mark);
}
// Hover preview while picking the face: at most one update per frame, only when the hit triangle changes
let faceHover = { e: null, raf: 0, face: -1 };
// Mean direction of the surface around the click point (on the working mesh), so rough surfaces do not end up
// tilted
export function xfFaceNormal(p, P, n0) {
  const { pos, tri } = p.m, b = C.bbox(p.m), r = Math.hypot(...b.size) * 0.03, r2 = r * r;
  const n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), c = new THREE.Vector3();
  if (n0.dot(n0) < 1e-12) n0.set(0, 0, 1);
  n0.normalize();
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, bb = tri[t + 1] * 3, cc = tri[t + 2] * 3;
    c.set((pos[a] + pos[bb] + pos[cc]) / 3, (pos[a + 1] + pos[bb + 1] + pos[cc + 1]) / 3, (pos[a + 2] + pos[bb + 2] + pos[cc + 2]) / 3);
    if (c.distanceToSquared(P) > r2) continue;
    e1.set(pos[bb] - pos[a], pos[bb + 1] - pos[a + 1], pos[bb + 2] - pos[a + 2]); e2.set(pos[cc] - pos[a], pos[cc + 1] - pos[a + 1], pos[cc + 2] - pos[a + 2]);
    const f = e1.cross(e2); const L = f.length(); if (L < 1e-12) continue;
    if (f.dot(n0) / L < 0.5) continue;
    n.add(f);
  }
  return n.lengthSq() > 1e-12 ? n.normalize() : n0;
}
export async function xfApply(idx, q, t = new THREE.Vector3(), thenSelect = -1, opt = {}) {
  const p = state.parts[idx]; if (!p || state.working) return;
  const M = new THREE.Matrix4().makeRotationFromQuaternion(q).elements; // column-major
  const rot = [M[0], M[4], M[8], M[1], M[5], M[9], M[2], M[6], M[10]];
  const name = p.name, color = p.color, userOff = p.userOff || null, plateOff = p.plateOff || null;
  // known cut faces turn with the part
  const cutDirs = p.cutDirs ? p.cutDirs.map((c) => ({ n: new THREE.Vector3(...c.n).applyQuaternion(q).toArray(), area: c.area })) : null;
  // remember the total rotation since loading (for "Original orientation"): new = q * old
  const rotQ = new THREE.Quaternion().fromArray(p.rotQ || [0, 0, 0, 1]).premultiply(q).normalize().toArray();
  await runCut({
    idx, msgBusy: opt.quiet ? tl('Lege {name} hin …', { name }) : tl('Drehe {name} …', { name }), noExplode: true, histLabel: tl('Drehen'), noHist: !!opt.noHist,
    job: { kind: 'xform', rot, trans: t.toArray() },
    after: (np) => { if (np[0]) { np[0].name = name; np[0].color = color; np[0].userOff = userOff; np[0].plateOff = plateOff; np[0].rotQ = Math.abs(rotQ[3]) > 0.999999 ? null : rotQ; np[0].cutDirs = cutDirs; } },
    msgDone: (secs) => {
      const v = { name, s: secs < 10 ? fmt(secs, 1) : Math.round(secs) };
      if (Math.abs(q.w) >= 0.99999) return tl('{name} verschoben ({s} s).', v);
      return Math.abs(t.z) < 1e-6 ? tl('{name} gedreht ({s} s). Es liegt wieder auf der Druckplatte.', v) : tl('{name} gedreht ({s} s).', v);
    },
    conn: null, thenJoint: false,
  });
  if (thenSelect >= 0) selectPart(thenSelect);
  if (state.mode === 'xform') xfAttach(state.selected);
}
// Laying a part down (auto orient or face pick) switches the view to the print plate arrangement.
// Returns true if the view mode changed.
function toPlateView() {
  if ($('explodeMode').value === 'plate') return false;
  $('explodeMode').value = 'plate'; return true;
}
// Auto-orient: poses with the largest flat contact area, searched in the worker. Each further click shows the
// next best pose.
const orient = { key: null, cands: null, i: -1, busy: false };

// Wire up event handlers and initial state; called once from app.js
export function setupTransform() {
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (state.mode !== 'xform' || !xfm.faceMode || state.working) return;
    faceHover.e = e;
    if (faceHover.raf) return;
    faceHover.raf = requestAnimationFrame(() => {
      faceHover.raf = 0;
      if (!xfm.faceMode) return;
      const h = xfFaceHit(faceHover.e);
      if (!h) { if (faceHover.face !== -1) { faceHover.face = -1; xfFaceMark(null); } return; }
      if (h.face === faceHover.face && xfm.mark) return;
      faceHover.face = h.face;
      xfFaceMark(h.p, h.P, xfFaceNormal(h.p, h.P, h.n0));
    });
  });
  renderer.domElement.addEventListener('pointerleave', () => { if (xfm.faceMode) { faceHover.face = -1; xfFaceMark(null); } });
  $('xfApply').onclick = () => { if (!xfPending()) return; const idx = xfm.idx, q = xfm.q.clone(), t = xfm.t.clone(); xfm.q.identity(); xfm.t.set(0, 0, 0); applyExplode(); xfApply(idx, q, t); };
  $('xfReset').onclick = () => { xfFaceMark(null); xfm.q.identity(); xfm.t.set(0, 0, 0); applyExplode(); xfInfo(); };
  $('xfFace').onclick = () => xfSetFace(!xfm.faceMode);
  // Original orientation: undo all applied rotations of this part (as a preview, then apply)
  $('xfOrig').onclick = () => {
    const p = state.parts[xfm.idx]; if (!p) return;
    if (!p.rotQ) { xfm.q.identity(); xfm.t.set(0, 0, 0); applyExplode(); xfInfo(); status(tl('{name} liegt schon in der Originallage.', { name: p.name }), 'info'); return; }
    xfm.q.fromArray(p.rotQ).invert(); xfm.t.set(0, 0, 0); xfSetFace(false); applyExplode(); xfInfo();
    status(tl('Vorschau: {name} wieder wie beim Laden ausgerichtet. Passt es, „Drehung übernehmen“.', { name: p.name }), 'info');
  };
  $('xfAuto').onclick = async () => {
    const p = state.parts[xfm.idx]; if (!p || orient.busy) return;
    const key = p.m;
    if (orient.key !== key) {
      orient.busy = true; $('xfAuto').disabled = true;
      try {
        await rememberCuts();
        orient.key = key; orient.cands = (await posesOf(p)).filter((c) => !c.current); orient.i = -1; // the current pose is not offered
      } catch (e) { reportError(e); return; } finally { orient.busy = false; $('xfAuto').disabled = false; }
    }
    if (state.parts[xfm.idx] !== p) return;
    const cs = orient.cands; if (!cs || !cs.length) { status(tl('Keine flache Auflagefläche gefunden.'), 'warn'); return; }
    orient.i = (orient.i + 1) % cs.length;
    const c = cs[orient.i];
    xfm.q.setFromUnitVectors(new THREE.Vector3(...c.d), new THREE.Vector3(0, 0, -1)); xfm.t.set(0, 0, 0);
    xfSetFace(false); const sw = toPlateView(); applyExplode(); xfInfo(); if (sw) frameCamera();
    status(tl('Lage {i} von {n}: {pose}.', { i: orient.i + 1, n: cs.length, pose: poseText(c) }) + (sw ? ' ' + tl('Alle Teile liegen jetzt auf der Druckplatte, die anderen eng um das größte herum.') : '') + (cs.length > 1 ? ' ' + tl('Nochmal klicken für die nächste Lage.') : '') + ' ' + tl('Passt es, „Drehung übernehmen“.'), 'info');
  };
  document.querySelectorAll('[data-xrot]').forEach((b) => (b.onclick = () => { const [ax, d] = b.dataset.xrot.split(':'); xfRot(ax, Number(d)); }));
  $('xfRotate').onclick = () => { $('xfRotate').setAttribute('aria-pressed', 'true'); $('xfMove').setAttribute('aria-pressed', 'false'); if (xfm.tc) xfm.tc.setMode('rotate'); };
  $('xfMove').onclick = () => { $('xfRotate').setAttribute('aria-pressed', 'false'); $('xfMove').setAttribute('aria-pressed', 'true'); if (xfm.tc) xfm.tc.setMode('translate'); };
}
