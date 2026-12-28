// Picking: ray hits on the working mesh and the click dispatcher for the 3D view
import * as THREE from 'three';
import { buildRayGrid, rayGridHit } from '../raygrid.js';
import { state, lassoLike } from './context.js';
import { reg, regionClick } from './region-tool.js';
import { joint, jointClick, jointDown, jointMove, jointUp } from './joint-tool.js';
import { placeClick, placing } from './connectors.js';
import { camera, renderer } from './scene.js';
import { xfClick } from './transform.js';
import { textClick } from './modeling.js';
import { selectPart } from './parts.js';
import { pickAt } from './suggest.js';
import { lassoDown, lassoDrag, lassoMove, lassoUp } from './lasso.js';
import { brush, brushDown, brushMove, brushUp } from './brush.js';
import { pathGlassWanted } from './stub-ghost.js';
import { glassHit } from './path-glass.js';

// Click a part = select it
export const ray = new THREE.Raycaster();
export let downAt = null;
export function hitAt(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  // Clicks always hit the working mesh (invisible for fine models), so triangle indices match the selection
  return fastIntersect(ray.ray, state.parts.filter((p) => p.mesh.visible && !p.mesh.material.transparent).map((p) => p.pick || p.mesh));
}
// Hits via a grid per mesh; result like three.js: point, distance, faceIndex, face.normal, object
export function objGrid(obj) {
  const g = obj.geometry;
  if (g.userData.grid) return g.userData.grid;
  const pos = g.getAttribute('position').array;
  const tri = g.index ? g.index.array : (() => { const a = new Uint32Array(pos.length / 3); for (let i = 0; i < a.length; i++) a[i] = i; return a; })();
  return (g.userData.grid = buildRayGrid(pos, tri));
}
export function fastIntersect(r, objs, minDist = 0) {
  let best = null;
  for (const obj of objs) {
    obj.updateMatrixWorld();
    const off = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
    const o = r.origin.clone().sub(off).addScaledVector(r.direction, minDist);
    // Skip objects whose bounding box the ray misses (or that lie behind the best hit), so their ray grids are
    // only built when they are actually under the pointer
    const g = obj.geometry; if (!g.boundingBox) g.computeBoundingBox();
    const bt = new THREE.Ray(o, r.direction).intersectBox(g.boundingBox, new THREE.Vector3());
    if (!bt || (best && bt.distanceTo(o) + minDist >= best.distance)) continue;
    const h = rayGridHit(objGrid(obj), o.toArray(), r.direction.toArray(), best ? best.distance - minDist : Infinity);
    if (!h) continue;
    const dist = h.t + minDist;
    if (best && dist >= best.distance) continue;
    best = { distance: dist, point: r.origin.clone().addScaledVector(r.direction, dist), faceIndex: h.face, face: { normal: new THREE.Vector3(h.nx, h.ny, h.nz) }, object: obj };
  }
  return best;
}
export function setDownAt(v) { downAt = v; return v; }

// Wire up event handlers and initial state; called once from app.js
export function setupPointer() {
  renderer.domElement.addEventListener('pointerdown', (e) => {
    downAt = [e.clientX, e.clientY];
    if (state.working) return;
    if (placing) return;
    const bucket = state.mode === 'region' && reg.paint && reg.bucket;
    if (state.mode === 'region' && reg.tool === 'brush' && !bucket) brushDown(e);
    if (state.mode === 'region' && lassoLike(reg.tool) && !bucket && lassoDown(e)) downAt = null;
    if (state.mode === 'joint' && jointDown(e)) downAt = null;
  });
  renderer.domElement.addEventListener('pointermove', (e) => { if (brush.active) brushMove(e); else if (lassoDrag.i >= 0) lassoMove(e); else if (joint.drag >= 0) jointMove(e); });
  renderer.domElement.addEventListener('contextmenu', (e) => { if (state.mode === 'region' || state.mode === 'joint') e.preventDefault(); });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (brush.active) { brushUp(e); return; }
    if (joint.drag >= 0) { jointUp(); return; }
    if (lassoDrag.i >= 0) { lassoUp(); return; }
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
    if (state.working) return;
    if (placing && (state.mode === 'region' || state.mode === 'plane')) { placeClick(e); return; }
    if (state.mode === 'joint') { jointClick(e); return; }
    const hit = state.mode === 'region' && pathGlassWanted() ? glassHit(e) : hitAt(e);
    if (!hit) return;
    const idx = hit.object.userData.index;
    if (state.mode === 'pick') pickAt(idx, hit);
    else if (state.mode === 'region') regionClick(idx, hit, e);
    else if (state.mode === 'xform') xfClick(idx, e);
    else if (state.mode === 'text') textClick(idx, hit);
    else selectPart(idx);
  });
}
