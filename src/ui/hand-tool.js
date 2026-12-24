// Moving parts by hand (Ctrl + drag) and the parts tool (select, move, delete in the view)
import * as THREE from 'three';
import * as C from '../core.js';
import { $, state, status } from './context.js';
import { clearRegion } from './region-tool.js';
import { offsSnapshot, snapCut, snapEdit, trimHistory, updateUndoButtons } from './history.js';
import { camera, controls, renderer } from './scene.js';
import { applyExplode, rebuildMeshes } from './view.js';
import { downAt, hitAt, ray, setDownAt } from './pointer.js';
import { selectPart } from './parts.js';
import { updatePlanePreview } from './cut-plane.js';
import { clearSuggestions } from './suggest.js';
import { refreshAll } from './modes.js';
import { tl } from '../i18n.js';

// Parts tool selection (see the parts tool section below)
export const handSel = new Set();
const HAND_EMISSIVE = 0x0b4f80;
// Move parts by hand: Ctrl + drag, Ctrl + double-click resets the part
const partDrag = { i: -1, plane: new THREE.Plane(), start: null, off0: null };
// ---------- Parts tool: select, move and remove parts in the view ----------
// handSel holds the selected part indices; state.selected stays the primary (last clicked) part.
function handValid() {
  for (const i of [...handSel]) if (!state.parts[i]) handSel.delete(i);
  if (!handSel.size && state.picked && state.parts[state.selected]) handSel.add(state.selected);
}
// Highlight: tinted material plus a bounding box that moves with the part
export function handMark() {
  const on = state.mode === 'hand';
  if (on) handValid();
  state.parts.forEach((p, i) => {
    if (!p.mesh) return;
    const sel = on && handSel.has(i);
    let box = p.mesh.children.find((c) => c.userData.handBox);
    if (sel && !box) {
      const b = C.bbox(p.m), pad = 0.6;
      box = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(...b.min.map((v) => v - pad)), new THREE.Vector3(...b.max.map((v) => v + pad))), 0x38d6ff);
      box.userData.handBox = true; box.raycast = () => {}; p.mesh.add(box);
    } else if (!sel && box) { box.removeFromParent(); box.geometry.dispose(); box.material.dispose(); }
    p.mesh.material.emissive = new THREE.Color(sel ? HAND_EMISSIVE : state.picked && i === state.selected && state.parts.length > 1 ? 0x222222 : 0x000000);
  });
  if (on) {
    const n = handSel.size, names = [...handSel].map((i) => state.parts[i].name);
    $('handInfo').textContent = n === 0 ? tl('Erst ein Teil anklicken.') : n === 1 ? tl('Ausgewählt: {name}', { name: names[0] }) : tl('{n} Teile ausgewählt: {names}', { n, names: names.slice(0, 4).join(', ') + (n > 4 ? ' …' : '') });
    $('handDel').disabled = state.parts.length - n < 1;
    $('handReset').disabled = ![...handSel].some((i) => state.parts[i][offKey()]);
    document.querySelectorAll('#parts li.part:not(.dowel)').forEach((li, i) => li.classList.toggle('sel', handSel.has(i)));
  }
}
export function handPick(i, add) {
  if (add) { if (handSel.has(i) && handSel.size > 1) handSel.delete(i); else handSel.add(i); }
  else if (!handSel.has(i)) { handSel.clear(); handSel.add(i); }
  const prim = handSel.has(i) ? i : [...handSel].pop();
  if (prim !== state.selected || !state.picked) selectPart(prim); else handMark();
}
export function handSelectAll() { state.parts.forEach((p, i) => { if (!p.hidden) handSel.add(i); }); handMark(); }
export function handDelete() {
  if (state.working) return;
  handValid();
  const idx = [...handSel].sort((a, b) => b - a);
  if (!idx.length) return;
  if (state.parts.length - idx.length < 1) { status(tl('Mindestens ein Teil muss bleiben. Für etwas Neues einfach ein anderes Modell öffnen.'), 'info'); return; }
  const names = idx.map((i) => state.parts[i].name).reverse();
  state.history.push(snapCut(idx.length === 1 ? tl('Entfernen: {name}', { name: names[0] }) : tl('Entfernen: {n} Teile', { n: idx.length }))); state.redo = []; trimHistory();
  for (const i of idx) state.parts.splice(i, 1);
  state.selected = Math.min(Math.max(0, idx[idx.length - 1] - 1), state.parts.length - 1);
  handSel.clear(); handSel.add(state.selected);
  clearSuggestions(); clearRegion();
  rebuildMeshes(); refreshAll(); updateUndoButtons();
  status(idx.length === 1 ? tl('{name} entfernt. Strg+Z holt es zurück.', { name: names[0] }) : tl('{n} Teile entfernt. Strg+Z holt sie zurück.', { n: idx.length }), 'ok');
}
// Manual offsets are kept apart per view: on the plate only x/y (plateOff, a part always lies on the plate, and
// the 3MF uses it), in the other views a free 3D offset (userOff).
export const offKey = () => ($('explodeMode').value === 'plate' ? 'plateOff' : 'userOff');
// 3MF: automatic plate place plus the manual offset made in the plate view
export function plateOffset(off, p) {
  if (!p.plateOff) return off;
  return [off[0] + p.plateOff[0], off[1] + p.plateOff[1], off[2]];
}
// Parts moved by hand in the current view (exploded views and plate view keep separate offsets)
export const movedParts = () => { const k = offKey(); return state.parts.map((p, i) => (p[k] ? i : -1)).filter((i) => i >= 0); };
// Put parts back to their calculated place (all moved parts when idx is omitted); one undo step
export function resetPlaces(idx) {
  const k = offKey(), list = (idx || movedParts()).filter((i) => state.parts[i] && state.parts[i][k]);
  if (!list.length) return 0;
  const names = list.map((i) => state.parts[i].name);
  const h = snapEdit(list.length === 1 ? tl('{name} zurück an seinen Platz', { name: names[0] }) : tl('{n} Teile zurück an ihren Platz', { n: list.length })); h.offs = offsSnapshot();
  state.history.push(h); state.redo = []; trimHistory(); updateUndoButtons();
  for (const i of list) state.parts[i][k] = null;
  applyExplode(); updatePlanePreview(); handMark();
  status(list.length === 1 ? tl('{name} wieder an seinem Platz. Strg+Z macht es rückgängig.', { name: names[0] }) : tl('{n} Teile wieder an ihrem Platz. Strg+Z macht es rückgängig.', { n: list.length }), 'info');
  return list.length;
}
// New offset from the start offset and the pointer movement; on the plate only horizontally
function movedOff(o, d) { return offKey() === 'plateOff' ? [o[0] + d[0], o[1] + d[1]] : [o[0] + d[0], o[1] + d[1], o[2] + d[2]]; }
// Dragging: pressing on a part selects it (Shift toggles) and moves all selected parts horizontally;
// pressing on empty space keeps orbiting the view.
const handDrag = { on: false, moved: false, plane: new THREE.Plane(), start: null, off0: null, down: null };
const handUp = () => { if (!handDrag.on) return; handDrag.on = false; controls.enabled = true; if (handDrag.moved) handMark(); };

