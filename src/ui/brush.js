// Brush for region selection and the brush cursor
import * as THREE from 'three';
import * as C from '../core.js';
import * as R from '../region.js';
import { $, fmt, state } from './context.js';
import { clearRegion, recomputeRegion, reg, regionTarget, topoOf } from './region-tool.js';
import { placing } from './connectors.js';
import { pushEdit, restoring, snapEdit, trimHistory, updateUndoButtons } from './history.js';
import { controls, renderer, scene } from './scene.js';
import { hitAt } from './pointer.js';
import { cur } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { tl } from '../i18n.js';

export const brush = { active: false, op: 'add', faces: null, part: -1, raf: 0, last: null };
// fine-grained steps from very small to large
function brushRadius(part) { const d = Math.hypot(...C.bbox(part.m).size); return d * 0.0008 * Math.pow(1.0514, Number($('brushSize').value)); }
export function updateBrushLabel() { const p = cur(); $('brushSizeVal').textContent = p ? fmt(brushRadius(p) * 2, 1) + ' mm' : '–'; }
export let spaceDown = false;
export function brushDown(e) {
  // Only the left mouse button paints. Right button, middle button or Space + drag rotate or pan the view.
  if (e.button !== 0 || spaceDown) return;
  const hit = hitAt(e); if (!hit) return;
  const idx = hit.object.userData.index;
  const op = e.altKey ? 'sub' : 'add';
  if (op === 'sub' && reg.partIdx !== idx) return;
  brush.snap = snapEdit(op === 'sub' ? tl('Radieren') : tl('Pinselstrich'));
  regionTarget(idx);
  const part = state.parts[idx]; topoOf(part);
  controls.enabled = false;
  Object.assign(brush, { active: true, op, faces: new Set(), part: idx, field: new Float32Array(part.topo.pos.length / 3), stamps: [], r: brushRadius(part) });
  if (!reg.sel) reg.sel = new Uint8Array(part.topo.nT);
  // During a stroke keep painting on what is displayed (snapped magic wand selection), not on the raw selection
  brush.view = reg.lab && reg.lab.length === part.topo.nT ? Uint8Array.from(reg.lab) : Uint8Array.from(reg.sel);
  brush.lastP = null; brush.prevXY = [e.clientX, e.clientY];
  paintAt(hit);
}
function paintAt(hit) {
  if (!hit || hit.object.userData.index !== brush.part) return;
  const part = state.parts[brush.part], T = part.topo;
  const P = hit.point.clone().sub(part.mesh.position).toArray();
  const r = brushRadius(part), soft = T.refLen * 0.75, bf = brush.field;
  // Round like a circle (straight distance), but only as far as you get over the surface: detours across grooves
  // (surface path > 1.6 x radius) do not count, so the brush does not jump onto neighbouring parts.
  const GK = 1.6;
  const gd = R.brushGeodesic(T, hit.faceIndex, P, (r + soft * 2) * GK);
  brush.stamps.push(P); brush.lastP = P;
  const bv = brush.view;
  if (hit.faceIndex >= 0 && !brush.faces.has(hit.faceIndex)) { brush.faces.add(hit.faceIndex); bv[hit.faceIndex] = brush.op === 'sub' ? 0 : 1; }
  for (let i = 0; i < gd.length; i += 2) {
    const f = gd[i], df = gd[i + 1];
    const de = Math.hypot(T.cen[f * 3] - P[0], T.cen[f * 3 + 1] - P[1], T.cen[f * 3 + 2] - P[2]);
    if (de <= r && df <= r * GK) { brush.faces.add(f); bv[f] = brush.op === 'sub' ? 0 : 1; }
    for (let k = 0; k < 3; k++) {
      const v = T.tri[f * 3 + k];
      const dv = Math.max(Math.hypot(T.pos[v * 3] - P[0], T.pos[v * 3 + 1] - P[1], T.pos[v * 3 + 2] - P[2]), (df - Math.hypot(T.pos[v * 3] - T.cen[f * 3], T.pos[v * 3 + 1] - T.cen[f * 3 + 1], T.pos[v * 3 + 2] - T.cen[f * 3 + 2])) / GK);
      const val = Math.min(1, Math.max(0, 0.5 + (r - dv) / (2 * soft))); if (val > bf[v]) bf[v] = val;
    }
  }
  reg.lab = bv; reg.plan = null;
  if (!brush.raf) brush.raf = requestAnimationFrame(() => { brush.raf = 0; updatePlanePreview(); });
}
// Pointer events arrive only every few pixels: in between, the stroke is filled with brush points at a fraction
// of the brush size (and of the triangle size), so a fast stroke stays one closed band instead of a dotted line
export function brushMove(e) {
  brush.last = e;
  const hit = hitAt(e), prev = brush.prevXY;
  brush.prevXY = [e.clientX, e.clientY];
  if (hit && prev && brush.lastP && hit.object.userData.index === brush.part) {
    const part = state.parts[brush.part], T = part.topo, off = part.mesh.position;
    const step = Math.max(0.5 * Math.min(brush.r, T.refLen), 0.1 * T.refLen, 0.25 * brush.r);
    const P = [hit.point.x - off.x, hit.point.y - off.y, hit.point.z - off.z], L = brush.lastP;
    const n = Math.min(400, Math.ceil(Math.hypot(P[0] - L[0], P[1] - L[1], P[2] - L[2]) / step) - 1);
    for (let i = 1; i <= n; i++) { const t = i / (n + 1); paintAt(hitAt({ clientX: prev[0] + (e.clientX - prev[0]) * t, clientY: prev[1] + (e.clientY - prev[1]) * t })); }
  }
  paintAt(hit);
}
// Circle cursor on the surface: shows exactly how large the brush is
export const brushCursor = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
let cursorRaf = 0, cursorEv = null;
function updateBrushCursor(e) {
  cursorEv = e; if (cursorRaf) return;
  cursorRaf = requestAnimationFrame(() => {
    cursorRaf = 0;
    const on = state.mode === 'region' && reg.tool === 'brush' && !(reg.paint && reg.bucket) && !placing && cursorEv;
    const hit = on ? hitAt(cursorEv) : null;
    if (!hit) { brushCursor.visible = false; return; }
    const part = state.parts[hit.object.userData.index];
    const r = brushRadius(part);
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 0, 1);
    brushCursor.scale.setScalar(r); brushCursor.position.copy(hit.point).addScaledVector(n, part.topo ? part.topo.refLen * 0.5 : 0.2);
    brushCursor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    brushCursor.material.color.set(spaceDown ? 0x888888 : (cursorEv.altKey ? 0xff6b6b : 0xffffff));
    brushCursor.visible = true;
  });
}
export function stepBrush(d) { const el = $('brushSize'); el.value = Math.max(Number(el.min), Math.min(Number(el.max), Number(el.value) + d)); updateBrushLabel(); if (cursorEv) updateBrushCursor(cursorEv); }
export function brushUp() {
  controls.enabled = true; brush.active = false;
  if (brush.faces.size) { if (brush.snap && !restoring) { state.history.push(brush.snap); state.redo = []; trimHistory(); updateUndoButtons(); } // keep the stroke field (only vertices with a value), so the edge stays just as round after releasing
    const bf = brush.field, vs = [], vals = []; for (let v = 0; v < bf.length; v++) if (bf[v] > 0) { vs.push(v); vals.push(bf[v]); }
    reg.ops.push({ kind: 'brush', faces: [...brush.faces], op: brush.op, stamps: brush.stamps, r: brush.r, fv: Int32Array.from(vs), fval: Float32Array.from(vals) }); }
  brush.snap = null; brush.field = null; brush.view = null; brush.lastP = null; brush.prevXY = null;
  recomputeRegion();
}

// Wire up event handlers and initial state; called once from app.js
export function setupBrush() {
  $('brushSize').oninput = updateBrushLabel;
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.target.closest('input, select, textarea, button')) { spaceDown = true; e.preventDefault(); } });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });
  brushCursor.renderOrder = 20; brushCursor.visible = false; scene.add(brushCursor);
  renderer.domElement.addEventListener('pointermove', updateBrushCursor);
  renderer.domElement.addEventListener('pointerleave', () => { brushCursor.visible = false; });
  // Ctrl + mouse wheel changes the brush size (instead of zooming)
  renderer.domElement.addEventListener('wheel', (e) => {
    if (!(state.mode === 'region' && reg.tool === 'brush' && e.ctrlKey)) return;
    e.preventDefault(); e.stopImmediatePropagation(); stepBrush(e.deltaY < 0 ? 3 : -3);
  }, { capture: true, passive: false });
  $('clearSeeds').onclick = () => { if (reg.ops.length || reg.seeds.length || reg.lasso.pts.length) pushEdit(tl('Auswahl löschen')); clearRegion(); updatePlanePreview(); };
}