// Wire up event handlers and initial state; called once from app.js
export function setupHandTool() {
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (!e.ctrlKey || e.button !== 0 || state.working || state.parts.length < 2 || state.mode === 'joint' || state.mode === 'hand') return;
    const hit = hitAt(e); if (!hit) return;
    const i = hit.object.userData.index, p = state.parts[i];
    partDrag.i = i; partDrag.start = hit.point.clone(); partDrag.off0 = (p[offKey()] || [0, 0, 0]).slice();
    partDrag.plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point);
    controls.enabled = false; setDownAt(null); e.stopImmediatePropagation();
  }, true);
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (partDrag.i < 0) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const q = ray.ray.intersectPlane(partDrag.plane, new THREE.Vector3()); if (!q) return;
    const p = state.parts[partDrag.i]; if (!p) return;
    p[offKey()] = movedOff(partDrag.off0, q.sub(partDrag.start).toArray());
    applyExplode(); updatePlanePreview();
  });
  window.addEventListener('pointerup', () => { if (partDrag.i >= 0) { partDrag.i = -1; controls.enabled = true; } });
  renderer.domElement.addEventListener('dblclick', (e) => {
    if (!e.ctrlKey) return;
    const hit = hitAt(e); if (!hit) return;
    const p = state.parts[hit.object.userData.index];
    if (p && p[offKey()]) resetPlaces([hit.object.userData.index]);
  });
  $('handAll').onclick = handSelectAll;
  $('handDel').onclick = handDelete;
  $('handReset').onclick = () => { if (!resetPlaces([...handSel])) status(handSel.size ? tl('Die gewählten Teile liegen schon an ihrem Platz.') : tl('Erst ein Teil anklicken.'), 'info'); };
  $('placesReset').onclick = () => resetPlaces();
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'hand' || e.button !== 0 || state.working || e.ctrlKey || e.altKey) return;
    const hit = hitAt(e); if (!hit) return;
    const i = hit.object.userData.index;
    handPick(i, e.shiftKey);
    if (!handSel.has(i)) return;
    const dir = camera.getWorldDirection(new THREE.Vector3());
    // Move on the horizontal plane through the hit point; when looking almost sideways use the view plane
    if (Math.abs(dir.z) > 0.25) handDrag.plane.set(new THREE.Vector3(0, 0, 1), -hit.point.z);
    else handDrag.plane.setFromNormalAndCoplanarPoint(dir, hit.point);
    handDrag.on = true; handDrag.moved = false; handDrag.start = hit.point.clone(); handDrag.down = [e.clientX, e.clientY];
    handDrag.off0 = new Map([...handSel].map((k) => [k, (state.parts[k][offKey()] || [0, 0, 0]).slice()]));
    controls.enabled = false; setDownAt(null); renderer.domElement.setPointerCapture(e.pointerId); e.stopImmediatePropagation();
  }, true);
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!handDrag.on) return;
    if (!handDrag.moved && Math.hypot(e.clientX - handDrag.down[0], e.clientY - handDrag.down[1]) < 4) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const q = ray.ray.intersectPlane(handDrag.plane, new THREE.Vector3()); if (!q) return;
    handDrag.moved = true;
    const d = q.sub(handDrag.start);
    for (const [k, o] of handDrag.off0) if (state.parts[k]) state.parts[k][offKey()] = movedOff(o, d.toArray());
    applyExplode(); updatePlanePreview();
  });
  renderer.domElement.addEventListener('pointerup', handUp);
  renderer.domElement.addEventListener('pointercancel', handUp);
}
